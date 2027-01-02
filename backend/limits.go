package main

import (
	"sync"
	"time"

	pb "github.com/soloboard/soloboard/backend/gen/soloboard/v1"
	"golang.org/x/time/rate"
	"google.golang.org/genproto/googleapis/rpc/errdetails"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

// Anyone who can sign in can write to the database, so each account is bounded.
// The totals include deleted rows until purgeDeleted removes them, but not moved ones.
const (
	// Encrypted. Enough for the longest texts that the app allows.
	maxTaskContent    = 320 << 10
	maxProjectContent = 16 << 10
	// All tasks of a project. A browser has about 5 MB for everything, and has to
	// hold the project again after sharing stops. Sharing one is limited by
	// maxRequestBytes, which is about the same.
	maxProjectTasksBytes = maxDocumentBytes
	maxActiveProjects    = 100
	maxTotalProjects     = 1000
	maxActiveTasks       = 1000 // per project
	maxTotalTasks        = 10000
	maxOpenInvites       = 20 // per project
	maxDocumentBytes     = 4 << 20
	// Longer than undo takes.
	deletedRetention  = time.Minute
	emptyRowRetention = 90 * 24 * time.Hour
	// How long a call waits for a change. frontend/src/sync/syncRemote.ts gives up a little later.
	copyWait          = 18 * time.Second
	purgeInterval     = time.Minute
	maxRequestBytes   = maxDocumentBytes + 16<<10 // a document and its other fields; infra/Caddyfile allows slightly more
	requestsPerSecond = 20
	requestBurst      = 100
	// Calls that carry a whole board. A device that syncs while someone types
	// sends about one every two seconds, and an account can have several devices.
	uploadsPerSecond     = 1
	uploadBurst          = 20
	limiterIdleRetention = 10 * time.Minute
	// Memory, see newGRPCServer. The app gives up on a call after a minute.
	callWindow        = 64 << 10
	connectionWindow  = 1 << 20
	maxCallTime       = time.Minute
	parallelUploads   = 8
	parallelDownloads = 8
	parallelProjects  = 2
	// Answers, see answerRoom. Those larger than usual have memory of their own, so
	// that the others never wait for them. The largest project needs 314 MiB.
	usualAnswerBytes      = maxTaskContent
	maxUsualAnswer        = 16 << 20
	maxAnswerBytes        = 128 << 20
	maxAccountAnswerBytes = 24 << 20
	maxLargeAnswerBytes   = 330 << 20
	taskOverhead          = 1 << 10
	// Refused uploads that are read to the end for the sake of the answer. More
	// are answered at once, because Envoy holds each of them in its memory.
	parallelDiscards = 16
	gatePatience     = 10 * time.Second
	// A message that stalls, or stays slower than this after a while, is given up.
	maxStall          = 5 * time.Second
	slowStart         = 10 * time.Second
	minBytesPerSecond = 16 << 10
)

// Agents (agents.go and mcp.go). Anyone can make these calls without an account,
// so what they can hold in memory is bounded over all callers.
const (
	maxAgentCallBytes   = 256 << 10     // infra/Caddyfile has the same limit
	maxAgentAnswerBytes = 1<<20 - 4<<10 // fits a call of 1 MiB, which infra/Caddyfile allows
	agentCallsPerSecond = 5             // per access code
	agentCallBurst      = 20
	maxAgentCallsAtOnce = 4 // per access code
	maxTabsPerAddress   = 5 // waiting; an account can also have this many waits for its synced copy
	// Each costs memory in every container it passes, about 100 KiB in Caddy alone.
	// Raise mem_limit in docker-compose.yml and max_requests in infra/envoy.yaml with it.
	// Browsers that wait for a synced copy count as well, but leave places for
	// agents, because those browsers can poll instead.
	maxTabs       = 12000
	maxCopyWaits  = 8000
	copyWaitBytes = 1 << 10 // that a request may have, which stays in memory
	// All calls and answers that are being passed on.
	maxAgentBytes           = 64 << 20
	maxAgentBytesPerAddress = maxAgentBytes / 4
	// What even a small call costs.
	minAgentCallBytes  = 4 << 10
	parallelAnswers    = 8
	maxAnswerTime      = 15 * time.Second
	tabWait            = 25 * time.Second // for a call
	agentWaitForTab    = 10 * time.Second
	agentWaitForAnswer = 30 * time.Second
	// By then an unused limit is full again, so nothing is lost by forgetting it.
	agentLimiterRetention = 10 * time.Second
)

// Why something was exhausted, for the app: frontend/src/store/exhausted.ts reads it.
const (
	reasonRateLimited  = "RATE_LIMITED"
	reasonTooLarge     = "TOO_LARGE"
	reasonProjectLimit = "PROJECT_LIMIT"
	reasonTaskLimit    = "TASK_LIMIT"
	reasonInviteLimit  = "INVITE_LIMIT"
)

// Why an invite was refused, for frontend/src/sharing.
const (
	reasonWrongAccount = "WRONG_ACCOUNT"
	reasonOwnAddress   = "OWN_ADDRESS"
)

func exhausted(reason, message string) error {
	return explained(codes.ResourceExhausted, reason, message)
}

func explained(code codes.Code, reason, message string) error {
	st := status.New(code, message)
	if detailed, err := st.WithDetails(&errdetails.ErrorInfo{Reason: reason, Domain: "soloboard"}); err == nil {
		st = detailed
	}
	return st.Err()
}

// userLimiter limits how fast each signed-in user, or agent, can call the API.
type userLimiter struct {
	perSecond rate.Limit
	burst     int
	retention time.Duration
	mu        sync.Mutex
	users     map[string]*userRate
	lastSweep time.Time
}

type userRate struct {
	limiter *rate.Limiter
	seen    time.Time
}

func newUserLimiter(perSecond rate.Limit, burst int) *userLimiter {
	return &userLimiter{perSecond: perSecond, burst: burst, retention: limiterIdleRetention, users: map[string]*userRate{}}
}

func (l *userLimiter) allow(user string, now time.Time) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	if now.Sub(l.lastSweep) > l.retention {
		for id, u := range l.users {
			if now.Sub(u.seen) > l.retention {
				delete(l.users, id)
			}
		}
		l.lastSweep = now
	}
	u := l.users[user]
	if u == nil {
		u = &userRate{limiter: rate.NewLimiter(l.perSecond, l.burst)}
		l.users[user] = u
	}
	u.seen = now
	return u.limiter.AllowN(now, 1)
}

// callLimits applies a lower limit to the calls that carry a whole board.
type callLimits struct{ all, uploads *userLimiter }

func newCallLimits() callLimits {
	return callLimits{newUserLimiter(requestsPerSecond, requestBurst), newUserLimiter(uploadsPerSecond, uploadBurst)}
}

func (l callLimits) allow(user, method string, now time.Time) bool {
	if !l.all.allow(user, now) {
		return false
	}
	switch method {
	case pb.SoloBoard_PutSyncedCopy_FullMethodName, pb.SoloBoard_ReplaceDocument_FullMethodName, pb.SoloBoard_ShareLocalProject_FullMethodName:
		return l.uploads.allow(user, now)
	}
	return true
}

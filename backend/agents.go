package main

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"net/netip"
	"strings"
	"sync"
	"time"

	pb "github.com/soloboard/soloboard/backend/gen/soloboard/v1"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/types/known/emptypb"
)

// Agents reach the tasks in a browser through the server, see SPEC-mcp.md. The
// server passes on calls and answers in memory only. It never logs or stores
// them, or the secrets.

// accessCode turns the secret of a browser into what its agents send. The way
// back is not possible, so an agent cannot pose as the browser. The frontend
// does the same in frontend/src/agents/secret.ts.
func accessCode(secret string) string {
	sum := sha256.Sum256([]byte("soloboard-access-code:" + secret))
	return base64.RawURLEncoding.EncodeToString(sum[:])
}

// bearerSecret returns the 256-bit value of an Authorization header.
func bearerSecret(values []string) (string, bool) {
	if len(values) != 1 || len(values[0]) < 7 || !strings.EqualFold(values[0][:7], "Bearer ") {
		return "", false
	}
	secret := strings.TrimSpace(values[0][7:])
	if len(secret) != 43 {
		return "", false
	}
	_, err := base64.RawURLEncoding.DecodeString(secret)
	return secret, err == nil
}

// visitor is who a limit per address counts: the address that Caddy
// reports (infra/Caddyfile). One connection usually has a whole /64 of IPv6 addresses.
func visitor(values []string) string {
	if len(values) == 0 {
		return ""
	}
	address, err := netip.ParseAddr(values[0])
	if err != nil {
		return ""
	}
	if address = address.Unmap(); address.Is6() {
		if network, err := address.WithZone("").Prefix(64); err == nil {
			return network.String()
		}
	}
	return address.String()
}

const visitorHeader = "x-visitor-address"

var (
	errNoTab    = errors.New("SoloBoard is not open, or the access code was replaced. Ask the person to open SoloBoard in the browser where they connected this agent, and try again.")
	errNoAnswer = errors.New("SoloBoard did not answer in time. Wait a moment, and try again.")
	// The same words as in frontend/src/agents/saving.ts.
	errUncertain = errors.New("It is not certain whether this was saved. Check with list_projects, list_tasks or list_notes before trying again.")
	errTooMany   = errors.New("Too many calls. Wait a moment, and try again.")
	errTooLarge  = errors.New("The answer is too large.")
	errCancelled = errors.New("The call was cancelled.")
)

type agentAnswer struct {
	text    string
	isError bool
}

type agentCall struct {
	code   string
	wire   *pb.AgentCall
	taken  chan struct{} // closed when a tab has it
	answer chan agentAnswer
	// Bounds what the call and its answer hold in memory.
	memory *reservation
}

type waitingTab struct {
	calls    chan *agentCall // holds one, so that handing it over never waits
	replaced chan struct{}
}

// agentRelay connects agents with waiting tabs. It assumes one backend process.
type agentRelay struct {
	codes, visitors                    *userLimiter
	memory                             *memoryBudget
	tabWait, waitForTab, waitForAnswer time.Duration

	mu        sync.Mutex
	tabs      map[string]*waitingTab  // by access code
	addresses map[string]int          // waiting tabs per visitor
	waiting   int                     // tabs, over all visitors
	queued    map[string][]*agentCall // by access code, until a tab takes them
	// By access code and call id, until they are answered.
	handed map[string]map[string]*agentCall
	active map[string]int // calls per access code
}

func newAgentRelay() *agentRelay {
	codes, visitors := newUserLimiter(agentCallsPerSecond, agentCallBurst), newUserLimiter(requestsPerSecond, requestBurst)
	codes.retention, visitors.retention = agentLimiterRetention, agentLimiterRetention
	return &agentRelay{
		codes: codes, visitors: visitors, memory: &memoryBudget{left: maxAgentBytes, addresses: map[string]int{}},
		tabWait: tabWait, waitForTab: agentWaitForTab, waitForAnswer: agentWaitForAnswer,
		tabs: map[string]*waitingTab{}, addresses: map[string]int{}, queued: map[string][]*agentCall{}, handed: map[string]map[string]*agentCall{}, active: map[string]int{},
	}
}

type tabKey struct{}

// tabIdentity is the browser that makes a call, by the access code of its agents.
type tabIdentity struct{ code, address string }

func isAgentMethod(method string) bool {
	return method == pb.SoloBoard_AwaitAgentCall_FullMethodName || method == pb.SoloBoard_AnswerAgentCall_FullMethodName
}

// authenticate identifies a tab by the secret of its browser.
func (r *agentRelay) authenticate(ctx context.Context, method string) (context.Context, error) {
	md, _ := metadata.FromIncomingContext(ctx)
	tab := tabIdentity{address: visitor(md.Get(visitorHeader))}
	if !r.visitors.allow(tab.address, time.Now()) {
		return nil, exhausted(reasonRateLimited, "too many requests, try again in a moment")
	}
	secret, ok := bearerSecret(md.Get("authorization"))
	if !ok {
		return nil, status.Error(codes.Unauthenticated, "missing browser secret")
	}
	tab.code = accessCode(secret)
	// Checked before the answer is read: only a tab that has a call can send one.
	if method == pb.SoloBoard_AnswerAgentCall_FullMethodName && !r.hasCall(tab.code) {
		return nil, missing("call")
	}
	return context.WithValue(ctx, tabKey{}, tab), nil
}

func (r *agentRelay) hasCall(code string) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	return len(r.handed[code]) > 0
}

// call passes a tool call to the tab with this access code, and waits for its answer.
func (r *agentRelay) call(ctx context.Context, code, tool, arguments string, memory *reservation) (agentAnswer, error) {
	if !r.codes.allow(code, time.Now()) {
		return agentAnswer{}, errTooMany
	}
	c := &agentCall{code: code, wire: &pb.AgentCall{Id: newID(), Tool: tool, Arguments: arguments}, taken: make(chan struct{}), answer: make(chan agentAnswer, 1), memory: memory}
	r.mu.Lock()
	if r.active[code] >= maxAgentCallsAtOnce {
		r.mu.Unlock()
		return agentAnswer{}, errTooMany
	}
	r.active[code]++
	if tab := r.tabs[code]; tab != nil {
		r.removeTab(code, tab)
		r.hand(c)
		tab.calls <- c
	} else {
		r.queued[code] = append(r.queued[code], c)
	}
	r.mu.Unlock()
	defer r.forget(c)

	wait := time.NewTimer(r.waitForTab)
	defer wait.Stop()
	select {
	case <-c.taken:
	case <-wait.C:
		if r.unqueue(c) {
			return agentAnswer{}, errNoTab
		}
	case <-ctx.Done():
		return agentAnswer{}, errCancelled
	}
	wait.Reset(r.waitForAnswer)
	select {
	case answer := <-c.answer:
		return answer, nil
	case <-wait.C:
		return agentAnswer{}, errNoAnswer
	case <-ctx.Done():
		return agentAnswer{}, errCancelled
	}
}

// hand marks a call as given to a tab. The caller holds the lock.
func (r *agentRelay) hand(c *agentCall) {
	if r.handed[c.code] == nil {
		r.handed[c.code] = map[string]*agentCall{}
	}
	r.handed[c.code][c.wire.Id] = c
	close(c.taken)
}

// dropHanded ends the wait for an answer. The caller holds the lock.
func (r *agentRelay) dropHanded(c *agentCall) {
	delete(r.handed[c.code], c.wire.Id)
	if len(r.handed[c.code]) == 0 {
		delete(r.handed, c.code)
	}
}

// unqueue reports whether the call was still waiting for a tab.
func (r *agentRelay) unqueue(c *agentCall) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.dropQueued(c)
}

func (r *agentRelay) dropQueued(c *agentCall) bool {
	queue := r.queued[c.code]
	for i, other := range queue {
		if other != c {
			continue
		}
		if len(queue) == 1 {
			delete(r.queued, c.code)
		} else {
			r.queued[c.code] = append(queue[:i:i], queue[i+1:]...)
		}
		return true
	}
	return false
}

func (r *agentRelay) forget(c *agentCall) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.dropQueued(c)
	r.dropHanded(c)
	if r.active[c.code]--; r.active[c.code] <= 0 {
		delete(r.active, c.code)
	}
}

// removeTab takes a tab off the list. The caller holds the lock.
func (r *agentRelay) removeTab(code string, tab *waitingTab) bool {
	if r.tabs[code] != tab {
		return false
	}
	delete(r.tabs, code)
	return true
}

// enter counts a call that waits, unless as many as most wait already.
func (r *agentRelay) enter(address string, most int) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.waiting >= most || r.addresses[address] >= maxTabsPerAddress {
		return exhausted(reasonRateLimited, "too many browsers are waiting, try again in a moment")
	}
	r.waiting++
	r.addresses[address]++
	return nil
}

func (r *agentRelay) leave(address string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.waiting--
	if r.addresses[address]--; r.addresses[address] <= 0 {
		delete(r.addresses, address)
	}
}

// await returns the next call for a tab, or nil if none comes.
func (r *agentRelay) await(ctx context.Context, who tabIdentity) (*pb.AgentCall, error) {
	if err := r.enter(who.address, maxTabs); err != nil {
		return nil, err
	}
	defer r.leave(who.address)
	tab := &waitingTab{calls: make(chan *agentCall, 1), replaced: make(chan struct{})}
	r.mu.Lock()
	if queue := r.queued[who.code]; len(queue) > 0 {
		c := queue[0]
		r.dropQueued(c)
		r.hand(c)
		r.mu.Unlock()
		return c.wire, nil
	}
	if older := r.tabs[who.code]; older != nil {
		close(older.replaced)
	}
	r.tabs[who.code] = tab
	r.mu.Unlock()

	wait := time.NewTimer(r.tabWait)
	defer wait.Stop()
	select {
	case c := <-tab.calls:
		return c.wire, nil
	case <-tab.replaced:
		return nil, nil
	case <-wait.C:
	case <-ctx.Done():
	}
	r.mu.Lock()
	r.removeTab(who.code, tab)
	r.mu.Unlock()
	// One can have come at the last moment.
	select {
	case c := <-tab.calls:
		return c.wire, nil
	default:
		return nil, nil
	}
}

// answer passes the answer of a tab to the agent, if it still waits for it.
func (r *agentRelay) answer(code, id string, answer agentAnswer) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	c := r.handed[code][id]
	if c == nil {
		return false
	}
	r.dropHanded(c)
	if len(answer.text) > maxAgentAnswerBytes {
		answer = agentAnswer{errTooLarge.Error(), true}
	} else if !c.memory.add(len(answer.text)) {
		answer = agentAnswer{errTooMany.Error(), true}
	}
	c.answer <- answer
	return true
}

func callingTab(ctx context.Context) tabIdentity {
	tab, _ := ctx.Value(tabKey{}).(tabIdentity)
	return tab
}

func (s *server) AwaitAgentCall(ctx context.Context, _ *emptypb.Empty) (*pb.AwaitAgentCallResponse, error) {
	call, err := s.agents.await(ctx, callingTab(ctx))
	if err != nil {
		return nil, err
	}
	return &pb.AwaitAgentCallResponse{Call: call}, nil
}

func (s *server) AnswerAgentCall(ctx context.Context, r *pb.AnswerAgentCallRequest) (*emptypb.Empty, error) {
	s.agents.answer(callingTab(ctx).code, r.CallId, agentAnswer{r.Text, r.IsError})
	return &emptypb.Empty{}, nil
}

// memoryBudget bounds the calls and answers that are being passed on, in total
// and per visitor, so that one of them cannot use it up for all others.
type memoryBudget struct {
	mu        sync.Mutex
	left      int
	addresses map[string]int // held
}

// reserve returns nil if there is no room.
func (b *memoryBudget) reserve(address string, size int) *reservation {
	held := &reservation{budget: b, address: address}
	if !held.add(size) {
		return nil
	}
	return held
}

type reservation struct {
	budget   *memoryBudget
	address  string
	size     int
	released bool
}

func (h *reservation) add(size int) bool {
	h.budget.mu.Lock()
	defer h.budget.mu.Unlock()
	if h.released || size > h.budget.left || h.budget.addresses[h.address]+size > maxAgentBytesPerAddress {
		return false
	}
	h.budget.left -= size
	h.budget.addresses[h.address] += size
	h.size += size
	return true
}

func (h *reservation) release() {
	h.budget.mu.Lock()
	defer h.budget.mu.Unlock()
	if !h.released {
		h.budget.left += h.size
		if h.budget.addresses[h.address] -= h.size; h.budget.addresses[h.address] <= 0 {
			delete(h.budget.addresses, h.address)
		}
		h.released = true
	}
}

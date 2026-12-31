package main

import (
	"bytes"
	"context"
	"encoding/binary"
	"sync"
	"sync/atomic"
	"time"

	pb "github.com/soloboard/soloboard/backend/gen/soloboard/v1"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/mem"
	"google.golang.org/grpc/status"
	"google.golang.org/grpc/tap"
	"google.golang.org/protobuf/proto"
)

// authenticator identifies the caller of a method, or refuses the call.
type authenticator func(ctx context.Context, method string) (context.Context, error)

// newGRPCServer reads a message only after the caller is known and there is
// memory for it: until then a call holds at most one flow control window.
func newGRPCServer(service *server, authenticate authenticator) *grpc.Server {
	gates, rooms := newCallGates(), newAnswerRooms()
	g := grpc.NewServer(
		grpc.MaxRecvMsgSize(maxRequestBytes),
		grpc.ForceServerCodecV2(newAnswerCodec()),
		// Fixed, because gRPC otherwise grows the window to several MiB per call.
		grpc.StaticStreamWindowSize(callWindow),
		grpc.StaticConnWindowSize(connectionWindow),
		// Ends uploads that never finish. This runs on the connection's reader, so
		// nothing that waits, such as checking a token, may be done here.
		grpc.InTapHandle(func(ctx context.Context, info *tap.Info) (context.Context, error) {
			limit := maxCallTime
			if info.FullMethodName == pb.SoloBoard_AnswerAgentCall_FullMethodName {
				limit = maxAnswerTime
			}
			ctx, cancel := context.WithTimeout(ctx, limit)
			context.AfterFunc(ctx, cancel)
			return context.WithValue(ctx, endCallKey{}, cancel), nil
		}),
	)
	g.RegisterService(readLate(pb.SoloBoard_ServiceDesc, func(ctx context.Context, method string) (context.Context, func(), error) {
		check := authenticate
		if service.agents != nil && isAgentMethod(method) {
			check = service.agents.authenticate
		}
		ctx, err := check(ctx, method)
		if err != nil {
			return nil, nil, err
		}
		leave, err := gates.enter(ctx, method)
		if err != nil {
			return nil, nil, err
		}
		if ctx, err = rooms.enter(ctx); err != nil {
			leave()
			return nil, nil, err
		}
		return ctx, leave, nil
	}), service)
	return g
}

// readLate serves unary methods as streams of one message each way, which is the
// same on the wire. gRPC reads the message of a unary call before it runs any
// interceptor, but leaves reading a stream to the handler. The handler calls
// admit itself, because gRPC skips stream interceptors for methods like these.
func readLate(desc grpc.ServiceDesc, admit func(ctx context.Context, method string) (context.Context, func(), error)) *grpc.ServiceDesc {
	desc.Streams = nil
	discarding := make(chan struct{}, parallelDiscards)
	for _, method := range desc.Methods {
		fullMethod := "/" + desc.ServiceName + "/" + method.MethodName
		desc.Streams = append(desc.Streams, grpc.StreamDesc{StreamName: method.MethodName, Handler: func(srv any, stream grpc.ServerStream) error {
			ctx, leave, err := admit(stream.Context(), fullMethod)
			if err != nil {
				select {
				case discarding <- struct{}{}:
					discard(stream.Context())
					<-discarding
				default:
				}
				return err
			}
			defer leave()
			read := func(m any) error { return receive(stream.Context(), m, maxStall) }
			if fullMethod == pb.SoloBoard_AwaitAgentCall_FullMethodName {
				read = func(any) error { return readEmpty(stream.Context()) }
			}
			out, err := method.Handler(srv, ctx, read, nil)
			hold, _ := ctx.Value(answerHoldKey{}).(*answerHold)
			if err != nil {
				hold.release()
				return err
			}
			message, ok := out.(proto.Message)
			if hold == nil || !ok {
				hold.release()
				return stream.SendMsg(out)
			}
			hold.settle(proto.Size(message))
			return stream.SendMsg(&answer{message, hold.release})
		}})
	}
	desc.Methods = nil
	return &desc
}

// discard reads the message of a refused call without keeping it. The proxies in
// front answer 502 instead of passing the refusal on if it comes before the
// upload is over.
func discard(ctx context.Context) (size int) {
	stream, ok := grpc.ServerTransportStreamFromContext(ctx).(interface {
		Read(n int) (mem.BufferSlice, error)
	})
	for ok && size < maxRequestBytes {
		piece, err := stream.Read(4 << 10)
		size += piece.Len()
		piece.Free()
		if err != nil {
			break
		}
	}
	return size
}

type endCallKey struct{}

// receive reads the message of a call. It gives up on one that stalls or is far
// too slow, because the call holds a place that others wait for.
func receive(ctx context.Context, m any, maxStall time.Duration) error {
	stream, ok := grpc.ServerTransportStreamFromContext(ctx).(interface {
		Read(n int) (mem.BufferSlice, error)
	})
	endCall, canEnd := ctx.Value(endCallKey{}).(context.CancelFunc)
	message, isMessage := m.(proto.Message)
	if !ok || !canEnd || !isMessage {
		return status.Error(codes.Internal, "the request could not be read")
	}
	var tooSlow atomic.Bool
	stall := time.AfterFunc(maxStall, func() { tooSlow.Store(true); endCall() })
	defer stall.Stop()
	started, received := time.Now(), 0
	// The memory grows with what arrives, not with the size that was announced.
	read := func(size int) ([]byte, error) {
		var pieces mem.BufferSlice
		defer func() { pieces.Free() }()
		for end := received + size; received < end; {
			piece, err := stream.Read(min(end-received, 4<<10))
			pieces = append(pieces, piece...)
			if tooSlow.Load() {
				return nil, exhausted(reasonRateLimited, "the request arrived too slowly, try again")
			}
			if ctx.Err() != nil {
				return nil, status.FromContextError(ctx.Err()).Err()
			}
			if err != nil {
				return nil, status.Error(codes.Internal, "the request is incomplete")
			}
			received += piece.Len()
			allowed := slowStart + time.Duration(received)*time.Second/minBytesPerSecond
			stall.Reset(min(maxStall, allowed-time.Since(started)))
		}
		return pieces.Materialize(), nil
	}
	header, err := read(5)
	if err != nil {
		return err
	}
	if header[0] != 0 {
		return status.Error(codes.Unimplemented, "compressed requests are not supported")
	}
	size := binary.BigEndian.Uint32(header[1:])
	if size > maxRequestBytes {
		return exhausted(reasonTooLarge, "the request is too large")
	}
	body, err := read(int(size))
	if err != nil {
		return err
	}
	if err := proto.Unmarshal(body, message); err != nil {
		return invalid("the request could not be read")
	}
	return nil
}

// readEmpty accepts only a message without content. Many callers without an
// account can wait at once, and each would otherwise keep what it sent in memory.
func readEmpty(ctx context.Context) error {
	stream, ok := grpc.ServerTransportStreamFromContext(ctx).(interface {
		Read(n int) (mem.BufferSlice, error)
	})
	if !ok {
		return status.Error(codes.Internal, "the request could not be read")
	}
	header, err := stream.Read(5)
	defer header.Free()
	if err != nil || !bytes.Equal(header.Materialize(), make([]byte, 5)) {
		return invalid("the request must be empty")
	}
	return nil
}

// callGates bounds how many calls hold whole boards, or answers to agents, in
// memory at once, over all accounts. Together they have to fit the backend's mem_limit in docker-compose.yml.
// Each account has one place per gate, so that it cannot keep the others out.
type callGates struct {
	uploads, downloads, projects, answers chan struct{}
	accounts                              *accountPlaces
	patience                              time.Duration
}

// accountPlaces lets the calls of an account at the same gate take turns.
type accountPlaces struct {
	mu     sync.Mutex
	places map[accountPlace]*turn
}

type accountPlace struct {
	gate    chan struct{}
	account string
}

type turn struct {
	taken chan struct{}
	calls int // that have or wait for it
}

func (a *accountPlaces) enter(ctx context.Context, place accountPlace) (leave func(), ok bool) {
	a.mu.Lock()
	t := a.places[place]
	if t == nil {
		t = &turn{taken: make(chan struct{}, 1)}
		a.places[place] = t
	}
	t.calls++
	a.mu.Unlock()
	forget := func() {
		a.mu.Lock()
		defer a.mu.Unlock()
		if t.calls--; t.calls == 0 {
			delete(a.places, place)
		}
	}
	select {
	case t.taken <- struct{}{}:
		return func() { <-t.taken; forget() }, true
	case <-ctx.Done():
		forget()
		return nil, false
	}
}

func newCallGates() callGates {
	return callGates{make(chan struct{}, parallelUploads), make(chan struct{}, parallelDownloads), make(chan struct{}, parallelProjects), make(chan struct{}, parallelAnswers), &accountPlaces{places: map[accountPlace]*turn{}}, gatePatience}
}

func (g callGates) of(method string) chan struct{} {
	switch method {
	case pb.SoloBoard_PutSyncedCopy_FullMethodName, pb.SoloBoard_ReplaceDocument_FullMethodName, pb.SoloBoard_ShareLocalProject_FullMethodName:
		return g.uploads
	case pb.SoloBoard_GetSyncedCopy_FullMethodName:
		return g.downloads
	case pb.SoloBoard_StopSharing_FullMethodName:
		return g.projects
	case pb.SoloBoard_AnswerAgentCall_FullMethodName:
		return g.answers
	}
	return nil
}

// enter waits a moment for its turn. The caller must call leave when done.
func (g callGates) enter(ctx context.Context, method string) (leave func(), err error) {
	gate := g.of(method)
	if gate == nil {
		return func() {}, nil
	}
	ctx, cancel := context.WithTimeout(ctx, g.patience)
	defer cancel()
	busy := exhausted(reasonRateLimited, "the server is busy, try again in a moment")
	leaveAccount := func() {}
	// Agents' answers come without an account.
	if account := userID(ctx); account != "" {
		var ok bool
		if leaveAccount, ok = g.accounts.enter(ctx, accountPlace{gate, account}); !ok {
			return nil, busy
		}
	}
	select {
	case gate <- struct{}{}:
		return func() { <-gate; leaveAccount() }, nil
	case <-ctx.Done():
		leaveAccount()
		return nil, busy
	}
}

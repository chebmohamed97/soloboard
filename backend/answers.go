package main

import (
	"context"
	"sync"
	"time"

	pb "github.com/soloboard/soloboard/backend/gen/soloboard/v1"
	"google.golang.org/grpc/encoding"
	_ "google.golang.org/grpc/encoding/proto"
	"google.golang.org/grpc/mem"
	"google.golang.org/protobuf/encoding/protowire"
	"google.golang.org/protobuf/proto"
)

// answerRoom bounds the bytes of answers in memory, from before they are read from
// the database until the last of them has left for Envoy. gRPC takes an answer at
// once and keeps it for as long as the browser does not read it, so the end of a
// call says nothing about its memory.
type answerRoom struct {
	total, perAccount int
	mu                sync.Mutex
	used              int
	accounts          map[string]int
	waiting           []*answerWait // the longest first
}

type answerWait struct {
	account string
	bytes   int
	ready   chan struct{}
}

func newAnswerRoom(total, perAccount int) *answerRoom {
	return &answerRoom{total: total, perAccount: perAccount, accounts: map[string]int{}}
}

func (r *answerRoom) enter(ctx context.Context, account string, bytes int) bool {
	w := &answerWait{account, bytes, make(chan struct{})}
	r.mu.Lock()
	r.waiting = append(r.waiting, w)
	r.admit()
	r.mu.Unlock()
	select {
	case <-w.ready:
		return true
	case <-ctx.Done():
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	for i, other := range r.waiting {
		if other == w {
			r.waiting = append(r.waiting[:i], r.waiting[i+1:]...)
			r.admit()
			return false
		}
	}
	return true // it was let in at the same moment
}

// admit lets in who fits. Those whose account is full are passed over, but nobody
// passes someone who waits for the others, or a large answer would never get in.
func (r *answerRoom) admit() {
	left := r.waiting[:0]
	full := false
	for _, w := range r.waiting {
		if full = full || r.accounts[w.account]+w.bytes <= r.perAccount && r.used+w.bytes > r.total; full || r.accounts[w.account]+w.bytes > r.perAccount {
			left = append(left, w)
			continue
		}
		r.add(w.account, w.bytes)
		close(w.ready)
	}
	clear(r.waiting[len(left):])
	r.waiting = left
}

func (r *answerRoom) add(account string, bytes int) {
	r.used += bytes
	if r.accounts[account] += bytes; r.accounts[account] == 0 {
		delete(r.accounts, account)
	}
}

func (r *answerRoom) change(account string, bytes int) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.add(account, bytes)
	r.admit()
}

type answerRooms struct{ usual, large *answerRoom }

func newAnswerRooms() answerRooms {
	return answerRooms{newAnswerRoom(maxAnswerBytes, maxAccountAnswerBytes), newAnswerRoom(maxLargeAnswerBytes, maxLargeAnswerBytes)}
}

// answerHold is the memory that one call has been given for its answer.
type answerHold struct {
	rooms    answerRooms
	account  string
	patience time.Duration
	room     *answerRoom
	bytes    int
}

type answerHoldKey struct{}

// enter gives a call the memory that most answers fit in.
func (r answerRooms) enter(ctx context.Context) (context.Context, error) {
	hold := &answerHold{rooms: r, account: userID(ctx), patience: gatePatience}
	if hold.account == "" { // agents.go bounds those
		return ctx, nil
	}
	if err := hold.take(ctx, r.usual, usualAnswerBytes); err != nil {
		return nil, err
	}
	return context.WithValue(ctx, answerHoldKey{}, hold), nil
}

func (h *answerHold) take(ctx context.Context, room *answerRoom, bytes int) error {
	ctx, cancel := context.WithTimeout(ctx, h.patience)
	defer cancel()
	if !room.enter(ctx, h.account, bytes) {
		return exhausted(reasonRateLimited, "the server is busy, try again in a moment")
	}
	h.room, h.bytes = room, bytes
	return nil
}

func (h *answerHold) release() {
	if h != nil && h.room != nil {
		h.room.change(h.account, -h.bytes)
		h.room = nil
	}
}

// settle replaces the estimate with the size of the answer.
func (h *answerHold) settle(bytes int) {
	if h.room != nil {
		h.room.change(h.account, bytes-h.bytes)
		h.bytes = bytes
	}
}

// makeRoom waits for the memory that an answer needs. The query returns the size
// of its contents and the number of its rows. Call it before a transaction: others
// wait for its locks and its connection, and nothing may be refused after a change.
func (s *server) makeRoom(ctx context.Context, query string, args ...any) error {
	h, _ := ctx.Value(answerHoldKey{}).(*answerHold)
	if h == nil {
		return nil
	}
	for {
		var bytes, rows int
		if err := s.db.QueryRowContext(ctx, query, args...).Scan(&bytes, &rows); err != nil {
			return internal(err)
		}
		if bytes += rows * taskOverhead; bytes <= h.bytes {
			return nil
		}
		room := h.rooms.usual
		if bytes > maxUsualAnswer {
			room = h.rooms.large
		}
		if bytes > room.total {
			return exhausted(reasonTooLarge, "the answer is too large")
		}
		// Not both at once: calls that keep some while they wait for more could all wait forever.
		h.release()
		started := time.Now()
		if err := h.take(ctx, room, bytes); err != nil {
			return err
		}
		if time.Since(started) < 100*time.Millisecond {
			return nil
		}
		// Tasks may have been added while this waited.
	}
}

const sizeOf = `SELECT COALESCE(sum(octet_length(t.content)),0),count(*) FROM tasks t JOIN projects p ON p.id=t.project_id AND p.owner_id=t.owner_id WHERE t.deleted_at IS NULL AND p.deleted_at IS NULL`

func (s *server) makeRoomForProject(ctx context.Context, owner, id string) error {
	return s.makeRoom(ctx, sizeOf+` AND p.owner_id=$1 AND p.id=$2`, owner, id)
}

// answer is a message to send, and what to do when its last byte has left.
type answer struct {
	message proto.Message
	sent    func()
}

// answerCodec encodes answers without copying the contents of their tasks.
type answerCodec struct{ encoding.CodecV2 }

func newAnswerCodec() answerCodec { return answerCodec{encoding.GetCodecV2("proto")} }

func (c answerCodec) Marshal(v any) (mem.BufferSlice, error) {
	a, ok := v.(*answer)
	if !ok {
		return c.CodecV2.Marshal(v)
	}
	var tasks []*pb.Task
	var field protowire.Number
	switch m := a.message.(type) {
	case *pb.ListTasksResponse:
		tasks, field, m.Tasks = m.Tasks, 1, nil
	case *pb.DeleteFinishedTasksResponse:
		tasks, field, m.Tasks = m.Tasks, 1, nil
	case *pb.ProjectWithTasks:
		tasks, field, m.Tasks = m.Tasks, 2, nil
	case *pb.HomeResponse:
		tasks, field, m.OpenTasks = m.OpenTasks, 2, nil
	}
	var out mem.BufferSlice
	block, err := proto.MarshalOptions{}.MarshalAppend(make([]byte, 0, max(proto.Size(a.message), minTracked)), a.message)
	if err != nil {
		a.sent()
		return nil, err
	}
	for i, t := range tasks {
		content := t.Content
		t.Content = nil
		size := proto.Size(t)
		whole := size
		if len(content) > 0 {
			whole += protowire.SizeTag(contentField) + protowire.SizeBytes(len(content))
		}
		block = protowire.AppendVarint(protowire.AppendTag(block, field, protowire.BytesType), uint64(whole))
		// The content first, so that the last block is never empty.
		if len(content) > 0 {
			block = protowire.AppendVarint(protowire.AppendTag(block, contentField, protowire.BytesType), uint64(len(content)))
			if len(content) < 8<<10 {
				block = append(block, content...)
			} else {
				out = append(out, mem.SliceBuffer(block), mem.SliceBuffer(content))
				block = make([]byte, 0, minTracked)
			}
		}
		if block, err = (proto.MarshalOptions{}).MarshalAppend(block, t); err != nil {
			a.sent()
			return nil, err
		}
		if len(block) > 64<<10 && i < len(tasks)-1 {
			out = append(out, mem.SliceBuffer(block))
			block = make([]byte, 0, 72<<10)
		}
	}
	if len(block) == 0 {
		a.sent()
		return out, nil
	}
	return append(out, mem.NewBuffer(&block, sentPool(a.sent))), nil
}

const contentField = 14 // of Task

// minTracked is more than the size up to which gRPC does not give buffers back.
const minTracked = 2 << 10

// sentPool learns from gRPC that a buffer has left, or was thrown away with its call.
type sentPool func()

func (sentPool) Get(n int) *[]byte { b := make([]byte, n); return &b }
func (p sentPool) Put(*[]byte)     { p() }

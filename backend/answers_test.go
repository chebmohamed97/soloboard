package main

import (
	"context"
	"math/rand/v2"
	"testing"
	"time"

	pb "github.com/soloboard/soloboard/backend/gen/soloboard/v1"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/grpc/test/bufconn"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/emptypb"
)

func TestAnswersAreEncodedWithoutChange(t *testing.T) {
	for _, sizes := range [][]int{{}, {0}, {1}, {700, 0, 8191, 8192, 8193}, {320 << 10, 5}, make([]int, 1000)} {
		var tasks []*pb.Task
		for i, n := range sizes {
			b := make([]byte, n)
			for j := range b {
				b[j] = byte(rand.Uint32())
			}
			tasks = append(tasks, &pb.Task{Id: newID(), Position: int32(i), Content: b, ColumnId: "todo", CreatedByName: "Zoë"})
		}
		for _, m := range []proto.Message{&pb.ListTasksResponse{Tasks: tasks}, &pb.ProjectWithTasks{Project: &pb.Project{Id: "p"}, Tasks: tasks},
			&pb.DeleteFinishedTasksResponse{Tasks: tasks, UndoToken: "u"}, &pb.HomeResponse{OpenTasks: tasks}, &pb.Task{Id: "x"}} {
			want, sent := proto.Clone(m), 0
			data, err := newAnswerCodec().Marshal(&answer{proto.Clone(m), func() { sent++ }})
			if err != nil {
				t.Fatal(err)
			}
			got := m.ProtoReflect().New().Interface()
			if err := proto.Unmarshal(data.Materialize(), got); err != nil || !proto.Equal(got, want) {
				t.Errorf("%T with %d tasks changed (%v)", m, len(sizes), err)
			}
			if len(data) > 0 && sent != 0 {
				t.Error("released before it was sent")
			}
			data.Free()
			if sent != 1 {
				t.Errorf("released %d times", sent)
			}
		}
	}
}

func TestAnswerRoom(t *testing.T) {
	r, ctx := newAnswerRoom(10, 6), context.Background()
	soon, cancel := context.WithTimeout(ctx, 50*time.Millisecond)
	defer cancel()
	if !r.enter(ctx, "a", 6) || r.enter(soon, "a", 1) || !r.enter(ctx, "b", 4) {
		t.Fatal("wrong turns")
	}
	in := make(chan bool)
	go func() { in <- r.enter(ctx, "c", 5) }()
	time.Sleep(20 * time.Millisecond)
	r.change("a", -6)
	if !<-in {
		t.Fatal("nobody was let in")
	}
	r.change("b", -4)
	r.change("c", -5)
	if r.used != 0 || len(r.accounts) != 0 || len(r.waiting) != 0 {
		t.Errorf("left over: %+v", r)
	}
}

// settled waits until the answers in memory take up what they should, and returns it.
func (r *answerRoom) settled(want func(used int) bool) int {
	used := 0
	for range 300 {
		r.mu.Lock()
		used = r.used
		r.mu.Unlock()
		if want(used) {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	return used
}

func TestUnreadAnswersKeepTheirMemory(t *testing.T) {
	const size, unread = 300 << 10, 5
	room := newAnswerRoom(unread*(size+100), unread*(size+100))
	rooms := answerRooms{room, room}
	desc := grpc.ServiceDesc{ServiceName: "test", Methods: []grpc.MethodDesc{{MethodName: "Read",
		Handler: func(any, context.Context, func(any) error, grpc.UnaryServerInterceptor) (any, error) {
			return &pb.ListTasksResponse{Tasks: []*pb.Task{{Id: "a", Content: make([]byte, size)}}}, nil
		}}}}
	g := grpc.NewServer(grpc.ForceServerCodecV2(newAnswerCodec()))
	g.RegisterService(readLate(desc, func(ctx context.Context, _ string) (context.Context, func(), error) {
		hold := &answerHold{rooms: rooms, account: "ann", patience: 100 * time.Millisecond}
		if err := hold.take(ctx, room, size); err != nil {
			return nil, nil, err
		}
		return context.WithValue(ctx, answerHoldKey{}, hold), func() {}, nil
	}), nil)
	// The client takes 64 KiB before it reads, so most of an answer stays on the server.
	conn := dial(t, g, bufconn.Listen(1<<20), grpc.WithStaticStreamWindowSize(64<<10), grpc.WithStaticConnWindowSize(1<<20))
	open := func() (grpc.ClientStream, context.CancelFunc) {
		ctx, cancel := context.WithCancel(context.Background())
		t.Cleanup(cancel)
		stream, err := conn.NewStream(ctx, &grpc.StreamDesc{ServerStreams: true}, "/test/Read")
		if err != nil {
			t.Fatal(err)
		}
		if err = stream.SendMsg(&emptypb.Empty{}); err == nil {
			err = stream.CloseSend()
		}
		if err != nil {
			t.Fatal(err)
		}
		return stream, cancel
	}
	var streams []grpc.ClientStream
	var leave []context.CancelFunc
	for range unread {
		stream, cancel := open()
		streams, leave = append(streams, stream), append(leave, cancel)
	}
	if used := room.settled(func(used int) bool { return used > unread*size }); used <= unread*size {
		t.Fatalf("%d bytes held for %d unread answers", used, unread)
	}
	late, _ := open()
	if err := late.RecvMsg(&pb.ListTasksResponse{}); status.Code(err) != codes.ResourceExhausted {
		t.Errorf("one answer too many: %v", err)
	}

	// Leaving and reading both make room.
	leave[0]()
	if used := room.settled(func(used int) bool { return used < unread*size }); used > (unread-1)*(size+100) {
		t.Errorf("%d bytes held after one left", used)
	}
	for _, stream := range streams[1:] {
		out := &pb.ListTasksResponse{}
		if err := stream.RecvMsg(out); err != nil || len(out.Tasks[0].Content) != size {
			t.Errorf("an answer read late: %v", err)
		}
	}
	if used := room.settled(func(used int) bool { return used == 0 }); used != 0 || len(room.accounts) != 0 {
		t.Errorf("%d bytes left over", used)
	}
}

func TestMakeRoom(t *testing.T) {
	f := newFixture(t)
	ann := f.as("Ann")
	p, err := f.board(ann, "Garden")
	f.must(err)
	f.exec(`INSERT INTO tasks(id,owner_id,project_id,content,column_id) SELECT $1||g,$2,$1,convert_to('SBE1'||repeat('x',300000),'UTF8'),'todo' FROM generate_series(1,10) g`, p.Id, userID(ann))
	const size = 10 * 300_004
	for _, c := range []struct {
		what         string
		usual, large int
		reason       string
	}{
		{"enough", 4 << 20, 4 << 20, ""},
		{"too large for the server", 2 << 20, 2 << 20, reasonTooLarge},
	} {
		rooms := answerRooms{newAnswerRoom(c.usual, c.usual), newAnswerRoom(c.large, c.large)}
		ctx, err := rooms.enter(ann)
		f.must(err)
		hold := ctx.Value(answerHoldKey{}).(*answerHold)
		out, err := f.ListTasks(ctx, &pb.ListTasksRequest{ProjectId: p.Id})
		if c.reason != "" {
			f.wantReason(c.what, err, c.reason)
		} else if f.must(err); len(out.Tasks) != 10 || hold.bytes < size {
			t.Errorf("%s: %d tasks with %d bytes held", c.what, len(out.Tasks), hold.bytes)
		}
		hold.release()
		if rooms.usual.used != 0 || rooms.large.used != 0 {
			t.Errorf("%s: %d and %d bytes left over", c.what, rooms.usual.used, rooms.large.used)
		}
	}

	// Somebody else has it all.
	rooms := answerRooms{newAnswerRoom(4<<20, 4<<20), newAnswerRoom(4<<20, 4<<20)}
	rooms.usual.enter(ann, "bob", 3<<20)
	ctx, err := rooms.enter(ann)
	f.must(err)
	hold := ctx.Value(answerHoldKey{}).(*answerHold)
	hold.patience = 50 * time.Millisecond
	_, err = f.ListTasks(ctx, &pb.ListTasksRequest{ProjectId: p.Id})
	f.wantReason("no room", err, reasonRateLimited)
	if hold.release(); rooms.usual.used != 3<<20 {
		t.Errorf("%d bytes left over", rooms.usual.used-(3<<20))
	}
}

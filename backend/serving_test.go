package main

import (
	"context"
	"crypto"
	"crypto/rand"
	"crypto/rsa"
	"fmt"
	"io"
	"net"
	"net/http"
	"strconv"
	"testing"
	"time"

	"github.com/coreos/go-oidc/v3/oidc"
	"github.com/go-jose/go-jose/v4"
	"github.com/go-jose/go-jose/v4/jwt"
	pb "github.com/soloboard/soloboard/backend/gen/soloboard/v1"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/credentials/insecure"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/status"
	"google.golang.org/grpc/test/bufconn"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/emptypb"
)

const testIssuer = "https://soloboard.test/auth/realms/soloboard"

// serve runs the service the way main does.
func serve(t *testing.T, service *server, authenticate authenticator) *grpc.ClientConn {
	t.Helper()
	return dial(t, newGRPCServer(service, authenticate), bufconn.Listen(1<<20))
}

func dial(t *testing.T, g *grpc.Server, listener *bufconn.Listener, options ...grpc.DialOption) *grpc.ClientConn {
	t.Helper()
	go g.Serve(listener)
	t.Cleanup(g.Stop)
	conn, err := grpc.NewClient("passthrough:///test", append(options, grpc.WithTransportCredentials(insecure.NewCredentials()),
		grpc.WithContextDialer(func(context.Context, string) (net.Conn, error) { return listener.Dial() }),
		grpc.WithDefaultCallOptions(grpc.MaxCallRecvMsgSize(1<<30)))...)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { conn.Close() })
	return conn
}

func testVerifier(t *testing.T) (*oidc.IDTokenVerifier, func(issuer string) string) {
	t.Helper()
	verifier, sign := testSigner(t)
	return verifier, func(issuer string) string { return sign(map[string]any{"iss": issuer}) }
}

// testSigner signs tokens for ann with other claims added.
func testSigner(t *testing.T) (*oidc.IDTokenVerifier, func(more map[string]any) string) {
	t.Helper()
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	signer, err := jose.NewSigner(jose.SigningKey{Algorithm: jose.RS256, Key: key}, nil)
	if err != nil {
		t.Fatal(err)
	}
	verifier := oidc.NewVerifier(testIssuer, &oidc.StaticKeySet{PublicKeys: []crypto.PublicKey{key.Public()}}, &oidc.Config{ClientID: "soloboard-web", SkipIssuerCheck: true})
	return verifier, func(more map[string]any) string {
		out, err := jwt.Signed(signer).Claims(map[string]any{"iss": testIssuer, "aud": "soloboard-web", "sub": "ann", "name": "Ann", "exp": time.Now().Add(time.Hour).Unix()}).Claims(more).Serialize()
		if err != nil {
			t.Fatal(err)
		}
		return out
	}
}

// Every method, so that none is ever served without a check.
func TestEveryMethodChecksTheToken(t *testing.T) {
	verifier, _ := testVerifier(t)
	conn := serve(t, &server{agents: newAgentRelay()}, tokenAuthenticator(verifier, testIssuer))
	for _, method := range pb.SoloBoard_ServiceDesc.Methods {
		err := conn.Invoke(context.Background(), "/"+pb.SoloBoard_ServiceDesc.ServiceName+"/"+method.MethodName, &emptypb.Empty{}, &emptypb.Empty{})
		if status.Code(err) != codes.Unauthenticated {
			t.Errorf("%s: %v", method.MethodName, err)
		}
	}
	if n := len(pb.SoloBoard_ServiceDesc.Streams); n != 0 {
		t.Errorf("%d streaming methods, which newGRPCServer does not serve", n)
	}
}

func TestTokenIsCheckedBeforeTheMessage(t *testing.T) {
	verifier, sign := testVerifier(t)
	check, checked := tokenAuthenticator(verifier, testIssuer), make(chan error, 1)
	conn := serve(t, &server{}, func(ctx context.Context, method string) (context.Context, error) {
		ctx, err := check(ctx, method)
		checked <- err
		return ctx, err
	})
	for what, authorization := range map[string]string{
		"no token":     "",
		"not a token":  "Bearer nonsense",
		"other issuer": "Bearer " + sign("https://elsewhere.test"),
	} {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if authorization != "" {
			ctx = metadata.AppendToOutgoingContext(ctx, "authorization", authorization)
		}
		stream, err := conn.NewStream(ctx, &grpc.StreamDesc{ClientStreams: true}, pb.SoloBoard_PutSyncedCopy_FullMethodName)
		if err != nil {
			t.Fatal(err)
		}
		// Nothing has been sent yet.
		select {
		case err = <-checked:
			if status.Code(err) != codes.Unauthenticated {
				t.Errorf("%s: got %v", what, err)
			}
		case <-ctx.Done():
			t.Fatalf("%s: the token is not checked before the message", what)
		}
		stream.SendMsg(&pb.PutSyncedCopyRequest{Document: make([]byte, maxDocumentBytes)})
		stream.CloseSend()
		if err = stream.RecvMsg(&pb.PutSyncedCopyResponse{}); status.Code(err) != codes.Unauthenticated {
			t.Errorf("%s: answered %v", what, err)
		}
	}
	go func() {
		for range checked {
		}
	}()

	// A valid token gets as far as the message, which is then refused.
	client := pb.NewSoloBoardClient(conn)
	ctx := metadata.AppendToOutgoingContext(context.Background(), "authorization", "Bearer "+sign(testIssuer))
	if _, err := client.PutSyncedCopy(ctx, &pb.PutSyncedCopyRequest{}); status.Code(err) != codes.InvalidArgument {
		t.Errorf("valid token: got %v", err)
	}
	if _, err := client.PutSyncedCopy(ctx, &pb.PutSyncedCopyRequest{Document: make([]byte, maxRequestBytes)}); status.Code(err) != codes.ResourceExhausted {
		t.Errorf("over the message limit: got %v", err)
	}
}

func TestRefusedUploadsAreReadToTheEnd(t *testing.T) {
	sizes := make(chan int, 1)
	listener := bufconn.Listen(1 << 20)
	g := grpc.NewServer(grpc.StaticStreamWindowSize(callWindow))
	g.RegisterService(readLate(pb.SoloBoard_ServiceDesc, func(ctx context.Context, _ string) (context.Context, func(), error) {
		sizes <- discard(ctx)
		return nil, nil, status.Error(codes.Unauthenticated, "")
	}), &server{})
	conn := dial(t, g, listener)
	req := &pb.PutSyncedCopyRequest{Document: make([]byte, maxDocumentBytes)}
	if _, err := pb.NewSoloBoardClient(conn).PutSyncedCopy(context.Background(), req); status.Code(err) != codes.Unauthenticated {
		t.Errorf("got %v", err)
	}
	// gRPC does not report the last, incomplete piece.
	if got, want := <-sizes, proto.Size(req)+5; got > want || got <= want-4<<10 {
		t.Errorf("read %d bytes of %d", got, want)
	}
}

func TestEveryCallHasATimeLimit(t *testing.T) {
	seen := make(chan time.Duration, 1)
	conn := serve(t, &server{}, func(ctx context.Context, _ string) (context.Context, error) {
		deadline, _ := ctx.Deadline()
		seen <- time.Until(deadline)
		return nil, status.Error(codes.Unauthenticated, "")
	})
	pb.NewSoloBoardClient(conn).GetEncryption(context.Background(), &emptypb.Empty{})
	if left := <-seen; left <= 0 || left > maxCallTime {
		t.Errorf("%v left", left)
	}
}

func TestCallGates(t *testing.T) {
	gates, ctx := newCallGates(), context.Background()
	as := func(account string) context.Context {
		return context.WithValue(ctx, identityKey{}, identity{id: account})
	}
	gates.patience = 20 * time.Millisecond
	var leave []func()
	for i := range parallelUploads {
		done, err := gates.enter(as(fmt.Sprint(i)), pb.SoloBoard_PutSyncedCopy_FullMethodName)
		if err != nil {
			t.Fatalf("upload %d: %v", i, err)
		}
		leave = append(leave, done)
	}
	_, err := gates.enter(as("late"), pb.SoloBoard_PutSyncedCopy_FullMethodName)
	if status.Code(err) != codes.ResourceExhausted {
		t.Errorf("one upload too many: %v", err)
	}
	for _, method := range []string{pb.SoloBoard_GetSyncedCopy_FullMethodName, pb.SoloBoard_StopSharing_FullMethodName, pb.SoloBoard_ListTasks_FullMethodName} {
		done, err := gates.enter(as("0"), method)
		if err != nil {
			t.Errorf("uploads blocked %s", method)
			continue
		}
		done()
	}

	// It waits for its turn instead of failing at once.
	gates.patience = 5 * time.Second
	time.AfterFunc(50*time.Millisecond, leave[0])
	done, err := gates.enter(as("late"), pb.SoloBoard_PutSyncedCopy_FullMethodName)
	if err != nil {
		t.Fatalf("waiting upload: %v", err)
	}
	done()
	for _, leave := range leave[1:] {
		leave()
	}

	// One account has one place, whatever the method.
	gates.patience = 20 * time.Millisecond
	first, err := gates.enter(as("ann"), pb.SoloBoard_PutSyncedCopy_FullMethodName)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = gates.enter(as("ann"), pb.SoloBoard_ReplaceDocument_FullMethodName); status.Code(err) != codes.ResourceExhausted {
		t.Errorf("a second upload of an account: %v", err)
	}
	other, err := gates.enter(as("bob"), pb.SoloBoard_PutSyncedCopy_FullMethodName)
	if err != nil {
		t.Fatalf("another account: %v", err)
	}
	other()
	gates.patience = 5 * time.Second
	time.AfterFunc(50*time.Millisecond, first)
	second, err := gates.enter(as("ann"), pb.SoloBoard_PutSyncedCopy_FullMethodName)
	if err != nil {
		t.Fatalf("the next upload of the account: %v", err)
	}
	second()
	if len(gates.accounts.places) != 0 || len(gates.uploads) != 0 {
		t.Errorf("places left: %v, %d uploads", gates.accounts.places, len(gates.uploads))
	}
}

// A call that sends nothing, or only a part, must not keep its place.
func TestStalledMessagesAreGivenUp(t *testing.T) {
	g := newGRPCServer(&server{}, func(ctx context.Context, _ string) (context.Context, error) {
		return nil, receive(ctx, &pb.PutSyncedCopyRequest{}, 100*time.Millisecond)
	})
	listener := bufconn.Listen(1 << 20)
	go g.Serve(listener)
	t.Cleanup(g.Stop)
	var protocols http.Protocols
	protocols.SetUnencryptedHTTP2(true)
	client := http.Client{Timeout: 3 * time.Second, Transport: &http.Transport{Protocols: &protocols,
		DialContext: func(context.Context, string, string) (net.Conn, error) { return listener.Dial() }}}
	for _, sent := range [][]byte{nil, {0, 0, 1}, append([]byte{0, 0, 1, 0, 0}, make([]byte, 5<<10)...)} {
		body, upload := io.Pipe()
		go upload.Write(sent)
		req, err := http.NewRequest("POST", "http://test"+pb.SoloBoard_PutSyncedCopy_FullMethodName, body)
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Content-Type", "application/grpc")
		req.Header.Set("TE", "trailers")
		res, err := client.Do(req)
		if err != nil {
			t.Errorf("%d bytes: %v", len(sent), err)
			continue
		}
		io.Copy(io.Discard, res.Body)
		res.Body.Close()
		got := res.Header.Get("Grpc-Status") + res.Trailer.Get("Grpc-Status")
		if got != strconv.Itoa(int(codes.ResourceExhausted)) {
			t.Errorf("%d bytes: status %q", len(sent), got)
		}
		upload.Close()
	}
}

// More calls than there are places, all of which succeed in the end.
func TestParallelLargeCalls(t *testing.T) {
	f := newFixture(t)
	users := make([]context.Context, 9)
	for i := range users {
		users[i] = f.as(fmt.Sprint("Big", i))
	}
	conn := serve(t, f.server, func(c context.Context, _ string) (context.Context, error) {
		i, err := strconv.Atoi(metadata.ValueFromIncomingContext(c, "user")[0])
		return context.WithValue(c, identityKey{}, caller(users[i])), err
	})
	client := pb.NewSoloBoardClient(conn)
	from := func(i int) context.Context {
		return metadata.AppendToOutgoingContext(context.Background(), "user", strconv.Itoa(i))
	}
	for i, err := range parallel(len(users), func(i int) error {
		_, err := client.PutSyncedCopy(from(i), &pb.PutSyncedCopyRequest{Document: document(maxDocumentBytes), KeyId: testKey})
		return err
	}) {
		if err != nil {
			t.Errorf("upload %d: %v", i, err)
		}
	}
	for i, err := range parallel(3*len(users), func(i int) error {
		_, err := client.GetSyncedCopy(from(i%len(users)), &pb.GetSyncedCopyRequest{})
		return err
	}) {
		if err != nil {
			t.Errorf("download %d: %v", i, err)
		}
	}
}

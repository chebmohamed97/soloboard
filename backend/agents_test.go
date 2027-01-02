package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"
	pb "github.com/soloboard/soloboard/backend/gen/soloboard/v1"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/types/known/emptypb"
)

const testSecret = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ"

func secretNumber(i int) string { return fmt.Sprintf("%043d", i) }

type agentFixture struct {
	relay *agentRelay
	tabs  pb.SoloBoardClient
	conn  *grpc.ClientConn
	url   string
}

func newAgentFixture(t *testing.T) *agentFixture {
	t.Helper()
	relay := newAgentRelay()
	relay.waitForTab, relay.waitForAnswer = 300*time.Millisecond, 300*time.Millisecond
	conn := serve(t, &server{agents: relay}, func(context.Context, string) (context.Context, error) {
		return nil, status.Error(codes.Unauthenticated, "")
	})
	endpoint := httptest.NewServer(newMCPServer(relay).Handler)
	t.Cleanup(endpoint.Close)
	return &agentFixture{relay, pb.NewSoloBoardClient(conn), conn, endpoint.URL + "/mcp"}
}

func asTab(secret string, more ...string) context.Context {
	return metadata.AppendToOutgoingContext(context.Background(), append([]string{"authorization", "Bearer " + secret}, more...)...)
}

type bearer string

func (code bearer) RoundTrip(r *http.Request) (*http.Response, error) {
	r = r.Clone(r.Context())
	r.Header.Set("Authorization", "Bearer "+string(code))
	return http.DefaultTransport.RoundTrip(r)
}

func (f *agentFixture) agent(t *testing.T, code string) *mcp.ClientSession {
	t.Helper()
	session, err := mcp.NewClient(&mcp.Implementation{Name: "test", Version: "1"}, nil).
		Connect(context.Background(), &mcp.StreamableClientTransport{Endpoint: f.url, HTTPClient: &http.Client{Transport: bearer(code)}}, nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { session.Close() })
	return session
}

func text(result *mcp.CallToolResult) string { return result.Content[0].(*mcp.TextContent).Text }

// waitUntil fails the test if the condition does not come true soon.
func waitUntil(t *testing.T, what string, done func() bool) {
	t.Helper()
	for range 500 {
		if done() {
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatalf("timed out: %s", what)
}

func (f *agentFixture) isWaiting(code string) bool {
	f.relay.mu.Lock()
	defer f.relay.mu.Unlock()
	return f.relay.tabs[code] != nil
}

func (f *agentFixture) memoryLeft() int {
	f.relay.memory.mu.Lock()
	defer f.relay.memory.mu.Unlock()
	return f.relay.memory.left
}

// holdMemory takes memory in the name of several other visitors.
func (f *agentFixture) holdMemory(t *testing.T, size int) (release func()) {
	t.Helper()
	var held []*reservation
	for i := 0; size > 0; i++ {
		part := min(size, maxAgentBytesPerAddress)
		memory := f.relay.memory.reserve(fmt.Sprintf("other %d", i), part)
		if memory == nil {
			t.Fatalf("no room for %d bytes", part)
		}
		held = append(held, memory)
		size -= part
	}
	return func() {
		for _, memory := range held {
			memory.release()
		}
	}
}

func TestAnAgentReachesItsTab(t *testing.T) {
	f := newAgentFixture(t)
	session := f.agent(t, accessCode(testSecret))
	tools, err := session.ListTools(context.Background(), nil)
	if err != nil || len(tools.Tools) != len(agentTools.Tools) {
		t.Fatalf("tools without a tab: %v, %v", tools, err)
	}

	go func() {
		// Once waiting before the agent calls, and once after.
		for i := range 2 {
			if i == 1 {
				time.Sleep(50 * time.Millisecond)
			}
			got, err := f.tabs.AwaitAgentCall(asTab(testSecret), &emptypb.Empty{})
			if err != nil || got.Call == nil {
				t.Errorf("await: %v, %v", got, err)
				return
			}
			_, err = f.tabs.AnswerAgentCall(asTab(testSecret), &pb.AnswerAgentCallRequest{CallId: got.Call.Id, Text: got.Call.Tool + got.Call.Arguments, IsError: i == 1})
			if err != nil {
				t.Errorf("answer: %v", err)
			}
		}
	}()
	waitUntil(t, "the tab waits", func() bool { return f.isWaiting(accessCode(testSecret)) })
	for i := range 2 {
		result, err := session.CallTool(context.Background(), &mcp.CallToolParams{Name: "get_task", Arguments: map[string]any{"task": "a"}})
		if err != nil {
			t.Fatal(err)
		}
		if text(result) != `get_task{"task":"a"}` || result.IsError != (i == 1) {
			t.Errorf("got %q, error %v", text(result), result.IsError)
		}
	}
	waitUntil(t, "nothing is kept", func() bool {
		f.relay.mu.Lock()
		defer f.relay.mu.Unlock()
		return len(f.relay.tabs)+len(f.relay.handed)+len(f.relay.queued)+len(f.relay.active)+len(f.relay.addresses)+f.relay.waiting == 0
	})
	waitUntil(t, "memory is given back", func() bool { return f.memoryLeft() == maxAgentBytes })
}

func TestWithoutATabACallFailsAndIsNotKept(t *testing.T) {
	f := newAgentFixture(t)
	f.relay.tabWait = 50 * time.Millisecond
	result, err := f.agent(t, accessCode(testSecret)).CallTool(context.Background(), &mcp.CallToolParams{Name: "list_projects"})
	if err != nil || !result.IsError || text(result) != errNoTab.Error() {
		t.Fatalf("got %v, %v", result, err)
	}
	got, err := f.tabs.AwaitAgentCall(asTab(testSecret), &emptypb.Empty{})
	if err != nil || got.Call != nil {
		t.Errorf("a tab that opens later got %v, %v", got, err)
	}
}

func TestACallIsHandedOutOnce(t *testing.T) {
	f := newAgentFixture(t)
	f.relay.tabWait = 100 * time.Millisecond
	done := make(chan error, 1)
	go func() {
		_, err := f.relay.call(context.Background(), accessCode(testSecret), "list_projects", "{}", f.relay.memory.reserve("", 0))
		done <- err
	}()
	first, err := f.tabs.AwaitAgentCall(asTab(testSecret), &emptypb.Empty{})
	if err != nil {
		t.Fatal(err)
	}
	if first.Call == nil {
		first, _ = f.tabs.AwaitAgentCall(asTab(testSecret), &emptypb.Empty{})
	}
	second, err := f.tabs.AwaitAgentCall(asTab(testSecret), &emptypb.Empty{})
	if err != nil || first.Call == nil || second.Call != nil {
		t.Errorf("handed out %v, then %v, %v", first, second, err)
	}
	if err := <-done; err != errNoAnswer {
		t.Errorf("without an answer: %v", err)
	}
	// Too late.
	if _, err = f.tabs.AnswerAgentCall(asTab(testSecret), &pb.AnswerAgentCallRequest{CallId: first.Call.Id}); status.Code(err) != codes.NotFound {
		t.Errorf("a late answer: %v", err)
	}
}

func TestALostAnswerToAChangeIsUncertain(t *testing.T) {
	f := newAgentFixture(t)
	f.relay.waitForAnswer = 50 * time.Millisecond
	session := f.agent(t, accessCode(testSecret))
	for tool, want := range map[string]error{"list_tasks": errNoAnswer, "delete_task": errUncertain} {
		go func() { _, _ = f.tabs.AwaitAgentCall(asTab(testSecret), &emptypb.Empty{}) }()
		waitUntil(t, "the tab waits", func() bool { return f.isWaiting(accessCode(testSecret)) })
		result, err := session.CallTool(context.Background(), &mcp.CallToolParams{Name: tool})
		if err != nil || !result.IsError || text(result) != want.Error() {
			t.Errorf("%s: got %v, %v", tool, result, err)
		}
	}
}

func TestSecrets(t *testing.T) {
	f := newAgentFixture(t)
	f.relay.tabWait = 50 * time.Millisecond
	code := accessCode(testSecret)
	// The frontend's test has the same value.
	if want := "Q5-k4h9yYmb-xHue5Ucu3cdR7eM6bDoXEJEpYO9lQLA"; code != want {
		t.Errorf("the access code is %s", code)
	}
	for _, secret := range []string{"", "short", strings.Repeat("!", 43), testSecret + "a"} {
		if _, err := f.tabs.AwaitAgentCall(asTab(secret), &emptypb.Empty{}); status.Code(err) != codes.Unauthenticated {
			t.Errorf("secret %q: %v", secret, err)
		}
	}

	called := make(chan agentAnswer, 1)
	go func() {
		answer, _ := f.relay.call(context.Background(), code, "list_projects", "{}", f.relay.memory.reserve("", 0))
		called <- answer
	}()
	waitUntil(t, "the call waits", func() bool { f.relay.mu.Lock(); defer f.relay.mu.Unlock(); return len(f.relay.queued) == 1 })
	// With only the access code, nobody can pose as the tab.
	if got, err := f.tabs.AwaitAgentCall(asTab(code), &emptypb.Empty{}); err != nil || got.Call != nil {
		t.Errorf("with the access code: %v, %v", got, err)
	}
	got, err := f.tabs.AwaitAgentCall(asTab(testSecret), &emptypb.Empty{})
	if err != nil || got.Call == nil {
		t.Fatalf("with the secret: %v, %v", got, err)
	}
	for _, secret := range []string{code, secretNumber(1)} {
		if _, err := f.tabs.AnswerAgentCall(asTab(secret), &pb.AnswerAgentCallRequest{CallId: got.Call.Id, Text: "forged"}); status.Code(err) != codes.NotFound {
			t.Errorf("an answer from elsewhere: %v", err)
		}
	}
	if f.relay.answer(accessCode(secretNumber(1)), got.Call.Id, agentAnswer{text: "forged"}) {
		t.Error("another browser answered the call")
	}
	if _, err = f.tabs.AnswerAgentCall(asTab(testSecret), &pb.AnswerAgentCallRequest{CallId: got.Call.Id, Text: "real"}); err != nil {
		t.Error(err)
	}
	if answer := <-called; answer.text != "real" {
		t.Errorf("the agent got %q", answer.text)
	}
}

func TestANewerTabReplacesTheOlder(t *testing.T) {
	f := newAgentFixture(t)
	f.relay.tabWait = 5 * time.Second
	older := make(chan *pb.AwaitAgentCallResponse, 1)
	go func() {
		got, _ := f.tabs.AwaitAgentCall(asTab(testSecret), &emptypb.Empty{})
		older <- got
	}()
	waitUntil(t, "the older waits", func() bool { return f.isWaiting(accessCode(testSecret)) })
	ctx, cancel := context.WithCancel(asTab(testSecret))
	defer cancel()
	go f.tabs.AwaitAgentCall(ctx, &emptypb.Empty{})
	select {
	case got := <-older:
		if got == nil || got.Call != nil {
			t.Errorf("the older got %v", got)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("the older still waits")
	}
	if !f.isWaiting(accessCode(testSecret)) {
		t.Error("the newer does not wait")
	}
	// A closed tab does not stay on the list.
	cancel()
	waitUntil(t, "the closed tab is gone", func() bool { return !f.isWaiting(accessCode(testSecret)) })
}

func TestLimitsOnTabs(t *testing.T) {
	f := newAgentFixture(t)
	f.relay.tabWait = 5 * time.Second
	for i := range maxTabsPerAddress {
		// One IPv6 connection has many addresses.
		go f.tabs.AwaitAgentCall(asTab(secretNumber(i), visitorHeader, fmt.Sprintf("2001:db8::%x", i)), &emptypb.Empty{})
	}
	waitUntil(t, "all wait", func() bool { f.relay.mu.Lock(); defer f.relay.mu.Unlock(); return f.relay.waiting == maxTabsPerAddress })
	if _, err := f.tabs.AwaitAgentCall(asTab(secretNumber(99), visitorHeader, "2001:db8::ffff"), &emptypb.Empty{}); status.Code(err) != codes.ResourceExhausted {
		t.Errorf("one tab too many: %v", err)
	}
	go f.tabs.AwaitAgentCall(asTab(secretNumber(100), visitorHeader, "192.0.2.1"), &emptypb.Empty{})
	waitUntil(t, "somebody else can wait", func() bool { return f.isWaiting(accessCode(secretNumber(100))) })

	f.relay.mu.Lock()
	f.relay.waiting = maxTabs
	f.relay.mu.Unlock()
	if err := f.relay.enter("192.0.2.2", maxTabs); status.Code(err) != codes.ResourceExhausted {
		t.Errorf("over the total: %v", err)
	}

	// What a waiting tab sends would stay in memory.
	if err := f.conn.Invoke(asTab(secretNumber(101), visitorHeader, "192.0.2.3"), pb.SoloBoard_AwaitAgentCall_FullMethodName, &pb.AnswerAgentCallRequest{Text: "x"}, &emptypb.Empty{}); status.Code(err) != codes.InvalidArgument {
		t.Errorf("a request with content: %v", err)
	}
}

func TestLimitsOnCalls(t *testing.T) {
	f := newAgentFixture(t)
	code, results := accessCode(testSecret), make(chan error, maxAgentCallsAtOnce+1)
	for range maxAgentCallsAtOnce + 1 {
		go func() {
			_, err := f.relay.call(context.Background(), code, "list_projects", "{}", f.relay.memory.reserve("", 0))
			results <- err
		}()
	}
	if err := <-results; err != errTooMany {
		t.Errorf("one call too many at once: %v", err)
	}
	for range maxAgentCallsAtOnce {
		if err := <-results; err != errNoTab {
			t.Errorf("the others: %v", err)
		}
	}
	now := time.Now()
	allowed := 0
	for range 3 * agentCallBurst {
		if f.relay.codes.allow("other", now) {
			allowed++
		}
	}
	if allowed != agentCallBurst {
		t.Errorf("%d calls at once", allowed)
	}
	// Codes that nobody uses any more do not pile up.
	f.relay.codes.allow("last", now.Add(time.Minute))
	if n := len(f.relay.codes.users); n != 1 {
		t.Errorf("%d codes are remembered", n)
	}
}

func TestLimitsOnSizes(t *testing.T) {
	f := newAgentFixture(t)
	f.relay.waitForAnswer = 5 * time.Second
	ask := func(answer agentAnswer) agentAnswer {
		memory := f.relay.memory.reserve("", minAgentCallBytes)
		defer memory.release()
		go func() {
			call, err := f.relay.await(context.Background(), tabIdentity{code: "c"})
			if err != nil || call == nil {
				t.Errorf("await: %v, %v", call, err)
				return
			}
			f.relay.answer("c", call.Id, answer)
		}()
		got, err := f.relay.call(context.Background(), "c", "list_tasks", "{}", memory)
		if err != nil {
			t.Error(err)
		}
		return got
	}
	largest := strings.Repeat("x", maxAgentAnswerBytes)
	if got := ask(agentAnswer{text: largest}); got.text != largest {
		t.Error("the largest answer was not passed on")
	}
	if got := ask(agentAnswer{text: largest + "x"}); got.text != errTooLarge.Error() || !got.isError {
		t.Errorf("a larger one: %.50q", got.text)
	}
	release := f.holdMemory(t, maxAgentBytes-minAgentCallBytes)
	if got := ask(agentAnswer{text: largest}); got.text != errTooMany.Error() || !got.isError {
		t.Errorf("without room: %.50q", got.text)
	}
	if f.relay.memory.reserve("", 2*minAgentCallBytes) != nil {
		t.Error("more than there is was reserved")
	}
	release()
	release()
	if left := f.memoryLeft(); left != maxAgentBytes {
		t.Errorf("%d bytes left", left)
	}
}

func TestOneVisitorCannotUseUpTheMemory(t *testing.T) {
	budget := newAgentRelay().memory
	first := budget.reserve("a", maxAgentBytesPerAddress)
	if first == nil {
		t.Fatal("a visitor did not get its share")
	}
	if budget.reserve("a", 1) != nil || first.add(1) {
		t.Error("a visitor got more than its share")
	}
	second := budget.reserve("b", minAgentCallBytes)
	if second == nil {
		t.Fatal("another visitor got nothing")
	}
	first.release()
	if again := budget.reserve("a", maxAgentBytesPerAddress); again == nil {
		t.Error("the share was not given back")
	} else {
		again.release()
	}
	second.release()
	if len(budget.addresses) != 0 || budget.left != maxAgentBytes {
		t.Errorf("still held: %v, %d left", budget.addresses, budget.left)
	}
}

func TestMCPRefusals(t *testing.T) {
	f := newAgentFixture(t)
	code := accessCode(testSecret)
	message := `{"jsonrpc":"2.0","id":1,"method":"tools/list"}`
	post := func(body string, headers ...string) (int, http.Header, string) {
		t.Helper()
		r, _ := http.NewRequest("POST", f.url, strings.NewReader(body))
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("Accept", "application/json, text/event-stream")
		r.Header.Set("Authorization", "Bearer "+code)
		for i := 0; i < len(headers); i += 2 {
			if r.Header.Set(headers[i], headers[i+1]); headers[i+1] == "" {
				r.Header.Del(headers[i])
			}
		}
		response, err := http.DefaultClient.Do(r)
		if err != nil {
			t.Fatal(err)
		}
		defer response.Body.Close()
		content, _ := io.ReadAll(response.Body)
		return response.StatusCode, response.Header, string(content)
	}
	own := "http://" + strings.TrimSuffix(strings.TrimPrefix(f.url, "http://"), "/mcp")
	for _, c := range []struct {
		what    string
		body    string
		headers []string
		want    int
	}{
		{"an agent", message, nil, 200},
		{"the site itself", message, []string{"Origin", own}, 200},
		{"another website", message, []string{"Origin", "https://elsewhere.test"}, 403},
		{"a page without an origin", message, []string{"Origin", "null"}, 403},
		{"no code", message, []string{"Authorization", ""}, 401},
		{"not a code", message, []string{"Authorization", "Bearer abc"}, 401},
		{"a batch", " [" + message + "]", nil, 400},
		{"too large", strings.Repeat(" ", maxAgentCallBytes) + message, nil, 413},
	} {
		status, headers, body := post(c.body, c.headers...)
		if status != c.want {
			t.Errorf("%s: %d %s", c.what, status, body)
		}
		if headers.Get("Access-Control-Allow-Origin") != "" {
			t.Errorf("%s: %v", c.what, headers)
		}
	}
	waitUntil(t, "memory is given back", func() bool { return f.memoryLeft() == maxAgentBytes })

	release := f.holdMemory(t, maxAgentBytes)
	if status, _, _ := post(message); status != 503 {
		t.Errorf("without memory: %d", status)
	}
	release()
	limited := false
	for range 2 * requestBurst {
		status, _, _ := post(message, "Authorization", "", visitorHeader, "192.0.2.7")
		limited = limited || status == 429
	}
	if !limited {
		t.Error("guessing codes is not limited")
	}
	if status, _, _ := post(message, visitorHeader, "192.0.2.8"); status != 200 {
		t.Errorf("another visitor: %d", status)
	}
}

func TestToolDefinitions(t *testing.T) {
	for _, tool := range agentTools.Tools {
		var schema struct{ Type string }
		if json.Unmarshal(tool.InputSchema, &schema) != nil || schema.Type != "object" || tool.Description == "" || tool.Annotations == nil {
			t.Errorf("%s is not complete", tool.Name)
		}
		if strings.HasPrefix(tool.Name, "list_") || strings.HasPrefix(tool.Name, "get_") {
			if !tool.Annotations.ReadOnlyHint {
				t.Errorf("%s only reads", tool.Name)
			}
		} else if tool.Annotations.ReadOnlyHint || tool.Annotations.DestructiveHint == nil {
			t.Errorf("%s changes something", tool.Name)
		}
	}
}

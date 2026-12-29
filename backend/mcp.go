package main

import (
	"bytes"
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"
	"net/url"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

// The tools and their descriptions come from shared/agent-tools.json. The tab
// checks the arguments against the same file.
//
//go:embed gen/agent-tools.json
var agentToolsJSON []byte

type agentTool struct {
	Name        string               `json:"name"`
	Title       string               `json:"title"`
	Description string               `json:"description"`
	InputSchema json.RawMessage      `json:"inputSchema"`
	Annotations *mcp.ToolAnnotations `json:"annotations"`
}

var agentTools = func() (file struct {
	Instructions string      `json:"instructions"`
	Tools        []agentTool `json:"tools"`
}) {
	if err := json.Unmarshal(agentToolsJSON, &file); err != nil {
		panic(err)
	}
	return file
}()

// newMCPServer serves /mcp, the only address that agents use. It answers what
// the tools are itself, and passes every call of one to the tab.
func newMCPServer(relay *agentRelay) *http.Server {
	mux := http.NewServeMux()
	mux.Handle("/mcp", guardMCP(relay, mcp.NewStreamableHTTPHandler(relay.serverFor, &mcp.StreamableHTTPOptions{
		Stateless: true, JSONResponse: true, MaxRequestBodyBytes: maxAgentCallBytes, PropagateRequestCancellation: true,
	})))
	return &http.Server{
		Handler: mux, MaxHeaderBytes: 16 << 10,
		ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 15 * time.Second, IdleTimeout: 2 * time.Minute,
		WriteTimeout: 15*time.Second + agentWaitForTab + agentWaitForAnswer + 15*time.Second,
		// It could contain what an agent sent.
		ErrorLog: log.New(io.Discard, "", 0),
	}
}

type agentRequestKey struct{}
type agentRequest struct {
	code   string
	memory *reservation
}

// guardMCP refuses a request before anything of it is kept in memory.
func guardMCP(relay *agentRelay, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !ownOrigin(r) {
			http.Error(w, "requests from other websites are not allowed", http.StatusForbidden)
			return
		}
		address := visitor(r.Header.Values(visitorHeader))
		if !relay.visitors.allow(address, time.Now()) {
			w.Header().Set("Retry-After", "5")
			http.Error(w, "too many requests, wait a moment", http.StatusTooManyRequests)
			return
		}
		code, ok := bearerSecret(r.Header.Values("Authorization"))
		if !ok {
			w.Header().Set("WWW-Authenticate", "Bearer")
			http.Error(w, "send the access code from SoloBoard as Authorization: Bearer <access code>", http.StatusUnauthorized)
			return
		}
		size := int(min(max(r.ContentLength, minAgentCallBytes), maxAgentCallBytes))
		if r.ContentLength < 0 {
			size = maxAgentCallBytes
		}
		memory := relay.memory.reserve(address, size)
		if memory == nil {
			w.Header().Set("Retry-After", "5")
			http.Error(w, "the server is busy, wait a moment", http.StatusServiceUnavailable)
			return
		}
		defer memory.release()
		body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxAgentCallBytes))
		if tooLarge := (*http.MaxBytesError)(nil); errors.As(err, &tooLarge) {
			http.Error(w, "a call can be up to 256 KiB", http.StatusRequestEntityTooLarge)
			return
		} else if err != nil {
			http.Error(w, "the request could not be read", http.StatusBadRequest)
			return
		}
		// One small request could otherwise ask for thousands of answers. The
		// protocol no longer has batches.
		if bytes.HasPrefix(bytes.TrimLeft(body, " \t\r\n"), []byte("[")) {
			http.Error(w, "send one message at a time", http.StatusBadRequest)
			return
		}
		r = r.WithContext(context.WithValue(r.Context(), agentRequestKey{}, agentRequest{code, memory}))
		r.Body = io.NopCloser(bytes.NewReader(body))
		next.ServeHTTP(w, r)
	})
}

// ownOrigin refuses pages of other websites. Agents send no Origin.
func ownOrigin(r *http.Request) bool {
	for _, value := range r.Header.Values("Origin") {
		if origin, err := url.Parse(value); err != nil || origin.Host == "" || origin.Host != r.Host {
			return false
		}
	}
	return true
}

// serverFor makes the MCP server of one request, which knows its access code.
func (r *agentRelay) serverFor(request *http.Request) *mcp.Server {
	server := mcp.NewServer(&mcp.Implementation{Name: "soloboard", Title: "SoloBoard", Version: "1"}, &mcp.ServerOptions{
		Instructions: agentTools.Instructions, Capabilities: &mcp.ServerCapabilities{Tools: &mcp.ToolCapabilities{}},
	})
	ctx := request.Context()
	from, _ := ctx.Value(agentRequestKey{}).(agentRequest)
	for _, tool := range agentTools.Tools {
		server.AddTool(&mcp.Tool{Name: tool.Name, Title: tool.Title, Description: tool.Description, InputSchema: tool.InputSchema, Annotations: tool.Annotations},
			func(_ context.Context, call *mcp.CallToolRequest) (*mcp.CallToolResult, error) {
				arguments := string(call.Params.Arguments)
				if arguments == "" || arguments == "null" {
					arguments = "{}"
				}
				answer, err := r.call(ctx, from.code, tool.Name, arguments, from.memory)
				if err == errNoAnswer && !tool.Annotations.ReadOnlyHint {
					err = errUncertain
				}
				if err != nil {
					answer = agentAnswer{err.Error(), true}
				}
				return &mcp.CallToolResult{Content: []mcp.Content{&mcp.TextContent{Text: answer.text}}, IsError: answer.isError}, nil
			})
	}
	return server
}

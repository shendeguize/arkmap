package arkmap

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

type autoSnapshotRoundTripFunc func(*http.Request) (*http.Response, error)

func (f autoSnapshotRoundTripFunc) RoundTrip(req *http.Request) (*http.Response, error) {
	return f(req)
}

// autoReviewGitHubClient must only ever send credentialed requests to the
// production GitHub API or an explicitly supported loopback mock. Any other
// GITHUB_API_URL value is ignored instead of being applied verbatim.
func TestAutoReviewGitHubClientRejectsUntrustedHost(t *testing.T) {
	cases := []struct {
		name string
		raw  string
		want string
	}{
		{"empty", "", "https://api.github.com"},
		{"untrusted https", "https://evil.example", "https://api.github.com"},
		{"untrusted suffix", "http://127.0.0.1.evil.example", "https://api.github.com"},
		{"untrusted private ip", "http://10.0.0.1:8080", "https://api.github.com"},
		{"untrusted credentials", "https://user:pass@127.0.0.1:8080", "https://api.github.com"},
		{"untrusted ftp", "ftp://127.0.0.1", "https://api.github.com"},
		{"loopback 127", "http://127.0.0.1:8080/", "http://127.0.0.1:8080"},
		{"loopback localhost", "http://localhost:9000", "http://localhost:9000"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Setenv("GITHUB_API_URL", tc.raw)
			client := autoReviewGitHubClient(DefaultRepo, "test-token-not-real")
			if client.BaseURL != tc.want {
				t.Fatalf("GITHUB_API_URL=%q => BaseURL %q, want %q", tc.raw, client.BaseURL, tc.want)
			}
			if client.HTTP == nil {
				t.Fatal("client HTTP must be initialized")
			}
		})
	}
}

// A rejected destination must not receive the bearer token even after the
// client is used; the request goes to the fixed production base instead.
func TestAutoReviewGitHubClientNeverSendsTokenToUntrustedHost(t *testing.T) {
	t.Setenv("GITHUB_API_URL", "https://evil.example")
	client := autoReviewGitHubClient(DefaultRepo, "test-token-not-real")
	var seenHost atomic.Value
	client.HTTP = &http.Client{
		Timeout: time.Second,
		Transport: autoSnapshotRoundTripFunc(func(req *http.Request) (*http.Response, error) {
			seenHost.Store(req.URL.Host)
			if req.URL.Host != "api.github.com" {
				t.Fatalf("request escaped to untrusted host %q", req.URL.Host)
			}
			return &http.Response{
				StatusCode: http.StatusOK,
				Body:       io.NopCloser(strings.NewReader(`{}`)),
				Header:     make(http.Header),
			}, nil
		}),
	}
	if _, _, err := client.Do("GET", "/repos/"+DefaultRepo+"/issues/1", nil); err != nil {
		t.Fatalf("Do: %v", err)
	}
	if got := seenHost.Load(); got != "api.github.com" {
		t.Fatalf("request host = %v, want api.github.com", got)
	}
}

// Loopback mocks (httptest) must keep working through GITHUB_API_URL, with the
// request reaching the mock server and carrying the expected API headers.
func TestAutoReviewGitHubClientAllowsLoopbackMock(t *testing.T) {
	var gotPath, gotAuth string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotPath = r.URL.Path
		gotAuth = r.Header.Get("Authorization")
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"number":1,"state":"open"}`))
	}))
	defer srv.Close()
	t.Setenv("GITHUB_API_URL", srv.URL)
	client := autoReviewGitHubClient(DefaultRepo, "test-token-not-real")
	if client.BaseURL != srv.URL {
		t.Fatalf("BaseURL = %q, want loopback %q", client.BaseURL, srv.URL)
	}
	if _, _, err := client.Do("GET", "/repos/"+DefaultRepo+"/issues/1", nil); err != nil {
		t.Fatalf("Do: %v", err)
	}
	if gotPath != "/repos/"+DefaultRepo+"/issues/1" {
		t.Fatalf("path = %q", gotPath)
	}
	if gotAuth != "Bearer test-token-not-real" {
		t.Fatalf("Authorization = %q", gotAuth)
	}
}

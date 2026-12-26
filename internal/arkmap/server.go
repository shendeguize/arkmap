package arkmap

import (
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"
)

type Server struct {
	Root        string
	Addr        string
	Cloud       *CloudService
	GitHubRepo  string
	GitHubToken string
	DryRun      bool
}

func NewServer(root string) *Server {
	return &Server{
		Root:        root,
		Addr:        "127.0.0.1:8787",
		Cloud:       NewCloudService(),
		GitHubRepo:  envOr("GITHUB_REPO", DefaultRepo),
		GitHubToken: os.Getenv("GITHUB_ISSUE_TOKEN"),
		DryRun:      os.Getenv("ARKMAP_DRY_RUN") == "1",
	}
}

func envOr(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}

func (s *Server) Handler() http.Handler {
	reviewDir := filepath.Join(s.Root, "review")
	distDir := filepath.Join(s.Root, "dist")
	mux := http.NewServeMux()
	mux.HandleFunc("/healthz", func(w http.ResponseWriter, r *http.Request) {
		writeJSONResponse(w, http.StatusOK, map[string]any{
			"ok":      true,
			"service": "arkmap-go",
			"time":    NowISO(time.Now()),
		})
	})
	mux.HandleFunc("/api/submit", s.handleSubmit)
	mux.Handle("/dist/", http.StripPrefix("/dist/", cacheMiddleware(http.FileServer(http.Dir(distDir)), "public, max-age=300")))
	mux.Handle("/", cacheMiddleware(http.FileServer(http.Dir(reviewDir)), "no-cache"))
	return securityHeaders(mux)
}

func (s *Server) handleSubmit(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodOptions {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	if r.Method != http.MethodPost {
		writeJSONResponse(w, http.StatusMethodNotAllowed, map[string]any{"ok": false, "code": "METHOD_NOT_ALLOWED", "message": "POST only"})
		return
	}
	defer r.Body.Close()
	body := http.MaxBytesReader(w, r.Body, 64*1024)
	var event CloudSubmission
	dec := json.NewDecoder(body)
	if err := dec.Decode(&event); err != nil {
		writeJSONResponse(w, http.StatusBadRequest, CloudResult{OK: false, Code: "INVALID_JSON", Message: "请求 JSON 不合法"})
		return
	}
	identity := r.Header.Get("X-Forwarded-For")
	if identity == "" {
		identity = r.RemoteAddr
	}
	if host, _, err := net.SplitHostPort(identity); err == nil {
		identity = host
	}
	if s.Cloud == nil {
		s.Cloud = NewCloudService()
	}
	if s.GitHubToken != "" && !s.DryRun && s.Cloud.CreateIssue == nil {
		client := NewGitHubClientExact(s.GitHubRepo, s.GitHubToken)
		s.Cloud.CreateIssue = func(e CloudSubmission, title, body string, labels []string) (int, string, error) {
			return client.CreateIssue(title, body, labels)
		}
	}
	result := s.Cloud.Submit(event, identity)
	writeJSONResponse(w, http.StatusOK, result)
}

func writeJSONResponse(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	b, _ := json.Marshal(v)
	_, _ = w.Write(append(b, '\n'))
}

func securityHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Referrer-Policy", "strict-origin-when-cross-origin")
		w.Header().Set("Access-Control-Allow-Origin", "*")
		w.Header().Set("Access-Control-Allow-Headers", "Content-Type")
		w.Header().Set("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
		next.ServeHTTP(w, r)
	})
}

func cacheMiddleware(next http.Handler, cacheControl string) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasSuffix(r.URL.Path, ".json") || strings.HasSuffix(r.URL.Path, ".js") || strings.HasSuffix(r.URL.Path, ".css") || strings.HasSuffix(r.URL.Path, ".html") {
			w.Header().Set("Cache-Control", cacheControl)
		}
		next.ServeHTTP(w, r)
	})
}

func (s *Server) ListenAndServe() error {
	if s.Addr == "" {
		s.Addr = "127.0.0.1:8787"
	}
	fmt.Printf("arkmap Go server listening on http://%s\n", s.Addr)
	fmt.Println("  /healthz")
	fmt.Println("  /api/submit  (POST CloudSubmission JSON; dry-run unless GITHUB_ISSUE_TOKEN is set)")
	fmt.Println("  /            review/ collaboration hub")
	fmt.Println("  /dist/       generated static data for mini-program/CDN")
	return http.ListenAndServe(s.Addr, s.Handler())
}

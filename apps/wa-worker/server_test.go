package main

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
)

const testSecret = "test-secret-at-least-24-characters"
const testChannel = "0b9f3c2e-1d4a-4c8e-9f00-123456789abc"

type fakeSessions struct {
	mu        sync.Mutex
	sent      []string
	files     []FileLink
	sendErr   error
	started   []string
	loggedOut []string
}

func (f *fakeSessions) Snapshot(string) Snapshot {
	qr := "2@abc,def,ghi"
	return Snapshot{Status: StatusQR, QR: &qr}
}
func (f *fakeSessions) Start(_ context.Context, id string) (Snapshot, error) {
	f.mu.Lock()
	f.started = append(f.started, id)
	f.mu.Unlock()
	return f.Snapshot(id), nil
}
func (f *fakeSessions) Logout(_ context.Context, id string) error {
	f.loggedOut = append(f.loggedOut, id)
	return nil
}
func (f *fakeSessions) Groups(context.Context, string) ([]Group, error) {
	return []Group{{JID: "120363012345678901@g.us", Name: "Team", Size: 4}}, nil
}
func (f *fakeSessions) Send(_ context.Context, _, to, text string) (string, error) {
	if f.sendErr != nil {
		return "", f.sendErr
	}
	f.sent = append(f.sent, to+"|"+text)
	return "3EB0ABC", nil
}
func (f *fakeSessions) SendFiles(_ context.Context, _, _, _ string, files []FileLink) (string, error) {
	f.files = files
	return "3EB0DEF", nil
}
func (f *fakeSessions) Retries(string) []RetryEvent {
	id := "3EB0ABC"
	return []RetryEvent{{At: "2026-12-21T00:00:00.000Z", Step: "resend", ID: &id, Detail: "from lid device 3"}}
}

// fakeStore keeps state in memory (tests only).
type fakeStore struct {
	mu       sync.Mutex
	channels []Channel
	auth     map[string]map[string]string
	states   []string
	inbound  []string
	receipts []string
	media    []MediaInfo
	cleared  []string
}

func (s *fakeStore) Read(_ context.Context, channelID string, keys []string) (map[string]string, error) {
	out := map[string]string{}
	for _, k := range keys {
		if v, ok := s.auth[channelID][k]; ok {
			out[k] = v
		}
	}
	return out, nil
}
func (s *fakeStore) Clear(_ context.Context, id string) error {
	s.cleared = append(s.cleared, id)
	return nil
}
func (s *fakeStore) PruneSent(context.Context, int) (int, error) { return 0, nil }
func (s *fakeStore) SetState(_ context.Context, id string, status QrStatus, _, _ *string) error {
	s.mu.Lock()
	s.states = append(s.states, id+":"+string(status))
	s.mu.Unlock()
	return nil
}
func (s *fakeStore) Channels(context.Context) ([]Channel, error) { return s.channels, nil }
func (s *fakeStore) Inbound(_ context.Context, _, from string, _ *string, body, id string) error {
	s.inbound = append(s.inbound, from+"|"+body+"|"+id)
	return nil
}
func (s *fakeStore) GroupInbound(_ context.Context, _, group string, _, _ *string, body, id string) error {
	s.inbound = append(s.inbound, group+"|"+body+"|"+id)
	return nil
}
func (s *fakeStore) Receipt(_ context.Context, id, status string) error {
	s.receipts = append(s.receipts, id+":"+status)
	return nil
}
func (s *fakeStore) InboundMedia(_ context.Context, _, _ string, m MediaInfo) error {
	s.media = append(s.media, m)
	return nil
}

type testAPI struct {
	srv      *httptest.Server
	sessions *fakeSessions
	store    *fakeStore
	download func(ctx context.Context, ref *mediaRefFields, kind string, maxBytes int64) ([]byte, error)
}

func newTestAPI(t *testing.T) *testAPI {
	t.Helper()
	api := &testAPI{sessions: &fakeSessions{}, store: &fakeStore{channels: []Channel{{ID: testChannel, Status: "disconnected"}}}}
	server := &Server{
		Sessions: api.sessions, Store: api.store, Secret: testSecret, Sealer: testSealer(t),
		Download: func(ctx context.Context, ref *mediaRefFields, kind string, maxBytes int64) ([]byte, error) {
			return api.download(ctx, ref, kind, maxBytes)
		},
	}
	api.srv = httptest.NewServer(server)
	t.Cleanup(api.srv.Close)
	return api
}

func (a *testAPI) call(t *testing.T, method, path, auth, body string) (int, map[string]any, []byte) {
	t.Helper()
	req, _ := http.NewRequest(method, a.srv.URL+path, strings.NewReader(body))
	if auth != "" {
		req.Header.Set("Authorization", "Bearer "+auth)
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	raw, _ := io.ReadAll(res.Body)
	out := map[string]any{}
	_ = json.Unmarshal(raw, &out)
	return res.StatusCode, out, raw
}

func TestHealthAndAuth(t *testing.T) {
	a := newTestAPI(t)
	if code, body, _ := a.call(t, "GET", "/health", "", ""); code != 200 || body["ok"] != true {
		t.Fatalf("health: %d %v", code, body)
	}
	for _, auth := range []string{"", "wrong", testSecret + "x"} {
		if code, body, _ := a.call(t, "GET", "/sessions/"+testChannel, auth, ""); code != 401 || body["error"] != "Unauthorized" {
			t.Fatalf("auth %q: %d %v", auth, code, body)
		}
	}
}

func TestRoutes(t *testing.T) {
	a := newTestAPI(t)
	for _, p := range []string{"/sessions/not-a-uuid", "/sessions/" + testChannel + "/nope", "/other"} {
		if code, body, _ := a.call(t, "GET", p, testSecret, ""); code != 404 || body["error"] != "Not found" {
			t.Fatalf("%s: %d %v", p, code, body)
		}
	}
	if code, body, _ := a.call(t, "DELETE", "/sessions/"+testChannel, testSecret, ""); code != 405 || body["error"] != "Method not allowed" {
		t.Fatalf("405: %d %v", code, body)
	}
	// Status: the same shape as before (status, qr, phone, error), the QR as WhatsApp's raw string.
	code, _, raw := a.call(t, "GET", "/sessions/"+strings.ToUpper(testChannel), testSecret, "")
	if code != 200 || string(raw) != `{"status":"qr","qr":"2@abc,def,ghi","phone":null,"error":null}`+"\n" {
		t.Fatalf("status: %d %s", code, raw)
	}
	code, body, _ := a.call(t, "GET", "/sessions/"+testChannel+"/groups", testSecret, "")
	if groups, _ := body["groups"].([]any); code != 200 || len(groups) != 1 {
		t.Fatalf("groups: %d %v", code, body)
	}
	code, body, _ = a.call(t, "GET", "/sessions/"+testChannel+"/retries", testSecret, "")
	if events, _ := body["events"].([]any); code != 200 || body["engine"] != "whatsmeow" || len(events) != 1 {
		t.Fatalf("retries: %d %v", code, body)
	}
}

func TestStartAndLogout(t *testing.T) {
	a := newTestAPI(t)
	unknown := "11111111-2222-4333-8444-555555555555"
	if code, body, _ := a.call(t, "POST", "/sessions/"+unknown+"/start", testSecret, ""); code != 404 || body["error"] != "Unknown WhatsApp (QR) channel" {
		t.Fatalf("unknown: %d %v", code, body)
	}
	if code, body, _ := a.call(t, "POST", "/sessions/"+testChannel+"/start", testSecret, ""); code != 200 || body["status"] != "qr" {
		t.Fatalf("start: %d %v", code, body)
	}
	if code, body, _ := a.call(t, "POST", "/sessions/"+testChannel+"/logout", testSecret, ""); code != 200 || body["ok"] != true {
		t.Fatalf("logout: %d %v", code, body)
	}
	if len(a.sessions.started) != 1 || len(a.sessions.loggedOut) != 1 {
		t.Fatal("not called")
	}
}

func TestSend(t *testing.T) {
	a := newTestAPI(t)
	p := "/sessions/" + testChannel + "/send"
	if code, body, _ := a.call(t, "POST", p, testSecret, `{"to":"+919876543210","text":"Hi there"}`); code != 200 || body["id"] != "3EB0ABC" {
		t.Fatalf("send: %d %v", code, body)
	}
	for _, bad := range []string{`{"to":"+91","text":"  "}`, `{"to":"+91","text":"` + strings.Repeat("a", 4097) + `"}`, `{}`} {
		if code, body, _ := a.call(t, "POST", p, testSecret, bad); code != 422 || body["error"] != "Write a message (up to 4096 characters)." {
			t.Fatalf("422: %d %v", code, body)
		}
	}
	// 4096 emoji are 8192 UTF-16 units, as JavaScript counts: too long.
	if code, _, _ := a.call(t, "POST", p, testSecret, `{"to":"+91","text":"`+strings.Repeat("🚀", 2049)+`"}`); code != 422 {
		t.Fatalf("emoji length: %d", code)
	}
	a.sessions.sendErr = errNotLinked
	if code, body, _ := a.call(t, "POST", p, testSecret, `{"to":"+919876543210","text":"Hi"}`); code != 409 || body["error"] != errNotLinked.Error() {
		t.Fatalf("409: %d %v", code, body)
	}
	if code, body, _ := a.call(t, "POST", p, testSecret, `{"text":"`+strings.Repeat("a", maxJSONBody)+`"}`); code != 500 || body["error"] != "Something went wrong in the WhatsApp worker." {
		t.Fatalf("too much: %d %v", code, body)
	}
	if code, _, _ := a.call(t, "POST", p, testSecret, `not json`); code != 500 {
		t.Fatalf("bad json: %d", code)
	}
}

func TestSendFiles(t *testing.T) {
	a := newTestAPI(t)
	p := "/sessions/" + testChannel + "/send-files"
	body := `{"to":"+919876543210","text":"see","files":[{"url":"https://x/a","contentType":"image/png","filename":"a.png"},{"url":"https://x/b","contentType":"application/pdf"}]}`
	if code, out, _ := a.call(t, "POST", p, testSecret, body); code != 200 || out["id"] != "3EB0DEF" {
		t.Fatalf("send-files: %d %v", code, out)
	}
	if len(a.sessions.files) != 2 || a.sessions.files[0].Filename != "a.png" || a.sessions.files[1].Filename != "file" {
		t.Fatalf("files: %+v", a.sessions.files)
	}
	if code, out, _ := a.call(t, "POST", p, testSecret, `{"files":[]}`); code != 422 || out["error"] != "Attach between 1 and 5 files." {
		t.Fatalf("no files: %d %v", code, out)
	}
	six := `{"files":[{},{},{},{},{},{}]}`
	if code, _, _ := a.call(t, "POST", p, testSecret, six); code != 422 {
		t.Fatalf("six files: %d", code)
	}
	long := `{"text":"` + strings.Repeat("a", 1025) + `","files":[{}]}`
	if code, out, _ := a.call(t, "POST", p, testSecret, long); code != 422 || out["error"] != "A caption can be up to 1024 characters." {
		t.Fatalf("caption: %d %v", code, out)
	}
}

func TestMedia(t *testing.T) {
	a := newTestAPI(t)
	p := "/sessions/" + testChannel + "/media"
	s := testSealer(t)
	key := make([]byte, 32)
	_, _ = rand.Read(key)
	raw, _ := json.Marshal(mediaRefFields{DirectPath: "/d", MediaKey: key})
	sealed, _ := s.Seal(string(raw))
	var gotMax int64
	a.download = func(_ context.Context, ref *mediaRefFields, kind string, maxBytes int64) ([]byte, error) {
		gotMax = maxBytes
		switch ref.DirectPath {
		case "/big":
			return nil, errMediaTooBig
		case "/gone":
			return nil, errMediaGone
		case "/fail":
			return nil, errors.New("boom")
		}
		return []byte("file-bytes"), nil
	}
	req := func(kind, raw string, max any) string {
		b, _ := json.Marshal(map[string]any{"kind": kind, "raw": raw, "maxBytes": max})
		return string(b)
	}
	code, _, body := a.call(t, "POST", p, testSecret, req("image", sealed, 1e12))
	if code != 200 || string(body) != "file-bytes" || gotMax != FileMaxBytes {
		t.Fatalf("media: %d %q max %d", code, body, gotMax)
	}
	if code, out, _ := a.call(t, "POST", p, testSecret, req("gif", sealed, 10)); code != 422 || out["error"] != "Unknown kind of file" {
		t.Fatalf("kind: %d %v", code, out)
	}
	if code, out, _ := a.call(t, "POST", p, testSecret, req("image", "v1.x.y.z", 10)); code != 410 || out["error"] != "That file reference can't be opened." {
		t.Fatalf("bad ref: %d %v", code, out)
	}
	for path, want := range map[string]int{"/big": 413, "/gone": 410, "/fail": 502} {
		raw, _ := json.Marshal(mediaRefFields{DirectPath: path, MediaKey: key})
		sealed, _ := s.Seal(string(raw))
		if code, _, _ := a.call(t, "POST", p, testSecret, req("document", sealed, 10)); code != want {
			t.Fatalf("%s: %d, want %d", path, code, want)
		}
	}
}

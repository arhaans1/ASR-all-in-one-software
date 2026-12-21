package main

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"regexp"
	"strings"
)

// The worker's HTTP API (called only by the app, with WHATSAPP_WORKER_SECRET as a bearer token). The same routes and
// answers as the Node worker had (apps/worker/src/server.ts), so the app (packages/core/src/whatsapp-qr.ts) is unchanged:
//
//	GET  /health                         no auth
//	POST /sessions/:channelId/start      start linking: returns { status, qr, phone, error }
//	GET  /sessions/:channelId            current status and QR
//	POST /sessions/:channelId/logout     unlink and forget
//	GET  /sessions/:channelId/groups     the groups the number is in → { groups: [{ jid, name, size }] }
//	GET  /sessions/:channelId/retries    what happened to recipients' retry receipts (newest first; ids, no numbers)
//	                                     → { engine: "whatsmeow", events: [{ at, step, id, detail }] }
//	POST /sessions/:channelId/send       { to, text } → { id }   (to: a phone with country code, or a group id …@g.us)
//	POST /sessions/:channelId/send-files { to, text, files: [{ url, filename, contentType }] } → { id }
//	POST /sessions/:channelId/media      { kind, raw, maxBytes } → the incoming file's bytes (413 too big, 410 gone)

var (
	uuidPattern  = regexp.MustCompile(`(?i)^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)
	routePattern = regexp.MustCompile(`^/sessions/([^/]+)(?:/(start|logout|send|send-files|media|groups|retries))?$`)
)

const maxJSONBody = 64_000

// Server is the HTTP API.
type Server struct {
	Sessions Sessions
	Store    Store
	Secret   string
	Sealer   *Sealer
	Download MediaDownloader
	Logf     func(format string, args ...any)
}

func writeJSON(w http.ResponseWriter, status int, body any) {
	w.Header().Set("content-type", "application/json")
	w.Header().Set("cache-control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(body)
}

func errorBody(msg string) map[string]string { return map[string]string{"error": msg} }

func (s *Server) authorized(r *http.Request) bool {
	header := r.Header.Get("Authorization")
	given := ""
	if strings.HasPrefix(header, "Bearer ") {
		given = header[7:]
	}
	return len(given) == len(s.Secret) && subtle.ConstantTimeCompare([]byte(given), []byte(s.Secret)) == 1
}

var errTooMuch = errors.New("Too much data")

func readJSON(r *http.Request) (map[string]any, error) {
	b, err := io.ReadAll(io.LimitReader(r.Body, maxJSONBody+1))
	if err != nil {
		return nil, err
	}
	if len(b) > maxJSONBody {
		return nil, errTooMuch
	}
	out := map[string]any{}
	if len(b) == 0 {
		return out, nil
	}
	if err := json.Unmarshal(b, &out); err != nil {
		return nil, err
	}
	return out, nil
}

// str reads a field as JavaScript's String(x ?? "") would for the values the app sends.
func str(body map[string]any, key string) string {
	switch v := body[key].(type) {
	case nil:
		return ""
	case string:
		return v
	case float64:
		return strings.TrimSuffix(strings.TrimRight(fmt.Sprintf("%f", v), "0"), ".")
	case bool:
		if v {
			return "true"
		}
		return "false"
	}
	return ""
}

// jsLen counts as JavaScript's string length does (UTF-16 code units), for the same limits as before.
func jsLen(s string) int {
	n := 0
	for _, r := range s {
		if r >= 0x10000 {
			n += 2
		} else {
			n++
		}
	}
	return n
}

func (s *Server) logSendError(channelID string, err error) {
	if s.Logf != nil {
		s.Logf("send failed %s %s", channelID, Redact(err.Error()))
	}
}

func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	defer func() {
		if rec := recover(); rec != nil {
			if s.Logf != nil {
				s.Logf("request failed: %v", rec)
			}
			writeJSON(w, 500, errorBody("Something went wrong in the WhatsApp worker."))
		}
	}()
	if r.Method == http.MethodGet && r.URL.Path == "/health" {
		writeJSON(w, 200, map[string]bool{"ok": true})
		return
	}
	if !s.authorized(r) {
		writeJSON(w, 401, errorBody("Unauthorized"))
		return
	}
	m := routePattern.FindStringSubmatch(r.URL.Path)
	if m == nil || !uuidPattern.MatchString(m[1]) {
		writeJSON(w, 404, errorBody("Not found"))
		return
	}
	channelID, action := strings.ToLower(m[1]), m[2]
	ctx := r.Context()

	if r.Method == http.MethodGet {
		switch action {
		case "":
			writeJSON(w, 200, s.Sessions.Snapshot(channelID))
			return
		case "retries":
			writeJSON(w, 200, map[string]any{"engine": "whatsmeow", "events": s.Sessions.Retries(channelID)})
			return
		case "groups":
			groups, err := s.Sessions.Groups(ctx, channelID)
			if err != nil {
				writeJSON(w, 409, errorBody(err.Error()))
				return
			}
			writeJSON(w, 200, map[string]any{"groups": groups})
			return
		}
	}
	if r.Method != http.MethodPost {
		writeJSON(w, 405, errorBody("Method not allowed"))
		return
	}
	switch action {
	case "start":
		// Only channels the app created (kind whatsapp_qr) can be started.
		channels, err := s.Store.Channels(ctx)
		if err != nil {
			s.fail(w, err)
			return
		}
		known := false
		for _, c := range channels {
			if strings.EqualFold(c.ID, channelID) {
				known = true
				break
			}
		}
		if !known {
			writeJSON(w, 404, errorBody("Unknown WhatsApp (QR) channel"))
			return
		}
		// Linking outlives the request: it keeps going after the answer is sent.
		snap, err := s.Sessions.Start(context.WithoutCancel(ctx), channelID)
		if err != nil {
			s.fail(w, err)
			return
		}
		writeJSON(w, 200, snap)
	case "logout":
		if err := s.Sessions.Logout(context.WithoutCancel(ctx), channelID); err != nil {
			s.fail(w, err)
			return
		}
		writeJSON(w, 200, map[string]bool{"ok": true})
	case "send":
		body, err := readJSON(r)
		if err != nil {
			s.fail(w, err)
			return
		}
		to, text := str(body, "to"), str(body, "text")
		if strings.TrimSpace(text) == "" || jsLen(text) > 4096 {
			writeJSON(w, 422, errorBody("Write a message (up to 4096 characters)."))
			return
		}
		id, err := s.Sessions.Send(ctx, channelID, to, text)
		if err != nil {
			s.logSendError(channelID, err)
			writeJSON(w, 409, errorBody(err.Error()))
			return
		}
		writeJSON(w, 200, map[string]string{"id": id})
	case "send-files":
		body, err := readJSON(r)
		if err != nil {
			s.fail(w, err)
			return
		}
		to, text := str(body, "to"), str(body, "text")
		raw, _ := body["files"].([]any)
		if jsLen(text) > 1024 {
			writeJSON(w, 422, errorBody("A caption can be up to 1024 characters."))
			return
		}
		if len(raw) < 1 || len(raw) > 5 {
			writeJSON(w, 422, errorBody("Attach between 1 and 5 files."))
			return
		}
		files := make([]FileLink, 0, len(raw))
		for _, item := range raw {
			f, _ := item.(map[string]any)
			if f == nil {
				f = map[string]any{}
			}
			name := str(f, "filename")
			if f["filename"] == nil {
				name = "file"
			}
			files = append(files, FileLink{URL: str(f, "url"), Filename: truncateUTF16(name, 200), ContentType: str(f, "contentType")})
		}
		id, err := s.Sessions.SendFiles(ctx, channelID, to, text, files)
		if err != nil {
			s.logSendError(channelID, err)
			writeJSON(w, 409, errorBody(err.Error()))
			return
		}
		writeJSON(w, 200, map[string]string{"id": id})
	case "media":
		body, err := readJSON(r)
		if err != nil {
			s.fail(w, err)
			return
		}
		kind := str(body, "kind")
		if !mediaKinds[kind] {
			writeJSON(w, 422, errorBody("Unknown kind of file"))
			return
		}
		ref := OpenMediaRef(str(body, "raw"), s.Sealer)
		if ref == nil {
			writeJSON(w, 410, errorBody("That file reference can't be opened."))
			return
		}
		maxBytes := int64(1)
		if v, ok := body["maxBytes"].(float64); ok && !math.IsNaN(v) && v >= 1 {
			maxBytes = int64(v)
		}
		if maxBytes > FileMaxBytes {
			maxBytes = FileMaxBytes
		}
		data, err := s.Download(ctx, ref, kind, maxBytes)
		switch {
		case errors.Is(err, errMediaTooBig):
			writeJSON(w, 413, errorBody("The file is too big."))
			return
		case errors.Is(err, errMediaGone):
			writeJSON(w, 410, errorBody("WhatsApp no longer has that file."))
			return
		case err != nil:
			if s.Logf != nil {
				s.Logf("media download failed: %v", err)
			}
			writeJSON(w, 502, errorBody("Couldn't download the file from WhatsApp."))
			return
		}
		w.Header().Set("content-type", "application/octet-stream")
		w.Header().Set("content-length", fmt.Sprint(len(data)))
		w.Header().Set("cache-control", "no-store")
		w.WriteHeader(200)
		_, _ = w.Write(data)
	default:
		writeJSON(w, 404, errorBody("Not found"))
	}
}

func (s *Server) fail(w http.ResponseWriter, err error) {
	if s.Logf != nil {
		s.Logf("request failed: %v", Redact(err.Error()))
	}
	writeJSON(w, 500, errorBody("Something went wrong in the WhatsApp worker."))
}

// truncateUTF16 cuts as JavaScript's slice(0, n) does.
func truncateUTF16(s string, n int) string {
	if jsLen(s) <= n {
		return s
	}
	out := make([]rune, 0, n)
	count := 0
	for _, r := range s {
		w := 1
		if r >= 0x10000 {
			w = 2
		}
		if count+w > n {
			break
		}
		out = append(out, r)
		count += w
	}
	return string(out)
}

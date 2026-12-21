package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	"go.mau.fi/whatsmeow/proto/waE2E"
	"google.golang.org/protobuf/proto"
)

// testdata/node-fixtures.json was made with Node: a value sealed exactly as encryptSecret (packages/core/src/ai.ts)
// does, a media reference sealed as the old Baileys worker did (BufferJSON, fileLength as a Long), and a Baileys login
// (initAuthCreds + a made-up account and number; test keys only).
type nodeFixtures struct {
	Key      string            `json:"key"`
	Sealed   string            `json:"sealed"`
	Plain    string            `json:"plain"`
	MediaKey string            `json:"mediaKey"`
	MediaRef string            `json:"mediaRef"`
	Creds    string            `json:"creds"`
	PreKeys  map[string]string `json:"preKeys"`
}

func loadFixtures(t *testing.T) nodeFixtures {
	t.Helper()
	raw, err := os.ReadFile("testdata/node-fixtures.json")
	if err != nil {
		t.Fatal(err)
	}
	var f nodeFixtures
	if err := json.Unmarshal(raw, &f); err != nil {
		t.Fatal(err)
	}
	return f
}

func testSealer(t *testing.T) *Sealer {
	t.Helper()
	s, err := NewSealer(loadFixtures(t).Key)
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func TestSealerOpensNodeValues(t *testing.T) {
	f := loadFixtures(t)
	s := testSealer(t)
	got, err := s.Open(f.Sealed)
	if err != nil || got != f.Plain {
		t.Fatalf("Open = %q, %v; want %q", got, err, f.Plain)
	}
}

func TestSealerRoundTripAndFormat(t *testing.T) {
	s := testSealer(t)
	sealed, err := s.Seal("hello ✓")
	if err != nil {
		t.Fatal(err)
	}
	parts := strings.Split(sealed, ".")
	if len(parts) != 4 || parts[0] != "v1" || strings.ContainsAny(sealed, "+/=") {
		t.Fatalf("format: %q", sealed)
	}
	if got, err := s.Open(sealed); err != nil || got != "hello ✓" {
		t.Fatalf("Open = %q, %v", got, err)
	}
	// Tampering fails.
	bad := parts[0] + "." + parts[1] + "." + parts[2] + "." + "AAAA" + parts[3]
	if _, err := s.Open(bad); err == nil {
		t.Fatal("tampered value opened")
	}
	for _, v := range []string{"", "v2.a.b.c", "v1..b.c", "plain"} {
		if _, err := s.Open(v); err == nil {
			t.Fatalf("%q opened", v)
		}
	}
	if _, err := NewSealer("c2hvcnQ="); err == nil {
		t.Fatal("short key accepted")
	}
}

func TestOpenMediaRefFromBaileysWorker(t *testing.T) {
	f := loadFixtures(t)
	ref := OpenMediaRef(f.MediaRef, testSealer(t))
	if ref == nil {
		t.Fatal("couldn't open the old worker's reference")
	}
	if ref.DirectPath != "/v/t62/abc" || ref.Mimetype != "image/jpeg" || ref.FileLength != 1234 || len(ref.MediaKey) != 32 || len(ref.FileEncSHA256) != 32 {
		t.Fatalf("fields: %+v", ref)
	}
	if OpenMediaRef("v1.nope.nope.nope", testSealer(t)) != nil {
		t.Fatal("garbage opened")
	}
}

func TestMediaRefRoundTrip(t *testing.T) {
	s := testSealer(t)
	key := make([]byte, 32)
	_, _ = rand.Read(key)
	msg := &waE2E.Message{DocumentMessage: &waE2E.DocumentMessage{
		DirectPath: proto.String("/v/t62/doc"), MediaKey: key, Mimetype: proto.String("application/pdf"),
		FileLength: proto.Uint64(99), FileName: proto.String("  Invoice.pdf "), FileEncSHA256: make([]byte, 32),
	}}
	info, err := MediaRef(msg, s)
	if err != nil || info == nil {
		t.Fatalf("MediaRef = %v, %v", info, err)
	}
	if info.Kind != "document" || info.MimeType != "application/pdf" || info.Filename == nil || *info.Filename != "  Invoice.pdf " {
		t.Fatalf("info: %+v", info)
	}
	// The sealed JSON is what the Node worker wrote (Buffers as BufferJSON), so either worker can open it.
	plain, _ := s.Open(info.Raw)
	if !strings.Contains(plain, `"mediaKey":{"type":"Buffer","data":"`) {
		t.Fatalf("not BufferJSON: %s", plain)
	}
	ref := OpenMediaRef(info.Raw, s)
	if ref == nil || !bytes.Equal(ref.MediaKey, key) || ref.FileLength != 99 || ref.FileName != "  Invoice.pdf " {
		t.Fatalf("ref: %+v", ref)
	}
	// Nothing to fetch: no reference.
	if info, _ := MediaRef(&waE2E.Message{Conversation: proto.String("hi")}, s); info != nil {
		t.Fatal("text got a reference")
	}
	if info, _ := MediaRef(&waE2E.Message{ImageMessage: &waE2E.ImageMessage{}}, s); info != nil {
		t.Fatal("image without key got a reference")
	}
}

func TestDecryptMedia(t *testing.T) {
	key := make([]byte, 32)
	_, _ = rand.Read(key)
	plain := bytes.Repeat([]byte("photo"), 1000)
	enc, err := EncryptMedia(plain, key, "WhatsApp Image Keys")
	if err != nil {
		t.Fatal(err)
	}
	got, err := DecryptMedia(enc, key, "WhatsApp Image Keys", nil)
	if err != nil || !bytes.Equal(got, plain) {
		t.Fatalf("round trip failed: %v", err)
	}
	if _, err := DecryptMedia(enc, key, "WhatsApp Video Keys", nil); err == nil {
		t.Fatal("wrong kind decrypted")
	}
	enc[0] ^= 1
	if _, err := DecryptMedia(enc, key, "WhatsApp Image Keys", nil); err == nil {
		t.Fatal("damaged file decrypted")
	}
}

func TestDownloadMedia(t *testing.T) {
	key := make([]byte, 32)
	_, _ = rand.Read(key)
	plain := bytes.Repeat([]byte("x"), 5000)
	enc, _ := EncryptMedia(plain, key, "WhatsApp Document Keys")
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/ok":
			_, _ = w.Write(enc)
		case "/gone":
			w.WriteHeader(404)
		default:
			w.WriteHeader(500)
		}
	}))
	defer srv.Close()
	dl := DownloadMedia(srv.Client(), srv.URL)
	ctx := context.Background()
	got, err := dl(ctx, &mediaRefFields{DirectPath: "/ok", MediaKey: key}, "document", FileMaxBytes)
	if err != nil || !bytes.Equal(got, plain) {
		t.Fatalf("download: %v", err)
	}
	if _, err := dl(ctx, &mediaRefFields{DirectPath: "/ok", MediaKey: key}, "document", 100); !errors.Is(err, errMediaTooBig) {
		t.Fatalf("too big: %v", err)
	}
	if _, err := dl(ctx, &mediaRefFields{DirectPath: "/ok", MediaKey: key, FileLength: 9999}, "document", 100); !errors.Is(err, errMediaTooBig) {
		t.Fatalf("too big by length: %v", err)
	}
	if _, err := dl(ctx, &mediaRefFields{DirectPath: "/gone", MediaKey: key}, "document", FileMaxBytes); !errors.Is(err, errMediaGone) {
		t.Fatalf("gone: %v", err)
	}
	if _, err := dl(ctx, &mediaRefFields{DirectPath: "/broken", MediaKey: key}, "document", FileMaxBytes); err == nil || errors.Is(err, errMediaGone) {
		t.Fatalf("server error: %v", err)
	}
	if _, err := DownloadMedia(srv.Client(), "http://example.com")(ctx, &mediaRefFields{DirectPath: "/ok", MediaKey: key}, "document", FileMaxBytes); err == nil {
		t.Fatal("plain http allowed")
	}
}

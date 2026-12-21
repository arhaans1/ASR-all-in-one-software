package main

import (
	"context"
	"os"
	"testing"
)

// TestPgStore calls the app's server-only functions as app_service, as the worker does. It needs a database with the
// app's migrations (WA_STORE_TEST_URL, e.g. a copy of the database tests' template, with ?client_encoding=UTF8 when
// the test server isn't UTF-8 like Supabase is); without one it's skipped.
func TestPgStore(t *testing.T) {
	url := os.Getenv("WA_STORE_TEST_URL")
	if url == "" {
		t.Skip("WA_STORE_TEST_URL not set")
	}
	ctx := context.Background()
	st, pool, err := NewPgStore(ctx, url, testSealer(t))
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	if _, err := st.Channels(ctx); err != nil {
		t.Fatalf("channels: %v", err)
	}
	if got, err := st.Read(ctx, testChannel, []string{"creds", "pre-key-1"}); err != nil || len(got) != 0 {
		t.Fatalf("read: %v %v", got, err)
	}
	if _, err := st.PruneSent(ctx, SentKeepDays); err != nil {
		t.Fatalf("prune: %v", err)
	}
	if err := st.Receipt(ctx, "3EB0NOTSENT", "delivered"); err != nil {
		t.Fatalf("receipt: %v", err)
	}
	if err := st.Clear(ctx, testChannel); err != nil {
		t.Fatalf("clear: %v", err)
	}
	phone, msg := "+919800000001", "x"
	if err := st.SetState(ctx, testChannel, StatusDisconnected, &phone, &msg); err != nil {
		t.Fatalf("state: %v", err)
	}
}

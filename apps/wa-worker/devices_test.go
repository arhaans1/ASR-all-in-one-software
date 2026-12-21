package main

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"go.mau.fi/whatsmeow/proto/waE2E"
	"go.mau.fi/whatsmeow/store"
	"go.mau.fi/whatsmeow/types"
	"go.mau.fi/whatsmeow/types/events"
	waLog "go.mau.fi/whatsmeow/util/log"
	"google.golang.org/protobuf/proto"
)

func openTestDB(t *testing.T) (*DeviceDB, string) {
	t.Helper()
	dir := filepath.Join(t.TempDir(), "data")
	db, err := OpenDeviceDB(context.Background(), dir, waLog.Noop)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	return db, dir
}

func TestOpenDeviceDB(t *testing.T) {
	ctx := context.Background()
	db, dir := openTestDB(t)
	var mode string
	if err := db.DB.QueryRowContext(ctx, "PRAGMA journal_mode").Scan(&mode); err != nil || mode != "wal" {
		t.Fatalf("journal_mode = %q, %v", mode, err)
	}
	var fk int
	if err := db.DB.QueryRowContext(ctx, "PRAGMA foreign_keys").Scan(&fk); err != nil || fk != 1 {
		t.Fatalf("foreign_keys = %d, %v", fk, err)
	}
	info, err := os.Stat(filepath.Join(dir, "whatsmeow.db"))
	if err != nil || info.Mode().Perm() != 0o600 {
		t.Fatalf("file mode: %v %v", info, err)
	}
	if jid, err := db.ChannelJID(ctx, testChannel); err != nil || !jid.IsEmpty() {
		t.Fatalf("empty channel: %v %v", jid, err)
	}
	jid := types.NewADJID("919800000001", 0, 12)
	if err := db.SetChannelJID(ctx, testChannel, jid); err != nil {
		t.Fatal(err)
	}
	if got, _ := db.ChannelJID(ctx, testChannel); got != jid {
		t.Fatalf("got %v", got)
	}
	if err := db.ForgetChannel(ctx, testChannel); err != nil {
		t.Fatal(err)
	}
	if got, _ := db.ChannelJID(ctx, testChannel); !got.IsEmpty() {
		t.Fatal("not forgotten")
	}
	// Reopening the same file works (restart).
	_ = db.Close()
	again, err := OpenDeviceDB(ctx, dir, waLog.Noop)
	if err != nil {
		t.Fatal(err)
	}
	_ = again.Close()
}

func TestImportBaileysLogin(t *testing.T) {
	ctx := context.Background()
	f := loadFixtures(t)
	db, _ := openTestDB(t)
	auth := map[string]string{"creds": f.Creds}
	for k, v := range f.PreKeys {
		auth[k] = v
	}
	st := &fakeStore{auth: map[string]map[string]string{testChannel: auth}}

	// No old login: nothing imported.
	if dev, err := ImportBaileysLogin(ctx, st, db, "11111111-2222-4333-8444-555555555555"); dev != nil || err != nil {
		t.Fatalf("none: %v %v", dev, err)
	}

	dev, err := ImportBaileysLogin(ctx, st, db, testChannel)
	if err != nil || dev == nil {
		t.Fatalf("import: %v", err)
	}
	var creds struct {
		RegistrationID uint32 `json:"registrationId"`
		NoiseKey       struct {
			Public json.RawMessage `json:"public"`
		} `json:"noiseKey"`
		SignedIdentityKey struct {
			Public json.RawMessage `json:"public"`
		} `json:"signedIdentityKey"`
	}
	_ = json.Unmarshal([]byte(f.Creds), &creds)

	// Stored, and loads back as the same login.
	jid, _ := db.ChannelJID(ctx, testChannel)
	if jid.String() != "919800000001:12@s.whatsapp.net" {
		t.Fatalf("channel jid %v", jid)
	}
	loaded, err := db.Container.GetDevice(ctx, jid)
	if err != nil || loaded == nil {
		t.Fatalf("load: %v", err)
	}
	if loaded.RegistrationID != creds.RegistrationID || string(loaded.NoiseKey.Pub[:]) != string(jsonBytes(creds.NoiseKey.Public)) ||
		string(loaded.IdentityKey.Pub[:]) != string(jsonBytes(creds.SignedIdentityKey.Public)) {
		t.Fatal("keys differ")
	}
	if loaded.LID.String() != "123456789012345:12@lid" || loaded.PushName != "Test" || loaded.Platform != "android" ||
		len(loaded.Account.GetAccountSignature()) != 64 || loaded.SignedPreKey.KeyID != 1 || len(loaded.AdvSecretKey) != 32 {
		t.Fatalf("fields: lid %v name %q platform %q", loaded.LID, loaded.PushName, loaded.Platform)
	}
	// The old one-time pre-keys came along (1 and 2 uploaded, 3 not yet).
	rows, err := db.DB.QueryContext(ctx, `SELECT key_id, uploaded FROM whatsmeow_pre_keys WHERE jid = ? ORDER BY key_id`, jid.String())
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	var got []string
	for rows.Next() {
		var id int
		var up bool
		_ = rows.Scan(&id, &up)
		got = append(got, map[bool]string{true: "up", false: "new"}[up])
	}
	if len(got) != 3 || got[0] != "up" || got[1] != "up" || got[2] != "new" {
		t.Fatalf("pre-keys: %v", got)
	}
	if pk, err := loaded.PreKeys.GetPreKey(ctx, 2); err != nil || pk == nil {
		t.Fatalf("pre-key 2: %v", err)
	}

	// Importing again reuses the stored login.
	again, err := ImportBaileysLogin(ctx, st, db, testChannel)
	if err != nil || again == nil || again.ID.String() != jid.String() {
		t.Fatalf("again: %v", err)
	}

	// A login that was never linked isn't imported.
	st.auth[testChannel]["creds"] = `{"noiseKey":{}}`
	if _, err := ImportBaileysLogin(ctx, st, db, testChannel); err == nil {
		t.Fatal("unlinked creds imported")
	}
}

func testManager(t *testing.T) (*Manager, *fakeStore) {
	t.Helper()
	db, _ := openTestDB(t)
	st := &fakeStore{}
	m := NewManager(st, db, testSealer(t), t.Logf, func(string) waLog.Logger { return waLog.Noop })
	return m, st
}

func TestInboundMessages(t *testing.T) {
	ctx := context.Background()
	m, st := testManager(t)
	pn := types.NewADJID("919876543210", 0, 0)
	lid := types.NewJID("123456789012345", types.HiddenUserServer)
	group := types.NewJID("120363012345678901", types.GroupServer)
	msg := func(chat, sender, alt types.JID, id string, body *waE2E.Message) *events.Message {
		return &events.Message{Info: types.MessageInfo{
			MessageSource: types.MessageSource{Chat: chat, Sender: sender, SenderAlt: alt},
			ID:            id, PushName: "Asha",
		}, Message: body}
	}
	text := &waE2E.Message{Conversation: proto.String("hello")}
	key := make([]byte, 32)
	photo := &waE2E.Message{ImageMessage: &waE2E.ImageMessage{DirectPath: proto.String("/p"), MediaKey: key, Mimetype: proto.String("image/jpeg")}}

	cases := []*events.Message{
		msg(pn, pn, types.JID{}, "A1", text),
		msg(lid, lid, pn, "A2", photo),                                                            // chat by private id, phone alongside
		msg(lid, lid, types.JID{}, "A3", text),                                                    // private id only: skipped
		msg(group, lid, types.JID{}, "A4", text),                                                  // group: kept without the sender's phone
		msg(pn, pn, types.JID{}, "A5", &waE2E.Message{ReactionMessage: &waE2E.ReactionMessage{}}), // not shown
		msg(types.NewJID("status", types.BroadcastServer), pn, types.JID{}, "A6", text),           // status
	}
	for _, e := range cases {
		if err := m.onMessage(ctx, testChannel, nil, e); err != nil {
			t.Fatal(err)
		}
	}
	mine := msg(pn, pn, types.JID{}, "A7", text)
	mine.Info.IsFromMe = true
	_ = m.onMessage(ctx, testChannel, nil, mine)

	want := []string{"+919876543210|hello|A1", "+919876543210|[Photo]|A2", "120363012345678901@g.us|hello|A4"}
	if len(st.inbound) != len(want) {
		t.Fatalf("inbound: %v", st.inbound)
	}
	for i := range want {
		if st.inbound[i] != want[i] {
			t.Fatalf("inbound[%d] = %q; want %q", i, st.inbound[i], want[i])
		}
	}
	if len(st.media) != 1 || st.media[0].Kind != "image" || OpenMediaRef(st.media[0].Raw, m.sealer) == nil {
		t.Fatalf("media: %+v", st.media)
	}
}

func TestNotLinked(t *testing.T) {
	m, _ := testManager(t)
	ctx := context.Background()
	if _, err := m.Send(ctx, testChannel, "+919876543210", "hi"); err != errNotLinked {
		t.Fatalf("send: %v", err)
	}
	if _, err := m.SendFiles(ctx, testChannel, "+919876543210", "hi", []FileLink{{}}); err != errNotLinked {
		t.Fatalf("send-files: %v", err)
	}
	if _, err := m.Groups(ctx, testChannel); err != errNotLinked {
		t.Fatalf("groups: %v", err)
	}
	if snap := m.Snapshot(testChannel); snap.Status != StatusDisconnected || snap.QR != nil {
		t.Fatalf("snapshot: %+v", snap)
	}
}

func TestGroupPacing(t *testing.T) {
	m, _ := testManager(t)
	m.groupGap = func(media bool) time.Duration {
		if media {
			return 60 * time.Millisecond
		}
		return 30 * time.Millisecond
	}
	ctx := context.Background()
	var mu sync.Mutex
	var times []time.Time
	var wg sync.WaitGroup
	for i := 0; i < 3; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, _ = m.paced(ctx, testChannel, false, func() (string, error) {
				mu.Lock()
				times = append(times, time.Now())
				mu.Unlock()
				return "id", nil
			})
		}()
	}
	wg.Wait()
	if len(times) != 3 {
		t.Fatal("not all sent")
	}
	for i := 1; i < 3; i++ {
		if gap := times[i].Sub(times[i-1]); gap < 25*time.Millisecond {
			t.Fatalf("gap %d: %v", i, gap)
		}
	}

	// At most GroupQueueMax wait per number; more are refused at once.
	block := make(chan struct{})
	started := make(chan struct{}, GroupQueueMax)
	for i := 0; i < GroupQueueMax; i++ {
		go func() {
			_, _ = m.paced(ctx, testChannel, false, func() (string, error) { started <- struct{}{}; <-block; return "", nil })
		}()
	}
	<-started
	time.Sleep(20 * time.Millisecond)
	if _, err := m.paced(ctx, testChannel, false, func() (string, error) { return "", nil }); err == nil {
		t.Fatal("queue overflow accepted")
	}
	// Another number isn't held up.
	if _, err := m.paced(ctx, "other", false, func() (string, error) { return "ok", nil }); err != nil {
		t.Fatal(err)
	}
	close(block)
}

func TestDownloadFile(t *testing.T) {
	m, _ := testManager(t)
	ctx := context.Background()
	for _, u := range []string{"http://example.com/a", "ftp://x/a", "not a url"} {
		if _, err := DownloadFile(ctx, m.httpClient, FileLink{URL: u, Filename: "a.pdf"}); err == nil || err.Error() != "Couldn't read the file a.pdf." {
			t.Fatalf("%s: %v", u, err)
		}
	}
}

func TestResumeWithoutLogin(t *testing.T) {
	m, st := testManager(t)
	other := "11111111-2222-4333-8444-555555555555"
	st.channels = []Channel{{ID: testChannel, Status: "connected"}, {ID: other, Status: "connecting"}}
	st.auth = map[string]map[string]string{}
	m.importLogin = func(ctx context.Context, id string) (*store.Device, error) {
		return ImportBaileysLogin(ctx, st, m.devices, id)
	}
	if err := m.Resume(context.Background()); err != nil {
		t.Fatal(err)
	}
	// No login here and none to import: marked for a new QR, no QR started, the old login left alone.
	if len(st.states) != 1 || st.states[0] != testChannel+":disconnected" || len(st.cleared) != 0 {
		t.Fatalf("states %v cleared %v", st.states, st.cleared)
	}
	if snap := m.Snapshot(testChannel); snap.Status != StatusDisconnected {
		t.Fatalf("snapshot %+v", snap)
	}
}

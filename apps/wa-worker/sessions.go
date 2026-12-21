package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"math/rand/v2"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"go.mau.fi/whatsmeow"
	"go.mau.fi/whatsmeow/proto/waE2E"
	"go.mau.fi/whatsmeow/store"
	"go.mau.fi/whatsmeow/types"
	"go.mau.fi/whatsmeow/types/events"
	waLog "go.mau.fi/whatsmeow/util/log"
	"google.golang.org/protobuf/proto"
)

// Snapshot is a channel's state as GET /sessions/:id and POST /sessions/:id/start return it.
type Snapshot struct {
	Status QrStatus `json:"status"`
	QR     *string  `json:"qr"`
	Phone  *string  `json:"phone"`
	Error  *string  `json:"error"`
}

// Group is a WhatsApp group the linked number is in.
type Group struct {
	JID  string `json:"jid"`
	Name string `json:"name"`
	Size int    `json:"size"`
}

// Sessions is what the HTTP API needs (the Manager; tests pass a fake).
type Sessions interface {
	Snapshot(channelID string) Snapshot
	Start(ctx context.Context, channelID string) (Snapshot, error)
	Logout(ctx context.Context, channelID string) error
	Groups(ctx context.Context, channelID string) ([]Group, error)
	Send(ctx context.Context, channelID, to, text string) (string, error)
	SendFiles(ctx context.Context, channelID, to, text string, files []FileLink) (string, error)
	Retries(channelID string) []RetryEvent
}

const (
	// MaxLinkedRetries: a linked number stops after this many failed reconnects in a row (click Reconnect).
	MaxLinkedRetries = 30
	// GroupQueueMax: group messages waiting per number at most (each waits for the one before).
	GroupQueueMax = 5
	// FileMaxBytes: WhatsApp's own limit for photos and voice notes is 16 MB; the app allows 10 MB per file.
	FileMaxBytes = 16 * 1024 * 1024
	// SentKeepDays: the old worker's copies of sent messages in the database are pruned after this long.
	SentKeepDays = 7
)

var errNotLinked = errors.New("WhatsApp isn't linked. Scan the QR under Conversations → Channels.")

type session struct {
	mu       sync.Mutex
	status   QrStatus
	qr       *string
	phone    *string
	errMsg   *string
	client   *whatsmeow.Client
	stopped  bool
	linked   bool
	qrCancel context.CancelFunc
}

type groupQueue struct {
	mu      sync.Mutex
	waiting int
	last    time.Time
	turn    chan struct{}
}

// Manager keeps one whatsmeow client per WhatsApp (QR) channel.
type Manager struct {
	mu       sync.Mutex
	sessions map[string]*session
	queues   map[string]*groupQueue

	store   Store
	devices *DeviceDB
	sealer  *Sealer
	retries *RetryLog
	logf    func(format string, args ...any)
	waLog   func(channelID string) waLog.Logger
	// Imports the old worker's WhatsApp login for a channel (nil: none), so linked numbers needn't scan again.
	importLogin func(ctx context.Context, channelID string) (*store.Device, error)
	// Pause between a number's group messages: 3–6 s for text, 7–10 s with files (sending to groups fast gets numbers banned).
	groupGap   func(media bool) time.Duration
	httpClient *http.Client
	background context.Context
}

func NewManager(st Store, devices *DeviceDB, sealer *Sealer, logf func(string, ...any), wa func(string) waLog.Logger) *Manager {
	return &Manager{
		sessions: map[string]*session{}, queues: map[string]*groupQueue{},
		store: st, devices: devices, sealer: sealer, logf: logf, waLog: wa,
		retries: NewRetryLog(func(line string) { logf("%s", line) }),
		groupGap: func(media bool) time.Duration {
			base := 3 * time.Second
			if media {
				base = 7 * time.Second
			}
			return base + time.Duration(rand.Int64N(int64(3*time.Second)))
		},
		httpClient: &http.Client{Timeout: 30 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return errors.New("redirects aren't followed") }},
		background: context.Background(),
	}
}

func strp(s string) *string { return &s }

func (m *Manager) setState(channelID string, status QrStatus, phone, errMsg *string) {
	ctx, cancel := context.WithTimeout(m.background, 15*time.Second)
	defer cancel()
	if err := m.store.SetState(ctx, channelID, status, phone, errMsg); err != nil {
		m.logf("saving the state of %s failed: %v", channelID, err)
	}
}

func (m *Manager) Snapshot(channelID string) Snapshot {
	m.mu.Lock()
	s := m.sessions[channelID]
	m.mu.Unlock()
	if s == nil {
		return Snapshot{Status: StatusDisconnected}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return Snapshot{Status: s.status, QR: s.qr, Phone: s.phone, Error: s.errMsg}
}

func (m *Manager) Retries(channelID string) []RetryEvent { return m.retries.List(channelID) }

// Resume reconnects every channel that was linked before a restart.
func (m *Manager) Resume(ctx context.Context) error {
	channels, err := m.store.Channels(ctx)
	if err != nil {
		return err
	}
	for _, ch := range channels {
		resume := ch.Status == string(StatusConnected)
		if !resume && ch.Status == string(StatusConnecting) {
			// A restart while it was reconnecting: resume it if this worker holds its login.
			jid, _ := m.devices.ChannelJID(ctx, ch.ID)
			resume = !jid.IsEmpty()
		}
		if !resume {
			continue
		}
		// Only numbers with a login here (or one imported from the old worker) reconnect by themselves. Without one a QR
		// nobody is watching would start, and its timeout would clear the old login.
		dev, err := m.device(ctx, ch.ID)
		if err != nil {
			m.logf("resume %s failed: %v", ch.ID, err)
			continue
		}
		if dev.ID == nil {
			m.setState(ch.ID, StatusDisconnected, nil, strp("This WhatsApp needs a new QR. Click Scan QR to link it again."))
			continue
		}
		if _, err := m.Start(ctx, ch.ID); err != nil {
			m.logf("resume %s failed: %v", ch.ID, err)
		}
	}
	return nil
}

// Start starts (or restarts) a session; it returns once there's a QR, a connection, or 10 s pass.
func (m *Manager) Start(ctx context.Context, channelID string) (Snapshot, error) {
	m.mu.Lock()
	s := m.sessions[channelID]
	if s == nil {
		s = &session{status: StatusConnecting}
		m.sessions[channelID] = s
	}
	m.mu.Unlock()

	s.mu.Lock()
	busy := s.client != nil && !s.stopped
	if busy && (s.status == StatusConnected || s.status == StatusQR) {
		s.mu.Unlock()
		return m.Snapshot(channelID), nil
	}
	s.stopped = false
	s.mu.Unlock()
	if !busy {
		if err := m.connect(ctx, channelID, s); err != nil {
			m.mu.Lock()
			if m.sessions[channelID] == s {
				delete(m.sessions, channelID)
			}
			m.mu.Unlock()
			return Snapshot{}, err
		}
	}
	for i := 0; i < 40; i++ {
		if m.Snapshot(channelID).Status != StatusConnecting {
			break
		}
		select {
		case <-ctx.Done():
			return m.Snapshot(channelID), nil
		case <-time.After(250 * time.Millisecond):
		}
	}
	return m.Snapshot(channelID), nil
}

// device is the channel's whatsmeow login: the one it linked, else the old worker's (imported), else a new one.
func (m *Manager) device(ctx context.Context, channelID string) (*store.Device, error) {
	jid, err := m.devices.ChannelJID(ctx, channelID)
	if err != nil {
		return nil, err
	}
	if !jid.IsEmpty() {
		dev, err := m.devices.Container.GetDevice(ctx, jid)
		if err != nil {
			return nil, err
		}
		if dev != nil {
			return dev, nil
		}
		_ = m.devices.ForgetChannel(ctx, channelID)
	}
	if m.importLogin != nil {
		dev, err := m.importLogin(ctx, channelID)
		if err != nil {
			m.logf("couldn't import the old login of %s (a new QR is needed): %v", channelID, err)
		} else if dev != nil {
			m.logf("imported the old login of %s", channelID)
			return dev, nil
		}
	}
	return m.devices.Container.NewDevice(), nil
}

func (m *Manager) connect(ctx context.Context, channelID string, s *session) error {
	dev, err := m.device(ctx, channelID)
	if err != nil {
		return fmt.Errorf("couldn't load the WhatsApp login: %w", err)
	}
	client := whatsmeow.NewClient(dev, m.waLog(channelID))
	// Recently sent messages are kept in the store, so a recipient's retry receipt is answered after a restart too.
	client.UseRetryMessageStore = true
	// A message from a contact that can't be decrypted is asked for again from the linked phone.
	client.AutomaticMessageRerequestFromPhone = true
	client.InitialAutoReconnect = true
	client.PreRetryCallback = func(receipt *events.Receipt, id types.MessageID, count int, msg *waE2E.Message) bool {
		detail := fmt.Sprintf("from %s device %d, count %d", jidKind(receipt.Sender), receipt.Sender.Device, count)
		if msg == nil {
			m.retries.Add(channelID, "receipt", id, detail+", no copy to resend")
		} else {
			m.retries.Add(channelID, "resend", id, detail+", resent to that device")
		}
		return true
	}
	client.AutoReconnectHook = func(error) bool {
		s.mu.Lock()
		stopped := s.stopped
		n := client.AutoReconnectErrors
		s.mu.Unlock()
		if stopped {
			return false
		}
		if n > MaxLinkedRetries {
			m.giveUp(channelID, s, client, fmt.Sprintf("Couldn't reconnect to WhatsApp after %d tries. Check the phone is online, then click Reconnect.", MaxLinkedRetries))
			return false
		}
		if n > 1 {
			m.setState(channelID, StatusConnecting, nil, strp(fmt.Sprintf("Reconnecting to WhatsApp (attempt %d)", n)))
		}
		return true
	}
	client.AddEventHandler(func(evt any) { m.onEvent(channelID, s, client, evt) })

	s.mu.Lock()
	s.client = client
	s.status = StatusConnecting
	s.qr = nil
	s.errMsg = nil
	s.linked = dev.ID != nil
	s.mu.Unlock()
	m.setState(channelID, StatusConnecting, nil, nil)

	if dev.ID == nil {
		qrCtx, cancel := context.WithCancel(m.background)
		ch, err := client.GetQRChannel(qrCtx)
		if err != nil {
			cancel()
			return err
		}
		s.mu.Lock()
		s.qrCancel = cancel
		s.mu.Unlock()
		go m.watchQR(channelID, s, client, ch)
	}
	if err := client.Connect(); err != nil {
		if dev.ID == nil {
			return fmt.Errorf("couldn't connect to WhatsApp: %w", err)
		}
		// A linked number reconnects by itself (InitialAutoReconnect).
		m.logf("connecting %s failed, retrying: %v", channelID, err)
	}
	return nil
}

func (m *Manager) watchQR(channelID string, s *session, client *whatsmeow.Client, ch <-chan whatsmeow.QRChannelItem) {
	for item := range ch {
		s.mu.Lock()
		current := s.client == client && !s.stopped
		s.mu.Unlock()
		if !current {
			return
		}
		switch item.Event {
		case whatsmeow.QRChannelEventCode:
			code := item.Code
			s.mu.Lock()
			s.status, s.qr = StatusQR, &code
			s.mu.Unlock()
			m.setState(channelID, StatusQR, nil, nil)
		case whatsmeow.QRChannelSuccess.Event:
			return // Connected / PairSuccess carry on
		case whatsmeow.QRChannelTimeout.Event:
			m.stopUnlinked(channelID, s, client, "The QR code wasn't scanned in time. Click Scan QR to try again.")
			return
		case whatsmeow.QRChannelClientOutdated.Event:
			m.stopUnlinked(channelID, s, client, "WhatsApp says this worker is out of date. Update the WhatsApp worker, then scan again.")
			return
		case whatsmeow.QRChannelScannedWithoutMultidevice.Event:
			m.stopUnlinked(channelID, s, client, "Turn on multi-device on the phone (Linked devices), then scan again.")
			return
		case whatsmeow.QRChannelEventError:
			m.logf("linking %s failed: %v", channelID, item.Error)
			m.stopUnlinked(channelID, s, client, "Linking failed. Click Scan QR to try again.")
			return
		}
	}
}

// stopUnlinked ends a session that never linked (nothing to keep).
func (m *Manager) stopUnlinked(channelID string, s *session, client *whatsmeow.Client, msg string) {
	s.mu.Lock()
	if s.client != client {
		s.mu.Unlock()
		return
	}
	s.stopped = true
	s.status, s.qr = StatusDisconnected, nil
	s.mu.Unlock()
	client.Disconnect()
	m.drop(channelID, s)
	ctx, cancel := context.WithTimeout(m.background, 15*time.Second)
	defer cancel()
	_ = m.store.Clear(ctx, channelID)
	m.setState(channelID, StatusDisconnected, nil, strp(msg))
}

// giveUp stops a linked number but keeps its login: Reconnect picks it up again without a new QR.
func (m *Manager) giveUp(channelID string, s *session, client *whatsmeow.Client, msg string) {
	s.mu.Lock()
	if s.client != client || s.stopped {
		s.mu.Unlock()
		return
	}
	s.stopped = true
	s.status, s.qr = StatusDisconnected, nil
	phone := s.phone
	s.mu.Unlock()
	go client.Disconnect()
	m.drop(channelID, s)
	m.setState(channelID, StatusDisconnected, phone, strp(msg))
	m.logf("stopped %s: %s", channelID, msg)
}

func (m *Manager) drop(channelID string, s *session) {
	m.mu.Lock()
	if m.sessions[channelID] == s {
		delete(m.sessions, channelID)
	}
	m.mu.Unlock()
	s.mu.Lock()
	if s.qrCancel != nil {
		s.qrCancel()
	}
	s.mu.Unlock()
}

func (m *Manager) onEvent(channelID string, s *session, client *whatsmeow.Client, evt any) {
	s.mu.Lock()
	current := s.client == client
	s.mu.Unlock()
	if !current {
		return
	}
	switch e := evt.(type) {
	case *events.PairSuccess:
		ctx, cancel := context.WithTimeout(m.background, 15*time.Second)
		defer cancel()
		if err := m.devices.SetChannelJID(ctx, channelID, e.ID); err != nil {
			m.logf("saving the link of %s failed: %v", channelID, err)
		}
		s.mu.Lock()
		s.linked = true
		s.mu.Unlock()
	case *events.Connected:
		var phone *string
		if id := client.Store.ID; id != nil {
			phone = PhoneFromJID(id.ToNonAD())
			ctx, cancel := context.WithTimeout(m.background, 15*time.Second)
			if err := m.devices.SetChannelJID(ctx, channelID, *id); err != nil {
				m.logf("saving the link of %s failed: %v", channelID, err)
			}
			cancel()
		}
		s.mu.Lock()
		s.status, s.qr, s.errMsg, s.phone, s.linked = StatusConnected, nil, nil, phone, true
		s.mu.Unlock()
		m.setState(channelID, StatusConnected, phone, nil)
		m.logf("connected %s", channelID)
	case *events.Disconnected:
		s.mu.Lock()
		if !s.stopped && s.status == StatusConnected {
			s.status = StatusConnecting
		}
		s.mu.Unlock()
		m.logf("disconnected %s (reconnecting)", channelID)
	case *events.KeepAliveTimeout:
		m.logf("keepalive timeout on %s (%d in a row)", channelID, e.ErrorCount)
	case *events.LoggedOut:
		// Unlinked from the phone: forget the login.
		s.mu.Lock()
		s.stopped = true
		s.status, s.qr = StatusDisconnected, nil
		s.mu.Unlock()
		m.drop(channelID, s)
		ctx, cancel := context.WithTimeout(m.background, 15*time.Second)
		defer cancel()
		_ = m.devices.ForgetChannel(ctx, channelID)
		_ = m.store.Clear(ctx, channelID)
		m.setState(channelID, StatusDisconnected, nil, strp("WhatsApp was unlinked from the phone. Scan a new QR to link it again."))
		m.logf("logged out %s (reason %d)", channelID, e.Reason)
	case *events.StreamReplaced:
		m.giveUp(channelID, s, client, "This WhatsApp login was opened somewhere else (another copy of the worker?). Click Reconnect.")
	case *events.TemporaryBan:
		m.giveUp(channelID, s, client, "WhatsApp has temporarily restricted this number: "+e.String())
	case *events.ClientOutdated:
		m.giveUp(channelID, s, client, "WhatsApp says this worker is out of date. Update the WhatsApp worker, then click Reconnect.")
	case *events.ConnectFailure:
		m.logf("connect failure on %s: %d %s", channelID, e.Reason, Redact(e.Message))
	case *events.UndecryptableMessage:
		m.logf("couldn't decrypt incoming %s from %s (unavailable: %v)", e.Info.ID, jidKind(e.Info.Sender), e.IsUnavailable)
	case *events.Message:
		ctx, cancel := context.WithTimeout(m.background, 30*time.Second)
		defer cancel()
		if err := m.onMessage(ctx, channelID, client, e); err != nil {
			m.logf("inbound %s failed: %v", e.Info.ID, err)
		}
	case *events.Receipt:
		status := ReceiptStatus(e.Type)
		if status == "" || e.IsFromMe {
			return
		}
		ids := append([]types.MessageID{}, e.MessageIDs...)
		go func() {
			ctx, cancel := context.WithTimeout(m.background, 30*time.Second)
			defer cancel()
			for _, id := range ids {
				if err := m.store.Receipt(ctx, id, status); err != nil {
					m.logf("receipt %s failed: %v", id, err)
				}
			}
		}()
	}
}

// phoneOf finds the phone-number JID of a sender WhatsApp addresses by private id (LID), when it's known.
func phoneOf(ctx context.Context, client *whatsmeow.Client, ids ...types.JID) types.JID {
	for _, id := range ids {
		if id.Server == types.DefaultUserServer && id.User != "" {
			return id.ToNonAD()
		}
	}
	for _, id := range ids {
		if id.Server == types.HiddenUserServer && client != nil && client.Store != nil && client.Store.LIDs != nil {
			if pn, err := client.Store.LIDs.GetPNForLID(ctx, id.ToNonAD()); err == nil && !pn.IsEmpty() {
				return pn.ToNonAD()
			}
		}
	}
	return types.JID{}
}

func (m *Manager) onMessage(ctx context.Context, channelID string, client *whatsmeow.Client, e *events.Message) error {
	info := e.Info
	if info.IsFromMe || info.ID == "" {
		return nil
	}
	text, ok := MessageText(e.Message)
	if !ok {
		return nil
	}
	var name *string
	if info.PushName != "" {
		name = strp(info.PushName)
	}
	chat := info.Chat
	switch {
	case chat.Server == types.GroupServer && GroupJIDPattern.MatchString(chat.String()):
		// A group: kept by the app only when the group is turned on. The sender's phone, when WhatsApp shares it.
		pn := phoneOf(ctx, client, info.Sender, info.SenderAlt)
		if err := m.store.GroupInbound(ctx, channelID, chat.String(), PhoneFromJID(pn), name, text, info.ID); err != nil {
			return err
		}
	case chat.Server == types.DefaultUserServer || chat.Server == types.HiddenUserServer:
		// A chat WhatsApp addresses by private id carries the phone number alongside (SenderAlt) or in the LID map.
		// Without a phone number it's skipped, as before.
		pn := phoneOf(ctx, client, chat, info.Sender, info.SenderAlt)
		from := PhoneFromJID(pn)
		if from == nil {
			return nil
		}
		if err := m.store.Inbound(ctx, channelID, *from, name, text, info.ID); err != nil {
			return err
		}
	default:
		return nil // status updates, broadcasts and channels
	}
	// The file itself is fetched and saved by the app's every-minute job (POST /sessions/:id/media).
	media, err := MediaRef(e.Message, m.sealer)
	if err != nil || media == nil {
		return err
	}
	return m.store.InboundMedia(ctx, channelID, info.ID, *media)
}

func (m *Manager) connected(channelID string) (*whatsmeow.Client, error) {
	m.mu.Lock()
	s := m.sessions[channelID]
	m.mu.Unlock()
	if s == nil {
		return nil, errNotLinked
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.client == nil || s.status != StatusConnected {
		return nil, errNotLinked
	}
	return s.client, nil
}

// paced sends to a group after the pause since this number's last group message (one at a time per number).
func (m *Manager) paced(ctx context.Context, channelID string, media bool, fn func() (string, error)) (string, error) {
	m.mu.Lock()
	q := m.queues[channelID]
	if q == nil {
		q = &groupQueue{turn: make(chan struct{}, 1)}
		q.turn <- struct{}{}
		m.queues[channelID] = q
	}
	m.mu.Unlock()
	q.mu.Lock()
	if q.waiting >= GroupQueueMax {
		q.mu.Unlock()
		return "", errors.New("Too many group messages at once from this number. Try again in a minute.")
	}
	q.waiting++
	q.mu.Unlock()
	defer func() {
		q.mu.Lock()
		q.waiting--
		q.mu.Unlock()
	}()
	select {
	case <-q.turn:
	case <-ctx.Done():
		return "", ctx.Err()
	}
	defer func() {
		q.mu.Lock()
		q.last = time.Now()
		q.mu.Unlock()
		q.turn <- struct{}{}
	}()
	q.mu.Lock()
	wait := time.Until(q.last.Add(m.groupGap(media)))
	q.mu.Unlock()
	if wait > 0 {
		select {
		case <-time.After(wait):
		case <-ctx.Done():
			return "", ctx.Err()
		}
	}
	return fn()
}

// Send sends a text message; it returns WhatsApp's message id (used for delivery receipts).
func (m *Manager) Send(ctx context.Context, channelID, to, text string) (string, error) {
	client, err := m.connected(channelID)
	if err != nil {
		return "", err
	}
	jid, err := RecipientJID(to)
	if err != nil {
		return "", err
	}
	send := func() (string, error) {
		return m.sendOne(ctx, channelID, client, jid, &waE2E.Message{Conversation: proto.String(text)})
	}
	if jid.Server == types.GroupServer {
		return m.paced(ctx, channelID, false, send)
	}
	return send()
}

func (m *Manager) sendOne(ctx context.Context, channelID string, client *whatsmeow.Client, jid types.JID, msg *waE2E.Message) (string, error) {
	started := time.Now()
	resp, err := client.SendMessage(ctx, jid, msg)
	if err != nil {
		return "", err
	}
	if resp.ID == "" {
		return "", errors.New("WhatsApp didn't accept the message.")
	}
	m.logf("sent %s (%s) in %d ms", resp.ID, jidKind(jid), time.Since(started).Milliseconds())
	return resp.ID, nil
}

// SendFiles sends files (each as its own message: photo, video, voice/audio or document) with the text as the first
// file's caption. The app passes short-lived signed links to its private storage; each one is downloaded first, so a
// bad link doesn't leave the person with half the files. Returns the last message's id.
func (m *Manager) SendFiles(ctx context.Context, channelID, to, text string, files []FileLink) (string, error) {
	client, err := m.connected(channelID)
	if err != nil {
		return "", err
	}
	jid, err := RecipientJID(to)
	if err != nil {
		return "", err
	}
	send := func() (string, error) { return m.sendFilesTo(ctx, channelID, client, jid, text, files) }
	if jid.Server == types.GroupServer {
		return m.paced(ctx, channelID, true, send)
	}
	return send()
}

func (m *Manager) sendFilesTo(ctx context.Context, channelID string, client *whatsmeow.Client, jid types.JID, text string, files []FileLink) (string, error) {
	data := make([][]byte, len(files))
	for i, f := range files {
		b, err := DownloadFile(ctx, m.httpClient, f)
		if err != nil {
			return "", err
		}
		data[i] = b
	}
	caption := strings.TrimSpace(text)
	var id string
	// Voice notes and audio can't carry a caption: the text goes on its own first.
	if caption != "" && fileMediaType(files[0].ContentType) == whatsmeow.MediaAudio {
		sent, err := m.sendOne(ctx, channelID, client, jid, &waE2E.Message{Conversation: proto.String(caption)})
		if err != nil {
			return "", err
		}
		id, caption = sent, ""
	}
	for i, f := range files {
		up, err := client.Upload(ctx, data[i], fileMediaType(f.ContentType))
		if err != nil {
			return "", fmt.Errorf("Couldn't upload %s to WhatsApp. Try again.", f.Filename)
		}
		sent, err := m.sendOne(ctx, channelID, client, jid, FileMessage(f, up, caption))
		if err != nil {
			return "", err
		}
		id, caption = sent, ""
	}
	if id == "" {
		return "", errors.New("WhatsApp didn't accept the message.")
	}
	return id, nil
}

// DownloadFile fetches a file the app wants sent (https only, no redirects, 16 MB at most).
func DownloadFile(ctx context.Context, client *http.Client, f FileLink) ([]byte, error) {
	u, err := url.Parse(f.URL)
	if err != nil || u.Scheme != "https" || u.Host == "" {
		return nil, fmt.Errorf("Couldn't read the file %s.", f.Filename)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
	if err != nil {
		return nil, fmt.Errorf("Couldn't read the file %s.", f.Filename)
	}
	res, err := client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("Couldn't download the file %s. Try again.", f.Filename)
	}
	defer res.Body.Close()
	if res.StatusCode < 200 || res.StatusCode > 299 {
		return nil, fmt.Errorf("Couldn't download the file %s (the link may have expired). Try again.", f.Filename)
	}
	tooBig := fmt.Errorf("%s is too big for WhatsApp (16 MB at most).", f.Filename)
	if n, _ := strconv.ParseInt(res.Header.Get("Content-Length"), 10, 64); n > FileMaxBytes {
		return nil, tooBig
	}
	b, err := io.ReadAll(io.LimitReader(res.Body, FileMaxBytes+1))
	if err != nil {
		return nil, fmt.Errorf("Couldn't download the file %s. Try again.", f.Filename)
	}
	if len(b) > FileMaxBytes {
		return nil, tooBig
	}
	if len(b) == 0 {
		return nil, fmt.Errorf("The file %s is empty.", f.Filename)
	}
	return b, nil
}

// Groups lists the groups the linked number is in: id, name and member count.
func (m *Manager) Groups(ctx context.Context, channelID string) ([]Group, error) {
	client, err := m.connected(channelID)
	if err != nil {
		return nil, err
	}
	all, err := client.GetJoinedGroups(ctx)
	if err != nil {
		return nil, fmt.Errorf("Couldn't list the WhatsApp groups: %w", err)
	}
	out := []Group{}
	for _, g := range all {
		if g == nil || !GroupJIDPattern.MatchString(g.JID.String()) {
			continue
		}
		name := truncateRunes(g.GroupName.Name, 100)
		if name == "" {
			name = "WhatsApp group"
		}
		size := len(g.Participants)
		if size == 0 && g.ParticipantCount > 0 {
			size = g.ParticipantCount
		}
		out = append(out, Group{JID: g.JID.String(), Name: name, Size: size})
	}
	sort.SliceStable(out, func(i, j int) bool { return strings.ToLower(out[i].Name) < strings.ToLower(out[j].Name) })
	return out, nil
}

// Logout unlinks the WhatsApp and forgets the login.
func (m *Manager) Logout(ctx context.Context, channelID string) error {
	m.mu.Lock()
	s := m.sessions[channelID]
	m.mu.Unlock()
	var client *whatsmeow.Client
	if s != nil {
		s.mu.Lock()
		s.stopped = true
		client = s.client
		s.mu.Unlock()
		m.drop(channelID, s)
	}
	if client == nil {
		// Not running here: open the saved login, if any, to unlink it properly.
		if jid, _ := m.devices.ChannelJID(ctx, channelID); !jid.IsEmpty() {
			if dev, _ := m.devices.Container.GetDevice(ctx, jid); dev != nil {
				client = whatsmeow.NewClient(dev, m.waLog(channelID))
				if err := client.Connect(); err == nil {
					for i := 0; i < 40 && !client.IsLoggedIn(); i++ {
						time.Sleep(250 * time.Millisecond)
					}
				}
			}
		}
	}
	if client != nil {
		if err := client.Logout(ctx); err != nil {
			client.Disconnect()
			if client.Store.ID != nil {
				_ = client.Store.Delete(ctx)
			}
		}
	}
	m.retries.Forget(channelID)
	if err := m.devices.ForgetChannel(ctx, channelID); err != nil {
		return err
	}
	if err := m.store.Clear(ctx, channelID); err != nil {
		return err
	}
	return m.store.SetState(ctx, channelID, StatusDisconnected, nil, nil)
}

// Shutdown disconnects every session (logins are kept).
func (m *Manager) Shutdown() {
	m.mu.Lock()
	list := make([]*session, 0, len(m.sessions))
	for _, s := range m.sessions {
		list = append(list, s)
	}
	m.mu.Unlock()
	var wg sync.WaitGroup
	for _, s := range list {
		s.mu.Lock()
		s.stopped = true
		client := s.client
		if s.qrCancel != nil {
			s.qrCancel()
		}
		s.mu.Unlock()
		if client != nil {
			wg.Add(1)
			go func() { defer wg.Done(); client.Disconnect() }()
		}
	}
	wg.Wait()
}

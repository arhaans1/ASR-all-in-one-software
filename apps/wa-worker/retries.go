package main

import (
	"fmt"
	"sync"
	"time"
)

// RetryLogMax is how many retry events are kept per number (in memory, newest first in GET /sessions/:id/retries).
const RetryLogMax = 200

// RetryEvent is one step of handling a recipient's retry receipt (ids and kinds of id only, never numbers).
type RetryEvent struct {
	At     string  `json:"at"`
	Step   string  `json:"step"`
	ID     *string `json:"id"`
	Detail string  `json:"detail"`
}

// RetryLog keeps what happened to retry receipts per channel, and prints each as "retry <id> <step>: …".
type RetryLog struct {
	mu     sync.Mutex
	events map[string][]RetryEvent
	print  func(string)
	now    func() time.Time
}

func NewRetryLog(print func(string)) *RetryLog {
	return &RetryLog{events: map[string][]RetryEvent{}, print: print, now: time.Now}
}

func (l *RetryLog) Add(channelID, step, id, detail string) {
	ev := RetryEvent{At: l.now().UTC().Format("2006-01-02T15:04:05.000Z"), Step: step, Detail: Redact(detail)}
	if id != "" {
		ev.ID = &id
	}
	l.mu.Lock()
	list := append([]RetryEvent{ev}, l.events[channelID]...)
	if len(list) > RetryLogMax {
		list = list[:RetryLogMax]
	}
	l.events[channelID] = list
	l.mu.Unlock()
	if l.print != nil {
		l.print(fmt.Sprintf("retry %s %s: %s", orDash(id), step, ev.Detail))
	}
}

// List is newest first.
func (l *RetryLog) List(channelID string) []RetryEvent {
	l.mu.Lock()
	defer l.mu.Unlock()
	out := append([]RetryEvent{}, l.events[channelID]...)
	return out
}

func (l *RetryLog) Forget(channelID string) {
	l.mu.Lock()
	delete(l.events, channelID)
	l.mu.Unlock()
}

func orDash(s string) string {
	if s == "" {
		return "-"
	}
	return s
}

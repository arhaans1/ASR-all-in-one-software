package main

import (
	"testing"

	"go.mau.fi/whatsmeow"
	"go.mau.fi/whatsmeow/proto/waE2E"
	"go.mau.fi/whatsmeow/types"
	"google.golang.org/protobuf/proto"
)

func TestRecipientJID(t *testing.T) {
	cases := map[string]string{
		"+91 98765 43210":              "919876543210@s.whatsapp.net",
		"919876543210":                 "919876543210@s.whatsapp.net",
		"120363012345678901@g.us":      "120363012345678901@g.us",
		"919876543210-1600000000@g.us": "919876543210-1600000000@g.us",
	}
	for in, want := range cases {
		got, err := RecipientJID(in)
		if err != nil || got.String() != want {
			t.Errorf("RecipientJID(%q) = %v, %v; want %s", in, got, err, want)
		}
	}
	for _, bad := range []string{"", "12345", "+1234567890123456", "abc@g.us"} {
		if _, err := RecipientJID(bad); err == nil || err.Error() != "That phone number needs a country code, e.g. +91…" {
			t.Errorf("RecipientJID(%q) err = %v", bad, err)
		}
	}
}

func TestPhoneFromJID(t *testing.T) {
	if p := PhoneFromJID(types.NewADJID("919876543210", 0, 12)); p == nil || *p != "+919876543210" {
		t.Fatalf("pn: %v", p)
	}
	if p := PhoneFromJID(types.NewJID("123456789012345", types.HiddenUserServer)); p != nil {
		t.Fatalf("lid gave a phone: %v", *p)
	}
	if p := PhoneFromJID(types.NewJID("120363012345678901", types.GroupServer)); p != nil {
		t.Fatal("group gave a phone")
	}
}

func TestMessageText(t *testing.T) {
	cases := []struct {
		msg  *waE2E.Message
		want string
		ok   bool
	}{
		{&waE2E.Message{Conversation: proto.String("hi")}, "hi", true},
		{&waE2E.Message{ExtendedTextMessage: &waE2E.ExtendedTextMessage{Text: proto.String("link")}}, "link", true},
		{&waE2E.Message{ImageMessage: &waE2E.ImageMessage{Caption: proto.String("look")}}, "look", true},
		{&waE2E.Message{ImageMessage: &waE2E.ImageMessage{}}, "[Photo]", true},
		{&waE2E.Message{VideoMessage: &waE2E.VideoMessage{}}, "[Video]", true},
		{&waE2E.Message{AudioMessage: &waE2E.AudioMessage{}}, "[Voice message]", true},
		{&waE2E.Message{DocumentMessage: &waE2E.DocumentMessage{}}, "[Document]", true},
		{&waE2E.Message{StickerMessage: &waE2E.StickerMessage{}}, "[Sticker]", true},
		{&waE2E.Message{LocationMessage: &waE2E.LocationMessage{}}, "[Location]", true},
		{&waE2E.Message{ContactMessage: &waE2E.ContactMessage{}}, "[Contact card]", true},
		{&waE2E.Message{DocumentWithCaptionMessage: &waE2E.FutureProofMessage{Message: &waE2E.Message{
			DocumentMessage: &waE2E.DocumentMessage{Caption: proto.String("the file")}}}}, "the file", true},
		{&waE2E.Message{ReactionMessage: &waE2E.ReactionMessage{Text: proto.String("👍")}}, "", false},
		{&waE2E.Message{ProtocolMessage: &waE2E.ProtocolMessage{}}, "", false},
		{nil, "", false},
	}
	for i, c := range cases {
		got, ok := MessageText(c.msg)
		if got != c.want || ok != c.ok {
			t.Errorf("case %d: %q, %v; want %q, %v", i, got, ok, c.want, c.ok)
		}
	}
}

func TestFileMessage(t *testing.T) {
	up := whatsmeow.UploadResponse{URL: "https://mmg", DirectPath: "/d", MediaKey: []byte{1}, FileLength: 3}
	if m := FileMessage(FileLink{ContentType: "image/png"}, up, "cap"); m.GetImageMessage().GetCaption() != "cap" {
		t.Fatal("image")
	}
	if m := FileMessage(FileLink{ContentType: "video/mp4"}, up, ""); m.GetVideoMessage() == nil || m.GetVideoMessage().Caption != nil {
		t.Fatal("video")
	}
	voice := FileMessage(FileLink{ContentType: "audio/ogg"}, up, "")
	if !voice.GetAudioMessage().GetPTT() || voice.GetAudioMessage().GetMimetype() != "audio/ogg; codecs=opus" {
		t.Fatal("voice note")
	}
	if m := FileMessage(FileLink{ContentType: "audio/mpeg"}, up, ""); m.GetAudioMessage().GetPTT() {
		t.Fatal("mp3 as voice note")
	}
	doc := FileMessage(FileLink{ContentType: "application/pdf", Filename: "a.pdf"}, up, "c")
	if doc.GetDocumentMessage().GetFileName() != "a.pdf" || doc.GetDocumentMessage().GetCaption() != "c" {
		t.Fatal("document")
	}
	if m := FileMessage(FileLink{ContentType: "image/gif"}, up, ""); m.GetDocumentMessage() == nil {
		t.Fatal("gif should go as a document")
	}
}

func TestReceiptStatus(t *testing.T) {
	cases := map[types.ReceiptType]string{
		types.ReceiptTypeDelivered: "delivered", types.ReceiptTypeRead: "read", types.ReceiptTypePlayed: "read",
		types.ReceiptTypeServerError: "failed", types.ReceiptTypeRetry: "", types.ReceiptTypeSender: "",
	}
	for in, want := range cases {
		if got := ReceiptStatus(in); got != want {
			t.Errorf("ReceiptStatus(%q) = %q; want %q", in, got, want)
		}
	}
}

func TestRedactAndKinds(t *testing.T) {
	if got := Redact("from 919876543210:12@s.whatsapp.net and 123456789012345@lid, device 12"); got != "from <id>:12@s.whatsapp.net and <id>@lid, device 12" {
		t.Fatal(got)
	}
	if jidKind(types.NewJID("1", types.HiddenUserServer)) != "lid" || jidKind(types.NewJID("1", types.DefaultUserServer)) != "pn" ||
		jidKind(types.NewJID("1", types.GroupServer)) != "group" || jidKind(types.NewJID("1", types.BroadcastServer)) != "other" {
		t.Fatal("kinds")
	}
}

func TestRetryLog(t *testing.T) {
	var lines []string
	l := NewRetryLog(func(s string) { lines = append(lines, s) })
	for i := 0; i < RetryLogMax+5; i++ {
		l.Add("c", "resend", "ID1", "to 919876543210 device 3")
	}
	l.Add("c", "receipt", "", "x")
	got := l.List("c")
	if len(got) != RetryLogMax || got[0].Step != "receipt" || got[0].ID != nil || got[1].Detail != "to <id> device 3" {
		t.Fatalf("log: %d %+v", len(got), got[:2])
	}
	if lines[0] != "retry ID1 resend: to <id> device 3" {
		t.Fatal(lines[0])
	}
	l.Forget("c")
	if len(l.List("c")) != 0 {
		t.Fatal("not forgotten")
	}
}

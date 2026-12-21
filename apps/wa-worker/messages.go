package main

import (
	"errors"
	"regexp"
	"strings"

	"go.mau.fi/whatsmeow"
	"go.mau.fi/whatsmeow/proto/waE2E"
	"go.mau.fi/whatsmeow/types"
	"google.golang.org/protobuf/proto"
)

// GroupJIDPattern is a WhatsApp group's id: "120363012345678901@g.us" (older groups: "<creator>-<time>@g.us").
var GroupJIDPattern = regexp.MustCompile(`^[0-9]+(-[0-9]+)?@g\.us$`)

var nonDigits = regexp.MustCompile(`\D`)

var errBadNumber = errors.New("That phone number needs a country code, e.g. +91…")

// RecipientJID is who a message goes to: a group as it is, a phone number (with country code) as a WhatsApp user.
// whatsmeow sends to the person's private id (LID) by itself when WhatsApp has moved the chat to it.
func RecipientJID(to string) (types.JID, error) {
	v := strings.TrimSpace(to)
	if GroupJIDPattern.MatchString(v) {
		return types.ParseJID(v)
	}
	digits := nonDigits.ReplaceAllString(v, "")
	if len(digits) < 8 || len(digits) > 15 {
		return types.JID{}, errBadNumber
	}
	return types.NewJID(digits, types.DefaultUserServer), nil
}

// PhoneFromJID: "919876543210:12@s.whatsapp.net" → "+919876543210" (only for phone-number JIDs).
func PhoneFromJID(jid types.JID) *string {
	if jid.Server != types.DefaultUserServer {
		return nil
	}
	digits := nonDigits.ReplaceAllString(jid.User, "")
	if digits == "" {
		return nil
	}
	p := "+" + digits
	return &p
}

// MessageText is the text of an incoming message (captions for media; a label for anything else; "" when it isn't
// something to show, such as reactions and protocol messages).
func MessageText(msg *waE2E.Message) (string, bool) {
	if msg == nil {
		return "", false
	}
	if inner := msg.GetDocumentWithCaptionMessage().GetMessage(); inner != nil {
		msg = inner
	}
	if msg.Conversation != nil {
		return msg.GetConversation(), true
	}
	for _, text := range []string{
		msg.GetExtendedTextMessage().GetText(), msg.GetImageMessage().GetCaption(),
		msg.GetVideoMessage().GetCaption(), msg.GetDocumentMessage().GetCaption(),
	} {
		if text != "" {
			return text, true
		}
	}
	switch {
	case msg.GetImageMessage() != nil:
		return "[Photo]", true
	case msg.GetVideoMessage() != nil:
		return "[Video]", true
	case msg.GetAudioMessage() != nil:
		return "[Voice message]", true
	case msg.GetDocumentMessage() != nil:
		return "[Document]", true
	case msg.GetStickerMessage() != nil:
		return "[Sticker]", true
	case msg.GetLocationMessage() != nil:
		return "[Location]", true
	case msg.GetContactMessage() != nil:
		return "[Contact card]", true
	case msg.GetExtendedTextMessage() != nil:
		return "", true // an empty text
	}
	return "", false
}

// FileLink is a file the app wants sent: a short-lived https link, its name and type.
type FileLink struct {
	URL         string `json:"url"`
	Filename    string `json:"filename"`
	ContentType string `json:"contentType"`
}

// fileMediaType is how a file is sent: photos and videos show inline, audio plays, anything else is a document.
func fileMediaType(contentType string) whatsmeow.MediaType {
	switch t := strings.ToLower(contentType); {
	case t == "image/jpeg" || t == "image/png" || t == "image/webp":
		return whatsmeow.MediaImage
	case t == "video/mp4" || t == "video/3gpp":
		return whatsmeow.MediaVideo
	case strings.HasPrefix(t, "audio/"):
		return whatsmeow.MediaAudio
	}
	return whatsmeow.MediaDocument
}

// FileMessage is the WhatsApp message for one uploaded file. Voice notes (audio/ogg) play as voice messages.
func FileMessage(file FileLink, up whatsmeow.UploadResponse, caption string) *waE2E.Message {
	t := strings.ToLower(file.ContentType)
	opt := func(s string) *string {
		if s == "" {
			return nil
		}
		return proto.String(s)
	}
	switch fileMediaType(t) {
	case whatsmeow.MediaImage:
		return &waE2E.Message{ImageMessage: &waE2E.ImageMessage{
			URL: proto.String(up.URL), DirectPath: proto.String(up.DirectPath), MediaKey: up.MediaKey, Mimetype: proto.String(t),
			FileEncSHA256: up.FileEncSHA256, FileSHA256: up.FileSHA256, FileLength: proto.Uint64(up.FileLength), Caption: opt(caption),
		}}
	case whatsmeow.MediaVideo:
		return &waE2E.Message{VideoMessage: &waE2E.VideoMessage{
			URL: proto.String(up.URL), DirectPath: proto.String(up.DirectPath), MediaKey: up.MediaKey, Mimetype: proto.String(t),
			FileEncSHA256: up.FileEncSHA256, FileSHA256: up.FileSHA256, FileLength: proto.Uint64(up.FileLength), Caption: opt(caption),
		}}
	case whatsmeow.MediaAudio:
		mime, ptt := t, false
		if t == "audio/ogg" {
			mime, ptt = "audio/ogg; codecs=opus", true
		}
		return &waE2E.Message{AudioMessage: &waE2E.AudioMessage{
			URL: proto.String(up.URL), DirectPath: proto.String(up.DirectPath), MediaKey: up.MediaKey, Mimetype: proto.String(mime),
			FileEncSHA256: up.FileEncSHA256, FileSHA256: up.FileSHA256, FileLength: proto.Uint64(up.FileLength), PTT: proto.Bool(ptt),
		}}
	}
	mime := t
	if mime == "" {
		mime = "application/octet-stream"
	}
	return &waE2E.Message{DocumentMessage: &waE2E.DocumentMessage{
		URL: proto.String(up.URL), DirectPath: proto.String(up.DirectPath), MediaKey: up.MediaKey, Mimetype: proto.String(mime),
		FileEncSHA256: up.FileEncSHA256, FileSHA256: up.FileSHA256, FileLength: proto.Uint64(up.FileLength),
		FileName: proto.String(file.Filename), Title: proto.String(file.Filename), Caption: opt(caption),
	}}
}

// ReceiptStatus maps a receipt from the recipient to the app's message status ("" for receipts the app doesn't show).
func ReceiptStatus(t types.ReceiptType) string {
	switch t {
	case types.ReceiptTypeDelivered:
		return "delivered"
	case types.ReceiptTypeRead, types.ReceiptTypePlayed:
		return "read"
	case types.ReceiptTypeServerError:
		return "failed"
	}
	return ""
}

// jidKind is what kind of id a JID is, for logs without numbers: "lid", "pn", "group" or "other".
func jidKind(jid types.JID) string {
	switch jid.Server {
	case types.HiddenUserServer, types.HostedLIDServer:
		return "lid"
	case types.DefaultUserServer, types.HostedServer:
		return "pn"
	case types.GroupServer:
		return "group"
	}
	return "other"
}

// longNumbers are digit runs that may be phone numbers or private ids; logs show "<id>" instead.
var longNumbers = regexp.MustCompile(`\d{8,}`)

// Redact takes numbers out of a log line.
func Redact(s string) string { return longNumbers.ReplaceAllString(s, "<id>") }

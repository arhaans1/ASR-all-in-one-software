package main

import (
	"bytes"
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"golang.org/x/crypto/hkdf"

	"go.mau.fi/whatsmeow/proto/waE2E"
)

// MediaKinds the app asks for (POST /sessions/:id/media).
var mediaKinds = map[string]bool{"image": true, "video": true, "audio": true, "document": true, "sticker": true}

// mediaRefFields is what the sealed reference keeps: only what's needed to download the file later (no thumbnails,
// quoted messages or captions). The JSON matches the Node worker's (Buffers as {"type":"Buffer","data":"<base64>"},
// Baileys' BufferJSON), so references sealed before the switch still open.
type mediaRefFields struct {
	URL               string `json:"url,omitempty"`
	DirectPath        string `json:"directPath,omitempty"`
	MediaKey          []byte `json:"-"`
	Mimetype          string `json:"mimetype,omitempty"`
	FileLength        uint64 `json:"-"`
	FileSHA256        []byte `json:"-"`
	FileEncSHA256     []byte `json:"-"`
	FileName          string `json:"fileName,omitempty"`
	MediaKeyTimestamp int64  `json:"-"`
}

type bufferJSON struct {
	Type string `json:"type"`
	Data string `json:"data"`
}

func (f mediaRefFields) MarshalJSON() ([]byte, error) {
	out := map[string]any{}
	if f.URL != "" {
		out["url"] = f.URL
	}
	if f.DirectPath != "" {
		out["directPath"] = f.DirectPath
	}
	if f.Mimetype != "" {
		out["mimetype"] = f.Mimetype
	}
	if f.FileName != "" {
		out["fileName"] = f.FileName
	}
	buf := func(k string, b []byte) {
		if len(b) > 0 {
			out[k] = bufferJSON{Type: "Buffer", Data: base64.StdEncoding.EncodeToString(b)}
		}
	}
	buf("mediaKey", f.MediaKey)
	buf("fileSha256", f.FileSHA256)
	buf("fileEncSha256", f.FileEncSHA256)
	if f.FileLength > 0 {
		out["fileLength"] = f.FileLength
	}
	if f.MediaKeyTimestamp > 0 {
		out["mediaKeyTimestamp"] = f.MediaKeyTimestamp
	}
	return json.Marshal(out)
}

func (f *mediaRefFields) UnmarshalJSON(data []byte) error {
	var raw map[string]json.RawMessage
	if err := json.Unmarshal(data, &raw); err != nil {
		return err
	}
	str := func(k string) string {
		var s string
		_ = json.Unmarshal(raw[k], &s)
		return s
	}
	f.URL, f.DirectPath, f.Mimetype, f.FileName = str("url"), str("directPath"), str("mimetype"), str("fileName")
	f.MediaKey, f.FileSHA256, f.FileEncSHA256 = jsonBytes(raw["mediaKey"]), jsonBytes(raw["fileSha256"]), jsonBytes(raw["fileEncSha256"])
	f.FileLength = uint64(jsonNumber(raw["fileLength"]))
	f.MediaKeyTimestamp = jsonNumber(raw["mediaKeyTimestamp"])
	return nil
}

// jsonBytes reads Baileys' BufferJSON ({"type":"Buffer","data":"<base64>" or [bytes]}) or a plain base64 string.
func jsonBytes(raw json.RawMessage) []byte {
	if len(raw) == 0 {
		return nil
	}
	var s string
	if json.Unmarshal(raw, &s) == nil {
		b, _ := base64.StdEncoding.DecodeString(s)
		return b
	}
	var obj struct {
		Type string          `json:"type"`
		Data json.RawMessage `json:"data"`
	}
	if json.Unmarshal(raw, &obj) != nil || obj.Type != "Buffer" {
		return nil
	}
	if json.Unmarshal(obj.Data, &s) == nil {
		b, _ := base64.StdEncoding.DecodeString(s)
		return b
	}
	var arr []byte
	var ints []int
	if json.Unmarshal(obj.Data, &ints) == nil {
		for _, v := range ints {
			arr = append(arr, byte(v))
		}
	}
	return arr
}

// jsonNumber reads a number, a numeric string, or a protobuf.js Long ({"low":…,"high":…}).
func jsonNumber(raw json.RawMessage) int64 {
	if len(raw) == 0 {
		return 0
	}
	var n float64
	if json.Unmarshal(raw, &n) == nil {
		return int64(n)
	}
	var s string
	if json.Unmarshal(raw, &s) == nil {
		v, _ := strconv.ParseInt(s, 10, 64)
		return v
	}
	var long struct{ Low, High int64 }
	if json.Unmarshal(raw, &long) == nil {
		return long.High<<32 | (long.Low & 0xffffffff)
	}
	return 0
}

// downloadable is the part of each media message the reference needs.
type downloadable interface {
	GetURL() string
	GetDirectPath() string
	GetMediaKey() []byte
	GetMimetype() string
	GetFileLength() uint64
	GetFileSHA256() []byte
	GetFileEncSHA256() []byte
	GetMediaKeyTimestamp() int64
}

// MediaRef finds an incoming photo, video, voice note, document or sticker and seals a reference to it (with
// APP_ENCRYPTION_KEY) that the app hands back to POST /sessions/:id/media to fetch the file. Nil when there's none.
func MediaRef(msg *waE2E.Message, sealer *Sealer) (*MediaInfo, error) {
	if msg == nil {
		return nil, nil
	}
	if inner := msg.GetDocumentWithCaptionMessage().GetMessage(); inner != nil {
		msg = inner
	}
	type candidate struct {
		kind string
		part downloadable
		name string
	}
	var found *candidate
	switch {
	case msg.GetImageMessage() != nil:
		found = &candidate{"image", msg.GetImageMessage(), ""}
	case msg.GetVideoMessage() != nil:
		found = &candidate{"video", msg.GetVideoMessage(), ""}
	case msg.GetAudioMessage() != nil:
		found = &candidate{"audio", msg.GetAudioMessage(), ""}
	case msg.GetDocumentMessage() != nil:
		found = &candidate{"document", msg.GetDocumentMessage(), msg.GetDocumentMessage().GetFileName()}
	case msg.GetStickerMessage() != nil:
		found = &candidate{"sticker", msg.GetStickerMessage(), ""}
	}
	if found == nil || len(found.part.GetMediaKey()) == 0 || (found.part.GetDirectPath() == "" && found.part.GetURL() == "") {
		return nil, nil
	}
	p := found.part
	fields := mediaRefFields{
		URL: p.GetURL(), DirectPath: p.GetDirectPath(), MediaKey: p.GetMediaKey(), Mimetype: p.GetMimetype(),
		FileLength: p.GetFileLength(), FileSHA256: p.GetFileSHA256(), FileEncSHA256: p.GetFileEncSHA256(),
		FileName: found.name, MediaKeyTimestamp: p.GetMediaKeyTimestamp(),
	}
	raw, err := json.Marshal(fields)
	if err != nil {
		return nil, err
	}
	sealed, err := sealer.Seal(string(raw))
	if err != nil {
		return nil, err
	}
	info := &MediaInfo{Kind: found.kind, MimeType: p.GetMimetype(), Raw: sealed}
	if name := strings.TrimSpace(found.name); name != "" {
		name = truncateRunes(found.name, 200)
		info.Filename = &name
	}
	return info, nil
}

// OpenMediaRef opens a sealed reference (nil if it isn't one).
func OpenMediaRef(raw string, sealer *Sealer) *mediaRefFields {
	plain, err := sealer.Open(raw)
	if err != nil {
		return nil
	}
	var f mediaRefFields
	if json.Unmarshal([]byte(plain), &f) != nil || len(f.MediaKey) == 0 || (f.DirectPath == "" && f.URL == "") {
		return nil
	}
	return &f
}

var (
	errMediaGone   = errors.New("WhatsApp no longer has that file")
	errMediaTooBig = errors.New("the file is too big")
)

// The HKDF info string of each kind (stickers are encrypted as images).
var mediaKeyInfo = map[string]string{
	"image": "WhatsApp Image Keys", "sticker": "WhatsApp Image Keys", "video": "WhatsApp Video Keys",
	"audio": "WhatsApp Audio Keys", "document": "WhatsApp Document Keys",
}

// MediaHost is where files are fetched by their direct path (Baileys used the same host).
const MediaHost = "https://mmg.whatsapp.net"

// MediaDownloader downloads and decrypts a file; errMediaTooBig past maxBytes, errMediaGone when WhatsApp no longer has it.
type MediaDownloader func(ctx context.Context, ref *mediaRefFields, kind string, maxBytes int64) ([]byte, error)

// DownloadMedia fetches the encrypted file from WhatsApp's media servers and decrypts it. No WhatsApp session is
// needed: the reference carries the key.
func DownloadMedia(client *http.Client, host string) MediaDownloader {
	return func(ctx context.Context, ref *mediaRefFields, kind string, maxBytes int64) ([]byte, error) {
		info, ok := mediaKeyInfo[kind]
		if !ok {
			return nil, fmt.Errorf("unknown kind of file %q", kind)
		}
		if ref.FileLength > 0 && ref.FileLength > uint64(maxBytes) {
			return nil, errMediaTooBig
		}
		target := ref.URL
		if ref.DirectPath != "" {
			target = host + ref.DirectPath
		}
		u, err := url.Parse(target)
		if err != nil || u.Scheme != "https" {
			return nil, errors.New("bad media address")
		}
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
		if err != nil {
			return nil, err
		}
		req.Header.Set("Origin", "https://web.whatsapp.com")
		res, err := client.Do(req)
		if err != nil {
			return nil, err
		}
		defer res.Body.Close()
		if res.StatusCode == http.StatusNotFound || res.StatusCode == http.StatusGone || res.StatusCode == http.StatusForbidden {
			return nil, errMediaGone
		}
		if res.StatusCode != http.StatusOK {
			return nil, fmt.Errorf("WhatsApp's media server answered %d", res.StatusCode)
		}
		// Encrypted: the file padded to 16 bytes, plus a 10-byte MAC.
		limit := maxBytes + 16 + 10
		if res.ContentLength > limit {
			return nil, errMediaTooBig
		}
		enc, err := io.ReadAll(io.LimitReader(res.Body, limit+1))
		if err != nil {
			return nil, err
		}
		if int64(len(enc)) > limit {
			return nil, errMediaTooBig
		}
		plain, err := DecryptMedia(enc, ref.MediaKey, info, ref.FileEncSHA256)
		if err != nil {
			return nil, err
		}
		if int64(len(plain)) > maxBytes {
			return nil, errMediaTooBig
		}
		return plain, nil
	}
}

// mediaKeys expands a media key: IV, AES key and MAC key.
func mediaKeys(mediaKey []byte, info string) (iv, cipherKey, macKey []byte, err error) {
	expanded := make([]byte, 112)
	if _, err = io.ReadFull(hkdf.New(sha256.New, mediaKey, nil, []byte(info)), expanded); err != nil {
		return
	}
	return expanded[:16], expanded[16:48], expanded[48:80], nil
}

// DecryptMedia checks the MAC (and the encrypted hash when known) and decrypts (AES-256-CBC, PKCS#7).
func DecryptMedia(enc, mediaKey []byte, info string, encSHA256 []byte) ([]byte, error) {
	if len(enc) < 10+aes.BlockSize || (len(enc)-10)%aes.BlockSize != 0 {
		return nil, errors.New("the file from WhatsApp is damaged")
	}
	if len(encSHA256) == 32 {
		sum := sha256.Sum256(enc)
		if !bytes.Equal(sum[:], encSHA256) {
			return nil, errors.New("the file from WhatsApp doesn't match its hash")
		}
	}
	iv, cipherKey, macKey, err := mediaKeys(mediaKey, info)
	if err != nil {
		return nil, err
	}
	data, mac := enc[:len(enc)-10], enc[len(enc)-10:]
	h := hmac.New(sha256.New, macKey)
	h.Write(iv)
	h.Write(data)
	if !hmac.Equal(h.Sum(nil)[:10], mac) {
		return nil, errors.New("the file from WhatsApp failed its check")
	}
	block, err := aes.NewCipher(cipherKey)
	if err != nil {
		return nil, err
	}
	out := make([]byte, len(data))
	cipher.NewCBCDecrypter(block, iv).CryptBlocks(out, data)
	pad := int(out[len(out)-1])
	if pad < 1 || pad > aes.BlockSize || pad > len(out) {
		return nil, errors.New("the file from WhatsApp is damaged")
	}
	return out[:len(out)-pad], nil
}

// EncryptMedia is DecryptMedia's reverse (used by tests).
func EncryptMedia(plain, mediaKey []byte, info string) ([]byte, error) {
	iv, cipherKey, macKey, err := mediaKeys(mediaKey, info)
	if err != nil {
		return nil, err
	}
	pad := aes.BlockSize - len(plain)%aes.BlockSize
	padded := append(append([]byte{}, plain...), bytes.Repeat([]byte{byte(pad)}, pad)...)
	block, err := aes.NewCipher(cipherKey)
	if err != nil {
		return nil, err
	}
	data := make([]byte, len(padded))
	cipher.NewCBCEncrypter(block, iv).CryptBlocks(data, padded)
	h := hmac.New(sha256.New, macKey)
	h.Write(iv)
	h.Write(data)
	return append(data, h.Sum(nil)[:10]...), nil
}

func truncateRunes(s string, n int) string {
	r := []rune(s)
	if len(r) > n {
		return string(r[:n])
	}
	return s
}

var defaultMediaClient = &http.Client{Timeout: 40 * time.Second}

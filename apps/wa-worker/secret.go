package main

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/base64"
	"errors"
	"strings"
)

// Sealer encrypts and decrypts values exactly as encryptSecret / decryptSecret in packages/core/src/ai.ts do
// (AES-256-GCM with APP_ENCRYPTION_KEY; "v1.<iv>.<tag>.<ciphertext>", each part base64url without padding), so values
// sealed by the app or the old Node worker open here and the other way round.
type Sealer struct{ gcm cipher.AEAD }

var errSecretFormat = errors.New("unrecognised secret format")

// NewSealer takes APP_ENCRYPTION_KEY: 32 random bytes, base64-encoded.
func NewSealer(keyBase64 string) (*Sealer, error) {
	key, err := base64.StdEncoding.DecodeString(strings.TrimSpace(keyBase64))
	if err != nil || len(key) != 32 {
		return nil, errors.New("APP_ENCRYPTION_KEY must be 32 random bytes, base64-encoded (openssl rand -base64 32)")
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	return &Sealer{gcm: gcm}, nil
}

var b64url = base64.RawURLEncoding

func (s *Sealer) Seal(plain string) (string, error) {
	iv := make([]byte, 12)
	if _, err := rand.Read(iv); err != nil {
		return "", err
	}
	out := s.gcm.Seal(nil, iv, []byte(plain), nil)
	ct, tag := out[:len(out)-16], out[len(out)-16:]
	return strings.Join([]string{"v1", b64url.EncodeToString(iv), b64url.EncodeToString(tag), b64url.EncodeToString(ct)}, "."), nil
}

func (s *Sealer) Open(sealed string) (string, error) {
	parts := strings.Split(sealed, ".")
	if len(parts) != 4 || parts[0] != "v1" || parts[1] == "" || parts[2] == "" {
		return "", errSecretFormat
	}
	iv, err1 := decodeB64URL(parts[1])
	tag, err2 := decodeB64URL(parts[2])
	ct, err3 := decodeB64URL(parts[3])
	if err1 != nil || err2 != nil || err3 != nil || len(iv) != 12 || len(tag) != 16 {
		return "", errSecretFormat
	}
	plain, err := s.gcm.Open(nil, iv, append(ct, tag...), nil)
	if err != nil {
		return "", err
	}
	return string(plain), nil
}

// Node's base64url decoder accepts padding too; be as lenient.
func decodeB64URL(s string) ([]byte, error) { return b64url.DecodeString(strings.TrimRight(s, "=")) }

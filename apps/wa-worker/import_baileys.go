package main

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"

	"go.mau.fi/whatsmeow/proto/waAdv"
	"go.mau.fi/whatsmeow/store"
	"go.mau.fi/whatsmeow/types"
	"go.mau.fi/whatsmeow/util/keys"
)

// The old (Baileys) worker kept each linked number's WhatsApp login in the app's database (whatsapp_qr_auth, sealed
// with APP_ENCRYPTION_KEY). ImportBaileysLogin turns it into a whatsmeow login the first time a channel starts here, so
// numbers that were linked keep working without scanning a new QR. Only the device's own keys move (noise, identity,
// signed pre-key, registration id, the account signature) plus its unused one-time pre-keys; Signal sessions with
// contacts don't, and are made again on the next message (whatsmeow asks for keys, or answers the contact's retry).

type baileysKeyPair struct {
	Private json.RawMessage `json:"private"`
	Public  json.RawMessage `json:"public"`
}

type baileysCreds struct {
	NoiseKey          baileysKeyPair `json:"noiseKey"`
	SignedIdentityKey baileysKeyPair `json:"signedIdentityKey"`
	SignedPreKey      struct {
		KeyPair   baileysKeyPair  `json:"keyPair"`
		Signature json.RawMessage `json:"signature"`
		KeyID     uint32          `json:"keyId"`
	} `json:"signedPreKey"`
	RegistrationID uint32 `json:"registrationId"`
	AdvSecretKey   string `json:"advSecretKey"`
	Me             *struct {
		ID   string `json:"id"`
		LID  string `json:"lid"`
		Name string `json:"name"`
	} `json:"me"`
	Account *struct {
		Details             json.RawMessage `json:"details"`
		AccountSignatureKey json.RawMessage `json:"accountSignatureKey"`
		AccountSignature    json.RawMessage `json:"accountSignature"`
		DeviceSignature     json.RawMessage `json:"deviceSignature"`
	} `json:"account"`
	Platform                string `json:"platform"`
	NextPreKeyID            uint32 `json:"nextPreKeyId"`
	FirstUnuploadedPreKeyID uint32 `json:"firstUnuploadedPreKeyId"`
}

// keyPairFrom checks a Baileys key pair (32-byte private key; public key with or without the 0x05 type byte).
func keyPairFrom(kp baileysKeyPair) (*keys.KeyPair, error) {
	priv := jsonBytes(kp.Private)
	if len(priv) != 32 {
		return nil, errors.New("bad private key")
	}
	pair := keys.NewKeyPairFromPrivateKey([32]byte(priv))
	pub := jsonBytes(kp.Public)
	if len(pub) == 33 {
		pub = pub[1:]
	}
	if len(pub) == 32 && [32]byte(pub) != *pair.Pub {
		return nil, errors.New("key pair doesn't match")
	}
	return pair, nil
}

// DeviceFromBaileys builds a whatsmeow login from the old worker's creds (JSON with Baileys' BufferJSON Buffers).
func DeviceFromBaileys(dev *store.Device, credsJSON string) (*baileysCreds, error) {
	var c baileysCreds
	if err := json.Unmarshal([]byte(credsJSON), &c); err != nil {
		return nil, fmt.Errorf("creds: %w", err)
	}
	if c.Me == nil || c.Me.ID == "" || c.Account == nil {
		return nil, errors.New("the old login was never linked")
	}
	id, err := types.ParseJID(c.Me.ID)
	if err != nil || id.Server != types.DefaultUserServer {
		return nil, errors.New("the old login has no phone-number id")
	}
	noise, err := keyPairFrom(c.NoiseKey)
	if err != nil {
		return nil, fmt.Errorf("noise key: %w", err)
	}
	identity, err := keyPairFrom(c.SignedIdentityKey)
	if err != nil {
		return nil, fmt.Errorf("identity key: %w", err)
	}
	spk, err := keyPairFrom(c.SignedPreKey.KeyPair)
	if err != nil {
		return nil, fmt.Errorf("signed pre-key: %w", err)
	}
	sig := jsonBytes(c.SignedPreKey.Signature)
	if len(sig) != 64 {
		return nil, errors.New("signed pre-key: bad signature")
	}
	adv, err := base64.StdEncoding.DecodeString(c.AdvSecretKey)
	if err != nil || len(adv) != 32 {
		return nil, errors.New("bad adv secret")
	}
	account := &waAdv.ADVSignedDeviceIdentity{
		Details:             jsonBytes(c.Account.Details),
		AccountSignatureKey: jsonBytes(c.Account.AccountSignatureKey),
		AccountSignature:    jsonBytes(c.Account.AccountSignature),
		DeviceSignature:     jsonBytes(c.Account.DeviceSignature),
	}
	if len(account.Details) == 0 || len(account.AccountSignature) != 64 || len(account.DeviceSignature) != 64 {
		return nil, errors.New("bad account signature")
	}
	dev.NoiseKey = noise
	dev.IdentityKey = identity
	dev.SignedPreKey = &keys.PreKey{KeyPair: *spk, KeyID: c.SignedPreKey.KeyID, Signature: (*[64]byte)(sig)}
	dev.RegistrationID = c.RegistrationID
	dev.AdvSecretKey = adv
	dev.ID = &id
	if c.Me.LID != "" {
		if lid, err := types.ParseJID(c.Me.LID); err == nil && lid.Server == types.HiddenUserServer {
			dev.LID = lid
		}
	}
	dev.Account = account
	dev.Platform = c.Platform
	dev.PushName = c.Me.Name
	return &c, nil
}

// preKeyBatch is how many one-time pre-keys are read per query.
const preKeyBatch = 500

// ImportBaileysLogin moves a channel's old login into the whatsmeow store (nil when there's none to import).
func ImportBaileysLogin(ctx context.Context, st Store, devices *DeviceDB, channelID string) (*store.Device, error) {
	found, err := st.Read(ctx, channelID, []string{"creds"})
	if err != nil {
		return nil, err
	}
	credsJSON, ok := found["creds"]
	if !ok {
		return nil, nil
	}
	dev := devices.Container.NewDevice()
	creds, err := DeviceFromBaileys(dev, credsJSON)
	if err != nil {
		return nil, err
	}
	if existing, err := devices.Container.GetDevice(ctx, *dev.ID); err == nil && existing != nil {
		// Already here (linked to another channel, or imported before the map was saved): use it as it is.
		return existing, devices.SetChannelJID(ctx, channelID, *dev.ID)
	}
	if err := devices.Container.PutDevice(ctx, dev); err != nil {
		return nil, err
	}
	if n, err := importPreKeys(ctx, st, devices, channelID, *dev.ID, creds); err != nil {
		// Not fatal: contacts starting a new chat with an old pre-key get a retry and try again.
		fmt.Printf("[wa] importing the old pre-keys of %s failed: %v\n", channelID, err)
	} else if n > 0 {
		fmt.Printf("[wa] imported %d old pre-keys of %s\n", n, channelID)
	}
	if err := devices.SetChannelJID(ctx, channelID, *dev.ID); err != nil {
		return nil, err
	}
	return dev, nil
}

// importPreKeys copies the one-time pre-keys WhatsApp may still hand to contacts (unused ones are still stored).
func importPreKeys(ctx context.Context, st Store, devices *DeviceDB, channelID string, jid types.JID, creds *baileysCreds) (int, error) {
	last := creds.NextPreKeyID
	if last > 50_000 {
		last = 50_000
	}
	imported := 0
	for start := uint32(1); start < last; start += preKeyBatch {
		names := []string{}
		for id := start; id < start+preKeyBatch && id < last; id++ {
			names = append(names, "pre-key-"+strconv.FormatUint(uint64(id), 10))
		}
		found, err := st.Read(ctx, channelID, names)
		if err != nil {
			return imported, err
		}
		for name, raw := range found {
			id, err := strconv.ParseUint(name[len("pre-key-"):], 10, 32)
			if err != nil || id >= 16777216 {
				continue
			}
			var kp baileysKeyPair
			if json.Unmarshal([]byte(raw), &kp) != nil {
				continue
			}
			pair, err := keyPairFrom(kp)
			if err != nil {
				continue
			}
			uploaded := uint32(id) < creds.FirstUnuploadedPreKeyID
			if _, err := devices.DB.ExecContext(ctx, `INSERT INTO whatsmeow_pre_keys (jid, key_id, key, uploaded) VALUES (?, ?, ?, ?)
				ON CONFLICT (jid, key_id) DO NOTHING`, jid.String(), id, pair.Priv[:], uploaded); err != nil {
				return imported, err
			}
			imported++
		}
	}
	return imported, nil
}

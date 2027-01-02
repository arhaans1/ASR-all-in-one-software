"use client";

import { VOICE_PROVIDERS, type ProviderVoice, type VoiceProvider } from "@asr/core/ai-brain-client";
import { Play, Square } from "lucide-react";
import { useRef, useState } from "react";
import { Badge, Button, Input } from "@/components/ui";
import { Dialog } from "@/components/ui/overlay";
import { listVoicesAction, pickVoiceAction } from "./actions";

/** The voices of their own account at the provider, cloned ones first, and its public library where it has one. */
export function VoicePicker({ owner, provider, current }: { owner: { agencyId: string; subAccountId: string | null }; provider: VoiceProvider; current: string }) {
  const info = VOICE_PROVIDERS[provider];
  const library = provider === "elevenlabs";
  const [open, setOpen] = useState(false);
  const [voices, setVoices] = useState<ProviderVoice[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [playing, setPlaying] = useState<string | null>(null);
  const sound = useRef<HTMLAudioElement>(null);
  const load = async (search: string) => {
    setError(null);
    setVoices(null);
    const r = await listVoicesAction(owner, provider, search);
    if (!r.ok) setError(r.error);
    setVoices(r.ok ? r.data : []);
  };
  const play = (v: ProviderVoice) => {
    const a = sound.current;
    if (!a) return;
    if (playing === v.id || !v.preview) {
      a.pause();
      return setPlaying(null);
    }
    a.src = v.preview;
    setPlaying(v.id);
    void a.play().catch(() => setPlaying(null));
  };
  const pick = async (v: ProviderVoice) => {
    setBusy(v.id);
    setError(null);
    const r = await pickVoiceAction(owner, provider, { id: v.id, name: v.name, from: v.from });
    setBusy(null);
    if (!r.ok) return setError(r.error);
    setOpen(false);
  };
  const row = (v: ProviderVoice) => (
    <li key={v.id} className="flex items-center gap-3 py-2.5" data-provider-voice={v.id}>
      <Button size="sm" variant="ghost" disabled={!v.preview} onClick={() => play(v)} aria-label={`${playing === v.id ? "Stop" : "Play"} ${v.name}`}>
        {playing === v.id ? <Square /> : <Play />}
      </Button>
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-center gap-2 text-sm font-medium text-ink">
          {v.name} {v.cloned ? <Badge tone="brand">Your clone</Badge> : null}
        </span>
        {v.about ? <span className="block text-xs text-muted">{v.about}</span> : null}
      </span>
      {v.id === current ? (
        <Badge tone="success">In use</Badge>
      ) : (
        <Button size="sm" variant="secondary" disabled={!!busy} onClick={() => void pick(v)} aria-label={`Use ${v.name}`}>
          {busy === v.id ? "Saving…" : "Use"}
        </Button>
      )}
    </li>
  );
  const own = voices?.filter((v) => !v.from) ?? [];
  const shared = voices?.filter((v) => v.from) ?? [];
  return (
    <Dialog
      trigger={
        <Button size="sm" variant="secondary">
          {library ? "Choose a voice" : "My cloned voices"}
        </Button>
      }
      title={`${info.label} voices`}
      description={library ? "Your own and cloned voices, and Hindi and Indian ones from the ElevenLabs library. A library voice is added to your ElevenLabs account when you use it." : "Voices you cloned in your Sarvam AI account."}
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (o) void load("");
        else setPlaying(null);
      }}
    >
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void load(String(new FormData(e.currentTarget).get("q") ?? ""));
        }}
      >
        <Input name="q" aria-label="Search voices" placeholder={library ? "Search by name or accent, like Indian" : "Search by name"} />
        <Button type="submit" variant="secondary">
          Search
        </Button>
      </form>
      <audio ref={sound} className="hidden" onEnded={() => setPlaying(null)} />
      {error ? <p role="alert" className="mt-3 text-sm text-danger">{error}</p> : null}
      <div className="mt-3 max-h-[50vh] overflow-y-auto" data-voice-list>
        {voices === null ? <p className="py-6 text-sm text-muted">Loading voices…</p> : null}
        {voices && !voices.length && !error ? <p className="py-6 text-sm text-muted">{library ? "No voices found." : "No cloned voices yet. Clone one in your Sarvam AI account, then come back."}</p> : null}
        {own.length ? (
          <>
            <h3 className="text-xs font-semibold text-muted">In your account</h3>
            <ul className="divide-y divide-line">{own.map(row)}</ul>
          </>
        ) : null}
        {shared.length ? (
          <>
            <h3 className="mt-4 text-xs font-semibold text-muted">From the ElevenLabs library</h3>
            <ul className="divide-y divide-line">{shared.map(row)}</ul>
          </>
        ) : null}
      </div>
    </Dialog>
  );
}

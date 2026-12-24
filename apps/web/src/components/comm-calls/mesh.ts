/**
 * A call with more people (docs/COMM-HUB.md "Group calls, huddles and team calls"): this page's own audio connection
 * (WebRTC) to every other page on it, up to 6 people, no media server. One request to /api/comm-calls/rooms/<id> does
 * each round: it says this page is still there, brings who is on the call and the messages waiting for this page, and
 * sends what this page has to say. A Realtime ping (`poke`) starts a round at once; otherwise they come every second
 * while someone is connecting and every few seconds after that.
 *
 * Of two people, the one who joined later makes the offer. Each try at connecting a pair has a number (`gen`): one that
 * fails, or drops and doesn't come back in a few seconds, is started over with the next number, without touching anyone
 * else's sound. Browser-only.
 */
import { makesOffer, type CallCandidate, type CallRoomMessage, type CallRoomPayload, type CallRoomPerson, type CallRoomSignal, type CallRoomSync, type CallRoomView, type IceServer } from "@asr/core/comm-calls-client";

/** A connection that dropped gets this long to come back by itself; one that never came up, this long, before a new try. */
const DROPPED_MS = 3_000;
const CONNECT_MS = 12_000;

type Peer = {
  id: string;
  session: string;
  offers: boolean;
  gen: number;
  pc: RTCPeerConnection | null;
  stream: MediaStream | null;
  /** Their camera's picture (My team calls); black until they turn it on. */
  video: MediaStream | null;
  up: boolean;
  wasUp: boolean;
  /** When this try started, and when its connection went down. */
  startedAt: number;
  downAt: number | null;
  /** Their routes that came before their description. */
  early: CallCandidate[];
  /** Steps on this connection run one after another. */
  chain: Promise<void>;
};
export type MeshPeer = { id: string; state: "connecting" | "connected" | "reconnecting"; stream: MediaStream | null; video: MediaStream | null };

export const roomUrl = (roomId: string) => `/api/comm-calls/rooms/${roomId}`;
/** Takes a page off a call; goes out even while the page closes. */
export function leaveRoomNow(roomId: string, session: string) {
  void fetch(roomUrl(roomId), { method: "POST", keepalive: true, headers: { "content-type": "application/json" }, body: JSON.stringify({ session, leave: true }) }).catch(() => undefined);
}

export class CallMesh {
  private peers = new Map<string, Peer>();
  private room: CallRoomView | null = null;
  private outbox: CallRoomMessage[] = [];
  private ack = new Set<number>();
  private seen = new Set<number>();
  private busy = false;
  private again = false;
  private stopped = false;
  private camera: MediaStreamTrack | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private watch: ReturnType<typeof setInterval> | null = null;

  constructor(
    private o: {
      roomId: string;
      session: string;
      me: string;
      ice: IceServer[];
      stream: MediaStream;
      muted: boolean;
      onChange: (room: CallRoomView, peers: MeshPeer[]) => void;
      onOver: (r: { moved: boolean; answer: string | null }) => void;
    },
  ) {}

  get id() {
    return this.o.roomId;
  }

  start() {
    this.watch = setInterval(() => this.check(), 1000);
    void this.round();
  }

  /** Something changed on the server: ask now. */
  poke() {
    if (!this.stopped) void this.round();
  }

  setMuted(muted: boolean) {
    this.o.muted = muted;
    this.poke();
  }

  /**
   * This page's camera, or null when it's off (My team calls only). Every connection there has a place for a picture from
   * the start, so turning a camera on or off swaps what's in it and never touches the sound.
   */
  setCamera(track: MediaStreamTrack | null) {
    this.camera = track;
    for (const p of this.peers.values()) void this.showCamera(p);
  }
  private async showCamera(peer: Peer) {
    const sender = peer.pc?.getTransceivers().find((t) => t.receiver.track.kind === "video")?.sender;
    if (!sender || sender.track === this.camera) return;
    try {
      await sender.replaceTrack(this.camera);
      await this.keepSmall(peer);
    } catch {
      // The connection went meanwhile; the next one starts with the camera.
    }
  }
  /** Everyone sends to everyone, so each picture stays small (once connected: before that there's nothing to set). */
  private async keepSmall(peer: Peer) {
    const sender = peer.pc?.getSenders().find((s) => s.track?.kind === "video");
    if (!sender || !peer.up) return;
    try {
      const params = sender.getParameters();
      if (!params.encodings?.length) return;
      params.encodings[0]!.maxBitrate = this.peers.size > 1 ? 250_000 : 700_000;
      await sender.setParameters(params);
    } catch {
      // Not every browser takes this; the picture is small as captured too.
    }
  }

  leave() {
    if (this.stopped) return;
    leaveRoomNow(this.o.roomId, this.o.session);
    this.stop();
  }

  stop() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    if (this.watch) clearInterval(this.watch);
    for (const p of this.peers.values()) p.pc?.close();
    this.peers.clear();
  }

  private async round() {
    if (this.busy) {
      this.again = true;
      return;
    }
    this.busy = true;
    this.again = false;
    if (this.timer) clearTimeout(this.timer);
    const messages = this.outbox.splice(0, 50);
    const ack = [...this.ack].slice(0, 200);
    let result: CallRoomSync | null = null;
    try {
      const res = await fetch(roomUrl(this.o.roomId), {
        method: "POST",
        cache: "no-store",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ session: this.o.session, muted: this.o.muted, ack, messages }),
        signal: AbortSignal.timeout(15_000),
      });
      if (res.ok && res.headers.get("content-type")?.includes("application/json")) result = (await res.json()) as CallRoomSync;
    } catch {
      // Offline for a moment: the next round tries again.
    }
    this.busy = false;
    if (this.stopped) return;
    if (!result) this.outbox.unshift(...messages);
    else if (!result.on) {
      this.stop();
      return this.o.onOver(result);
    } else {
      ack.forEach((id) => this.ack.delete(id));
      this.room = result.room;
      this.meet(result.room);
      for (const s of result.signals) this.receive(s);
      this.changed();
    }
    if (result && (this.again || this.outbox.length)) return void this.round();
    const settling = this.ack.size > 0 || [...this.peers.values()].some((p) => !p.up) || !!this.room?.people.some((p) => p.state === "ringing" || (p.state === "joined" && !p.session));
    this.timer = setTimeout(() => void this.round(), !result ? 2500 : settling ? 1000 : 4000);
  }

  private changed() {
    if (this.stopped || !this.room) return;
    this.o.onChange(
      this.room,
      [...this.peers.values()].map((p) => ({ id: p.id, state: p.up ? "connected" : p.wasUp ? "reconnecting" : "connecting", stream: p.stream, video: p.video })),
    );
  }

  /** Starts with people who came, lets go of those who left or came back from another page. */
  private meet(room: CallRoomView) {
    const mine = room.people.find((p) => p.id === this.o.me);
    const there = new Map(room.people.filter((p): p is CallRoomPerson & { session: string } => p.id !== this.o.me && p.state === "joined" && !!p.session && !p.onCall).map((p) => [p.id, p]));
    for (const [id, peer] of this.peers) {
      if (there.get(id)?.session === peer.session) continue;
      peer.pc?.close();
      this.peers.delete(id);
    }
    if (!mine) return;
    for (const p of there.values()) {
      if (this.peers.has(p.id)) continue;
      const peer: Peer = { id: p.id, session: p.session, offers: makesOffer(mine, p), gen: 0, pc: null, stream: null, video: null, up: false, wasUp: false, startedAt: Date.now(), downAt: null, early: [], chain: Promise.resolve() };
      this.peers.set(p.id, peer);
      if (peer.offers) this.offer(peer);
    }
  }

  private send(peer: Peer, payload: CallRoomPayload) {
    if (this.peers.get(peer.id) !== peer) return;
    // Routes found close together go as one message.
    const last = payload.type === "ice" ? this.outbox.filter((m) => m.to === peer.id).at(-1) : null;
    if (payload.type === "ice" && last?.payload.type === "ice" && last.payload.gen === payload.gen && last.session === peer.session) last.payload.candidates.push(...payload.candidates);
    else this.outbox.push({ to: peer.id, session: peer.session, payload });
    setTimeout(() => this.poke(), 50);
  }

  /** A fresh connection for this pair's next try. */
  private open(peer: Peer, gen: number): RTCPeerConnection {
    peer.pc?.close();
    const pc = new RTCPeerConnection({ iceServers: this.o.ice });
    Object.assign(peer, { pc, gen, up: false, startedAt: Date.now(), downAt: null, early: [] });
    this.o.stream.getTracks().forEach((t) => pc.addTrack(t, this.o.stream));
    pc.ontrack = (e) => {
      if (peer.pc !== pc) return;
      if (e.track.kind === "video") peer.video = new MediaStream([e.track]);
      else peer.stream = e.streams[0] ?? new MediaStream([e.track]);
      this.changed();
    };
    pc.onicecandidate = (e) => {
      if (peer.pc !== pc || !e.candidate?.candidate) return;
      const c = e.candidate.toJSON();
      this.send(peer, { gen, type: "ice", candidates: [{ candidate: c.candidate ?? "", sdpMid: c.sdpMid ?? null, sdpMLineIndex: c.sdpMLineIndex ?? null, usernameFragment: c.usernameFragment ?? null }] });
    };
    pc.onconnectionstatechange = () => {
      if (peer.pc !== pc) return;
      const state = pc.connectionState;
      if (state === "connected") {
        Object.assign(peer, { up: true, wasUp: true, downAt: null });
        void this.keepSmall(peer);
      } else if (state === "disconnected" || state === "failed") {
        peer.up = false;
        peer.downAt ??= state === "failed" ? 0 : Date.now();
        if (state === "failed") peer.downAt = 0;
        this.check();
      }
      this.changed();
    };
    return pc;
  }

  private step(peer: Peer, run: () => Promise<void>) {
    peer.chain = peer.chain.then(async () => {
      if (this.stopped || this.peers.get(peer.id) !== peer) return;
      try {
        await run();
      } catch {
        // A step that came too late for this try; the next try starts clean.
      }
    });
  }

  private offer(peer: Peer) {
    const gen = peer.gen + 1;
    const pc = this.open(peer, gen);
    this.step(peer, async () => {
      if (peer.pc !== pc) return;
      if (this.room?.side === "account") {
        pc.addTransceiver("video", { direction: "sendrecv" });
        await this.showCamera(peer);
      }
      await pc.setLocalDescription(await pc.createOffer());
      // Ahead of its routes, which are queued from here on.
      this.outbox.unshift({ to: peer.id, session: peer.session, payload: { gen, type: "offer", sdp: pc.localDescription?.sdp ?? "" } });
      this.poke();
    });
  }

  private receive(s: CallRoomSignal) {
    this.ack.add(s.id);
    if (this.seen.has(s.id)) return;
    this.seen.add(s.id);
    const peer = this.peers.get(s.from);
    if (!peer || peer.session !== s.session) return;
    const p = s.payload;
    if (p.type === "again") {
      if (peer.offers && p.gen === peer.gen) this.offer(peer);
      return;
    }
    this.step(peer, async () => {
      if (p.type === "offer") {
        if (peer.offers || p.gen <= peer.gen) return;
        const pc = this.open(peer, p.gen);
        await pc.setRemoteDescription({ type: "offer", sdp: p.sdp });
        const picture = pc.getTransceivers().find((t) => t.receiver.track.kind === "video");
        if (picture && this.room?.side === "account") {
          picture.direction = "sendrecv";
          await this.showCamera(peer);
        }
        await pc.setLocalDescription(await pc.createAnswer());
        this.outbox.unshift({ to: peer.id, session: peer.session, payload: { gen: p.gen, type: "answer", sdp: pc.localDescription?.sdp ?? "" } });
        this.poke();
      } else if (p.gen === peer.gen && peer.pc) {
        if (p.type === "answer") {
          if (peer.pc.signalingState !== "have-local-offer") return;
          await peer.pc.setRemoteDescription({ type: "answer", sdp: p.sdp });
          await this.addRoutes(peer, peer.early.splice(0));
        } else if (p.type === "ice") await this.addRoutes(peer, p.candidates);
      }
    });
  }

  private async addRoutes(peer: Peer, list: CallCandidate[]) {
    if (!peer.pc?.remoteDescription) return void peer.early.push(...list);
    for (const c of list) await peer.pc.addIceCandidate(c).catch(() => undefined);
  }

  /** Starts a pair over when its connection failed, stayed down, or never came up. */
  private check() {
    const now = Date.now();
    for (const peer of this.peers.values()) {
      if (peer.up) continue;
      const over = peer.downAt !== null ? now - peer.downAt > DROPPED_MS : now - peer.startedAt > CONNECT_MS;
      if (!over) continue;
      if (peer.offers) this.offer(peer);
      else {
        // The other side starts over; asked again if that doesn't come.
        peer.startedAt = now;
        peer.downAt = null;
        if (peer.gen) this.send(peer, { gen: peer.gen, type: "again" });
      }
    }
  }
}

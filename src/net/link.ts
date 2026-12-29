import type { DataConnection, Peer } from 'peerjs';
import { canRelay, isPass, newPass, openRelay, type Port } from './relay';
import type { Msg } from './wire';

/** The connection between two players. PeerJS' public server introduces them; the duel then runs directly from browser to browser,
 *  or encrypted through a public relay where a network does not allow that. */
export interface Link { send(m: Msg): void; close(): void; receive: (m: Msg) => void; lost: () => void }
export interface Found { link: Link; host: boolean }
export type Trouble = 'none' | 'full' | 'taken' | 'blocked' | 'asleep' | 'offline' | 'cancelled';
export class LinkError extends Error { constructor(readonly kind: Trouble) { super(kind); } }

const PREFIX = 'cwars-web-v2-', LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789', BEAT = 4000, SILENCE = 25000;
/** Milliseconds before the relay is tried next to a direct connection, and before giving up. */
const DIRECT = 5000, PATIENCE = 30000;
const random = (n: number): string => [...crypto.getRandomValues(new Uint8Array(n))].map((x) => LETTERS[x % LETTERS.length]).join('');
export const newCode = (): string => random(5);
/** Accepts a typed code or a whole invitation link. */
export const readCode = (text: string): string => (/[?&]room=([^&#]+)/.exec(text)?.[1] ?? text).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 5);

function wrap(port: Port): Link {
  let heard = Date.now(), over = false, early: Msg[] | null = [];
  const raw = (m: unknown) => { if (!over) port.send(JSON.stringify(m)); };
  const stop = (told: boolean) => {
    if (over) return;
    over = true; clearInterval(timer);
    setTimeout(() => port.close(), 1000); // lets a last message leave
    if (told) link.lost();
  };
  const timer = setInterval(() => { if (Date.now() - heard > SILENCE) stop(true); else raw({ t: 'beat' }); }, BEAT);
  let receive: (m: Msg) => void = (m) => early?.push(m);
  const link: Link = {
    send: raw, close: () => stop(false), lost: () => {},
    get receive() { return receive; },
    set receive(f) { receive = f; const waiting = early ?? []; early = null; waiting.forEach(f); },
  };
  port.onData = (d) => {
    heard = Date.now();
    if (over || d.length > 200_000) return;
    let m: Msg & { t: string };
    try { m = JSON.parse(d) as Msg; } catch { return; }
    if (m && typeof m === 'object' && !['beat', 'go', 'ok'].includes(m.t)) receive(m);
  };
  port.onClose = () => stop(true);
  return link;
}
/** A direct connection as a port. `peer` ends with it. */
function direct(peer: Peer, conn: DataConnection): Port {
  const port: Port = {
    send: (m) => { try { if (conn.open) void conn.send(m); } catch { /* the close event follows */ } },
    close: () => { conn.close(); peer.destroy(); }, onData: () => {}, onClose: () => {},
  };
  conn.on('data', (d) => { if (typeof d === 'string') port.onData(d); });
  conn.on('close', () => port.onClose());
  conn.on('error', () => port.onClose());
  return port;
}

// Both sides open the direct way at once and the relay when that fails or takes too long. The guest says "go" on the first way
// that opens, the host answers "ok" to the first "go" it hears, and that way is used from then on.
const GO = '{"t":"go"}', OK = '{"t":"ok"}';

/** Waits under an id until someone calls. */
async function listen(id: string, signal: AbortSignal, waiting: () => void): Promise<Found> {
  const { Peer } = await import('peerjs');
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(new LinkError('cancelled')); return; }
    const peer = new Peer(PREFIX + id, { debug: 0 }), relays = new Set<Port>(), calls = new Set<DataConnection>(), timers: number[] = [];
    let done = false, opened = false;
    const clean = (kept?: Port) => { done = true; timers.forEach(clearTimeout); relays.forEach((r) => { if (r !== kept) r.close(); }); };
    const stop = (kind: Trouble) => { if (done) return; clean(); peer.destroy(); reject(new LinkError(kind)); };
    const listenFor = (port: Port, conn: DataConnection | null) => {
      port.onData = (d) => {
        if (done || d !== GO) return;
        clean(port);
        const link = wrap(port);
        port.send(OK);
        calls.forEach((c) => { if (c !== conn) c.close(); }); // tells the others that they came too late
        if (!conn) peer.destroy(); else peer.disconnect(); // frees the id for the next pair; a direct connection stays
        resolve({ link, host: true });
      };
    };
    signal.addEventListener('abort', () => stop('cancelled'));
    peer.on('open', () => { opened = true; if (!done) waiting(); });
    peer.on('error', (e) => { if (e.type === 'unavailable-id') stop('taken'); else if (!opened) stop('offline'); });
    peer.on('disconnected', () => setTimeout(() => { if (!done && !peer.destroyed) peer.reconnect(); }, 1500));
    peer.on('connection', (conn) => {
      if (done) { conn.close(); return; }
      calls.add(conn);
      const pass = (conn.metadata as { relay?: unknown } | undefined)?.relay;
      let used = false;
      const relay = () => {
        if (done || used || conn.open || !isPass(pass) || !canRelay() || relays.size >= 4) return;
        used = true;
        const port = openRelay(pass, true);
        relays.add(port); listenFor(port, null);
        timers.push(window.setTimeout(() => { if (!done) { relays.delete(port); port.close(); } }, PATIENCE));
      };
      timers.push(window.setTimeout(relay, DIRECT));
      const port = direct(peer, conn);
      port.onClose = relay;
      listenFor(port, conn);
    });
  });
}
/** Calls whoever waits under an id. */
async function call(id: string, signal: AbortSignal, patience: number): Promise<Found> {
  const { Peer } = await import('peerjs');
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(new LinkError('cancelled')); return; }
    const peer = new Peer(`${PREFIX}guest-${random(16)}`, { debug: 0 }), pass = canRelay() ? newPass() : null;
    let done = false, opened = false, answered = false, relayed: Port | null = null, conn: DataConnection | null = null;
    const clean = () => { done = true; clearTimeout(timer); clearTimeout(slow); };
    const stop = (kind: Trouble) => { if (done) return; clean(); relayed?.close(); peer.destroy(); reject(new LinkError(kind)); };
    // No reply at all means that the page on the other side sleeps, for example behind another app on a phone.
    const timer = setTimeout(() => stop(!opened ? 'offline' : answered || conn?.peerConnection?.remoteDescription ? 'blocked' : 'asleep'), patience);
    let slow = 0;
    const agree = (port: Port) => {
      port.onData = (d) => {
        if (done || d !== OK) return;
        clean();
        if (port === relayed) peer.destroy(); else relayed?.close();
        resolve({ link: wrap(port), host: false });
      };
      port.send(GO);
    };
    const relay = () => { if (done || relayed || !pass) return; clearTimeout(slow); relayed = openRelay(pass, false); agree(relayed); };
    signal.addEventListener('abort', () => stop('cancelled'));
    peer.on('error', (e) => { if (e.type === 'peer-unavailable') stop('none'); else if (!opened) stop('offline'); else relay(); });
    peer.on('open', () => {
      if (opened) return;
      opened = true;
      const c = (conn = peer.connect(PREFIX + id, { reliable: true, serialization: 'raw', metadata: { relay: pass } })), port = direct(peer, c);
      let asked = false;
      // Turned away after "go" means that somebody else was faster; closed before that means that the direct way is blocked.
      port.onClose = () => { if (asked) stop('full'); else relay(); };
      c.on('open', () => { if (done || relayed) return; asked = answered = true; clearTimeout(slow); agree(port); });
      slow = window.setTimeout(relay, DIRECT);
    });
  });
}

export const openRoom = (code: string, signal: AbortSignal, waiting: () => void): Promise<Found> => listen(code, signal, waiting);
export const joinRoom = (code: string, signal: AbortSignal): Promise<Found> => call(code, signal, PATIENCE);
/** Everyone looking for a stranger tries to wait in the same place; whoever finds it taken calls the one waiting there. */
export async function quickMatch(signal: AbortSignal, waiting: () => void): Promise<Found> {
  let last: Trouble = 'none';
  for (let i = 0; i < 6; i++) {
    try { return await listen('LOBBY', signal, waiting); } catch (e) { const { kind } = e as LinkError; if (kind !== 'taken') throw e; }
    try { return await call('LOBBY', signal, 20000); } catch (e) { last = (e as LinkError).kind; if (last === 'cancelled' || last === 'offline') throw e; }
    await new Promise((r) => setTimeout(r, 300 + Math.random() * 1200));
  }
  throw new LinkError(last);
}

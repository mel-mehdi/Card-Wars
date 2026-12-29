import type { DataConnection, Peer } from 'peerjs';
import type { Msg } from './wire';

/** A direct browser-to-browser connection. PeerJS' public server only introduces the two players; the duel itself does not pass through it. */
export interface Link { send(m: Msg): void; close(): void; receive: (m: Msg) => void; lost: () => void }
export interface Found { link: Link; host: boolean }
export type Trouble = 'none' | 'full' | 'taken' | 'blocked' | 'offline' | 'cancelled';
export class LinkError extends Error { constructor(readonly kind: Trouble) { super(kind); } }

const PREFIX = 'cwars-web-v1-', LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789', BEAT = 4000, SILENCE = 25000;
const random = (n: number): string => [...crypto.getRandomValues(new Uint8Array(n))].map((x) => LETTERS[x % LETTERS.length]).join('');
export const newCode = (): string => random(5);
/** Accepts a typed code or a whole invitation link. */
export const readCode = (text: string): string => (/[?&]room=([^&#]+)/.exec(text)?.[1] ?? text).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 5);

function wrap(peer: Peer, conn: DataConnection): Link {
  let heard = Date.now(), over = false, early: Msg[] | null = [];
  const raw = (m: unknown) => { try { if (conn.open) void conn.send(JSON.stringify(m)); } catch { /* the close event follows */ } };
  const stop = (told: boolean) => {
    if (over) return;
    over = true; clearInterval(timer);
    setTimeout(() => peer.destroy(), 400); // lets a last message leave
    if (told) link.lost();
  };
  const timer = setInterval(() => { if (Date.now() - heard > SILENCE) stop(true); else raw({ t: 'beat' }); }, BEAT);
  let receive: (m: Msg) => void = (m) => early?.push(m);
  const link: Link = {
    send: raw, close: () => stop(false), lost: () => {},
    get receive() { return receive; },
    set receive(f) { receive = f; const waiting = early ?? []; early = null; waiting.forEach(f); },
  };
  conn.on('data', (d) => {
    heard = Date.now();
    if (over || typeof d !== 'string' || d.length > 200_000) return;
    let m: Msg & { t: string };
    try { m = JSON.parse(d) as Msg; } catch { return; }
    if (m && typeof m === 'object' && (m.t as string) !== 'beat' && (m.t as string) !== 'ok') receive(m);
  });
  conn.on('close', () => stop(true));
  conn.on('error', () => stop(true));
  return link;
}

/** Waits under an id until someone calls. */
async function listen(id: string, signal: AbortSignal, waiting: () => void): Promise<Found> {
  const { Peer } = await import('peerjs');
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(new LinkError('cancelled')); return; }
    const peer = new Peer(PREFIX + id, { debug: 0 });
    let done = false, opened = false;
    const stop = (kind: Trouble) => { if (done) return; done = true; peer.destroy(); reject(new LinkError(kind)); };
    signal.addEventListener('abort', () => stop('cancelled'));
    peer.on('open', () => { opened = true; if (!done) waiting(); });
    peer.on('error', (e) => { if (e.type === 'unavailable-id') stop('taken'); else if (!opened) stop('offline'); });
    peer.on('disconnected', () => setTimeout(() => { if (!done && !peer.destroyed) peer.reconnect(); }, 1500));
    peer.on('connection', (conn) => conn.on('open', () => {
      if (done) { conn.close(); return; }
      done = true;
      const link = wrap(peer, conn);
      void conn.send('{"t":"ok"}');
      peer.disconnect(); // frees the id for the next pair; this connection stays
      resolve({ link, host: true });
    }));
  });
}
/** Calls whoever waits under an id. */
async function call(id: string, signal: AbortSignal, patience: number): Promise<Found> {
  const { Peer } = await import('peerjs');
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(new LinkError('cancelled')); return; }
    const peer = new Peer(`${PREFIX}guest-${random(16)}`, { debug: 0 });
    let done = false, opened = false;
    const stop = (kind: Trouble) => { if (done) return; done = true; clearTimeout(timer); peer.destroy(); reject(new LinkError(kind)); };
    const timer = setTimeout(() => stop(opened ? 'blocked' : 'offline'), patience);
    signal.addEventListener('abort', () => stop('cancelled'));
    peer.on('error', (e) => stop(e.type === 'peer-unavailable' ? 'none' : opened ? 'blocked' : 'offline'));
    peer.on('open', () => {
      if (opened) return;
      opened = true;
      const conn = peer.connect(PREFIX + id, { reliable: true, serialization: 'raw' });
      conn.on('close', () => stop('full'));
      // The first message says that we were accepted and not just connected.
      conn.once('data', () => { if (done) return; done = true; clearTimeout(timer); resolve({ link: wrap(peer, conn), host: false }); });
    });
  });
}

export const openRoom = (code: string, signal: AbortSignal, waiting: () => void): Promise<Found> => listen(code, signal, waiting);
export const joinRoom = (code: string, signal: AbortSignal): Promise<Found> => call(code, signal, 20000);
/** Everyone looking for a stranger tries to wait in the same place; whoever finds it taken calls the one waiting there. */
export async function quickMatch(signal: AbortSignal, waiting: () => void): Promise<Found> {
  let last: Trouble = 'none';
  for (let i = 0; i < 6; i++) {
    try { return await listen('LOBBY', signal, waiting); } catch (e) { const { kind } = e as LinkError; if (kind !== 'taken') throw e; }
    try { return await call('LOBBY', signal, 9000); } catch (e) { last = (e as LinkError).kind; if (last === 'cancelled' || last === 'offline') throw e; }
    await new Promise((r) => setTimeout(r, 300 + Math.random() * 1200));
  }
  throw new LinkError(last);
}

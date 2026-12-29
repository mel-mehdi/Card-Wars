/** The way round for networks that refuse direct connections: messages travel through public MQTT servers that need no account.
 *  Those servers only see encrypted data; the key reaches the opponent with the PeerJS call. Two servers are used at once, so one may fail. */
export interface Port { send(text: string): void; close(): void; onData: (text: string) => void; onClose: () => void }
export interface Pass { room: string; key: string }

const SERVERS = ['wss://broker.emqx.io:8084/mqtt', 'wss://broker.hivemq.com:8884/mqtt'], RESEND = 2500, LIMIT = 200_000;
const text = new TextEncoder(), plain = new TextDecoder();
const hex = (n: number): string => [...crypto.getRandomValues(new Uint8Array(n))].map((x) => x.toString(16).padStart(2, '0')).join('');
export const newPass = (): Pass => ({ room: hex(16), key: hex(32) });
export const isPass = (p: unknown): p is Pass => !!p && /^[0-9a-f]{32}$/.test(String((p as Pass).room)) && /^[0-9a-f]{64}$/.test(String((p as Pass).key));
/** Encryption only exists on https pages and localhost. */
export const canRelay = (): boolean => !!globalThis.crypto?.subtle && typeof WebSocket !== 'undefined';

// ---- the few MQTT 3.1.1 packets a relay needs ----
type Bytes = Uint8Array<ArrayBuffer>;
const word = (s: string): number[] => { const b = text.encode(s); return [b.length >> 8, b.length & 255, ...b]; };
export function packet(head: number, ...parts: (number[] | Uint8Array)[]): Bytes {
  let left = parts.reduce((n, p) => n + p.length, 0);
  const size: number[] = [];
  do { const b = left % 128; left = Math.floor(left / 128); size.push(left ? b | 128 : b); } while (left);
  const out = new Uint8Array(1 + size.length + parts.reduce((n, p) => n + p.length, 0));
  out.set([head, ...size]);
  let at = 1 + size.length;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}
/** Cuts a byte stream into packets, whatever pieces it arrives in. */
export function splitter(found: (head: number, body: Bytes) => void): (chunk: Uint8Array) => void {
  let rest: Bytes = new Uint8Array(0);
  return (chunk) => {
    const all = new Uint8Array(rest.length + chunk.length);
    all.set(rest); all.set(chunk, rest.length); rest = all;
    for (;;) {
      let size = 0, at = 1, more = true;
      for (; more && at < 5; at++) { if (at >= rest.length) return; size += (rest[at] & 127) * 128 ** (at - 1); more = rest[at] > 127; }
      if (rest.length < at + size) return;
      const head = rest[0], body = rest.slice(at, at + size);
      rest = rest.slice(at + size);
      found(head, body);
    }
  };
}
function broker(url: string, listen: string, talk: string, got: (data: Bytes) => void): { send(data: Uint8Array): void; close(): void } {
  let ws: WebSocket | null = null, ready = false, over = false, again = 0, wait = 1000;
  const open = () => {
    ready = false;
    const s = (ws = new WebSocket(url, 'mqtt'));
    s.binaryType = 'arraybuffer';
    s.onopen = () => s.send(packet(0x10, word('MQTT'), [4, 2, 0, 60], word(`cw${hex(8)}`)));
    const read = splitter((head, body) => {
      if (head >> 4 === 2 && body[1] === 0) s.send(packet(0x82, [0, 1], word(listen), [0]));
      else if (head >> 4 === 9) { ready = true; wait = 1000; } else if (head >> 4 === 3) got(body.slice(2 + (body[0] << 8) + body[1]));
    });
    s.onmessage = (e) => { if (e.data instanceof ArrayBuffer && e.data.byteLength < LIMIT * 2) read(new Uint8Array(e.data)); };
    s.onclose = () => { ready = false; if (!over) again = window.setTimeout(open, (wait = Math.min(wait * 2, 15000))); };
  };
  open();
  return {
    send(data) { if (ready && ws?.readyState === 1) ws.send(packet(0x30, word(talk), data)); },
    close() { over = true; clearTimeout(again); ws?.close(); },
  };
}

/** Puts numbered messages back in order, drops doubles and repeats what the other side has not confirmed. */
export class Courier {
  private out = new Map<number, { m: string; at: number }>(); private early = new Map<number, string>();
  private sent = 0; private got = 0;
  constructor(private post: (frame: string) => void, private deliver: (m: string) => void) {}
  send(m: string): void { const n = ++this.sent; this.out.set(n, { m, at: Date.now() }); this.write(n, m); }
  private write(n: number, m?: string): void { this.post(JSON.stringify({ n, a: this.got, m })); }
  read(frame: string): void {
    const { n, a, m } = JSON.parse(frame) as { n: number; a: number; m?: string };
    for (const k of this.out.keys()) if (k <= a) this.out.delete(k);
    if (typeof m !== 'string' || !Number.isInteger(n)) return;
    if (n > this.got && n < this.got + 500) this.early.set(n, m);
    const ready: string[] = [];
    for (let next; (next = this.early.get(this.got + 1)) !== undefined;) { this.early.delete(++this.got); ready.push(next); }
    this.write(0); // a receipt
    ready.forEach((x) => this.deliver(x));
  }
  repeat(age: number): void { for (const [n, o] of this.out) if (Date.now() - o.at >= age) { o.at = Date.now(); this.write(n, o.m); } }
}

export function openRelay(pass: Pass, host: boolean): Port {
  const me = host ? 'h' : 'g', other = host ? 'g' : 'h', topic = `cwars-web/${pass.room}/`;
  const key = crypto.subtle.importKey('raw', Uint8Array.from(pass.key.match(/../g)!, (x) => parseInt(x, 16)), 'AES-GCM', false, ['encrypt', 'decrypt']);
  const rule = (iv: Bytes, from: string) => ({ name: 'AES-GCM', iv, additionalData: text.encode(from) });
  const port: Port = { send: (m) => courier.send(m), close: () => { clearInterval(timer); lines.forEach((l) => l.close()); }, onData: () => {}, onClose: () => {} };
  const courier = new Courier((frame) => void (async () => {
    const iv = crypto.getRandomValues(new Uint8Array(12)), body = new Uint8Array(await crypto.subtle.encrypt(rule(iv, me), await key, text.encode(frame))), data = new Uint8Array(12 + body.length);
    data.set(iv); data.set(body, 12);
    lines.forEach((l) => l.send(data));
  })(), (m) => port.onData(m));
  const got = (data: Bytes) => void (async () => {
    let frame: string;
    try { frame = plain.decode(await crypto.subtle.decrypt(rule(data.slice(0, 12), other), await key, data.slice(12))); } catch { return; } // not from our opponent
    courier.read(frame);
  })();
  const lines = SERVERS.map((url) => broker(url, topic + other, topic + me, got));
  const timer = setInterval(() => courier.repeat(RESEND), 500);
  return port;
}

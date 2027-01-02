// inet.js
// What is behind the WiFi routers: the outside. Nothing leaves the page, so the outside is
// simulated as well, and it is small. A router with its uplink switched on hands packets
// for addresses that are not on its own network to it, and two services answer there,
// under whatever name a sketch looks up:
//
//   a time server   UDP port 123, real NTP packets of 48 bytes
//   an MQTT broker  TCP port 1883, MQTT 3.1.1 over the TCP of ip.js
//
// Every name with a dot in it that is not a board's resolves to an address in
// 203.0.113.0/24, a range that is kept free for documentation, and every one of these
// addresses is the same machine: there is one clock and one broker for the whole bench.
// Anything else out there does not answer: other ports refuse the connection, and other
// addresses are silent.
//
// The routers translate addresses on the way (devices.js: Router), so the broker sees a
// router's outer address, as a real one would.

(function (PG) {
'use strict';

const { Stack, toBytes, toText } = PG.ip;

const NET = '203.0.113.';       // where the servers are (TEST-NET-3)
const HOME = NET + '1';
const NTP_PORT = 123, MQTT_PORT = 1883;
const NTP_DELTA = 2208988800;   // seconds from 1900, where NTP starts counting, to 1970
const LOG_MAX = 400;            // entries the broker keeps for the Network tab

const isOutside = (ip) => String(ip).startsWith(NET);

// The address a name has out there, or null when it cannot be a name of the internet:
// one without a dot, or one that ends in .local, .lan or .home.
function addressOf(name) {
  name = String(name).trim().toLowerCase().replace(/\.$/, '');
  if (!/^[a-z0-9_]([a-z0-9_-]*[a-z0-9_])?(\.[a-z0-9_]([a-z0-9_-]*[a-z0-9_])?)+$/.test(name)) return null;
  if (/\.(local|lan|home|localdomain|internal)$/.test(name)) return null;
  let h = 2166136261;
  for (let i = 0; i < name.length; i++) h = Math.imul(h ^ name.charCodeAt(i), 16777619);
  return NET + (10 + ((h >>> 0) % 240));
}

function cat(...parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

/* ------------------------------------------------------------------ */
/* NTP                                                                */
/* ------------------------------------------------------------------ */

// A time as NTP writes it: 32 bits of seconds since 1900 and 32 bits of fraction.
function ntpStamp(out, at, ms) {
  const s = Math.floor(ms / 1000) + NTP_DELTA;
  const f = Math.floor(((ms % 1000) / 1000) * 4294967296);
  const dv = new DataView(out.buffer, out.byteOffset);
  dv.setUint32(at, s >>> 0);
  dv.setUint32(at + 4, f >>> 0);
}
// and back: milliseconds since 1970
function ntpTime(bytes, at) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset);
  return (dv.getUint32(at) - NTP_DELTA) * 1000 + (dv.getUint32(at + 4) / 4294967296) * 1000;
}

// The answer of a server to a request, or null when the bytes are not one.
function ntpAnswer(req, nowMs) {
  if (req.length < 48) return null;
  const mode = req[0] & 7, version = (req[0] >> 3) & 7;
  if (mode !== 3 || version < 1 || version > 4) return null;
  const out = new Uint8Array(48);
  out[0] = (version << 3) | 4;          // no leap second ahead, the version of the client, mode 4: server
  out[1] = 2;                            // stratum 2: it follows a server that has a reference clock
  out[2] = req[2];
  out[3] = 0xE9;                         // its clock is good to about a tenth of a microsecond
  out.set([0, 0, 0x01, 0x2E], 4);        // 4.6 ms to the reference clock and back
  out.set([0, 0, 0x00, 0x4F], 8);        // and 1.2 ms of doubt about it
  out.set([203, 0, 113, 1], 12);         // the server it follows
  ntpStamp(out, 16, nowMs - 37000);      // when its own clock was last set
  out.set(req.subarray(40, 48), 24);     // the time the client put into its request, handed back
  ntpStamp(out, 32, nowMs);
  ntpStamp(out, 40, nowMs + 0.04);
  return out;
}

// One line about an NTP packet, for a list of captured packets.
function ntpInfo(data) {
  if (data.length < 48) return null;
  const mode = data[0] & 7, version = (data[0] >> 3) & 7;
  if (mode === 3) return `Request, version ${version}`;
  if (mode !== 4) return null;
  const d = new Date(ntpTime(data, 40));
  return `Answer, stratum ${data[1]}: ${Number.isNaN(d.getTime()) ? 'no time' : d.toISOString().replace('T', ' ').replace('Z', ' UTC')}`;
}

// The fields of an NTP packet as rows for the details of a frame, or null.
function ntpFields(data) {
  if (data.length < 48) return null;
  const mode = data[0] & 7;
  if (mode !== 3 && mode !== 4) return null;
  const stamp = (at) => { const ms = ntpTime(data, at); return data.subarray(at, at + 8).some(Boolean) && !Number.isNaN(new Date(ms).getTime()) ? new Date(ms).toISOString().replace('T', ' ').replace('Z', ' UTC') : 'not set'; };
  return [
    ['Mode', mode === 3 ? '3, a client asks' : '4, a server answers'],
    ['Version', String((data[0] >> 3) & 7)],
    ['Stratum', mode === 4 ? `${data[1]}: ${data[1] === 1 ? 'the server has a clock of its own' : `${data[1] - 1} server${data[1] === 2 ? '' : 's'} between it and a reference clock`}` : String(data[1])],
    mode === 4 ? ['Sent by the client', stamp(24)] : null,
    mode === 4 ? ['Received', stamp(32)] : null,
    ['Transmitted', stamp(40)],
  ];
}

/* ------------------------------------------------------------------ */
/* MQTT packets                                                       */
/* ------------------------------------------------------------------ */

const MQ = { CONNECT: 1, CONNACK: 2, PUBLISH: 3, PUBACK: 4, PUBREC: 5, PUBREL: 6, PUBCOMP: 7, SUBSCRIBE: 8, SUBACK: 9, UNSUBSCRIBE: 10, UNSUBACK: 11, PINGREQ: 12, PINGRESP: 13, DISCONNECT: 14 };
const MQ_NAME = Object.fromEntries(Object.entries(MQ).map(([k, v]) => [v, k]));
const CONNACK_TEXT = ['accepted', 'refused: protocol version', 'refused: client id', 'refused: server unavailable', 'refused: bad user name or password', 'refused: not authorised'];
const MALFORMED = new Error('malformed MQTT packet');

// type and flags, the length of the rest in one to four bytes, the rest
function mqPacket(type, flags, ...body) {
  const rest = cat(...body);
  const len = [];
  let n = rest.length;
  do { let b = n % 128; n = Math.floor(n / 128); if (n > 0) b |= 128; len.push(b); } while (n > 0);
  return cat(Uint8Array.of((type << 4) | flags), Uint8Array.from(len), rest);
}
const mqText = (s) => { const b = toBytes(s); return cat(Uint8Array.of(b.length >> 8, b.length & 255), b); };
const mqId = (id) => Uint8Array.of(id >> 8, id & 255);

// The packet at the front of some bytes: { type, flags, body, size }, null while it is not
// complete, false when it cannot be one.
function mqRead(bytes) {
  if (bytes.length < 2) return null;
  let mul = 1, len = 0, i = 1;
  for (;;) {
    if (i >= bytes.length) return null;
    const b = bytes[i++];
    len += (b & 127) * mul;
    mul *= 128;
    if (!(b & 128)) break;
    if (i > 4) return false;
  }
  const type = bytes[0] >> 4;
  if (type < 1 || type > 14) return false;
  if (bytes.length < i + len) return null;
  return { type, flags: bytes[0] & 15, body: bytes.subarray(i, i + len), size: i + len };
}

// Reads the fields out of the body of a packet, one after the other.
class Fields {
  constructor(b) { this.b = b; this.i = 0; }
  get left() { return this.b.length - this.i; }
  u8() { if (this.i >= this.b.length) throw MALFORMED; return this.b[this.i++]; }
  u16() { return (this.u8() << 8) | this.u8(); }
  bytes() { const n = this.u16(); if (n > this.left) throw MALFORMED; const out = this.b.subarray(this.i, this.i + n); this.i += n; return out; }
  text() { return toText(this.bytes()); }
  rest() { const out = this.b.subarray(this.i); this.i = this.b.length; return out; }
}

function mqParseConnect(body) {
  const f = new Fields(body);
  const proto = f.text(), level = f.u8(), flags = f.u8(), keep = f.u16();
  const id = f.text();
  const o = { proto, level, clean: !!(flags & 2), keep, id, will: null, user: null, pass: null };
  if (flags & 4) o.will = { topic: f.text(), payload: Uint8Array.from(f.bytes()), qos: (flags >> 3) & 3, retain: !!(flags & 32) };
  if (flags & 128) o.user = f.text();
  if (flags & 64) o.pass = f.text();
  return o;
}

function mqParsePublish(flags, body) {
  const f = new Fields(body);
  const qos = (flags >> 1) & 3;
  const topic = f.text();
  const id = qos ? f.u16() : 0;
  return { topic, id, qos, retain: !!(flags & 1), dup: !!(flags & 8), payload: Uint8Array.from(f.rest()) };
}

const mqPublish = (topic, payload, qos, retain, id, dup) => mqPacket(MQ.PUBLISH, (dup ? 8 : 0) | (qos << 1) | (retain ? 1 : 0), mqText(topic), qos ? mqId(id) : new Uint8Array(0), payload);

// Does a topic fit a filter with + (one level) and # (all the rest)?
function topicMatches(filter, topic) {
  const f = String(filter).split('/'), t = String(topic).split('/');
  if (topic[0] === '$' && (f[0] === '#' || f[0] === '+')) return false;
  for (let i = 0; i < f.length; i++) {
    if (f[i] === '#') return true;
    if (i >= t.length) return false;
    if (f[i] !== '+' && f[i] !== t[i]) return false;
  }
  return f.length === t.length;
}
const validTopic = (t) => t.length > 0 && !/[#+\u0000]/.test(t);
function validFilter(f) {
  if (!f.length || f.includes('\u0000')) return false;
  const levels = f.split('/');
  return levels.every((l, i) => (l.includes('#') ? l === '#' && i === levels.length - 1 : !l.includes('+') || l === '+'));
}

// Text for a payload: as it is when it reads as text, otherwise its bytes in hex.
function payloadText(bytes, max = 200) {
  const text = toText(bytes.subarray(0, max));
  if (/^[\x09\x0a\x0d\x20-\x7e\u00a0-\uffff]*$/.test(text) && !text.includes('\ufffd')) return text + (bytes.length > max ? '…' : '');
  return Array.from(bytes.subarray(0, 32), (b) => b.toString(16).toUpperCase().padStart(2, '0')).join(' ') + (bytes.length > 32 ? ' …' : '');
}

// One line about the MQTT packets in a TCP segment, or null when the bytes are not MQTT.
function mqttInfo(data) {
  const lines = [];
  let rest = data;
  while (rest.length && lines.length < 3) {
    const p = mqRead(rest);
    if (p === false) return lines.length ? lines.join('; ') : null;
    if (p === null) { lines.push(lines.length ? '…' : `${MQ_NAME[rest[0] >> 4] || 'packet'}, first part`); break; }
    let line = MQ_NAME[p.type];
    try {
      const f = new Fields(p.body);
      if (p.type === MQ.CONNECT) { const c = mqParseConnect(p.body); line += ` client "${c.id}", keep-alive ${c.keep} s${c.will ? `, will on ${c.will.topic}` : ''}`; }
      else if (p.type === MQ.CONNACK) { f.u8(); line += ` ${CONNACK_TEXT[f.u8()] || 'refused'}`; }
      else if (p.type === MQ.PUBLISH) { const m = mqParsePublish(p.flags, p.body); line += ` ${m.topic} (${m.payload.length} byte${m.payload.length === 1 ? '' : 's'})${m.qos ? `, QoS ${m.qos}, id ${m.id}` : ''}${m.retain ? ', retained' : ''}${m.dup ? ', again' : ''}`; }
      else if (p.type === MQ.SUBSCRIBE || p.type === MQ.UNSUBSCRIBE) { const id = f.u16(); const names = []; while (f.left > 0) { names.push(f.text()); if (p.type === MQ.SUBSCRIBE) f.u8(); } line += ` ${names.join(', ')}, id ${id}`; }
      else if (p.type === MQ.SUBACK) { const id = f.u16(); line += ` id ${id}: ${Array.from(f.rest(), (q) => (q === 0x80 ? 'refused' : 'QoS ' + q)).join(', ')}`; }
      else if (p.type >= MQ.PUBACK && p.type <= MQ.UNSUBACK) line += ` id ${f.u16()}`;
    } catch (e) { if (e !== MALFORMED) throw e; return lines.length ? lines.join('; ') : null; }
    lines.push(line);
    rest = rest.subarray(p.size);
  }
  return lines.length ? lines.join('; ') + (rest.length && lines.length >= 3 ? '; …' : '') : null;
}

/* ------------------------------------------------------------------ */
/* The broker                                                         */
/* ------------------------------------------------------------------ */

// MQTT 3.1.1: sessions, subscriptions with wildcards, retained messages, wills, keep-alive,
// QoS 0 and 1 towards the clients (a QoS 2 message is taken properly and handed on with 1).
class Broker {
  constructor(outside) {
    this.outside = outside;
    this.air = outside.air;
    this.sessions = new Map();  // client id -> { id, clean, link, subs: Map(filter -> qos), will, keep, queue, inflight, nextId, rec }
    this.retained = new Map();  // topic -> { topic, payload, qos, from }
    this.log = [];              // what happened, for the Network tab
    this.seq = 0;
    this.anon = 0;
  }

  // kind: publish | connect | disconnect | subscribe | unsubscribe
  note(kind, client, o) {
    this.log.push({ n: ++this.seq, t: this.air.t, kind, client, ...o });
    if (this.log.length > LOG_MAX) this.log.shift();
  }

  // A client has opened a TCP connection.
  attach(conn) {
    const link = { conn, buf: new Uint8Array(0), outq: [], queued: 0, session: null, open: true, last: this.air.t, timer: null, addr: conn.rip, port: conn.rport };
    conn.noDelay = true;
    conn.onData = () => this.feed(link);
    conn.onSpace = () => this.flush(link);
    conn.onEnd = () => this.drop(link, 'closed');
    conn.onClose = () => this.drop(link, 'lost');
    // whoever connects and then says nothing is sent away
    link.timer = this.air.after(10e6, () => { if (!link.session) this.drop(link, 'silent'); });
  }

  feed(link) {
    const c = link.conn;
    if (c.inq.length) link.buf = cat(link.buf, c.read(c.inq.length));
    while (link.open) {
      const p = mqRead(link.buf);
      if (p === null) return;
      if (p === false) { this.drop(link, 'garbled'); return; }
      const body = Uint8Array.from(p.body);
      link.buf = link.buf.subarray(p.size);
      link.last = this.air.t;
      try { this.handle(link, p.type, p.flags, body); } catch (e) { if (e !== MALFORMED) throw e; this.drop(link, 'garbled'); return; }
    }
  }

  write(link, bytes) {
    if (!link.open) return;
    link.outq.push(bytes);
    link.queued += bytes.length;
    // a client that does not take its messages for a long time is let go
    if (link.queued > 256 * 1024) { this.drop(link, 'slow'); return; }
    this.flush(link);
  }

  flush(link) {
    while (link.open && link.outq.length) {
      const b = link.outq[0];
      const n = link.conn.write(b);
      link.queued -= n;
      if (n < b.length) { link.outq[0] = b.subarray(n); return; }
      link.outq.shift();
    }
  }

  handle(link, type, flags, body) {
    const s = link.session;
    const f = new Fields(body);
    if (!s) {
      if (type !== MQ.CONNECT) { this.drop(link, 'garbled'); return; }
      this.connect(link, mqParseConnect(body));
      return;
    }
    switch (type) {
      case MQ.CONNECT: this.drop(link, 'garbled'); return;      // a second one on the same connection is an error
      case MQ.PUBLISH: {
        const m = mqParsePublish(flags, body);
        if (m.qos === 3 || !validTopic(m.topic)) { this.drop(link, 'garbled'); return; }
        if (m.qos === 1) this.write(link, mqPacket(MQ.PUBACK, 0, mqId(m.id)));
        if (m.qos === 2) {
          this.write(link, mqPacket(MQ.PUBREC, 0, mqId(m.id)));
          if (s.rec.has(m.id)) return;           // a repeat of one that is already on its way
          s.rec.add(m.id);
        }
        this.publish({ from: s.id, topic: m.topic, payload: m.payload, qos: m.qos, retain: m.retain });
        return;
      }
      case MQ.PUBACK: s.inflight.delete(f.u16()); return;
      case MQ.PUBREC: { const id = f.u16(); s.inflight.delete(id); this.write(link, mqPacket(MQ.PUBREL, 2, mqId(id))); return; }
      case MQ.PUBREL: { const id = f.u16(); s.rec.delete(id); this.write(link, mqPacket(MQ.PUBCOMP, 0, mqId(id))); return; }
      case MQ.PUBCOMP: return;
      case MQ.SUBSCRIBE: {
        if (flags !== 2) { this.drop(link, 'garbled'); return; }
        const id = f.u16();
        const granted = [], fresh = [];
        while (f.left > 0) {
          const filter = f.text(), want = f.u8();
          if (want > 2 || !validFilter(filter)) { granted.push(0x80); continue; }
          const qos = Math.min(want, 1);
          s.subs.set(filter, qos);
          granted.push(qos);
          fresh.push([filter, qos]);
        }
        if (!granted.length) { this.drop(link, 'garbled'); return; }
        this.write(link, mqPacket(MQ.SUBACK, 0, mqId(id), Uint8Array.from(granted)));
        for (const [filter, qos] of fresh) {
          this.note('subscribe', s.id, { topic: filter, qos });
          // what was kept for newcomers on these topics
          for (const r of this.retained.values()) if (topicMatches(filter, r.topic)) this.send(s, r.topic, r.payload, Math.min(qos, r.qos), true);
        }
        return;
      }
      case MQ.UNSUBSCRIBE: {
        if (flags !== 2) { this.drop(link, 'garbled'); return; }
        const id = f.u16();
        while (f.left > 0) { const filter = f.text(); if (s.subs.delete(filter)) this.note('unsubscribe', s.id, { topic: filter }); }
        this.write(link, mqPacket(MQ.UNSUBACK, 0, mqId(id)));
        return;
      }
      case MQ.PINGREQ: this.write(link, mqPacket(MQ.PINGRESP, 0)); return;
      case MQ.DISCONNECT: s.will = null; this.drop(link, 'disconnect'); return;
      default: this.drop(link, 'garbled');
    }
  }

  connect(link, c) {
    const air = this.air;
    const refuse = (code) => { this.write(link, mqPacket(MQ.CONNACK, 0, Uint8Array.of(0, code))); this.drop(link, 'refused'); };
    if (!((c.proto === 'MQTT' && c.level === 4) || (c.proto === 'MQIsdp' && c.level === 3))) { refuse(1); return; }
    if (!c.id) {
      if (!c.clean) { refuse(2); return; }
      c.id = 'auto-' + (++this.anon);
    }
    // somebody else under this name: the older connection is closed
    const old = this.sessions.get(c.id);
    if (old && old.link) this.drop(old.link, 'taken over');
    let s = c.clean ? null : this.sessions.get(c.id) || null;
    const present = !!s;
    if (!s) s = { id: c.id, clean: c.clean, link: null, subs: new Map(), will: null, keep: 0, queue: [], inflight: new Map(), nextId: 0, rec: new Set() };
    this.sessions.set(c.id, s);
    s.clean = c.clean;
    s.link = link;
    s.will = c.will && validTopic(c.will.topic) ? c.will : null;
    s.keep = c.keep;
    s.user = c.user;
    link.session = s;
    air.cancel(link.timer);
    this.write(link, mqPacket(MQ.CONNACK, 0, Uint8Array.of(present ? 1 : 0, 0)));
    this.note('connect', s.id, { keep: c.keep, clean: c.clean, user: c.user, will: s.will ? s.will.topic : null });
    // a client that stays silent for one and a half times its keep-alive is taken for gone
    if (s.keep > 0) {
      const limit = s.keep * 1.5e6;
      const check = () => {
        if (!link.open) return;
        if (air.t - link.last >= limit) this.drop(link, 'timeout');
        else link.timer = air.at(link.last + limit, check);
      };
      link.timer = air.after(limit, check);
    }
    // an old session: what was not acknowledged goes out again, then what waited
    if (present) {
      for (const [id, m] of s.inflight) this.write(link, mqPublish(m.topic, m.payload, m.qos, m.retain, id, true));
      for (const m of s.queue.splice(0)) this.send(s, m.topic, m.payload, m.qos, m.retain);
    }
  }

  // The connection of a client ends. why: disconnect | closed | lost | timeout | taken over | garbled | silent | refused | slow
  drop(link, why) {
    if (!link.open) return;
    link.open = false;
    this.air.cancel(link.timer);
    const c = link.conn;
    c.onData = c.onEnd = c.onClose = c.onSpace = null;
    if (c.state !== 'closed') { if (why === 'disconnect' || why === 'closed' || why === 'refused') c.close(); else c.abort(); }
    const s = link.session;
    if (!s || s.link !== link) return;
    s.link = null;
    const will = s.will;
    s.will = null;
    if (s.clean) this.sessions.delete(s.id);
    this.note('disconnect', s.id, { why });
    if (will && why !== 'disconnect') this.publish({ from: s.id, topic: will.topic, payload: will.payload, qos: will.qos, retain: will.retain, will: true });
  }

  // A message has come in: keep it if it is to be kept, and hand it to everybody who asked for its topic.
  publish(m) {
    if (m.retain) {
      if (m.payload.length) this.retained.set(m.topic, { topic: m.topic, payload: m.payload, qos: m.qos, from: m.from });
      else this.retained.delete(m.topic);
    }
    let to = 0;
    for (const s of this.sessions.values()) {
      let qos = -1;
      for (const [filter, q] of s.subs) if (q > qos && topicMatches(filter, m.topic)) qos = q;
      if (qos < 0) continue;
      to++;
      this.send(s, m.topic, m.payload, Math.min(qos, m.qos), false);
    }
    this.note('publish', m.from, { topic: m.topic, payload: m.payload, qos: m.qos, retain: !!m.retain, will: !!m.will, to });
  }

  send(s, topic, payload, qos, retain) {
    if (!s.link) {
      // a session that is kept while its client is away collects what needs an acknowledgement
      if (qos > 0 && !s.clean && s.queue.length < 100) s.queue.push({ topic, payload, qos, retain });
      return;
    }
    let id = 0;
    if (qos > 0) {
      id = s.nextId = (s.nextId % 65535) + 1;
      s.inflight.set(id, { topic, payload, qos, retain });
    }
    this.write(s.link, mqPublish(topic, payload, qos, retain, id, false));
  }

  // The clients that are connected, for display.
  clients() {
    return [...this.sessions.values()].map((s) => ({ id: s.id, online: !!s.link, addr: s.link ? s.link.addr : '', port: s.link ? s.link.port : 0, keep: s.keep, subs: [...s.subs.keys()], will: s.will ? s.will.topic : null }));
  }
}

/* ------------------------------------------------------------------ */
/* The outside                                                        */
/* ------------------------------------------------------------------ */

// The machine out there: an IP stack that answers for every address in 203.0.113.0/24.
// It has no interfaces: what it sends goes to the router whose outer address it is for.
class Outside extends Stack {
  constructor(air) {
    super(air, 'internet');
    this.wall0 = Date.now();    // the clock of the computer at the moment the air was new: the start of the run
    this.routers = new Set();
    this.onRefuse = null;       // ({ kind, router, proto, src, sport, dst, dport }): a packet that nothing out here answers
    this.broker = new Broker(this);
    this.asked = 0;             // NTP requests answered
    this.udpOpen(NTP_PORT, (data, from, fromPort, to) => this.ntp(data, from, fromPort, to));
    const l = this.listen(MQTT_PORT, 64);
    l.onConn = () => { const c = l.accept(); if (c) this.broker.attach(c); };
  }

  // The true time: milliseconds since 1970. It moves with the simulation, so a pause
  // stops it and a faster run makes it faster.
  nowMs() { return this.wall0 + this.air.t / 1000; }

  isMine(ip) { return isOutside(ip); }
  route() { return null; }

  sendIp(ip) {
    ip.id = this.ipId = (this.ipId + 1) & 65535;
    ip.ttl = 64;
    ip.src = ip.src || HOME;
    for (const r of this.routers) {
      if (r.wanIp !== ip.dst) continue;
      this.count.ipOut++;
      r.fromOutside(ip);
      return true;
    }
    this.count.noRoute++;
    return false;
  }

  // A packet a router has passed on.
  arrive(ip, router) {
    const l4 = ip[ip.proto];
    const say = (kind) => { if (this.onRefuse) this.onRefuse({ kind, router, proto: ip.proto, src: ip.src, sport: l4 ? l4.sport : 0, dst: ip.dst, dport: l4 ? l4.dport : 0 }); };
    if (!isOutside(ip.dst)) { say('nohost'); return; }
    if (ip.proto === 'udp' && !this.udp.has(ip.udp.dport)) { say('udp'); return; }
    if (ip.proto === 'tcp' && ip.tcp.flags === 'S' && !this.listeners.has(ip.tcp.dport)) say('tcp');
    this.deliver(null, ip);
  }

  ntp(data, from, fromPort, to) {
    const air = this.air;
    // the server needs a moment, and stamps the answer when it leaves
    air.after(40 + air.rand() * 80, () => {
      const out = ntpAnswer(data, this.nowMs());
      if (!out) return;
      this.asked++;
      this.sendIp({ src: to, dst: from, proto: 'udp', len: 28 + out.length, udp: { sport: NTP_PORT, dport: fromPort, data: out, size: out.length } });
    });
  }
}

PG.inet = { Outside, Broker, NET, NTP_PORT, MQTT_PORT, NTP_DELTA, isOutside, addressOf, ntpAnswer, ntpInfo, ntpFields, ntpTime, ntpStamp, mqttInfo, mqRead, mqPacket, mqText, mqId, mqPublish, mqParsePublish, MQ, MQ_NAME, CONNACK_TEXT, topicMatches, validTopic, validFilter, payloadText, cat };
})(globalThis.PG = globalThis.PG || {});

// ip.js
// A small IP stack, one for every device on the simulated network: a board, a router,
// the computer of the Network tab. It sits on the links of wifi.js and carries real
// packets: ARP asks who has an address, DHCP hands addresses out, UDP sends datagrams,
// and TCP opens connections with sequence numbers, acknowledgements, a window and
// retransmission. Packets are objects, not bytes, but each knows the length it would
// have on a real network, and the payload of UDP and TCP is real bytes.
//
// It follows lwIP, the stack of the ESP32, where that shows: one waiting packet per
// unresolved address, an ARP probe before a DHCP address is used, a segment size of
// 1436 bytes and a receive window of four segments.
//
// Left out: IP fragments, ICMP, IPv6, multicast groups, TCP options beyond the segment
// size, and routing between networks. What a router sends on to the outside, and what is
// out there, is in devices.js and inet.js.

(function (PG) {
'use strict';

const { isGroup, BROADCAST } = PG.wifi;

const ANY = '0.0.0.0';
const LIMITED = '255.255.255.255';
const ipNum = (s) => String(s).split('.').reduce((n, x) => ((n * 256) + (Number(x) & 255)) >>> 0, 0);
const ipStr = (n) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');
const isIp = (s) => /^\d{1,3}(\.\d{1,3}){3}$/.test(String(s)) && String(s).split('.').every((x) => Number(x) < 256);
const sameNet = (a, b, mask) => ((ipNum(a) ^ ipNum(b)) & ipNum(mask)) === 0;
const netBroadcast = (ip, mask) => ipStr((ipNum(ip) | (~ipNum(mask) >>> 0)) >>> 0);

const enc = new TextEncoder();
const dec = new TextDecoder();
const toBytes = (x) => (x instanceof Uint8Array ? x : typeof x === 'string' ? enc.encode(x) : Uint8Array.from(x || []));
const toText = (bytes) => dec.decode(bytes);
const EMPTY = new Uint8Array(0);

const TCP_MSS = 1436;
const TCP_WND = 4 * TCP_MSS;
const TCP_SND_BUF = 4 * TCP_MSS;
const ARP_AGE_US = 300e6;

// Bytes waiting in a row: the send and receive buffer of a connection.
class Bytes {
  constructor() { this.chunks = []; this.length = 0; }
  push(u8) { if (u8.length) { this.chunks.push(u8); this.length += u8.length; } }
  // the first n bytes, without removing them
  peek(n, from = 0) {
    n = Math.max(0, Math.min(n, this.length - from));
    const out = new Uint8Array(n);
    let o = 0, skip = from;
    for (const c of this.chunks) {
      if (o >= n) break;
      if (skip >= c.length) { skip -= c.length; continue; }
      const part = c.subarray(skip, Math.min(c.length, skip + n - o));
      out.set(part, o); o += part.length; skip = 0;
    }
    return out;
  }
  drop(n) {
    n = Math.min(n, this.length);
    this.length -= n;
    while (n > 0) {
      const c = this.chunks[0];
      if (c.length <= n) { n -= c.length; this.chunks.shift(); } else { this.chunks[0] = c.subarray(n); n = 0; }
    }
  }
  take(n) { const out = this.peek(n); this.drop(out.length); return out; }
  byte(i) { for (const c of this.chunks) { if (i < c.length) return c[i]; i -= c.length; } return -1; }
  indexOf(v) { let o = 0; for (const c of this.chunks) { const i = c.indexOf(v); if (i >= 0) return o + i; o += c.length; } return -1; }
}

/* ------------------------------------------------------------------ */
/* TCP                                                                */
/* ------------------------------------------------------------------ */

// One end of a connection. States as in the RFC:
// closed, syn-sent, syn-rcvd, open, fin-wait-1, fin-wait-2, close-wait, closing, last-ack, time-wait
class Conn {
  constructor(stack, lip, lport, rip, rport) {
    this.stack = stack; this.air = stack.air;
    this.lip = lip; this.lport = lport; this.rip = rip; this.rport = rport;
    this.state = 'closed';
    this.iss = Math.floor(stack.air.rand() * 0x7fffffff);
    this.irs = 0;
    this.una = this.iss;        // the oldest byte that is not acknowledged
    this.nxt = this.iss;        // the next byte to send
    this.peerWnd = TCP_WND;
    this.rcvNxt = 0;
    this.out = new Bytes();     // written by the application: from una on
    this.inq = new Bytes();     // received, not read yet
    this.ooo = [];              // segments that came ahead of a gap
    this.mss = TCP_MSS;
    this.cwnd = 2 * TCP_MSS; this.ssthresh = 65535;
    this.rto = 1e6; this.srtt = 0; this.rttvar = 0;
    this.timed = null;          // { seq, t }: the segment the round trip is measured on
    this.rexmit = null; this.tries = 0; this.dup = 0;
    this.ackTimer = null; this.ackOwed = 0;
    this.persist = null;
    this.finWanted = false; this.finSent = false; this.finSeq = -1;
    this.peerFin = false;
    this.lastAdv = TCP_WND;
    this.via = null;
    this.noDelay = false;
    this.error = null;          // refused | reset | timeout | aborted
    this.onOpen = null; this.onData = null; this.onEnd = null; this.onClose = null; this.onSpace = null;
    this.opened = 0;
    this.sentBytes = 0; this.gotBytes = 0; this.resent = 0;
  }

  get key() { return `${this.lip}:${this.lport}>${this.rip}:${this.rport}`; }
  get open() { return this.state === 'open' || this.state === 'close-wait'; }
  // there is nothing more to come from the other side
  get ended() { return this.peerFin || this.state === 'closed' || this.state === 'time-wait'; }
  get wnd() { return Math.max(0, TCP_WND - this.inq.length); }
  space() { return Math.max(0, TCP_SND_BUF - this.out.length); }

  seg(flags, seq, data, extra) {
    data = data || EMPTY;
    const t = { sport: this.lport, dport: this.rport, seq, ack: this.rcvNxt, flags, win: this.wnd, data, rseq: seq - this.iss, rack: flags.includes('A') ? this.rcvNxt - this.irs : 0, ...extra };
    this.lastAdv = t.win;
    this.air.cancel(this.ackTimer); this.ackTimer = null; this.ackOwed = 0;
    this.stack.sendIp({ src: this.lip, dst: this.rip, proto: 'tcp', tcp: t, len: 20 + 20 + (t.mss ? 4 : 0) + data.length }, this.via ? { iface: this.via } : undefined);
  }

  connect() {
    this.state = 'syn-sent';
    this.nxt = this.iss + 1;
    this.seg('S', this.iss, null, { mss: TCP_MSS });
    this.arm();
  }

  arm() {
    this.air.cancel(this.rexmit);
    this.rexmit = this.air.after(this.rto, () => this.timeout());
  }

  // Nothing came back in time: send the oldest unacknowledged thing again, and wait twice as long.
  timeout() {
    this.rexmit = null;
    if (this.state === 'closed' || this.state === 'time-wait') return;
    const syn = this.state === 'syn-sent' || this.state === 'syn-rcvd';
    if (++this.tries > (syn ? 6 : 12)) { this.fail('timeout'); return; }
    this.rto = Math.min(this.rto * 2, 60e6);
    this.timed = null;
    this.resent++;
    this.stack.count.tcpResent++;
    if (this.state === 'syn-sent') this.seg('S', this.iss, null, { mss: TCP_MSS });
    else if (this.state === 'syn-rcvd') this.seg('SA', this.iss, null, { mss: TCP_MSS });
    else {
      const flight = this.nxt - this.una;
      this.ssthresh = Math.max(flight / 2, 2 * this.mss);
      this.cwnd = this.mss;
      this.resend();
    }
    this.arm();
  }

  resend() {
    const sent = this.nxt - this.una - (this.finSent && this.nxt > this.finSeq ? 1 : 0);
    const n = Math.min(this.mss, sent, this.out.length);
    if (n > 0) this.seg('PA', this.una, this.out.peek(n));
    else if (this.finSent && this.una <= this.finSeq) this.seg('FA', this.finSeq);
  }

  // Sends what the window allows.
  output() {
    if (!(this.state === 'open' || this.state === 'close-wait' || this.state === 'fin-wait-1' || this.state === 'closing' || this.state === 'last-ack')) return;
    let did = false;
    for (;;) {
      if (this.finSent) break;
      const flight = this.nxt - this.una;
      const unsent = this.out.length - flight;
      if (unsent <= 0) break;
      const room = Math.min(this.cwnd, this.peerWnd) - flight;
      const n = Math.min(this.mss, unsent, room);
      if (n <= 0) break;
      // Nagle: a small piece waits while earlier data is still unacknowledged
      if (n < this.mss && n === unsent && flight > 0 && !this.noDelay && !this.finWanted) break;
      const data = this.out.peek(n, flight);
      if (!this.timed) this.timed = { seq: this.nxt + n, t: this.air.t };
      this.seg(n === unsent ? 'PA' : 'A', this.nxt, data);
      this.nxt += n;
      this.sentBytes += n;
      did = true;
    }
    if (this.finWanted && !this.finSent && this.out.length === this.nxt - this.una) {
      this.finSeq = this.nxt;
      this.seg('FA', this.nxt);
      this.nxt += 1;
      this.finSent = true;
      did = true;
    }
    if (did && !this.rexmit) { this.tries = 0; this.arm(); }
    // the other side has no room at all: ask now and then whether that has changed
    if (!this.persist && this.peerWnd === 0 && this.out.length > this.nxt - this.una && this.nxt === this.una) {
      const probe = () => {
        this.persist = null;
        if (this.peerWnd !== 0 || !(this.open || this.state === 'fin-wait-1')) return;
        this.seg('A', this.una - 1);
        this.persist = this.air.after(1.5e6, probe);
      };
      this.persist = this.air.after(1.5e6, probe);
    }
  }

  // The application hands over bytes. Returns how many were taken.
  write(bytes) {
    if (!this.open) return 0;
    const n = Math.min(bytes.length, this.space());
    if (n > 0) { this.out.push(bytes.slice(0, n)); this.output(); }
    return n;
  }

  read(n) {
    const out = this.inq.take(n);
    // tell the sender when a closed window has opened again
    if (out.length && this.wnd - this.lastAdv >= Math.min(this.mss, TCP_WND / 2) && !this.ended) this.seg('A', this.nxt);
    return out;
  }

  // No more data from this side; what is queued still goes out.
  close() {
    if (this.state === 'open') this.state = 'fin-wait-1';
    else if (this.state === 'close-wait') this.state = 'last-ack';
    else if (this.state === 'syn-sent' || this.state === 'syn-rcvd') { this.abort(); return; }
    else return;
    this.finWanted = true;
    this.output();
    // nobody waits for ever for the other side to finish
    this.air.after(20e6, () => { if (this.state === 'fin-wait-2') this.free(); });
  }

  abort() {
    if (this.state !== 'closed' && this.state !== 'time-wait' && this.state !== 'syn-sent') this.seg('RA', this.nxt);
    this.fail('aborted');
  }

  fail(why) {
    if (this.state === 'closed') return;
    this.error = this.error || why;
    this.free();
  }

  free() {
    const was = this.state;
    this.state = 'closed';
    for (const k of ['rexmit', 'ackTimer', 'persist']) { this.air.cancel(this[k]); this[k] = null; }
    this.stack.conns.delete(this.key);
    if (was !== 'closed' && this.onClose) this.onClose(this.error);
  }

  ack(now) {
    if (now) { this.seg('A', this.nxt); return; }
    // every second segment is acknowledged at once, a single one within a quarter of a second
    if (++this.ackOwed >= 2) { this.seg('A', this.nxt); return; }
    if (!this.ackTimer) {
      const tick = 250000;
      this.ackTimer = this.air.at((Math.floor(this.air.t / tick) + 1) * tick, () => { this.ackTimer = null; if (this.state !== 'closed') this.seg('A', this.nxt); });
    }
  }

  // A segment for this connection has arrived.
  input(t) {
    const f = t.flags;
    if (f.includes('R')) {
      if (this.state === 'syn-sent' ? t.ack === this.nxt : t.seq >= this.rcvNxt) this.fail(this.state === 'syn-sent' ? 'refused' : 'reset');
      return;
    }
    if (this.state === 'syn-sent') {
      if (!f.includes('S') || !f.includes('A') || t.ack !== this.nxt) return;
      this.irs = t.seq; this.rcvNxt = t.seq + 1; this.una = t.ack; this.peerWnd = t.win;
      if (t.mss) this.mss = Math.min(this.mss, t.mss);
      this.air.cancel(this.rexmit); this.rexmit = null; this.tries = 0; this.rto = 1e6;
      this.state = 'open';
      this.opened = this.air.t;
      this.seg('A', this.nxt);
      if (this.onOpen) this.onOpen();
      return;
    }
    if (f.includes('S')) {
      // the other side did not get our answer to its opening
      if (this.state === 'syn-rcvd') this.seg('SA', this.iss, null, { mss: TCP_MSS });
      else this.ack(true);
      return;
    }
    if (!f.includes('A')) return;

    /* what the other side has received */
    if (this.state === 'syn-rcvd') {
      if (t.ack !== this.nxt) return;
      this.state = 'open';
      this.opened = this.air.t;
      this.una = t.ack;
      this.air.cancel(this.rexmit); this.rexmit = null; this.tries = 0;
      if (this.listener) this.listener.ready(this);
    }
    if (t.ack > this.una && t.ack <= this.nxt) {
      let n = t.ack - this.una;
      if (this.finSent && t.ack > this.finSeq) n -= 1;
      this.out.drop(n);
      this.una = t.ack;
      this.dup = 0;
      this.tries = 0;
      if (this.timed && t.ack >= this.timed.seq) {
        const r = this.air.t - this.timed.t;
        if (!this.srtt) { this.srtt = r; this.rttvar = r / 2; } else { this.rttvar += (Math.abs(this.srtt - r) - this.rttvar) / 4; this.srtt += (r - this.srtt) / 8; }
        this.rto = Math.max(300000, Math.min(60e6, this.srtt + 4 * this.rttvar));
        this.timed = null;
      }
      this.cwnd += this.cwnd < this.ssthresh ? this.mss : Math.max(1, Math.floor((this.mss * this.mss) / this.cwnd));
      this.air.cancel(this.rexmit); this.rexmit = null;
      if (this.una < this.nxt) this.arm();
      if (this.finSent && this.una > this.finSeq) {
        if (this.state === 'fin-wait-1') this.state = 'fin-wait-2';
        else if (this.state === 'closing') this.linger();
        else if (this.state === 'last-ack') { this.free(); return; }
      }
      if (this.onSpace) this.onSpace();
    } else if (t.ack === this.una && !t.data.length && this.una < this.nxt && t.win === this.peerWnd && !f.includes('F')) {
      // the same acknowledgement three times over: a segment is missing over there
      if (++this.dup === 3) {
        this.ssthresh = Math.max((this.nxt - this.una) / 2, 2 * this.mss);
        this.cwnd = this.ssthresh;
        this.resent++;
        this.stack.count.tcpResent++;
        this.resend();
      }
    }
    this.peerWnd = t.win;

    /* what the other side has sent */
    const len = t.data.length;
    const fin = f.includes('F');
    if (len || fin) {
      if (t.seq === this.rcvNxt) {
        this.accept(t.data, fin);
        // segments that were waiting behind the gap
        this.ooo.sort((a, b) => a.seq - b.seq);
        while (this.ooo.length && this.ooo[0].seq <= this.rcvNxt) {
          const o = this.ooo.shift();
          if (o.seq === this.rcvNxt) this.accept(o.data, o.fin);
        }
        this.ack(fin || this.ooo.length > 0 || this.peerFin);
      } else {
        if (t.seq > this.rcvNxt && t.seq < this.rcvNxt + TCP_WND && this.ooo.length < 8 && !this.ooo.some((o) => o.seq === t.seq)) this.ooo.push({ seq: t.seq, data: t.data, fin });
        this.ack(true);
      }
    } else if (t.seq === this.rcvNxt - 1 && !this.ended) this.ack(true);       // a probe of a closed window
    this.output();
  }

  accept(data, fin) {
    if (this.peerFin) return;
    let n = data.length;
    if (n) {
      n = Math.min(n, this.wnd);
      if (n < data.length) fin = false;
      if (n) {
        this.inq.push(n === data.length ? data : data.subarray(0, n));
        this.rcvNxt += n;
        this.gotBytes += n;
        if (this.onData) this.onData();
      }
    }
    if (fin) {
      this.rcvNxt += 1;
      this.peerFin = true;
      if (this.state === 'open') this.state = 'close-wait';
      else if (this.state === 'fin-wait-1') this.state = 'closing';
      else if (this.state === 'fin-wait-2') this.linger();
      if (this.onEnd) this.onEnd();
    }
  }

  // Both sides are done. The connection is kept a little longer for a late repeat.
  linger() {
    this.state = 'time-wait';
    this.air.cancel(this.rexmit); this.rexmit = null;
    this.air.after(2e6, () => { if (this.state === 'time-wait') this.free(); });
  }
}

class Listener {
  constructor(stack, port, backlog) {
    this.stack = stack; this.port = port; this.backlog = backlog || 5;
    this.queue = [];            // connections that are open and wait for accept()
    this.pending = 0;
    this.onConn = null;
  }
  ready(conn) { this.pending--; this.queue.push(conn); if (this.onConn) this.onConn(conn); }
  accept() { return this.queue.shift() || null; }
  close() { this.stack.listeners.delete(this.port); for (const c of this.queue.splice(0)) c.abort(); }
}

/* ------------------------------------------------------------------ */
/* The stack                                                          */
/* ------------------------------------------------------------------ */

class Stack {
  constructor(air, name) {
    this.air = air;
    this.name = name;
    this.hostname = name;
    this.ifs = [];
    this.udp = new Map();       // port -> (data, from, fromPort, to, iface, app)
    this.listeners = new Map(); // port -> Listener
    this.conns = new Map();
    this.ipId = Math.floor(air.rand() * 60000);
    this.nextPort = 49152 + Math.floor(air.rand() * 8000);
    this.arpQueue = 1;          // packets kept for an address that is still being looked up
    this.names = new Map();     // what the name server has answered
    this.count = { ipOut: 0, ipIn: 0, noRoute: 0, arpDrops: 0, tcpResent: 0 };
  }

  // link: { mac, l2send(dst, proto, pkt, done) } and, set here, link.input
  addIf(link, name) {
    const iface = { link, name, ip: ANY, mask: ANY, gw: ANY, dns: ANY, up: false, arp: new Map(), wait: new Map(), dhcp: null, server: null };
    link.input = (src, dst, proto, pkt) => this.input(iface, src, dst, proto, pkt);
    this.ifs.push(iface);
    return iface;
  }

  setAddr(iface, o) {
    iface.ip = o.ip; iface.mask = o.mask || '255.255.255.0'; iface.gw = o.gw || ANY; iface.dns = o.dns || ANY;
    iface.up = true;
    // tell the neighbours, so that an old entry for this address is corrected
    this.arpSend(iface, 1, iface.ip, BROADCAST);
  }

  // The interface has lost its address: connections over it are dead.
  clearAddr(iface) {
    const ip = iface.ip;
    iface.ip = ANY; iface.mask = ANY; iface.gw = ANY; iface.dns = ANY;
    iface.up = false;
    iface.arp.clear();
    for (const w of iface.wait.values()) this.air.cancel(w.timer);
    iface.wait.clear();
    if (ip !== ANY) for (const c of [...this.conns.values()]) if (c.lip === ip) c.fail('aborted');
  }

  port() { for (;;) { const p = this.nextPort; this.nextPort = p >= 65535 ? 49152 : p + 1; if (!this.udp.has(p) && ![...this.conns.values()].some((c) => c.lport === p)) return p; } }

  isMine(ip) { return this.ifs.some((i) => i.up && i.ip === ip); }

  // Which way out for an address: { iface, hop } or null.
  route(dst, via) {
    const up = this.ifs.filter((i) => i.up && i.ip !== ANY);
    if (via) return up.includes(via) ? { iface: via, hop: dst } : null;
    if (dst === LIMITED) return up.length ? { iface: up[0], hop: dst } : null;
    for (const i of up) if (sameNet(dst, i.ip, i.mask)) return { iface: i, hop: dst };
    for (const i of up) if (i.gw !== ANY) return { iface: i, hop: i.gw };
    return null;
  }

  /* ---- sending ---- */

  // o: { iface, mac } to force the way out, or the address on the wire (DHCP).
  // Returns false when there is no way to that address.
  sendIp(ip, o = {}) {
    ip.id = this.ipId = (this.ipId + 1) & 65535;
    ip.ttl = 64;
    if (this.isMine(ip.dst)) {
      ip.src = ip.src || ip.dst;
      this.air.after(1, () => this.deliver(this.ifs.find((i) => i.ip === ip.dst), ip));
      return true;
    }
    if (o.mac) { ip.src = ip.src || o.iface.ip; this.count.ipOut++; return o.iface.link.l2send(o.mac, 'ip', ip); }
    const r = this.route(ip.dst, o.iface);
    if (!r && o.iface && (ip.dst === LIMITED)) {
      // an interface without an address may still shout (DHCP)
      ip.src = ip.src || ANY;
      this.count.ipOut++;
      return o.iface.link.l2send(BROADCAST, 'ip', ip);
    }
    if (!r) { this.count.noRoute++; return false; }
    const iface = r.iface;
    ip.src = ip.src || iface.ip;
    this.count.ipOut++;
    if (r.hop === LIMITED || r.hop === netBroadcast(iface.ip, iface.mask)) return iface.link.l2send(BROADCAST, 'ip', ip);
    const e = iface.arp.get(r.hop);
    if (e && this.air.t - e.t < ARP_AGE_US) return iface.link.l2send(e.mac, 'ip', ip);
    // nobody knows yet where that address lives: ask, and keep the packet meanwhile. The
    // chip keeps one, and a newer one takes its place; a computer keeps a few.
    const w = iface.wait.get(r.hop);
    if (w) {
      w.pkts.push(ip);
      if (w.pkts.length > this.arpQueue) { w.pkts.shift(); this.count.arpDrops++; }
      return true;
    }
    const ask = { pkts: [ip], tries: 0, timer: null };
    iface.wait.set(r.hop, ask);
    const again = () => {
      if (ask.tries++ >= 3) { iface.wait.delete(r.hop); this.count.arpDrops++; return; }
      this.arpSend(iface, 1, r.hop, BROADCAST);
      ask.timer = this.air.after(1e6, again);
    };
    again();
    return true;
  }

  arpSend(iface, op, target, to, tha) {
    iface.link.l2send(to, 'arp', { op, sha: iface.link.mac, spa: iface.ip, tha: tha || '00:00:00:00:00:00', tpa: target, len: 28 });
  }

  /* ---- receiving ---- */

  input(iface, src, dst, proto, pkt) {
    if (proto === 'arp') {
      const forMe = iface.up && pkt.tpa === iface.ip;
      if (pkt.spa !== ANY && (forMe || iface.arp.has(pkt.spa) || iface.wait.has(pkt.spa))) {
        iface.arp.set(pkt.spa, { mac: pkt.sha, t: this.air.t });
        const w = iface.wait.get(pkt.spa);
        if (w) { this.air.cancel(w.timer); iface.wait.delete(pkt.spa); for (const q of w.pkts) iface.link.l2send(pkt.sha, 'ip', q); }
      }
      if (iface.dhcp && pkt.op === 2) iface.dhcp.arp(pkt);
      if (pkt.op === 1 && forMe && pkt.sha !== iface.link.mac) this.arpSend(iface, 2, pkt.spa, pkt.sha, pkt.sha);
      return;
    }
    if (proto !== 'ip') return;
    const mine = (iface.up && (pkt.dst === iface.ip || pkt.dst === netBroadcast(iface.ip, iface.mask))) || pkt.dst === LIMITED
      || this.isMine(pkt.dst) || (iface.dhcp && pkt.proto === 'udp' && pkt.udp.dport === 68);
    if (!mine) return;
    this.deliver(iface, pkt);
  }

  deliver(iface, ip) {
    this.count.ipIn++;
    if (ip.proto === 'udp') {
      const fn = this.udp.get(ip.udp.dport);
      if (fn) fn(ip.udp.data || EMPTY, ip.src, ip.udp.sport, ip.dst, iface, ip.udp.app);
      return;
    }
    if (ip.proto !== 'tcp') return;
    const t = ip.tcp;
    const conn = this.conns.get(`${ip.dst}:${t.dport}>${ip.src}:${t.sport}`);
    if (conn) { conn.input(t); return; }
    const l = this.listeners.get(t.dport);
    if (l && t.flags === 'S') {
      if (l.queue.length + l.pending >= l.backlog) return;        // full: the caller will try again
      const c = new Conn(this, ip.dst, t.dport, ip.src, t.sport);
      c.listener = l;
      l.pending++;
      c.irs = t.seq; c.rcvNxt = t.seq + 1; c.peerWnd = t.win;
      if (t.mss) c.mss = Math.min(c.mss, t.mss);
      c.state = 'syn-rcvd';
      c.nxt = c.iss + 1;
      c.onClose = () => { if (c.opened === 0) l.pending--; };
      this.conns.set(c.key, c);
      c.seg('SA', c.iss, null, { mss: TCP_MSS });
      c.arm();
      return;
    }
    if (t.flags.includes('R')) return;
    // nobody is listening there: say so
    const ack = t.seq + t.data.length + (t.flags.includes('S') || t.flags.includes('F') ? 1 : 0);
    this.sendIp({ src: ip.dst, dst: ip.src, proto: 'tcp', len: 40, tcp: { sport: t.dport, dport: t.sport, seq: t.flags.includes('A') ? t.ack : 0, ack, flags: 'RA', win: 0, data: EMPTY, rseq: 0, rack: 0, refused: true } });
  }

  /* ---- UDP ---- */

  udpOpen(port, fn) { if (this.udp.has(port)) return false; this.udp.set(port, fn); return true; }
  udpClose(port) { this.udp.delete(port); }
  // o: { iface, mac, app, size }
  udpSend(sport, dst, dport, data, o = {}) {
    data = data || EMPTY;
    const size = o.size || data.length;
    return this.sendIp({ dst, proto: 'udp', len: 28 + size, udp: { sport, dport, data, size, app: o.app } }, o);
  }

  /* ---- TCP ---- */

  listen(port, backlog) {
    if (this.listeners.has(port)) return null;
    const l = new Listener(this, port, backlog);
    this.listeners.set(port, l);
    return l;
  }

  // Opens a connection. Returns it at once; onOpen or onClose says how it went. Null: no way there.
  // via: the interface to use, where two of them lead to networks with the same addresses.
  connect(dst, dport, via) {
    const r = this.route(dst, via);
    if (!r && !this.isMine(dst)) return null;
    const c = new Conn(this, this.isMine(dst) ? dst : r.iface.ip, this.port(), dst, dport);
    c.via = via || null;
    this.conns.set(c.key, c);
    c.connect();
    return c;
  }

  /* ---- names ---- */

  // done(ip or null). A name is asked of the name server the network handed out.
  resolve(name, done) {
    name = String(name).trim().toLowerCase();
    if (isIp(name)) { done(name); return; }
    const known = this.names.get(name);
    if (known && this.air.t - known.t < 60e6) { done(known.ip); return; }
    const iface = this.ifs.find((i) => i.up && i.dns !== ANY);
    if (!iface) { done(null); return; }
    const port = this.port(), id = Math.floor(this.air.rand() * 65535);
    let tries = 0, timer = null, over = false;
    const end = (ip) => { if (over) return; over = true; this.air.cancel(timer); this.udpClose(port); if (ip) this.names.set(name, { ip, t: this.air.t }); done(ip); };
    this.udpOpen(port, (data, from, fp, to, i, app) => { if (app && app.dns === 'answer' && app.id === id) end(app.ip); });
    const ask = () => {
      if (tries++ >= 3) { end(null); return; }
      this.udpSend(port, iface.dns, 53, null, { app: { dns: 'query', id, name }, size: 17 + name.length + 1 });
      timer = this.air.after(1e6, ask);
    };
    ask();
  }
}

/* ------------------------------------------------------------------ */
/* DHCP                                                               */
/* ------------------------------------------------------------------ */

// Hands out addresses on one interface. o: { first, count, lease (seconds), gw, dns, shout, lag }
// shout: answer to everybody, as the server inside the ESP32 does; a router answers the
// one client. lag: [least, most] microseconds the server takes to find an address and
// offer it; it confirms one in a third of that. Also a name server for the names the
// clients gave, when o.names is set; a name it does not know it hands to o.upstream(name),
// which answers { ip, lag } or null.
class DhcpServer {
  constructor(stack, iface, o) {
    this.stack = stack; this.iface = iface; this.o = o;
    this.leases = new Map();    // mac -> { ip, until, name }
    this.onLease = null;        // (mac, ip, fresh): an address was handed out
    iface.server = this;
    stack.udpOpen(67, (data, from, fp, to, i, app) => { if (i === iface && app && app.dhcp) this.request(app); });
    if (o.names) stack.udpOpen(53, (data, from, fp, to, i, app) => { if (i === iface && app && app.dns === 'query') this.name(app, from, fp); });
  }

  stop() { this.stack.udpClose(67); if (this.o.names) this.stack.udpClose(53); this.iface.server = null; }

  pick(mac) {
    const now = this.stack.air.t;
    const l = this.leases.get(mac);
    if (l) return l.ip;
    const used = new Set([...this.leases.values()].filter((x) => x.until > now).map((x) => x.ip));
    const base = ipNum(this.o.first);
    for (let k = 0; k < this.o.count; k++) { const ip = ipStr(base + k); if (!used.has(ip) && ip !== this.iface.ip) return ip; }
    return null;
  }

  // A message from a client: the answer goes out when the server has worked it out.
  request(m) {
    const air = this.stack.air, lag = this.o.lag || [2000, 12000];
    if (m.dhcp === 'release') { this.leases.delete(m.mac); return; }
    const us = (lag[0] + air.rand() * (lag[1] - lag[0])) / (m.dhcp === 'discover' ? 1 : 3);
    air.after(us, () => { if (this.iface.server === this) this.answer(m); });
  }

  answer(m) {
    const iface = this.iface, air = this.stack.air;
    const reply = (type, ip) => {
      const app = { dhcp: type, xid: m.xid, mac: m.mac, ip, server: iface.ip, mask: iface.mask, gw: this.o.gw || iface.ip, dns: this.o.dns || ANY, lease: this.o.lease };
      const way = this.o.shout || !ip ? { iface, app, size: 300 } : { iface, mac: m.mac, app, size: 300 };
      this.stack.udpSend(67, this.o.shout || !ip ? LIMITED : ip, 68, null, way);
    };
    if (m.dhcp === 'discover') {
      const ip = this.pick(m.mac);
      if (ip) reply('offer', ip);
    } else if (m.dhcp === 'request') {
      if (m.server && m.server !== iface.ip) return;                 // the client took another server's offer
      const ip = this.pick(m.mac);
      if (!ip || (m.want && m.want !== ip)) { reply('nak', null); return; }
      const fresh = !this.leases.has(m.mac);
      this.leases.set(m.mac, { ip, until: air.t + this.o.lease * 1e6, name: m.name || '' });
      reply('ack', ip);
      if (this.onLease) this.onLease(m.mac, ip, fresh);
    }
  }

  name(q, from, port) {
    const short = q.name.replace(/\.(local|lan|home)$/, '');
    let ip = short === this.stack.hostname.toLowerCase() ? this.iface.ip : null;
    for (const l of this.leases.values()) if (l.name && l.name.toLowerCase() === short && l.until > this.stack.air.t) ip = l.ip;
    const say = (addr) => this.stack.udpSend(53, from, port, null, { app: { dns: 'answer', id: q.id, name: q.name, ip: addr }, size: 33 + q.name.length + 1 });
    const up = !ip && this.o.upstream ? this.o.upstream(q.name) : null;
    if (up) this.stack.air.after(up.lag, () => { if (this.iface.server === this) say(up.ip); });
    else say(ip);
  }
}

const DHCP_TICK_US = 500000;  // the client counts its waiting times in ticks of a timer that runs all the time
const DHCP_START_US = [5000, 50000];  // from the link coming up to the first message

// Asks for an address on one interface. onBound({ ip, mask, gw, dns }), onLost()
class DhcpClient {
  constructor(stack, iface, onBound, onLost) {
    this.stack = stack; this.iface = iface; this.onBound = onBound; this.onLost = onLost;
    this.state = 'off';         // off | select | request | check | bound | renew
    this.timer = null; this.lease = null; this.offer = null;
    this.xid = 0; this.tries = 0; this.taken = false;
    this.phase = stack.air.rand() * DHCP_TICK_US;    // where in time the ticks of this client fall
  }

  // The next tick of the timer after now.
  tick() {
    const t = this.stack.air.t;
    return this.phase + (Math.floor((t - this.phase) / DHCP_TICK_US) + 1) * DHCP_TICK_US;
  }

  start() {
    this.stop();
    this.iface.dhcp = this;
    this.stack.udpOpen(68, (data, from, fp, to, i, app) => { if (i === this.iface && app && app.dhcp && app.mac === this.iface.link.mac && app.xid === this.xid) this.reply(app); });
    const air = this.stack.air;
    this.xid = Math.floor(air.rand() * 0xffffffff);
    this.tries = 0;
    this.state = 'select';
    this.timer = air.after(DHCP_START_US[0] + air.rand() * (DHCP_START_US[1] - DHCP_START_US[0]), () => this.discover());
  }

  stop() {
    this.stack.air.cancel(this.timer); this.timer = null;
    if (this.iface.dhcp === this) { this.iface.dhcp = null; this.stack.udpClose(68); }
    this.state = 'off';
  }

  say(type, extra, to) {
    const app = { dhcp: type, xid: this.xid, mac: this.iface.link.mac, name: this.stack.hostname, ...extra };
    if (to) this.stack.udpSend(68, to, 67, null, { app, size: 300 });
    else this.stack.udpSend(68, LIMITED, 67, null, { iface: this.iface, app, size: 300 });
  }

  wait() { return (this.tries < 6 ? 1 << this.tries : 60) * 1e6; }

  discover() {
    this.state = 'select';
    this.tries++;
    this.say('discover');
    this.timer = this.stack.air.after(this.wait(), () => this.discover());
  }

  ask() {
    this.state = 'request';
    this.tries++;
    this.say('request', { want: this.offer.ip, server: this.offer.server });
    this.timer = this.stack.air.after(this.wait(), () => { if (this.tries > 4) { this.tries = 0; this.discover(); } else this.ask(); });
  }

  reply(m) {
    const air = this.stack.air;
    if (m.dhcp === 'offer' && this.state === 'select') {
      air.cancel(this.timer);
      this.offer = m;
      this.tries = 0;
      this.ask();
    } else if (m.dhcp === 'ack' && this.state === 'request') {
      air.cancel(this.timer);
      this.lease = m;
      // Before the address is used: does anybody else answer to it? The client asks now
      // and again at the next tick of its timer, and takes the address at the tick after
      // that: half a second to a whole one, depending on where the ticks fall.
      this.state = 'check';
      this.taken = false;
      const probe = () => this.iface.link.l2send(BROADCAST, 'arp', { op: 1, sha: this.iface.link.mac, spa: ANY, tha: '00:00:00:00:00:00', tpa: m.ip, len: 28 });
      const decline = () => { this.say('decline', { want: m.ip, server: m.server }); this.tries = 0; this.timer = air.after(10e6, () => this.discover()); };
      probe();
      this.timer = air.at(this.tick(), () => {
        if (this.taken) { decline(); return; }
        probe();
        this.timer = air.after(DHCP_TICK_US, () => { if (this.taken) decline(); else this.bind(); });
      });
    } else if (m.dhcp === 'ack' && this.state === 'renew') {
      air.cancel(this.timer);
      this.lease = m;
      this.bind(true);
    } else if (m.dhcp === 'nak' && (this.state === 'request' || this.state === 'renew')) {
      air.cancel(this.timer);
      if (this.state === 'renew' && this.onLost) this.onLost();
      this.tries = 0;
      this.discover();
    }
  }

  arp(pkt) { if (this.state === 'check' && this.lease && pkt.spa === this.lease.ip) this.taken = true; }

  bind(again) {
    const air = this.stack.air, m = this.lease;
    this.state = 'bound';
    if (!again) this.onBound({ ip: m.ip, mask: m.mask, gw: m.gw, dns: m.dns === ANY ? m.gw : m.dns });
    const until = air.t + m.lease * 1e6;
    // half way through the lease: ask the server to extend it
    const renew = () => {
      if (air.t >= until) { this.state = 'off'; if (this.onLost) this.onLost(); this.tries = 0; this.discover(); return; }
      this.state = 'renew';
      this.say('request', { want: m.ip, renew: true }, m.server);
      this.timer = air.after(Math.max(60e6, (until - air.t) / 2), renew);
    };
    this.timer = air.after((m.lease * 1e6) / 2, renew);
  }
}

/* ------------------------------------------------------------------ */
/* Reading a captured packet                                          */
/* ------------------------------------------------------------------ */

const DHCP_NAME = { discover: 'Discover', offer: 'Offer', request: 'Request', ack: 'ACK', nak: 'NAK', release: 'Release', decline: 'Decline' };

// The first line of a request or answer, when the bytes are the start of one.
function httpLine(data) {
  if (data.length < 8) return null;
  const head = toText(data.subarray(0, Math.min(data.length, 120)));
  const m = /^(?:(?:GET|POST|PUT|DELETE|HEAD|OPTIONS|PATCH) \S+ HTTP\/1\.[01]|HTTP\/1\.[01] \d{3}[^\r\n]*)/.exec(head);
  return m ? m[0] : null;
}

// { proto, info, src, dst } for an ARP or IP packet, the way a packet sniffer prints it.
function describe(proto, p) {
  if (proto === 'arp') {
    if (p.op === 1) return { proto: 'ARP', src: p.spa, dst: p.tpa, info: p.spa === ANY ? `Is ${p.tpa} in use already? (probe)` : p.spa === p.tpa ? `Announcement: ${p.spa} is at ${p.sha}` : `Who has ${p.tpa}? Tell ${p.spa}` };
    return { proto: 'ARP', src: p.spa, dst: p.tpa, info: `${p.spa} is at ${p.sha}` };
  }
  if (p.proto === 'udp') {
    const u = p.udp, a = u.app;
    if (a && a.dhcp) return { proto: 'DHCP', src: p.src, dst: p.dst, info: `DHCP ${DHCP_NAME[a.dhcp]}${a.ip ? ', address ' + a.ip : a.want ? ', asking for ' + a.want : ''}${a.dhcp === 'ack' ? `, for ${a.lease >= 3600 ? Math.round(a.lease / 3600) + ' h' : Math.round(a.lease / 60) + ' min'}` : ''}` };
    if (a && a.dns) return { proto: 'DNS', src: p.src, dst: p.dst, info: a.dns === 'query' ? `Query: address of ${a.name}?` : a.ip ? `Answer: ${a.name} is ${a.ip}` : `Answer: no such name, ${a.name}` };
    const ntp = (u.sport === 123 || u.dport === 123) && u.data && PG.inet ? PG.inet.ntpInfo(u.data) : null;
    if (ntp) return { proto: 'NTP', src: p.src, dst: p.dst, info: ntp, more: `${u.sport} → ${u.dport}, ${u.size} bytes` };
    return { proto: 'UDP', src: p.src, dst: p.dst, info: `${u.sport} → ${u.dport}, ${u.size} byte${u.size === 1 ? '' : 's'}` };
  }
  if (p.proto === 'tcp') {
    const t = p.tcp;
    const names = { S: 'SYN', A: 'ACK', F: 'FIN', R: 'RST', P: 'PSH' };
    const flags = [...'SFRPA'].filter((c) => t.flags.includes(c)).map((c) => names[c]).join(', ');
    const http = t.data.length ? httpLine(t.data) : null;
    const tail = `${t.sport} → ${t.dport} [${flags}] Seq=${t.rseq}${t.flags.includes('A') ? ' Ack=' + t.rack : ''} Win=${t.win} Len=${t.data.length}${t.mss ? ' MSS=' + t.mss : ''}`;
    if (http) return { proto: 'HTTP', src: p.src, dst: p.dst, info: http, more: tail };
    const mqtt = t.data.length && (t.sport === 1883 || t.dport === 1883) && PG.inet ? PG.inet.mqttInfo(t.data) : null;
    if (mqtt) return { proto: 'MQTT', src: p.src, dst: p.dst, info: mqtt, more: tail };
    return { proto: 'TCP', src: p.src, dst: p.dst, info: t.refused ? tail + ' (nothing listens on that port)' : tail };
  }
  return { proto: 'IP', src: p.src, dst: p.dst, info: p.proto };
}

PG.ip = { Stack, Conn, Listener, DhcpServer, DhcpClient, Bytes, describe, ipNum, ipStr, isIp, sameNet, netBroadcast, toBytes, toText, ANY, LIMITED, TCP_MSS, TCP_WND, TCP_SND_BUF };
})(globalThis.PG = globalThis.PG || {});

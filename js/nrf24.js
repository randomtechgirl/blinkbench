// nrf24.js
// The nRF24L01+ on the air of radio.js: the transceiver of one module, as far as other
// radios can tell. No DOM in here and nothing of the sketch runtime: the RF24 library in
// runtime.js sets the registers and hands over packets, sim.js says where the module is.
//
//   Nrf24    one transceiver: a frequency, a data rate, a transmit power, an address to
//            send to, six addresses to listen on, three packets of receive queue
//
// What is simulated packet by packet (Enhanced ShockBurst): a packet with its address and
// up to 32 bytes, the acknowledgement the receiver sends 130 µs later, and the repeats of
// a packet that was not acknowledged, each one a transmission of its own with its length
// in the air. Channel n is 2400 + n MHz; a signal is 1 MHz wide, 2 MHz at 2 Mbit/s.
// Transmit power, sensitivity and the signal-to-interference ratio a packet needs are the
// figures of the data sheet. The air says how strong a packet arrives and what else was
// sent at the same time, WiFi included.
//
// What is not: the SPI bytes, acknowledgement payloads, addresses shorter than five
// bytes, the checksum (a damaged packet is simply lost), and the time the chip takes to
// change between sending and listening beyond those 130 µs.

(function (PG) {
'use strict';

const SYS = 'nrf24';          // what the air knows these radios and their transmissions by

// The air data rates, in the order of RF24_1MBPS, RF24_2MBPS, RF24_250KBPS:
//   bw    MHz a signal is wide
//   sens  sensitivity in dBm: at this level one bit in a thousand is wrong
//   ci    dB the signal has to be above another sender on the same frequency
const RATES = [
  { name: '1 Mbit/s', mbps: 1, bw: 1, sens: -85, ci: 9 },
  { name: '2 Mbit/s', mbps: 2, bw: 2, sens: -82, ci: 7 },
  { name: '250 kbit/s', mbps: 0.25, bw: 1, sens: -94, ci: 12 },
];
const PA_DBM = [-18, -12, -6, 0];       // RF24_PA_MIN, LOW, HIGH, MAX
const PA_NAME = ['MIN', 'LOW', 'HIGH', 'MAX'];
const GAIN_DBI = -2;          // the antenna printed on the module
const RPD_DBM = -64;          // from this level on the chip reports a carrier
const SETTLE_US = 130;        // from the end of a packet to the start of its acknowledgement
const FIFO = 3;               // received packets the chip holds

// Bits of a packet in the air: preamble, five address bytes, nine control bits, the
// payload, two bytes of checksum.
const packetBits = (bytes) => 8 + 40 + 9 + 8 * bytes + 16;
const airtime = (rate, bytes) => Math.ceil(packetBits(bytes) / rate.mbps);

// The chance that a packet of so many bits is lost, when it arrives `margin` dB above the
// sensitivity. There one bit in a thousand is wrong; the errors grow tenfold with every
// 2 dB less.
const lossChance = (margin, bits) => 1 - Math.exp(-bits * 1e-3 * Math.pow(10, -margin / 2));

// Why a packet found no taker, from the furthest miss to the nearest.
const MISS = ['none', 'deaf', 'channel', 'rate', 'range', 'noise', 'address', 'size', 'full', 'noack'];

const ORIGIN = () => ({ x: 0, y: 0 });

// An address as the sketch wrote it: its five bytes are kept as numbers joined by dots.
const addressText = (key) => (key ? key.split('.').map((b) => { const n = Number(b); return n >= 32 && n < 127 ? String.fromCharCode(n) : '\\x' + n.toString(16).padStart(2, '0'); }).join('') : 'none');

class Nrf24 {
  constructor() {
    this.sys = SYS;
    this.air = null;            // the air it is in, while its module is on the bench and reachable
    this.id = '';
    this.label = 'nRF24L01+';
    this.pos = ORIGIN;
    this.gain = GAIN_DBI;
    this.live = () => true;     // replaced by the owner: is the module powered and enabled right now?
    this.onPacket = null;       // (): a packet went into the receive queue
    // the registers
    this.channel = 76;          // 2400 MHz + channel
    this.rate = 0;              // index into RATES
    this.pa = 3;                // index into PA_DBM
    this.size = 32;             // bytes in a packet while the length is fixed
    this.dynamic = false;
    this.autoAck = true;
    this.retries = [5, 15];     // wait (in steps of 250 µs) and count
    this.up = true;
    this.listening = false;
    this.txAddr = null;
    this.pipes = [null, null, null, null, null, null];
    this.rx = [];               // packets waiting to be read: { pipe, bytes, vals | text }
    this.heardLast = [null, null, null, null, null, null];   // the last packet each pipe took, to tell a repeat
    this.listenFrom = 0;        // the stretch of time it last listened for
    this.listenTo = 0;
    this.job = null;            // the packet that is being sent
    this.count = { tx: 0, rx: 0, retries: 0, failed: 0 };
    this.stamp = 0;             // goes up with everything sent or received, for the flash on the bench
  }

  get mhz() { return 2400 + this.channel; }
  get spec() { return RATES[this.rate]; }
  get dbm() { return PA_DBM[this.pa]; }
  // What it listens with: its band, and the level another sender has to stay under.
  tune() { const s = this.spec; return { mhz: this.mhz, bw: s.bw, noise: s.sens - s.ci }; }

  // o: { id, label, pos() }
  join(air, o) {
    if (this.air && this.air !== air) this.leave();
    this.id = o.id; this.label = o.label; this.pos = o.pos;
    this.air = air;
    air.add(this);
  }
  leave() {
    const air = this.air;
    if (!air) return;
    air.remove(this);           // ends with shut()
    this.air = null;
  }
  shut() {
    const job = this.job;
    if (!job) return;
    this.air.cancel(job.timer);
    this.job = null;
    job.done({ ok: false, why: 'deaf', tries: job.tries });
  }

  get ready() { return !!this.air && this.up && this.live(); }

  listen(on) {
    const t = this.air ? this.air.t : 0;
    if (on && !this.listening) this.listenFrom = t;
    if (!on && this.listening) this.listenTo = t;
    this.listening = on;
  }

  // RPD, the one bit the chip has for signal strength: was anything stronger than -64 dBm
  // on this channel while the radio last listened?
  carrier() {
    if (!this.ready) return false;
    const air = this.air;
    return air.strongest(this, this.mhz, this.spec.bw, this.listenFrom, this.listening ? air.t : this.listenTo) >= RPD_DBM;
  }

  /* ---- sending ---- */

  // Sends one packet: { addr, bytes, dynamic, vals | text }. done({ ok, tries, why, at })
  // is called when it is acknowledged, or after the last repeat. Without acknowledgements
  // it goes out once and counts as sent. why: one of MISS, or 'ackweak', 'acknoise',
  // 'ackwait' when the packet arrived but its acknowledgement did not; at: how the radio
  // that came nearest heard it.
  send(pkt, done) {
    if (!this.ready || this.job) { done({ ok: false, why: 'deaf', tries: 0 }); return; }
    pkt.from = this;
    const job = this.job = { pkt, done, tries: 0, why: 'none', at: null, late: false, timer: null };
    this.shoot(job, this.air.t);
  }

  shoot(job, start) {
    const air = this.air, spec = this.spec, pkt = job.pkt;
    const wantAck = this.autoAck;
    job.tries++;
    this.count.tx++;
    this.stamp++;
    air.stats.frames++;
    if (job.tries > 1) { this.count.retries++; air.stats.retries++; }
    const x = air.begin(this, { sys: SYS, mhz: this.mhz, bw: spec.bw, dbm: this.dbm, start, us: airtime(spec, pkt.bytes), rate: this.rate, pkt });
    const entry = air.note({ sys: SYS, t: x.start, kind: 'data', pkt, from: this, to: null, ch: this.channel, mhz: x.mhz, rate: spec.name, dbm: x.dbm,
      len: packetBits(pkt.bytes) >> 3, us: x.end - x.start, retry: job.tries > 1, rssi: null, got: null, acked: wantAck ? null : undefined });
    // from the end of the packet the chip waits this long for the acknowledgement
    const wait = (this.retries[0] + 1) * 250;
    const again = () => {
      job.timer = null;
      if (job.tries > this.retries[1]) { this.finish(job, false); return; }
      this.shoot(job, air.t);
    };
    job.timer = air.at(x.end, () => {
      job.timer = null;
      let taker = null, near = { why: 'none' }, hit = false;
      for (const rx of air.nodes.slice()) {
        if (rx === this || rx.sys !== SYS) continue;
        const r = rx.hear(x, wantAck);
        if (r.hit) hit = true;
        if (r.ok) { if (!taker || r.ack) { taker = rx; near = r; } } else if (!taker && MISS.indexOf(r.why) > MISS.indexOf(near.why)) near = r;
      }
      if (hit) air.stats.collisions++;
      if (entry) { entry.to = near.rx || null; entry.rssi = near.rx ? near.rssi : null; entry.got = !!near.ok; }
      job.why = near.why; job.at = near;
      if (!wantAck) { this.finish(job, true); return; }
      if (!taker || !near.ack) { job.timer = air.at(x.end + wait, again); return; }

      const ackUs = airtime(spec, 0);
      const ack = air.begin(taker, { sys: SYS, mhz: x.mhz, bw: spec.bw, dbm: taker.dbm, start: x.end + SETTLE_US, us: ackUs, rate: this.rate, pkt: null });
      taker.stamp++;
      const note = (r, got) => air.note({ sys: SYS, t: ack.start, kind: 'ack', pkt: null, of: pkt, from: taker, to: this, ch: this.channel, mhz: ack.mhz, rate: spec.name, dbm: ack.dbm,
        len: packetBits(0) >> 3, us: ackUs, retry: false, rssi: r ? r.rssi : null, got, acked: undefined });
      if (ack.end > x.end + wait) {
        // the sender has stopped waiting before the acknowledgement is over
        note(null, false);
        if (entry) entry.acked = false;
        job.late = true;
        job.timer = air.at(x.end + wait, again);
        return;
      }
      job.timer = air.at(ack.end, () => {
        job.timer = null;
        const r = air.receive(ack, this, this.tune());
        const ok = !r.deaf && air.rand() >= lossChance(r.rssi - spec.sens - r.rise, packetBits(0));
        note(r, ok);
        if (entry) entry.acked = ok;
        if (ok) { this.finish(job, true); return; }
        job.why = r.rise > 3 ? 'acknoise' : 'ackweak';
        job.at = { rx: taker, rssi: r.rssi, need: spec.sens, rise: r.rise, by: r.by, metres: air.metres(taker, this) };
        job.timer = air.at(x.end + wait, again);
      });
    });
  }

  finish(job, ok) {
    this.job = null;
    if (!ok) { this.count.failed++; this.air.stats.lost++; }
    // repeats that start while the acknowledgement is still in the air only add to the trouble
    job.done({ ok, tries: job.tries, why: ok ? '' : job.late ? 'ackwait' : job.why, at: job.at });
  }

  /* ---- receiving ---- */

  // Transmission x is over. Does this radio take its packet? Returns { ok, ack } or
  // { ok: false, why } with one of MISS; with rx, rssi, need, rise, by and metres once the
  // radio was tuned to it; hit: another transmission was in the way.
  hear(x, wantAck) {
    if (!this.ready || !this.listening) return { ok: false, why: 'deaf' };
    if (this.mhz !== x.mhz) return { ok: false, why: 'channel' };
    if (this.rate !== x.rate) return { ok: false, why: 'rate' };
    const air = this.air, spec = this.spec, pkt = x.pkt;
    const r = air.receive(x, this, this.tune());
    const at = { rx: this, rssi: r.rssi, need: spec.sens, rise: r.rise, by: r.by, metres: air.metres(x.node, this) };
    if (r.deaf) return { ok: false, why: 'noise', hit: true, ...at };
    if (air.rand() < lossChance(r.rssi - spec.sens - r.rise, packetBits(pkt.bytes))) return { ok: false, why: r.rise > 3 ? 'noise' : 'range', hit: r.rise > 3, ...at };
    const pipe = this.pipes.indexOf(pkt.addr);
    if (pipe < 0) return { ok: false, why: 'address', ...at };
    if (this.dynamic !== pkt.dynamic || (!this.dynamic && this.size !== pkt.bytes)) return { ok: false, why: 'size', ...at };
    // the sender waits for an acknowledgement that this radio is set not to give
    const taken = wantAck && !this.autoAck ? { ok: true, ack: false, why: 'noack', ...at } : { ok: true, ack: wantAck, ...at };
    // a repeat of a packet whose acknowledgement got lost: acknowledge again, do not queue twice
    if (this.heardLast[pipe] === pkt) return taken;
    if (this.rx.length >= FIFO) return { ok: false, why: 'full', ...at };
    this.heardLast[pipe] = pkt;
    this.rx.push({ pipe, bytes: pkt.bytes, vals: pkt.vals ? pkt.vals.slice() : undefined, text: pkt.text });
    this.count.rx++;
    this.stamp++;
    if (this.onPacket) this.onPacket();
    return taken;
  }
}

PG.nrf24 = { SYS, Nrf24, RATES, PA_DBM, PA_NAME, GAIN_DBI, RPD_DBM, FIFO, airtime, packetBits, lossChance, addressText };
})(globalThis.PG = globalThis.PG || {});

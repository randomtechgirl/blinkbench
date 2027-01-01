// wifi.js
// IEEE 802.11 on the air of radio.js: what a WiFi chip does with it.
// No DOM in here, and nothing of the sketch runtime: sim.js builds the devices, runtime.js
// puts the Arduino WiFi library on top, and ip.js carries IP packets over the links.
//
//   Radio    one transceiver: tuned to one channel, waits for a quiet moment, sends a
//            frame, waits for the acknowledgement, tries again
//   ApIf     an access point on a radio: beacons, probe answers, joining, forwarding
//   StaIf    a station on a radio: scanning, joining, watching the beacons
//
// What is simulated frame by frame: beacons, probe requests and responses,
// authentication, association, the four messages of the WPA2 handshake, data frames,
// null frames, deauthentication, the vendor action frames of ESP-NOW, and the
// acknowledgement of every frame that is sent to one receiver. The air says how strong a
// frame arrives and what else was sent at the same time; the data rate follows from the
// signal; a frame is lost with the probability that rate has at that signal. A chip also
// takes a moment to work out each answer, and how long differs from time to time.
//
// What is not: the bits of a frame, the encryption (a wrong password is found by
// comparing a hash), aggregation (A-MPDU), RTS/CTS, channels of 40 MHz and more, power
// save beyond a station being away for a scan, and anything of 802.11ax.

(function (PG) {
'use strict';

/* ------------------------------------------------------------------ */
/* Numbers of the standard                                            */
/* ------------------------------------------------------------------ */

const { hash32 } = PG.radio;

const SYS = 'wifi';           // what the air knows these radios and their transmissions by
// MHz a signal is wide: on 2.4 GHz the 22 MHz of 802.11b, which is why channels 1, 6 and
// 11 are the ones that stay clear of each other; on 5 GHz the 20 MHz the channels are apart.
const bwOf = (band) => (band === 5 ? 20 : 22);

const CHANNELS = {
  2: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13],
  5: [36, 40, 44, 48, 52, 56, 60, 64, 100, 104, 108, 112, 116, 120, 124, 128, 132, 136, 140, 149, 153, 157, 161, 165],
};
const bandOf = (ch) => (ch >= 36 ? 5 : 2);
const mhzOf = (ch) => (ch >= 36 ? 5000 + 5 * ch : ch === 14 ? 2484 : 2407 + 5 * ch);

// The data rates of 802.11b/g/n with one antenna and 20 MHz: [name, Mbit/s, kind,
// sensitivity in dBm, transmit power in dBm]. Sensitivity and power are the figures of the
// ESP32 data sheet: a faster rate needs a stronger signal and is sent with less power.
const RATES = [
  ['1 Mbit/s', 1, 'dsss', -97, 19.5], ['2 Mbit/s', 2, 'dsss', -95, 19.5], ['5.5 Mbit/s', 5.5, 'dsss', -92, 19.5],
  ['6 Mbit/s', 6, 'ofdm', -92, 18], ['MCS0', 6.5, 'ht', -91, 18], ['9 Mbit/s', 9, 'ofdm', -90, 18],
  ['11 Mbit/s', 11, 'dsss', -88, 19.5], ['12 Mbit/s', 12, 'ofdm', -88, 18], ['MCS1', 13, 'ht', -87, 18],
  ['18 Mbit/s', 18, 'ofdm', -86, 18], ['MCS2', 19.5, 'ht', -85, 18], ['24 Mbit/s', 24, 'ofdm', -83, 17],
  ['MCS3', 26, 'ht', -82, 17], ['36 Mbit/s', 36, 'ofdm', -79, 17], ['MCS4', 39, 'ht', -78, 16],
  ['48 Mbit/s', 48, 'ofdm', -74, 16], ['MCS5', 52, 'ht', -74, 15], ['54 Mbit/s', 54, 'ofdm', -72, 16],
  ['MCS6', 58.5, 'ht', -72, 14], ['MCS7', 65, 'ht', -70, 14],
].map(([name, mbps, kind, sens, dbm], i) => ({ i, name, mbps, kind, sens, dbm }));
const RATE_1M = RATES[0], RATE_6M = RATES[3];
const basicRate = (band) => (band === 5 ? RATE_6M : RATE_1M);

// A data sheet measures the sensitivity over a cable in a shielded box, where the receiver
// hears nothing but the thermal noise of its bandwidth and its own amplifier. On a bench
// in a building the 2.4 and 5 GHz bands are never that quiet, and the board's own
// electronics sit next to its antenna: the floor is a few dB higher, and every rate needs
// that much more signal than its data sheet figure.
const QUIET_DBM = -95;        // the floor the sensitivities were measured on
const NOISE_DBM = -90;        // what a receiver hears here when nobody sends
const snrFor = (rate) => rate.sens - QUIET_DBM;      // dB over the noise a rate needs for its data sheet loss
const RATE_MARGIN = 5;        // dB a chip wants on top of that before it picks a rate
const CCA_DBM = -82;          // a WiFi signal this strong makes the channel count as busy
const ED_DBM = -62;           // and anything else in the band from here on
const ccaLimit = (x) => (x.sys === SYS ? CCA_DBM : ED_DBM);
const RETRY_LIMIT = 7;        // transmissions of one frame before the chip gives up
const QUEUE_LIMIT = 32;       // frames a chip holds for sending
const BEACON_US = 102400;     // 100 time units of 1024 µs
const DWELL_US = 120000;      // how long a scan listens on one channel
const WAKE_US = [5000, 40000];        // a radio that was idle needs this long before a scan begins
const HOP_US = [2000, 5000];  // and this long on a new channel before it asks
const KEY_TRIES = 3;          // how often an access point sends a message of the handshake
const WEAK_DBM = -85;         // below this a failed handshake says nothing about the password
const BEACON_LOSS_US = 6e6;   // a station gives up on its access point after this long without a beacon
const STA_IDLE_US = 300e6;    // an access point forgets a station it has not heard for this long
const KEEPALIVE_US = 10e6;

// How long a frame is in the air, in microseconds.
function airtime(rate, bytes) {
  const bits = 8 * bytes;
  if (rate.kind === 'dsss') return 192 + Math.ceil(bits / rate.mbps);
  return (rate.kind === 'ht' ? 36 : 20) + 4 * Math.ceil((22 + bits) / (rate.mbps * 4));
}

// The gaps of the channel access rules: [SIFS, slot, smallest contention window]
const timing = (band, rate) => (band === 5 ? [16, 9, 15] : rate.kind === 'dsss' ? [10, 20, 31] : [10, 9, 15]);

// The rate an acknowledgement comes back at: the highest basic rate not above the frame's.
function ackRate(band, rate) {
  if (rate.kind === 'dsss') return RATE_1M;
  return rate.mbps >= 24 ? RATES[11] : rate.mbps >= 12 ? RATES[7] : RATE_6M;
}

// The chance that a frame of this length is lost, when it arrives `margin` dB above what
// its rate needs. A data sheet gives the sensitivity as the level at which one frame of
// 1000 bytes in ten is lost; from there the errors grow tenfold with every 1.5 dB less,
// so two or three dB decide between nearly all frames and nearly none. The preamble has
// to be found as well, which is why a short frame counts as a little longer than it is.
// That the edge of the range is wide all the same comes from the fading in radio.js: the
// level of a far link moves by more dB than that within a second.
const PREAMBLE_BYTES = 24;
function lossChance(margin, bytes) {
  return 1 - Math.exp(-0.105 * Math.pow(10, -margin / 1.5) * (Math.max(bytes, 14) + PREAMBLE_BYTES) / 1000);
}

// A time between two limits, in microseconds: how long a chip takes for something.
const between = (air, lo, hi) => lo + air.rand() * (hi - lo);

const BROADCAST = 'FF:FF:FF:FF:FF:FF';
const isGroup = (mac) => (parseInt(mac.slice(0, 2), 16) & 1) === 1;
function macAdd(mac, n) {
  const v = BigInt('0x' + mac.replace(/:/g, '')) + BigInt(n);
  return v.toString(16).toUpperCase().padStart(12, '0').replace(/(..)(?=.)/g, '$1:');
}

// wifi_err_reason_t, the numbers a sketch sees in a disconnect event
const REASON = {
  AUTH_EXPIRE: 2, AUTH_LEAVE: 3, ASSOC_EXPIRE: 4, ASSOC_TOOMANY: 5, NOT_AUTHED: 6, NOT_ASSOCED: 7, ASSOC_LEAVE: 8,
  HANDSHAKE_4WAY_TIMEOUT: 15, BEACON_TIMEOUT: 200, NO_AP_FOUND: 201, AUTH_FAIL: 202, ASSOC_FAIL: 203, HANDSHAKE_TIMEOUT: 204,
};
const REASON_TEXT = {
  2: 'the access point did not answer the authentication', 3: 'the access point is leaving', 4: 'the access point dropped the station after a long silence',
  5: 'the access point has no room for another station', 6: 'the access point does not know this station', 7: 'the access point does not know this station',
  8: 'the station left', 15: 'the handshake failed: wrong password', 200: 'the beacons of the access point stopped arriving',
  201: 'no access point with that name was found', 202: 'the password was refused', 203: 'the access point refused the association', 204: 'the handshake timed out',
};

/* ------------------------------------------------------------------ */
/* A radio                                                            */
/* ------------------------------------------------------------------ */

// frame: { kind, ra, ta, bssid, len, ... }. kind is one of beacon, probe-req, probe-resp,
// auth, assoc-req, assoc-resp, deauth, disassoc, data, null, action. len is the number of
// bytes in the air, header and checksum included.
class Radio {
  // o: { id, label, pos(), bands, gain, maxDbm }
  constructor(air, o) {
    this.air = air;
    this.sys = SYS;
    this.id = o.id;
    this.label = o.label || o.id;
    this.pos = o.pos;
    this.bands = o.bands || [2];
    this.gain = o.gain || 0;
    this.maxDbm = o.maxDbm === undefined ? 19.5 : o.maxDbm;
    this.dbm = this.maxDbm;        // the limit a sketch has set with WiFi.setTxPower()
    this.on = false;
    this.band = 2;
    this.ch = 1;
    this.ifs = [];                 // the stations and access points that share this radio
    this.queue = [];
    this.cur = null;
    this.timer = null;
    this.seq = 0;
    this.peers = new Map();        // address -> { rssi, t, seq } of what was last heard from it
    this.sniff = null;             // called with every frame this radio could decode
    this.count = { tx: 0, rx: 0, retries: 0, failed: 0 };
    this.stamp = 0;                // goes up with every frame sent, for the flash on the bench
    air.add(this);
  }

  label2(mac) { const i = this.ifs.find((x) => x.mac === mac); return i ? i.name : this.label; }

  setOn(on) {
    if (this.on === on) return;
    this.on = on;
    if (!on) this.shut();
  }

  shut() {
    this.air.cancel(this.timer);
    this.timer = null;
    const all = this.cur ? [this.cur, ...this.queue] : this.queue;
    this.cur = null;
    this.queue = [];
    for (const f of all) if (f.done) f.done(false, 0);
  }

  tune(ch) {
    if (this.ch === ch && this.band === bandOf(ch)) return;
    this.ch = ch;
    this.band = bandOf(ch);
  }

  // Until when this radio hears its channel as busy, looking at time t.
  busyUntil(t, strictlyBefore) { return this.air.busyUntil(this, t, mhzOf(this.ch), bwOf(this.band), ccaLimit, strictlyBefore); }

  // Does this radio get the frame of transmission x? Returns { ok, rssi, hit } with hit:
  // another transmission was in the way.
  hears(x) {
    if (!this.on || this.band !== x.band || this.ch !== x.ch) return { ok: false, rssi: null };
    const air = this.air;
    const r = air.receive(x, this, { mhz: x.mhz, bw: x.bw, noise: NOISE_DBM });
    if (r.deaf) return { ok: false, rssi: r.rssi, hit: true };
    const ok = air.rand() >= lossChance(r.sinr - snrFor(x.rate), x.bytes);
    return { ok, rssi: r.rssi, hit: !ok && r.rise > 3 };
  }

  // The transmit power for a rate, in dBm.
  power(rate) { return Math.min(this.dbm, rate.dbm + (this.maxDbm - 19.5)); }

  // Notes what was heard from an address; returns the running average.
  heard(mac, rssi) {
    let p = this.peers.get(mac);
    if (!p) { p = { rssi, t: 0, seq: -1 }; this.peers.set(mac, p); }
    p.rssi += (rssi - p.rssi) * (this.air.t - p.t > 2e6 ? 1 : 0.25);
    p.t = this.air.t;
    return p;
  }

  // The fastest rate that should get through to `mac`, going by how well it is heard.
  // Every second failed attempt takes two steps down, and the last ones use the slowest.
  pickRate(frame) {
    const base = basicRate(this.band);
    if (frame.kind !== 'data' || isGroup(frame.ra)) return frame.rate || base;
    const p = this.peers.get(frame.ra);
    if (!p) return base;
    const tries = frame.tries || 0;
    if (tries >= RETRY_LIMIT - 2) return base;
    let best = base;
    for (const r of RATES) {
      if (this.band === 5 && r.kind === 'dsss') continue;
      if (snrFor(r) + RATE_MARGIN <= p.rssi - NOISE_DBM && r.mbps > best.mbps) best = r;
    }
    let i = best.i - 2 * (tries >> 1);
    while (i > base.i && this.band === 5 && RATES[i].kind === 'dsss') i--;
    return RATES[Math.max(base.i, i)];
  }

  // Queues a frame. done(ok, tries) is called when it is out (and, for a frame to one
  // receiver, acknowledged) or given up. False when the queue is full.
  send(frame, done) {
    if (!this.on) { if (done) done(false, 0); return false; }
    if (this.queue.length >= QUEUE_LIMIT) { if (done) done(false, 0); return false; }
    frame.done = done || null;
    frame.tries = 0;
    frame.seq = this.seq = (this.seq + 1) & 4095;
    this.queue.push(frame);
    if (!this.cur) this.next();
    return true;
  }

  next() {
    this.cur = this.queue.shift() || null;
    if (!this.cur) return;
    this.cw = null;
    this.slots = null;
    this.contend(true);
  }

  // Waits for the channel to be quiet for a moment, then a random number of slots more.
  contend(fresh) {
    const air = this.air, f = this.cur;
    const rate = this.pickRate(f);
    const [sifs, slot, cwMin] = timing(this.band, rate);
    if (this.cw === null) this.cw = cwMin;
    const now = air.t;
    const free = this.busyUntil(now);
    if (this.slots === null) this.slots = (free > now || f.tries > 0 || !fresh || this.backoff) ? Math.floor(air.rand() * (this.cw + 1)) : 0;
    this.backoff = false;
    const count = Math.max(now, free) + sifs + 2 * slot;       // from here the slots count down
    const start = count + this.slots * slot;
    this.timer = air.at(start, () => {
      this.timer = null;
      if (!this.cur || !this.on) return;
      // somebody else began first: keep the slots that were left and wait again
      const busy = this.busyUntil(air.t, true);
      if (busy > air.t) {
        const other = air.sending.reduce((m, x) => (x.node !== this && x.start < air.t && x.end > air.t ? Math.min(m, x.start) : m), air.t);
        this.slots = Math.max(0, this.slots - Math.max(0, Math.floor((other - count) / slot)));
        this.contend(false);
        return;
      }
      this.fire(rate, sifs, slot);
    });
  }

  fire(rate, sifs, slot) {
    const air = this.air, f = this.cur;
    f.tries++;
    f.ta = f.ta || (this.ifs.find((i) => i.enabled) || this.ifs[0]).mac;
    this.count.tx++;
    if (f.kind !== 'beacon') this.stamp++;
    if (f.tries > 1) { this.count.retries++; air.stats.retries++; }
    const x = air.begin(this, { sys: SYS, mhz: mhzOf(this.ch), bw: bwOf(this.band), dbm: this.power(rate), start: air.t, us: airtime(rate, f.len), frame: f, rate, bytes: f.len, ch: this.ch, band: this.band });
    const unicast = !isGroup(f.ra);
    const entry = air.note({ sys: SYS, t: x.start, kind: f.kind, frame: f, from: this, ch: x.ch, band: x.band, rate: rate.name, dbm: x.dbm, len: f.len, us: x.end - x.start, retry: f.tries > 1, rssi: null, got: null, acked: null, to: null });
    air.stats.frames++;
    this.timer = air.at(x.end, () => {
      this.timer = null;
      let taker = null, takerRssi = null, hit = false;
      for (const rx of air.nodes) {
        if (rx === this || rx.sys !== SYS) continue;
        const r = rx.hears(x);
        const owner = unicast && rx.on && rx.ifs.some((i) => i.enabled && i.mac === f.ra);
        if (owner && entry) { entry.rssi = r.rssi; entry.got = r.ok; entry.to = rx; }
        if (r.hit) hit = true;
        if (!r.ok) continue;
        if (rx.take(f, r.rssi, x)) { taker = rx; takerRssi = r.rssi; }
      }
      if (hit) air.stats.collisions++;
      if (!unicast) { this.finish(true); return; }
      const ar = ackRate(this.band, rate);
      const ackEnd = x.end + sifs + airtime(ar, 14);
      if (!taker) {
        // nothing comes back: the sender notices when the acknowledgement is overdue
        this.timer = air.at(ackEnd + slot, () => { this.timer = null; this.missed(); });
        return;
      }
      const ack = air.begin(taker, { sys: SYS, mhz: x.mhz, bw: x.bw, dbm: taker.power(ar), start: x.end + sifs, us: airtime(ar, 14), frame: { kind: 'ack', ra: f.ta, len: 14 }, rate: ar, bytes: 14, ch: x.ch, band: x.band });
      this.timer = air.at(ack.end, () => {
        this.timer = null;
        const r = this.hears(ack);
        air.note({ sys: SYS, t: ack.start, kind: 'ack', frame: ack.frame, from: taker, to: this, ch: ack.ch, band: ack.band, rate: ar.name, dbm: ack.dbm, len: 14, us: ack.end - ack.start, retry: false, rssi: r.rssi, got: r.ok, acked: null, of: f });
        if (entry) entry.acked = r.ok;
        if (r.ok) { this.heard(f.ra, r.rssi); this.finish(true); } else this.missed();
        void takerRssi;
      });
    });
  }

  // No acknowledgement came.
  missed() {
    const f = this.cur;
    if (!f) return;
    if (f.tries >= (f.limit || RETRY_LIMIT)) { this.air.stats.lost++; this.finish(false); return; }
    f.retry = true;
    this.cw = Math.min(this.cw * 2 + 1, 1023);
    this.slots = null;
    this.contend(false);
  }

  finish(ok) {
    const f = this.cur;
    this.cur = null;
    this.backoff = true;
    if (!ok) this.count.failed++;
    if (f && f.done) f.done(ok, f.tries);
    if (!this.cur) this.next();
  }

  // A frame has arrived whole. True when it was for this radio alone, which is what makes
  // the chip answer with an acknowledgement.
  take(f, rssi, x) {
    this.count.rx++;
    const p = this.heard(f.ta, rssi);
    const group = isGroup(f.ra);
    let mine = false, fresh = true;
    if (!group) {
      mine = this.ifs.some((i) => i.enabled && i.mac === f.ra);
      // a repeat of a frame whose acknowledgement got lost: acknowledge again, do not use twice
      if (mine) { if (f.retry && p.seq === f.seq) fresh = false; p.seq = f.seq; }
    }
    if (this.sniff) this.sniff(f, rssi, x);
    if (fresh) for (const i of this.ifs.slice()) if (i.enabled && (group || i.mac === f.ra)) i.rx(f, rssi);
    return mine;
  }
}

/* ------------------------------------------------------------------ */
/* What both kinds of interface share                                 */
/* ------------------------------------------------------------------ */

const HDR = 28;               // header and checksum of a management or data frame
const LLC = 8;                // in front of an IP or ARP packet inside a data frame
const CCMP = 16;              // what WPA2 adds to a protected frame
const pmkOf = (ssid, pass) => hash32(ssid + '\u0000' + pass);

class MacIf {
  constructor(radio, mac, name) {
    this.radio = radio;
    this.air = radio.air;
    this.mac = mac;
    this.name = name;
    this.enabled = true;        // false: the chip does not use this interface right now
    this.input = null;          // (src, dst, proto, packet): a packet for the host behind this interface
    this.onAction = null;       // (frame, rssi): a vendor action frame (ESP-NOW)
    this.lag = [1000, 6000];    // µs the chip takes to work out an answer: least and most
    radio.ifs.push(this);
  }
  // Runs fn once the chip has worked out its next step; `times` as long for the harder ones.
  think(fn, times = 1) { return this.air.after(times * between(this.air, this.lag[0], this.lag[1]), fn); }
  detach() { const i = this.radio.ifs.indexOf(this); if (i >= 0) this.radio.ifs.splice(i, 1); }
  tx(frame, done) { frame.ta = this.mac; return this.radio.send(frame, done); }
}

/* ------------------------------------------------------------------ */
/* An access point                                                    */
/* ------------------------------------------------------------------ */

class ApIf extends MacIf {
  constructor(radio, mac, name) {
    super(radio, mac, name);
    this.kind = 'ap';
    this.up = false;
    this.ssid = '';
    this.pass = '';
    this.hidden = false;
    this.max = 4;
    this.stations = new Map();   // address -> { state, aid, since, last, away, held, tries, timer }
    this.onStation = null;       // (mac, joined, station)
    this.bridge = null;          // (dst, src, proto, packet, from): a frame for somebody who is not a station here
    this.beaconTimer = null;
    this.idleTimer = null;
    this.beacons = 0;
  }

  get secure() { return this.pass !== ''; }
  count() { let n = 0; for (const s of this.stations.values()) if (s.state === 'ok') n++; return n; }

  start(o) {
    const had = this.up;
    this.ssid = o.ssid; this.pass = o.pass || ''; this.hidden = !!o.hidden; this.max = o.max || 4;
    this.up = true;
    if (had) return;
    const tick = () => {
      this.beaconTimer = this.air.after(BEACON_US, tick);
      if (!this.radio.on || this.radio.away) return;
      this.beacons++;
      this.tx({ kind: 'beacon', ra: BROADCAST, bssid: this.mac, ssid: this.hidden ? '' : this.ssid, ch: this.radio.ch, secure: this.secure, len: HDR + 12 + 2 + (this.hidden ? 0 : this.ssid.length) + 14 + 6 + (this.secure ? 22 : 0) + 28 });
    };
    this.beaconTimer = this.air.after(Math.floor(this.air.rand() * BEACON_US), tick);
    const idle = () => {
      this.idleTimer = this.air.after(10e6, idle);
      for (const [mac, s] of this.stations) if (this.air.t - s.last > STA_IDLE_US) this.kick(mac, REASON.ASSOC_EXPIRE);
    };
    this.idleTimer = this.air.after(10e6, idle);
  }

  // silent: without telling the stations, as when the power goes
  stop(silent) {
    if (!this.up) return;
    if (this.stations.size && !silent) this.tx({ kind: 'deauth', ra: BROADCAST, bssid: this.mac, reason: REASON.AUTH_LEAVE, len: HDR + 2 });
    for (const mac of [...this.stations.keys()]) this.drop(mac);
    this.air.cancel(this.beaconTimer);
    this.air.cancel(this.idleTimer);
    this.up = false;
  }

  drop(mac) {
    const s = this.stations.get(mac);
    if (!s) return;
    this.air.cancel(s.timer);
    this.stations.delete(mac);
    if (s.state === 'ok' && this.onStation) this.onStation(mac, false, s);
  }

  kick(mac, reason) {
    if (!this.stations.has(mac)) return;
    this.tx({ kind: 'deauth', ra: mac, bssid: this.mac, reason, len: HDR + 2, limit: 3 });
    this.drop(mac);
  }

  join(mac, s) {
    s.state = 'ok';
    s.since = this.air.t;
    this.air.cancel(s.timer);
    if (this.onStation) this.onStation(mac, true, s);
  }

  rx(f, rssi) {
    if (!this.up) return;
    const mac = f.ta;
    const s = this.stations.get(mac);
    if (s) { s.last = this.air.t; s.rssi = rssi; }
    switch (f.kind) {
      case 'probe-req':
        if (f.ssid === this.ssid || (f.ssid === '' && !this.hidden)) {
          this.think(() => {
            if (!this.up) return;
            this.tx({ kind: 'probe-resp', ra: mac, bssid: this.mac, ssid: this.ssid, ch: this.radio.ch, secure: this.secure, limit: 4, len: HDR + 12 + 2 + this.ssid.length + 14 + 6 + (this.secure ? 22 : 0) + 28 });
          });
        }
        break;
      case 'auth': {
        if (f.bssid !== this.mac || f.step !== 1) break;
        if (s) this.drop(mac);
        const fresh = { state: 'auth', aid: 0, since: this.air.t, last: this.air.t, rssi, away: false, held: [], tries: 0, timer: null };
        this.stations.set(mac, fresh);
        this.think(() => { if (this.stations.get(mac) === fresh) this.tx({ kind: 'auth', ra: mac, bssid: this.mac, step: 2, status: 0, len: HDR + 6 }); });
        break;
      }
      case 'assoc-req': {
        if (f.bssid !== this.mac) break;
        if (!s) { this.tx({ kind: 'deauth', ra: mac, bssid: this.mac, reason: REASON.NOT_AUTHED, len: HDR + 2, limit: 3 }); break; }
        this.think(() => { if (this.stations.get(mac) === s) this.admit(mac, s, f); });
        break;
      }
      case 'data':
      case 'null': {
        if (f.bssid !== this.mac) break;
        if (!s || s.state === 'auth') {
          // a station that thinks it is still joined, after this access point restarted
          this.tx({ kind: 'deauth', ra: mac, bssid: this.mac, reason: REASON.NOT_ASSOCED, len: HDR + 2, limit: 3 });
          break;
        }
        if (f.away !== undefined && f.away !== s.away) {
          s.away = f.away;
          if (!s.away) for (const h of s.held.splice(0)) this.radio.send(h, h.done);
        }
        if (f.kind === 'null') break;
        if (f.proto === 'eapol') {
          if (s.state !== 'assoc') break;
          if (f.pkt.msg === 2) {
            if (f.pkt.mic !== hash32(pmkOf(this.ssid, this.pass) + ':' + s.anonce + ':' + f.pkt.nonce)) { s.badKey = true; break; }
            // the key fits: the third message, repeated like the first until the fourth comes
            this.air.cancel(s.timer);
            s.tries = 0;
            const third = () => {
              if (s.tries++ >= KEY_TRIES) { this.kick(mac, REASON.HANDSHAKE_4WAY_TIMEOUT); return; }
              this.data(mac, this.mac, 'eapol', { msg: 3, nonce: s.anonce, len: 151 });
              s.timer = this.air.after(1e6, third);
            };
            s.timer = this.think(third, 2);
          } else if (f.pkt.msg === 4) this.join(mac, s);
          break;
        }
        if (s.state !== 'ok') break;
        this.forward(f.da, f.sa, f.proto, f.pkt, mac);
        break;
      }
      case 'deauth':
      case 'disassoc':
        if (f.bssid === this.mac) this.drop(mac);
        break;
      case 'action':
        if (this.onAction) this.onAction(f, rssi);
        break;
      default:
    }
  }

  // Answers an association request of a station that has authenticated.
  admit(mac, s, f) {
    if (f.ssid !== this.ssid) { this.tx({ kind: 'assoc-resp', ra: mac, bssid: this.mac, status: 1, aid: 0, len: HDR + 6 + 30 }); this.drop(mac); return; }
    if (this.count() >= this.max) { this.tx({ kind: 'assoc-resp', ra: mac, bssid: this.mac, status: 17, aid: 0, len: HDR + 6 + 30 }); this.drop(mac); return; }
    const used = new Set([...this.stations.values()].map((x) => x.aid));
    let aid = 1;
    while (used.has(aid)) aid++;
    s.aid = aid;
    s.state = 'assoc';
    if (!this.secure) { this.tx({ kind: 'assoc-resp', ra: mac, bssid: this.mac, status: 0, aid, len: HDR + 6 + 30 }); this.join(mac, s); return; }
    // WPA2: the access point opens the handshake and repeats its first message for a while
    s.anonce = Math.floor(this.air.rand() * 0xffffffff);
    s.tries = 0;
    const first = () => {
      if (s.tries++ >= KEY_TRIES) { this.kick(mac, REASON.HANDSHAKE_4WAY_TIMEOUT); return; }
      this.data(mac, this.mac, 'eapol', { msg: 1, nonce: s.anonce, len: 95 });
      s.timer = this.air.after(1e6, first);
    };
    this.air.cancel(s.timer);
    s.timer = null;
    this.tx({ kind: 'assoc-resp', ra: mac, bssid: this.mac, status: 0, aid, len: HDR + 6 + 30 }, () => {
      if (this.stations.get(mac) === s && s.state === 'assoc' && !s.timer) s.timer = this.think(first, 2);
    });
  }

  // A frame from a station: to the host behind the access point, to another station, or both.
  forward(dst, src, proto, pkt, from) {
    if (isGroup(dst)) {
      this.data(dst, src, proto, pkt);
      if (this.input) this.input(src, dst, proto, pkt);
      if (this.bridge) this.bridge(dst, src, proto, pkt, this);
    } else if (dst === this.mac) {
      if (this.input) this.input(src, dst, proto, pkt);
    } else if (this.stations.has(dst)) this.data(dst, src, proto, pkt);
    else if (this.bridge) this.bridge(dst, src, proto, pkt, this);
    void from;
  }

  // Sends a packet down to one station, or to all of them.
  data(dst, src, proto, pkt, done) {
    if (!this.up) { if (done) done(false); return false; }
    const secure = this.secure && proto !== 'eapol';
    const f = { kind: 'data', ra: dst, bssid: this.mac, da: dst, sa: src, fromDS: true, proto, pkt, secure, len: HDR + 2 + LLC + pkt.len + (secure ? CCMP : 0) };
    if (isGroup(dst)) { if (!this.count() && proto !== 'eapol') { if (done) done(true); return true; } return this.tx(f, done); }
    const s = this.stations.get(dst);
    if (!s || (s.state !== 'ok' && proto !== 'eapol')) { if (done) done(false); return false; }
    // a station that is away on another channel gets its frames when it is back
    if (s.away) { if (s.held.length < 8) { f.ta = this.mac; f.done = done || null; s.held.push(f); return true; } if (done) done(false); return false; }
    return this.tx(f, done);
  }

  // The same call the host uses on a station interface.
  l2send(dst, proto, pkt, done) { return this.data(dst, this.mac, proto, pkt, done); }
}

/* ------------------------------------------------------------------ */
/* A station                                                          */
/* ------------------------------------------------------------------ */

class StaIf extends MacIf {
  constructor(radio, mac, name) {
    super(radio, mac, name);
    this.kind = 'sta';
    this.state = 'idle';        // idle | scan | auth | assoc | key | run
    this.ssid = '';
    this.pass = '';
    this.want = null;           // { ssid, pass, bssid, channel } while the station should be joined
    this.ap = null;             // the access point it is joined to, or joining: { bssid, ssid, ch, secure, rssi }
    this.rssi = 0;              // running average over the beacons
    this.lastBeacon = 0;
    this.seen = new Map();      // what the scan that is running has found: bssid -> entry
    this.scanJob = null;
    this.timer = null;
    this.watch = null;
    this.onLink = null;         // (up, reason): the link came up or went down
    this.onScan = null;         // (list): a scan asked for with scan() is over
    this.onEvent = null;        // (name, info): for the log and for WiFi.onEvent()
    this.failures = 0;
    this.authTries = 0;
    this.away = false;
    this.keyed = false;         // the access point has acknowledged this station's answer in the handshake
  }

  /* ---- scanning ---- */

  // Listens on one channel after the other. o: { ssid, channels, dwell, first }
  // first: stop at the first channel on which the wanted network answers.
  sweep(o, done) {
    const air = this.air, radio = this.radio;
    const home = radio.ch;
    const linked = this.state === 'run';
    const found = this.seen = new Map();
    const job = this.scanJob = { stop: false, home };
    let i = 0;
    const leave = (list) => {
      if (this.scanJob === job) this.scanJob = null;
      radio.away = false;
      radio.tune(home);
      if (linked && this.state === 'run') this.doze(false);
      done(list);
    };
    const step = () => {
      if (job.stop) return;
      const hit = o.first ? [...found.values()].filter((e) => e.ssid === o.ssid) : [];
      if (i >= o.channels.length || hit.length) { leave([...found.values()]); return; }
      radio.tune(o.channels[i++]);
      this.timer = air.after(between(air, HOP_US[0], HOP_US[1]), () => {
        if (job.stop) return;
        this.tx({ kind: 'probe-req', ra: BROADCAST, bssid: BROADCAST, ssid: o.ssid || '', len: HDR + 2 + (o.ssid || '').length + 14 + 28 });
        this.timer = air.after(o.dwell || DWELL_US, step);
      });
    };
    radio.away = true;
    if (linked) { this.doze(true); this.timer = air.after(3000, step); } else this.timer = air.after(between(air, WAKE_US[0], WAKE_US[1]), step);
  }

  // Tells the access point that this station is off the channel for a while.
  doze(away) {
    this.away = away;
    if (this.ap) this.tx({ kind: 'null', ra: this.ap.bssid, bssid: this.ap.bssid, away, len: HDR, limit: 3 });
  }

  noteAp(f, rssi) {
    if (!this.scanJob || f.ch !== this.radio.ch) return;
    const e = this.seen.get(f.bssid);
    // the name of a hidden network is in its probe response only
    if (e) { e.rssi = Math.max(e.rssi, rssi); if (f.ssid) e.ssid = f.ssid; } else this.seen.set(f.bssid, { bssid: f.bssid, ssid: f.ssid, ch: f.ch, band: bandOf(f.ch), secure: f.secure, rssi });
  }

  // A scan a sketch asked for.
  scan(channels, done) {
    if (this.scanJob || (this.state !== 'idle' && this.state !== 'run')) return false;
    if (this.state === 'idle') { this.air.cancel(this.timer); this.state = 'scan'; }
    this.sweep({ channels }, (list) => {
      if (this.state === 'scan') { this.state = 'idle'; if (this.want) this.retry(1e6); }
      done(list.sort((a, b) => b.rssi - a.rssi));
    });
    return true;
  }

  /* ---- joining ---- */

  // o: { ssid, pass, channel, bssid, channels }
  connect(o) {
    this.leave(REASON.ASSOC_LEAVE, true);
    this.want = o;
    this.ssid = o.ssid;
    this.pass = o.pass || '';
    this.failures = 0;
    this.search();
  }

  search() {
    const o = this.want;
    if (!o || !this.radio.on) return;
    this.cancel();
    this.state = 'scan';
    // the channel the sketch named first, then all the others
    const list = o.channel && o.channels.includes(o.channel) ? [o.channel, ...o.channels.filter((c) => c !== o.channel)] : o.channels;
    this.sweep({ ssid: o.ssid, channels: list, first: true }, (found) => {
      let fit = found.filter((e) => e.ssid === o.ssid && (!o.bssid || e.bssid === o.bssid));
      const named = fit.length;
      // a station with a password does not join an open network, and the other way round
      fit = fit.filter((e) => e.secure === (this.pass !== ''));
      if (!fit.length) { this.mismatch = named ? (this.pass ? 'open' : 'secure') : null; this.lost(REASON.NO_AP_FOUND); return; }
      this.mismatch = null;
      fit.sort((a, b) => b.rssi - a.rssi);
      this.ap = { ...fit[0] };
      this.radio.tune(this.ap.ch);
      this.authTries = 0;
      this.state = 'auth';
      this.timer = this.think(() => this.auth(), 3);
    });
  }

  auth() {
    this.state = 'auth';
    if (this.authTries++ >= 3) { this.lost(REASON.AUTH_EXPIRE); return; }
    this.tx({ kind: 'auth', ra: this.ap.bssid, bssid: this.ap.bssid, step: 1, len: HDR + 6 });
    this.timer = this.air.after(300000, () => this.auth());
  }

  cancel() {
    this.air.cancel(this.timer); this.timer = null;
    this.air.cancel(this.watch); this.watch = null;
    if (this.scanJob) { this.scanJob.stop = true; this.radio.tune(this.scanJob.home); this.scanJob = null; this.radio.away = false; }
  }

  // The link is gone, or never came up. The station tries again unless told otherwise.
  lost(reason) {
    const was = this.state;
    const ap = this.ap;
    this.cancel();
    this.state = 'idle';
    this.ap = null;
    this.away = false;
    this.failures++;
    if (this.onEvent) this.onEvent('disconnected', { reason, ssid: this.ssid, bssid: ap ? ap.bssid : '', rssi: Math.round(this.rssi), was });
    if (this.onLink) this.onLink(false, reason, was === 'run');
    // onLink may have started something new
    if (this.state === 'idle' && this.want && this.again(reason)) this.retry(reason === REASON.NO_AP_FOUND ? 200000 : 500000);
  }

  again() { return true; }       // replaced by the owner: should the station try again after this reason?

  retry(us) {
    this.air.cancel(this.timer);
    this.timer = this.air.after(us * (0.75 + 0.5 * this.air.rand()), () => { if (this.state === 'idle' && this.want) this.search(); });
  }

  // Leaves the network. quiet: do not report it as a loss.
  leave(reason, quiet) {
    const ap = this.ap, was = this.state;
    this.cancel();
    this.want = null;
    if (ap && (was === 'run' || was === 'key' || was === 'assoc')) this.tx({ kind: 'deauth', ra: ap.bssid, bssid: ap.bssid, reason: reason || REASON.ASSOC_LEAVE, len: HDR + 2, limit: 3 });
    this.state = 'idle';
    this.ap = null;
    if (was === 'run') {
      if (this.onEvent) this.onEvent('disconnected', { reason: reason || REASON.ASSOC_LEAVE, ssid: this.ssid, bssid: ap.bssid, rssi: Math.round(this.rssi), was });
      if (this.onLink && !quiet) this.onLink(false, reason || REASON.ASSOC_LEAVE, true);
    }
  }

  linked() {
    this.state = 'run';
    this.air.cancel(this.timer); this.timer = null;
    this.failures = 0;
    this.rssi = this.ap.rssi;
    this.lastBeacon = this.air.t;
    let quiet = 0;
    const watch = () => {
      this.watch = this.air.after(1e6, watch);
      if (this.scanJob) { this.lastBeacon = this.air.t; return; }
      if (this.air.t - this.lastBeacon > BEACON_LOSS_US) { this.lost(REASON.BEACON_TIMEOUT); return; }
      // a frame now and then, so that the access point does not forget a silent station
      if ((quiet += 1e6) >= KEEPALIVE_US) { quiet = 0; this.tx({ kind: 'null', ra: this.ap.bssid, bssid: this.ap.bssid, len: HDR, limit: 3 }); }
    };
    this.watch = this.air.after(1e6, watch);
    if (this.onEvent) this.onEvent('connected', { ssid: this.ap.ssid, bssid: this.ap.bssid, channel: this.ap.ch, secure: this.ap.secure });
    if (this.onLink) this.onLink(true, 0);
  }

  rx(f, rssi) {
    if (f.kind === 'beacon' || f.kind === 'probe-resp') {
      this.noteAp(f, rssi);
      if (this.ap && f.bssid === this.ap.bssid && this.state === 'run' && !this.scanJob) {
        this.lastBeacon = this.air.t;
        this.rssi += (rssi - this.rssi) * 0.25;
      }
      return;
    }
    if (f.kind === 'action') { if (this.onAction) this.onAction(f, rssi); return; }
    const ap = this.ap;
    if (!ap || f.bssid !== ap.bssid || f.ta !== ap.bssid) return;
    switch (f.kind) {
      case 'auth':
        if (this.state !== 'auth' || f.step !== 2) break;
        this.air.cancel(this.timer);
        if (f.status !== 0) { this.lost(REASON.AUTH_FAIL); break; }
        this.state = 'assoc';
        this.think(() => {
          if (this.ap !== ap || this.state !== 'assoc') return;
          this.tx({ kind: 'assoc-req', ra: ap.bssid, bssid: ap.bssid, ssid: ap.ssid, len: HDR + 4 + 2 + ap.ssid.length + 14 + (ap.secure ? 22 : 0) + 28 });
        });
        this.timer = this.air.after(1e6, () => this.lost(REASON.ASSOC_EXPIRE));
        break;
      case 'assoc-resp':
        if (this.state !== 'assoc') break;
        this.air.cancel(this.timer);
        if (f.status !== 0) { this.lost(f.status === 17 ? REASON.ASSOC_TOOMANY : REASON.ASSOC_FAIL); break; }
        this.aid = f.aid;
        if (!ap.secure) { this.linked(); break; }
        this.state = 'key';
        this.keyed = false;
        this.timer = this.air.after(4e6, () => this.lost(REASON.HANDSHAKE_TIMEOUT));
        break;
      case 'data':
        if (f.proto === 'eapol') {
          // the fourth message got lost and the access point asks again
          if (this.state === 'run' && f.pkt.msg === 3) { this.l2raw(ap.bssid, 'eapol', { msg: 4, len: 95 }); break; }
          if (this.state !== 'key') break;
          if (f.pkt.msg === 1) {
            // working out the keys takes the chip a moment
            this.think(() => {
              if (this.ap !== ap || this.state !== 'key') return;
              const nonce = Math.floor(this.air.rand() * 0xffffffff);
              this.l2raw(ap.bssid, 'eapol', { msg: 2, nonce, mic: hash32(pmkOf(ap.ssid, this.pass) + ':' + f.pkt.nonce + ':' + nonce), len: 117 }, (ok) => { if (ok && this.ap === ap) this.keyed = true; });
            }, 3);
          } else if (f.pkt.msg === 3) {
            this.think(() => {
              if (this.ap !== ap || this.state !== 'key') return;
              this.l2raw(ap.bssid, 'eapol', { msg: 4, len: 95 });
              this.linked();
            });
          }
          break;
        }
        if (this.state === 'run' && this.input && f.sa !== this.mac) this.input(f.sa, f.da, f.proto, f.pkt);
        break;
      case 'deauth':
      case 'disassoc':
        if (this.state === 'idle' || this.state === 'scan') break;
        // Thrown out in the middle of the handshake: the password did not fit, if the access
        // point got this station's answer and still did not go on. If it never got it, or
        // the signal is weak, the handshake just timed out.
        if (f.reason === REASON.HANDSHAKE_4WAY_TIMEOUT && this.state === 'key' && (!this.keyed || ap.rssi < WEAK_DBM)) { this.lost(REASON.HANDSHAKE_TIMEOUT); break; }
        this.lost(f.reason);
        break;
      default:
    }
  }

  l2raw(dst, proto, pkt, done) {
    const secure = this.ap.secure && proto !== 'eapol';
    return this.tx({ kind: 'data', ra: this.ap.bssid, bssid: this.ap.bssid, da: dst, sa: this.mac, toDS: true, proto, pkt, secure, len: HDR + 2 + LLC + pkt.len + (secure ? CCMP : 0) }, done);
  }

  // Sends a packet to an address on the network, by way of the access point.
  l2send(dst, proto, pkt, done) {
    if (this.state !== 'run') { if (done) done(false); return false; }
    return this.l2raw(dst, proto, pkt, done);
  }
}

/* ------------------------------------------------------------------ */
/* Reading a captured frame                                           */
/* ------------------------------------------------------------------ */

const KIND_NAME = {
  beacon: 'Beacon', 'probe-req': 'Probe request', 'probe-resp': 'Probe response', auth: 'Authentication', 'assoc-req': 'Association request',
  'assoc-resp': 'Association response', deauth: 'Deauthentication', disassoc: 'Disassociation', null: 'Null (no data)', ack: 'Acknowledgement',
};

// One line about a frame, the way a packet sniffer prints it: { proto, info }
function describe(f, ip) {
  switch (f.kind) {
    case 'beacon': return { proto: '802.11', info: `Beacon, SSID=${f.ssid ? '"' + f.ssid + '"' : '(hidden)'}, channel ${f.ch}${f.secure ? ', WPA2' : ', open'}` };
    case 'probe-req': return { proto: '802.11', info: `Probe request, SSID=${f.ssid ? '"' + f.ssid + '"' : '(any)'}` };
    case 'probe-resp': return { proto: '802.11', info: `Probe response, SSID="${f.ssid}", channel ${f.ch}${f.secure ? ', WPA2' : ', open'}` };
    case 'auth': return { proto: '802.11', info: `Authentication, open system, step ${f.step}${f.step === 2 ? (f.status ? ', refused' : ', accepted') : ''}` };
    case 'assoc-req': return { proto: '802.11', info: `Association request, SSID="${f.ssid}"` };
    case 'assoc-resp': return { proto: '802.11', info: f.status ? `Association response, refused (status ${f.status}${f.status === 17 ? ': no room for another station' : ''})` : `Association response, accepted, station number ${f.aid}` };
    case 'deauth': case 'disassoc': return { proto: '802.11', info: `${KIND_NAME[f.kind]}, reason ${f.reason}: ${REASON_TEXT[f.reason] || 'unspecified'}` };
    case 'null': return { proto: '802.11', info: f.away === true ? 'Null frame: the station is off the channel for a moment' : f.away === false ? 'Null frame: the station is back' : 'Null frame: the station is still there' };
    case 'ack': return { proto: '802.11', info: 'Acknowledgement' };
    case 'action': return { proto: 'ESP-NOW', info: `ESP-NOW, ${f.data.length} byte${f.data.length === 1 ? '' : 's'} of data` };
    case 'data':
      if (f.proto === 'eapol') return { proto: 'EAPOL', info: `WPA2 key handshake, message ${f.pkt.msg} of 4` };
      return ip ? ip(f.proto, f.pkt) : { proto: f.proto.toUpperCase(), info: '' };
    default: return { proto: '802.11', info: f.kind };
  }
}

PG.wifi = {
  SYS, Radio, ApIf, StaIf, RATES, CHANNELS, REASON, REASON_TEXT, BROADCAST, BEACON_US, KIND_NAME, NOISE_DBM, QUIET_DBM, WEAK_DBM,
  bandOf, mhzOf, bwOf, airtime, lossChance, isGroup, macAdd, hash32, describe,
};
})(globalThis.PG = globalThis.PG || {});

// radio.js
// The air between the radios on the bench. It knows where every antenna is, what is being
// sent right now, on which frequency and how wide, and what of that arrives where. It
// knows nothing about what is sent: wifi.js puts 802.11 on it, nrf24.js the nRF24L01+,
// and another kind of radio would do the same.
//
//   Medium   positions, path loss and fading, the transmissions in the air, carrier
//            sense, interference, and a clock with events (microseconds of bench time)
//
// A radio system uses it like this:
//   - a node is any object with { id, label, sys, pos(), gain }: pos() gives its place in
//     bench units, gain is that of its antenna in dBi, sys names the radio system. It is
//     put into the air with add() and taken out with remove().
//   - begin() puts a transmission into the air: centre frequency and bandwidth in MHz,
//     power in dBm, start and duration in microseconds.
//   - busyUntil() is carrier sense: until when a node hears a frequency range as taken.
//   - receive() says how a transmission arrives at a node: its level, how far everything
//     else in the air at the same time lifts the noise, and the ratio of the two. Whether
//     the frame survives that is for the radio system to decide: modulation and
//     sensitivity are its own.
//
// What is not simulated: single reflections and the fading of single frequencies inside a
// signal (the sum of all reflections is, as fading over time), antennas that favour a
// direction, and the shape of a real transmit spectrum, which is one smooth curve here for
// every kind of signal.

(function (PG) {
'use strict';

// 20 bench units are one breadboard pitch of 2.54 mm
const M_PER_UNIT = 0.00254 / 20;

const FLUTTER_DB = 1;          // how much the level of one transmission flutters around the level of the moment

// Fading: the level between two radios that nobody moves still wanders, because the room
// around them is never quite still. Two things are added up, both smooth in time:
//   - a slow drift of a few dB over many seconds
//   - the reflections, which add to the direct wave or take from it as they shift, within
//     about a second. Close together the direct wave is by far the strongest and little
//     happens; far apart there is hardly a direct wave left, and now and then the
//     reflections cancel each other almost completely for a moment (a deep fade).
const DRIFT_S = [9, 23, 57];  // the periods of the slow drift, in seconds (each pair of radios has its own, near these)
const DRIFT_DB = [0.5, 1.4, 3.5];     // its size: at one metre, more per tenfold distance, at most
const PATHS = 6;              // reflected waves that are added up
const PATH_HZ = [0.15, 1.6];  // how fast each of them turns against the direct wave
const DIRECT_DB = [16, 8, 20];        // the direct wave over all reflections: at one metre, less per tenfold distance, at most
const FADE_FLOOR = 0.03;      // what is left in the deepest fade, as a share of the mean power (-15 dB): a
                              // signal is many frequencies wide, and they never all cancel at once

// A distance the way the panels show it.
const metresText = (m) => (m < 1 ? `${Math.round(m * 100)} cm` : m < 10 ? `${m.toFixed(1)} m` : `${Math.round(m)} m`);

const dbm2mw = (x) => Math.pow(10, x / 10);
const mw2dbm = (x) => 10 * Math.log10(x);

function hash32(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return h >>> 0;
}

// Random numbers from 0 to 1 that follow from a seed (mulberry32).
function seeded(a) {
  return () => {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Path loss in dB over d metres at f MHz: free space up to five metres, then the steeper
// fall of a room with furniture and walls (the breakpoint model B of IEEE 802.11 TGn).
function pathLoss(d, mhz) {
  d = Math.max(d, 0.05);
  const free = 20 * Math.log10(mhz) - 27.55;
  return d <= 5 ? free + 20 * Math.log10(d) : free + 20 * Math.log10(5) + 35 * Math.log10(d / 5);
}

// What a receiver hears when nobody sends: thermal noise in its bandwidth, plus what its
// own amplifier adds (the noise figure), in dBm.
const thermalNoise = (bw, figure = 0) => -174 + 10 * Math.log10(bw * 1e6) + figure;

// How much of a sender's power lands in a receiver's band, in dB: 0 when all of it does,
// -Infinity when nothing worth counting is left.
//
// A signal is strongest in the middle of its band and falls off towards the edges, and a
// receiver's filter does the same with what it lets through. Both are taken as bell
// curves whose width follows the bandwidth; what gets through is their product:
//   - the further apart the two centres, the less (two signals of 22 MHz: 1.5 dB less
//     at 5 MHz, 6 dB at 10 MHz, 13.5 dB at 15 MHz)
//   - a narrow receiver inside a wide signal takes only its slice of the power
//   - where the two bands hardly touch any more, only the skirts of the sender are left,
//     and those fall steeply (30 dB less at 20 MHz for those two signals)
//   - two signals of the same width, a whole bandwidth apart, no longer count: that is
//     the distance channels are laid out with
const SHAPE = 0.1934;         // width of the bell curve (sigma) as a share of the bandwidth
const SKIRT_FROM = 0.809;     // the skirt begins at this share of the mean bandwidth between the centres
const SKIRT_DB = 60;          // and falls by this much over one mean bandwidth
const OVERLAP_FLOOR_DB = -35;
function overlapDb(txMhz, txBw, rxMhz, rxBw) {
  const d = Math.abs(txMhz - rxMhz);
  if (d === 0 && txBw === rxBw) return 0;
  const sum = txBw * txBw + rxBw * rxBw;
  let db = Math.min(0, mw2dbm(Math.SQRT2 * rxBw / Math.sqrt(sum))) - 4.343 * d * d / (2 * SHAPE * SHAPE * sum);
  const mean = (txBw + rxBw) / 2;
  const apart = d / mean - SKIRT_FROM;
  if (apart > 0) db -= SKIRT_DB * apart;
  return db < OVERLAP_FLOOR_DB ? -Infinity : db;
}

class Medium {
  constructor() {
    this.scale = 100;            // one centimetre on the bench is this many centimetres for the radios
    this.rand = Math.random;
    // on: keep a log; hide: kinds of entries that are left out; max: entries kept
    this.capture = { on: true, hide: new Set(), max: 3000 };
    this.reset();
  }

  reset() {
    this.t = 0;                  // the time at which whatever runs right now happens
    this.done = 0;               // every event up to here has run
    this.heap = [];
    this.order = 0;
    this.nodes = [];
    this.sending = [];           // transmissions that are in the air or only just over
    this.fades = new Map();      // node -> node -> the fading between the two
    this.salt = Math.floor(this.rand() * 0xffffffff);    // makes the fading of every run its own
    this.log = [];               // captured transmissions
    this.logSeq = 0;
    this.stats = { frames: 0, lost: 0, retries: 0, collisions: 0 };
  }

  /* ---- clock ---- */

  // Runs fn at time t (never before what has already happened). Returns a handle for cancel().
  at(t, fn) {
    const ev = { t: Math.max(t, this.done), n: this.order++, fn };
    const h = this.heap;
    let i = h.length;
    h.push(ev);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (h[p].t < ev.t || (h[p].t === ev.t && h[p].n < ev.n)) break;
      h[i] = h[p]; i = p;
    }
    h[i] = ev;
    return ev;
  }
  after(us, fn) { return this.at(this.t + us, fn); }
  cancel(ev) { if (ev) ev.fn = null; }

  pop() {
    const h = this.heap, top = h[0], last = h.pop();
    if (h.length) {
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= h.length) break;
        if (c + 1 < h.length && (h[c + 1].t < h[c].t || (h[c + 1].t === h[c].t && h[c + 1].n < h[c].n))) c++;
        if (last.t < h[c].t || (last.t === h[c].t && last.n < h[c].n)) break;
        h[i] = h[c]; i = c;
      }
      h[i] = last;
    }
    return top;
  }

  // Lets everything happen that is due up to `until`.
  run(until) {
    const h = this.heap;
    while (h.length && h[0].t <= until) {
      const ev = this.pop();
      if (!ev.fn) continue;
      this.t = this.done = ev.t;
      ev.fn();
    }
    this.t = this.done = Math.max(this.done, until);
    if (this.sending.length > 64) this.prune();
  }

  // A sketch does something at its own time, which is a little ahead of the events.
  as(t, fn) {
    const keep = this.t;
    this.t = Math.max(t, this.done);
    try { return fn(); } finally { this.t = keep; }
  }

  prune() { const t = this.done - 20000; this.sending = this.sending.filter((x) => x.end > t); }

  /* ---- geometry and signal ---- */

  add(node) { if (!this.nodes.includes(node)) this.nodes.push(node); }
  remove(node) {
    const i = this.nodes.indexOf(node);
    if (i >= 0) this.nodes.splice(i, 1);
    this.fades.delete(node);
    for (const row of this.fades.values()) row.delete(node);
    if (node.shut) node.shut();
  }

  metres(a, b) {
    const p = a.pos(), q = b.pos();
    return Math.max(0.05, Math.hypot(p.x - q.x, p.y - q.y) * M_PER_UNIT * this.scale);
  }

  // Walls, furniture and people between two places: a few dB more or less, the same in
  // both directions, the same for as long as nobody moves, and changing smoothly on the way.
  shadow(a, b) {
    const p = a.pos(), q = b.pos(), k = M_PER_UNIT * this.scale;
    const u = (p.x + q.x) * k, v = (p.y + q.y) * k, w = Math.hypot(p.x - q.x, p.y - q.y) * k;
    if (w < 2) return 0;
    const seed = (hash32(a.id < b.id ? a.id + '|' + b.id : b.id + '|' + a.id) % 6283) / 1000;
    const s = 1.6 * Math.sin(u / 7.3 + seed) + 1.3 * Math.sin(v / 5.9 + seed * 2.1) + 1.1 * Math.sin(w / 3.7 + seed * 3.3);
    return s * Math.min(1, (w - 2) / 6);
  }

  // What the fading adds to the level between two radios right now, in dB: the same in
  // both directions, smooth in time, and different for every pair and every run. It is a
  // sum of waves whose speeds and starting points are drawn once per pair, so it has a
  // value at any time without anything being stepped along.
  fading(a, b) {
    if (a.id > b.id) { const c = a; a = b; b = c; }
    let row = this.fades.get(a);
    if (!row) this.fades.set(a, row = new Map());
    let f = row.get(b);
    if (!f) {
      const rnd = seeded(hash32(a.id + '|' + b.id) ^ this.salt);
      const turn = () => 2 * Math.PI * rnd();
      f = {
        drift: DRIFT_S.map((s) => ({ w: 2 * Math.PI / (s * (0.7 + 0.6 * rnd())), p: turn() })),
        paths: Array.from({ length: PATHS }, () => ({ w: 2 * Math.PI * (PATH_HZ[0] + (PATH_HZ[1] - PATH_HZ[0]) * rnd()) * (rnd() < 0.5 ? -1 : 1), p: turn() })),
        t: -1, d: 0, db: 0,
      };
      row.set(b, f);
    }
    const d = this.metres(a, b);
    if (f.t === this.t && f.d === d) return f.db;
    const s = this.t / 1e6, far = Math.log10(Math.max(1, d));
    let drift = 0;
    for (const x of f.drift) drift += Math.sin(x.w * s + x.p);
    drift *= Math.min(DRIFT_DB[2], DRIFT_DB[0] + DRIFT_DB[1] * far) * Math.sqrt(2 / DRIFT_S.length);
    // the direct wave has the length 1 and does not turn; the reflections share 1/k of its power
    const k = dbm2mw(Math.min(DIRECT_DB[2], DIRECT_DB[0] - DIRECT_DB[1] * far));
    const each = Math.sqrt(1 / (k * PATHS));
    let re = 1, im = 0;
    for (const x of f.paths) { re += each * Math.cos(x.w * s + x.p); im += each * Math.sin(x.w * s + x.p); }
    const power = (re * re + im * im) / (1 + 1 / k);
    f.t = this.t; f.d = d;
    return (f.db = drift + mw2dbm((power + FADE_FLOOR) / (1 + FADE_FLOOR)));
  }

  // The level in dBm at which `to` hears `from` sending with `dbm` at `mhz`, taken over
  // some time: what the distance and the room make of it, without the fading.
  level(from, to, dbm, mhz) {
    return dbm + from.gain + to.gain - pathLoss(this.metres(from, to), mhz) - this.shadow(from, to);
  }

  // The same at this moment, with the fading, but without the flutter of a single transmission.
  levelNow(from, to, dbm, mhz) { return this.level(from, to, dbm, mhz) + this.fading(from, to); }

  gauss() {
    const u = Math.max(1e-9, this.rand()), v = this.rand();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  }

  /* ---- what is in the air ---- */

  // Puts a transmission into the air and returns its record. o: { sys, mhz, bw, dbm,
  // start, us } and whatever else the radio system wants to find on the record again.
  begin(node, o) {
    const x = Object.assign({ node, end: o.start + o.us }, o);
    this.sending.push(x);
    return x;
  }

  // Carrier sense: until when does `node` hear the range of `bw` MHz around `mhz` as
  // taken, looking at time t? Returns t when it is free. `limit` is the level in dBm from
  // which a signal counts, or a function that gives it for a transmission; a node's own
  // transmission always counts. strictlyBefore: only what began before t.
  busyUntil(node, t, mhz, bw, limit, strictlyBefore) {
    let end = t;
    for (const x of this.sending) {
      if (x.end <= t || x.start > t || (strictlyBefore && x.start >= t)) continue;
      if (x.node === node) { if (x.end > end) end = x.end; continue; }
      const ov = overlapDb(x.mhz, x.bw, mhz, bw);
      if (ov === -Infinity) continue;
      if (this.levelNow(x.node, node, x.dbm, x.mhz) + ov >= (typeof limit === 'function' ? limit(x) : limit) && x.end > end) end = x.end;
    }
    return end;
  }

  // The strongest signal `node` had in that range between two moments, in dBm
  // (-Infinity: nothing at all).
  strongest(node, mhz, bw, from, to) {
    let best = -Infinity;
    for (const x of this.sending) {
      if (x.node === node || x.end <= from || x.start >= to) continue;
      const ov = overlapDb(x.mhz, x.bw, mhz, bw);
      if (ov !== -Infinity) best = Math.max(best, this.levelNow(x.node, node, x.dbm, x.mhz) + ov);
    }
    return best;
  }

  // How transmission x arrives at `rx`, listening `tune.bw` MHz wide around `tune.mhz`
  // with a noise floor of `tune.noise` dBm:
  //   rssi   the level of x in the receiver's band, in dBm
  //   rise   how far everything else that was in the air at the same time lifts the noise, in dB
  //   sinr   the signal over noise and interference, in dB
  //   by     the transmission that disturbed most, or null
  //   deaf   rx was sending at the same time itself: one antenna cannot do both
  //   us     how long x was in the air
  receive(x, rx, tune) {
    const rssi = this.levelNow(x.node, rx, x.dbm, x.mhz) + overlapDb(x.mhz, x.bw, tune.mhz, tune.bw) + this.gauss() * FLUTTER_DB;
    const out = { rssi, rise: 0, sinr: rssi - tune.noise, by: null, deaf: false, us: x.end - x.start };
    let mw = 0, top = 0;
    for (const y of this.sending) {
      if (y === x || y.node === x.node || y.end <= x.start || y.start >= x.end) continue;
      if (y.node === rx) { out.deaf = true; out.by = y; return out; }
      const ov = overlapDb(y.mhz, y.bw, tune.mhz, tune.bw);
      if (ov === -Infinity) continue;
      const one = dbm2mw(this.levelNow(y.node, rx, y.dbm, y.mhz) + ov);
      mw += one;
      if (one > top) { top = one; out.by = y; }
    }
    if (mw) {
      out.rise = mw2dbm((dbm2mw(tune.noise) + mw) / dbm2mw(tune.noise));
      out.sinr = rssi - tune.noise - out.rise;
    }
    return out;
  }

  /* ---- capture ---- */

  // Adds an entry to the log, unless the capture leaves its kind out. Returns the entry or null.
  note(entry) {
    const c = this.capture;
    if (!c.on || c.hide.has(entry.kind)) return null;
    entry.n = ++this.logSeq;
    this.log.push(entry);
    if (this.log.length > c.max) this.log.splice(0, this.log.length - c.max);
    return entry;
  }
}

PG.radio = { Medium, M_PER_UNIT, pathLoss, overlapDb, thermalNoise, dbm2mw, mw2dbm, hash32, metresText };
})(globalThis.PG = globalThis.PG || {});

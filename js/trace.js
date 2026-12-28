// trace.js
// Keeps a short history of what the pins did and of the numbers the sketch printed, so
// the Scope and Plotter tabs can draw signals over time. No DOM in here.
//
// A pin's history is a list of samples, each valid until the next one:
//   { t, v }                      a steady voltage from time t (microseconds since boot)
//   { t, v, freq, duty }          PWM: a square wave between 0 and v
//   { t, v, floating: true }      nothing drives the pin
// PWM is stored as frequency and duty, not edge by edge, so a 5 kHz signal costs one
// sample however long it lasts.

(function (PG) {
'use strict';

const MAX_SAMPLES = 6000;     // per pin; the oldest quarter is dropped when this is reached
const MAX_POINTS = 600;       // per plotted series
const MAX_SERIES = 8;
const EPS_V = 0.02;

class PinTrace {
  constructor(gpio) {
    this.gpio = gpio;
    this.s = [];
  }

  last() { return this.s.length ? this.s[this.s.length - 1] : null; }

  push(t, v, freq, duty, floating) {
    const l = this.last();
    if (l) {
      const same = !!l.floating === !!floating
        && (floating || (Math.abs(l.v - v) < EPS_V && (l.freq || 0) === (freq || 0) && Math.abs((l.duty || 0) - (duty || 0)) < 0.002));
      if (same) return;
      // Two changes in the same instant (HIGH then LOW with nothing in between) stay two
      // samples a hair apart, so the pulse is not lost.
      if (t <= l.t) t = l.t + 0.02;
    }
    this.s.push({ t, v, freq: freq || 0, duty: duty || 0, floating: !!floating });
    if (this.s.length > MAX_SAMPLES) this.s.splice(0, MAX_SAMPLES / 4);
  }

  // Index of the sample that is valid at time t, or -1 before the first one.
  indexAt(t) {
    const s = this.s;
    let lo = 0, hi = s.length - 1, at = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (s[mid].t <= t) { at = mid; lo = mid + 1; } else hi = mid - 1;
    }
    return at;
  }

  // The voltage at one instant, with PWM resolved to its phase.
  valueAt(t) {
    const i = this.indexAt(t);
    if (i < 0) return null;
    const p = this.s[i];
    if (p.floating) return null;
    if (!p.freq) return p.v;
    const phase = (t * p.freq) / 1e6;
    return phase - Math.floor(phase) < p.duty ? p.v : 0;
  }
}

/* ------------------------------------------------------------------ */
/* Numbers in serial output                                           */
/* ------------------------------------------------------------------ */

const NUM = '-?(?:\\d+\\.?\\d*|\\.\\d+)(?:[eE][-+]?\\d+)?';
// "name: 12.5" or "name=12.5". The look-ahead keeps IP and MAC addresses out.
const PAIR = new RegExp(`([A-Za-z_][A-Za-z0-9_]*(?: [A-Za-z_][A-Za-z0-9_]*){0,2})\\s*[:=]\\s*(${NUM})(?![0-9]*[.:][0-9A-Fa-f])`, 'g');
const BARE = new RegExp(`^\\s*${NUM}(?:[\\s,;]+${NUM})*[\\s,;]*$`);
const ONE = new RegExp(NUM, 'g');

// Returns [[label, value], ...] for one line of text, or an empty list when the line is
// not data. Understands what the Arduino Serial Plotter does: bare numbers separated by
// spaces, commas or tabs, and label:value pairs.
function parsePlotLine(line) {
  const out = [];
  if (line.length > 400) return out;
  if (BARE.test(line)) {
    let i = 0;
    for (const m of line.match(ONE)) out.push(['value ' + (++i), Number(m)]);
    return out.length === 1 ? [['value', out[0][1]]] : out;
  }
  PAIR.lastIndex = 0;
  let m;
  while ((m = PAIR.exec(line))) {
    const v = Number(m[2]);
    if (Number.isFinite(v)) out.push([m[1].trim(), v]);
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Recorder                                                           */
/* ------------------------------------------------------------------ */

class Recorder {
  constructor() {
    this.extra = new Set();     // pins the user asked to see although the sketch ignores them
    this.reset();
  }

  // A new boot: time starts at zero again.
  reset() {
    this.pins = new Map();      // gpio -> PinTrace
    this.series = new Map();    // label -> { label, pts: [{ t, y }] }
    this.line = '';
    this.now = 0;
    this.version = 0;           // bumps when the set of pins or series changes
  }

  pin(gpio) {
    let p = this.pins.get(gpio);
    if (!p) { p = new PinTrace(gpio); this.pins.set(gpio, p); this.version++; }
    return p;
  }

  // Called by the simulator the moment the sketch changed a pin. Reads what the pin
  // drives straight from the runtime, so the time stamp is exact.
  mark(rt) {
    const used = rt.used;
    for (let i = 0; i < used.length; i++) {
      const n = used[i];
      const d = rt.drive(n);
      if (!d || d.r > 1000) continue;                 // an input: sampled from the circuit instead
      if (d.pwm) this.pin(n).push(rt.t, d.v, d.freq, d.duty, false);
      else this.pin(n).push(rt.t, d.v, 0, 0, false);
    }
    if (rt.t > this.now) this.now = rt.t;
  }

  // Called after the circuit was solved and once per frame: inputs, and pins nobody set up.
  sample(rt, read) {
    const t = rt.t;
    const one = (n) => {
      const d = rt.drive(n);
      if (d && d.r <= 1000) return;                   // an output, see mark()
      const r = read(n);
      if (!r) return;
      this.pin(n).push(t, r.floating ? 0 : r.v, 0, 0, r.floating);
    };
    for (let i = 0; i < rt.used.length; i++) one(rt.used[i]);
    for (const n of this.extra) if (!rt.pins[n] || !rt.pins[n].used) one(n);
    if (t > this.now) this.now = t;
  }

  /* ---- serial ---- */

  serial(text, t) {
    let buf = this.line + text;
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      this.plotLine(buf.slice(0, nl), t);
      buf = buf.slice(nl + 1);
    }
    this.line = buf.slice(-400);
  }

  plotLine(line, t) {
    for (const [label, y] of parsePlotLine(line)) {
      let s = this.series.get(label);
      if (!s) {
        if (this.series.size >= MAX_SERIES) continue;
        s = { label, pts: [] };
        this.series.set(label, s);
        this.version++;
      }
      s.pts.push({ t, y });
      if (s.pts.length > MAX_POINTS) s.pts.splice(0, MAX_POINTS / 4);
    }
  }

  /* ---- questions about a pin ---- */

  // Summary of a pin over the last `windowUs` microseconds:
  //   { known, high, hz, edges, pwm, v }
  // high: share of the time the pin was HIGH (PWM counts with its duty)
  // hz:   full on/off cycles per second made by the sketch itself (PWM is not counted)
  stats(gpio, windowUs, endUs) {
    const p = this.pins.get(gpio);
    const out = { known: false, high: 0, hz: 0, edges: 0, pwm: null, v: null };
    if (!p || !p.s.length) return out;
    const end = endUs === undefined ? this.now : endUs;
    const start = Math.max(p.s[0].t, end - windowUs);
    const span = end - start;
    if (span < 0) return out;
    let i = Math.max(0, p.indexAt(start));
    let highTime = 0, rises = 0, prevHigh = null, firstRise = -1, lastRise = -1;
    let l = p.s[i];
    for (; i < p.s.length && p.s[i].t <= end; i++) {
      const a = p.s[i];
      l = a;
      const from = Math.max(a.t, start), to = Math.min(end, i + 1 < p.s.length ? p.s[i + 1].t : end);
      const isHigh = !a.floating && a.v > 1.65;
      const share = a.floating ? 0 : a.freq ? a.duty * (a.v > 1.65 ? 1 : 0) : isHigh ? 1 : 0;
      if (to > from) highTime += share * (to - from);
      if (!a.freq) {
        if (prevHigh === false && isHigh && a.t >= start) {
          rises++;
          if (firstRise < 0) firstRise = a.t;
          lastRise = a.t;
        }
        if (prevHigh !== null && prevHigh !== isHigh) out.edges++;
        prevHigh = isHigh;
      } else prevHigh = null;
    }
    out.known = true;
    out.high = span > 0 ? highTime / span : (l.v > 1.65 ? 1 : 0);
    out.hz = rises >= 2 ? ((rises - 1) * 1e6) / (lastRise - firstRise) : 0;
    out.pwm = l.freq ? { freq: l.freq, duty: l.duty } : null;
    out.v = l.floating ? null : l.freq ? l.v * l.duty : l.v;
    return out;
  }
}

PG.trace = { Recorder, PinTrace, parsePlotLine, MAX_SERIES };
})(globalThis.PG = globalThis.PG || {});

// sensors.js
// The chips behind the sensors. Those on the I2C bus, register by register: the MPU6050
// motion sensor, the DS3231 clock and the BME280 weather sensor. And the DS18B20
// thermometer on its 1-Wire line, with its address and its scratchpad, which OneWire
// (runtime.js) talks to byte by byte. Wire (runtime.js) hands the I2C chips the bytes a
// sketch writes and gets back the bytes it asks for, and the libraries for these chips use
// the same objects, so a sketch that talks to the registers itself reads what the library
// reads. Nothing here knows about the bench: a chip gets the part it belongs to, for the
// sliders that say what it measures, and the time on the bench in microseconds.

(function (PG) {
'use strict';

const DEG = Math.PI / 180;
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const noise = (amp) => (Math.random() + Math.random() + Math.random() - 1.5) * amp;
const s16 = (v) => { v = Math.round(clamp(v, -32768, 32767)); return [(v >> 8) & 255, v & 255]; };
const bcd = (n) => (Math.floor(n / 10) << 4) | (n % 10);
const unbcd = (b) => ((b >> 4) & 15) * 10 + (b & 15);

/* ------------------------------------------------------------------ */
/* What every chip shares: a register pointer that moves on by itself */
/* ------------------------------------------------------------------ */

class Chip {
  constructor(part) { this.part = part; this.ptr = 0; }
  // bytes from the board: the first one is the register, the rest go in from there on
  write(bytes, t) {
    if (!bytes.length) return;
    this.ptr = bytes[0];
    for (let i = 1; i < bytes.length; i++) { this.set(this.ptr, bytes[i], t); this.ptr = this.next(this.ptr); }
  }
  read(n, t) {
    const out = new Uint8Array(n);
    this.latch(t);
    for (let i = 0; i < n; i++) { out[i] = this.get(this.ptr, t) & 255; this.ptr = this.next(this.ptr); }
    return out;
  }
  next(reg) { return (reg + 1) & 255; }
  latch() {}
}

/* ------------------------------------------------------------------ */
/* MPU6050: three axes of acceleration, three of rotation             */
/* ------------------------------------------------------------------ */

// What a real one reads while it lies still: a small rate on every axis that is not zero.
const GYRO_BIAS = [0.9, -0.5, 0.3];
const ACCEL_LSB = [16384, 8192, 4096, 2048];          // per g, for ±2, ±4, ±8 and ±16 g
const GYRO_LSB = [131, 65.5, 32.8, 16.4];             // per degree a second, for ±250 to ±2000

// Gravity as the chip feels it, in g, from how the module is tilted. Lying flat, the Z axis
// points up and reads +1. Roll turns it about X, pitch about Y.
function gravity(rollDeg, pitchDeg) {
  const r = rollDeg * DEG, p = pitchDeg * DEG;
  return [-Math.sin(p), Math.sin(r) * Math.cos(p), Math.cos(r) * Math.cos(p)];
}

class Mpu6050 extends Chip {
  constructor(part) {
    super(part);
    this.kind = 'mpu6050';
    this.reset();
    // filled in by the part between frames: how fast the angles change, and whether someone shakes it
    this.rate = [0, 0, 0];
    this.shake = 0;
    this.moved = 0;             // the largest change of acceleration in the last frame, in g
    this.motion = false;        // the motion interrupt is waiting to be read
    this.last = null;
  }
  reset() {
    this.reg = new Uint8Array(128);
    this.reg[0x6B] = 0x40;      // asleep after power-up, as the data sheet says
    this.reg[0x75] = 0x68;
    this.motion = false;
  }
  get asleep() { return !!(this.reg[0x6B] & 0x40); }
  get accelRange() { return (this.reg[0x1C] >> 3) & 3; }
  get gyroRange() { return (this.reg[0x1B] >> 3) & 3; }

  // { a: [x, y, z] in g, g: [x, y, z] in degrees a second, temp in °C }, cut off at the range that is set
  measure() {
    const q = this.part.props;
    const a = gravity(Number(q.roll) || 0, Number(q.pitch) || 0);
    const amax = 2 << this.accelRange, gmax = 250 << this.gyroRange;
    const sh = this.shake;
    return {
      a: a.map((v) => clamp(v + noise(0.006) + (sh ? noise(sh * 2.4) : 0), -amax, amax)),
      g: this.rate.map((v, i) => clamp(v + GYRO_BIAS[i] + noise(0.12) + (sh ? noise(sh * 160) : 0), -gmax, gmax)),
      temp: 26.4 + noise(0.08),
    };
  }
  // one set of readings for a whole burst, as the chip latches them while it is being read
  latch() {
    if (this.asleep) { this.last = null; return; }
    const m = this.measure();
    const al = ACCEL_LSB[this.accelRange], gl = GYRO_LSB[this.gyroRange];
    this.last = [...m.a.flatMap((v) => s16(v * al)), ...s16((m.temp - 36.53) * 340), ...m.g.flatMap((v) => s16(v * gl))];
  }
  get(reg) {
    if (reg >= 0x3B && reg <= 0x48) return this.last ? this.last[reg - 0x3B] : 0;
    if (reg === 0x3A) {
      // reading the status takes a latched interrupt back
      const v = (this.asleep ? 0 : 1) | (this.motion ? 0x40 : 0);
      this.motion = false;
      return v;
    }
    return reg < 128 ? this.reg[reg] : 0;
  }
  set(reg, v) {
    if (reg === 0x6B && (v & 0x80)) { this.reset(); return; }
    if (reg === 0x75 || reg >= 128 || (reg >= 0x3A && reg <= 0x48)) return;
    this.reg[reg] = v;
  }
  // The INT pin: motion beyond the threshold, kept until the status is read when latching is on.
  frame() {
    if (this.asleep || !(this.reg[0x38] & 0x40)) { this.motion = false; return; }
    // one step of the threshold is 2 mg
    if (this.moved > Math.max(1, this.reg[0x1F]) * 0.002) this.motion = true;
    else if (!(this.reg[0x37] & 0x20)) this.motion = false;
  }
  get intLevel() { const low = !!(this.reg[0x37] & 0x80); return this.motion ? !low : low; }
}

/* ------------------------------------------------------------------ */
/* DS3231: a clock with a battery                                     */
/* ------------------------------------------------------------------ */

const Y2K = Date.UTC(2000, 0, 1);
const pad2 = (n) => String(n).padStart(2, '0');

// A date and a time of day as plain numbers. The clock knows no time zones: it counts on
// from whatever it was set to.
function fields(ms) {
  const d = new Date(ms);
  return { y: d.getUTCFullYear(), mo: d.getUTCMonth() + 1, d: d.getUTCDate(), h: d.getUTCHours(), mi: d.getUTCMinutes(), s: d.getUTCSeconds(), dow: d.getUTCDay() };
}
const stampOf = (y, mo, d, h, mi, s) => Date.UTC(y, mo - 1, d, h, mi, s);
const clockText = (ms) => { const f = fields(ms); return `${f.y}-${pad2(f.mo)}-${pad2(f.d)} ${pad2(f.h)}:${pad2(f.mi)}:${pad2(f.s)}`; };

// The clock itself outlives a restart of the bench, so it is an object of its own that the
// part hands from one run to the next: `zero` is what it showed when the bench time was 0.
function newClock() { return { zero: Y2K, lost: true, seen: 0, wall: null }; }

class Ds3231 extends Chip {
  constructor(part, clock) {
    super(part);
    this.kind = 'ds3231';
    this.clock = clock;
    this.alarm = new Uint8Array(7);       // registers 0x07 to 0x0D
    this.ctrl = 0x1C;                     // INTCN set, both alarms off: SQW is an interrupt pin
    this.flags = 0;                       // A1F and A2F
    this.en32k = true;
    this.checked = null;                  // the second up to which the alarms have been looked at
    this.held = null;
  }
  next(reg) { return reg >= 0x12 ? 0 : reg + 1; }
  now(t) { return this.clock.zero + t / 1000; }
  // setting the clock starts a new second, and says nothing about the flag for lost power
  setTime(ms, t) { this.clock.zero = Math.floor(ms / 1000) * 1000 - t / 1000; this.checked = null; }
  latch(t) { this.held = fields(this.now(t)); }
  // The time registers of one write belong together: 29 February is only a date once the
  // month and the year have arrived too.
  write(bytes, t) {
    this.pending = null;
    super.write(bytes, t);
    const f = this.pending;
    this.pending = null;
    if (f) this.setTime(stampOf(f.y, f.mo, f.d, f.h, f.mi, f.s), t);
  }
  get(reg, t) {
    const f = this.held || fields(this.now(t));
    switch (reg) {
      case 0: return bcd(f.s);
      case 1: return bcd(f.mi);
      case 2: return bcd(f.h);
      case 3: return f.dow || 7;
      case 4: return bcd(f.d);
      case 5: return bcd(f.mo) | (f.y >= 2100 ? 0x80 : 0);
      case 6: return bcd(f.y % 100);
      case 0x0E: return this.ctrl;
      case 0x0F: return (this.clock.lost ? 0x80 : 0) | (this.en32k ? 0x08 : 0) | this.flags;
      case 0x10: return 0;
      case 0x11: return 25;
      case 0x12: return 0x40;             // a quarter of a degree in the top two bits: 25.25 °C
      default: return reg >= 7 && reg <= 0x0D ? this.alarm[reg - 7] : 0;
    }
  }
  set(reg, v, t) {
    if (reg <= 6) {
      const f = this.pending || (this.pending = fields(this.now(t)));
      if (reg === 0) f.s = unbcd(v & 0x7F);
      else if (reg === 1) f.mi = unbcd(v & 0x7F);
      else if (reg === 2) f.h = v & 0x40 ? (unbcd(v & 0x1F) % 12) + (v & 0x20 ? 12 : 0) : unbcd(v & 0x3F);
      else if (reg === 4) f.d = unbcd(v & 0x3F);
      else if (reg === 5) f.mo = unbcd(v & 0x1F);
      else if (reg === 6) f.y = 2000 + unbcd(v);
    } else if (reg <= 0x0D) this.alarm[reg - 7] = v;
    else if (reg === 0x0E) this.ctrl = v;
    else if (reg === 0x0F) {
      if (!(v & 0x80)) this.clock.lost = false;       // the flags can only be cleared
      this.flags &= v & 3;
      this.en32k = !!(v & 0x08);
    }
  }
  // Does an alarm match this second? a: the bytes of both alarms. Alarm 2 has no seconds: it fires at second 0.
  matches(f, a, hasSeconds) {
    const b = hasSeconds ? [a[0], a[1], a[2], a[3]] : [0, a[4], a[5], a[6]];
    if (!hasSeconds && f.s !== 0) return false;
    if (hasSeconds && !(b[0] & 0x80) && unbcd(b[0] & 0x7F) !== f.s) return false;
    if (!(b[1] & 0x80) && unbcd(b[1] & 0x7F) !== f.mi) return false;
    if (!(b[2] & 0x80) && unbcd(b[2] & 0x3F) !== f.h) return false;
    if (!(b[3] & 0x80)) {
      if (b[3] & 0x40) { if ((b[3] & 0x0F) !== (f.dow || 7)) return false; }
      else if (unbcd(b[3] & 0x3F) !== f.d) return false;
    }
    return true;
  }
  // Called between frames with the bench time: looks at every second that has gone by.
  frame(t) {
    const sec = Math.floor(this.now(t) / 1000);
    if (this.checked === null || sec < this.checked || sec - this.checked > 600) this.checked = sec;
    for (let s = this.checked + 1; s <= sec; s++) {
      const f = fields(s * 1000);
      if (this.matches(f, this.alarm, true)) this.flags |= 1;
      if (this.matches(f, this.alarm, false)) this.flags |= 2;
    }
    this.checked = sec;
  }
  // The SQW pin pulls to ground or lets go: true while it is LOW.
  sqwLow(t) {
    if (this.ctrl & 0x04) return !!(this.flags & this.ctrl & 3);        // interrupt mode: an alarm that is switched on has fired
    if (this.ctrl & 0x18) return false;                                 // 1 kHz and faster: too fast for the bench, the pin rests
    return ((this.now(t) % 1000) + 1000) % 1000 < 500;                  // 1 Hz: LOW for the first half of every second
  }
}

/* ------------------------------------------------------------------ */
/* BME280: temperature, humidity and air pressure                     */
/* ------------------------------------------------------------------ */

// The trimming values a chip gets at the factory. A sketch reads them and needs them to
// turn the raw numbers into degrees, percent and pascals.
const CAL = {
  T1: 27504, T2: 26435, T3: -1000,
  P1: 36477, P2: -10685, P3: 3024, P4: 2855, P5: 140, P6: -7, P7: 15500, P8: -14600, P9: 6000,
  H1: 75, H2: 370, H3: 0, H4: 313, H5: 50, H6: 30,
};

// The formulas of the data sheet, in floating point.
function tFine(adcT) {
  const v1 = (adcT / 16384 - CAL.T1 / 1024) * CAL.T2;
  const v2 = (adcT / 131072 - CAL.T1 / 8192) ** 2 * CAL.T3;
  return v1 + v2;
}
function pressureOf(adcP, fine) {
  let v1 = fine / 2 - 64000;
  let v2 = v1 * v1 * CAL.P6 / 32768;
  v2 += v1 * CAL.P5 * 2;
  v2 = v2 / 4 + CAL.P4 * 65536;
  v1 = (CAL.P3 * v1 * v1 / 524288 + CAL.P2 * v1) / 524288;
  v1 = (1 + v1 / 32768) * CAL.P1;
  if (v1 === 0) return 0;
  let p = 1048576 - adcP;
  p = (p - v2 / 4096) * 6250 / v1;
  v1 = CAL.P9 * p * p / 2147483648;
  v2 = p * CAL.P8 / 32768;
  return p + (v1 + v2 + CAL.P7) / 16;
}
function humidityOf(adcH, fine) {
  let h = fine - 76800;
  h = (adcH - (CAL.H4 * 64 + CAL.H5 / 16384 * h)) * (CAL.H2 / 65536 * (1 + CAL.H6 / 67108864 * h * (1 + CAL.H3 / 67108864 * h)));
  h *= 1 - CAL.H1 * h / 524288;
  return clamp(h, 0, 100);
}
// The raw number that gives a wanted reading. fn rises (or falls) steadily with it.
function rawFor(fn, want, bits) {
  let lo = 0, hi = (1 << bits) - 1;
  const rising = fn(hi) > fn(lo);
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((fn(mid) < want) === rising) lo = mid + 1; else hi = mid;
  }
  return lo;
}

const le16 = (v) => [v & 255, (v >> 8) & 255];
const BME_CAL_LOW = Uint8Array.from(['T1', 'T2', 'T3', 'P1', 'P2', 'P3', 'P4', 'P5', 'P6', 'P7', 'P8', 'P9'].flatMap((k) => le16(CAL[k] & 0xFFFF)));
const BME_CAL_HIGH = Uint8Array.of(...le16(CAL.H2), CAL.H3, (CAL.H4 >> 4) & 255, (CAL.H4 & 15) | ((CAL.H5 & 15) << 4), (CAL.H5 >> 4) & 255, CAL.H6 & 255);

class Bme280 extends Chip {
  constructor(part) {
    super(part);
    this.kind = 'bme280';
    this.reset();
  }
  reset() { this.ctrlHum = 0; this.ctrlMeas = 0; this.config = 0; this.raw = null; }
  // what the air is like, with the little unrest of a real sensor
  measure() {
    const q = this.part.props;
    return {
      t: clamp(Number(q.temperature), -40, 85) + noise(0.02),
      p: clamp(Number(q.pressure), 300, 1100) * 100 + noise(4),
      h: clamp(Number(q.humidity) + noise(0.06), 0, 100),
    };
  }
  convert() {
    const m = this.measure();
    const adcT = rawFor((x) => tFine(x) / 5120, m.t, 20);
    const fine = tFine(adcT);
    this.raw = { t: adcT, p: rawFor((x) => pressureOf(x, fine), m.p, 20), h: rawFor((x) => humidityOf(x, fine), m.h, 16) };
  }
  latch() {
    if ((this.ctrlMeas & 3) === 3) this.convert();        // normal mode: it measures all the time
  }
  get(reg) {
    if (reg >= 0x88 && reg < 0x88 + BME_CAL_LOW.length) return BME_CAL_LOW[reg - 0x88];
    if (reg === 0xA1) return CAL.H1;
    if (reg >= 0xE1 && reg <= 0xE7) return BME_CAL_HIGH[reg - 0xE1];
    const r = this.raw || { t: 0x80000, p: 0x80000, h: 0x8000 };       // what the registers hold before the first measurement
    switch (reg) {
      case 0xD0: return 0x60;
      case 0xF2: return this.ctrlHum;
      case 0xF3: return 0;
      case 0xF4: return this.ctrlMeas;
      case 0xF5: return this.config;
      case 0xF7: return (r.p >> 12) & 255;
      case 0xF8: return (r.p >> 4) & 255;
      case 0xF9: return (r.p << 4) & 255;
      case 0xFA: return (r.t >> 12) & 255;
      case 0xFB: return (r.t >> 4) & 255;
      case 0xFC: return (r.t << 4) & 255;
      case 0xFD: return (r.h >> 8) & 255;
      case 0xFE: return r.h & 255;
      default: return 0;
    }
  }
  set(reg, v) {
    if (reg === 0xE0 && v === 0xB6) this.reset();
    else if (reg === 0xF2) this.ctrlHum = v & 7;
    else if (reg === 0xF5) this.config = v;
    else if (reg === 0xF4) {
      this.ctrlMeas = v;
      // forced mode: one measurement, then back to sleep
      if ((v & 3) === 1 || (v & 3) === 2) { this.convert(); this.ctrlMeas &= ~3; }
    }
  }
}

/* ------------------------------------------------------------------ */
/* PCF8574: eight pins that are outputs and inputs at once            */
/* ------------------------------------------------------------------ */

// The chip has no registers. Every byte written is the port, and every byte read is the
// levels on its eight pins. A pin written 1 is let go and held up by a trickle of current,
// which is also how it is used as an input; a pin written 0 is pulled to GND. The part
// (parts.js) makes the circuit of `out` and says with settle() what the pins have then.
class Pcf8574 {
  constructor(part) { this.part = part; this.kind = 'pcf8574'; this.changed = null; this.reset(); }
  reset() {
    this.out = 0xFF;            // what was written last; after power-up every pin is let go
    this.pins = 0xFF;           // the levels on the pins, as the circuit has them
    this.seen = 0xFF;           // the levels at the last read or write: INT compares with these
    this.fresh = true;          // a write is moving the pins: `seen` takes what they settle at
    this.int = false;           // INT is pulled LOW
  }
  // several bytes in one go are the port one after the other: the last one stays
  write(bytes) {
    if (!bytes.length) return;
    this.out = bytes[bytes.length - 1] & 255;
    this.fresh = true;
    this.int = false;
    if (this.changed) this.changed();
  }
  read(n) {
    this.seen = this.pins;
    if (this.int) { this.int = false; if (this.changed) this.changed(); }
    return new Uint8Array(n).fill(this.pins);
  }
  // The levels the circuit has on the pins now. INT goes LOW when they differ from what
  // was seen last, and is let go when they are back there. True when INT has changed.
  settle(pins) {
    this.pins = pins & 255;
    if (this.fresh) { this.fresh = false; this.seen = this.pins; }
    const int = this.pins !== this.seen;
    if (int === this.int) return false;
    this.int = int;
    return true;
  }
}

/* ------------------------------------------------------------------ */
/* ADS1115: four inputs, sixteen bits                                 */
/* ------------------------------------------------------------------ */

// Four registers of sixteen bits, picked by the first byte written: the conversion (0),
// the configuration (1) and the two thresholds of the comparator (2 and 3), which are kept
// and do nothing here. The part (parts.js) fills in `volts`, what the circuit has on A0 to
// A3 against GND, and `vdd`.
const ADS_RANGE = [6.144, 4.096, 2.048, 1.024, 0.512, 0.256, 0.256, 0.256];      // volts for full scale, by the gain bits
const ADS_RATE = [8, 16, 32, 64, 128, 250, 475, 860];                            // conversions a second, by the rate bits
const ADS_MUX = [[0, 1], [0, 3], [1, 3], [2, 3], [0, -1], [1, -1], [2, -1], [3, -1]];   // the two inputs that are compared; -1 is GND

class Ads1115 {
  constructor(part) { this.part = part; this.kind = 'ads1115'; this.volts = [0, 0, 0, 0]; this.vdd = 3.3; this.reset(); }
  reset() {
    this.ptr = 0;
    this.config = 0x0583;       // A0 against A1, 2.048 V, one conversion at a time, 128 a second; the top bit is worked out
    this.lo = 0x8000; this.hi = 0x7FFF;
    this.value = 0;             // the conversion register
    this.busyUntil = -1;        // a conversion is on its way and is done at this bench time
    this.since = 0;
  }
  get mux() { return (this.config >> 12) & 7; }
  get range() { return ADS_RANGE[(this.config >> 9) & 7]; }
  get rate() { return ADS_RATE[(this.config >> 5) & 7]; }
  get single() { return !!(this.config & 0x0100); }
  // what the chip makes of its inputs at this moment: they cannot leave the supply by more
  // than the 0.3 V of the protection diodes
  sample() {
    const [p, n] = ADS_MUX[this.mux];
    const pin = (i) => (i < 0 ? 0 : clamp(this.volts[i], -0.3, this.vdd + 0.3));
    const counts = ((pin(p) - pin(n)) / this.range) * 32768 + noise(0.8);
    return Math.round(clamp(counts, -32768, 32767)) & 0xFFFF;
  }
  // a conversion that has had its time puts its result into the register
  finish(t) {
    if (this.busyUntil >= 0 && t >= this.busyUntil) { this.busyUntil = -1; this.value = this.sample(); }
    else if (!this.single && t >= this.since + 1e6 / this.rate) this.value = this.sample();
  }
  busy(t) { this.finish(t); return this.single ? this.busyUntil >= 0 : t < this.since + 1e6 / this.rate; }
  write(bytes, t) {
    if (!bytes.length) return;
    this.ptr = bytes[0] & 3;
    if (bytes.length < 3) return;
    const v = ((bytes[1] << 8) | bytes[2]) & 0xFFFF;
    if (this.ptr === 1) {
      this.finish(t);
      this.config = v & 0x7FFF;
      this.since = t;
      // one conversion, asked for with the top bit; the chip needs a moment to wake up first
      if (this.single) this.busyUntil = v & 0x8000 ? t + 1e6 / this.rate + 25 : -1;
    } else if (this.ptr === 2) this.lo = v;
    else if (this.ptr === 3) this.hi = v;
  }
  read(n, t) {
    this.finish(t);
    const v = this.ptr === 0 ? this.value : this.ptr === 1 ? this.config | (this.busy(t) ? 0 : 0x8000) : this.ptr === 2 ? this.lo : this.hi;
    const out = new Uint8Array(n);
    for (let i = 0; i < n; i++) out[i] = i % 2 ? v & 255 : (v >> 8) & 255;
    return out;
  }
}

/* ------------------------------------------------------------------ */
/* DS18B20: a thermometer on one wire                                 */
/* ------------------------------------------------------------------ */

// The checksum of everything on a 1-Wire line: x^8 + x^5 + x^4 + 1, lowest bit first.
function crc8(bytes, n = bytes.length) {
  let crc = 0;
  for (let i = 0; i < n; i++) {
    let b = bytes[i] & 255;
    for (let k = 0; k < 8; k++) { const mix = (crc ^ b) & 1; crc >>= 1; if (mix) crc ^= 0x8C; b >>= 1; }
  }
  return crc;
}

// Every chip has its own 64-bit address burned in: the family (0x28), six bytes of serial
// number and a checksum. The serial number here follows from the part, so that a bench
// that is loaded again has the same sensors.
function romOf(id) {
  let h = 2166136261;
  for (const ch of String(id)) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619) >>> 0; }
  const rom = new Uint8Array(8);
  rom[0] = 0x28;
  for (let i = 1; i < 5; i++) { rom[i] = h & 255; h = (Math.imul(h, 1103515245) + 12345) >>> 0; h = (h >>> 8) | ((h & 255) << 24); }
  rom[5] = 0x00; rom[6] = 0x00;
  rom[7] = crc8(rom, 7);
  return rom;
}

const DS18_MS = 750;                 // one measurement at 12 bits; half of it for every bit less

class Ds18b20 {
  constructor(part) {
    this.part = part;
    this.kind = 'ds18b20';
    this.rom = romOf(part.id);
    this.reset();
  }
  // power-on: 85 °C in the scratchpad until the first measurement, 12 bits
  reset() {
    this.raw = 85 * 16;
    this.th = 75; this.tl = 70; this.cfg = 0x7F;
    this.pending = null;
  }
  get bits() { return 9 + ((this.cfg >> 5) & 3); }
  convertMs() { return DS18_MS / (1 << (12 - this.bits)); }
  // t: the time on the bench in microseconds
  convert(t) {
    // good for half a degree, and steady to within a step or two of its 1/16 degree
    const c = clamp(Number(this.part.props.temperature) + noise(0.05), -55, 125);
    const step = 1 << (12 - this.bits);                  // in sixteenths of a degree
    this.pending = { at: t + this.convertMs() * 1000, raw: Math.round((c * 16) / step) * step };
  }
  busy(t) {
    if (this.pending && t >= this.pending.at) { this.raw = this.pending.raw; this.pending = null; }
    return !!this.pending;
  }
  scratchpad(t) {
    this.busy(t);
    const v = this.raw & 0xFFFF;
    const out = new Uint8Array(9);
    out.set([v & 255, v >> 8, this.th & 255, this.tl & 255, this.cfg, 0xFF, 0x0C, 0x10]);
    out[8] = crc8(out, 8);
    return out;
  }
  // the three bytes a sketch may write: both alarm limits and the resolution
  configure(th, tl, cfg) { this.th = th & 255; this.tl = tl & 255; this.cfg = (cfg & 0x60) | 0x1F; }
}

// Height above sea level for a pressure, by the international barometric formula.
const altitude = (pa, seaLevelHpa) => 44330 * (1 - Math.pow(pa / 100 / seaLevelHpa, 0.1903));

/* ------------------------------------------------------------------ */
/* MIFARE Classic 1K: the card or key fob held to an RC522 reader      */
/* ------------------------------------------------------------------ */

// 64 blocks of 16 bytes in 16 sectors. Block 0 holds the number of the tag and cannot be
// written. The last block of every sector is its trailer: key A, the access bits, key B.
// A tag from the shop has FF FF FF FF FF FF for both keys.
const TAG_BLOCKS = 64;
// Who may do what, by the three access bits of a block (C1 C2 C3 as one number): A, B, AB
// for either key, - for nobody. Data blocks: read, write, increment, decrement/transfer/restore.
const TAG_DATA_OPS = ['read', 'write', 'inc', 'dec'];
const TAG_DATA_RIGHTS = {
  0: ['AB', 'AB', 'AB', 'AB'], 2: ['AB', '-', '-', '-'], 4: ['AB', 'B', '-', '-'], 6: ['AB', 'B', 'B', 'AB'],
  1: ['AB', '-', '-', 'AB'], 3: ['B', 'B', '-', '-'], 5: ['B', '-', '-', '-'], 7: ['-', '-', '-', '-'],
};
// The fourth block: key A read and write, the access bits read and write, key B read and write.
const TAG_TRAILER_OPS = ['keyARead', 'keyAWrite', 'accessRead', 'accessWrite', 'keyBRead', 'keyBWrite'];
const TAG_TRAILER_RIGHTS = {
  0: ['-', 'A', 'A', '-', 'A', 'A'], 2: ['-', '-', 'A', '-', 'A', '-'], 4: ['-', 'B', 'AB', '-', '-', 'B'], 6: ['-', '-', 'AB', '-', '-', '-'],
  1: ['-', 'A', 'A', 'A', 'A', 'A'], 3: ['-', 'B', 'AB', 'B', '-', 'B'], 5: ['-', '-', 'AB', 'B', '-', '-'], 7: ['-', '-', 'AB', '-', '-', '-'],
};
const TAG_TRAILER = [0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0x07, 0x80, 0x69, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF];

class MifareTag {
  // The number follows from the part and the kind of tag, so that a bench that is loaded
  // again has the same tags.
  constructor(seed, kind) {
    this.kind = kind;
    let h = 2166136261;
    for (const ch of `${seed}/${kind}`) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619) >>> 0; }
    this.uid = new Uint8Array(4);
    for (let i = 0; i < 4; i++) { this.uid[i] = h & 255; h = (Math.imul(h, 1103515245) + 12345) >>> 0; h = (h >>> 8) | ((h & 255) << 24); }
    // 0x08 and 0x88 at the start mean something else
    if (this.uid[0] === 0x08 || this.uid[0] === 0x88 || this.uid[0] === 0) this.uid[0] ^= 0x53;
    this.sak = 0x08;
    this.mem = new Uint8Array(TAG_BLOCKS * 16);
    this.mem.set(this.uid, 0);
    this.mem[4] = this.uid[0] ^ this.uid[1] ^ this.uid[2] ^ this.uid[3];
    this.mem.set([this.sak, 0x04, 0x00, 0x62, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68, 0x69], 5);
    for (let b = 3; b < TAG_BLOCKS; b += 4) this.mem.set(TAG_TRAILER, b * 16);
    this.writes = 0;
    this.held = null;               // the value an increment, decrement or restore has ready for a transfer
  }
  // A tag as it was saved: the 1024 bytes, without the first block, which is the tag's own.
  static from(seed, kind, bytes) {
    const tag = new MifareTag(seed, kind);
    if (bytes && bytes.length === TAG_BLOCKS * 16) { tag.mem.set(bytes.slice(16), 16); tag.writes = 1; }
    return tag;
  }
  uidText() { return [...this.uid].map((b) => b.toString(16).toUpperCase().padStart(2, '0')).join(' '); }
  // useB: the reader offers key B instead of key A
  keyFits(block, key, useB) {
    const at = (block | 3) * 16 + (useB ? 10 : 0);
    for (let i = 0; i < 6; i++) if (this.mem[at + i] !== (key[i] & 255)) return false;
    return true;
  }
  // What the sector lets a key do with a block. The fourth block of a sector holds its two
  // keys and, between them, three bits for each of its blocks, every one stored a second
  // time inverted. A sector whose bits do not agree with their copies is locked for good.
  bits(block) {
    const t = (block | 3) * 16, b6 = this.mem[t + 6], b7 = this.mem[t + 7], b8 = this.mem[t + 8], i = block & 3;
    const ok = (b6 & 15) === (~(b7 >> 4) & 15) && (b6 >> 4) === (~b8 & 15) && (b7 & 15) === (~(b8 >> 4) & 15);
    return { ok, c: (((b7 >> (4 + i)) & 1) << 2) | (((b8 >> i) & 1) << 1) | ((b8 >> (4 + i)) & 1) };
  }
  // op: read, write, inc, dec (which is also restore and transfer) for a data block;
  // keyA, keyB, access with Read or Write behind it for the fourth block
  may(block, op, useB) {
    const own = this.bits(block), trailer = this.bits(block | 3);
    if (!own.ok) return false;
    const who = (block & 3) === 3 ? TAG_TRAILER_RIGHTS[own.c][TAG_TRAILER_OPS.indexOf(op)] : TAG_DATA_RIGHTS[own.c][TAG_DATA_OPS.indexOf(op)];
    // a key B that can be read out is plain data, and unlocks nothing
    const bIsData = TAG_TRAILER_RIGHTS[trailer.c][4] !== '-';
    if (who === 'A') return !useB;
    if (who === 'B') return useB && !bIsData;
    return who === 'AB' && (!useB || !bIsData);
  }
  // The 16 bytes of a block as the tag gives them out, or null when it refuses. Key A never
  // leaves the tag, and key B only where the access bits say so.
  read(block, useB) {
    const out = this.mem.slice(block * 16, block * 16 + 16);
    if ((block & 3) !== 3) return this.may(block, 'read', useB) ? out : null;
    if (!this.may(block, 'accessRead', useB)) return null;
    out.fill(0, 0, 6);
    if (!this.may(block, 'keyBRead', useB)) out.fill(0, 10, 16);
    return out;
  }
  // 'ok', 'block0' (the tag's own block) or 'refused' (the access bits forbid it)
  write(block, bytes, useB) {
    if (block === 0) return 'block0';
    const at = block * 16;
    if ((block & 3) !== 3) {
      if (!this.may(block, 'write', useB)) return 'refused';
      for (let i = 0; i < 16; i++) this.mem[at + i] = bytes[i] & 255;
    } else {
      // the fourth block: each of its three fields has a permission of its own
      const fields = [['keyAWrite', 0, 6], ['accessWrite', 6, 10], ['keyBWrite', 10, 16]].filter(([op]) => this.may(block, op, useB));
      if (!fields.length) return 'refused';
      for (const [, from, to] of fields) for (let i = from; i < to; i++) this.mem[at + i] = bytes[i] & 255;
    }
    this.writes++;
    return 'ok';
  }
  // A value block holds a 32-bit number three times, once of them inverted, and a byte four
  // times: only then does the tag count with it. { value, addr } or null.
  valueOf(block) {
    const m = this.mem, at = block * 16;
    const word = (o) => (m[at + o] | (m[at + o + 1] << 8) | (m[at + o + 2] << 16) | (m[at + o + 3] << 24)) | 0;
    if (word(0) !== word(8) || word(4) !== ~word(0) || m[at + 12] !== m[at + 14] || m[at + 13] !== m[at + 15] || m[at + 12] !== (~m[at + 13] & 255)) return null;
    return { value: word(0), addr: m[at + 12] };
  }
  static valueBytes(value, addr) {
    const out = new Uint8Array(16), v = value | 0;
    for (let i = 0; i < 4; i++) { out[i] = (v >> (8 * i)) & 255; out[4 + i] = ~out[i] & 255; out[8 + i] = out[i]; }
    out[12] = out[14] = addr & 255; out[13] = out[15] = ~addr & 255;
    return out;
  }
  // Increment, decrement and restore: the tag takes the number of a value block, changes
  // it and keeps the result ready. Nothing is stored before the transfer.
  load(block, op, delta, useB) {
    const v = (block & 3) === 3 ? null : this.valueOf(block);
    if (!v || !this.may(block, op === 'inc' ? 'inc' : 'dec', useB)) return false;
    this.held = { value: (op === 'inc' ? v.value + delta : op === 'dec' ? v.value - delta : v.value) | 0, addr: v.addr };
    return true;
  }
  transfer(block, useB) {
    if (!this.held || block === 0 || (block & 3) === 3 || !(this.may(block, 'dec', useB) || this.may(block, 'inc', useB))) return false;
    this.mem.set(MifareTag.valueBytes(this.held.value, this.held.addr), block * 16);
    this.held = null;
    this.writes++;
    return true;
  }
}

// The tag that lies on a reader, or null. The tags of a reader are made when first needed.
function tagOn(part, s) {
  if (!(part.props.present === true || s.held)) return null;
  return tagOf(part, s);
}
function tagOf(part, s) {
  const kind = part.props.tag === 'fob' ? 'fob' : 'card';
  if (!s.tags[kind]) s.tags[kind] = new MifareTag(part.id, kind);
  return s.tags[kind];
}

/* ------------------------------------------------------------------ */
/* Infrared remote control codes                                       */
/* ------------------------------------------------------------------ */

// What a remote control sends is light that flashes 36 to 40 thousand times a second, in
// bursts. A code is the list of how long the light is on and off in turn, in microseconds:
// mark, space, mark, ... The remote and the IRremote library make such lists here, and the
// library reads a code back out of the times a receiver measured, as the real one does.
//
// A frame is { protocol, address, command, bits, toggle, repeat }. id is what IRremote calls
// the protocol in decode_type_t; period is the time from one frame to its repeat.
const IR_PROTOCOLS = {
  nec:       { name: 'NEC', id: 8, khz: 38, period: 110000 },
  onkyo:     { name: 'Onkyo', id: 10, khz: 38, period: 110000 },
  samsung:   { name: 'Samsung', id: 19, khz: 38, period: 110000 },
  lg:        { name: 'LG', id: 6, khz: 38, period: 110000 },
  jvc:       { name: 'JVC', id: 5, khz: 38, period: 60000 },
  panasonic: { name: 'Panasonic', id: 11, khz: 37, period: 130000 },
  kaseikyo:  { name: 'Kaseikyo', id: 12, khz: 37, period: 130000 },
  sony:      { name: 'Sony', id: 23, khz: 40, period: 45000 },
  rc5:       { name: 'RC5', id: 17, khz: 36, period: 114000 },
  rc6:       { name: 'RC6', id: 18, khz: 36, period: 107000 },
};
const IR_GAP = 8000;                 // light off for this long ends a frame
const PANASONIC_VENDOR = 0x2002;

const irBits = {
  // a number as bits in the order they are sent
  lsb(value, n) { const out = []; for (let i = 0; i < n; i++) out.push(Math.floor(value / 2 ** i) % 2); return out; },
  msb(value, n) { const out = []; for (let i = n - 1; i >= 0; i--) out.push(Math.floor(value / 2 ** i) % 2); return out; },
  // and back
  fromLsb(bits, at = 0, n = bits.length - at) { let v = 0; for (let i = n - 1; i >= 0; i--) v = v * 2 + bits[at + i]; return v; },
  fromMsb(bits, at = 0, n = bits.length - at) { let v = 0; for (let i = 0; i < n; i++) v = v * 2 + bits[at + i]; return v; },
};

// Pulse distance: every bit is a short mark, and the space after it says 0 or 1.
function irDistance(headMark, headSpace, unit, one, zero, bits) {
  const raw = headMark ? [headMark, headSpace] : [];
  for (const b of bits) raw.push(unit, b ? one : zero);
  raw.push(unit);
  return raw;
}
// Manchester: halves of a bit, light on or off, joined where two of a kind meet.
function irHalves(halves) {
  const raw = [];
  let on = true;
  for (const [level, us] of halves) {
    if (!raw.length && !level) continue;            // dark before the first light is not seen
    if (!!level === on && raw.length) raw[raw.length - 1] += us;
    else { raw.push(us); on = !!level; }
  }
  if (raw.length % 2 === 0) raw.pop();              // nor is the dark after the last
  return raw;
}

const kaseikyoWord = (vendor, address) => {
  let par = vendor ^ (vendor >> 8);
  par = (par ^ (par >> 4)) & 15;
  return ((address & 0xFFF) << 4) | par;
};
const lgSum = (command) => ((command >> 12) + (command >> 8) + (command >> 4) + command) & 15;

// The bits of a frame in the order they go out.
function irFrameBits(f) {
  const a = f.address, c = f.command;
  switch (f.protocol) {
    case 'nec': return [...(a > 0xFF ? irBits.lsb(a, 16) : [...irBits.lsb(a, 8), ...irBits.lsb(~a & 255, 8)]), ...irBits.lsb(c & 255, 8), ...irBits.lsb(~c & 255, 8)];
    case 'onkyo': return [...irBits.lsb(a, 16), ...irBits.lsb(c, 16)];
    case 'samsung': return [...irBits.lsb(a, 16), ...(c > 0xFF ? irBits.lsb(c, 16) : [...irBits.lsb(c, 8), ...irBits.lsb(~c & 255, 8)])];
    case 'lg': return [...irBits.msb(a, 8), ...irBits.msb(c, 16), ...irBits.msb(lgSum(c), 4)];
    case 'jvc': return [...irBits.lsb(a, 8), ...irBits.lsb(c, 8)];
    case 'panasonic': case 'kaseikyo': {
      const vendor = f.protocol === 'panasonic' ? PANASONIC_VENDOR : f.extra & 0xFFFF;
      const word = kaseikyoWord(vendor, a);
      return [...irBits.lsb(vendor, 16), ...irBits.lsb(word, 16), ...irBits.lsb(c & 255, 8), ...irBits.lsb((c ^ word ^ (word >> 8)) & 255, 8)];
    }
    case 'sony': { const n = f.bits || 12; return [...irBits.lsb(c, 7), ...irBits.lsb(a, n - 7)]; }
    case 'rc5': return [1, c & 0x40 ? 0 : 1, f.toggle ? 1 : 0, ...irBits.msb(a, 5), ...irBits.msb(c, 6)];
    case 'rc6': return [1, 0, 0, 0, f.toggle ? 1 : 0, ...irBits.msb(a, 8), ...irBits.msb(c, 8)];
    default: return [];
  }
}

// The marks and spaces of a frame. With repeat: true it is what goes out while a key is
// held: for NEC and LG a short "still down", for JVC the frame without its header, and for
// the others the same frame once more.
function irEncode(f) {
  const bits = f.sent || irFrameBits(f);            // sent: the bits as they are, from a sketch that made them itself
  switch (f.protocol) {
    case 'nec': case 'onkyo': return f.repeat ? [9000, 2250, 560] : irDistance(9000, 4500, 560, 1690, 560, bits);
    case 'lg': return f.repeat ? [9000, 2250, 560] : irDistance(9000, 4200, 560, 1600, 560, bits);
    case 'samsung': return irDistance(4500, 4500, 560, 1690, 560, bits);
    case 'jvc': return f.repeat ? irDistance(0, 0, 525, 1575, 525, bits) : irDistance(8400, 4200, 525, 1575, 525, bits);
    case 'panasonic': case 'kaseikyo': return irDistance(3456, 1728, 432, 1296, 432, bits);
    case 'sony': {
      const raw = [2400];
      for (const b of bits) raw.push(600, b ? 1200 : 600);
      return raw;
    }
    case 'rc5': return irHalves(bits.flatMap((b) => (b ? [[0, 889], [1, 889]] : [[1, 889], [0, 889]])));
    case 'rc6': return irHalves([[1, 2666], [0, 889], ...bits.flatMap((b, i) => { const t = i === 4 ? 889 : 444; return b ? [[1, t], [0, t]] : [[0, t], [1, t]]; })]);
    default: return [];
  }
}

const irNear = (us, want) => Math.abs(us - want) <= want * 0.25 + 60;

// Reads pulse-distance bits from raw[at] on: null when a time fits neither kind of bit.
function irReadDistance(raw, at, unit, one, zero) {
  if ((raw.length - at) % 2 !== 1) return null;
  const bits = [];
  for (let i = at; i + 1 < raw.length; i += 2) {
    if (!irNear(raw[i], unit)) return null;
    if (irNear(raw[i + 1], zero)) bits.push(0);
    else if (irNear(raw[i + 1], one)) bits.push(1);
    else return null;
  }
  return irNear(raw[raw.length - 1], unit) ? bits : null;
}
// The halves of a Manchester code as a text of 1 and 0, one character for every t microseconds.
function irUnits(raw, at, t) {
  let out = '';
  for (let i = at; i < raw.length; i++) {
    const n = Math.round(raw[i] / t);
    if (n < 1 || n > 3 || Math.abs(raw[i] - n * t) > t * 0.3 + 40) return null;
    out += ((i % 2 === 0) ? '1' : '0').repeat(n);
  }
  return out;
}

// Works out what was sent from the times alone. Returns a frame with `sent`, the bits in
// the order they came, or null when the times fit none of the protocols.
function irDecode(raw) {
  const n = raw.length;
  if (n < 3) return null;
  const frame = (protocol, address, command, sent, more) => ({ protocol, address, command, bits: sent.length, sent, repeat: false, toggle: 0, extra: 0, ...more });
  if (n === 3 && irNear(raw[0], 9000) && irNear(raw[1], 2250)) return frame('nec', 0, 0, [], { repeat: true, short: true });
  if ((irNear(raw[0], 9000) || irNear(raw[0], 8400)) && (irNear(raw[1], 4500) || irNear(raw[1], 4200))) {
    const b = irReadDistance(raw, 2, 545, 1640, 545);
    if (!b) return null;
    if (b.length === 32) {
      const a0 = irBits.fromLsb(b, 0, 8), a1 = irBits.fromLsb(b, 8, 8), c0 = irBits.fromLsb(b, 16, 8), c1 = irBits.fromLsb(b, 24, 8);
      const address = a1 === (~a0 & 255) ? a0 : a0 | (a1 << 8);
      if (c1 !== (~c0 & 255)) return frame('onkyo', a0 | (a1 << 8), c0 | (c1 << 8), b);
      return frame('nec', address, c0, b);
    }
    if (b.length === 28) {
      const command = irBits.fromMsb(b, 8, 16);
      return frame('lg', irBits.fromMsb(b, 0, 8), command, b, { msb: true, parity: irBits.fromMsb(b, 24, 4) !== lgSum(command) });
    }
    if (b.length === 16) return frame('jvc', irBits.fromLsb(b, 0, 8), irBits.fromLsb(b, 8, 8), b);
    return null;
  }
  if (irNear(raw[0], 4500) && irNear(raw[1], 4500)) {
    const b = irReadDistance(raw, 2, 560, 1690, 560);
    if (!b || b.length !== 32) return null;
    const c0 = irBits.fromLsb(b, 16, 8), c1 = irBits.fromLsb(b, 24, 8);
    return frame('samsung', irBits.fromLsb(b, 0, 16), c1 === (~c0 & 255) ? c0 : c0 | (c1 << 8), b);
  }
  if (irNear(raw[0], 3456) && irNear(raw[1], 1728)) {
    const b = irReadDistance(raw, 2, 432, 1296, 432);
    if (!b || b.length !== 48) return null;
    const vendor = irBits.fromLsb(b, 0, 16), word = irBits.fromLsb(b, 16, 16), command = irBits.fromLsb(b, 32, 8);
    const bad = (word & 15) !== (kaseikyoWord(vendor, 0) & 15) || irBits.fromLsb(b, 40, 8) !== ((command ^ word ^ (word >> 8)) & 255);
    return frame(vendor === PANASONIC_VENDOR ? 'panasonic' : 'kaseikyo', word >> 4, command, b, { extra: vendor === PANASONIC_VENDOR ? 0 : vendor, parity: bad });
  }
  if (irNear(raw[0], 2400) && irNear(raw[1], 600) && n % 2 === 1) {
    const b = [];
    for (let i = 2; i < n; i += 2) {
      if (i + 1 < n && !irNear(raw[i + 1], 600)) return null;
      if (irNear(raw[i], 600)) b.push(0); else if (irNear(raw[i], 1200)) b.push(1); else return null;
    }
    if (b.length !== 12 && b.length !== 15 && b.length !== 20) return null;
    return frame('sony', irBits.fromLsb(b, 7, b.length - 7), irBits.fromLsb(b, 0, 7), b);
  }
  if (irNear(raw[0], 2666) && irNear(raw[1], 889)) {
    const u = irUnits(raw, 2, 444);
    if (!u) return null;
    const halves = u.padEnd(44, '0');
    if (halves.length !== 44) return null;
    const b = [];
    for (let i = 0, at = 0; i < 21; i++) {
      const w = i === 4 ? 2 : 1, pair = halves.substr(at, 2 * w);
      at += 2 * w;
      if (pair === '1'.repeat(w) + '0'.repeat(w)) b.push(1); else if (pair === '0'.repeat(w) + '1'.repeat(w)) b.push(0); else return null;
    }
    if (b[0] !== 1 || b[1] || b[2] || b[3]) return null;
    return frame('rc6', irBits.fromMsb(b, 5, 8), irBits.fromMsb(b, 13, 8), b, { toggle: b[4], msb: true });
  }
  if (n === 33 && irNear(raw[0], 525)) {
    const b = irReadDistance(raw, 0, 525, 1575, 525);
    if (b && b.length === 16) return frame('jvc', irBits.fromLsb(b, 0, 8), irBits.fromLsb(b, 8, 8), b, { repeat: true });
  }
  const u = irUnits(raw, 0, 889);
  if (u && u.length <= 27) {
    const halves = ('0' + u).padEnd(28, '0');
    const b = [];
    for (let i = 0; i < 28; i += 2) {
      const pair = halves.substr(i, 2);
      if (pair === '01') b.push(1); else if (pair === '10') b.push(0); else return null;
    }
    if (b[0] !== 1) return null;
    return frame('rc5', irBits.fromMsb(b, 3, 5), irBits.fromMsb(b, 8, 6) | (b[1] ? 0 : 0x40), b, { toggle: b[2], msb: true });
  }
  return null;
}

const irCode = {
  PROTOCOLS: IR_PROTOCOLS, GAP: IR_GAP, bits: irBits, frameBits: irFrameBits, encode: irEncode, decode: irDecode,
  // how long a list of marks and spaces lasts
  length: (raw) => raw.reduce((a, b) => a + b, 0),
  // The bits as one number the way the old library gave them, first bit sent on the left
  // (the last 32 when there are more; without the start bits of RC5 and RC6), and the way
  // the library of today has them.
  value: (f) => irBits.fromMsb(f.sent.slice(f.protocol === 'rc5' ? 2 : f.protocol === 'rc6' ? 1 : 0).slice(-32)),
  // What the library makes of times that fit no protocol: a number that is the same
  // whenever the same key comes again.
  hash(raw) {
    let h = 2166136261;
    for (let i = 0; i + 2 < raw.length; i++) {
      const a = raw[i], b = raw[i + 2];
      h = Math.imul(h, 16777619) ^ (b < a * 0.8 ? 0 : a < b * 0.8 ? 2 : 1);
    }
    return h >>> 0;
  },
  rawData: (f) => (f.msb ? irBits.fromMsb(f.sent) : irBits.fromLsb(f.sent)),
  // "Protocol=NEC Address=0x0, Command=0x45": one line for the bench and for the library
  text(f) {
    const hex = (v) => '0x' + v.toString(16).toUpperCase();
    return `${IR_PROTOCOLS[f.protocol].name} ${f.short ? 'repeat' : `address ${hex(f.address)}, command ${hex(f.command)}${f.repeat ? ', repeat' : ''}`}`;
  },
};

PG.sensors = { irCode, Mpu6050, Ds3231, Bme280, Pcf8574, Ads1115, ADS_RANGE, ADS_RATE, ADS_MUX, Ds18b20, MifareTag, tagOn, tagOf, TAG_BLOCKS, crc8, newClock, gravity, fields, stampOf, clockText, altitude, Y2K, ACCEL_LSB, GYRO_LSB, CAL, tFine, pressureOf, humidityOf };
})(globalThis.PG = globalThis.PG || {});

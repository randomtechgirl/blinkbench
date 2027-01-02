// parts.js
// Every part on the bench: where its pins are, how it behaves electrically, and what
// state it keeps while the simulation runs. Drawing lives in art.js, the explanatory
// text in partdocs.js.
//
// Geometry: one breadboard hole spacing (0.1 inch) is PITCH = 20 units. Every pin sits on
// that grid, relative to the part's origin, so parts drop straight into a breadboard.

(function (PG) {
'use strict';

const B = PG.board;
const { VDD, VUSB, BOARDS } = B;
const { Mpu6050, Ds3231, Bme280, Pcf8574, Ads1115, Ds18b20, newClock, gravity, Y2K, irCode } = PG.sensors;

const PITCH = 20;

/* ------------------------------------------------------------------ */
/* Geometry helpers                                                   */
/* ------------------------------------------------------------------ */

function rotate(x, y, rot) {
  switch (((rot % 360) + 360) % 360) {
    case 90: return { x: -y, y: x };
    case 180: return { x: -x, y: -y };
    case 270: return { x: y, y: -x };
    default: return { x, y };
  }
}

function pinPos(part, pin) {
  const r = rotate(pin.x, pin.y, part.rot || 0);
  return { x: part.x + r.x, y: part.y + r.y };
}

function toLocal(part, wx, wy) {
  return rotate(wx - part.x, wy - part.y, 360 - (part.rot || 0));
}

// World-space bounding box of a part.
function partBounds(part) {
  const def = DEFS[part.type];
  // a part whose size is one of its settings (a note) says how large it is itself
  const b = def.boxOf ? def.boxOf(part) : def.box;
  const corners = [rotate(b.x, b.y, part.rot), rotate(b.x + b.w, b.y, part.rot), rotate(b.x, b.y + b.h, part.rot), rotate(b.x + b.w, b.y + b.h, part.rot)];
  const xs = corners.map((c) => c.x + part.x), ys = corners.map((c) => c.y + part.y);
  const x = Math.min(...xs), y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

function pinById(part, id) {
  const def = DEFS[part.type];
  return def.pinMap[id] || null;
}

// The node name used by the circuit solver for a pin.
function pinKey(part, pinId) {
  const def = DEFS[part.type];
  return part.id + ':' + (def.canon ? def.canon(pinId) : pinId);
}

/* ------------------------------------------------------------------ */
/* Shared tables                                                      */
/* ------------------------------------------------------------------ */

const LED_COLORS = {
  red:    { name: 'Red',    vf: 1.8, rs: 12, lens: '#e5352b', glow: '#ff4a3d', dark: '#7a1712' },
  yellow: { name: 'Yellow', vf: 2.0, rs: 12, lens: '#e8b616', glow: '#ffd21f', dark: '#7d6108' },
  green:  { name: 'Green',  vf: 2.1, rs: 12, lens: '#2fae4b', glow: '#4dff7a', dark: '#145a25' },
  blue:   { name: 'Blue',   vf: 2.8, rs: 14, lens: '#2a6fe0', glow: '#4d9bff', dark: '#12357a' },
  white:  { name: 'White',  vf: 2.8, rs: 14, lens: '#e9eef2', glow: '#ffffff', dark: '#8a9197' },
};

// The IR LED: clear with a blue tint, and it needs less voltage than a red one. The glow is
// what a phone camera shows of it.
// An LED does not switch on at its forward voltage: a third of a volt below it a little
// current already flows and it glows faintly. glow is that stretch, as a second, weak
// diode next to the real one.
const LED_GLOW = { below: 0.3, r: 1500 };
const ledDiodes = (c, a, k, vf, rs, ref) => [c.addD(a, k, vf, rs, ref), c.addD(a, k, vf - LED_GLOW.below, LED_GLOW.r, null)];
// { avg, peak } through both of them
const ledCurrent = (c, pair) => { const x = c.current(pair[0]), y = c.current(pair[1]); return { avg: x.avg + y.avg, peak: x.peak + y.peak }; };

// The contact of a push button follows the finger: s.pressed is the finger, s.closed the
// contact. With the bench stopped nothing is left to chatter on, and it rests where it belongs.
function contact(s, ctx, bouncy) {
  if (s.pressed !== s.was) {
    s.was = s.pressed;
    chatter(s, ctx, bouncy, s.pressed, (v) => { s.closed = v; });
  } else if (!ctx.live && s.closed !== s.pressed) {
    s.chat = (s.chat || 0) + 1;
    s.closed = s.pressed;
    ctx.touch();
  }
}

const IR_LED = { name: 'Infrared', vf: 1.2, rs: 6, lens: '#c9d3ea', glow: '#b48cff', dark: '#7f8aa6' };

const RESISTOR_VALUES = [10, 22, 47, 100, 150, 220, 330, 470, 680, 1000, 2000, 2200, 4700, 10000, 22000, 47000, 100000, 1000000];

function formatOhms(r) {
  if (r >= 1e6) return (r / 1e6).toString().replace(/\.0$/, '') + ' MΩ';
  if (r >= 1000) return (r / 1000).toString().replace(/\.0$/, '') + ' kΩ';
  return Math.round(r) + ' Ω';
}

// Capacitance in nanofarads. A ceramic disc has no polarity; an electrolytic can holds a
// thousand times more and must be the right way round.
const CAPS = {
  capacitor: { values: [1, 10, 22, 47, 100, 220, 470, 1000], def: 100, maxV: 50, polar: false },
  elcap: { values: [1000, 4700, 10000, 22000, 47000, 100000, 220000, 470000, 1000000, 2200000, 4700000], def: 100000, maxV: 16, polar: true },
};

function formatFarads(nf) {
  const trim = (x) => String(Number(x.toPrecision(3)));
  return nf < 1000 ? trim(nf) + ' nF' : trim(nf / 1000) + ' µF';
}

// What is printed on a ceramic disc: two digits and a number of zeros, in picofarads.
// 104 is 10 and four zeros: 100 000 pF, which is 100 nF.
function capCode(nf) {
  let v = Math.round(nf * 1000), zeros = 0;
  while (v >= 100) { v = Math.round(v / 10); zeros++; }
  return String(v) + zeros;
}

// An electrolytic can grows with what it holds: { w, h } in bench units.
function canSize(nf) {
  return nf <= 47000 ? { w: 24, h: 30 } : nf <= 470000 ? { w: 30, h: 40 } : { w: 36, h: 50 };
}

const BAND_COLORS = ['#1b1b1b', '#7b4a1e', '#d62a1e', '#ee7b16', '#f2d21b', '#2c9a44', '#2455c9', '#8a3fbf', '#8b8b8b', '#f4f4f4'];
const BAND_NAMES = ['black', 'brown', 'red', 'orange', 'yellow', 'green', 'blue', 'violet', 'grey', 'white'];

// Four-band colour code: two digits, a multiplier, and gold for 5 % tolerance.
function resistorBands(ohms) {
  let exp = 0, v = ohms;
  while (v >= 100) { v /= 10; exp++; }
  const d = Math.round(v);
  const d1 = Math.floor(d / 10), d2 = d % 10;
  return {
    colors: [BAND_COLORS[d1], BAND_COLORS[d2], BAND_COLORS[exp], '#c9a227'],
    names: [BAND_NAMES[d1], BAND_NAMES[d2], BAND_NAMES[exp], 'gold'],
  };
}

function formatAmps(i) {
  const a = Math.abs(i);
  if (a < 1e-6) return '0 mA';
  if (a < 1e-3) return (i * 1e6).toFixed(0) + ' µA';
  if (a < 1) return (i * 1e3).toFixed(a < 0.01 ? 2 : 1) + ' mA';
  return i.toFixed(2) + ' A';
}

function formatVolts(v) {
  if (v === null || v === undefined) return 'not connected';
  return (Math.abs(v) < 0.0005 ? 0 : v).toFixed(2) + ' V';
}

/* ------------------------------------------------------------------ */
/* Breadboard geometry                                                */
/* ------------------------------------------------------------------ */

const BB_COLS = 30;
const BB_ROWS = { tp: 0, tn: 20, a: 60, b: 80, c: 100, d: 120, e: 140, f: 200, g: 220, h: 240, i: 260, j: 280, bp: 320, bn: 340 };
const BB_ROW_BY_Y = Object.fromEntries(Object.entries(BB_ROWS).map(([k, v]) => [v, k]));
const isRail = (row) => row.length === 2;
const railHasHole = (col) => col % 6 !== 5;       // groups of five, like the real thing

function breadboardPins() {
  const pins = [];
  for (const [row, y] of Object.entries(BB_ROWS)) {
    for (let c = 0; c < BB_COLS; c++) {
      if (isRail(row) && !railHasHole(c)) continue;
      pins.push({ id: row + (c + 1), x: c * PITCH, y, hole: true, row, col: c + 1 });
    }
  }
  return pins;
}

function bbCanon(pinId) {
  const m = /^([a-z]+)(\d+)$/.exec(pinId);
  if (!m) return pinId;
  const row = m[1];
  if (isRail(row)) return '#' + row.toUpperCase();
  return (row <= 'e' ? '#T' : '#B') + m[2];
}

// Which hole (pin id) lies at local coordinates, if any.
function bbHoleAt(lx, ly) {
  const col = Math.round(lx / PITCH);
  if (col < 0 || col >= BB_COLS || Math.abs(lx - col * PITCH) > 1.5) return null;
  const y = Math.round(ly / PITCH) * PITCH;
  if (Math.abs(ly - y) > 1.5) return null;
  const row = BB_ROW_BY_Y[y];
  if (!row) return null;
  if (isRail(row) && !railHasHole(col)) return null;
  return row + (col + 1);
}

function describeHole(pinId) {
  const m = /^([a-z]+)(\d+)$/.exec(pinId);
  if (!m) return pinId;
  const row = m[1], col = m[2];
  if (row === 'tp' || row === 'bp') return { title: `${row[0] === 't' ? 'Top' : 'Bottom'} + rail`, text: 'Every hole along this red line is connected. Wire it to 3V3 or VIN once, then take power from anywhere along the rail.' };
  if (row === 'tn' || row === 'bn') return { title: `${row[0] === 't' ? 'Top' : 'Bottom'} − rail`, text: 'Every hole along this blue line is connected. Wire it to GND once, then return to ground from anywhere along the rail.' };
  const half = row <= 'e' ? 'a to e' : 'f to j';
  return { title: `Hole ${row}${col}`, text: `Connected to the other four holes of column ${col}, rows ${half}. The gap in the middle separates the two halves.` };
}

/* ------------------------------------------------------------------ */
/* Notes                                                              */
/* ------------------------------------------------------------------ */

// A note is paper in one of three sizes (bench units, a multiple of two hole steps so that
// its edges lie on the grid) and one of a few colours, the same in both themes.
const NOTE_SIZES = { s: [120, 80], m: [200, 120], l: [280, 200] };
const NOTE_PAPER = { yellow: '#fbe88c', orange: '#fbcf8f', rose: '#f8c6cf', blue: '#bfdcf5', green: '#c6e8b4', white: '#f6f4ee' };
const NOTE_INK = '#2a2822';
const NOTE_FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", "Noto Sans", Arial, sans-serif';
const NOTE_MAX = 600, NOTE_ROWS = 16;

// The text of a note as it is kept: any letters, line breaks, no other control characters.
function noteText(v) {
  const lines = String(v).replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f\u2028\u2029]/g, '').split('\n').slice(0, NOTE_ROWS);
  return [...lines.join('\n')].slice(0, NOTE_MAX).join('');
}

// How wide a piece of text is. Measured where there is a page, estimated where there is none.
let noteInk = null;
function noteWidth(str, size) {
  if (noteInk === null) {
    noteInk = false;
    try { if (typeof document !== 'undefined') noteInk = document.createElement('canvas').getContext('2d') || false; } catch (e) { noteInk = false; }
  }
  if (!noteInk) return str.length * size * 0.55;
  // at one large size, and scaled: widths go with the size, and the hinting of small type is left out
  noteInk.font = `400 100px ${NOTE_FONT}`;
  return noteInk.measureText(str).width * size / 100;
}

// Where the words of a note go: the type is as large as the paper allows, down to a size
// that can still be read, and what does not fit even then ends in an ellipsis.
//   { w, h, paper, ink, font, size, step, pad, lines: [string] }   lines start at (-w/2 + pad, -h/2 + pad)
const noteLayouts = new Map();
function noteLayout(part) {
  const q = part.props || {};
  const key = `${q.size}|${q.color}|${q.text}`;
  let out = noteLayouts.get(key);
  if (out) return out;
  const [w, h] = NOTE_SIZES[q.size] || NOTE_SIZES.m;
  const pad = 10, room = w - pad * 2 - 2;
  const wrap = (size) => {
    const lines = [];
    for (const para of noteText(q.text === undefined ? '' : q.text).split('\n')) {
      let line = '';
      for (const word of para.split(/(\s+)/)) {
        if (noteWidth(line + word, size) <= room) { line += word; continue; }
        if (line.trim()) { lines.push(line.replace(/\s+$/, '')); line = ''; }
        if (/^\s+$/.test(word)) continue;
        // a word that is longer than the line is cut where the line ends
        let rest = word;
        while (noteWidth(rest, size) > room) {
          let n = 1;
          const chars = [...rest];
          while (n < chars.length && noteWidth(chars.slice(0, n + 1).join(''), size) <= room) n++;
          lines.push(chars.slice(0, n).join(''));
          rest = chars.slice(n).join('');
        }
        line = rest;
      }
      lines.push(line.replace(/\s+$/, ''));
    }
    return lines;
  };
  const SIZES = [15, 13, 11.5, 10, 9];
  let size = SIZES[0], step = 0, lines = [];
  for (const s of SIZES) {
    size = s; step = Math.round(s * 1.3 * 10) / 10;
    lines = wrap(s);
    if (lines.length * step <= h - pad * 2 + 1) break;
  }
  const fit = Math.max(1, Math.floor((h - pad * 2 + 1) / step));
  if (lines.length > fit) {
    lines = lines.slice(0, fit);
    let last = lines[fit - 1];
    while (last && noteWidth(last + '…', size) > room) last = [...last].slice(0, -1).join('');
    lines[fit - 1] = last + '…';
  }
  out = { w, h, paper: NOTE_PAPER[q.color] || NOTE_PAPER.yellow, ink: NOTE_INK, font: NOTE_FONT, size, step, pad, lines };
  if (noteLayouts.size > 300) noteLayouts.clear();
  noteLayouts.set(key, out);
  return out;
}

/* ------------------------------------------------------------------ */
/* Part definitions                                                   */
/* ------------------------------------------------------------------ */

// Heat. Every part that can cook itself has one temperature. With a steady load it settles
// at AMBIENT + watts * rise, and it gets most of the way there within tau seconds. Past
// `hot` it is running hotter than is good for it, at `max` it gives up. A slight overload
// therefore takes a while to do damage, and a gross one takes a moment.
const AMBIENT = 25;
const THERMAL = {
  led:      { rise: 1200, tau: 2.5, hot: 85, max: 150 },   // 5 mm LED: fine at 20 mA, hot from 25 mA, gone past 45 mA
  irled:    { rise: 250, tau: 2.5, hot: 75, max: 100 },    // IR LED: fine at 100 mA, gone near 200 mA
  rgbled:   { rise: 800, tau: 3,   hot: 85,  max: 150 },
  resistor: { rise: 320, tau: 6,   hot: 120, max: 250 },   // quarter-watt carbon film
  pot:      { rise: 300, tau: 5,   hot: 85,  max: 160 },
  diode:    { rise: 90,  tau: 4,   hot: 110, max: 175 },   // 1N4007: a good watt, about 1 A
  npn:      { rise: 200, tau: 3,   hot: 100, max: 150 },   // TO-92: 625 mW
  pnp:      { rise: 200, tau: 3,   hot: 100, max: 150 },
  nmos:     { rise: 62,  tau: 8,   hot: 110, max: 175 },   // TO-220 without a heat sink: about 2 W
  sevenseg: { rise: 1200, tau: 2.5, hot: 85, max: 150 },   // for each of its eight LEDs
  l298n:    { rise: 19,  tau: 25,  hot: 95,  max: 150 },   // with the heat sink the module comes with
};

const settlesAt = (th, watts) => AMBIENT + watts * th.rise;

// Moves a part's temperature on by dtUs. Returns true at the moment it burns out.
function warm(s, th, ctx, dtUs) {
  if (!ctx.live) { s.temp = AMBIENT; s.watts = 0; return false; }
  if (s.temp === undefined) s.temp = AMBIENT;
  if (dtUs <= 0) return false;
  const goal = settlesAt(th, s.burned ? 0 : s.watts || 0);
  s.temp += (goal - s.temp) * (1 - Math.exp(-dtUs / 1e6 / th.tau));
  if (s.burned || s.temp < th.max) return false;
  s.burned = true;
  s.temp = th.max;
  s.watts = 0;
  ctx.again();
  return true;
}

// 0 while a part is comfortable, 1 when it is about to give up.
function heatLevel(type, s) {
  const th = THERMAL[type];
  if (!th || s.temp === undefined) return 0;
  return Math.max(0, Math.min(1, (s.temp - th.hot) / (th.max - th.hot)));
}

const formatTemp = (t) => `${Math.round(t)} °C`;

// What a measurement is off by: mostly a little, now and then up to one and a half times amp.
const noise = (amp) => (Math.random() + Math.random() + Math.random() - 1.5) * amp;

// A mechanical contact does not change over once. It chatters for a millisecond or two
// before it rests: more when it closes than when it opens. set(closed) is called for
// every change, the first one now and the last one with the state it ends in.
function chatter(s, ctx, bouncy, closed, set) {
  const turn = s.chat = (s.chat || 0) + 1;       // a newer change of the contact overrides this one
  const put = (v) => { if (s.chat === turn) { set(v); ctx.touch(); } };
  put(closed);
  if (!bouncy || !ctx.live) return;
  let t = 0;
  for (let n = closed ? 1 + Math.floor(Math.random() * 4) : Math.floor(Math.random() * 3); n > 0; n--) {
    t += 40 + Math.random() * 500;
    ctx.at(t, () => put(!closed));
    t += 40 + Math.random() * (closed ? 700 : 250);
    ctx.at(t, () => put(closed));
  }
}
// The ball of a tilt switch rolls and hops before it rests: it makes and breaks the contact
// for ten milliseconds and more, far longer than a push button bounces.
function rattle(s, ctx, bouncy, closed, set) {
  const turn = s.chat = (s.chat || 0) + 1;
  const put = (v) => { if (s.chat === turn) { set(v); ctx.touch(); } };
  put(closed);
  if (!bouncy || !ctx.live) return;
  let t = 0;
  for (let n = 3 + Math.floor(Math.random() * 6); n > 0; n--) {
    t += 300 + Math.random() * 2200;
    ctx.at(t, () => put(!closed));
    t += 200 + Math.random() * 1800;
    ctx.at(t, () => put(closed));
  }
}
const formatWatts = (w) => (w < 1 ? `${Math.round(w * 1000)} mW` : `${w.toFixed(1)} W`);

// The message for a part that is, or will get, hotter than it should. `cause` says what heats it.
function heatProblem(type, part, s, ctx, cause) {
  const th = THERMAL[type];
  const goal = settlesAt(th, s.watts || 0);
  if (goal >= th.max) ctx.problem(`heat-${part.id}`, 'error', `${ctx.label(part)} is overheating: ${cause}. It is heading for ${goal > 999 ? 'far more than its limit' : formatTemp(goal)} and gives up at about ${th.max} °C, so it burns out within seconds.`, part.id);
  else if (goal >= th.hot) ctx.problem(`heat-${part.id}`, 'warn', `${ctx.label(part)} runs hot: ${cause}. It settles near ${formatTemp(goal)}, which it survives, but not happily.`, part.id);
}

// Light over a frame. A sketch can switch an LED faster than the bench is drawn: every state
// the circuit is solved in counts for as long as it lasted (slice), and what is drawn is the
// average (frame). q holds the sums; lum is what the LED gives in the circuit as it is now.
function lightAdd(q, lum, dtUs) { q.lumSum = (q.lumSum || 0) + lum * dtUs; q.lumT = (q.lumT || 0) + dtUs; }
function lightTake(q, lum) {
  const v = q.lumT > 0 ? q.lumSum / q.lumT : lum;
  q.lumSum = 0; q.lumT = 0;
  return v;
}

// True when an LED gave light within the last half second. A display that is multiplexed
// has its LEDs the wrong way round half of the time, and that is how it is meant to be.
const shoneLately = (s, ctx) => s.litAt !== undefined && ctx.now - s.litAt < 500000;

// Adds the supply load of a module and records whether it has enough voltage.
function powerLoad(part, c, key, s, vcc, gnd, ohms) {
  c.addR(key(vcc), key(gnd), ohms, null, true);
}

function supplyVoltage(c, key, vcc, gnd) {
  const a = c.voltage(key(vcc)), b = c.voltage(key(gnd));
  if (a === null || b === null) return 0;
  return a - b;
}

function setPowered(s, ok, ctx) {
  if (!!s.powered !== ok) { s.powered = ok; ctx.again(); }
}

const row = (ids, descs, y = 0, pitch = PITCH) => ids.map((id, i) => ({ id, x: i * pitch, y, ...(descs[i] || {}) }));

// How many other elements meet a pin. 0 means the pin leads nowhere.
function linksAt(c, pinKey, self) {
  const n = c.node(pinKey);
  if (n === null) return 0;
  let count = 0;
  for (const e of c.elements) if (e !== self && (e.na === n || e.nb === n || e.nc === n)) count++;
  return count;
}

// The contacts of a rotary encoder through one click, clockwise: [CLK closed, DT closed].
const ENCODER_PHASES = [[0, 0], [1, 0], [1, 1], [0, 1]];

// The I2C sensors keep their chip (sensors.js) in s.dev. It is made when the part first
// gets power, and it forgets its registers when the power goes.
function chipPower(part, s) {
  if (!s.powered) { if (s.dev && s.hadPower) s.dev.reset(); s.hadPower = false; return; }
  if (!s.dev) s.dev = DEFS[part.type].makeChip(part, s);
  s.hadPower = true;
}
// The reset of one board does not take the power from a sensor: its chip stays as it is.
function carryChip(part, old, s, fresh) { if (!fresh && old.dev) { s.dev = old.dev; s.hadPower = old.hadPower; } }

// Every GPIO, of any board, on the two bus lines of an I2C part.
function busPins(c, key, s, ctx) {
  s.sda = ctx.pinsOn(key('SDA'));
  s.scl = ctx.pinsOn(key('SCL'));
}

// The 4 x 4 keypad: what is printed on its keys, row by row, where the middle of the first
// key is on the part and how far it is to the next one, and what a closed contact measures.
const KEYPAD = { keys: ['123A', '456B', '789C', '*0#D'], x0: 4, y0: -222, dx: 44, dy: 46, w: 36, h: 36, ohms: 100 };

// The LEDs of a 7-segment digit, in the order every list about them has.
const SEGMENTS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'DP'];

// Their outlines for the drawings, upright, in a field 13 wide and 18 high with (0, 0) at
// the top left: a bar is a list of corners, the point { cx, cy, r }.
const SEG_SHAPE = (() => {
  const t = 1, len = 3.7;      // half the thickness of a bar, half its length
  const bar = (cx, cy, flat) => [[-len, 0], [-len + t, -t], [len - t, -t], [len, 0], [len - t, t], [-len + t, t]]
    .map(([a, b]) => (flat ? [cx + a, cy + b] : [cx + b, cy + a]));
  return {
    A: bar(5, 1, true), B: bar(9, 5, false), C: bar(9, 13, false), D: bar(5, 17, true),
    E: bar(1, 13, false), F: bar(1, 5, false), G: bar(5, 9, true), DP: { cx: 11.7, cy: 17, r: 1 },
  };
})();

// 28BYJ-48: a small stepper motor behind a gearbox. 4096 half steps turn the shaft once,
// the rotor follows at up to 1100 of them a second (about 16 turns a minute), and each of
// the four coils is 50 ohms on its 5 V.
const STEPPER = { perTurn: 4096, speed: 1100, coil: 50, minV: 4.5 };

// Where the coils that are on pull the rotor to, in half steps from 0 to 8. The coils sit a
// quarter of a cycle apart, so two neighbours pull to the place between them. null: no coil
// is on, or the ones that are on pull against each other.
function stepperField(mask) {
  let x = 0, y = 0;
  for (let i = 0; i < 4; i++) if (mask & (1 << i)) { x += [1, 0, -1, 0][i]; y += [0, 1, 0, -1][i]; }
  if (!x && !y) return null;
  return ((Math.atan2(y, x) / (Math.PI / 4)) + 8) % 8;
}

// Moves the rotor on to the time `now` (microseconds on the bench): it goes to where the
// field pulls it, as fast as it can.
function stepperRun(s, now) {
  const dt = s.at === null ? 0 : Math.max(0, now - s.at);
  if (s.at === null || now > s.at) s.at = now;
  if (!dt) return;
  for (let i = 0; i < 4; i++) if (s.powered && (s.seen >> i) & 1) s.acc[i] += dt;
  s.accT += dt;
  if (s.goal === null) return;
  const d = s.goal - s.rotor, max = (STEPPER.speed * dt) / 1e6;
  s.rotor = Math.abs(d) <= max ? s.goal : s.rotor + Math.sign(d) * max;
}

// The coils have changed. The rotor is pulled to the place of rest nearest to where it is.
// `field` counts where the sketch means it to go, the short way round from the last place.
// When the rotor has fallen more than half a cycle behind, the nearest place of rest is
// no longer that one: steps are lost.
function stepperPull(part, s, ctx) {
  s.seen = s.mask;
  const short = (x) => { const d = ((x % 8) + 8) % 8; return d > 4 ? d - 8 : d; };
  const f = s.powered ? stepperField(s.mask) : null;
  const d = f === null ? null : short(f - s.rotor);
  if (d === null || Math.abs(d) > 3.999) {
    // nothing pulls, or it pulls both ways at once: the gearbox holds the shaft where it is
    s.goal = null;
    if (d !== null) s.field = s.rotor + d;
    else if (s.powered && s.mask && ++s.cancel === 8) {
      ctx.sticky(`stepper-order-${part.id}`, 'warn', `${ctx.label(part)} only twitches: two coils that pull against each other are on at the same time (IN1 with IN3, or IN2 with IN4). The Stepper library wants the four pins in the order IN1, IN3, IN2, IN4: Stepper motor(2048, in1, in3, in2, in4).`, part.id);
    }
    return;
  }
  const goal = s.rotor + d;
  s.field += short(f - s.field);
  if (Math.abs(goal - s.field) > 0.01) {
    s.field = goal;
    if (++s.lost === 3) {
      ctx.sticky(`stepper-fast-${part.id}`, 'warn', `${ctx.label(part)} loses steps: its coils change faster than the rotor can follow, so it stutters and no longer ends up where the sketch counts it to be. A 28BYJ-48 manages about 15 turns a minute. With the Stepper library use setSpeed(15) or less, with AccelStepper setMaxSpeed(1000) for half steps and 500 for full steps; in your own code leave 2 ms between two steps.`, part.id);
    }
  }
  s.goal = goal;
}

/* ------------------------------------------------------------------ */
/* Capacitors                                                         */
/* ------------------------------------------------------------------ */

// Both kinds: a charge that the solver sees as a voltage, and that moves on between two
// solutions (capStep in circuit.js). `vc` is that voltage, the first pin positive.
const CAP_STRESS = 30;      // volt-seconds of abuse a capacitor takes: some ten seconds the wrong way round on 5 V
function capDef(kind) {
  const o = CAPS[kind];
  const [a, b] = o.polar ? ['P', 'N'] : ['1', '2'];
  const farads = (part) => (Number(part.props.nf) || o.def) * 1e-9;
  return {
    name: o.polar ? 'Electrolytic capacitor' : 'Ceramic capacitor', des: 'C', cat: 'basics', cap: o, farads,
    blurb: o.polar
      ? 'Stores a lot of charge: smooths a supply, or keeps something going for a moment. Mind the stripe.'
      : 'Stores a little charge: steadies a supply pin, or rounds off a fast signal. No polarity.',
    box: o.polar ? { x: -14, y: -72, w: 48, h: 78 } : { x: -10, y: -46, w: 40, h: 52 },
    pins: o.polar ? [
      { id: 'P', x: 0, y: 0, label: 'Plus (+)', desc: 'The longer leg. It goes to the more positive side of the circuit.' },
      { id: 'N', x: PITCH, y: 0, label: 'Minus (−)', desc: 'The shorter leg, under the stripe on the can. It goes towards GND.' },
    ] : [
      { id: '1', x: 0, y: 0, label: 'Lead 1', desc: 'A ceramic capacitor has no polarity. Either way round works.' },
      { id: '2', x: PITCH, y: 0, label: 'Lead 2', desc: 'A ceramic capacitor has no polarity. Either way round works.' },
    ],
    props: {
      nf: { label: 'Capacitance', kind: 'select', options: Object.fromEntries(o.values.map((v) => [v, formatFarads(v)])), def: o.def, number: true },
    },
    initSim: () => ({ vc: 0, i: 0, stress: 0, burst: false }),
    // a burst capacitor is an open circuit
    circuit(part, c, key, s) { s.el = s.burst ? null : c.addC(key(a), key(b), farads(part), s.vc, part); },
    after(part, c, key, s, ctx) {
      s.i = s.el ? c.current(s.el).avg : 0;       // positive while it charges
      if (!s.el) return;
      const name = ctx.label(part);
      if (o.polar && s.vc < -1) {
        ctx.problem(`rev-${part.id}`, 'warn', `${name} is in backwards: its minus leg, the one under the stripe, is ${formatVolts(-s.vc)} above its plus leg. An electrolytic capacitor that is charged the wrong way round heats up and bursts. Turn it round.`, part.id);
      } else if (Math.abs(s.vc) > o.maxV) {
        ctx.problem(`over-${part.id}`, 'warn', `${name} has ${formatVolts(Math.abs(s.vc))} across it and is rated for ${o.maxV} V. It does not take that for long.`, part.id);
      }
    },
    frame(part, s, ctx, dtUs) {
      if (!ctx.live || s.burst) return;
      // volts beyond what it takes, times seconds
      const wrong = (o.polar ? Math.max(0, -s.vc - 1) : 0) + Math.max(0, Math.abs(s.vc) - o.maxV);
      s.stress = Math.max(0, s.stress + (wrong > 0 ? wrong : -0.5) * (dtUs / 1e6));
      if (s.stress < CAP_STRESS) return;
      const why = Math.abs(s.vc) > o.maxV ? `${formatVolts(Math.abs(s.vc))} are more than the ${o.maxV} V it is rated for` : `it was charged the wrong way round, to ${formatVolts(-s.vc)}`;
      s.burst = true;
      s.vc = 0;
      ctx.again();
      ctx.sticky(`burst-${part.id}`, 'error', `${ctx.label(part)} burst: ${why}. ${o.polar ? 'The plus leg, the longer one, goes to the more positive side. ' : ''}It no longer holds any charge. Press Compile to fit a new one.`, part.id);
    },
  };
}

/* ------------------------------------------------------------------ */
/* Transistors                                                        */
/* ------------------------------------------------------------------ */

// Both bipolar types in a TO-92 case, flat side towards you: emitter, base, collector.
const BJT = {
  npn: { model: '2N2222', pnp: false, beta: 150, vbe: 0.65, rbe: 8, vsat: 0.1, rsat: 1, icMax: 0.6 },
  pnp: { model: '2N3906', pnp: true, beta: 150, vbe: 0.65, rbe: 8, vsat: 0.1, rsat: 2, icMax: 0.2 },
};
// IRLZ44N: fully on from a 3.3 V pin, about 0.05 ohms then
const FET = { model: 'IRLZ44N', vth: 1.5, k: 11 };

function bjtDef(kind) {
  const o = BJT[kind], th = THERMAL[kind], pol = o.pnp ? -1 : 1;
  const far = o.pnp ? 'the positive supply' : 'GND';
  return {
    name: `${o.pnp ? 'PNP' : 'NPN'} transistor (${o.model})`, des: 'Q', cat: 'power', bjt: o,
    blurb: o.pnp
      ? 'A small current out of the base switches a larger one. Sits between the supply and the load.'
      : 'A small current into the base switches a larger one. Sits between the load and GND.',
    box: { x: -12, y: -52, w: 64, h: 58 },
    pins: [
      { id: 'E', x: 0, y: 0, label: 'Emitter', desc: `The left leg with the flat side towards you. Connect it to ${far}.` },
      { id: 'B', x: PITCH, y: 0, label: 'Base', desc: `The middle leg, the control input. Through a resistor of about 1 kΩ to the GPIO. ${o.pnp ? 'LOW switches the transistor on.' : 'HIGH switches the transistor on.'}` },
      { id: 'C', x: PITCH * 2, y: 0, label: 'Collector', desc: `The right leg. Connect it to the load; the other side of the load goes to ${o.pnp ? 'GND' : 'the positive supply'}.` },
    ],
    initSim: () => ({ ib: 0, ic: 0, ibPeak: 0, icPeak: 0, vce: 0, mode: 'off', watts: 0, temp: AMBIENT, burned: false }),
    // a burned transistor is an open circuit
    circuit(part, c, key, s) { s.el = s.burned ? null : c.addQ(key('B'), key('C'), key('E'), o, part); },
    after(part, c, key, s, ctx) {
      if (!s.el) { s.ib = 0; s.ic = 0; s.ibPeak = 0; s.icPeak = 0; s.vce = 0; s.watts = 0; s.mode = 'off'; return; }
      const ib = c.current(s.el, 'b'), ic = c.current(s.el);
      s.ib = Math.max(0, ib.avg * pol); s.ibPeak = Math.max(0, ib.peak * pol);
      s.ic = Math.max(0, ic.avg * pol); s.icPeak = Math.max(0, ic.peak * pol);
      // what counts for a switch is the part of a PWM cycle in which it is on
      const vb = c.onVoltage(key('B')) * pol, vc = c.onVoltage(key('C')) * pol, ve = c.onVoltage(key('E')) * pol;
      s.vce = vc - ve;
      s.mode = ['off', 'active', 'saturated', 'idle'][c.all.states[c.stateIndex(s.el)]];
      // what is lost across collector and emitter, and in the base, turns into heat
      s.watts = c.mean((sol, v) => Math.abs((v(key('C')) - v(key('E'))) * c.currentIn(s.el, sol, null))
        + Math.abs((v(key('B')) - v(key('E'))) * c.currentIn(s.el, sol, null, 'b')));
      const name = ctx.label(part);
      if (s.ibPeak > 0.02) {
        ctx.problem(`base-${part.id}`, 'warn', `${formatAmps(s.ibPeak)} flow ${o.pnp ? 'out of' : 'into'} the base of ${name}. A base is a diode and limits nothing by itself: put a resistor of about 1 kΩ between the GPIO and the base.`, part.id);
      }
      if (s.mode === 'off' && vb - vc > o.vbe && ve - vc > 0.3) {
        ctx.problem(`swap-${part.id}`, 'info', `${name} looks swapped: its collector is on the ${o.pnp ? 'positive' : 'ground'} side and its emitter on the side of the load. With the flat side towards you the legs are emitter, base, collector. Turn it round.`, part.id);
      } else if (s.mode === 'active' && s.icPeak > 0.002 && s.vce > 1) {
        ctx.problem(`half-${part.id}`, 'info', `${name} is only partly on: ${formatAmps(s.ibPeak)} at the base let ${formatAmps(s.icPeak)} through, and ${s.vce.toFixed(1)} V stay across the transistor instead of reaching the load. To use it as a switch, make the base resistor smaller.`, part.id);
      }
      // 3.3 V at the base of a PNP whose emitter sits on 5 V is still more than 0.65 V below the emitter
      if (o.pnp && s.ib > 1e-5 && linksAt(c, key('C'), s.el)) {
        const high = ctx.pinsOn(key('B')).find((r) => { const d = r.rt && r.rt.drive(r.gpio); return d && !d.pwm && d.r <= 1000 && d.v > VDD - 0.2; });
        const vee = c.voltage(key('E'));
        if (high && vee > VDD + 0.4) {
          ctx.problem(`pnp-on-${part.id}`, 'info', `${name} stays on although ${high.name} is HIGH: its emitter is at ${vee.toFixed(1)} V, and 3.3 V at the base is still ${(vee - VDD).toFixed(1)} V below that. A GPIO can only switch a PNP off on a 3.3 V supply. For a higher supply, let an NPN transistor pull the base.`, part.id);
        }
      }
      heatProblem(kind, part, s, ctx, `${formatAmps(s.icPeak)} through it with ${s.vce.toFixed(1)} V across turn into ${formatWatts(s.watts)} of heat`);
      if (s.icPeak > o.icMax && settlesAt(th, s.watts) < th.hot) {
        ctx.problem(`over-${part.id}`, 'warn', `${name} carries ${formatAmps(s.icPeak)}, and a ${o.model} is rated for ${formatAmps(o.icMax)}. Use the MOSFET for a load this size.`, part.id);
      }
    },
    frame(part, s, ctx, dtUs) {
      const watts = s.watts;
      if (warm(s, th, ctx, dtUs)) {
        ctx.sticky(`burn-${part.id}`, 'error', `${ctx.label(part)} burned out: ${formatWatts(watts)} of heat is more than its small case gets rid of. It no longer conducts. Press Compile to fit a new one.`, part.id);
      }
    },
  };
}

// The supply of a board. r: what the source loses inside; limit: the most it gives, in
// amperes; dropout: what the regulator needs between VIN and 3V3; brownout: below this the
// chip resets itself.
const RAILS = { vin: { r: 0.15, limit: 1.0 }, v33: { r: 0.05, limit: 0.6 }, dropout: 1.0, brownout: 2.6 };
// The protection diodes of a GPIO. max: the current one takes for good; dose: ampere-seconds
// beyond that until the pin is damaged.
const CLAMP = { vf: 0.6, rs: 25, max: 0.02, dose: 0.01 };

// The part for one board of board.js. Every board behaves the same way electrically; they
// differ in their pins, in the GPIO behind the BOOT button and in the kind of LED.
function boardDef(b) {
  const W = b.rowGap;
  const boot = b.PIN_ID_BY_GPIO[b.boot];
  return {
    name: b.name, des: 'ESP', cat: 'board', board: b,
    blurb: b.blurb,
    box: b.box,
    pins: b.HEADER.map((p) => ({ id: p.id, x: p.side === 'L' ? 0 : W, y: p.index * PITCH, header: p })),
    links: b.links,
    // v33: what the regulator makes of VIN; vdd: what is left of it at the 3V3 pin, which is
    // what the chip runs on; brown: too little for the chip; dead: the GPIOs that are damaged
    initSim: () => ({ boot: false, en: false, led: 0, rgb: [0, 0, 0], power: false, v33: VDD, vdd: VDD, brown: false, dead: {}, hurt: {}, clamp: {}, inject: {} }),
    // a pin that is damaged stays damaged through a reset; only Compile brings a new board
    carry(part, old, s, fresh) { if (!fresh && old.dead) s.dead = old.dead; },
    circuit(part, c, key, s, ctx) {
      // a board that was put on the bench while the others run has no sketch yet: it stays dark
      const rt = ctx.rt;
      s.clamp = {};
      if (!rt) return;
      if (ctx.chip) ctx.chip.dead = s.dead;
      const gnd = key(b.gnd), id = part.id;
      // USB gives 5 V through a cable and the fuse of the board, and about an ampere at most.
      // The regulator makes 3.3 V of it while VIN leaves it a volt of headroom, 0.6 A at most.
      c.addSupply(key('VIN'), gnd, VUSB, RAILS.vin.r, RAILS.vin.limit, { kind: 'rail', part: id, name: b.vinLabel, pin: 'VIN', limit: RAILS.vin.limit });
      c.addSupply(key('3V3'), gnd, s.v33, RAILS.v33.r, RAILS.v33.limit, { kind: 'rail', part: id, name: '3V3', pin: '3V3', limit: RAILS.v33.limit });
      c.addV(key('EN'), gnd, s.vdd, 10000, { kind: 'pull' });
      if (s.en) c.addR(key('EN'), gnd, 1, null, true);
      c.addV(key(boot), gnd, s.vdd, 10000, { kind: 'pull' });
      if (s.boot) c.addR(key(boot), gnd, 1, null, true);
      // a HIGH pin is as high as the supply of the chip
      const high = s.vdd / VDD;
      for (const n of Object.keys(rt.pins)) {
        const gpio = Number(n);
        const d = rt.drive(gpio);
        if (!d || s.dead[gpio]) continue;
        c.addV(key(b.PIN_ID_BY_GPIO[gpio]), gnd, d.v * high, d.r, { kind: 'gpio', part: id, gpio }, d.pwm ? { duty: d.duty, freq: d.freq, gpio, part: id } : null);
      }
      // Every pin has two protection diodes inside the chip, one up to its supply and one
      // from GND: a voltage beyond either is held there, and the current of that goes
      // through the diode. Only the pins with a wire on them need looking at.
      const wired = ctx.wired(id);
      for (const p of b.HEADER) {
        if (p.kind !== 'gpio' || !wired.has(p.id) || s.dead[p.gpio]) continue;
        s.clamp[p.gpio] = { id: p.id, up: c.addD(key(p.id), key('3V3'), CLAMP.vf, CLAMP.rs, null), down: c.addD(gnd, key(p.id), CLAMP.vf, CLAMP.rs, null) };
      }
    },
    after(part, c, key, s, ctx) {
      // with several boards on the bench a message says which one it means
      const mine = ctx.several ? ` of ${ctx.label(part)}` : '';
      // rails and pins: overloads, shorts, and 5 V where it must not be
      for (const e of c.elements) {
        if (e.t !== 'V' || !e.ref || e.ref.part !== part.id) continue;
        const i = -c.current(e).peak;      // positive = current leaving the source
        if (e.ref.kind === 'rail') {
          // at its limit the supply gives what it has, and the voltage is what the load leaves of it
          const v = c.minVoltage(key(e.ref.pin));
          if (i >= e.ref.limit * 0.999 && v < e.v - 0.3) {
            if (v < 1) {
              ctx.problem(`short-${e.ref.name}-${part.id}`, 'error', `Short circuit: something connects ${e.ref.name}${mine} to GND with almost no resistance. All of the ${formatAmps(e.ref.limit)} the board can give there flow into it, and the voltage has collapsed to ${v.toFixed(1)} V. Look for the red wires.`, part.id);
            } else {
              ctx.problem(`short-${e.ref.name}-${part.id}`, 'error', `Overload: the parts on ${e.ref.name}${mine} ask for more than the ${formatAmps(e.ref.limit)} the board can give there, so the voltage has fallen to ${v.toFixed(1)} V. Look for the red wires.`, part.id);
            }
          }
          if (e.ref.name === '3V3') s.i3v3 = i; else s.ivin = i;
        } else if (e.ref.kind === 'gpio') {
          const a = Math.abs(i), n = e.ref.gpio;
          // what is left at the pin of the level it drives: next to nothing means a short,
          // more means a load that is too heavy for a pin, which is a different mistake
          const lost = a * e.r, left = i > 0 ? Math.max(0, e.v - lost) : lost;
          const short = i > 0 ? left < 0.3 : left > s.vdd - 0.3;
          if (a > 0.08 && short) ctx.problem(`gpio-short-${n}-${part.id}`, 'error', `GPIO${n}${mine} is shorted: ${formatAmps(a)} through one pin. The pin is connected straight to ${i > 0 ? 'GND' : 'a supply rail or to a pin that drives the other way'} with no resistor in between.`, part.id);
          else if (a > 0.08) ctx.problem(`gpio-short-${n}-${part.id}`, 'error', `GPIO${n}${mine} is overloaded: ${formatAmps(a)} through one pin, twice what it is rated for. What the pin ${i > 0 ? 'feeds' : 'pulls LOW'} has too little resistance for it, so it only gets ${i > 0 ? 'up' : 'down'} to ${left.toFixed(1)} V. Let the pin switch a transistor, or put a resistor in series.`, part.id);
          else if (a > 0.04) ctx.problem(`gpio-over-${n}-${part.id}`, 'warn', `GPIO${n}${mine} carries ${formatAmps(a)}. A pin is rated for 40 mA at most, and 20 mA or less is the sensible target. Add or increase a series resistor.`, part.id);
        }
      }
      // what is pushed into a pin from outside, beyond its supply or below GND
      s.inject = {};
      for (const [n, d] of Object.entries(s.clamp)) {
        const up = c.current(d.up).peak, down = c.current(d.down).peak;
        const i = Math.max(up, down);
        if (i < 1e-4) continue;
        s.inject[n] = i;
        const what = up >= down
          ? `A voltage above the 3.3 V of the chip is on GPIO${n}${mine}: ${formatAmps(i)} flow through the protection diode of the pin into the supply, which holds the pin at ${c.peakVoltage(key(d.id)).toFixed(1)} V. ${b.chip} pins are not 5 V tolerant.`
          : `GPIO${n}${mine} is pulled below GND: ${formatAmps(i)} flow through the protection diode of the pin.`;
        if (i > CLAMP.max) ctx.problem(`inject-${n}-${part.id}`, 'error', `${what} That is more than the diode takes: the pin is being damaged.`, part.id);
        else ctx.sticky(`over-${n}-${part.id}`, 'warn', `${what} The diode survives a little of that, but it is not there for it. ${up >= down ? 'Use a voltage divider (for example 1 kΩ in series and 2 kΩ to GND).' : 'Join the grounds, and keep negative voltages away from the pins.'}`, part.id);
      }
      // the regulator, and what the chip gets
      const vin = c.minVoltage(key('VIN'));
      const v33 = Math.round(Math.max(0, Math.min(VDD, (vin === null ? VUSB : vin) - RAILS.dropout)) * 20) / 20;
      const at = c.minVoltage(key('3V3'));
      const vdd = Math.round(Math.max(0, at === null ? v33 : at) * 20) / 20;
      if (v33 !== s.v33 || vdd !== s.vdd) { s.v33 = v33; s.vdd = vdd; ctx.again(); }
      s.brown = vdd < RAILS.brownout;
      const ven = c.voltage(key('EN'));
      // without a supply the pull-up of EN has nothing to pull to: that is the brownout, not the button
      s.enLow = !s.brown && ven !== null && ven < 0.9;
    },
    frame(part, s, ctx, dtUs) {
      const rt = ctx.rt;
      // A protection diode is good for a few milliamperes. More than it takes, for longer
      // than a moment, and the pin is gone.
      for (const [n, i] of Object.entries(s.inject)) {
        if (i <= CLAMP.max || s.dead[n] || !ctx.live) continue;
        s.hurt[n] = (s.hurt[n] || 0) + (i - CLAMP.max) * (dtUs / 1e6);
        if (s.hurt[n] < CLAMP.dose) continue;
        s.dead[n] = true;
        ctx.again();
        ctx.sticky(`dead-${n}-${part.id}`, 'error', `GPIO${n}${ctx.several ? ` of ${ctx.label(part)}` : ''} is damaged: ${formatAmps(i)} went through its protection diode for too long. The pin no longer reads or drives anything. Press Compile to put a new board on the bench.`, part.id);
      }
      s.power = !!rt;
      if (b.led.rgb) {
        // one addressable pixel: it shows what rgbLedWrite() or a NeoPixel object last sent
        const c = rt ? rt.boardLed() : 0;
        s.rgb = [((c >> 16) & 255) / 255, ((c >> 8) & 255) / 255, (c & 255) / 255];
        s.led = Math.max(s.rgb[0], s.rgb[1], s.rgb[2]);
        return;
      }
      const d = rt ? rt.drive(b.led.gpio) : null;
      s.led = !d ? 0 : d.pwm ? d.duty : (d.r < 1000 && d.v > 1.6 ? 1 : 0);
    },
  };
}

// A small 3 to 6 V toy motor: 10 ohms of winding, 60 mA running free, up to 0.4 A more with
// a load on the shaft. It gets most of the way to its speed within tau seconds.
/* ------------------------------------------------------------------ */
/* Logic chips, infrared                                              */
/* ------------------------------------------------------------------ */

// What a logic input of a chip sees: the share of the time it is HIGH, 0 to 1, or null when
// nothing drives the pin. A GPIO that drives it says so itself, PWM included; anything else
// is read off the solved circuit. vth: the voltage above the chip's GND that counts as HIGH.
function logicIn(c, key, ctx, pin, vth) {
  const k = key(pin);
  const strong = (rt, gpio) => { const d = rt.drive(gpio); return !!d && d.r <= 1000; };
  const r = ctx.gpioOf(k, strong);
  const d = r && r.rt ? r.rt.drive(r.gpio) : null;
  if (d && d.r <= 1000) return d.pwm ? d.duty : d.v > vth ? 1 : 0;
  if (c.isFloating(k)) return null;
  const v = c.voltage(k), g = c.voltage(key('GND'));
  return v === null ? null : v - (g || 0) > vth ? 1 : 0;
}

// The bit at the data input of a chip at the moment of a clock edge. The circuit is not
// solved for every edge, so the bit comes from who drives the pin: a GPIO, or the chip before
// this one in a chain (s.up), whose output field is `out`. Failing both, what the pin had
// when the circuit was last solved (s.ds).
function chainBit(s, pin, ctx, out) {
  for (const r of s.pins[pin] || []) {
    const d = r.rt ? r.rt.drive(r.gpio) : null;
    if (d && d.r <= 1000 && !d.pwm) return d.v > 1.6 ? 1 : 0;
  }
  if (s.up) return ctx.stateOf(s.up)[out] ? 1 : 0;
  return s.ds ? 1 : 0;
}

// The LED matrix behind a MAX7219: which of the 64 LEDs are lit.
const MATRIX = {
  // row and column from the top left; the leftmost LED of a row is bit 7 of its register
  on: (s, row, col) => s.test || (!s.shut && row <= s.limit && ((s.rows[row] >> (7 - col)) & 1) === 1),
  lit(s) { let n = 0; for (let r = 0; r <= s.limit; r++) for (let b = s.rows[r]; b; b &= b - 1) n++; return n; },
  // how bright, 0 to 1, for the 16 steps of the intensity register
  level: (s) => (s.test ? 1 : (2 * s.bright + 1) / 32),
};

// The remote control: 21 keys in seven rows of three, with the commands of the common
// "car MP3" remote. How it says them is a setting: NEC as that remote does, or the way of
// another maker. The marks and spaces of each are in sensors.js (irCode).
const IR = {
  keys: [
    ['POWER', 0x45], ['VOL+', 0x46], ['FUNC', 0x47],
    ['PREV', 0x44], ['PLAY', 0x40], ['NEXT', 0x43],
    ['DOWN', 0x07], ['VOL-', 0x15], ['UP', 0x09],
    ['0', 0x16], ['EQ', 0x19], ['REPT', 0x0D],
    ['1', 0x0C], ['2', 0x18], ['3', 0x5E],
    ['4', 0x08], ['5', 0x1C], ['6', 0x5A],
    ['7', 0x42], ['8', 0x52], ['9', 0x4A],
  ].map(([label, cmd]) => ({ label, cmd })),
  // where the keys are on the remote: the centre of key n is at x0 + col * dx, y0 + row * dy
  cols: 3, x0: -36, y0: -126, dx: 36, dy: 46, r: 13,
  // the address the remote has in each protocol, and how many frames a key press is at least
  remotes: {
    nec: { address: 0x00 }, samsung: { address: 0x0707 }, lg: { address: 0x04 }, jvc: { address: 0x03 },
    panasonic: { address: 0x008 }, sony: { address: 0x01, bits: 12, least: 3 }, rc5: { address: 0x00 }, rc6: { address: 0x00 },
  },
  frame(protocol, key, toggle) {
    const r = IR.remotes[protocol];
    return { protocol, address: r.address, command: IR.keys[key].cmd, bits: r.bits, toggle, repeat: false };
  },
  // what an IR receiver takes for the light of a remote: flashing at 30 to 60 kHz
  carries: (pwm) => !!pwm && pwm.freq >= 30000 && pwm.freq <= 60000 && pwm.duty > 0.02 && pwm.duty < 0.98,
  LAG: 300,                          // microseconds a receiver needs to make up its mind
  RAW_MAX: 200,                      // marks and spaces a receiver keeps of one frame
};

const RELAY = { pull: 8000, drop: 4000 };     // microseconds until the contact has moved

const MOTOR = { r: 10, idle: 0.06, loaded: 0.4, tau: 0.3, rpmPerVolt: 1800 };

// r: what the cells lose inside, in ohms
const BATTERIES = {
  3: { name: '3 V (2 × AA)', r: 0.3, cells: 2 },
  6: { name: '6 V (4 × AA)', r: 0.6, cells: 4 },
  9: { name: '9 V (6 × AA)', r: 0.9, cells: 6 },
  12: { name: '12 V (8 × AA)', r: 1.2, cells: 8 },
};

// The ring, the strip and the matrix of WS2812 LEDs are one thing in three shapes: pixels
// in a row on one data wire. `count` says how many a part has. The strip and the matrix
// pass the data on at DOUT: what is wired there shows the pixels that follow their own.
const NEO_OUT = ['strip', 'neomatrix'];
function neoSim(count) {
  return {
    pixels: count,
    // src: the GPIO at DIN. up: the part whose DOUT is at DIN instead. skip: the pixels that
    // the parts before this one keep for themselves.
    initSim: () => ({ powered: false, colors: null, seq: 0, src: null, up: null, skip: 0, load: 0, amps: 0 }),
    // every pixel idles at about 1 mA and takes up to 20 mA more for each colour at full level
    circuit(part, c, key, s) {
      s.ohms = 5 / (count(part) * 0.001 + (s.load || 0) * 0.005);
      powerLoad(part, c, key, null, 'VCC', 'GND', s.ohms);
    },
    after(part, c, key, s, ctx) {
      const v = supplyVoltage(c, key, 'VCC', 'GND');
      s.amps = Math.max(0, v) / s.ohms;
      setPowered(s, v >= 3.0, ctx);
      s.src = ctx.gpioOf(key('DIN'), (rt, gpio) => rt.neo.has(gpio));
      s.up = s.src ? null : NEO_OUT.flatMap((type) => ctx.partsOn(key('DIN'), type, 'DOUT')).find((p) => p !== part) || null;
    },
    frame(part, s, ctx) {
      const n = count(part);
      // the supply current in steps of 5 mA, so that a slow fade does not ask for a new solution every frame
      const draw = () => {
        let sum = 0;
        if (s.colors) for (let i = 0; i < Math.min(n, s.colors.length); i++) { const v = s.colors[i]; sum += ((v >> 16) & 255) + ((v >> 8) & 255) + (v & 255); }
        const load = Math.round(((sum / 255) * 0.02) / 0.005);
        if (load !== s.load) { s.load = load; ctx.again(); }
      };
      if (!ctx.live || !s.powered) { if (s.colors) { s.colors = null; s.seq = -1; s.stamp = (s.stamp || 0) + 1; } draw(); return; }
      // The data comes from a GPIO, or through the parts before this one. Each of those
      // keeps as many colours as it has LEDs, and passes nothing on while it has no power.
      let src = s.src, up = s.up, skip = 0;
      for (let hop = 0; !src && up && hop < 32; hop++) {
        const before = ctx.stateOf(up);
        if (!before.powered) break;
        skip += DEFS[up.type].pixels(up);
        src = before.src;
        up = before.up;
      }
      const rt = src ? src.rt : null;
      if (!rt) return;
      const f = rt.neo.get(src.gpio);
      if (f && (f.seq !== s.seq || skip !== s.skip)) {
        s.seq = f.seq;
        s.skip = skip;
        s.colors = skip ? f.colors.subarray(skip) : f.colors;
        s.stamp = (s.stamp || 0) + 1;
        draw();
      }
    },
  };
}

// The LED, and the IR LED that is the same part with light an eye does not see.
function ledPart(type) {
  const ir = type === 'irled';
  const colOf = (part) => (ir ? IR_LED : LED_COLORS[part.props.color] || LED_COLORS.red);
  return {
    name: ir ? 'IR LED' : 'LED', des: 'D', cat: ir ? 'input' : 'basics',
    blurb: ir ? 'Gives infrared light, which an IR receiver sees and an eye does not. A sketch flashes it with the IRremote library.' : 'Lights up when current flows from the long leg to the short leg.',
    box: { x: -8, y: -62, w: 36, h: 68 },
    pins: [
      { id: 'A', x: 0, y: 0, label: 'Anode (+)', desc: 'The longer leg. Current enters here. Connect it towards the GPIO or 3V3 side.' },
      { id: 'K', x: PITCH, y: 0, label: 'Cathode (−)', desc: 'The shorter leg, next to the flat edge of the lens. Connect it towards GND.' },
    ],
    props: ir ? {} : {
      color: { label: 'Colour', kind: 'select', options: Object.fromEntries(Object.entries(LED_COLORS).map(([k, v]) => [k, v.name])), def: 'red' },
    },
    initSim: () => ({ i: 0, peak: 0, lum: 0, bright: 0, watts: 0, temp: AMBIENT, burned: false, reversed: false, lines: [], marks: 0, sentAt: -1 }),
    circuit(part, c, key, s) {
      const col = colOf(part);
      s.pair = s.burned ? null : ledDiodes(c, key('A'), key('K'), col.vf, col.rs, part);
      s.el = s.pair ? s.pair[0] : null;
    },
    after(part, c, key, s, ctx) {
      s.lines = [];
      if (!s.el) { s.i = 0; s.peak = 0; s.lum = 0; s.watts = 0; return; }
      const col = colOf(part);
      const cur = ledCurrent(c, s.pair);
      s.i = Math.max(0, cur.avg);
      s.peak = Math.max(0, cur.peak);
      s.lum = ledBrightness(s.i);
      // The pins whose PWM flashes this LED fast enough for an IR receiver to take it for a
      // remote control: the bench hands the light on while such a pin is at it (sim.carrier).
      if (ir) {
        c.pwm.forEach((p) => {
          if (!IR.carries(p.pwm)) return;
          const swing = Math.abs(c.currentIn(s.el, c.all, null) - c.currentIn(s.el, c.sol([p]), null));
          if (swing > 0.0005) s.lines.push({ part: p.pwm.part, gpio: p.pwm.gpio, amps: swing });
        });
      }
      s.watts = s.i * (col.vf + col.rs * s.peak);
      const va = c.voltage(key('A')), vk = c.voltage(key('K'));
      s.reversed = s.i < 1e-6 && va !== null && vk !== null && vk - va > 1.2;
      // lit a moment ago and blocking now: that is a sketch switching it, not a mistake
      if (s.i > 1e-5) s.litAt = ctx.now;
      if (s.reversed && !shoneLately(s, ctx)) ctx.problem(`rev-${part.id}`, 'info', `${ctx.label(part)} is in backwards, so it blocks the current. Turn it round: the long leg (anode) goes towards the positive side.`, part.id);
      // one leg wired up, the other leading nowhere: the classic open circuit
      const links = (pin) => {
        const n = c.node(key(pin));
        if (n === null) return 0;
        let count = 0;
        for (const e of c.elements) if (!s.pair.includes(e) && (e.na === n || e.nb === n)) count++;
        return count;
      };
      const la = links('A'), lk = links('K');
      if ((la === 0) !== (lk === 0)) {
        const loose = la === 0 ? 'long leg (anode, +)' : 'short leg (cathode, −)';
        ctx.problem(`open-${part.id}`, 'info', `${ctx.label(part)} cannot light: its ${loose} is not connected to anything. Current only flows in a closed loop, from the pin through the resistor and the LED back to GND.`, part.id);
      }
      heatProblem(type, part, s, ctx, `${formatAmps(s.i)} through it turn into ${formatWatts(s.watts)} of heat`);
      if (s.peak > (ir ? 0.11 : 0.025) && settlesAt(THERMAL[type], s.watts) < THERMAL[type].hot) {
        ctx.problem(`over-${part.id}`, 'warn', `${ctx.label(part)} is carrying ${formatAmps(s.peak)}, more than the ${ir ? '100 mA it is built for' : 'usual 20 mA limit'}. Add a series resistor, or use a larger one.`, part.id);
      }
    },
    slice(part, s, dtUs) { lightAdd(s, s.lum, dtUs); },
    frame(part, s, ctx, dtUs) {
      const amps = s.i;
      if (warm(s, THERMAL[type], ctx, dtUs)) {
        ctx.sticky(`burn-${part.id}`, 'error', `${ctx.label(part)} burned out: ${formatAmps(amps)} heated it past ${THERMAL[type].max} °C. ${ir ? 'An IR LED takes about 100 mA and needs a series resistor (100 Ω is a safe start)' : 'An LED is built for about 20 mA and needs a series resistor (220 Ω is a safe start)'}. Press Compile to fit a new LED.`, part.id);
      }
      // a hot LED gives less light for the same current
      const lum = lightTake(s, s.lum);
      s.bright = s.burned || !ctx.live ? 0 : lum * (1 - 0.4 * heatLevel(type, s));
    },
  };
}

// The PCF8574: what holds a pin up that is let go (amperes), what pulls one down that is
// written LOW (ohms), and what a pin and the whole chip may take in.
const PCF = { up: 1e-4, down: 25, pin: 0.025, sum: 0.1 };
const pcfPin = (n) => ({ label: `P${n}`, desc: `Port pin ${n}. Written LOW it is pulled to GND and takes up to 25 mA: an LED goes from VDD through its resistor into the pin. Written HIGH it is let go and held up by 100 µA, which is the state to read a button to GND in.` });
// the parts whose diodes give light
const LIT = new Set(['led', 'irled', 'rgbled', 'sevenseg']);

const DEFS = {
  /* ---------------- the boards ---------------- */
  ...Object.fromEntries(B.LIST.map((b) => [b.type, boardDef(b)])),

  /* ---------------- breadboard ---------------- */
  breadboard: {
    name: 'Breadboard', des: 'BB', cat: 'basics',
    blurb: 'Solderless board with 400 holes. Rows of five are joined inside.',
    box: { x: -24, y: -28, w: 628, h: 396 },
    pins: breadboardPins(),
    canon: bbCanon,
    holeAt: bbHoleAt,
    isBoard: true,
  },

  /* ---------------- LED ---------------- */
  led: ledPart('led'),

  rgbled: {
    name: 'RGB LED', des: 'D', cat: 'basics',
    blurb: 'Three LEDs in one lens with a shared cathode. Mix any colour with PWM.',
    box: { x: -8, y: -66, w: 76, h: 72 },
    pins: [
      { id: 'R', x: 0, y: 0, label: 'Red anode', desc: 'Through a resistor to a PWM-capable GPIO.' },
      { id: 'K', x: PITCH, y: 0, label: 'Common cathode (−)', desc: 'The longest leg. Connect it to GND.' },
      { id: 'G', x: PITCH * 2, y: 0, label: 'Green anode', desc: 'Through a resistor to a PWM-capable GPIO.' },
      { id: 'B', x: PITCH * 3, y: 0, label: 'Blue anode', desc: 'Through a resistor to a PWM-capable GPIO.' },
    ],
    initSim: () => ({ r: 0, g: 0, b: 0, lum: [0, 0, 0], mix: [{}, {}, {}], watts: 0, temp: AMBIENT, burned: false, cur: [0, 0, 0] }),
    circuit(part, c, key, s) {
      if (s.burned) { s.els = null; return; }
      s.pairs = [
        ledDiodes(c, key('R'), key('K'), 1.9, 14, part),
        ledDiodes(c, key('G'), key('K'), 2.7, 16, part),
        ledDiodes(c, key('B'), key('K'), 2.8, 16, part),
      ];
      s.els = s.pairs.map((pair) => pair[0]);
    },
    after(part, c, key, s, ctx) {
      if (!s.els) { s.cur = [0, 0, 0]; s.lum = [0, 0, 0]; s.watts = 0; return; }
      const cur = s.pairs.map((pair) => ledCurrent(c, pair));
      s.cur = cur.map((x) => Math.max(0, x.avg));
      s.lum = s.cur.map(ledBrightness);
      s.watts = s.els.reduce((sum, e, i) => sum + s.cur[i] * (e.vf + e.rs * Math.max(0, cur[i].peak)), 0);
      const peak = Math.max(...cur.map((x) => x.peak));
      heatProblem('rgbled', part, s, ctx, `${formatAmps(s.cur[0] + s.cur[1] + s.cur[2])} through its three LEDs turn into ${formatWatts(s.watts)} of heat`);
      if (peak > 0.025 && settlesAt(THERMAL.rgbled, s.watts) < THERMAL.rgbled.hot) {
        ctx.problem(`over-${part.id}`, 'warn', `One colour of ${ctx.label(part)} is carrying ${formatAmps(peak)}, above the usual 20 mA. Give each colour its own series resistor.`, part.id);
      }
    },
    slice(part, s, dtUs) { s.lum.forEach((lum, i) => lightAdd(s.mix[i], lum, dtUs)); },
    frame(part, s, ctx, dtUs) {
      const amps = Math.max(...s.cur);
      if (warm(s, THERMAL.rgbled, ctx, dtUs)) {
        ctx.sticky(`burn-${part.id}`, 'error', `${ctx.label(part)} burned out: ${formatAmps(amps)} through one colour heated it past ${THERMAL.rgbled.max} °C. Each colour needs its own series resistor. Press Compile to fit a new one.`, part.id);
      }
      const k = s.burned || !ctx.live ? 0 : 1 - 0.4 * heatLevel('rgbled', s);
      s.r = lightTake(s.mix[0], s.lum[0]) * k; s.g = lightTake(s.mix[1], s.lum[1]) * k; s.b = lightTake(s.mix[2], s.lum[2]) * k;
    },
  },

  /* ---------------- resistor ---------------- */
  resistor: {
    name: 'Resistor', des: 'R', cat: 'basics',
    blurb: 'Limits current. The colour bands show its value.',
    box: { x: -6, y: -12, w: 92, h: 24 },
    pins: [
      { id: '1', x: 0, y: 0, label: 'Lead 1', desc: 'A resistor has no polarity. Either way round works.' },
      { id: '2', x: PITCH * 4, y: 0, label: 'Lead 2', desc: 'A resistor has no polarity. Either way round works.' },
    ],
    props: {
      ohms: { label: 'Resistance', kind: 'select', options: Object.fromEntries(RESISTOR_VALUES.map((v) => [v, formatOhms(v)])), def: 220, number: true },
    },
    initSim: () => ({ i: 0, v: 0, watts: 0, temp: AMBIENT, burned: false }),
    // a burned resistor is an open circuit
    circuit(part, c, key, s) { s.el = s.burned ? null : c.addR(key('1'), key('2'), Number(part.props.ohms) || 220, part); },
    after(part, c, key, s, ctx) {
      if (!s.el) { s.i = 0; s.v = 0; s.watts = 0; return; }
      const cur = c.current(s.el);
      s.i = cur.avg;
      s.v = cur.avg * s.el.r;
      s.watts = Math.abs(cur.avg * cur.peak) * s.el.r;
      heatProblem('resistor', part, s, ctx, `${formatAmps(Math.abs(s.i))} through ${formatOhms(s.el.r)} turn into ${formatWatts(s.watts)} of heat, and it is rated for a quarter of a watt`);
      if (s.watts > 0.26 && settlesAt(THERMAL.resistor, s.watts) < THERMAL.resistor.hot) {
        ctx.problem(`hot-${part.id}`, 'warn', `${ctx.label(part)} is turning ${formatWatts(s.watts)} into heat. A standard resistor is rated for a quarter of a watt.`, part.id);
      }
    },
    frame(part, s, ctx, dtUs) {
      const watts = s.watts;
      if (warm(s, THERMAL.resistor, ctx, dtUs)) {
        ctx.sticky(`burn-${part.id}`, 'error', `${ctx.label(part)} burned through: ${formatWatts(watts)} is far more than the quarter of a watt it is rated for. It no longer conducts. Press Compile to fit a new one.`, part.id);
      }
    },
  },

  /* ---------------- capacitors ---------------- */
  capacitor: capDef('capacitor'),
  elcap: capDef('elcap'),

  /* ---------------- push button ---------------- */
  button: {
    name: 'Push button', des: 'SW', cat: 'input',
    blurb: 'Connects its two sides while you hold it down.',
    box: { x: -10, y: -8, w: 60, h: 76 },
    pins: [
      { id: '1a', x: 0, y: 0, label: 'Side 1', desc: 'Joined inside to the leg directly opposite (side 1, other end).' },
      { id: '2a', x: PITCH * 2, y: 0, label: 'Side 2', desc: 'Joined inside to the leg directly opposite (side 2, other end).' },
      { id: '1b', x: 0, y: PITCH * 3, label: 'Side 1', desc: 'Joined inside to the leg directly opposite.' },
      { id: '2b', x: PITCH * 2, y: PITCH * 3, label: 'Side 2', desc: 'Joined inside to the leg directly opposite.' },
    ],
    links: [['1a', '1b'], ['2a', '2b']],
    props: {
      color: { label: 'Cap colour', kind: 'select', options: { red: 'Red', blue: 'Blue', green: 'Green', yellow: 'Yellow', black: 'Black' }, def: 'red' },
      latch: { label: 'Stay pressed after a click', kind: 'toggle', def: false },
      bounce: { label: 'Contacts bounce', kind: 'toggle', def: true },
    },
    // pressed: what the finger does; closed: what the contact does, which chatters on the way
    initSim: () => ({ pressed: false, closed: false, was: false }),
    circuit(part, c, key, s) { if (s.closed) c.addR(key('1a'), key('2a'), 0.01, null); },
    frame(part, s, ctx) { contact(s, ctx, part.props.bounce !== false); },
  },

  slide: {
    name: 'Slide switch', des: 'SW', cat: 'input',
    blurb: 'Stays where you put it. The middle pin connects to one side or the other.',
    box: { x: -12, y: -34, w: 64, h: 40 },
    pins: [
      { id: '1', x: 0, y: 0, label: 'Throw 1', desc: 'Connected to the middle pin when the slider is on the left.' },
      { id: 'C', x: PITCH, y: 0, label: 'Common', desc: 'The middle pin. Usually goes to the GPIO.' },
      { id: '2', x: PITCH * 2, y: 0, label: 'Throw 2', desc: 'Connected to the middle pin when the slider is on the right.' },
    ],
    props: { pos: { label: 'Position', kind: 'select', options: { 0: 'Left', 1: 'Right' }, def: 0, number: true, live: true } },
    // at: the side the slider touches (0 or 1), or -1 while it is on its way between the two
    initSim: () => ({ at: null }),
    circuit(part, c, key, s) {
      const at = s.at === null ? (Number(part.props.pos) ? 1 : 0) : s.at;
      if (at === 1) c.addR(key('C'), key('2'), 0.01, null);
      else if (at === 0) c.addR(key('C'), key('1'), 0.01, null);
    },
    // The slider leaves one contact before it reaches the other, and chatters as it lands.
    frame(part, s, ctx) {
      const pos = Number(part.props.pos) ? 1 : 0;
      if (s.was === undefined || !ctx.live) { s.was = pos; s.at = pos; return; }
      if (pos === s.was) return;
      s.was = pos;
      s.at = -1;
      const turn = s.chat = (s.chat || 0) + 1;
      ctx.touch();
      ctx.at(800 + Math.random() * 1200, () => {
        if (s.chat === turn) chatter(s, ctx, true, true, (v) => { s.at = v ? pos : -1; });
      });
    },
  },

  /* ---------------- potentiometer ---------------- */
  pot: {
    name: 'Potentiometer', des: 'RV', cat: 'input',
    blurb: 'A knob that divides a voltage. Read it with analogRead().',
    box: { x: -12, y: -66, w: 64, h: 72 },
    pins: [
      { id: '1', x: 0, y: 0, label: 'End 1', desc: 'One end of the resistive track. Connect to GND.' },
      { id: 'W', x: PITCH, y: 0, label: 'Wiper', desc: 'The moving contact. Its voltage follows the knob. Connect to an ADC pin.' },
      { id: '3', x: PITCH * 2, y: 0, label: 'End 2', desc: 'The other end of the track. Connect to 3V3, never to 5 V.' },
    ],
    props: {
      value: { label: 'Knob position', kind: 'range', min: 0, max: 100, step: 1, unit: '%', def: 50, live: true },
      ohms: { label: 'Track resistance', kind: 'select', options: { 1000: '1 kΩ', 10000: '10 kΩ', 100000: '100 kΩ' }, def: 10000, number: true },
    },
    initSim: () => ({ watts: 0, temp: AMBIENT, burned: false }),
    circuit(part, c, key, s) {
      s.els = null;
      if (s.burned) return;       // the track is burned through: nothing conducts any more
      const total = Number(part.props.ohms) || 10000;
      const x = Math.max(0, Math.min(1, Number(part.props.value) / 100));
      s.els = [c.addR(key('1'), key('W'), Math.max(1, total * x), null, true), c.addR(key('W'), key('3'), Math.max(1, total * (1 - x)), null, true)];
    },
    after(part, c, key, s, ctx) {
      if (!s.els) { s.watts = 0; s.amps = 0; return; }
      // The track is rated as a whole, so a short stretch of it carries no more current than
      // all of it would. What counts is the current, as if it ran the full length.
      const total = Number(part.props.ohms) || 10000;
      const cur = s.els.map((e) => c.current(e));
      const worst = Math.abs(cur[0].avg * cur[0].peak) > Math.abs(cur[1].avg * cur[1].peak) ? cur[0] : cur[1];
      s.amps = Math.abs(worst.avg);
      s.watts = Math.abs(worst.avg * worst.peak) * total;
      heatProblem('pot', part, s, ctx, `with the knob near one end, ${formatAmps(s.amps)} runs through a short stretch of its track, more than the track is built for`);
    },
    frame(part, s, ctx, dtUs) {
      const amps = s.amps || 0;
      if (warm(s, THERMAL.pot, ctx, dtUs)) {
        ctx.sticky(`burn-${part.id}`, 'error', `${ctx.label(part)} burned its track: with the knob near one end, ${formatAmps(amps)} ran through a short stretch of it. Keep the wiper away from a supply pin, or put a resistor in series. Press Compile to fit a new one.`, part.id);
      }
    },
  },

  /* ---------------- light sensor ---------------- */
  ldr: {
    name: 'Photoresistor (LDR)', des: 'R', cat: 'sensor',
    blurb: 'Its resistance falls as the light gets brighter.',
    box: { x: -10, y: -46, w: 40, h: 52 },
    pins: [
      { id: '1', x: 0, y: 0, label: 'Lead 1', desc: 'No polarity. Use it as one half of a voltage divider with a 10 kΩ resistor.' },
      { id: '2', x: PITCH, y: 0, label: 'Lead 2', desc: 'No polarity.' },
    ],
    props: { light: { label: 'Light level', kind: 'range', min: 0, max: 100, step: 1, unit: '%', def: 60, live: true } },
    circuit(part, c, key, s) {
      s.ohms = ldrOhms(Number(part.props.light));
      c.addR(key('1'), key('2'), s.ohms, null, true);
    },
  },

  /* ---------------- thermistor ---------------- */
  ntc: {
    name: 'Thermistor (NTC 10 kΩ)', des: 'RT', cat: 'sensor',
    blurb: 'Its resistance falls as it gets warmer: 10 kΩ at 25 °C.',
    box: { x: -10, y: -50, w: 40, h: 56 },
    pins: [
      { id: '1', x: 0, y: 0, label: 'Lead 1', desc: 'No polarity. Use it as one half of a voltage divider with a 10 kΩ resistor.' },
      { id: '2', x: PITCH, y: 0, label: 'Lead 2', desc: 'No polarity.' },
    ],
    props: { temperature: { label: 'Temperature', kind: 'range', min: -20, max: 120, step: 0.5, unit: '°C', def: 25, live: true } },
    circuit(part, c, key, s) {
      s.ohms = ntcOhms(Number(part.props.temperature));
      c.addR(key('1'), key('2'), s.ohms, null, true);
    },
  },

  /* ---------------- soil moisture ---------------- */
  soil: {
    name: 'Soil moisture sensor', des: 'U', cat: 'sensor',
    blurb: 'A blade for the flower pot. The wetter the soil around it, the lower the voltage at its output.',
    box: { x: -16, y: -226, w: 72, h: 244 },
    pins: row(['GND', 'VCC', 'AOUT'], [
      { label: 'GND', desc: 'Ground. Connect to GND.' },
      { label: 'VCC', desc: 'Power, 3.3 to 5 V. Connect to 3V3.' },
      { label: 'AOUT', desc: 'The moisture as a voltage: about 2.5 V in dry air, about 1.0 V in water. Connect to an ADC pin.' },
    ]),
    props: { moisture: { label: 'Moisture', kind: 'range', min: 0, max: 100, step: 1, unit: '%', def: 35, live: true } },
    initSim: () => ({ powered: false, rail: 0 }),
    circuit(part, c, key, s) {
      powerLoad(part, c, key, null, 'VCC', 'GND', SOIL.load);
      if (s.powered) c.addV(key('AOUT'), key('GND'), soilVolts(Number(part.props.moisture), s.rail), SOIL.out, null);
    },
    after(part, c, key, s, ctx) {
      const v = supplyVoltage(c, key, 'VCC', 'GND');
      setPowered(s, v >= SOIL.min, ctx);
      // the regulator on the board makes 3.3 V of 5 V, and loses a little of anything less
      const rail = Math.round(Math.max(0, Math.min(SOIL.rail, v - SOIL.dropout)) * 100) / 100;
      if (rail !== s.rail) { s.rail = rail; ctx.again(); }
    },
  },

  /* ---------------- reed switch ---------------- */
  reed: {
    name: 'Reed switch', des: 'SW', cat: 'sensor',
    blurb: 'Two blades in a glass tube that a magnet pulls together. Click it to move the magnet.',
    box: { x: -8, y: -56, w: 96, h: 66 },
    pins: [
      { id: '1', x: 0, y: 0, label: 'Lead 1', desc: 'No polarity. Connect to a GPIO configured as INPUT_PULLUP.' },
      { id: '2', x: PITCH * 4, y: 0, label: 'Lead 2', desc: 'No polarity. Connect to GND.' },
    ],
    props: {
      pos: { label: 'Magnet', kind: 'select', options: { 0: 'Away', 1: 'Near' }, def: 0, number: true, live: true },
      bounce: { label: 'Contacts bounce', kind: 'toggle', def: true },
    },
    // closed: what the blades do, which chatter for a moment after the magnet has moved
    initSim: () => ({ closed: null }),
    circuit(part, c, key, s) {
      if (s.closed === null ? Number(part.props.pos) === 1 : s.closed) c.addR(key('1'), key('2'), 0.15, null);
    },
    frame(part, s, ctx) {
      const near = Number(part.props.pos) === 1;
      if (s.was === undefined || !ctx.live) { s.was = near; s.closed = near; return; }
      if (near === s.was) return;
      s.was = near;
      chatter(s, ctx, part.props.bounce !== false, near, (v) => { s.closed = v; });
    },
  },

  /* ---------------- tilt switch ---------------- */
  tilt: {
    name: 'Tilt switch', des: 'SW', cat: 'sensor',
    blurb: 'A ball in a can that joins two contacts while the can stands upright. Click it to tip it over.',
    box: { x: -8, y: -66, w: 36, h: 72 },
    pins: [
      { id: '1', x: 0, y: 0, label: 'Leg 1', desc: 'No polarity. Connect to a GPIO configured as INPUT_PULLUP.' },
      { id: '2', x: PITCH, y: 0, label: 'Leg 2', desc: 'No polarity. Connect to GND.' },
    ],
    props: {
      pos: { label: 'Position', kind: 'select', options: { 0: 'Upright', 1: 'Tipped over' }, def: 0, number: true, live: true },
      bounce: { label: 'Ball rattles', kind: 'toggle', def: true },
    },
    // closed: whether the ball lies on both contacts, which it does not do at once
    initSim: () => ({ closed: null }),
    circuit(part, c, key, s) {
      if (s.closed === null ? Number(part.props.pos) !== 1 : s.closed) c.addR(key('1'), key('2'), 1, null);
    },
    frame(part, s, ctx) {
      const upright = Number(part.props.pos) !== 1;
      if (s.was === undefined || !ctx.live) { s.was = upright; s.closed = upright; return; }
      if (upright === s.was) return;
      s.was = upright;
      rattle(s, ctx, part.props.bounce !== false, upright, (v) => { s.closed = v; });
    },
  },

  /* ---------------- buzzer ---------------- */
  buzzer: {
    name: 'Piezo buzzer', des: 'BZ', cat: 'output',
    blurb: 'Makes sound. Drive a passive one with tone().',
    box: { x: -8, y: -58, w: 56, h: 64 },
    pins: [
      { id: 'P', x: 0, y: 0, label: 'Plus (+)', desc: 'Marked + on the case. Connect to the GPIO.' },
      { id: 'N', x: PITCH * 2, y: 0, label: 'Minus (−)', desc: 'Connect to GND.' },
    ],
    props: {
      kind: { label: 'Type', kind: 'select', options: { passive: 'Passive (needs a tone signal)', active: 'Active (beeps on steady voltage)' }, def: 'passive' },
    },
    // freq, vol: what it sounds like now. notes: every change of that since the page last
    // asked, as { t, freq, vol } with t in bench time, for sound that keeps its rhythm.
    // amps: how loud each PWM pin that reaches it makes it; bang: the tone a sketch makes
    // by switching a pin by hand.
    initSim: () => ({ freq: 0, vol: 0, notes: [], amps: {}, pins: [], bang: null, rose: null, swing: 0, edgeAt: -1e9, banged: false, ready: false }),
    circuit(part, c, key, s) { s.el = c.addR(key('P'), key('N'), 250, null, true); },
    after(part, c, key, s, ctx) {
      s.pins = [...ctx.pinsOn(key('P')), ...ctx.pinsOn(key('N'))];
      s.ready = true;
      let freq = 0, vol = 0;
      if (part.props.kind === 'active') {
        const a = c.voltage(key('P')), b = c.voltage(key('N'));
        if (a !== null && b !== null && a - b > 1.5) { freq = 2300; vol = Math.min(1, (a - b) / VDD); }
        // it starts and stops at this moment, not at the end of the frame
        if ((freq !== s.freq || Math.abs(vol - s.vol) > 0.02) && ctx.live && s.notes.length < 64) s.notes.push({ t: ctx.clock, freq, vol });
        s.freq = freq; s.vol = vol;
        return;
      }
      for (const sw of c.swings(key('P'), key('N'))) {
        const amp = Math.abs(sw.swing);
        const duty = sw.pwm.duty;
        if (amp < 0.5) continue;
        s.amps[sw.pwm.part + '/' + sw.pwm.gpio] = Math.min(1, amp / VDD);
        if (duty <= 0.005 || duty >= 0.995) continue;
        const v = Math.min(1, amp / VDD) * Math.sin(Math.PI * duty);
        if (v > vol) { vol = v; freq = sw.pwm.freq; }
      }
      if (vol > 0 || !s.banged) { s.freq = freq; s.vol = vol; }
    },
    // The PWM of a pin has started, changed or stopped (pwm null): key is "board/gpio".
    pwm(part, s, key, pwm, t) {
      if (part.props.kind === 'active') return;
      // how loud this pin makes it is known once the circuit has seen its PWM; a pin that
      // is wired straight to the buzzer swings it all the way
      const amp = s.amps[key] !== undefined ? s.amps[key] : s.pins.some((r) => r.chip.id + '/' + r.gpio === key) ? 1 : undefined;
      if (amp === undefined) return;
      const vol = pwm && pwm.duty > 0.005 && pwm.duty < 0.995 ? amp * Math.sin(Math.PI * pwm.duty) : 0;
      if (s.notes.length < 64) s.notes.push({ t, freq: vol > 0 ? pwm.freq : 0, vol });
    },
    // A pin switched by hand, with digitalWrite(): from one rising edge to the next is one
    // swing of the disc, and edges that keep coming at the pace of a tone are a tone.
    edgeFast: true,
    onEdge(part, s, rt, gpio, level, ctx) {
      if (!s.pins.some((r) => r.rt === rt && r.gpio === gpio)) return false;
      const t = rt.host.benchTime();
      if (part.props.kind === 'active') {
        // The kind with its own tone is switched like a lamp. The circuit is looked at
        // then and there, so that a beep starts on time; not for every edge of a pin
        // that is toggled thousands of times a second.
        if (t - s.edgeAt > 2000) ctx.solve();
        s.edgeAt = t;
        return true;
      }
      if (!level) return true;
      const period = s.rose === null ? 0 : t - s.rose, before = s.swing;
      s.rose = t;
      s.swing = period;
      if (period < 62 || period > 33000) return true;       // 30 Hz to 16 kHz
      // one swing is a click; a tone is two of the same length in a row
      if (!(Math.abs(period - before) < period * 0.15)) return true;
      const freq = 1e6 / period;
      if (s.notes.length < 64 && (!s.bang || !s.banged || Math.abs(freq - s.bang.freq) > s.bang.freq * 0.02)) s.notes.push({ t, freq, vol: 0.8 });
      s.bang = { freq, at: t };
      s.banged = true;
      s.freq = freq; s.vol = 0.8;
      return true;
    },
    frame(part, s, ctx) {
      // the edges have stopped coming: the tone is over
      if (!s.banged || (ctx.live && ctx.now - s.bang.at < 3e6 / s.bang.freq + 2000)) return;
      s.banged = false;
      s.freq = 0; s.vol = 0;
      if (s.notes.length < 64) s.notes.push({ t: s.bang.at + 1e6 / s.bang.freq, freq: 0, vol: 0 });
    },
  },

  /* ---------------- servo ---------------- */
  servo: {
    name: 'Servo (SG90)', des: 'M', cat: 'output',
    blurb: 'Turns its arm to an angle from 0 to 180 degrees.',
    box: { x: -40, y: -176, w: 120, h: 184 },
    pins: [
      { id: 'GND', x: 0, y: 0, label: 'GND (brown)', desc: 'Brown or black wire. Connect to GND.' },
      { id: 'V+', x: PITCH, y: 0, label: 'V+ (red)', desc: 'Red wire. The motor needs 5 V: connect to VIN, not 3V3.' },
      { id: 'SIG', x: PITCH * 2, y: 0, label: 'Signal (orange)', desc: 'Orange or yellow wire. Connect to any output-capable GPIO.' },
    ],
    // bang: the last pulse a sketch made by switching the pin by hand, { us, at }
    initSim: () => ({ angle: 90, target: null, powered: false, src: null, moving: false, amps: 0, volts: 0, sig: [], bang: null, rose: null, ready: false }),
    // about 10 mA while it holds still, about 220 mA while the motor turns
    circuit(part, c, key, s) { s.ohms = s.moving ? 23 : 500; powerLoad(part, c, key, null, 'V+', 'GND', s.ohms); },
    after(part, c, key, s, ctx) {
      const v = supplyVoltage(c, key, 'V+', 'GND');
      s.amps = Math.max(0, v) / s.ohms;
      s.volts = v;
      // it runs from 3 V on, but slowly and with little force
      setPowered(s, v >= 3.0, ctx);
      if (v > 2.5 && v < 4.0) ctx.problem(`servo-v-${part.id}`, 'warn', `${ctx.label(part)} only gets ${v.toFixed(1)} V${s.powered ? ', so it turns slowly and has little force' : ', too little to turn'}. A servo motor is made for about 5 V: move its red wire from 3V3 to VIN.`, part.id);
      s.src = ctx.gpioOf(key('SIG'));
      s.sig = ctx.pinsOn(key('SIG'));
      s.ready = true;
    },
    // A pulse made by hand, with digitalWrite() and delayMicroseconds(), tells the servo
    // its angle just as the pulses of the library do.
    edgeFast: true,
    onEdge(part, s, rt, gpio, level) {
      if (!s.sig.some((r) => r.rt === rt && r.gpio === gpio)) return false;
      const t = rt.host.benchTime();
      if (level) { s.rose = t; return true; }
      if (s.rose === null) return true;
      const us = t - s.rose;
      s.rose = null;
      if (us >= 400 && us <= 2600) s.bang = { us, at: t };
      return true;
    },
    frame(part, s, ctx, dtUs) {
      const rt = s.src ? s.src.rt : null;
      let target = null;
      if (rt && s.powered) {
        const d = rt.drive(s.src.gpio);
        if (d && d.pwm && d.freq >= 40 && d.freq <= 400) {
          const us = (d.duty * 1e6) / d.freq;
          if (us >= 400 && us <= 2600) target = Math.max(0, Math.min(180, ((us - 544) / 1856) * 180));
        }
      }
      // no PWM on the wire: then the pulses a sketch makes itself, as long as they keep coming
      if (target === null && s.powered && s.bang && ctx.now - s.bang.at < 60000) {
        target = Math.max(0, Math.min(180, ((s.bang.us - 544) / 1856) * 180));
      }
      s.target = target;
      const moving = target !== null && Math.abs(target - s.angle) > 0.01;
      if (moving !== s.moving) { s.moving = moving; ctx.again(); }
      if (target === null) return;
      const step = (dtUs / 1e6) * 500 * Math.min(1, s.volts / 5);      // about 0.12 s per 60 degrees on 5 V
      if (Math.abs(target - s.angle) <= step) s.angle = target;
      else s.angle += Math.sign(target - s.angle) * step;
    },
  },

  /* ---------------- DHT22 ---------------- */
  dht22: {
    name: 'DHT22 sensor', des: 'U', cat: 'sensor',
    blurb: 'Measures temperature and humidity over one data wire.',
    box: { x: -12, y: -92, w: 84, h: 98 },
    pins: [
      { id: 'VCC', x: 0, y: 0, label: 'VCC', desc: 'Power. Connect to 3V3.' },
      { id: 'DATA', x: PITCH, y: 0, label: 'DATA', desc: 'Single-wire data. Connect to any GPIO. A bare sensor also needs a 10 kΩ pull-up to VCC; the simulator has it built in.' },
      { id: 'NC', x: PITCH * 2, y: 0, label: 'NC', desc: 'Not connected. Leave it empty.' },
      { id: 'GND', x: PITCH * 3, y: 0, label: 'GND', desc: 'Ground. Connect to GND.' },
    ],
    props: {
      temperature: { label: 'Temperature', kind: 'range', min: -40, max: 80, step: 0.5, unit: '°C', def: 24, live: true },
      humidity: { label: 'Humidity', kind: 'range', min: 0, max: 100, step: 1, unit: '%', def: 45, live: true },
    },
    initSim: () => ({ powered: false }),
    circuit(part, c, key) {
      powerLoad(part, c, key, null, 'VCC', 'GND', 3300);
      c.addR(key('DATA'), key('VCC'), 10000, null, true);
    },
    after(part, c, key, s, ctx) { setPowered(s, supplyVoltage(c, key, 'VCC', 'GND') >= 3.0, ctx); },
  },

  /* ---------------- HC-SR04 ---------------- */
  hcsr04: {
    name: 'HC-SR04 ultrasonic', des: 'U', cat: 'sensor',
    blurb: 'Measures distance by timing an ultrasonic echo.',
    box: { x: -60, y: -106, w: 180, h: 112 },
    pins: [
      { id: 'VCC', x: 0, y: 0, label: 'VCC', desc: 'Power. This sensor needs 5 V: connect to VIN.' },
      { id: 'TRIG', x: PITCH, y: 0, label: 'TRIG', desc: 'Trigger input. A 10 µs HIGH pulse starts a measurement. 3.3 V from a GPIO is enough.' },
      { id: 'ECHO', x: PITCH * 2, y: 0, label: 'ECHO', desc: 'Goes HIGH for as long as the sound was travelling. It is a 5 V output, so reduce it with a voltage divider before the GPIO.' },
      { id: 'GND', x: PITCH * 3, y: 0, label: 'GND', desc: 'Ground. Connect to GND.' },
    ],
    props: { distance: { label: 'Distance to object', kind: 'range', min: 2, max: 400, step: 1, unit: 'cm', def: 60, live: true } },
    initSim: () => ({ powered: false, echo: false, busy: false, trigAt: null, vcc: 0, pings: 0, trig: [] }),
    circuit(part, c, key, s) {
      powerLoad(part, c, key, null, 'VCC', 'GND', 330);
      if (s.powered) c.addV(key('ECHO'), key('GND'), s.echo ? s.vcc : 0, 200, null);
    },
    after(part, c, key, s, ctx) {
      const v = supplyVoltage(c, key, 'VCC', 'GND');
      if (v >= 4.5 && Math.abs(v - s.vcc) > 0.05) { s.vcc = v; if (s.powered) ctx.again(); }
      setPowered(s, v >= 4.5, ctx);
      if (!s.powered && v > 2.5) ctx.problem(`sr04-v-${part.id}`, 'warn', `${ctx.label(part)} only gets ${v.toFixed(1)} V. The HC-SR04 needs 5 V: connect its VCC pin to VIN.`, part.id);
      s.trig = ctx.pinsOn(key('TRIG'));
    },
    // rt: the runtime of the board whose pin changed
    onEdge(part, s, rt, gpio, level, ctx) {
      if (!s.powered || !s.trig.some((r) => r.rt === rt && r.gpio === gpio)) return;
      if (level) { s.trigAt = rt.t; return; }
      if (s.trigAt === null || s.busy) return;
      const width = rt.t - s.trigAt;
      s.trigAt = null;
      if (width < 8) {
        ctx.sticky(`sr04-short-${part.id}`, 'warn', `The trigger pulse for ${ctx.label(part)} lasted only ${width.toFixed(0)} µs. The sensor needs at least 10 µs: put delayMicroseconds(10); between the HIGH and the LOW.`, part.id);
        return;
      }
      const d = Number(part.props.distance);
      // sound travels there and back at 343 m/s: 58.3 µs per centimetre of distance
      // and no two echoes take quite the same time: a millimetre or two of difference
      const dur = d > 400 ? 38000 : Math.max(100, d * 58.31 + noise(9));
      s.busy = true;
      s.pings++;
      rt.schedule(rt.t + 460, () => { s.echo = true; ctx.dirty(); });
      rt.schedule(rt.t + 460 + dur, () => { s.echo = false; s.busy = false; ctx.dirty(); });
    },
  },

  /* ---------------- PIR ---------------- */
  pir: {
    name: 'PIR motion sensor', des: 'U', cat: 'sensor',
    blurb: 'Output goes HIGH when something warm moves in front of it.',
    box: { x: -30, y: -96, w: 100, h: 102 },
    pins: [
      { id: 'VCC', x: 0, y: 0, label: 'VCC', desc: 'Power. The HC-SR501 needs 5 V: connect to VIN.' },
      { id: 'OUT', x: PITCH, y: 0, label: 'OUT', desc: 'Digital output, 3.3 V when motion is detected. Connect to any GPIO.' },
      { id: 'GND', x: PITCH * 2, y: 0, label: 'GND', desc: 'Ground. Connect to GND.' },
    ],
    props: { motion: { label: 'Motion in front of the sensor', kind: 'toggle', def: false, live: true } },
    initSim: () => ({ powered: false, hold: false, held: 0 }),
    circuit(part, c, key, s) {
      powerLoad(part, c, key, null, 'VCC', 'GND', 50000);
      s.out = s.powered && (!!part.props.motion || s.hold);
      if (s.powered) c.addV(key('OUT'), key('GND'), s.out ? VDD : 0, 1000, null);
    },
    after(part, c, key, s, ctx) {
      const v = supplyVoltage(c, key, 'VCC', 'GND');
      setPowered(s, v >= 4.5, ctx);
      if (!s.powered && v > 2.5) ctx.problem(`pir-v-${part.id}`, 'warn', `${ctx.label(part)} only gets ${v.toFixed(1)} V. The HC-SR501 needs 5 V: connect its VCC pin to VIN.`, part.id);
    },
    frame(part, s, ctx) {
      // the real module keeps its output HIGH for a couple of seconds after motion stops
      if (!ctx.live) return;
      if (part.props.motion) { s.hold = true; s.held = ctx.now; }
      else if (s.hold && ctx.now - s.held > 2000000) { s.hold = false; ctx.dirty(); }
    },
  },

  /* ---------------- touch pad ---------------- */
  touch: {
    name: 'Touch pad', des: 'TP', cat: 'input',
    blurb: 'A bare copper pad for the ESP32 capacitive touch pins.',
    box: { x: -30, y: -74, w: 60, h: 80 },
    pins: [{ id: 'PAD', x: 0, y: 0, label: 'Pad', desc: 'One wire to a touch-capable GPIO (4, 2, 15, 13, 12, 14, 27, 33 or 32). No resistor, no ground.' }],
    initSim: () => ({ touching: false }),
  },

  /* ---------------- NeoPixel ring ---------------- */
  neopixel: {
    name: 'NeoPixel ring', des: 'LED', cat: 'output',
    blurb: 'Twelve addressable RGB LEDs on one data wire.',
    box: { x: -50, y: -150, w: 140, h: 158 },
    pins: [
      { id: 'GND', x: 0, y: 0, label: 'GND', desc: 'Ground. Connect to GND.' },
      { id: 'VCC', x: PITCH, y: 0, label: '5V', desc: 'Power. Connect to VIN (5 V). A few dim pixels also run from 3V3.' },
      { id: 'DIN', x: PITCH * 2, y: 0, label: 'DIN', desc: 'Data in. Connect to any output-capable GPIO.' },
    ],
    props: { pixels: { label: 'Number of LEDs', kind: 'select', options: { 8: '8', 12: '12', 16: '16', 24: '24' }, def: 12, number: true } },
    ...neoSim((part) => Number(part.props.pixels) || 12),
  },

  /* ---------------- LED strip ---------------- */
  strip: {
    name: 'LED strip (WS2812B)', des: 'LED', cat: 'output',
    blurb: 'Addressable RGB LEDs in a row on one data wire. DOUT passes the data on to the next strip.',
    box: { x: -16, y: -54, w: 432, h: 60 },
    thumb: { x: -16, y: -80, w: 116, h: 96 },
    pins: [
      { id: 'GND', x: 0, y: 0, label: 'GND', desc: 'Ground. Connect to GND.' },
      { id: 'VCC', x: PITCH, y: 0, label: '5V', desc: 'Power. Connect to VIN (5 V). A few dim pixels also run from 3V3.' },
      { id: 'DIN', x: PITCH * 2, y: 0, label: 'DIN', desc: 'Data in. Connect to any output-capable GPIO, or to the DOUT of the strip or matrix before this one.' },
      { id: 'DOUT', x: PITCH * 20, y: 0, label: 'DOUT', desc: 'Data out: what is left after this strip has taken its own colours. Connect to the DIN of the next strip or matrix, or leave it empty.' },
    ],
    props: { pixels: { label: 'Number of LEDs', kind: 'select', options: { 8: '8', 16: '16', 30: '30' }, def: 16, number: true } },
    // The strip is as long as it is: more LEDs sit closer together, and the thirty are smaller.
    // Where each LED is, in the order of the data wire, and how large.
    spots(part) {
      const n = DEFS.strip.pixels(part);
      return Array.from({ length: n }, (_, i) => [60 + (i + 0.5) * (320 / n), -32]);
    },
    ledSize: (part) => (DEFS.strip.pixels(part) > 16 ? 8 : 11),
    ...neoSim((part) => Number(part.props.pixels) || 16),
  },

  /* ---------------- LED matrix of WS2812 ---------------- */
  neomatrix: {
    name: 'LED matrix 8 × 8 (WS2812B)', des: 'LED', cat: 'output',
    blurb: 'Sixty-four addressable RGB LEDs in a square, on one data wire like a strip.',
    box: { x: -22, y: -204, w: 184, h: 210 },
    pins: [
      { id: 'GND', x: 0, y: 0, label: 'GND', desc: 'Ground. Connect to GND.' },
      { id: 'VCC', x: PITCH, y: 0, label: '5V', desc: 'Power. Connect to VIN (5 V).' },
      { id: 'DIN', x: PITCH * 2, y: 0, label: 'DIN', desc: 'Data in. Connect to any output-capable GPIO, or to the DOUT of the matrix or strip before this one.' },
      { id: 'DOUT', x: PITCH * 7, y: 0, label: 'DOUT', desc: 'Data out: what is left after this panel has taken its 64 colours. Connect to the DIN of the next panel or strip, or leave it empty.' },
    ],
    props: { layout: { label: 'LED order', kind: 'select', options: { rows: 'Row by row', zigzag: 'Zigzag' }, def: 'rows' } },
    // Pixel 0 is at the top left. Row by row, every row runs from left to right; in a
    // zigzag every second one runs back.
    spots(part) {
      const zigzag = part.props.layout === 'zigzag';
      return Array.from({ length: 64 }, (_, i) => {
        const r = i >> 3, c = i & 7;
        return [(zigzag && r % 2 ? 7 - c : c) * PITCH, -180 + r * PITCH];
      });
    },
    ledSize: () => 11,
    ...neoSim(() => 64),
  },

  /* ---------------- sound sensor ---------------- */
  mic: {
    name: 'Sound sensor module', des: 'MK', cat: 'sensor',
    blurb: 'A microphone with an amplifier. AO follows how loud it is, DO switches at a threshold.',
    box: { x: -18, y: -140, w: 96, h: 158 },
    pins: row(['AO', 'GND', 'VCC', 'DO'], [
      { label: 'AO (analog out)', desc: 'A voltage that follows the loudness, from almost 0 V in silence to almost the supply voltage. Connect to an analog input such as GPIO34.' },
      { label: 'G (ground)', desc: 'Ground. Connect to GND.' },
      { label: '+ (power)', desc: 'Power, 3.3 to 5 V. Connect to 3V3: then both outputs stay within what a GPIO takes.' },
      { label: 'DO (digital out)', desc: 'HIGH while the sound is louder than the threshold. Connect to any GPIO.' },
    ]),
    props: {
      level: { label: 'Sound level', kind: 'range', min: 0, max: 100, step: 1, unit: '%', def: 15, live: true },
      threshold: { label: 'Threshold of DO', kind: 'range', min: 1, max: 100, step: 1, unit: '%', def: 50, live: true },
    },
    // clap: the mouse is held on the microphone. loud: what it hears, 0 to 1.
    initSim: () => ({ powered: false, clap: false, loud: 0, out: false }),
    circuit(part, c, key, s) {
      powerLoad(part, c, key, null, 'VCC', 'GND', 1200);
      s.loud = s.clap ? 1 : Math.max(0, Math.min(1, Number(part.props.level) / 100));
      s.out = s.powered && s.loud * 100 >= Number(part.props.threshold);
      if (!s.powered) return;
      // AO is a share of the supply, as the wiper of a potentiometer would give it
      const x = 0.03 + 0.94 * s.loud;
      c.addR(key('VCC'), key('AO'), 10000 * (1 - x), null, true);
      c.addR(key('AO'), key('GND'), 10000 * x, null, true);
      // the comparator pulls DO to one of the two rails
      c.addR(key('DO'), key(s.out ? 'VCC' : 'GND'), 1000, null, true);
    },
    after(part, c, key, s, ctx) { setPowered(s, supplyVoltage(c, key, 'VCC', 'GND') >= 3.0, ctx); },
  },

  /* ---------------- LCD ---------------- */
  lcd1602: {
    name: 'LCD 16×2 (I2C)', des: 'DS', cat: 'display',
    blurb: 'Two lines of sixteen characters, driven over I2C.',
    box: { x: -8, y: -48, w: 364, h: 158 },
    // the I2C backpack's header sticks out of the short left edge
    pins: [
      { id: 'GND', x: 0, y: 0, label: 'GND', desc: 'Ground. Connect to GND.' },
      { id: 'VCC', x: 0, y: PITCH, label: 'VCC', desc: 'Power. The LCD needs 5 V for readable contrast: connect to VIN.' },
      { id: 'SDA', x: 0, y: PITCH * 2, label: 'SDA', desc: 'I2C data. Connect to GPIO21.' },
      { id: 'SCL', x: 0, y: PITCH * 3, label: 'SCL', desc: 'I2C clock. Connect to GPIO22.' },
    ],
    props: { addr: { label: 'I2C address', kind: 'select', options: { 39: '0x27', 63: '0x3F' }, def: 39, number: true } },
    i2c: (part) => Number(part.props.addr) || 0x27,
    initSim: () => ({ powered: false, model: null, seq: -1, sda: [], scl: [] }),
    circuit(part, c, key) { powerLoad(part, c, key, null, 'VCC', 'GND', 200); },
    after(part, c, key, s, ctx) {
      const v = supplyVoltage(c, key, 'VCC', 'GND');
      setPowered(s, v >= 4.5, ctx);
      if (!s.powered && v > 2.5) ctx.problem(`lcd-v-${part.id}`, 'warn', `${ctx.label(part)} only gets ${v.toFixed(1)} V. This LCD needs 5 V for the backlight and contrast: connect VCC to VIN.`, part.id);
      s.sda = ctx.pinsOn(key('SDA'));
      s.scl = ctx.pinsOn(key('SCL'));
    },
    frame: i2cFrame,
  },

  /* ---------------- OLED ---------------- */
  oled: {
    name: 'OLED 128×64 (I2C)', des: 'DS', cat: 'display',
    blurb: 'A small graphic display. Draw text, lines and shapes.',
    box: { x: -28, y: -8, w: 116, h: 130 },
    pins: [
      { id: 'GND', x: 0, y: 0, label: 'GND', desc: 'Ground. Connect to GND.' },
      { id: 'VCC', x: PITCH, y: 0, label: 'VCC', desc: 'Power. Connect to 3V3.' },
      { id: 'SCL', x: PITCH * 2, y: 0, label: 'SCL', desc: 'I2C clock. Connect to GPIO22.' },
      { id: 'SDA', x: PITCH * 3, y: 0, label: 'SDA', desc: 'I2C data. Connect to GPIO21.' },
    ],
    props: { addr: { label: 'I2C address', kind: 'select', options: { 60: '0x3C', 61: '0x3D' }, def: 60, number: true } },
    i2c: (part) => Number(part.props.addr) || 0x3C,
    initSim: () => ({ powered: false, model: null, seq: -1, sda: [], scl: [] }),
    circuit(part, c, key) { powerLoad(part, c, key, null, 'VCC', 'GND', 165); },
    after(part, c, key, s, ctx) {
      setPowered(s, supplyVoltage(c, key, 'VCC', 'GND') >= 3.0, ctx);
      s.sda = ctx.pinsOn(key('SDA'));
      s.scl = ctx.pinsOn(key('SCL'));
    },
    frame: i2cFrame,
  },

  /* ---------------- MPU6050 ---------------- */
  mpu6050: {
    name: 'MPU6050 gyro and accelerometer', des: 'U', cat: 'sensor',
    blurb: 'Feels which way is down and how fast it is being turned, on three axes each.',
    box: { x: -14, y: -112, w: 168, h: 130 },
    pins: row(['VCC', 'GND', 'SCL', 'SDA', 'XDA', 'XCL', 'AD0', 'INT'], [
      { label: 'VCC', desc: 'Power. The module has its own regulator: 3V3 or VIN both work.' },
      { label: 'GND', desc: 'Ground. Connect to GND.' },
      { label: 'SCL', desc: 'I2C clock. Connect to the pin named SCL (GPIO22 on the DevKit V1).' },
      { label: 'SDA', desc: 'I2C data. Connect to the pin named SDA (GPIO21 on the DevKit V1).' },
      { label: 'XDA', desc: 'Data line of a second I2C bus, for a compass chip behind this one. Leave it empty.' },
      { label: 'XCL', desc: 'Clock line of that second bus. Leave it empty.' },
      { label: 'AD0', desc: 'Picks the I2C address. Left empty, a resistor on the module holds it LOW and the address is 0x68. Wired to 3V3 it is 0x69, which makes room for a second module or for a DS3231 clock on the same bus.' },
      { label: 'INT', desc: 'Interrupt output: goes HIGH when the chip has noticed motion, once a sketch has switched that on. Optional.' },
    ]),
    props: {
      roll: { label: 'Roll', kind: 'range', min: -180, max: 180, step: 1, unit: '°', def: 0, live: true },
      pitch: { label: 'Pitch', kind: 'range', min: -90, max: 90, step: 1, unit: '°', def: 0, live: true },
      yaw: { label: 'Turn', kind: 'range', min: -180, max: 180, step: 1, unit: '°', def: 0, live: true },
    },
    i2c: (part, s) => s.addr || 0x68,
    makeChip: (part) => new Mpu6050(part),
    carry: carryChip,
    initSim: () => ({ powered: false, sda: [], scl: [], addr: 0x68, dev: null, shaking: false, was: null, int: false }),
    circuit(part, c, key, s) {
      powerLoad(part, c, key, null, 'VCC', 'GND', 850);       // 3.9 mA with everything running
      c.addR(key('AD0'), key('GND'), 4700, null, true);
      if (s.powered) c.addV(key('INT'), key('GND'), s.int ? VDD : 0, 300, null);
    },
    after(part, c, key, s, ctx) {
      setPowered(s, supplyVoltage(c, key, 'VCC', 'GND') >= 2.4, ctx);
      chipPower(part, s);
      busPins(c, key, s, ctx);
      const addr = supplyVoltage(c, key, 'AD0', 'GND') > 1.6 ? 0x69 : 0x68;
      if (addr !== s.addr) { s.addr = addr; s.stamp = (s.stamp || 0) + 1; }
    },
    frame(part, s, ctx, dtUs) {
      const d = s.dev, q = part.props;
      const now = [Number(q.roll) || 0, Number(q.pitch) || 0, Number(q.yaw) || 0];
      const was = s.was || now;
      s.was = now;
      if (!d) return;
      d.shake = s.shaking ? 1 : 0;
      if (!ctx.live || dtUs <= 0) { if (!ctx.live) d.rate = [0, 0, 0]; d.moved = 0; return; }
      const dt = dtUs / 1e6;
      const wrap = (x) => ((x + 540) % 360) - 180;
      // how fast the three angles change, in degrees a second, and what the chip feels of
      // that about its own axes
      const dr = wrap(now[0] - was[0]) / dt, dp = (now[1] - was[1]) / dt, dy = wrap(now[2] - was[2]) / dt;
      const r = (now[0] * Math.PI) / 180, p = (now[1] * Math.PI) / 180;
      const body = [dr - dy * Math.sin(p), dp * Math.cos(r) + dy * Math.sin(r) * Math.cos(p), -dp * Math.sin(r) + dy * Math.cos(r) * Math.cos(p)];
      // a slider moves in steps; the hand that it stands for does not
      const k = 1 - Math.exp(-dt / 0.06);
      d.rate = d.rate.map((v, i) => { const x = v + (body[i] - v) * k; return Math.abs(x) < 0.005 ? 0 : x; });
      const g0 = gravity(was[0], was[1]), g1 = gravity(now[0], now[1]);
      d.moved = Math.max(Math.abs(g1[0] - g0[0]), Math.abs(g1[1] - g0[1]), Math.abs(g1[2] - g0[2])) + (s.shaking ? 0.6 : 0);
      d.frame();
      const int = s.powered && d.intLevel;
      if (int !== s.int) { s.int = int; ctx.dirty(); }
    },
  },

  /* ---------------- BME280 ---------------- */
  bme280: {
    name: 'BME280 weather sensor', des: 'U', cat: 'sensor',
    blurb: 'Temperature, humidity and air pressure from one small chip on the I2C bus.',
    box: { x: -19, y: -104, w: 98, h: 122 },
    pins: row(['VIN', 'GND', 'SCL', 'SDA'], [
      { label: 'VIN', desc: 'Power, 1.8 to 3.6 V. Connect to 3V3. This small module has no regulator: 5 V destroys the chip.' },
      { label: 'GND', desc: 'Ground. Connect to GND.' },
      { label: 'SCL', desc: 'I2C clock. Connect to the pin named SCL (GPIO22 on the DevKit V1).' },
      { label: 'SDA', desc: 'I2C data. Connect to the pin named SDA (GPIO21 on the DevKit V1).' },
    ]),
    props: {
      temperature: { label: 'Temperature', kind: 'range', min: -40, max: 85, step: 0.5, unit: '°C', def: 22, live: true },
      humidity: { label: 'Humidity', kind: 'range', min: 0, max: 100, step: 1, unit: '%', def: 45, live: true },
      pressure: { label: 'Air pressure', kind: 'range', min: 300, max: 1100, step: 1, unit: 'hPa', def: 1013, live: true },
      addr: { label: 'I2C address', kind: 'select', options: { 118: '0x76', 119: '0x77' }, def: 118, number: true },
    },
    i2c: (part) => Number(part.props.addr) || 0x76,
    makeChip: (part) => new Bme280(part),
    carry: carryChip,
    initSim: () => ({ powered: false, fried: false, sda: [], scl: [], dev: null }),
    circuit(part, c, key) { powerLoad(part, c, key, null, 'VIN', 'GND', 4700); },
    after(part, c, key, s, ctx) {
      const v = supplyVoltage(c, key, 'VIN', 'GND');
      if (v > 3.9) s.fried = true;
      if (s.fried) ctx.problem(`bme-v-${part.id}`, 'error', `${ctx.label(part)} got ${v > 3.9 ? v.toFixed(1) : 'more than 3.6'} V and is dead. The BME280 is a 3.3 V chip and this module has no regulator. Move VIN to 3V3, then press Compile to fit a new one.`, part.id);
      setPowered(s, !s.fried && v >= 1.8, ctx);
      chipPower(part, s);
      busPins(c, key, s, ctx);
    },
  },

  /* ---------------- DS3231 ---------------- */
  ds3231: {
    name: 'DS3231 real-time clock', des: 'U', cat: 'sensor',
    blurb: 'Keeps the date and the time, on a coin cell while the board is off.',
    box: { x: -34, y: -254, w: 168, h: 272 },
    pins: row(['32K', 'SQW', 'SCL', 'SDA', 'VCC', 'GND'], [
      { label: '32K', desc: 'A 32.768 kHz clock signal for other chips. Too fast to be of use on this bench: leave it empty.' },
      { label: 'SQW', desc: 'Goes LOW when an alarm is due, or ticks once a second when a sketch asks for the square wave. It only pulls down; a resistor on the module pulls it up to VCC. Optional: connect it to a GPIO with an interrupt on FALLING, or use it to wake the board from deep sleep.' },
      { label: 'SCL', desc: 'I2C clock. Connect to the pin named SCL (GPIO22 on the DevKit V1).' },
      { label: 'SDA', desc: 'I2C data. Connect to the pin named SDA (GPIO21 on the DevKit V1).' },
      { label: 'VCC', desc: 'Power, 2.3 to 5.5 V. Connect to 3V3, so that the pull-up resistors of the module do not put 5 V on the GPIOs.' },
      { label: 'GND', desc: 'Ground. Connect to GND.' },
    ]),
    props: { battery: { label: 'Coin cell fitted', kind: 'toggle', def: true } },
    i2c: () => 0x68,
    makeChip: (part, s) => new Ds3231(part, s.clock || (s.clock = newClock())),
    // The clock runs on through a restart of the bench for as long as there is a coin cell:
    // on the simulated time while a sketch runs, on the time of your computer in between.
    carry(part, old, s, fresh) {
      const ck = old.clock || newClock();
      s.clock = ck;
      if (!fresh) { s.dev = old.dev || null; return; }
      if (part.props.battery !== false) {
        ck.zero += ck.seen / 1000 + (ck.wall === null ? 0 : Date.now() - ck.wall);
        s.dev = old.dev || null;                    // the alarms are kept by the cell too
        if (s.dev) s.dev.checked = null;
      } else { ck.zero = Y2K; ck.lost = true; }
      ck.seen = 0; ck.wall = null;
    },
    initSim: () => ({ powered: false, sda: [], scl: [], dev: null, clock: null, sqw: false }),
    circuit(part, c, key, s) {
      powerLoad(part, c, key, null, 'VCC', 'GND', 16500);
      c.addR(key('SQW'), key('VCC'), 4700, null, true);
      c.addR(key('32K'), key('VCC'), 4700, null, true);
      if (s.sqw) c.addR(key('SQW'), key('GND'), 30, null, true);
    },
    after(part, c, key, s, ctx) {
      const v = supplyVoltage(c, key, 'VCC', 'GND');
      setPowered(s, v >= 2.3, ctx);
      if (!s.dev) s.dev = DEFS.ds3231.makeChip(part, s);
      busPins(c, key, s, ctx);
      s.sqwPins = ctx.pinsOn(key('SQW'));
      if (v > 4 && (s.sda.length || s.scl.length)) ctx.problem(`rtc-5v-${part.id}`, 'warn', `${ctx.label(part)} runs on ${v.toFixed(1)} V, and the resistors on the module pull SDA and SCL up to that. The GPIOs of the board take 3.3 V: move VCC to 3V3.`, part.id);
    },
    frame(part, s, ctx) {
      const ck = s.clock || (s.clock = newClock());
      if (!ctx.live) { if (ck.wall === null) ck.wall = Date.now(); return; }
      ck.seen = ctx.now;
      const d = s.dev;
      if (!d) return;
      d.frame(ctx.now);
      // The square wave of 1 Hz falls on the second, not on the next frame: the board that
      // listens on SQW gets the edge at its exact time.
      const ref = d.ctrl & 0x1C ? null : (s.sqwPins || []).find((r) => r.rt && r.chip);
      if (ref && !(s.edge && s.edge.rt === ref.rt && s.edge.at > ctx.now)) {
        const since = ((d.now(ctx.now) % 500) + 500) % 500;
        const at = ctx.now + (500 - since) * 1000;
        s.edge = { rt: ref.rt, at };
        ref.rt.schedule(at - ref.chip.t0, () => { const low = d.sqwLow(at + 1); if (low !== s.sqw) { s.sqw = low; ctx.dirty(); } });
      }
      const low = d.sqwLow(ctx.now);
      if (low !== s.sqw) { s.sqw = low; ctx.dirty(); }
      // the drawing shows the time: once a second is often enough
      const sec = Math.floor(d.now(ctx.now) / 1000);
      if (sec !== s.sec) { s.sec = sec; s.stamp = (s.stamp || 0) + 1; }
    },
  },

  /* ---------------- rotary encoder ---------------- */
  encoder: {
    name: 'Rotary encoder', des: 'RE', cat: 'input',
    blurb: 'A knob that turns without end and clicks from step to step, with a button under it.',
    box: { x: -39, y: -204, w: 158, h: 222 },
    pins: row(['GND', 'VCC', 'SW', 'DT', 'CLK'], [
      { label: 'GND', desc: 'Ground. Connect to GND.' },
      { label: '+', desc: 'Supply of the two pull-up resistors on the module. Connect to 3V3, so that CLK and DT rest at 3.3 V.' },
      { label: 'SW', desc: 'The button under the knob. It connects this pin to GND while pressed, so the GPIO needs INPUT_PULLUP.' },
      { label: 'DT', desc: 'The second contact. Read it at the moment CLK falls: HIGH means the knob went clockwise, LOW means the other way.' },
      { label: 'CLK', desc: 'The first contact. It goes LOW and HIGH again once for every click of the knob. Connect to a GPIO with an interrupt.' },
    ]),
    carry(part, old, s) { for (const k of ['pos', 'phase', 'queue', 'dir']) if (k in old) s[k] = old[k]; },
    initSim: () => ({ pos: 0, phase: 0, queue: 0, dir: 1, pressed: false, closed: false, was: false, turning: false }),
    circuit(part, c, key, s) {
      c.addR(key('CLK'), key('VCC'), 10000, null, true);
      c.addR(key('DT'), key('VCC'), 10000, null, true);
      const [clk, dt] = ENCODER_PHASES[s.phase] || ENCODER_PHASES[0];
      if (clk) c.addR(key('CLK'), key('GND'), 0.05, null, true);
      if (dt) c.addR(key('DT'), key('GND'), 0.05, null, true);
      if (s.closed) c.addR(key('SW'), key('GND'), 0.05, null);
    },
    // One click of the knob is four changes of the two contacts, a few milliseconds apart:
    // as fast as a hand turns, whatever the speed of the simulation.
    frame(part, s, ctx) {
      // the button under the knob is a push button like any other, and bounces like one
      contact(s, ctx, true);
      if (!ctx.live) s.turning = false;
      if (s.turning || (!s.phase && !s.queue)) return;
      const step = () => {
        if (!s.phase) s.dir = Math.sign(s.queue) || 1;
        s.phase = (s.phase + s.dir + 4) % 4;
        if (!s.phase) { s.pos += s.dir; s.queue -= s.dir; }
        ctx.touch();
        s.turning = ctx.live && (s.phase !== 0 || s.queue !== 0);
        if (s.turning) ctx.at(2500 + Math.random() * 1500, step);
      };
      step();
    },
  },

  /* ---------------- TFT touch display ---------------- */
  tft: {
    name: 'TFT touch display 2.8"', des: 'DS', cat: 'display',
    blurb: '240 × 320 pixels in colour on the SPI bus, under a touch panel you press with the mouse.',
    box: { x: -18, y: -388, w: 296, h: 406 },
    pins: row(['VCC', 'GND', 'CS', 'RESET', 'DC', 'MOSI', 'SCK', 'LED', 'MISO', 'T_CLK', 'T_CS', 'T_DIN', 'T_DO', 'T_IRQ'], [
      { label: 'VCC', desc: 'Power. Connect to 3V3 or to VIN; the module has its own regulator.' },
      { label: 'GND', desc: 'Ground. Connect to GND.' },
      { label: 'CS', desc: 'Chip select of the display. Any output-capable GPIO; it is the first number in Adafruit_ILI9341 tft(cs, dc, rst).' },
      { label: 'RESET', desc: 'Restarts the display while LOW. Connect it to the GPIO that is the third number in Adafruit_ILI9341 tft(cs, dc, rst), or to 3V3 and leave that number out. Left empty, the display stays blank.' },
      { label: 'DC', desc: 'Tells the display whether a byte is a command or picture data. Any output-capable GPIO; the second number in Adafruit_ILI9341 tft(cs, dc, rst).' },
      { label: 'SDI (MOSI)', desc: 'SPI data from the board to the display. Connect to the pin named MOSI (GPIO23 on the DevKit V1).' },
      { label: 'SCK', desc: 'SPI clock. Connect to the pin named SCK (GPIO18 on the DevKit V1).' },
      { label: 'LED', desc: 'The backlight. Connect to 3V3 for full brightness, or to a GPIO to dim it with PWM. Without it the picture is there but too dark to see.' },
      { label: 'SDO (MISO)', quiet: true, desc: 'SPI data from the display to the board. Drawing does not need it: leave it empty, or connect it to the pin named MISO.' },
      { label: 'T_CLK', desc: 'SPI clock of the touch chip. Connect to the same pin as SCK.' },
      { label: 'T_CS', desc: 'Chip select of the touch chip. Any output-capable GPIO; it is the number in XPT2046_Touchscreen ts(cs).' },
      { label: 'T_DIN', desc: 'SPI data to the touch chip. Connect to the same pin as SDI (MOSI).' },
      { label: 'T_DO', quiet: true, desc: 'SPI data from the touch chip. Connect to the pin named MISO (GPIO19 on the DevKit V1).' },
      { label: 'T_IRQ', desc: 'Goes LOW while the panel is touched. Optional: the second number in XPT2046_Touchscreen ts(cs, irq), or a GPIO with an interrupt on FALLING.' },
    ]),
    carry(part, old, s) { if (old.touch) s.touch = old.touch; },
    // touch: { x, y } in pixels of the panel while it is pressed. shown: the picture the
    // driver of the sketch has drawn, once the wiring lets it through.
    initSim: () => ({ powered: false, lit: 0, touch: null, shown: null, tft: null, why: '', pins: {}, seq: '' }),
    circuit(part, c, key, s) {
      // the electronics take about 10 mA, the backlight up to 80 mA more
      s.ohms = 3.3 / (0.01 + 0.08 * (s.lit || 0));
      powerLoad(part, c, key, null, 'VCC', 'GND', s.ohms);
      c.addR(key('LED'), key('GND'), 10000, null, true);
      if (s.powered) c.addV(key('T_IRQ'), key('GND'), s.touch ? 0 : VDD, 1000, null);
    },
    after(part, c, key, s, ctx) {
      const name = ctx.label(part);
      setPowered(s, supplyVoltage(c, key, 'VCC', 'GND') >= 3.0, ctx);
      // the backlight follows the voltage on LED, in steps so that a fade does not ask for a new solution every frame
      const lit = s.powered ? Math.round(Math.max(0, Math.min(1, supplyVoltage(c, key, 'LED', 'GND') / VDD)) * 20) / 20 : 0;
      if (lit !== s.lit) { s.lit = lit; ctx.again(); }
      for (const pin of DEFS.tft.pins) s.pins[pin.id] = ctx.pinsOn(key(pin.id));
      // the display object of the sketch that has its CS pin here, and what its other pins say
      const on = (pin, rt, gpio) => s.pins[pin].some((r) => r.rt === rt && r.gpio === gpio);
      let tft = null, why = '';
      for (const r of s.powered ? s.pins.CS : []) {
        const q = r.rt ? r.rt.tfts.find((x) => x.begun && x.cs === r.gpio) : null;
        if (!q) continue;
        const bus = q.bus();
        const miss = [['DC', q.dc], ['MOSI', bus.mosi], ['SCK', bus.sck]].find(([pin, gpio]) => !on(pin, r.rt, gpio));
        tft = q;
        if (miss) why = `its ${DEFS.tft.pinMap[miss[0]].label} pin is not on GPIO${miss[1]}`;
        else if (q.rst >= 0 && !on('RESET', r.rt, q.rst)) why = `the sketch resets it through GPIO${q.rst}, and its RESET pin is somewhere else`;
        else if (q.rst < 0 && supplyVoltage(c, key, 'RESET', 'GND') < 2) why = 'its RESET pin is not HIGH. Connect RESET to 3V3, or to a GPIO that is the third number in Adafruit_ILI9341 tft(cs, dc, rst)';
        break;
      }
      if (tft && why) ctx.problem(`tft-wire-${part.id}`, 'warn', `${name} is selected by the sketch but shows nothing: ${why}.`, part.id);
      else if (tft && !s.lit) ctx.problem(`tft-led-${part.id}`, 'info', `${name} has a picture, but its backlight is off. Connect the LED pin to 3V3.`, part.id);
      s.tft = tft; s.why = why;
    },
    frame(part, s, ctx) {
      const shown = ctx.live && s.powered && s.tft && !s.why ? s.tft.m : null;
      const seq = `${shown ? shown.seq : '-'}:${s.lit}:${!!s.powered}:${s.touch ? `${s.touch.x},${s.touch.y}` : ''}`;
      if (shown !== s.shown || seq !== s.seq) { s.shown = shown; s.seq = seq; s.stamp = (s.stamp || 0) + 1; }
    },
  },

  /* ---------------- joystick ---------------- */
  joystick: {
    name: 'Joystick module', des: 'JS', cat: 'input',
    blurb: 'Two potentiometers under one stick, and a button when you press it.',
    box: { x: -22, y: -152, w: 124, h: 158 },
    pins: [
      { id: 'GND', x: 0, y: 0, label: 'GND', desc: 'Ground. Connect to GND.' },
      { id: 'VCC', x: PITCH, y: 0, label: '+5V', desc: 'Supply of both potentiometers. Despite the name printed on it, connect it to 3V3: the outputs reach whatever voltage is here.' },
      { id: 'VRX', x: PITCH * 2, y: 0, label: 'VRx', desc: 'Left and right as a voltage. Connect to an ADC pin.' },
      { id: 'VRY', x: PITCH * 3, y: 0, label: 'VRy', desc: 'Up and down as a voltage. Connect to an ADC pin.' },
      { id: 'SW', x: PITCH * 4, y: 0, label: 'SW', desc: 'The button under the stick. It connects this pin to GND while pressed, so the GPIO needs INPUT_PULLUP.' },
    ],
    props: { spring: { label: 'Springs back to the middle', kind: 'toggle', def: true } },
    initSim: () => ({ jx: 0, jy: 0, pressed: false, closed: false, was: false }),
    circuit(part, c, key, s) {
      for (const [pin, v] of [['VRX', s.jx], ['VRY', s.jy]]) {
        const x = Math.max(0.001, Math.min(0.999, ((v || 0) + 1) / 2));
        c.addR(key('GND'), key(pin), 10000 * x, null, true);
        c.addR(key(pin), key('VCC'), 10000 * (1 - x), null, true);
      }
      if (s.closed) c.addR(key('SW'), key('GND'), 0.05, null);
    },
    // the button under the stick is a push button like any other, and bounces like one
    frame(part, s, ctx) { contact(s, ctx, true); },
  },

  /* ---------------- keypad ---------------- */
  keypad: {
    name: 'Keypad 4 × 4', des: 'KP', cat: 'input',
    blurb: 'Sixteen keys on eight wires: four rows, four columns, and every key joins one of each.',
    box: { x: -34, y: -256, w: 208, h: 268 },
    pins: row(['R1', 'R2', 'R3', 'R4', 'C1', 'C2', 'C3', 'C4'], [
      ...[1, 2, 3, 4].map((n) => ({ label: `Row ${n}`, desc: `Every key of row ${n} (${KEYPAD.keys[n - 1].split('').join(' ')}) has one of its two contacts here. Connect to any GPIO; it is number ${n} in the rowPins array of the Keypad library, which switches the pull-up on by itself.` })),
      ...[1, 2, 3, 4].map((n) => ({ label: `Column ${n}`, desc: `Every key of column ${n} (${KEYPAD.keys.map((r) => r[n - 1]).join(' ')}) has its other contact here. Connect to any output-capable GPIO; it is number ${n} in the colPins array.` })),
    ]),
    carry(part, old, s) { if (old.down) s.down = old.down; },
    // down: the keys that are held, one bit each, row by row from the top left
    initSim: () => ({ down: 0 }),
    circuit(part, c, key, s) {
      for (let i = 0; i < 16; i++) if (s.down & (1 << i)) c.addR(key('R' + ((i >> 2) + 1)), key('C' + ((i & 3) + 1)), KEYPAD.ohms, null);
    },
  },

  /* ---------------- 7-segment digit ---------------- */
  sevenseg: {
    name: '7-segment digit', des: 'DS', cat: 'display',
    blurb: 'Eight LEDs in one case, seven bars and a point, with one leg in common.',
    box: { x: -12, y: -138, w: 104, h: 156 },
    // seen from the front, point at the bottom right: five legs below, five above
    pins: [
      { id: 'E', x: 0, y: 0, label: 'Segment E', desc: 'The lower left bar. Through a resistor of its own to a GPIO.' },
      { id: 'D', x: PITCH, y: 0, label: 'Segment D', desc: 'The bar at the bottom. Through a resistor of its own to a GPIO.' },
      { id: 'COM1', x: PITCH * 2, y: 0, label: 'Common', desc: 'The leg all eight LEDs share. To GND on a common-cathode digit, to 3V3 on a common-anode one. Joined inside to the common leg of the upper row: one of the two is enough.' },
      { id: 'C', x: PITCH * 3, y: 0, label: 'Segment C', desc: 'The lower right bar. Through a resistor of its own to a GPIO.' },
      { id: 'DP', x: PITCH * 4, y: 0, label: 'Decimal point', desc: 'The point at the bottom right. Through a resistor of its own to a GPIO.' },
      { id: 'G', x: 0, y: -PITCH * 6, label: 'Segment G', desc: 'The bar in the middle. Through a resistor of its own to a GPIO.' },
      { id: 'F', x: PITCH, y: -PITCH * 6, label: 'Segment F', desc: 'The upper left bar. Through a resistor of its own to a GPIO.' },
      { id: 'COM2', x: PITCH * 2, y: -PITCH * 6, label: 'Common', desc: 'The same leg as the common one in the lower row.' },
      { id: 'A', x: PITCH * 3, y: -PITCH * 6, label: 'Segment A', desc: 'The bar at the top. Through a resistor of its own to a GPIO.' },
      { id: 'B', x: PITCH * 4, y: -PITCH * 6, label: 'Segment B', desc: 'The upper right bar. Through a resistor of its own to a GPIO.' },
    ],
    links: [['COM1', 'COM2']],
    props: {
      color: { label: 'Colour', kind: 'select', options: Object.fromEntries(Object.entries(LED_COLORS).map(([k, v]) => [k, v.name])), def: 'red' },
      common: { label: 'Common leg', kind: 'select', options: { cathode: 'Cathode, to GND', anode: 'Anode, to 3V3' }, def: 'cathode' },
    },
    // one entry for each of A B C D E F G DP. lit: how bright it shows; seg: its own heat
    initSim: () => ({ cur: SEGMENTS.map(() => 0), lit: SEGMENTS.map(() => 0), seg: SEGMENTS.map(() => ({ lum: 0, watts: 0, temp: AMBIENT, burned: false })), reversed: false }),
    circuit(part, c, key, s) {
      const col = LED_COLORS[part.props.color] || LED_COLORS.red, anode = part.props.common === 'anode';
      s.els = SEGMENTS.map((id, i) => (s.seg[i].burned ? null : anode ? c.addD(key('COM1'), key(id), col.vf, col.rs, part) : c.addD(key(id), key('COM1'), col.vf, col.rs, part)));
    },
    after(part, c, key, s, ctx) {
      const col = LED_COLORS[part.props.color] || LED_COLORS.red, anode = part.props.common === 'anode', name = ctx.label(part);
      let worst = 0, peak = 0, total = 0;
      s.els.forEach((e, i) => {
        const q = s.seg[i], cur = e ? c.current(e) : { avg: 0, peak: 0 };
        s.cur[i] = Math.max(0, cur.avg);
        q.lum = ledBrightness(s.cur[i]);
        q.watts = s.cur[i] * (col.vf + col.rs * Math.max(0, cur.peak));
        if (q.watts > s.seg[worst].watts) worst = i;
        peak = Math.max(peak, cur.peak);
        total += s.cur[i];
      });
      // every LED the wrong way round: the digit is of the other kind than the wiring expects
      const vc = c.voltage(key('COM1'));
      s.reversed = total < 1e-6 && vc !== null && SEGMENTS.some((id) => { const v = c.voltage(key(id)); return v !== null && (anode ? v - vc : vc - v) > 1.2; });
      if (total > 1e-5) s.litAt = ctx.now;
      if (s.reversed && !shoneLately(s, ctx)) {
        ctx.problem(`rev-${part.id}`, 'info', `${name} is a common-${anode ? 'anode' : 'cathode'} digit: its common leg goes to ${anode ? '3V3' : 'GND'}, and a segment lights while its pin is ${anode ? 'LOW' : 'HIGH'}. As it is wired, every LED in it is the wrong way round. Change the wiring, or the kind of digit in its settings.`, part.id);
      }
      const label = SEGMENTS[worst] === 'DP' ? 'the decimal point' : `segment ${SEGMENTS[worst]}`;
      heatProblem('sevenseg', part, s.seg[worst], ctx, `${formatAmps(s.cur[worst])} through ${label} turn into ${formatWatts(s.seg[worst].watts)} of heat`);
      if (peak > 0.025 && settlesAt(THERMAL.sevenseg, s.seg[worst].watts) < THERMAL.sevenseg.hot) {
        ctx.problem(`over-${part.id}`, 'warn', `A segment of ${name} is carrying ${formatAmps(peak)}, more than the usual 20 mA. Give every segment a series resistor of its own (220 Ω is a safe start).`, part.id);
      }
    },
    slice(part, s, dtUs) { for (const q of s.seg) lightAdd(q, q.lum, dtUs); },
    frame(part, s, ctx, dtUs) {
      s.seg.forEach((q, i) => {
        const amps = s.cur[i];
        if (warm(q, THERMAL.sevenseg, ctx, dtUs)) {
          ctx.sticky(`burn-${part.id}-${i}`, 'error', `${SEGMENTS[i] === 'DP' ? 'The decimal point' : `Segment ${SEGMENTS[i]}`} of ${ctx.label(part)} burned out: ${formatAmps(amps)} heated it past ${THERMAL.sevenseg.max} °C. Every segment is an LED and needs a series resistor of its own. Press Compile to fit a new digit.`, part.id);
        }
        const lum = lightTake(q, q.lum);
        s.lit[i] = q.burned || !ctx.live ? 0 : lum * (1 - 0.4 * heatLevel('sevenseg', q));
      });
    },
  },

  /* ---------------- 4-digit display with a TM1637 ---------------- */
  tm1637: {
    name: '4-digit display (TM1637)', des: 'DS', cat: 'display',
    blurb: 'Four 7-segment digits and a colon behind a driver chip that takes two wires.',
    box: { x: -74, y: -104, w: 208, h: 122 },
    pins: row(['CLK', 'DIO', 'VCC', 'GND'], [
      { label: 'CLK', desc: 'The clock line. Any output-capable GPIO; it is the first number in TM1637Display display(clk, dio).' },
      { label: 'DIO', desc: 'The data line. Any output-capable GPIO; it is the second number in TM1637Display display(clk, dio).' },
      { label: 'VCC', desc: 'Power, 3.3 to 5 V. Connect to 3V3: the module pulls CLK and DIO up to this voltage, and the GPIOs of the board take 3.3 V.' },
      { label: 'GND', desc: 'Ground. Connect to GND.' },
    ]),
    // tm: the TM1637Display object of the sketch that has its CLK pin here. model: what it
    // shows once DIO is wired too, { seg: one byte for each digit, bright: 0 to 7, on }
    initSim: () => ({ powered: false, tm: null, why: '', model: null, seq: '', clk: [], dio: [], load: 0, amps: 0 }),
    circuit(part, c, key, s) {
      // the chip takes about 4 mA, every lit segment up to 2.5 mA at full brightness
      s.ohms = 5 / (0.004 + (s.load || 0) * 0.005);
      powerLoad(part, c, key, null, 'VCC', 'GND', s.ohms);
      c.addR(key('CLK'), key('VCC'), 10000, null, true);
      c.addR(key('DIO'), key('VCC'), 10000, null, true);
    },
    after(part, c, key, s, ctx) {
      const v = supplyVoltage(c, key, 'VCC', 'GND'), name = ctx.label(part);
      s.amps = Math.max(0, v) / s.ohms;
      setPowered(s, v >= 3.0, ctx);
      s.clk = ctx.pinsOn(key('CLK'));
      s.dio = ctx.pinsOn(key('DIO'));
      const on = (list, rt, gpio) => list.some((r) => r.rt === rt && r.gpio === gpio);
      let tm = null, why = '';
      for (const r of s.powered ? s.clk : []) {
        const q = r.rt ? r.rt.tms.find((x) => x.clk === r.gpio) : null;
        if (!q) continue;
        tm = q;
        if (!on(s.dio, r.rt, q.dio)) why = `its DIO pin is not on GPIO${q.dio}`;
        break;
      }
      if (!tm && s.powered) {
        // both wires there, each on the pin of the other
        for (const r of s.dio) {
          const q = r.rt ? r.rt.tms.find((x) => x.clk === r.gpio && on(s.clk, r.rt, x.dio)) : null;
          if (q) { tm = q; why = `CLK and DIO are swapped: the sketch has CLK on GPIO${q.clk} and DIO on GPIO${q.dio}`; break; }
        }
      }
      if (tm && why) ctx.problem(`tm-wire-${part.id}`, 'warn', `${name} is driven by the sketch but shows nothing: ${why}.`, part.id);
      if (v > 4 && (s.clk.length || s.dio.length)) ctx.problem(`tm-5v-${part.id}`, 'warn', `${name} runs on ${v.toFixed(1)} V, and the resistors on the module pull CLK and DIO up to that. The GPIOs of the board take 3.3 V: move VCC to 3V3.`, part.id);
      s.tm = tm; s.why = why;
    },
    frame(part, s, ctx) {
      const m = ctx.live && s.powered && s.tm && !s.why ? s.tm.m : null;
      // the supply current in steps of 5 mA
      let lit = 0;
      if (m && m.on) for (const b of m.seg.subarray(0, 4)) for (let k = 0; k < 8; k++) lit += (b >> k) & 1;
      const load = m ? Math.round((lit * 0.0025 * ((m.bright + 1) / 8)) / 0.005) : 0;
      if (load !== s.load) { s.load = load; ctx.again(); }
      const seq = m ? String(m.seq) : '-';
      if (m !== s.model || seq !== s.seq) { s.model = m; s.seq = seq; s.stamp = (s.stamp || 0) + 1; }
    },
  },

  /* ---------------- stepper motor ---------------- */
  stepper: {
    name: 'Stepper motor (28BYJ-48)', des: 'M', cat: 'output',
    blurb: 'Turns in small, exact steps. Comes with its driver board, which lets four GPIOs switch the four coils.',
    box: { x: -32, y: -252, w: 164, h: 270 },
    pins: row(['IN1', 'IN2', 'IN3', 'IN4', 'GND', 'VCC'], [
      { label: 'IN1', desc: 'Switches the first coil (blue wire) on while HIGH. Any output-capable GPIO. With the Stepper library the four pins go in the order IN1, IN3, IN2, IN4: Stepper motor(2048, in1, in3, in2, in4).' },
      { label: 'IN2', desc: 'Switches the second coil (pink wire) on while HIGH. Any output-capable GPIO.' },
      { label: 'IN3', desc: 'Switches the third coil (yellow wire) on while HIGH. Any output-capable GPIO.' },
      { label: 'IN4', desc: 'Switches the fourth coil (orange wire) on while HIGH. Any output-capable GPIO.' },
      { label: '− (GND)', desc: 'Ground of the motor supply. Connect to GND.' },
      { label: '+ (5 V)', desc: 'Supply of the motor. It needs 5 V: connect to VIN, or to a battery pack whose minus pole is joined to GND. A coil takes about 100 mA, which no GPIO and no 3V3 pin should have to give.' },
    ]),
    carry(part, old, s, fresh) { if (!fresh && old.rotor !== undefined) { s.rotor = old.rotor; s.field = old.field; } },
    // rotor: where the rotor is, in half steps (4096 of them turn the shaft once). field:
    // where the coils pull it to. mask: the coils that are on, IN1 the lowest bit.
    initSim: () => ({ powered: false, in: [[], [], [], []], mask: 0, seen: 0, n: 0, rotor: 0, field: 0, goal: null, at: null, angle: 0, rpm: 0, led: [0, 0, 0, 0], acc: [0, 0, 0, 0], accT: 0, lost: 0, cancel: 0, amps: 0 }),
    circuit(part, c, key, s) {
      // what the board's own pins say right now; an input nothing of the board drives keeps what the last solution found
      let n = 0;
      s.in.forEach((list, i) => {
        const drives = list.map((r) => r.rt && r.rt.drive(r.gpio)).filter((d) => d && d.r <= 1000);
        if (drives.length ? drives.some((d) => d.pwm || d.v > 1.6) : s.mask & (1 << i)) n++;
        c.addR(key('IN' + (i + 1)), key('GND'), 10000, null, true);
      });
      s.n = n;
      s.ohms = n ? STEPPER.coil / n : 20000;
      powerLoad(part, c, key, null, 'VCC', 'GND', s.ohms);
    },
    after(part, c, key, s, ctx) {
      const v = supplyVoltage(c, key, 'VCC', 'GND'), name = ctx.label(part);
      s.amps = Math.max(0, v) / s.ohms;
      setPowered(s, v >= STEPPER.minV, ctx);
      if (!s.powered && v > 2.5) ctx.problem(`stepper-v-${part.id}`, 'warn', `${name} only gets ${v.toFixed(1)} V. The 28BYJ-48 is a 5 V motor and hardly moves on less: connect + to VIN.`, part.id);
      const g = c.voltage(key('GND'));
      let mask = 0, n = 0;
      s.in.forEach((_, i) => {
        s.in[i] = ctx.pinsOn(key('IN' + (i + 1)));
        const a = c.onVoltage(key('IN' + (i + 1)));
        if (a !== null && g !== null && a - g > 1.4) { mask |= 1 << i; n++; }
      });
      s.mask = mask;
      if (n !== s.n) ctx.again();
    },
    // a pin of a board changed: the rotor moves on to this moment, then follows the new field
    onEdge(part, s, rt, gpio, level, ctx) {
      let ref = null;
      for (const list of s.in) ref = ref || list.find((r) => r.rt === rt && r.gpio === gpio);
      if (!ref) return;
      stepperRun(s, ref.chip.t0 + rt.t);
      stepperPull(part, s, ctx);
    },
    frame(part, s, ctx, dtUs) {
      if (!ctx.live) { s.at = null; s.goal = null; s.rpm = 0; s.led = [0, 0, 0, 0]; s.acc = [0, 0, 0, 0]; s.accT = 0; return; }
      const was = s.shown === undefined ? s.rotor : s.shown;      // where the last frame left it
      stepperRun(s, ctx.now);
      if (s.mask !== s.seen || (!s.powered && s.goal !== null)) stepperPull(part, s, ctx);      // an input that no sketch moved
      s.angle = (((s.rotor / STEPPER.perTurn) * 360) % 360 + 360) % 360;
      if (dtUs > 0) s.rpm += (((s.rotor - was) / STEPPER.perTurn) / (dtUs / 6e7) - s.rpm) * 0.25;
      if (Math.abs(s.rpm) < 0.01) s.rpm = 0;
      s.shown = s.rotor;
      // the four LEDs of the driver board: the share of this frame each coil was on
      s.led = s.acc.map((t, i) => (s.accT > 0 ? t / s.accT : (s.powered && s.mask >> i) & 1));
      s.acc = [0, 0, 0, 0]; s.accT = 0;
    },
  },

  /* ---------------- DS18B20 ---------------- */
  ds18b20: {
    name: 'DS18B20 temperature sensor', des: 'U', cat: 'sensor',
    blurb: 'A thermometer on one data wire. Several can share that wire: each has an address of its own.',
    box: { x: -12, y: -52, w: 64, h: 58 },
    pins: [
      { id: 'GND', x: 0, y: 0, label: 'GND', desc: 'The left leg with the flat side towards you. Connect to GND.' },
      { id: 'DQ', x: PITCH, y: 0, label: 'DQ (data)', desc: 'The middle leg, the 1-Wire data line. Connect to any GPIO, and put a resistor of 4.7 kΩ between this leg and 3V3: nothing on the line ever drives it HIGH, the resistor does. One resistor serves every sensor on the line.' },
      { id: 'VDD', x: PITCH * 2, y: 0, label: 'VDD', desc: 'The right leg. Power, 3.0 to 5.5 V: connect to 3V3. Swapped with GND, the chip gets hot enough to burn a finger and dies.' },
    ],
    props: { temperature: { label: 'Temperature', kind: 'range', min: -55, max: 125, step: 0.5, unit: '°C', def: 21.5, live: true } },
    makeChip: (part) => new Ds18b20(part),
    carry(part, old, s, fresh) { carryChip(part, old, s, fresh); },
    initSim: () => ({ powered: false, fried: false, dev: null, dq: [], hadPower: false }),
    circuit(part, c, key, s) { if (!s.fried) powerLoad(part, c, key, null, 'VDD', 'GND', 3300); else c.addR(key('VDD'), key('GND'), 8, null, true); },
    after(part, c, key, s, ctx) {
      const v = supplyVoltage(c, key, 'VDD', 'GND'), name = ctx.label(part);
      if (v < -2.5 && !s.fried) { s.fried = true; ctx.again(); }
      if (s.fried) ctx.problem(`ds18-v-${part.id}`, 'error', `${name} is in backwards: its VDD leg is on GND and its GND leg on the supply. A DS18B20 wired like this draws a large current, gets burning hot and is dead. With the flat side towards you the legs are GND, DQ, VDD. Turn it round, then press Compile to fit a new one.`, part.id);
      setPowered(s, !s.fried && v >= 3.0, ctx);
      chipPower(part, s);
      s.dq = ctx.pinsOn(key('DQ'));
      const a = c.node(key('VDD')), g = c.node(key('GND'));
      if (!s.fried && s.dq.length && a !== null && a === g) {
        ctx.problem(`ds18-v-${part.id}`, 'info', `${name} has VDD and GND joined, which is how a DS18B20 is wired to live on its data line alone. This bench does not model that: connect VDD to 3V3.`, part.id);
      }
    },
  },

  /* ---------------- microSD card ---------------- */
  sdcard: {
    name: 'MicroSD card module', des: 'SD', cat: 'storage',
    blurb: 'A memory card on the SPI bus. A sketch keeps files on it: a log, settings, readings.',
    box: { x: -16, y: -196, w: 132, h: 214 },
    pins: row(['GND', 'VCC', 'MISO', 'MOSI', 'SCK', 'CS'], [
      { label: 'GND', desc: 'Ground. Connect to GND.' },
      { label: 'VCC', desc: 'Power. Connect to 3V3 or to VIN; the module has a regulator of its own for the card.' },
      { label: 'MISO', desc: 'SPI data from the card to the board. Connect to the pin named MISO (GPIO19 on the DevKit V1).' },
      { label: 'MOSI', desc: 'SPI data from the board to the card. Connect to the pin named MOSI (GPIO23 on the DevKit V1).' },
      { label: 'SCK', desc: 'SPI clock. Connect to the pin named SCK (GPIO18 on the DevKit V1).' },
      { label: 'CS', desc: 'Chip select. Any output-capable GPIO; it is the number in SD.begin(cs). GPIO5 is what SD.begin() takes when it gets none.' },
    ]),
    props: {
      card: { label: 'Card in the slot', kind: 'toggle', def: true, live: true },
      size: { label: 'Card', kind: 'select', options: { 2: '2 GB (SD)', 8: '8 GB (SDHC)', 32: '32 GB (SDHC)' }, def: 8, number: true },
      keep: { label: 'Files stay on the card when the sketch starts again', kind: 'toggle', def: true },
    },
    // The files belong to the card, not to the run: they are still there after Compile.
    // What a file had not been closed or flushed for is lost with the restart, as on a real card.
    carry(part, old, s, fresh) {
      if (!old.fs || (fresh && part.props.keep === false)) return;
      s.fs = old.fs;
      s.fs.cut();
    },
    // fs: the files (made by the SD library in runtime.js on first use). sd: the SD object
    // of the sketch that has its CS pin here; why: what keeps it from reaching the card.
    initSim: () => ({ powered: false, fs: null, sd: null, why: '', pins: {}, busy: false, seq: '' }),
    circuit(part, c, key, s) {
      // about 1 mA while nothing happens, about 30 mA while the card is mounted
      s.ohms = s.busy ? 110 : 3300;
      powerLoad(part, c, key, null, 'VCC', 'GND', s.ohms);
      // the resistor on the module that holds the data line HIGH while the card says nothing
      if (s.powered) c.addV(key('MISO'), key('GND'), VDD, 10000, null);
    },
    after(part, c, key, s, ctx) {
      const name = ctx.label(part);
      setPowered(s, supplyVoltage(c, key, 'VCC', 'GND') >= 3.0, ctx);
      for (const pin of DEFS.sdcard.pins) s.pins[pin.id] = ctx.pinsOn(key(pin.id));
      if (s.fs && (!s.powered || part.props.card === false)) {
        s.fs.cut();
        const lost = s.fs.takeLost();
        if (lost) ctx.sticky(`sd-cut-${part.id}`, 'warn', `On ${name}, ${lost}`, part.id);
      }
      const on = (pin, rt, gpio) => s.pins[pin].some((r) => r.rt === rt && r.gpio === gpio);
      let sd = null, why = '';
      for (const r of s.powered ? s.pins.CS : []) {
        const q = r.rt ? r.rt.o.SD : null;
        if (!q || !q.tried || q.cs !== r.gpio) continue;
        const bus = q.bus();
        const miss = [['SCK', bus.sck], ['MOSI', bus.mosi], ['MISO', bus.miso]].find(([pin, gpio]) => !on(pin, r.rt, gpio));
        sd = q;
        if (miss) { why = `its ${miss[0]} pin is not on GPIO${miss[1]}`; ctx.problem(`sd-wire-${part.id}`, 'warn', `${name} is selected by the sketch but does not answer: ${why}.`, part.id); }
        else if (part.props.card === false) why = 'there is no card in the slot';       // SD.begin() says so itself
        break;
      }
      s.sd = sd; s.why = why;
      const busy = !!(sd && !why && sd.mounted);
      if (busy !== s.busy) { s.busy = busy; ctx.again(); }
    },
    frame(part, s) {
      const fs = s.fs;
      const seq = `${part.props.card !== false}:${!!s.powered}:${fs ? fs.seq : 0}`;
      if (seq !== s.seq) { s.seq = seq; s.stamp = (s.stamp || 0) + 1; }
    },
  },

  /* ---------------- 74HC595 shift register ---------------- */
  // Eight outputs from three GPIOs. The chip takes every edge on its clock and latch pins
  // as it comes (onEdge), so shiftOut(), SPI.transfer() and pins toggled by hand all work,
  // and so does a second chip on Q7S of the first.
  hc595: {
    name: 'Shift register (74HC595)', des: 'U', cat: 'power', edgeFast: true,
    blurb: 'Eight outputs from three GPIOs: the bits go in one after the other and come out side by side.',
    box: { x: -14, y: -72, w: 168, h: 84 },
    // the notch is on the left: pin 1 at the bottom left, pin 16 above it
    pins: [
      ...row(['Q1', 'Q2', 'Q3', 'Q4', 'Q5', 'Q6', 'Q7', 'GND'], [
        ...[1, 2, 3, 4, 5, 6, 7].map((n) => ({ label: `Q${n}`, desc: `Output ${n}. HIGH or LOW as bit ${n} of the byte that was latched last. Good for an LED with its resistor; a HIGH output gives what VCC has.` })),
        { label: 'GND', desc: 'Ground. Connect to GND.' },
      ]),
      ...row(['VCC', 'Q0', 'DS', 'OE', 'STCP', 'SHCP', 'MR', 'Q7S'], [
        { label: 'VCC', desc: 'Power, 2 to 6 V. Connect to 3V3: then a HIGH from a GPIO is high enough for the chip.' },
        { label: 'Q0', desc: 'Output 0: bit 0 of the byte that was latched last, which is the bit that went in last.' },
        { label: 'DS (data)', desc: 'Serial data in. The level here is taken in at every rising edge of SHCP. Connect to a GPIO; it is the first argument of shiftOut(). On a second chip: to Q7S of the first.' },
        { label: 'OE (output enable)', desc: 'The outputs are on while this pin is LOW. Connect to GND. HIGH lets go of all eight outputs at once.' },
        { label: 'STCP (latch)', desc: 'A rising edge here copies the eight bits that were shifted in to the outputs. Connect to a GPIO: LOW before shiftOut(), HIGH after it.' },
        { label: 'SHCP (clock)', desc: 'Shift clock: every rising edge moves all bits on by one and takes a new one in from DS. Connect to a GPIO; it is the second argument of shiftOut().' },
        { label: 'MR (reset)', desc: 'LOW clears the shift register. Connect to VCC so that it never does.' },
        { label: 'Q7S (serial out)', desc: 'The bit that falls out at the far end. To DS of a second 74HC595 for sixteen outputs; otherwise leave it empty.' },
      ], -PITCH * 3),
    ],
    props: {},
    // sr: the bits shifted in so far; out: the byte on the outputs; q7s: what Q7S shows
    initSim: () => ({ powered: false, sr: 0, out: 0, q7s: 0, oe: false, reset: false, ds: 0, pins: {}, up: null, els: [], amps: 0, stamp: 0 }),
    circuit(part, c, key, s) {
      c.addR(key('VCC'), key('GND'), 60000, null, true);
      s.els = [];
      if (!s.powered) return;
      // a CMOS output is a switch to one of the two rails
      if (s.oe) for (let i = 0; i < 8; i++) s.els.push(c.addR(key('Q' + i), key((s.out >> i) & 1 ? 'VCC' : 'GND'), 45, null, true));
      c.addR(key('Q7S'), key(s.q7s ? 'VCC' : 'GND'), 45, null, true);
    },
    after(part, c, key, s, ctx) {
      const name = ctx.label(part);
      const v = supplyVoltage(c, key, 'VCC', 'GND');
      setPowered(s, v >= 1.8, ctx);
      for (const pin of ['SHCP', 'STCP', 'DS', 'MR', 'OE']) s.pins[pin] = ctx.pinsOn(key(pin));
      s.ready = true;
      s.up = ctx.partsOn(key('DS'), 'hc595', 'Q7S').find((p) => p !== part) || null;
      if (!s.powered) { s.sr = 0; s.out = 0; s.q7s = 0; s.amps = 0; return; }
      const oe = logicIn(c, key, ctx, 'OE', v / 2), mr = logicIn(c, key, ctx, 'MR', v / 2), ds = logicIn(c, key, ctx, 'DS', v / 2);
      s.ds = ds === null ? 0 : ds >= 0.5 ? 1 : 0;
      const used = ['SHCP', 'STCP'].some((pin) => s.pins[pin].length);
      if (used && oe === null) ctx.problem(`595-oe-${part.id}`, 'info', `The OE pin of ${name} is not connected. A real chip then switches its outputs on and off as it pleases; this one keeps them off. Connect OE to GND.`, part.id);
      if (used && mr === null) ctx.problem(`595-mr-${part.id}`, 'info', `The MR pin of ${name} is not connected. A real chip then clears itself at random; this one stays cleared. Connect MR to VCC.`, part.id);
      if (used && v > 4 && s.pins.SHCP.some((r) => r.rt)) ctx.problem(`595-5v-${part.id}`, 'info', `${name} runs on ${v.toFixed(1)} V. At that supply it only takes ${(0.7 * v).toFixed(1)} V and more for a HIGH, and a GPIO gives 3.3 V: on a real bench the chip then misses bits now and then. Connect VCC to 3V3.`, part.id);
      const on = oe !== null && oe < 1, reset = mr === null || mr < 0.5;
      if (reset && (s.sr || s.q7s)) { s.sr = 0; s.q7s = 0; ctx.again(); }
      s.reset = reset;
      if (on !== s.oe) { s.oe = on; s.stamp++; ctx.again(); }
      const each = s.els.map((el) => Math.abs(c.current(el).avg));
      s.amps = each.reduce((a, b) => a + b, 0);
      const most = Math.max(0, ...each);
      if (most > 0.025) ctx.problem(`595-out-${part.id}`, 'warn', `Q${each.indexOf(most)} of ${name} carries ${formatAmps(most)}. An output of a 74HC595 is good for about 6 mA, and 20 mA at the very most: give every LED a series resistor of 220 Ω or more.`, part.id);
      else if (s.amps > 0.07) ctx.problem(`595-sum-${part.id}`, 'warn', `The outputs of ${name} carry ${formatAmps(s.amps)} together, and the chip is made for 70 mA in all. Use larger resistors, or a transistor for what needs more.`, part.id);
    },
    // rt: the runtime of the board whose pin changed
    onEdge(part, s, rt, gpio, level, ctx) {
      if (!s.powered) return false;
      const is = (pin) => (s.pins[pin] || []).some((r) => r.rt === rt && r.gpio === gpio);
      let mine = false;
      if (is('MR')) { mine = true; s.reset = !level; if (!level) s.sr = 0; }
      if (is('SHCP')) {
        mine = true;
        if (level) {
          if (!s.reset) s.sr = ((s.sr << 1) | chainBit(s, 'DS', ctx, 'q7s')) & 255;
        } else if (s.q7s !== (s.sr >> 7)) {
          // Q7S follows half a clock later, so a second chip still sees the old bit at the edge
          s.q7s = s.sr >> 7;
          ctx.again();
        }
      }
      if (is('STCP')) {
        mine = true;
        if (level && s.out !== s.sr) { s.out = s.sr; s.stamp++; ctx.dirty(); }
      }
      return mine;
    },
  },

  /* ---------------- PCF8574 ---------------- */
  // Eight pins on the I2C bus. The chip (sensors.js) keeps the byte that was written last;
  // here that byte becomes the circuit, and the levels the circuit leaves on the pins go
  // back to the chip for the next read.
  pcf8574: {
    name: 'I/O expander (PCF8574)', des: 'U', cat: 'power',
    blurb: 'Eight more pins on the two wires of the I2C bus, each of them an output or an input.',
    box: { x: -14, y: -72, w: 168, h: 84 },
    // the notch is on the left: pin 1 at the bottom left, pin 16 above it
    pins: [
      ...row(['A0', 'A1', 'A2', 'P0', 'P1', 'P2', 'P3', 'VSS'], [
        ...[0, 1, 2].map((n) => ({ label: `A${n} (address)`, desc: `Address bit ${n}. On GND it counts nothing, on VDD it adds ${1 << n} to the address 0x20. Do not leave it empty.` })),
        ...[0, 1, 2, 3].map(pcfPin),
        { label: 'VSS', desc: 'Ground. Connect to GND.' },
      ]),
      ...row(['VDD', 'SDA', 'SCL', 'INT', 'P7', 'P6', 'P5', 'P4'], [
        { label: 'VDD', desc: 'Power, 2.5 to 6 V. Connect to 3V3, so that the levels on the bus fit those of the ESP32.' },
        { label: 'SDA', desc: 'I2C data. Connect to the pin named SDA (GPIO21 on the DevKit V1).' },
        { label: 'SCL', desc: 'I2C clock. Connect to the pin named SCL (GPIO22 on the DevKit V1).' },
        { label: 'INT (interrupt)', desc: 'Pulled LOW when one of the eight pins changes, and let go when the port is read or written. It never drives HIGH: the GPIO it goes to needs INPUT_PULLUP. Optional.' },
        ...[7, 6, 5, 4].map(pcfPin),
      ], -PITCH * 3),
    ],
    props: {},
    i2c: (part, s) => s.addr || 0x20,
    makeChip: (part) => new Pcf8574(part),
    carry: carryChip,
    initSim: () => ({ powered: false, sda: [], scl: [], addr: 0x20, dev: null, v: VDD, els: [], amps: 0, stamp: 0 }),
    circuit(part, c, key, s) {
      c.addR(key('VDD'), key('VSS'), 100000, null, true);
      s.els = [];
      const d = s.dev;
      if (!s.powered || !d) return;
      for (let i = 0; i < 8; i++) {
        const pin = key('P' + i);
        s.els.push((d.out >> i) & 1 ? c.addR(pin, key('VDD'), Math.max(1000, s.v / PCF.up), null, true) : c.addR(pin, key('VSS'), PCF.down, null, true));
      }
      // INT is a transistor to GND and nothing else
      if (d.int) c.addR(key('INT'), key('VSS'), PCF.down, null, true);
    },
    after(part, c, key, s, ctx) {
      const name = ctx.label(part);
      const v = supplyVoltage(c, key, 'VDD', 'VSS');
      setPowered(s, v >= 2.5, ctx);
      chipPower(part, s);
      busPins(c, key, s, ctx);
      if (s.powered) s.v = v;
      const g = c.voltage(key('VSS')) || 0;
      const used = s.powered && s.sda.length > 0 && s.scl.length > 0;
      // the address: 0x20 and one bit for each of the three pins that is on VDD
      let addr = 0x20;
      const open = [];
      ['A0', 'A1', 'A2'].forEach((pin, i) => {
        const x = c.voltage(key(pin));
        if (x === null || c.isFloating(key(pin))) open.push(pin);
        else if (x - g > v / 2) addr |= 1 << i;
      });
      if (addr !== s.addr) { s.addr = addr; s.stamp++; }
      if (used && open.length) ctx.problem(`pcf-addr-${part.id}`, 'info', `${open.join(', ')} of ${name} ${open.length > 1 ? 'are' : 'is'} not connected. A real chip then answers at an address that changes as it pleases; this one takes an open address pin for LOW and answers at 0x${addr.toString(16).toUpperCase()}. Connect A0, A1 and A2 to GND, or to VDD to move the address.`, part.id);
      if (used && v > 4) ctx.problem(`pcf-5v-${part.id}`, 'info', `${name} runs on ${v.toFixed(1)} V. At that supply it only takes ${(0.7 * v).toFixed(1)} V and more for a HIGH on SDA and SCL, and the bus of an ESP32 gives 3.3 V: on a real bench the chip then misses bits now and then. Connect VDD to 3V3.`, part.id);
      const d = s.dev;
      if (!s.powered || !d) { s.amps = 0; return; }
      // a write moves the pins at once: what they settle at is what INT compares with from then on
      if (!d.changed) d.changed = () => { ctx.dirty(); ctx.solve(); };
      // the chip has only just got its power: its pins are in the circuit from the next solution on
      if (s.els.length < 8) return;
      // what the circuit leaves on the pins is what a read returns
      let pins = 0;
      for (let i = 0; i < 8; i++) {
        const x = c.voltage(key('P' + i));
        if (x === null ? (d.out >> i) & 1 : x - g > v / 2) pins |= 1 << i;
      }
      if (d.settle(pins)) ctx.dirty();
      // what the pins that are LOW take in
      let sum = 0, most = 0, worst = 0;
      for (let i = 0; i < 8; i++) {
        if ((d.out >> i) & 1) continue;
        const a = Math.abs(c.current(s.els[i]).avg);
        sum += a;
        if (a > most) { most = a; worst = i; }
      }
      s.amps = sum;
      if (most > PCF.pin * 1.2) ctx.problem(`pcf-pin-${part.id}`, 'warn', `P${worst} of ${name} takes in ${formatAmps(most)}. A pin of a PCF8574 is made for 25 mA: give every LED a series resistor of 220 Ω or more, and let a transistor switch what needs more.`, part.id);
      else if (sum > PCF.sum) ctx.problem(`pcf-sum-${part.id}`, 'warn', `The pins of ${name} take in ${formatAmps(sum)} together, and the chip is made for 100 mA in all. Use larger resistors, or a transistor for what needs more.`, part.id);
      // An LED that is fed from a pin and not from VDD: a pin that is HIGH has 100 µA for it.
      const told = new Set();
      for (const e of c.elements) {
        if (e.t !== 'D' || !e.ref || !LIT.has(e.ref.type) || Math.abs(c.current(e).avg) > 0.0005) continue;
        for (let i = 0; i < 8; i++) {
          if (!((d.out >> i) & 1) || told.has(i) || !c.sameSignal(e.a, key('P' + i))) continue;
          told.add(i);
          ctx.problem(`pcf-led-${part.id}-${i}`, 'info', `${ctx.label(e.ref)} gets its current from P${i} of ${name}, and that pin is HIGH. A HIGH pin of a PCF8574 is only let go, with 100 µA to hold it up, so the LED stays dark. Turn the circuit round: from VDD through the resistor and the LED into the pin, and write the pin LOW to light it.`, part.id);
        }
      }
    },
  },

  /* ---------------- ADS1115 ---------------- */
  // Four analog inputs on the I2C bus. The chip (sensors.js) has the registers; the part
  // tells it what the circuit has on the inputs.
  ads1115: {
    name: 'ADC 16-bit (ADS1115)', des: 'U', cat: 'power',
    blurb: 'Four analog inputs with sixteen bits on the I2C bus: far finer steps than analogRead().',
    box: { x: -18, y: -80, w: 216, h: 98 },
    pins: row(['VDD', 'GND', 'SCL', 'SDA', 'ADDR', 'ALRT', 'A0', 'A1', 'A2', 'A3'], [
      { label: 'VDD', desc: 'Power, 2 to 5.5 V. Connect to 3V3. No input may go above this voltage.' },
      { label: 'GND', desc: 'Ground. Connect to GND.' },
      { label: 'SCL', desc: 'I2C clock. Connect to the pin named SCL (GPIO22 on the DevKit V1).' },
      { label: 'SDA', desc: 'I2C data. Connect to the pin named SDA (GPIO21 on the DevKit V1).' },
      { label: 'ADDR (address)', desc: 'Picks the I2C address by what it is wired to. Left empty, a resistor on the module holds it on GND and the address is 0x48. On VDD it is 0x49, on SDA 0x4A and on SCL 0x4B.' },
      { label: 'ALRT (alert)', desc: 'The output of the comparator inside the chip, which is not simulated. Leave it empty.' },
      ...[0, 1, 2, 3].map((n) => ({ label: `A${n}`, desc: `Analog input ${n}: the voltage to measure, between GND and VDD. It takes next to no current.` })),
    ]),
    props: {},
    i2c: (part, s) => s.addr || 0x48,
    makeChip: (part) => new Ads1115(part),
    carry: carryChip,
    initSim: () => ({ powered: false, sda: [], scl: [], addr: 0x48, dev: null, loads: [], open: [true, true, true, true], stamp: 0 }),
    circuit(part, c, key, s) {
      powerLoad(part, c, key, null, 'VDD', 'GND', 22000);       // 150 µA while it converts
      c.addR(key('ADDR'), key('GND'), 10000, null, true);
      // an input is a few megohms
      s.loads = [0, 1, 2, 3].map((i) => c.addR(key('A' + i), key('GND'), 6e6, null, true));
    },
    after(part, c, key, s, ctx) {
      const v = supplyVoltage(c, key, 'VDD', 'GND');
      setPowered(s, v >= 2, ctx);
      chipPower(part, s);
      busPins(c, key, s, ctx);
      const addr = c.sameSignal(key('ADDR'), key('SDA')) ? 0x4A : c.sameSignal(key('ADDR'), key('SCL')) ? 0x4B : supplyVoltage(c, key, 'ADDR', 'GND') > v / 2 ? 0x49 : 0x48;
      if (addr !== s.addr) { s.addr = addr; s.stamp++; }
      const d = s.dev, g = c.voltage(key('GND')) || 0;
      for (let i = 0; i < 4; i++) {
        const k = key('A' + i), x = c.voltage(k);
        const volts = x === null ? 0 : x - g;
        s.open[i] = linksAt(c, k, s.loads[i]) === 0;
        if (d) d.volts[i] = volts;
        if (s.powered && !s.open[i] && (volts > v + 0.3 || volts < -0.3)) ctx.problem(`ads-in-${part.id}-${i}`, 'warn', `A${i} of ${ctx.label(part)} has ${volts.toFixed(1)} V on it, and the chip runs on ${v.toFixed(1)} V. An input must stay within the supply: beyond it the reading is wrong, and on a real chip current runs into it through its protection diode. Divide the voltage down with two resistors first.`, part.id);
      }
      if (d) d.vdd = v;
    },
  },

  /* ---------------- MAX7219 with an 8 × 8 LED matrix ---------------- */
  // The chip keeps 64 LEDs lit by itself; a sketch sends it 16 bits at a time, a register
  // number and a value. Bit by bit as with the 74HC595, so LedControl, shiftOut() and
  // SPI.transfer() all reach it, and DOUT feeds the next module of a row.
  max7219: {
    name: 'LED matrix 8 × 8 (MAX7219)', des: 'DS', cat: 'display', edgeFast: true,
    blurb: 'Sixty-four LEDs on three GPIOs. Modules in a row pass the data on from one to the next.',
    box: { x: -16, y: -56, w: 232, h: 192 },
    pins: [
      { id: 'VCC', x: 0, y: 0, label: 'VCC', desc: 'Power, 5 V: connect to VIN. With many LEDs lit the module takes up to 300 mA.' },
      { id: 'GND', x: 0, y: PITCH, label: 'GND', desc: 'Ground. Connect to GND.' },
      { id: 'DIN', x: 0, y: PITCH * 2, label: 'DIN', desc: 'Serial data in. Connect to any GPIO, or to DOUT of the module before this one.' },
      { id: 'CS', x: 0, y: PITCH * 3, label: 'CS (load)', desc: 'A rising edge here makes the chip take the 16 bits it was sent last. Connect to any GPIO.' },
      { id: 'CLK', x: 0, y: PITCH * 4, label: 'CLK', desc: 'Clock: every rising edge takes one bit in from DIN. Connect to any GPIO.' },
      { id: 'VCC2', x: PITCH * 10, y: 0, label: 'VCC (out)', desc: 'The same as VCC on the other side, for the next module of a row.' },
      { id: 'GND2', x: PITCH * 10, y: PITCH, label: 'GND (out)', desc: 'The same as GND on the other side, for the next module of a row.' },
      { id: 'DOUT', x: PITCH * 10, y: PITCH * 2, label: 'DOUT', desc: 'What went in at DIN comes out here sixteen bits later. To DIN of the next module; never to a GPIO, it swings to 5 V.' },
      { id: 'CS2', x: PITCH * 10, y: PITCH * 3, label: 'CS (out)', desc: 'The same as CS on the other side, for the next module of a row.' },
      { id: 'CLK2', x: PITCH * 10, y: PITCH * 4, label: 'CLK (out)', desc: 'The same as CLK on the other side, for the next module of a row.' },
    ],
    links: [['VCC', 'VCC2'], ['GND', 'GND2'], ['CS', 'CS2'], ['CLK', 'CLK2']],
    props: {},
    // rows: the eight digit registers, one for each row of LEDs, the leftmost LED in bit 7.
    // The chip wakes up switched off (shut: true) and dark.
    initSim: () => ({ powered: false, sr: 0, dout: 0, rows: new Uint8Array(8), bright: 0, limit: 0, shut: true, test: false, decode: 0, words: 0, pins: {}, up: null, amps: 0, stamp: 0 }),
    circuit(part, c, key, s) {
      // each lit LED is on for an eighth of the time, at up to 40 mA
      const lit = s.test ? 64 : s.shut ? 0 : MATRIX.lit(s);
      s.amps = !s.powered ? 0.0002 : s.shut && !s.test ? 0.0002 : 0.008 + lit * 0.005 * ((s.test ? 31 : 2 * s.bright + 1) / 32);
      c.addR(key('VCC'), key('GND'), 5 / s.amps, null, true);
      if (s.powered) c.addR(key('DOUT'), key(s.dout ? 'VCC' : 'GND'), 100, null, true);
    },
    after(part, c, key, s, ctx) {
      const name = ctx.label(part);
      const v = supplyVoltage(c, key, 'VCC', 'GND');
      const was = s.powered;
      setPowered(s, v >= 4.0, ctx);
      for (const pin of ['CLK', 'CS', 'DIN']) s.pins[pin] = ctx.pinsOn(key(pin));
      s.ready = true;
      s.up = ctx.partsOn(key('DIN'), 'max7219', 'DOUT').find((p) => p !== part) || null;
      const din = logicIn(c, key, ctx, 'DIN', 1.6);
      s.ds = din !== null && din >= 0.5 ? 1 : 0;
      if (!s.powered && v > 2.5) ctx.problem(`max-v-${part.id}`, 'warn', `${name} only gets ${v.toFixed(1)} V. A MAX7219 needs 4 V and more: connect VCC to VIN. Its inputs are happy with the 3.3 V of a GPIO all the same.`, part.id);
      if (was && !s.powered) {
        // without power it forgets everything, and wakes up switched off
        s.rows.fill(0); s.sr = 0; s.dout = 0; s.bright = 0; s.limit = 0; s.shut = true; s.test = false; s.stamp++;
      }
      if (s.powered && s.pins.CLK.length && !s.pins.CS.length) ctx.problem(`max-cs-${part.id}`, 'info', `${name} gets a clock but its CS pin goes to no GPIO. The chip only takes what was sent when CS rises.`, part.id);
    },
    onEdge(part, s, rt, gpio, level, ctx) {
      if (!s.powered) return false;
      const is = (pin) => (s.pins[pin] || []).some((r) => r.rt === rt && r.gpio === gpio);
      let mine = false;
      if (is('CLK')) {
        mine = true;
        if (level) s.sr = ((s.sr << 1) | chainBit(s, 'DIN', ctx, 'dout')) & 0xFFFF;
        else if (s.dout !== (s.sr >> 15)) { s.dout = s.sr >> 15; ctx.again(); }
      }
      if (is('CS') && level) {
        mine = true;
        // the 16 bits that are in the register now: a register number and a value
        const reg = (s.sr >> 8) & 15, value = s.sr & 255;
        const before = s.amps;
        s.words++;
        if (reg >= 1 && reg <= 8) { if (s.rows[reg - 1] !== value) { s.rows[reg - 1] = value; s.stamp++; } }
        else if (reg === 9) s.decode = value;
        else if (reg === 10) { if (s.bright !== (value & 15)) { s.bright = value & 15; s.stamp++; } }
        else if (reg === 11) { if (s.limit !== (value & 7)) { s.limit = value & 7; s.stamp++; } }
        else if (reg === 12) { if (s.shut !== !(value & 1)) { s.shut = !(value & 1); s.stamp++; } }
        else if (reg === 15) { if (s.test !== !!(value & 1)) { s.test = !!(value & 1); s.stamp++; } }
        if (reg && before !== undefined) ctx.again();
      }
      return mine;
    },
  },

  /* ---------------- infrared receiver and remote control ---------------- */
  // The remote sends NEC frames as light (ctx.irSend); every powered receiver on the bench
  // sees them. A receiver turns a frame into the pulses a VS1838B gives, LOW while the
  // remote's LED flashes, at their exact times on the board its OUT pin goes to, and keeps
  // the frame for the IRremote library, which does not time pulses here but takes frames.
  irrecv: {
    name: 'IR receiver (VS1838B)', des: 'U', cat: 'input',
    blurb: 'Sees the flashes of a remote control. Put an IR remote control or an IR LED on the bench to have something to see.',
    box: { x: -14, y: -62, w: 68, h: 68 },
    pins: [
      { id: 'OUT', x: 0, y: 0, label: 'OUT', desc: 'The left leg with the dome towards you. HIGH at rest, LOW while infrared light flashes at 38 kHz. Connect to any GPIO.' },
      { id: 'GND', x: PITCH, y: 0, label: 'GND', desc: 'The middle leg. Connect to GND.' },
      { id: 'VCC', x: PITCH * 2, y: 0, label: 'VCC', desc: 'The right leg. Power, 2.7 to 5.5 V: connect to 3V3, so that OUT stays at 3.3 V as well.' },
    ],
    props: {},
    // low: OUT is pulled LOW now. on: the sources whose light is flashing. open: the frame
    // that is coming in, as times; frames: the last ones that were complete, for the library.
    initSim: () => ({ powered: false, vcc: 0, low: false, on: new Set(), ev: 0, done: 0, open: null, frames: [], count: 0, last: null, lastAt: 0, out: [] }),
    circuit(part, c, key, s) {
      powerLoad(part, c, key, null, 'VCC', 'GND', 8000);
      // an open collector with a resistor of 30 kΩ to the supply inside
      if (s.powered) c.addV(key('OUT'), key('GND'), s.low ? 0.1 : s.vcc, s.low ? 100 : 30000, null);
    },
    after(part, c, key, s, ctx) {
      const v = supplyVoltage(c, key, 'VCC', 'GND');
      if (v >= 2.5 && Math.abs(v - s.vcc) > 0.05) { s.vcc = v; if (s.powered) ctx.again(); }
      setPowered(s, v >= 2.5, ctx);
      s.out = ctx.pinsOn(key('OUT'));
      if (s.powered && v > 4 && s.out.some((r) => r.rt)) ctx.problem(`ir-5v-${part.id}`, 'warn', `${ctx.label(part)} runs on ${v.toFixed(1)} V, and its OUT pin rests at that voltage. Connect VCC to 3V3: the receiver works just as well, and OUT stays at what a GPIO takes.`, part.id);
    },
    // Infrared light from `src` starts or stops flashing at bench time t. The receiver takes
    // a moment to answer, and then pulls OUT low for as long as any light flashes. Every
    // board that listens on OUT gets the change at its own time.
    light(part, s, ctx, t, on, src) {
      if (!s.powered) return;
      const at = t + IR.LAG, n = ++s.ev;
      const apply = () => {
        if (n <= s.done) return;
        s.done = n;
        if (on) s.on.add(src); else s.on.delete(src);
        const low = s.on.size > 0;
        if (low === s.low) return;
        s.low = low;
        if (low) {
          DEFS.irrecv.close(s, at);
          if (!s.open) s.open = { t0: at, last: at, raw: [] };
          else { s.open.raw.push(at - s.open.last); s.open.last = at; }
        } else if (s.open) { s.open.raw.push(at - s.open.last); s.open.last = at; }
        ctx.dirty();
      };
      const boards = s.out.filter((r) => r.rt && r.chip.run !== 'off');
      if (!boards.length) apply();
      for (const r of boards) r.rt.schedule(Math.max(at - r.chip.t0, r.rt.t), apply);
    },
    // A frame is over when the light has been off for a while.
    close(s, now) {
      const o = s.open;
      if (!o || s.low || now - o.last < irCode.GAP) return;
      s.open = null;
      const raw = o.raw.slice(0, IR.RAW_MAX);
      s.count++;
      s.frames.push({ t0: o.t0, t1: o.last, raw, n: s.count, overflow: o.raw.length > IR.RAW_MAX });
      if (s.frames.length > 8) s.frames.shift();
      const f = irCode.decode(raw);
      // a "still down" of NEC belongs to the key before it
      if (f && f.short && s.last && s.last.protocol === 'nec') s.last = { ...s.last, repeat: true };
      else s.last = f || { unknown: true, marks: raw.length };
      s.lastAt = o.last;
    },
    frame(part, s, ctx) {
      if (!ctx.live || !s.powered) { s.low = false; s.on.clear(); s.open = null; s.frames = []; s.done = s.ev; return; }
      DEFS.irrecv.close(s, ctx.now);
    },
  },

  irremote: {
    name: 'IR remote control', des: 'RC', cat: 'input',
    blurb: 'Twenty-one keys that send infrared light. Every IR receiver on the bench sees it, wherever the remote lies.',
    box: { x: -66, y: -200, w: 132, h: 400 },
    pins: [],
    props: {
      protocol: { label: 'Speaks', kind: 'select', options: Object.fromEntries(Object.keys(IR.remotes).map((k) => [k, irCode.PROTOCOLS[k].name])), def: 'nec' },
    },
    // down: the keys held, one bit each (the bench sets it); key: the one that is being sent
    initSim: () => ({ down: 0, key: -1, cur: null, owed: 0, first: false, toggle: 0, nextAt: 0, sent: 0, litUntil: 0, lit: false }),
    carry(part, old, s) { s.down = old.down || 0; s.toggle = old.toggle || 0; },
    frame(part, s, ctx) {
      let key = -1;
      for (let i = 0; i < IR.keys.length; i++) if (s.down & (1 << i)) { key = i; break; }
      if (!ctx.live) { s.key = -1; s.cur = null; s.lit = key >= 0; return; }
      const now = ctx.now;
      const kind = IR.remotes[part.props.protocol] ? part.props.protocol : 'nec';
      if (key !== s.key) {
        s.key = key;
        if (key >= 0) {
          // RC5 and RC6 flip one bit with every new press, so that a receiver can tell
          // a key held down from a key pressed twice
          s.toggle ^= 1;
          s.cur = IR.frame(kind, key, s.toggle);
          s.owed = IR.remotes[kind].least || 1;
          s.first = true;
          s.nextAt = now;
        }
      }
      // held down, the frame goes out again and again; NEC then only says "still down"
      if (s.cur && now >= s.nextAt && (key >= 0 || s.owed > 0)) {
        const raw = irCode.encode({ ...s.cur, repeat: !s.first });
        ctx.irBurst(raw, now, 'rc:' + part.id);
        s.first = false; s.owed--; s.sent++;
        s.litUntil = now + irCode.length(raw);
        s.nextAt = Math.max(s.nextAt + irCode.PROTOCOLS[kind].period, now + irCode.length(raw) + irCode.GAP + 2000);
      }
      if (key < 0 && s.owed <= 0) s.cur = null;
      s.lit = now < s.litUntil;
    },
  },

  irled: ledPart('irled'),

  /* ---------------- RC522 RFID reader ---------------- */
  // The reader and a tag to hold to it. As with the SD card, the SPI bytes are not
  // modelled: the MFRC522 library looks at the wiring and then talks to the tag (sensors.js).
  rc522: {
    name: 'RFID reader (RC522)', des: 'U', cat: 'sensor',
    blurb: 'Reads the number of a card or key fob held to it, and the data stored on it.',
    box: { x: -14, y: -236, w: 168, h: 254 },
    pins: row(['SDA', 'SCK', 'MOSI', 'MISO', 'IRQ', 'GND', 'RST', '3V3'], [
      { label: 'SDA (SS)', desc: 'Chip select of the SPI bus, called SDA on the board. Connect to any GPIO; it is the first number in MFRC522 rfid(ss, rst).' },
      { label: 'SCK', desc: 'SPI clock. Connect to the pin named SCK (GPIO18 on the DevKit V1).' },
      { label: 'MOSI', desc: 'SPI data from the board to the reader. Connect to the pin named MOSI (GPIO23 on the DevKit V1).' },
      { label: 'MISO', quiet: true, desc: 'SPI data from the reader to the board. Connect to the pin named MISO (GPIO19 on the DevKit V1).' },
      { label: 'IRQ', desc: 'Interrupt output. The library does not use it: leave it empty.' },
      { label: 'GND', desc: 'Ground. Connect to GND.' },
      { label: 'RST', desc: 'Reset, LOW holds the chip in reset. Connect to any GPIO; it is the second number in MFRC522 rfid(ss, rst).' },
      { label: '3.3V', desc: 'Power, 3.3 V only: connect to 3V3. 5 V destroys the chip.' },
    ]),
    props: {
      tag: { label: 'Tag', kind: 'select', options: { card: 'White card', fob: 'Blue key fob' }, def: 'card', live: true },
      present: { label: 'Lies on the reader', kind: 'toggle', def: false, live: true },
    },
    // What is written to a tag stays on it when the sketch starts again.
    carry(part, old, s) { s.tags = old.tags || {}; },
    // tags: { card, fob } as MifareTag, made on first use. held: the tag is held to the
    // reader with the mouse. lib: the MFRC522 object of the sketch that has its SS pin here.
    initSim: () => ({ powered: false, fried: false, held: false, tags: {}, lib: null, why: '', pins: {}, field: false, reads: 0, stamp: 0 }),
    circuit(part, c, key, s) {
      if (s.fried) { c.addR(key('3V3'), key('GND'), 8, null, true); return; }
      // 13 mA at rest, about twice that while the antenna is on
      powerLoad(part, c, key, null, '3V3', 'GND', s.field ? 125 : 250);
    },
    after(part, c, key, s, ctx) {
      const name = ctx.label(part);
      const v = supplyVoltage(c, key, '3V3', 'GND');
      if (v > 4.2 && !s.fried && ctx.live) { s.fried = true; ctx.again(); }
      if (s.fried) ctx.problem(`rc522-v-${part.id}`, 'error', `${name} got ${v > 4.2 ? v.toFixed(1) : '5'} V at its 3.3V pin and is destroyed: the MFRC522 chip takes 3.6 V at most. Connect the pin to 3V3, then press Compile to fit a new reader.`, part.id);
      setPowered(s, !s.fried && v >= 2.5, ctx);
      for (const pin of ['SDA', 'SCK', 'MOSI', 'MISO', 'RST']) s.pins[pin] = ctx.pinsOn(key(pin));
      const on = (pin, rt, gpio) => s.pins[pin].some((r) => r.rt === rt && r.gpio === gpio);
      let lib = null, why = '';
      for (const r of s.powered ? s.pins.SDA : []) {
        const q = r.rt ? (r.rt.rfids || []).find((x) => x.ss === r.gpio && x.begun) : null;
        if (!q) continue;
        const bus = q.bus();
        const miss = [['SCK', bus.sck], ['MOSI', bus.mosi], ['MISO', bus.miso]].find(([pin, gpio]) => !on(pin, r.rt, gpio));
        lib = q;
        if (miss) why = `its ${miss[0]} pin is not on GPIO${miss[1]}`;
        else if (q.rst >= 0 && !on('RST', r.rt, q.rst)) why = `its RST pin is not on GPIO${q.rst}`;
        if (why) ctx.problem(`rc522-wire-${part.id}`, 'warn', `${name} is started by the sketch but does not answer: ${why}.`, part.id);
        break;
      }
      s.lib = lib; s.why = why;
      const field = !!(lib && !why);
      if (field !== s.field) { s.field = field; ctx.again(); }
    },
    frame(part, s) {
      const key = `${part.props.tag}:${part.props.present === true || s.held}:${s.field}:${s.reads}`;
      if (key !== s.key) { s.key = key; s.stamp++; }
    },
  },

  /* ---------------- L298N motor driver ---------------- */
  // Two H-bridges. Each output follows its input while the bridge is enabled: IN HIGH puts
  // the output near the motor supply, IN LOW near GND, and the transistors of the chip keep
  // about a volt each for themselves. With PWM on an input or on an enable pin the outputs
  // switch with it: the circuit is solved for both halves of the cycle (addVFollow). PWM on
  // an enable pin lets go of both outputs in the LOW half, PWM on an input pulls its output
  // to GND there.
  l298n: {
    name: 'Motor driver (L298N)', des: 'U', cat: 'power',
    blurb: 'Runs two DC motors forwards and backwards from four GPIOs, with a supply of their own.',
    box: { x: -58, y: -214, w: 336, h: 232 },
    pins: [
      { id: 'VS', x: 0, y: 0, label: '+12V (motor supply)', desc: 'The supply for the motors, 5 to 35 V. Connect to the plus pole of a battery pack. From 7 V on the regulator of the board makes 5 V out of it.', screw: true },
      { id: 'GND', x: PITCH * 2, y: 0, label: 'GND', desc: 'Ground of the motor supply and of the logic. Connect to the minus pole of the battery pack and to GND of the board: both, or the inputs have no reference.', screw: true },
      { id: '5V', x: PITCH * 4, y: 0, label: '+5V', desc: 'The 5 V the regulator of the board makes for the chip. An output: it can feed VIN of the ESP32. Only below 7 V of motor supply does it need 5 V from outside.', screw: true },
      { id: 'ENA', x: PITCH * 6, y: 0, label: 'ENA', desc: 'Enables motor A while HIGH. With the jumper on it is tied to 5 V and the motor always enabled; take the jumper off to set the speed with PWM from a GPIO here.' },
      { id: 'IN1', x: PITCH * 7, y: 0, label: 'IN1', desc: 'HIGH puts OUT1 on the motor supply, LOW on GND. Connect to any output-capable GPIO.' },
      { id: 'IN2', x: PITCH * 8, y: 0, label: 'IN2', desc: 'HIGH puts OUT2 on the motor supply, LOW on GND. IN1 and IN2 different: motor A turns. Both the same: it brakes.' },
      { id: 'IN3', x: PITCH * 9, y: 0, label: 'IN3', desc: 'HIGH puts OUT3 on the motor supply, LOW on GND. Connect to any output-capable GPIO.' },
      { id: 'IN4', x: PITCH * 10, y: 0, label: 'IN4', desc: 'HIGH puts OUT4 on the motor supply, LOW on GND. IN3 and IN4 different: motor B turns.' },
      { id: 'ENB', x: PITCH * 11, y: 0, label: 'ENB', desc: 'Enables motor B while HIGH. With the jumper on it is tied to 5 V; take the jumper off to set the speed with PWM from a GPIO here.' },
      { id: 'OUT1', x: -PITCH * 2, y: -PITCH * 4, label: 'OUT1', desc: 'One wire of motor A.', screw: true },
      { id: 'OUT2', x: -PITCH * 2, y: -PITCH * 6, label: 'OUT2', desc: 'The other wire of motor A.', screw: true },
      { id: 'OUT3', x: PITCH * 13, y: -PITCH * 6, label: 'OUT3', desc: 'One wire of motor B.', screw: true },
      { id: 'OUT4', x: PITCH * 13, y: -PITCH * 4, label: 'OUT4', desc: 'The other wire of motor B.', screw: true },
    ],
    props: { jumpers: { label: 'Jumpers on ENA and ENB', kind: 'toggle', def: true } },
    // drv: how each output is driven, null while its bridge lets go of it: { v } held at a
    // voltage, or { v, src, low } switching with the PWM of the GPIO src.
    // en, in: what the chip makes of its inputs, as the share of the time they are HIGH.
    initSim: () => ({ powered: false, vs: 0, v5: 0, drv: [null, null, null, null], en: [0, 0], in: [0, 0, 0, 0], els: [], cur: [0, 0, 0, 0], peak: [0, 0, 0, 0], load: 0.03, watts: 0, reg: null, regOff: false }),
    circuit(part, c, key, s) {
      s.els = [null, null, null, null];
      // what the chip and the motors take out of the supply
      c.addR(key('VS'), key('GND'), Math.max(0.5, (s.vs || 6) / Math.max(0.001, s.load)), null, true);
      // the regulator: 5 V once the supply is high enough to make them
      s.reg = s.vs > 4.5 && !s.burned && !s.regOff ? c.addV(key('5V'), key('GND'), Math.min(5, s.vs - 1.3), 1.5, null) : null;
      if (part.props.jumpers !== false) { c.addR(key('ENA'), key('5V'), 1, null, true); c.addR(key('ENB'), key('5V'), 1, null, true); }
      if (s.burned) return;
      s.drv.forEach((d, i) => {
        if (!d) return;
        const out = key('OUT' + (i + 1));
        s.els[i] = d.src ? c.addVFollow(out, key('GND'), d.v, 0.4, null, d.src, d.low) : c.addV(out, key('GND'), d.v, 0.4, null);
      });
    },
    after(part, c, key, s, ctx) {
      const name = ctx.label(part);
      const vs = supplyVoltage(c, key, 'VS', 'GND'), v5 = supplyVoltage(c, key, '5V', 'GND');
      let again = false;
      if (Math.abs(vs - s.vs) > 0.03) { s.vs = vs; again = true; }
      s.v5 = v5;
      const ok = !s.burned && vs >= 4.5 && v5 >= 4.2;
      if (ok !== s.powered) { s.powered = ok; again = true; }
      const wired = [1, 2, 3, 4].some((n) => ctx.pinsOn(key('IN' + n)).length);
      if (!ok && wired && vs < 4.5 && !s.burned) ctx.problem(`l298-v-${part.id}`, 'info', `${name} has ${vs.toFixed(1)} V at its motor supply and does nothing below 5 V. Connect +12V to the plus pole of a battery pack and GND to its minus pole.`, part.id);
      if (part.props.jumpers !== false) {
        const both = ['ENA', 'ENB'].find((pin) => ctx.pinsOn(key(pin)).some((r) => r.rt));
        if (both) ctx.problem(`l298-jumper-${part.id}`, 'warn', `${both} of ${name} goes to a GPIO while its jumper is on. The jumper ties the pin to 5 V, which is more than a GPIO takes and leaves the sketch nothing to say. Take the jumpers off in the settings of the part.`, part.id);
      }
      // the regulator gives current and takes none: with 5 V from elsewhere at its output it rests
      if (s.reg) {
        if (!s.regOff && c.current(s.reg).avg > 0.002) { s.regOff = true; again = true; }
      } else if (s.regOff && v5 < Math.min(5, vs - 1.3) - 0.08) { s.regOff = false; again = true; }
      const hi = Math.max(0, vs - 1.0), lo = Math.min(0.8, vs / 3);
      // What a logic pin gets: the share of the time it is HIGH, and the GPIO behind it
      // when that is PWM.
      const strong = (rt, gpio) => { const d = rt.drive(gpio); return !!d && d.r <= 1000; };
      const signal = (pin) => {
        const lvl = ok ? logicIn(c, key, ctx, pin, 1.5) : 0;
        let src = null;
        if (lvl !== null && lvl > 0 && lvl < 1) {
          const r = ctx.gpioOf(key(pin), strong);
          const d = r && r.rt ? r.rt.drive(r.gpio) : null;
          if (d && d.pwm) src = { part: r.chip.id, gpio: r.gpio };
        }
        return { lvl, src };
      };
      const want = [null, null, null, null];
      for (let ch = 0; ch < 2; ch++) {
        const en = signal(ch ? 'ENB' : 'ENA');
        s.en[ch] = en.lvl === null ? 0 : en.lvl;
        for (let k = 0; k < 2; k++) {
          const i = ch * 2 + k;
          const inp = signal('IN' + (i + 1));
          s.in[i] = inp.lvl === null ? 0 : inp.lvl;
          const level = s.in[i] >= 0.5 ? hi : lo;
          if (s.en[ch] <= 0) continue;
          const same = en.src && inp.src && en.src.part === inp.src.part && en.src.gpio === inp.src.gpio;
          if (en.src && inp.src && !same) want[i] = { v: lo + s.en[ch] * s.in[i] * (hi - lo) };   // two PWMs at once: their average
          else if (en.src) want[i] = { v: inp.src ? hi : level, src: en.src, low: { v: 0, r: Infinity } };
          else if (inp.src) want[i] = { v: hi, src: inp.src, low: { v: lo, r: 0.4 } };
          else want[i] = { v: level };
        }
        if (ok && en.lvl === null && [0, 1].some((k) => ctx.pinsOn(key('IN' + (ch * 2 + k + 1))).length)) {
          ctx.problem(`l298-en-${part.id}-${ch}`, 'info', `EN${ch ? 'B' : 'A'} of ${name} is not connected, so motor ${ch ? 'B' : 'A'} stays off. Put the jumper back on, or connect the pin to a GPIO and write it HIGH or give it PWM.`, part.id);
        }
      }
      const sig = (d) => (!d ? '' : `${d.v.toFixed(2)}${d.src ? `/${d.src.part}/${d.src.gpio}/${d.low.v.toFixed(2)}/${d.low.r}` : ''}`);
      want.forEach((d, i) => { if (sig(d) !== sig(s.drv[i])) { s.drv[i] = d; again = true; } });
      // what flows out of each output over a PWM cycle, and what that costs the supply and
      // heats the chip
      let load = 0.03, watts = vs * 0.03 * 0.3, most = 0;
      s.els.forEach((el, i) => {
        const out = (sol, low) => -c.currentIn(el, sol, low);
        s.cur[i] = el ? c.mean((sol, v, low) => out(sol, low)) : 0;
        s.peak[i] = el ? Math.abs(c.current(el).peak) : 0;
        if (!el) return;
        load += c.mean((sol, v, low) => Math.max(0, out(sol, low)));
        watts += c.mean((sol, v, low) => { const a = out(sol, low); return Math.abs(a) * (a > 0 ? 1.0 : 0.8); });
        most = Math.max(most, s.peak[i]);
      });
      s.watts = watts;
      if (Math.abs(load - s.load) > Math.max(0.004, 0.03 * load)) { s.load = load; again = true; }
      if (most > 2) ctx.problem(`l298-amps-${part.id}`, 'warn', `An output of ${name} carries ${formatAmps(most)}. The L298N is made for 2 A for each motor.`, part.id);
      if (ok) heatProblem('l298n', part, s, ctx, `${formatAmps(most)} through its transistors, which keep about 2 V for themselves, turn into ${formatWatts(watts)} of heat`);
      if (again) ctx.again();
    },
    frame(part, s, ctx, dtUs) {
      const watts = s.watts;
      if (warm(s, THERMAL.l298n, ctx, dtUs)) {
        ctx.sticky(`burn-${part.id}`, 'error', `${ctx.label(part)} burned out: ${formatWatts(watts)} of heat is more than its heat sink gets rid of. Press Compile to fit a new one.`, part.id);
      }
    },
  },

  /* ---------------- transistors ---------------- */
  npn: bjtDef('npn'),
  pnp: bjtDef('pnp'),

  nmos: {
    name: `MOSFET (${FET.model})`, des: 'Q', cat: 'power', fet: FET,
    blurb: 'A voltage at the gate switches amperes. The one to take for motors and LED strips.',
    box: { x: -24, y: -112, w: 88, h: 118 },
    pins: [
      { id: 'G', x: 0, y: 0, label: 'Gate', desc: 'The left leg with the writing towards you, the control input. Connect it to the GPIO; HIGH switches on. It takes no current, only a voltage.' },
      { id: 'D', x: PITCH, y: 0, label: 'Drain', desc: 'The middle leg, joined to the metal tab. Connect it to the load; the other side of the load goes to the positive supply.' },
      { id: 'S', x: PITCH * 2, y: 0, label: 'Source', desc: 'The right leg. Connect it to GND.' },
    ],
    initSim: () => ({ id: 0, idPeak: 0, vgs: 0, vds: 0, back: 0, watts: 0, temp: AMBIENT, burned: false }),
    circuit(part, c, key, s) {
      s.el = null; s.body = null;
      if (s.burned) return;
      s.el = c.addM(key('G'), key('D'), key('S'), FET, part);
      // every power MOSFET has a diode inside, from source to drain
      s.body = c.addD(key('S'), key('D'), 0.8, 0.05, null);
    },
    after(part, c, key, s, ctx) {
      if (!s.el) { s.id = 0; s.idPeak = 0; s.vgs = 0; s.vds = 0; s.back = 0; s.watts = 0; s.partial = false; return; }
      const id = c.current(s.el), back = c.current(s.body);
      s.id = Math.max(0, id.avg); s.idPeak = Math.max(0, id.peak);
      s.back = Math.max(0, back.avg);
      // what counts for a switch is the part of a PWM cycle in which it is on
      const vs = c.onVoltage(key('S'));
      s.vgs = c.onVoltage(key('G')) - vs;
      s.vds = c.onVoltage(key('D')) - vs;
      s.partial = s.idPeak > 0.002 && s.vds > 0.5 && s.vds >= s.vgs - FET.vth;
      s.watts = c.mean((sol, v) => Math.abs((v(key('D')) - v(key('S'))) * (c.currentIn(s.el, sol, null) - c.currentIn(s.body, sol, null))));
      const name = ctx.label(part);
      const used = linksAt(c, key('D'), s.el) > 1 && linksAt(c, key('S'), s.el) > 1;
      if (used && c.isFloating(key('G'))) {
        ctx.problem(`gate-${part.id}`, 'info', `The gate of ${name} is floating. A gate keeps whatever charge it picks up, so on a real bench the load switches at random until the sketch drives the pin. Make the GPIO an OUTPUT, and put 10 kΩ from the gate to GND so the load stays off while the board starts.`, part.id);
      }
      if (s.back > 0.001) {
        ctx.problem(`back-${part.id}`, 'info', `Current runs backwards through ${name}, from source to drain through the diode inside it, and the gate cannot stop that. With the writing towards you the legs are gate, drain, source: drain to the load, source to GND.`, part.id);
      } else if (s.partial) {
        ctx.problem(`half-${part.id}`, 'info', `${name} is only partly on: with ${s.vgs.toFixed(1)} V at the gate it lets ${formatAmps(s.idPeak)} through, and ${s.vds.toFixed(1)} V stay across it instead of reaching the load. It needs about 2.5 V or more at the gate to switch fully.`, part.id);
      }
      heatProblem('nmos', part, s, ctx, `${formatAmps(s.idPeak + s.back)} through it with ${Math.abs(s.vds).toFixed(1)} V across turn into ${formatWatts(s.watts)} of heat`);
    },
    frame(part, s, ctx, dtUs) {
      const watts = s.watts;
      if (warm(s, THERMAL.nmos, ctx, dtUs)) {
        ctx.sticky(`burn-${part.id}`, 'error', `${ctx.label(part)} burned out: ${formatWatts(watts)} of heat is more than it gets rid of without a heat sink. It no longer conducts. Press Compile to fit a new one.`, part.id);
      }
    },
  },

  /* ---------------- diode ---------------- */
  diode: {
    name: 'Diode (1N4007)', des: 'D', cat: 'power',
    blurb: 'Lets current through in one direction only. The ring marks the cathode.',
    box: { x: -6, y: -12, w: 92, h: 24 },
    pins: [
      { id: 'A', x: 0, y: 0, label: 'Anode', desc: 'Current enters here. The end without the ring.' },
      { id: 'K', x: PITCH * 4, y: 0, label: 'Cathode', desc: 'Current leaves here. The end with the silver ring.' },
    ],
    initSim: () => ({ i: 0, peak: 0, watts: 0, temp: AMBIENT, burned: false, blocking: false }),
    circuit(part, c, key, s) { s.el = s.burned ? null : c.addD(key('A'), key('K'), 0.7, 0.08, part); },
    after(part, c, key, s, ctx) {
      if (!s.el) { s.i = 0; s.peak = 0; s.watts = 0; s.blocking = false; return; }
      const cur = c.current(s.el);
      s.i = Math.max(0, cur.avg);
      s.peak = Math.max(0, cur.peak);
      s.watts = s.i * (0.7 + 0.08 * s.peak);
      const va = c.voltage(key('A')), vk = c.voltage(key('K'));
      s.blocking = s.i < 1e-6 && va !== null && vk !== null && vk - va > 0.3;
      heatProblem('diode', part, s, ctx, `${formatAmps(s.i)} through it turn into ${formatWatts(s.watts)} of heat, and it is built for 1 A`);
    },
    frame(part, s, ctx, dtUs) {
      const amps = s.i;
      if (warm(s, THERMAL.diode, ctx, dtUs)) {
        ctx.sticky(`burn-${part.id}`, 'error', `${ctx.label(part)} burned out: ${formatAmps(amps)} is more than the 1 A it is built for. It no longer conducts. Press Compile to fit a new one.`, part.id);
      }
    },
  },

  /* ---------------- DC motor ---------------- */
  motor: {
    name: 'DC motor', des: 'M', cat: 'output',
    blurb: 'Turns as fast as the voltage across it allows. Too hungry for a GPIO: switch it with a transistor.',
    box: { x: -44, y: -128, w: 108, h: 134 },
    pins: [
      { id: 'P', x: 0, y: 0, label: 'Plus (red)', desc: 'Red wire. Positive here turns the shaft clockwise. Connect to the supply, 3 to 6 V.' },
      { id: 'N', x: PITCH, y: 0, label: 'Minus (black)', desc: 'Black wire. Connect to the collector or drain of the transistor that switches the motor.' },
    ],
    props: { load: { label: 'Load on the shaft', kind: 'range', min: 0, max: 100, step: 1, unit: '%', def: 10, live: true } },
    // emf: what the turning motor generates; emfQ: what the solver is told (see frame);
    // iOn, vOn: current and voltage in the part of a PWM cycle in which it is switched on;
    // wheel: there is a diode for the current of the winding to run on in the pauses
    initSim: () => ({ emf: 0, emfQ: 0, i: 0, iOn: 0, vOn: 0, v: 0, duty: 1, rpm: 0, spin: 0, stalled: false, wheel: false }),
    // the winding in series with the voltage the turning motor generates itself
    circuit(part, c, key, s) { s.el = c.addV(key('P'), key('N'), s.emfQ || 0, MOTOR.r, null); },
    after(part, c, key, s, ctx) {
      const cur = c.current(s.el);
      s.i = cur.avg;
      // with PWM: the share of the time the motor is switched on, and what it sees then
      const np = c.node(key('P')), nn = c.node(key('N'));
      let peak = 0, at = null;
      for (const m of c.mix) {
        const i = c.currentIn(s.el, m.sol, m.sol.low);
        if (Math.abs(i) > Math.abs(peak)) { peak = i; at = m; }
      }
      if (Math.abs(peak) > 1e-4) {
        s.duty = 0;
        for (const m of c.mix) if (Math.abs(c.currentIn(s.el, m.sol, m.sol.low)) > 0.05 * Math.abs(peak)) s.duty += m.w;
        s.iOn = peak;
        s.vOn = c.vAt(at.sol.V, np) - c.vAt(at.sol.V, nn);
      } else {
        s.iOn = 0;
        if (c.mix.length === 1) s.duty = 1;
      }
      const a = c.voltage(key('P')), b = c.voltage(key('N'));
      s.v = a === null || b === null ? 0 : a - b;
      const name = ctx.label(part);
      // a pin that drives one of the two wires directly
      const direct = [...ctx.pinsOn(key('P')), ...ctx.pinsOn(key('N'))].find((r) => { const d = r.rt && r.rt.drive(r.gpio); return !!d && d.r <= 1000; });
      if (direct && linksAt(c, key('P'), s.el) && linksAt(c, key('N'), s.el)) {
        ctx.problem(`direct-${part.id}`, 'warn', `${name} is wired straight to ${direct.name}. It asks for up to ${formatAmps(VUSB / MOTOR.r)} when it starts, and a GPIO gives 20 mA with a good conscience. Let the pin switch a transistor, and the transistor the motor.`, part.id);
      }
      s.stalled = Math.abs(s.emf || 0) < 0.02 && Math.abs(s.i) > 0.05 && !direct;
      if (s.stalled) {
        ctx.problem(`stall-${part.id}`, 'info', `${name} gets ${formatAmps(Math.abs(s.i))} and does not turn: the load on its shaft is more than it can move at ${Math.abs(s.v).toFixed(1)} V. A motor that stands still draws its full current and gets hot.`, part.id);
      }
      // switched by a transistor, and nothing to take the kick of the winding when it switches off
      const net = (k) => c.signalNet(k);
      const p = net(key('P')), n = net(key('N'));
      // a diode across the motor, or the diodes a driver chip has at its outputs
      const diode = c.elements.some((e) => (e.t === 'D' && e.ref && ((net(e.a) === p && net(e.b) === n) || (net(e.a) === n && net(e.b) === p)))
        || (e.t === 'V' && e.follow && (net(e.a) === p || net(e.a) === n)));
      s.wheel = p !== n && diode;
      if (s.wheel && s.duty < 1) s.i = s.iOn;       // the current in the winding, which the diode keeps going
      if (p !== n && Math.abs(s.i) > 0.005) {
        const switched = c.elements.some((e) => (e.t === 'Q' && [e.b, e.c].some((k) => net(k) === p || net(k) === n))
          || (e.t === 'M' && [e.a, e.b].some((k) => net(k) === p || net(k) === n)));
        if (switched && !diode) {
          ctx.problem(`flyback-${part.id}`, 'info', `${name} is switched by a transistor and has no diode across it. When the transistor switches off, the winding answers with a voltage spike that can kill it. Put a diode across the two motor wires, ring towards plus. The simulator does not model the spike; a real bench does.`, part.id);
        }
      }
    },
    frame(part, s, ctx, dtUs) {
      if (!ctx.live) { s.emf = 0; s.emfQ = 0; s.rpm = 0; s.i = 0; s.iOn = 0; return; }
      // friction: what the motor needs just to keep turning, more with a load on the shaft
      const need = MOTOR.idle + (Number(part.props.load) / 100) * MOTOR.loaded;
      let emf = s.emf || 0;
      // With PWM and a diode across the motor, the winding keeps its current going through
      // the diode in the pauses. The motor then runs as on the average voltage: its current
      // is (duty x supply - emf) / R all the time, and the switch carries just that while it
      // is on. The solver has no windings, so it is told an emf at which exactly that current
      // flows in the on part of the cycle; a motor that turns faster than the PWM asks for
      // takes none.
      const smooth = s.wheel && s.duty > 0 && s.duty < 1;
      const told = (e) => {
        if (!smooth) return e;
        const drive = s.duty * s.vOn;
        return drive * (drive - e) > 0 ? e + (1 - s.duty) * s.vOn : s.vOn;
      };
      // the current right now: the solver knows it for emfQ, and the winding is what lies in between
      let i = (smooth ? s.iOn : s.i) + ((s.emfQ || 0) - told(emf)) / MOTOR.r;
      // Without a diode the current stops in every pause, and the voltage the motor
      // generates works against it all the time: the motor sees the average voltage.
      if (!smooth && s.duty < 1 && i * emf > 0) { const avg = i - ((1 - s.duty) * emf) / MOTOR.r; i = avg * i > 0 ? avg : 0; }
      const dir = emf > 1e-3 ? 1 : emf < -1e-3 ? -1 : Math.abs(i) > need ? Math.sign(i) : 0;
      if (dir !== 0 && dtUs > 0) {
        // current beyond the friction speeds it up, less than the friction slows it down
        const goal = emf + (i - dir * need) * MOTOR.r;
        let next = goal + (emf - goal) * Math.exp(-dtUs / 1e6 / MOTOR.tau);
        if (dir * next < 1e-3) next = 0;          // friction stops a motor, it does not turn it backwards
        emf = next;
      }
      s.emf = emf;
      s.rpm = emf * MOTOR.rpmPerVolt;
      // for the drawing: a propeller at its real speed would only flicker
      s.spin = ((s.spin || 0) + (s.rpm / 60) * (dtUs / 1e6) * 0.02 + 1) % 1;
      // the solver hears of it in steps of 40 mV
      const q = Math.round(told(emf) / 0.04) * 0.04;
      if (q !== (s.emfQ || 0)) { s.emfQ = q; ctx.again(); }
    },
  },

  /* ---------------- relay ---------------- */
  relay: {
    name: 'Relay module', des: 'K', cat: 'power',
    blurb: 'A switch moved by a magnet. A GPIO flips it, and its contacts carry what you like.',
    box: { x: -34, y: -168, w: 108, h: 174 },
    pins: [
      { id: 'GND', x: 0, y: 0, label: 'GND', desc: 'Ground. Connect to GND.' },
      { id: 'VCC', x: PITCH, y: 0, label: 'VCC', desc: 'Power for the coil. It needs 5 V: connect to VIN.' },
      { id: 'IN', x: PITCH * 2, y: 0, label: 'IN', desc: 'The control input. Connect to any output-capable GPIO. It takes about a milliamp; the module has its own transistor for the coil.' },
      { id: 'NO', x: -PITCH, y: -PITCH * 7, label: 'NO (normally open)', desc: 'Joined to COM only while the relay is on.', screw: true },
      { id: 'COM', x: PITCH, y: -PITCH * 7, label: 'COM (common)', desc: 'The moving contact. It rests on NC and goes over to NO when the relay switches on.', screw: true },
      { id: 'NC', x: PITCH * 3, y: -PITCH * 7, label: 'NC (normally closed)', desc: 'Joined to COM while the relay is off.', screw: true },
    ],
    props: { trigger: { label: 'Switches on when IN is', kind: 'select', options: { high: 'HIGH', low: 'LOW' }, def: 'high' } },
    // on: where the contact is; going: where the armature is on its way to, or null
    initSim: () => ({ powered: false, on: false, want: false, vcc: 0, clicks: 0, going: null, move: 0, pins: [], ready: false }),
    circuit(part, c, key, s) {
      // about 75 mA through the coil while it is on, a couple of milliamps for the rest
      powerLoad(part, c, key, null, 'VCC', 'GND', s.on ? 66 : 2500);
      if (part.props.trigger === 'low') {
        // the input is the LED of an optocoupler, fed from VCC: pulling IN low lights it
        if (s.vcc > 2.2) c.addV(key('IN'), key('GND'), s.vcc - 1.9, 4700, null);
      } else c.addR(key('IN'), key('GND'), 10000, null, true);
      c.addR(key('COM'), key(s.on ? 'NO' : 'NC'), 0.03, null);
    },
    after(part, c, key, s, ctx) {
      const v = supplyVoltage(c, key, 'VCC', 'GND');
      if (Math.abs(v - s.vcc) > 0.05) { s.vcc = v; ctx.again(); }
      setPowered(s, v >= 4.2, ctx);
      if (!s.powered && v > 2.5) ctx.problem(`relay-v-${part.id}`, 'warn', `${ctx.label(part)} only gets ${v.toFixed(1)} V. Its coil needs 5 V to pull the contact over: connect VCC to VIN.`, part.id);
      const a = c.voltage(key('IN')), g = c.voltage(key('GND'));
      const vin = a === null || g === null ? null : a - g;
      s.want = !!s.powered && vin !== null && (part.props.trigger === 'low' ? vin < 1.2 : vin > 2.0);
      // The armature needs a moment: about 8 ms to pull in and 4 ms to fall back, on the
      // clock of the bench. A coil that loses its current again before that does not switch.
      if (s.want === s.on) { s.going = null; s.move++; }
      else if (ctx.live && s.going !== s.want) {
        const want = s.going = s.want, move = ++s.move;
        ctx.at(want ? RELAY.pull : RELAY.drop, () => {
          if (s.move !== move) return;          // the coil changed its mind in between
          s.going = null;
          s.on = want;
          s.clicks++;
          ctx.touch();
        });
      }
      s.pins = ctx.pinsOn(key('IN'));
      s.ready = true;
    },
    // The pin on its input changes: the circuit is looked at then and there, not at the end
    // of the frame, so that the armature starts to move at the right moment.
    edgeFast: true,
    onEdge(part, s, rt, gpio, level, ctx) {
      if (!s.pins.some((r) => r.rt === rt && r.gpio === gpio)) return false;
      ctx.solve();
      return true;
    },
    frame(part, s, ctx) {
      if (!ctx.live && (s.on || s.going !== null)) { s.on = false; s.going = null; s.move++; ctx.again(); }
    },
  },

  /* ---------------- battery pack ---------------- */
  battery: {
    name: 'Battery pack', des: 'BT', cat: 'power',
    blurb: 'A supply of its own for motors and other loads that the USB port should not feed.',
    box: { x: -52, y: -150, w: 124, h: 156 },
    pins: [
      { id: 'P', x: 0, y: 0, label: 'Plus (red)', desc: 'The positive pole. To the load, never to a GPIO or to 3V3.' },
      { id: 'N', x: PITCH, y: 0, label: 'Minus (black)', desc: 'The negative pole. Join it to GND of the board, or the board and the load have no common reference.' },
    ],
    props: { volts: { label: 'Voltage', kind: 'select', options: Object.fromEntries(Object.entries(BATTERIES).map(([k, v]) => [k, v.name])), def: 6, number: true } },
    initSim: () => ({ i: 0, peak: 0 }),
    circuit(part, c, key, s) {
      const b = BATTERIES[part.props.volts] || BATTERIES[6];
      s.el = c.addV(key('P'), key('N'), Number(part.props.volts) || 6, b.r, null);
    },
    after(part, c, key, s, ctx) {
      const cur = c.current(s.el);
      s.i = -cur.avg; s.peak = -cur.peak;         // positive: the battery delivers
      const name = ctx.label(part);
      const wired = linksAt(c, key('P'), s.el) > 0 || linksAt(c, key('N'), s.el) > 0;
      if (s.peak > 2.5) {
        ctx.problem(`batt-short-${part.id}`, 'error', `${name} is as good as shorted: ${formatAmps(s.peak)} leave it. Something joins its plus pole to its minus pole with almost no resistance. Real cells get hot enough to burn you.`, part.id);
      } else if (s.i < -0.02) {
        ctx.problem(`batt-charge-${part.id}`, 'warn', `${formatAmps(-s.i)} run into ${name} the wrong way: its plus pole is joined to a supply with a higher voltage. Alkaline cells must not be charged. Keep the battery on the load and off the supply pins of the board.`, part.id);
      } else if (wired && c.isFloating(key('N')) && c.elements.some((e) => (e.t === 'Q' || e.t === 'M')
        && [e.na, e.nb, e.nc].some((n) => n >= 0 && c.floating[n] === 0) && [e.na, e.nb, e.nc].some((n) => n < 0 || c.floating[n] === 1))) {
        // a transistor with one leg in the battery's circuit and another in the board's
        ctx.problem(`batt-gnd-${part.id}`, 'info', `${name} has no connection to GND of the board, and a transistor sits between the two. Join the minus pole to GND: without a common ground a GPIO has nothing to push its signal against, and the transistor cannot switch.`, part.id);
      }
    },
  },

  /* ---------------- nRF24L01 ---------------- */
  nrf24: {
    name: 'nRF24L01+ radio', des: 'U', cat: 'radio',
    blurb: 'A 2.4 GHz radio on the SPI bus. Two of them send each other small packets.',
    box: { x: -72, y: -156, w: 84, h: 174 },
    // seen from above, antenna away from you: the edge row is GND, CE, SCK, MISO
    pins: [
      { id: 'GND', x: 0, y: 0, label: 'GND', desc: 'Pin 1, the square pad in the corner. Connect to GND.' },
      { id: 'VCC', x: 0, y: -PITCH, label: 'VCC', desc: 'Power, 1.9 to 3.6 V. Connect to 3V3. 5 V destroys the chip.' },
      { id: 'CE', x: -PITCH, y: 0, label: 'CE', desc: 'Chip enable: HIGH lets the radio listen or send. Any output-capable GPIO; it is the first number in RF24 radio(ce, csn).' },
      { id: 'CSN', x: -PITCH, y: -PITCH, label: 'CSN', desc: 'SPI chip select. Any output-capable GPIO; it is the second number in RF24 radio(ce, csn).' },
      { id: 'SCK', x: -PITCH * 2, y: 0, label: 'SCK', desc: 'SPI clock. Connect to the pin named SCK (GPIO18 on the DevKit V1).' },
      { id: 'MOSI', x: -PITCH * 2, y: -PITCH, label: 'MOSI', desc: 'SPI data from the board to the radio. Connect to the pin named MOSI (GPIO23 on the DevKit V1).' },
      { id: 'MISO', x: -PITCH * 3, y: 0, label: 'MISO', quiet: true, desc: 'SPI data from the radio to the board. Connect to the pin named MISO (GPIO19 on the DevKit V1).' },
      { id: 'IRQ', x: -PITCH * 3, y: -PITCH, label: 'IRQ', desc: 'Goes LOW while a received packet waits to be read. Optional: leave it empty, or connect it to a GPIO with an interrupt on FALLING.' },
    ],
    initSim: () => ({ powered: false, fried: false, radio: null, csn: [], ce: [], sck: [], mosi: [], miso: [], shorted: false }),
    circuit(part, c, key, s) {
      // about 13 mA while it listens or sends, close to nothing in standby
      const q = s.powered ? s.radio : null;
      powerLoad(part, c, key, null, 'VCC', 'GND', q && q.dev.listening && q.dev.up ? 245 : 30000);
      // IRQ is active LOW
      if (s.powered) c.addV(key('IRQ'), key('GND'), q && q.irqLow() ? 0 : VDD, 200, null);
    },
    after(part, c, key, s, ctx) {
      const v = supplyVoltage(c, key, 'VCC', 'GND');
      const name = ctx.label(part);
      if (v > 3.9) s.fried = true;
      if (s.fried) {
        ctx.problem(`nrf-v-${part.id}`, 'error', `${name} got ${v > 3.9 ? v.toFixed(1) : 'more than 3.6'} V on VCC and is dead. The nRF24L01 is a 3.3 V chip and takes 3.6 V at most. Move VCC to 3V3, then press Compile to fit a new module.`, part.id);
      }
      setPowered(s, !s.fried && v >= 1.9, ctx);
      for (const pin of ['csn', 'ce', 'sck', 'mosi', 'miso']) s[pin] = ctx.pinsOn(key(pin.toUpperCase()));
      // on a breadboard the two rows of the header end up in the same strips
      const same = (a, b) => { const x = c.node(key(a)); return x !== null && x === c.node(key(b)); };
      s.shorted = same('GND', 'VCC') || same('CE', 'CSN') || same('SCK', 'MOSI') || same('MISO', 'IRQ');
      if (s.shorted) {
        ctx.problem(`nrf-bb-${part.id}`, 'error', `${name} sits in a breadboard. Its header has two rows, and a breadboard joins the two pins of every pair, VCC and GND first of all. Put the module next to the breadboard and run a wire to each pin.`, part.id);
      }
      // the RF24 object of the sketch that has its CSN pin here
      let radio = null;
      if (s.powered) {
        for (const r of s.csn) {
          const q = r.rt ? r.rt.radios.find((x) => x.begun && x.csn === r.gpio) : null;
          if (q) { radio = q; break; }
        }
      }
      if (radio !== s.radio) { s.radio = radio; ctx.again(); }
    },
  },

  /* ---------------- A note ---------------- */
  // A piece of paper with words on it. No pins, and nothing in it for the simulator to look
  // at: it is there for whoever reads the bench.
  note: {
    name: 'Note', des: 'N', cat: 'basics', note: true,
    blurb: 'A piece of paper with your own words on it, to lie next to what it is about.',
    box: { x: -NOTE_SIZES.m[0] / 2, y: -NOTE_SIZES.m[1] / 2, w: NOTE_SIZES.m[0], h: NOTE_SIZES.m[1] },
    boxOf(part) {
      const [w, h] = NOTE_SIZES[part.props && part.props.size] || NOTE_SIZES.m;
      return { x: -w / 2, y: -h / 2, w, h };
    },
    pins: [],
    props: {
      text: { label: 'Text', kind: 'lines', def: 'Note', max: NOTE_MAX, rows: NOTE_ROWS },
      color: { label: 'Paper', kind: 'select', def: 'yellow', options: { yellow: 'Yellow', orange: 'Orange', rose: 'Rose', blue: 'Blue', green: 'Green', white: 'White' } },
      size: { label: 'Size', kind: 'select', def: 'm', options: { s: 'Small', m: 'Medium', l: 'Large' } },
    },
  },

  /* ---------------- WiFi router ---------------- */
  // No pins: it has its own power supply. It is a radio on the bench, and where it lies
  // decides how well the boards hear it.
  router: {
    name: 'WiFi router', des: 'AP', cat: 'radio', router: true,
    blurb: 'A WiFi network for the boards to join, with a name, a password, a band and a channel of your choice.',
    box: { x: -110, y: -150, w: 220, h: 190 },
    pins: [],
    props: {
      ssid: { label: 'Name', kind: 'text', def: 'Workbench', max: 32, size: 12 },
      pass: { label: 'Password', kind: 'text', def: 'soldering', max: 63, size: 12, hint: 'Empty for an open network, otherwise 8 characters or more' },
      band: { label: 'Band', kind: 'select', def: 'both', options: { both: '2.4 and 5 GHz', 2: '2.4 GHz only', 5: '5 GHz only' } },
      ch2: { label: 'Channel', kind: 'select', number: true, def: 6, options: Object.fromEntries([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13].map((c) => [c, String(c)])) },
      ch5: { label: '5 GHz channel', kind: 'select', number: true, def: 36, options: Object.fromEntries([36, 40, 44, 48, 149, 153, 157, 161].map((c) => [c, String(c)])) },
      power: { label: 'Switched on', kind: 'toggle', def: true },
      uplink: { label: 'Uplink', kind: 'toggle', def: true, hint: 'A way out of the network, to a time server and an MQTT broker' },
    },
    // what the simulator writes here: on, bands, stations, stamp (goes up with every frame sent), uplink
    initSim: () => ({ on: false, bands: [], stations: 0, stamp: 0, uplink: false }),
    after(part, c, key, s, ctx) {
      const q = part.props, name = ctx.label(part);
      if (q.power === false) return;
      if (!String(q.ssid || '').length) ctx.problem(`router-ssid-${part.id}`, 'warn', `${name} has no network name, so it sends nothing. Give it a name of 1 to 32 characters.`, part.id);
      else if (!routerPassOk(q.pass)) ctx.problem(`router-pass-${part.id}`, 'warn', `The password of ${name} has ${String(q.pass).length} characters. WPA2 needs 8 to 63, so the router stays off the air. Make it longer, or leave it empty for an open network.`, part.id);
    },
  },

  /* ---------------- NEO-6M GPS receiver ---------------- */
  gps: {
    name: 'NEO-6M GPS receiver', des: 'U', cat: 'sensor',
    blurb: 'Knows where it is and what time it is, and says so once a second over a serial wire.',
    box: { x: -34, y: -270, w: 128, h: 288 },
    pins: row(['VCC', 'RX', 'TX', 'GND'], [
      { label: 'VCC', desc: 'Power, 3.3 to 5 V; the module has a regulator of its own. Connect to 3V3.' },
      { label: 'RX', desc: 'Serial input, for commands that change its settings. A sketch that only reads the position leaves it empty.' },
      { label: 'TX', desc: 'Serial output, 9600 baud, 3.3 V. Connect to the RX pin of a serial port: GPIO16 (RX2) on the DevKit V1.' },
      { label: 'GND', desc: 'Ground. Connect to GND.' },
    ]),
    props: {
      lat: { label: 'Latitude', kind: 'text', def: '52.5163', max: 10, size: 8, hint: 'Degrees north of the equator, -90 to 90; negative is south' },
      lon: { label: 'Longitude', kind: 'text', def: '13.3777', max: 11, size: 8, hint: 'Degrees east of Greenwich, -180 to 180; negative is west' },
      altitude: { label: 'Height', kind: 'range', min: 0, max: 4000, step: 1, unit: 'm', def: 34, live: true },
      speed: { label: 'Speed', kind: 'range', min: 0, max: 200, step: 1, unit: 'km/h', def: 0, live: true },
      course: { label: 'Heading', kind: 'range', min: 0, max: 359, step: 1, unit: '°', def: 90, live: true },
      fix: { label: 'Sky in view', kind: 'toggle', def: true },
    },
    // where the antenna is, as the label of the part says it; with s, where it has moved to
    where: (part, s) => (s && s.at ? gpsWhere(s.at.lat, s.at.lon) : gpsWhere(gpsDegrees(part.props.lat, 90), gpsDegrees(part.props.lon, 180))),
    // what the simulator writes here: has (a fix now), had (one since power-up), utc (ms), at
    // (where it is), led, tx (the GPIOs its TX pin reaches), line (the sentence sent last)
    initSim: () => ({ powered: false, fried: false, up: null, has: false, had: false, utc: 0, at: null, led: false, tx: [], line: '', stamp: 0 }),
    // the reset of a board is nothing to the receiver: it keeps its fix
    carry(part, old, s, fresh) { if (!fresh) Object.assign(s, old); },
    circuit(part, c, key, s) {
      powerLoad(part, c, key, null, 'VCC', 'GND', 82);
      // a serial line rests HIGH
      if (s.powered) c.addV(key('TX'), key('GND'), 3.3, 1000, null);
    },
    after(part, c, key, s, ctx) {
      const v = supplyVoltage(c, key, 'VCC', 'GND'), name = ctx.label(part);
      if (v > 6.5) s.fried = true;
      if (s.fried) ctx.problem(`gps-v-${part.id}`, 'error', `${name} got ${v > 6.5 ? v.toFixed(1) : 'more than 6'} V and is dead. Its regulator takes 5 V at most. Move VCC to 3V3, then stop and start the bench for a new module.`, part.id);
      setPowered(s, !s.fried && v >= 2.7, ctx);
      s.tx = ctx.pinsOn(key('TX'));
      const deaf = s.powered && s.deaf ? s.tx.find((r) => `${r.chip.id}/${r.gpio}` === s.deaf) : null;
      if (deaf && deaf.rt) {
        const other = deaf.rt.uarts.find((u) => u.begun && u.port);
        ctx.problem(`gps-deaf-${part.id}`, 'info', `${name} sends to ${deaf.name}, but no serial port reads there. ${other
          ? `${other.name} listens on GPIO${other.rxPin}: move the wire from TX there, or give begin() this pin.`
          : `Start one in setup(): Serial2.begin(${GPS.baud}, SERIAL_8N1, ${deaf.gpio}, 17);`}`, part.id);
      }
    },
    frame(part, s, ctx, dtUs) {
      if (!ctx.live || !s.powered) {
        if (s.up !== null || s.led) { s.up = null; s.has = s.had = false; s.led = false; s.at = null; s.stamp++; }
        if (s.deaf) { s.deaf = ''; s.unheard = 0; }
        return;
      }
      const now = ctx.now, q = part.props;
      if (s.up === null) {
        // a cold start: it knows nothing, and the first report is due in a second
        s.up = now; s.seen = null; s.next = now + GPS.period; s.north = 0; s.east = 0;
        if (s.wall === undefined) s.wall = Date.now() - now / 1000;
      }
      // the sky comes and goes with the switch; a fix follows a few seconds after the sky
      const sky = q.fix !== false;
      if (!sky) s.seen = null;
      else if (s.seen === null) s.seen = now;
      const has = sky && now - s.seen >= GPS.acquire;
      // on the move: so many metres north and east of where it was put
      const from = `${q.lat}/${q.lon}`;
      if (from !== s.from) { s.from = from; s.north = 0; s.east = 0; }
      const lat0 = gpsDegrees(q.lat, 90), lon0 = gpsDegrees(q.lon, 180);
      const kmh = Number(q.speed) || 0, course = Number(q.course) || 0;
      if (kmh > 0 && dtUs > 0) {
        const m = (kmh / 3.6) * (dtUs / 1e6), a = (course * Math.PI) / 180;
        s.north += m * Math.cos(a); s.east += m * Math.sin(a);
      }
      const lat = Math.max(-90, Math.min(90, lat0 + s.north / 111320));
      const lon = ((lon0 + s.east / (111320 * Math.max(0.01, Math.cos((lat * Math.PI) / 180))) + 540) % 360) - 180;
      s.at = { lat, lon, alt: Number(q.altitude) || 0, kmh, course };
      if (s.led && now >= s.dark) { s.led = false; s.stamp++; }
      if (now < s.next) return;
      while (s.next <= now) s.next += GPS.period;
      s.has = has;
      if (has) s.had = true;
      // the clock runs on without a fix once it has been set
      s.utc = s.had ? Math.floor((s.wall + now / 1000) / 1000) * 1000 : 0;
      if (has) { s.led = true; s.dark = now + GPS.pulse; }
      s.stamp++;
      // the sentences leave one after the other, ten bits to a character
      let t = 0;
      for (const line of gpsSentences(s.at, s.had ? s.utc : null, has)) {
        t += (line.length * 10 * 1e6) / GPS.baud;
        ctx.at(t, () => gpsDeliver(part, s, ctx, line));
      }
    },
  },

  /* ---------------- multimeter ---------------- */
  meter: {
    name: 'Multimeter', des: 'M', cat: 'tools',
    blurb: 'Two probes and a display: the voltage between two points, the current through a wire, or a resistance.',
    box: { x: -30, y: -266, w: 140, h: 274 },
    pins: [
      { id: 'COM', x: 0, y: 0, label: 'Black probe (COM)', desc: 'The reference. For a voltage, the point nearer to GND; for a current, the side the current leaves by.' },
      { id: 'RED', x: 4 * PITCH, y: 0, label: 'Red probe', desc: 'The point that is measured. For a voltage, the point nearer to the supply; for a current, the side the current comes in by.' },
    ],
    props: {
      mode: { label: 'Measures', kind: 'select', def: 'volts', options: { volts: 'Volts (DC)', ohms: 'Ohms', amps: 'Amps (DC)' } },
    },
    // { text, unit, note } for the display
    reading: (part, s) => meterReading(part, s),
    // what the simulator writes here: on (the bench runs), v (volts from black to red, with
    // lo and hi over a PWM cycle), i (amps in at the red probe, ipeak), ohms (null: open)
    initSim: () => ({ on: false, v: 0, lo: 0, hi: 0, i: 0, ipeak: 0, ohms: null, itest: 0 }),
    circuit(part, c, key, s) {
      const red = key('RED'), com = key('COM'), mode = part.props.mode;
      s.el = mode === 'amps' ? c.addR(red, com, METER.shunt, null)
        : mode === 'ohms' ? c.addV(red, com, METER.test, METER.testR, null)
          : c.addR(red, com, METER.volts, null, true);
    },
    after(part, c, key, s, ctx) {
      const red = key('RED'), com = key('COM'), mode = part.props.mode, name = ctx.label(part);
      s.on = true;
      let lo = Infinity, hi = -Infinity;
      s.v = c.mean((sol, read) => { const d = read(red) - read(com); lo = Math.min(lo, d); hi = Math.max(hi, d); return d; });
      s.lo = lo; s.hi = hi;
      s.i = 0; s.ipeak = 0; s.ohms = null; s.itest = 0;
      if (mode === 'amps') {
        const cur = c.current(s.el);
        s.i = cur.avg; s.ipeak = cur.peak;
        if (Math.abs(cur.peak) >= 0.5) {
          ctx.problem(`meter-amps-${part.id}`, 'warn', `${formatAmps(Math.abs(cur.peak))} run through ${name}, which is set to amps and is then as good as a piece of wire. With its probes across a supply or across a part that is a short circuit: for a voltage turn the dial to V. For a current the meter takes the place of a wire, in line with the part.`, part.id);
        }
      } else if (mode === 'ohms') {
        // what its own source pushes out at the red probe, and the voltage that leaves between the probes
        s.itest = -c.current(s.el).avg;
        s.ohms = s.itest > 1e-12 ? Math.max(0, s.v) / s.itest : null;
        if (hi > METER.test + 0.02 || lo < -0.02) {
          ctx.problem(`meter-ohms-${part.id}`, 'info', `${name} is set to ohms, but there is a voltage between its probes that is not its own. The reading means nothing: a resistance is measured on a part that is connected to nothing else.`, part.id);
        }
      }
    },
    frame(part, s, ctx) { if (!ctx.live) s.on = false; },
  },
};

// A WPA2 password has 8 to 63 characters; none at all makes an open network.
const routerPassOk = (pass) => { const n = String(pass || '').length; return n === 0 || (n >= 8 && n <= 63); };

/* ---- the GPS receiver ---- */

// A NEO-6M: the speed it talks at, how often it reports, how long it needs for its first
// fix after power-up (a real one takes half a minute under an open sky), how long its
// light is on for every report with a fix, and the satellites it says it uses.
const GPS = { baud: 9600, period: 1e6, acquire: 3e6, pulse: 100000, sats: [2, 5, 9, 12, 15, 21, 25, 29], hdop: 1.01 };

// One NMEA sentence: $, the text, * and the checksum, which is every character of the
// text XORed together, as two hex digits.
function nmea(body) {
  let sum = 0;
  for (let i = 0; i < body.length; i++) sum ^= body.charCodeAt(i);
  return `$${body}*${sum.toString(16).toUpperCase().padStart(2, '0')}\r\n`;
}

// An angle as NMEA writes it: degrees and minutes run together, then the half of the globe.
// 48.1374 north is "4808.24400,N"; a longitude has three digits of degrees.
function nmeaAngle(deg, digits, plus, minus) {
  const total = Math.round(Math.abs(deg) * 60 * 1e5);           // in hundred-thousandths of a minute
  const d = Math.floor(total / 6e6);
  return `${String(d).padStart(digits, '0')}${((total - d * 6e6) / 1e5).toFixed(5).padStart(8, '0')},${deg < 0 ? minus : plus}`;
}

// What the receiver sends in one second: the five sentences a NEO-6M gives out of the box
// (without the list of satellites in view). at: { lat, lon, alt, kmh, course } where it is and
// how it moves. ms: the time, UTC; null while the receiver does not know it. fix: whether it
// has a position; without one the fields for it stay empty.
function gpsSentences(at, ms, fix) {
  const two = (n) => String(n).padStart(2, '0');
  const d = ms === null ? null : new Date(ms);
  const time = d ? `${two(d.getUTCHours())}${two(d.getUTCMinutes())}${two(d.getUTCSeconds())}.00` : '';
  const date = d ? `${two(d.getUTCDate())}${two(d.getUTCMonth() + 1)}${two(d.getUTCFullYear() % 100)}` : '';
  if (!fix) {
    return [
      nmea(`GPRMC,${time},V,,,,,,,${date},,,N`),
      nmea('GPVTG,,,,,,,,,N'),
      nmea(`GPGGA,${time},,,,,0,00,99.99,,,,,,`),
      nmea(`GPGSA,A,1,${Array(12).fill('').join(',')},99.99,99.99,99.99`),
      nmea(`GPGLL,,,,,${time},V,N`),
    ];
  }
  // a receiver that lies still reads a position that wanders by a metre or two, and a speed that is not quite zero
  const moving = at.kmh > 0;
  const lat = nmeaAngle(Math.max(-90, Math.min(90, at.lat + noise(0.00001))), 2, 'N', 'S');
  const lon = nmeaAngle(Math.max(-180, Math.min(180, at.lon + noise(0.00001))), 3, 'E', 'W');
  const kmh = Math.max(0, at.kmh + noise(0.12));
  const knots = (kmh / 1.852).toFixed(3), course = moving ? at.course.toFixed(2) : '';
  const ids = GPS.sats.map(two).concat(Array(12 - GPS.sats.length).fill('')).join(',');
  return [
    nmea(`GPRMC,${time},A,${lat},${lon},${knots},${course},${date},,,A`),
    nmea(`GPVTG,${course},T,,M,${knots},N,${kmh.toFixed(3)},K,A`),
    nmea(`GPGGA,${time},${lat},${lon},1,${two(GPS.sats.length)},${GPS.hdop.toFixed(2)},${(at.alt + noise(0.6)).toFixed(1)},M,47.0,M,,`),
    nmea(`GPGSA,A,3,${ids},1.79,${GPS.hdop.toFixed(2)},1.48`),
    nmea(`GPGLL,${lat},${lon},${time},A,A`),
  ];
}

// A coordinate as it was typed, with a point or a comma; anything else counts as zero.
function gpsDegrees(text, limit) {
  const v = Number(String(text === undefined ? '' : text).trim().replace(',', '.'));
  return Number.isFinite(v) ? Math.max(-limit, Math.min(limit, v)) : 0;
}

// "52.5163° N, 13.3777° E"
const gpsWhere = (lat, lon) => `${Math.abs(lat).toFixed(4)}° ${lat < 0 ? 'S' : 'N'}, ${Math.abs(lon).toFixed(4)}° ${lon < 0 ? 'W' : 'E'}`;

// One sentence has left the TX pin: every serial port that listens on that wire has it.
function gpsDeliver(part, s, ctx, line) {
  if (!s.powered) return;
  let heard = false, wire = null;
  for (const r of s.tx || []) {
    const rt = r.rt;
    if (!rt) continue;
    wire = wire || r;
    for (const u of rt.uarts) {
      if (!u.begun || u.rxPin !== r.gpio) continue;
      if (u.baud !== GPS.baud) r.chip.warn(`uart-baud-${u.port}`, `${u.name} listens at ${u.baud} baud, but ${ctx.label(part)} sends at ${GPS.baud}. At different speeds only rubbish arrives: start the port with ${u.name}.begin(${GPS.baud}${u.port ? `, SERIAL_8N1, ${u.rxPin}, ${u.txPin}` : ''}).`);
      u.receive(line, GPS.baud);
      heard = true;
    }
  }
  s.line = line.trim();
  s.stamp = (s.stamp || 0) + 1;
  // a wire to a GPIO that no port reads from: worth a word once it has gone on for three seconds
  s.unheard = heard || !wire ? 0 : (s.unheard || 0) + 1;
  const deaf = s.unheard >= 15 ? `${wire.chip.id}/${wire.gpio}` : '';
  if (deaf !== (s.deaf || '')) { s.deaf = deaf; ctx.again(); }
}

/* ---- the multimeter ---- */

// What the probes feel of the meter in each setting. Volts: the ten megohms of any digital
// meter. Amps: the shunt the current runs through. Ohms: the meter feeds the part a small
// current of its own, from one volt behind a kilohm, and reads what that makes of it.
const METER = { volts: 1e7, shunt: 0.1, test: 1, testR: 1000, open: 6e7, beep: 30 };

// Four digits and a unit, in the range that fits, as an auto-ranging meter picks it.
function meterScale(x, unit) {
  const a = Math.abs(x);
  const steps = unit === 'Ω' ? [[600, 1, 1, 'Ω'], [6e3, 1e-3, 3, 'kΩ'], [6e4, 1e-3, 2, 'kΩ'], [6e5, 1e-3, 1, 'kΩ'], [6e6, 1e-6, 3, 'MΩ'], [Infinity, 1e-6, 2, 'MΩ']]
    : unit === 'A' ? [[6e-4, 1e6, 1, 'µA'], [6e-3, 1e3, 3, 'mA'], [6e-2, 1e3, 2, 'mA'], [0.6, 1e3, 1, 'mA'], [6, 1, 3, 'A'], [Infinity, 1, 2, 'A']]
      : [[0.6, 1e3, 1, 'mV'], [6, 1, 3, 'V'], [60, 1, 2, 'V'], [Infinity, 1, 1, 'V']];
  const [, k, digits, name] = steps.find((r) => a < r[0]);
  let text = (x * k).toFixed(digits);
  if (/^-0\.?0*$/.test(text)) text = text.slice(1);
  return { text, unit: name };
}

// What the display of the meter says: { text, unit, note }. Nothing on the bench has power
// while it is stopped, so there is nothing to read and the display shows dashes.
function meterReading(part, s) {
  const mode = part.props.mode;
  const unit = mode === 'amps' ? 'A' : mode === 'ohms' ? 'Ω' : 'V';
  if (!s.on) return { text: '----', unit, note: '' };
  if (mode === 'amps') return { ...meterScale(s.i || 0, 'A'), note: '' };
  if (mode === 'ohms') {
    if (s.ohms === null || s.ohms === undefined || s.ohms > METER.open) return { text: 'OL', unit: 'MΩ', note: '' };
    return { ...meterScale(s.ohms, 'Ω'), note: s.ohms < METER.beep ? 'joined' : '' };
  }
  return { ...meterScale(s.v || 0, 'V'), note: '' };
}

// Shared by both displays: show the library's model only while the bus is wired correctly.
function i2cFrame(part, s, ctx) {
  let model = null;
  if (s.powered) {
    // the board that has both of its I2C pins on this display's bus
    for (const a of s.sda) {
      const rt = a.rt;
      if (!rt || a.gpio !== rt.wire.sda || !s.scl.some((b) => b.rt === rt && b.gpio === rt.wire.scl)) continue;
      const m = rt.i2c.get(DEFS[part.type].i2c(part));
      if (m && m.kind === (part.type === 'oled' ? 'oled' : 'lcd')) { model = m; break; }
    }
  }
  const stamp = (model ? model.seq : -1) + (s.powered ? 1e6 : 0);
  if (model !== s.model || stamp !== s.seq) { s.model = model; s.seq = stamp; s.stamp = (s.stamp || 0) + 1; }
}

// A 10 kΩ NTC thermistor with B = 3950: the resistance at a temperature in °C.
const NTC = { r25: 10000, beta: 3950 };
function ntcOhms(celsius) {
  return NTC.r25 * Math.exp(NTC.beta * (1 / (celsius + 273.15) - 1 / 298.15));
}

// The capacitive soil moisture sensor. load: what it takes from its supply, as a resistor.
// rail: what its regulator makes of 5 V; it loses `dropout` of anything less. dry and wet:
// the share of that rail at AOUT in dry air and in water. out: the resistance of AOUT.
const SOIL = { load: 660, out: 10000, min: 2.5, rail: 3.3, dropout: 0.15, dry: 0.79, wet: 0.315 };
const soilVolts = (percent, rail) => rail * (SOIL.dry + (SOIL.wet - SOIL.dry) * Math.max(0, Math.min(1, percent / 100)));

// 1 is the full, healthy glow of about 10 mA. An overdriven LED goes beyond that.
function ledBrightness(amps) {
  if (amps < 2e-5) return 0;
  return Math.min(2.2, Math.pow(amps / 0.01, 0.45));
}

// GL5528-style: about 1 MΩ in the dark, about 1 kΩ in bright light
function ldrOhms(lightPercent) {
  const x = Math.max(0, Math.min(1, lightPercent / 100));
  return Math.pow(10, 6 - 3 * x);
}

// Index pins by id and fill in defaults.
for (const [type, def] of Object.entries(DEFS)) {
  def.type = type;
  def.pinMap = Object.fromEntries(def.pins.map((p) => [p.id, p]));
  def.links = def.links || [];
  def.props = def.props || {};
}
// A GPIO that exists inside the chip but has no header pin (GPIO0 of the DevKit V1).
for (const b of B.LIST) for (const p of b.internal) DEFS[b.type].pinMap[p.id] = { id: p.id, x: p.x, y: p.y, internal: true };

const CATEGORIES = [
  { id: 'basics', name: 'Basics' },
  { id: 'input', name: 'Inputs' },
  { id: 'sensor', name: 'Sensors and clock' },
  { id: 'output', name: 'Outputs' },
  { id: 'display', name: 'Displays' },
  { id: 'power', name: 'Transistors, chips and power' },
  { id: 'storage', name: 'Storage' },
  { id: 'radio', name: 'Radio' },
  { id: 'tools', name: 'Measuring' },
];

function defaultProps(type) {
  const out = {};
  for (const [k, spec] of Object.entries(DEFS[type].props)) out[k] = spec.def;
  return out;
}

// Reference designators: R1, R2, D1 ... in the order the parts were added.
function designators(parts) {
  const counts = {}, out = {};
  for (const p of parts) {
    const des = DEFS[p.type].des;
    counts[des] = (counts[des] || 0) + 1;
    out[p.id] = des + counts[des];
  }
  return out;
}

const isBoardPart = (part) => !!(part && DEFS[part.type] && DEFS[part.type].board);

PG.parts = { noteLayout, noteText, isBoardPart, BOARDS, PITCH, rotate, pinPos, toLocal, partBounds, pinById, pinKey, LED_COLORS, IR_LED, RESISTOR_VALUES, formatOhms, resistorBands, CAPS, formatFarads, capCode, canSize, formatAmps, formatVolts, BB_COLS, BB_ROWS, describeHole, DEFS, ledBrightness, ldrOhms, ntcOhms, ENCODER_PHASES, MATRIX, IR, KEYPAD, SEGMENTS, SEG_SHAPE, STEPPER, AMBIENT, THERMAL, heatLevel, formatTemp, formatWatts, BJT, FET, MOTOR, BATTERIES, CATEGORIES, defaultProps, designators, routerPassOk };
})(globalThis.PG = globalThis.PG || {});

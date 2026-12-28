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
  const b = DEFS[part.type].box;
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
/* Part definitions                                                   */
/* ------------------------------------------------------------------ */

// Heat. Every part that can cook itself has one temperature. With a steady load it settles
// at AMBIENT + watts * rise, and it gets most of the way there within tau seconds. Past
// `hot` it is running hotter than is good for it, at `max` it gives up. A slight overload
// therefore takes a while to do damage, and a gross one takes a moment.
const AMBIENT = 25;
const THERMAL = {
  led:      { rise: 1200, tau: 2.5, hot: 75, max: 100 },   // 5 mm LED: fine at 20 mA, gone a little past 30 mA
  rgbled:   { rise: 800, tau: 3,   hot: 75,  max: 100 },
  resistor: { rise: 320, tau: 6,   hot: 120, max: 250 },   // quarter-watt carbon film
  pot:      { rise: 300, tau: 5,   hot: 85,  max: 160 },
  diode:    { rise: 90,  tau: 4,   hot: 110, max: 175 },   // 1N4007: a good watt, about 1 A
  npn:      { rise: 200, tau: 3,   hot: 100, max: 150 },   // TO-92: 625 mW
  pnp:      { rise: 200, tau: 3,   hot: 100, max: 150 },
  nmos:     { rise: 62,  tau: 8,   hot: 110, max: 175 },   // TO-220 without a heat sink: about 2 W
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
const formatWatts = (w) => (w < 1 ? `${Math.round(w * 1000)} mW` : `${w.toFixed(1)} W`);

// The message for a part that is, or will get, hotter than it should. `cause` says what heats it.
function heatProblem(type, part, s, ctx, cause) {
  const th = THERMAL[type];
  const goal = settlesAt(th, s.watts || 0);
  if (goal >= th.max) ctx.problem(`heat-${part.id}`, 'error', `${ctx.label(part)} is overheating: ${cause}. It is heading for ${goal > 999 ? 'far more than its limit' : formatTemp(goal)} and gives up at about ${th.max} °C, so it burns out within seconds.`, part.id);
  else if (goal >= th.hot) ctx.problem(`heat-${part.id}`, 'warn', `${ctx.label(part)} runs hot: ${cause}. It settles near ${formatTemp(goal)}, which it survives, but not happily.`, part.id);
}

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

/* ------------------------------------------------------------------ */
/* Capacitors                                                         */
/* ------------------------------------------------------------------ */

// Both kinds: a charge that the solver sees as a voltage, and that moves on between two
// solutions (capStep in circuit.js). `vc` is that voltage, the first pin positive.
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
      if (s.stress < 4) return;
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
    initSim: () => ({ boot: false, en: false, led: 0, rgb: [0, 0, 0], power: false }),
    circuit(part, c, key, s, ctx) {
      // a board that was put on the bench while the others run has no sketch yet: it stays dark
      const rt = ctx.rt;
      if (!rt) return;
      const gnd = key(b.gnd), id = part.id;
      c.addV(key('3V3'), gnd, VDD, 0.05, { kind: 'rail', part: id, name: '3V3', limit: 0.6 });
      c.addV(key('VIN'), gnd, VUSB, 0.05, { kind: 'rail', part: id, name: b.vinLabel, limit: 1.0 });
      c.addV(key('EN'), gnd, VDD, 10000, { kind: 'pull' });
      if (s.en) c.addR(key('EN'), gnd, 1, null, true);
      c.addV(key(boot), gnd, VDD, 10000, { kind: 'pull' });
      if (s.boot) c.addR(key(boot), gnd, 1, null, true);
      for (const n of Object.keys(rt.pins)) {
        const gpio = Number(n);
        const d = rt.drive(gpio);
        if (!d) continue;
        c.addV(key(b.PIN_ID_BY_GPIO[gpio]), gnd, d.v, d.r, { kind: 'gpio', part: id, gpio }, d.pwm ? { duty: d.duty, freq: d.freq, gpio, part: id } : null);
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
          if (i > e.ref.limit * 2.5) {
            ctx.problem(`short-${e.ref.name}-${part.id}`, 'error', `Short circuit: ${formatAmps(i)} is trying to flow out of ${e.ref.name}${mine}. Something connects ${e.ref.name} to GND with almost no resistance. Look for the red wires.`, part.id);
          } else if (i > e.ref.limit) {
            ctx.problem(`short-${e.ref.name}-${part.id}`, 'error', `Overload: the parts on ${e.ref.name}${mine} draw ${formatAmps(i)}, and the board can supply about ${formatAmps(e.ref.limit)} there. On a real board the voltage would sag and the chip would reset. Look for the red wires.`, part.id);
          }
          if (e.ref.name === '3V3') s.i3v3 = i; else s.ivin = i;
        } else if (e.ref.kind === 'gpio') {
          const a = Math.abs(i), n = e.ref.gpio;
          if (a > 0.08) ctx.problem(`gpio-short-${n}-${part.id}`, 'error', `GPIO${n}${mine} is shorted: ${formatAmps(a)} through one pin. The pin is connected straight to ${i > 0 ? 'GND' : 'a supply rail or to a pin that drives the other way'} with no resistor in between.`, part.id);
          else if (a > 0.04) ctx.problem(`gpio-over-${n}-${part.id}`, 'warn', `GPIO${n}${mine} carries ${formatAmps(a)}. A pin is rated for 40 mA at most, and 20 mA or less is the sensible target. Add or increase a series resistor.`, part.id);
        }
      }
      for (const p of b.HEADER) {
        if (p.kind !== 'gpio') continue;
        const v = c.peakVoltage(key(p.id));
        if (v !== null && v > VDD + 0.35) {
          ctx.sticky(`over-${p.gpio}-${part.id}`, 'warn', `GPIO${p.gpio}${mine} sees ${v.toFixed(1)} V. ${b.chip} pins are built for 3.3 V and are not 5 V tolerant; on real hardware this can damage the chip. Use a voltage divider (for example 1 kΩ in series and 2 kΩ to GND).`, part.id);
        }
      }
      const ven = c.voltage(key('EN'));
      s.enLow = ven !== null && ven < 0.9;
    },
    frame(part, s, ctx) {
      const rt = ctx.rt;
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
const MOTOR = { r: 10, idle: 0.06, loaded: 0.4, tau: 0.3, rpmPerVolt: 1800 };

// r: what the cells lose inside, in ohms
const BATTERIES = {
  3: { name: '3 V (2 × AA)', r: 0.3, cells: 2 },
  6: { name: '6 V (4 × AA)', r: 0.6, cells: 4 },
  9: { name: '9 V (6 × AA)', r: 0.9, cells: 6 },
  12: { name: '12 V (8 × AA)', r: 1.2, cells: 8 },
};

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
  led: {
    name: 'LED', des: 'D', cat: 'basics',
    blurb: 'Lights up when current flows from the long leg to the short leg.',
    box: { x: -8, y: -62, w: 36, h: 68 },
    pins: [
      { id: 'A', x: 0, y: 0, label: 'Anode (+)', desc: 'The longer leg. Current enters here. Connect it towards the GPIO or 3V3 side.' },
      { id: 'K', x: PITCH, y: 0, label: 'Cathode (−)', desc: 'The shorter leg, next to the flat edge of the lens. Connect it towards GND.' },
    ],
    props: {
      color: { label: 'Colour', kind: 'select', options: Object.fromEntries(Object.entries(LED_COLORS).map(([k, v]) => [k, v.name])), def: 'red' },
    },
    initSim: () => ({ i: 0, peak: 0, lum: 0, bright: 0, watts: 0, temp: AMBIENT, burned: false, reversed: false }),
    circuit(part, c, key, s) {
      const col = LED_COLORS[part.props.color] || LED_COLORS.red;
      s.el = s.burned ? null : c.addD(key('A'), key('K'), col.vf, col.rs, part);
    },
    after(part, c, key, s, ctx) {
      if (!s.el) { s.i = 0; s.peak = 0; s.lum = 0; s.watts = 0; return; }
      const col = LED_COLORS[part.props.color] || LED_COLORS.red;
      const cur = c.current(s.el);
      s.i = Math.max(0, cur.avg);
      s.peak = Math.max(0, cur.peak);
      s.lum = ledBrightness(s.i);
      s.watts = s.i * (col.vf + col.rs * s.peak);
      const va = c.voltage(key('A')), vk = c.voltage(key('K'));
      s.reversed = s.i < 1e-6 && va !== null && vk !== null && vk - va > 1.2;
      if (s.reversed) ctx.problem(`rev-${part.id}`, 'info', `${ctx.label(part)} is in backwards, so it blocks the current. Turn it round: the long leg (anode) goes towards the positive side.`, part.id);
      // one leg wired up, the other leading nowhere: the classic open circuit
      const links = (pin) => {
        const n = c.node(key(pin));
        if (n === null) return 0;
        let count = 0;
        for (const e of c.elements) if (e !== s.el && (e.na === n || e.nb === n)) count++;
        return count;
      };
      const la = links('A'), lk = links('K');
      if ((la === 0) !== (lk === 0)) {
        const loose = la === 0 ? 'long leg (anode, +)' : 'short leg (cathode, −)';
        ctx.problem(`open-${part.id}`, 'info', `${ctx.label(part)} cannot light: its ${loose} is not connected to anything. Current only flows in a closed loop, from the pin through the resistor and the LED back to GND.`, part.id);
      }
      heatProblem('led', part, s, ctx, `${formatAmps(s.i)} through it turn into ${formatWatts(s.watts)} of heat`);
      if (s.peak > 0.025 && settlesAt(THERMAL.led, s.watts) < THERMAL.led.hot) {
        ctx.problem(`over-${part.id}`, 'warn', `${ctx.label(part)} is carrying ${formatAmps(s.peak)}, more than the usual 20 mA limit. Add a series resistor, or use a larger one.`, part.id);
      }
    },
    frame(part, s, ctx, dtUs) {
      const amps = s.i;
      if (warm(s, THERMAL.led, ctx, dtUs)) {
        ctx.sticky(`burn-${part.id}`, 'error', `${ctx.label(part)} burned out: ${formatAmps(amps)} heated it past ${THERMAL.led.max} °C. An LED is built for about 20 mA and needs a series resistor (220 Ω is a safe start). Press Restart to fit a new LED.`, part.id);
      }
      // a hot LED gives less light for the same current
      s.bright = s.burned || !ctx.live ? 0 : s.lum * (1 - 0.4 * heatLevel('led', s));
    },
  },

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
    initSim: () => ({ r: 0, g: 0, b: 0, lum: [0, 0, 0], watts: 0, temp: AMBIENT, burned: false, cur: [0, 0, 0] }),
    circuit(part, c, key, s) {
      if (s.burned) { s.els = null; return; }
      s.els = [
        c.addD(key('R'), key('K'), 1.9, 14, part),
        c.addD(key('G'), key('K'), 2.7, 16, part),
        c.addD(key('B'), key('K'), 2.8, 16, part),
      ];
    },
    after(part, c, key, s, ctx) {
      if (!s.els) { s.cur = [0, 0, 0]; s.lum = [0, 0, 0]; s.watts = 0; return; }
      const cur = s.els.map((e) => c.current(e));
      s.cur = cur.map((x) => Math.max(0, x.avg));
      s.lum = s.cur.map(ledBrightness);
      s.watts = s.els.reduce((sum, e, i) => sum + s.cur[i] * (e.vf + e.rs * Math.max(0, cur[i].peak)), 0);
      const peak = Math.max(...cur.map((x) => x.peak));
      heatProblem('rgbled', part, s, ctx, `${formatAmps(s.cur[0] + s.cur[1] + s.cur[2])} through its three LEDs turn into ${formatWatts(s.watts)} of heat`);
      if (peak > 0.025 && settlesAt(THERMAL.rgbled, s.watts) < THERMAL.rgbled.hot) {
        ctx.problem(`over-${part.id}`, 'warn', `One colour of ${ctx.label(part)} is carrying ${formatAmps(peak)}, above the usual 20 mA. Give each colour its own series resistor.`, part.id);
      }
    },
    frame(part, s, ctx, dtUs) {
      const amps = Math.max(...s.cur);
      if (warm(s, THERMAL.rgbled, ctx, dtUs)) {
        ctx.sticky(`burn-${part.id}`, 'error', `${ctx.label(part)} burned out: ${formatAmps(amps)} through one colour heated it past ${THERMAL.rgbled.max} °C. Each colour needs its own series resistor. Press Restart to fit a new one.`, part.id);
      }
      const k = s.burned || !ctx.live ? 0 : 1 - 0.4 * heatLevel('rgbled', s);
      s.r = s.lum[0] * k; s.g = s.lum[1] * k; s.b = s.lum[2] * k;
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
        ctx.sticky(`burn-${part.id}`, 'error', `${ctx.label(part)} burned through: ${formatWatts(watts)} is far more than the quarter of a watt it is rated for. It no longer conducts. Press Restart to fit a new one.`, part.id);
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
    },
    initSim: () => ({ pressed: false }),
    circuit(part, c, key, s) { if (s.pressed) c.addR(key('1a'), key('2a'), 0.01, null); },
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
    circuit(part, c, key) {
      if (Number(part.props.pos)) c.addR(key('C'), key('2'), 0.01, null);
      else c.addR(key('C'), key('1'), 0.01, null);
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
        ctx.sticky(`burn-${part.id}`, 'error', `${ctx.label(part)} burned its track: with the knob near one end, ${formatAmps(amps)} ran through a short stretch of it. Keep the wiper away from a supply pin, or put a resistor in series. Press Restart to fit a new one.`, part.id);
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
    initSim: () => ({ freq: 0, vol: 0 }),
    circuit(part, c, key, s) { s.el = c.addR(key('P'), key('N'), 250, null, true); },
    after(part, c, key, s) {
      s.freq = 0; s.vol = 0;
      if (part.props.kind === 'active') {
        const a = c.voltage(key('P')), b = c.voltage(key('N'));
        if (a !== null && b !== null && a - b > 1.5) { s.freq = 2300; s.vol = Math.min(1, (a - b) / VDD); }
        return;
      }
      for (const sw of c.swings(key('P'), key('N'))) {
        const amp = Math.abs(sw.swing);
        const duty = sw.pwm.duty;
        if (amp < 0.5 || duty <= 0.005 || duty >= 0.995) continue;
        const vol = Math.min(1, amp / VDD) * Math.sin(Math.PI * duty);
        if (vol > s.vol) { s.vol = vol; s.freq = sw.pwm.freq; }
      }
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
    initSim: () => ({ angle: 90, target: null, powered: false, src: null, moving: false, amps: 0 }),
    // about 10 mA while it holds still, about 220 mA while the motor turns
    circuit(part, c, key, s) { s.ohms = s.moving ? 23 : 500; powerLoad(part, c, key, null, 'V+', 'GND', s.ohms); },
    after(part, c, key, s, ctx) {
      const v = supplyVoltage(c, key, 'V+', 'GND');
      s.amps = Math.max(0, v) / s.ohms;
      setPowered(s, v >= 4.0, ctx);
      if (!s.powered && v > 2.5) ctx.problem(`servo-v-${part.id}`, 'warn', `${ctx.label(part)} only gets ${v.toFixed(1)} V. A servo motor needs about 5 V: move its red wire from 3V3 to VIN.`, part.id);
      s.src = ctx.gpioOf(key('SIG'));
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
      s.target = target;
      const moving = target !== null && Math.abs(target - s.angle) > 0.01;
      if (moving !== s.moving) { s.moving = moving; ctx.again(); }
      if (target === null) return;
      const step = (dtUs / 1e6) * 500;      // about 0.12 s per 60 degrees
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
      const dur = d > 400 ? 38000 : d * 58.31;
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
    initSim: () => ({ powered: false, colors: null, seq: 0, src: null, load: 0, amps: 0 }),
    // every pixel idles at about 1 mA and takes up to 20 mA more for each colour at full level
    circuit(part, c, key, s) {
      s.ohms = 5 / ((Number(part.props.pixels) || 12) * 0.001 + (s.load || 0) * 0.005);
      powerLoad(part, c, key, null, 'VCC', 'GND', s.ohms);
    },
    after(part, c, key, s, ctx) {
      s.amps = Math.max(0, supplyVoltage(c, key, 'VCC', 'GND')) / s.ohms;
      setPowered(s, supplyVoltage(c, key, 'VCC', 'GND') >= 3.0, ctx);
      s.src = ctx.gpioOf(key('DIN'), (rt, gpio) => rt.neo.has(gpio));
    },
    frame(part, s, ctx) {
      // the supply current in steps of 5 mA, so that a slow fade does not ask for a new solution every frame
      const draw = () => {
        let sum = 0;
        const n = Number(part.props.pixels) || 12;
        if (s.colors) for (let i = 0; i < Math.min(n, s.colors.length); i++) { const v = s.colors[i]; sum += ((v >> 16) & 255) + ((v >> 8) & 255) + (v & 255); }
        const load = Math.round(((sum / 255) * 0.02) / 0.005);
        if (load !== s.load) { s.load = load; ctx.again(); }
      };
      if (!ctx.live || !s.powered) { if (s.colors) { s.colors = null; s.seq = -1; s.stamp = (s.stamp || 0) + 1; } draw(); return; }
      const rt = s.src ? s.src.rt : null;
      if (!rt) return;
      const f = rt.neo.get(s.src.gpio);
      if (f && f.seq !== s.seq) { s.seq = f.seq; s.colors = f.colors; s.stamp = (s.stamp || 0) + 1; draw(); }
    },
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
    initSim: () => ({ jx: 0, jy: 0, pressed: false }),
    circuit(part, c, key, s) {
      for (const [pin, v] of [['VRX', s.jx], ['VRY', s.jy]]) {
        const x = Math.max(0.001, Math.min(0.999, ((v || 0) + 1) / 2));
        c.addR(key('GND'), key(pin), 10000 * x, null, true);
        c.addR(key(pin), key('VCC'), 10000 * (1 - x), null, true);
      }
      if (s.pressed) c.addR(key('SW'), key('GND'), 0.05, null);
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
    initSim: () => ({ emf: 0, emfQ: 0, i: 0, v: 0, duty: 1, rpm: 0, spin: 0, stalled: false }),
    // the winding in series with the voltage the turning motor generates itself
    circuit(part, c, key, s) { s.el = c.addV(key('P'), key('N'), s.emfQ || 0, MOTOR.r, null); },
    after(part, c, key, s, ctx) {
      const cur = c.current(s.el);
      s.i = cur.avg;
      // with PWM: the share of the time the motor is switched on
      s.duty = Math.abs(cur.peak) > 1e-6 ? Math.min(1, Math.abs(cur.avg / cur.peak)) : 1;
      const a = c.voltage(key('P')), b = c.voltage(key('N'));
      s.v = a === null || b === null ? 0 : a - b;
      const name = ctx.label(part);
      // a pin that drives one of the two wires directly
      const direct = [...ctx.pinsOn(key('P')), ...ctx.pinsOn(key('N'))].find((r) => { const d = r.rt && r.rt.drive(r.gpio); return !!d && d.r <= 1000; });
      if (direct && linksAt(c, key('P'), s.el) && linksAt(c, key('N'), s.el)) {
        ctx.problem(`direct-${part.id}`, 'warn', `${name} is wired straight to ${direct.name}. It asks for up to ${formatAmps(VUSB / MOTOR.r)} when it starts, and a GPIO gives 20 mA with a good conscience. Let the pin switch a transistor, and the transistor the motor.`, part.id);
      }
      s.stalled = Math.abs(s.emfQ || 0) < 0.02 && Math.abs(s.i) > 0.05 && !direct;
      if (s.stalled) {
        ctx.problem(`stall-${part.id}`, 'info', `${name} gets ${formatAmps(Math.abs(s.i))} and does not turn: the load on its shaft is more than it can move at ${Math.abs(s.v).toFixed(1)} V. A motor that stands still draws its full current and gets hot.`, part.id);
      }
      // switched by a transistor, and nothing to take the kick of the winding when it switches off
      const net = (k) => c.signalNet(k);
      const p = net(key('P')), n = net(key('N'));
      if (p !== n && Math.abs(s.i) > 0.005) {
        const switched = c.elements.some((e) => (e.t === 'Q' && [e.b, e.c].some((k) => net(k) === p || net(k) === n))
          || (e.t === 'M' && [e.a, e.b].some((k) => net(k) === p || net(k) === n)));
        const diode = c.elements.some((e) => e.t === 'D' && e.ref && ((net(e.a) === p && net(e.b) === n) || (net(e.a) === n && net(e.b) === p)));
        if (switched && !diode) {
          ctx.problem(`flyback-${part.id}`, 'info', `${name} is switched by a transistor and has no diode across it. When the transistor switches off, the winding answers with a voltage spike that can kill it. Put a diode across the two motor wires, ring towards plus. The simulator does not model the spike; a real bench does.`, part.id);
        }
      }
    },
    frame(part, s, ctx, dtUs) {
      if (!ctx.live) { s.emf = 0; s.emfQ = 0; s.rpm = 0; s.i = 0; return; }
      // friction: what the motor needs just to keep turning, more with a load on the shaft
      const need = MOTOR.idle + (Number(part.props.load) / 100) * MOTOR.loaded;
      let emf = s.emf || 0;
      // the current right now: the solver knows it for emfQ, and the winding is what lies in between
      let i = s.i + ((s.emfQ || 0) - emf) / MOTOR.r;
      // In the pauses of a PWM signal the winding keeps its current going, and the voltage the
      // motor generates works against it all the time: the motor sees the average voltage.
      if (s.duty < 1 && i * emf > 0) { const smooth = i - ((1 - s.duty) * emf) / MOTOR.r; i = smooth * i > 0 ? smooth : 0; }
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
      const q = Math.round(emf / 0.04) * 0.04;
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
    initSim: () => ({ powered: false, on: false, want: false, vcc: 0, clicks: 0 }),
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
    },
    // the contact moves between two frames, never in the middle of a calculation
    frame(part, s, ctx) {
      const want = ctx.live && s.want;
      if (want !== s.on) { s.on = want; if (ctx.live) s.clicks++; ctx.again(); }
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
      { id: 'MISO', x: -PITCH * 3, y: 0, label: 'MISO', desc: 'SPI data from the radio to the board. Connect to the pin named MISO (GPIO19 on the DevKit V1).' },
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
    },
    // what the simulator writes here: on, bands, stations, stamp (goes up with every frame sent)
    initSim: () => ({ on: false, bands: [], stations: 0, stamp: 0 }),
    after(part, c, key, s, ctx) {
      const q = part.props, name = ctx.label(part);
      if (q.power === false) return;
      if (!String(q.ssid || '').length) ctx.problem(`router-ssid-${part.id}`, 'warn', `${name} has no network name, so it sends nothing. Give it a name of 1 to 32 characters.`, part.id);
      else if (!routerPassOk(q.pass)) ctx.problem(`router-pass-${part.id}`, 'warn', `The password of ${name} has ${String(q.pass).length} characters. WPA2 needs 8 to 63, so the router stays off the air. Make it longer, or leave it empty for an open network.`, part.id);
    },
  },
};

// A WPA2 password has 8 to 63 characters; none at all makes an open network.
const routerPassOk = (pass) => { const n = String(pass || '').length; return n === 0 || (n >= 8 && n <= 63); };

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
  { id: 'sensor', name: 'Sensors' },
  { id: 'output', name: 'Outputs' },
  { id: 'display', name: 'Displays' },
  { id: 'power', name: 'Transistors and power' },
  { id: 'radio', name: 'Radio' },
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

PG.parts = { isBoardPart, BOARDS, PITCH, rotate, pinPos, toLocal, partBounds, pinById, pinKey, LED_COLORS, RESISTOR_VALUES, formatOhms, resistorBands, CAPS, formatFarads, capCode, canSize, formatAmps, formatVolts, BB_COLS, BB_ROWS, describeHole, DEFS, ledBrightness, ldrOhms, AMBIENT, THERMAL, heatLevel, formatTemp, formatWatts, BJT, FET, MOTOR, BATTERIES, CATEGORIES, defaultProps, designators, routerPassOk };
})(globalThis.PG = globalThis.PG || {});

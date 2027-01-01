// circuit.js
// A small circuit solver (nodal analysis). Every solution is a DC one: the circuit as it
// stands at one moment.
//
// Everything on the bench is reduced to three kinds of two-terminal elements:
//
//   R  a resistor between two nodes (wires are 0.01 Ω resistors, so we know their current)
//   V  a voltage source with a series resistance between two nodes (GPIO drivers, supply rails)
//   D  a diode or LED: nothing below its forward voltage, then a resistor in series with that voltage
//
// A capacitor is a V whose voltage is the charge it holds right now, behind a small series
// resistance. Between two solutions capStep() works out how far that charge has moved.
//
// and two kinds of three-terminal ones:
//
//   Q  a bipolar transistor (NPN or PNP): a base-emitter diode, and a collector current of
//      gain times the base current until the transistor saturates
//   M  an N-channel MOSFET: no gate current, and a channel that follows the square-law model
//
// Pins that are joined without any resistance (a breadboard strip, a pin pushed into a
// breadboard hole, both GND pins of the board) are merged into one node first.
//
// A supply rail is a V that gives no more than a certain current: up to that limit it holds
// its voltage, beyond it the voltage falls to whatever the load leaves of it.
//
// PWM outputs switch far faster than anything we draw, so the circuit is solved once for
// every stretch of the PWM cycle, each with its own pins HIGH and LOW, and the results are
// blended by how long each stretch lasts (see blend).

(function (PG) {
'use strict';

const GMIN = 1e-9;          // tiny leak from every node to ground keeps the matrix solvable
const WIRE_R = 0.01;
const SIGNAL_R = 1000;      // series resistors up to this value still pass a data signal
const CAP_ESR = 0.05;       // what a capacitor loses inside, in ohms

class UnionFind {
  constructor() { this.parent = new Map(); }
  find(k) {
    const parent = this.parent;
    let r = parent.get(k);
    if (r === undefined) { parent.set(k, k); return k; }
    while (r !== parent.get(r)) r = parent.get(r);
    // path compression
    let c = k;
    while (c !== r) { const n = parent.get(c); parent.set(c, r); c = n; }
    return r;
  }
  union(a, b) {
    const ra = this.find(a), rb = this.find(b);
    if (ra !== rb) this.parent.set(ra, rb);
  }
  clone() { const u = new UnionFind(); u.parent = new Map(this.parent); return u; }
}

// Solves G x = b in place by Gaussian elimination with partial pivoting.
function solveLinear(G, b, n) {
  for (let col = 0; col < n; col++) {
    let piv = col, best = Math.abs(G[col * n + col]);
    for (let r = col + 1; r < n; r++) {
      const v = Math.abs(G[r * n + col]);
      if (v > best) { best = v; piv = r; }
    }
    if (best < 1e-18) continue;
    if (piv !== col) {
      for (let c = col; c < n; c++) { const t = G[col * n + c]; G[col * n + c] = G[piv * n + c]; G[piv * n + c] = t; }
      const t = b[col]; b[col] = b[piv]; b[piv] = t;
    }
    const d = G[col * n + col];
    for (let r = col + 1; r < n; r++) {
      const f = G[r * n + col] / d;
      if (f === 0) continue;
      for (let c = col; c < n; c++) G[r * n + c] -= f * G[col * n + c];
      b[r] -= f * b[col];
    }
  }
  for (let r = n - 1; r >= 0; r--) {
    let s = b[r];
    for (let c = r + 1; c < n; c++) s -= G[r * n + c] * b[c];
    const d = G[r * n + r];
    b[r] = Math.abs(d) < 1e-18 ? 0 : s / d;
  }
  return b;
}

// exp(M) of a small dense n by n matrix, by scaling and squaring. Null when M is not finite.
function expm(M, n) {
  let norm = 0;
  for (let r = 0; r < n; r++) {
    let sum = 0;
    for (let c = 0; c < n; c++) sum += Math.abs(M[r * n + c]);
    if (sum > norm) norm = sum;
  }
  if (!Number.isFinite(norm)) return null;
  const mul = (A, B) => {
    const C = new Float64Array(n * n);
    for (let r = 0; r < n; r++) {
      for (let k = 0; k < n; k++) {
        const a = A[r * n + k];
        if (a === 0) continue;
        for (let c = 0; c < n; c++) C[r * n + c] += a * B[k * n + c];
      }
    }
    return C;
  };
  const halvings = norm > 0.25 ? Math.min(80, Math.ceil(Math.log2(norm / 0.25))) : 0;
  const A = M.map((x) => x * Math.pow(2, -halvings));
  // with a norm of a quarter at most, twelve terms of the series are exact to the last bit
  let E = new Float64Array(n * n), term = new Float64Array(n * n);
  for (let i = 0; i < n; i++) { E[i * n + i] = 1; term[i * n + i] = 1; }
  for (let k = 1; k <= 12; k++) {
    term = mul(term, A);
    for (let i = 0; i < n * n; i++) { term[i] /= k; E[i] += term[i]; }
  }
  for (let i = 0; i < halvings; i++) E = mul(E, E);
  return E;
}

const clamp01 = (x) => Math.max(0, Math.min(1, x));
// the elements whose state the solver has to find: diodes, transistors, supplies with a limit
const hasState = (e) => e.t === 'D' || e.t === 'Q' || e.t === 'M' || (e.t === 'V' && !!e.lim);

class Circuit {
  constructor() {
    this.reset();
  }

  reset() {
    this.uf = new UnionFind();        // zero-ohm joins
    this.sig = null;                  // signal nets (adds wires and small resistors)
    this.elements = [];
    this.nodeIndex = new Map();       // uf root -> matrix index, ground = -1
    this.n = 0;
    this.pwm = [];                    // V elements that are PWM, in order
    this.caps = [];                   // V elements that are capacitors, in order
    this.nonlinear = false;           // true with a diode or transistor in the circuit
    this.Vall = null;                 // solution with every PWM pin HIGH
    this.sols = new Map();            // the solutions so far, by which PWM pins are LOW in them
    this.mix = [];                    // the stretches of the PWM cycle: [{ sol, w }], the w add up to 1
    this.Vavg = null;
    this.floating = null;
    this.solved = false;
  }

  /* ---- building ---- */

  join(a, b) { this.uf.union(a, b); }

  // ref is anything the caller wants back when asking for currents
  // nosig: the resistor belongs to a sensor or load and must not count as a signal path
  addR(a, b, r, ref, nosig) {
    const e = { t: 'R', a, b, g: 1 / Math.max(r, 1e-6), r, ref, nosig: !!nosig };
    this.elements.push(e);
    return e;
  }
  addWire(a, b, ref) {
    const e = { t: 'R', a, b, g: 1 / WIRE_R, r: WIRE_R, ref, wire: true };
    this.elements.push(e);
    return e;
  }
  addV(a, b, v, r, ref, pwm) {
    const e = { t: 'V', a, b, v, g: 1 / Math.max(r, 1e-6), r, ref, pwm: pwm || null };
    this.elements.push(e);
    return e;
  }
  // A voltage source that follows the PWM of a GPIO: v behind r while that pin is in the HIGH
  // part of its cycle, and low.v behind low.r in the LOW part (low.r Infinity: let go).
  // follow: { part, gpio } of the pin. Without PWM on that pin it is a plain source.
  addVFollow(a, b, v, r, ref, follow, low) {
    const e = this.addV(a, b, v, r, ref, null);
    e.follow = { part: follow.part, gpio: follow.gpio, v: low.v, g: Number.isFinite(low.r) ? 1 / Math.max(low.r, 1e-6) : 0 };
    e.leader = null;
    return e;
  }

  // A supply rail: v behind r, and never more than `limit` amperes out of a.
  addSupply(a, b, v, r, limit, ref) {
    const e = this.addV(a, b, v, r, ref, null);
    e.lim = limit;
    return e;
  }

  // A capacitor of `farads` that holds `volts` right now, a positive towards b.
  addC(a, b, farads, volts, ref) {
    const e = this.addV(a, b, volts, CAP_ESR, ref);
    e.cap = farads;
    return e;
  }
  addD(a, k, vf, rs, ref) {
    const e = { t: 'D', a, b: k, vf, g: 1 / rs, rs, ref };
    this.elements.push(e);
    return e;
  }
  // A bipolar transistor. o: { pnp, beta, vbe, rbe, vsat, rsat }. For the solver, a and b are
  // base and emitter; c is the collector.
  addQ(b, c, e, o, ref) {
    const el = { t: 'Q', a: b, b: e, c, pol: o.pnp ? -1 : 1, beta: o.beta, vf: o.vbe, g: 1 / o.rbe, vsat: o.vsat, gsat: 1 / o.rsat, ref };
    this.elements.push(el);
    return el;
  }
  // An N-channel MOSFET. o: { vth, k } with k in A/V². a and b are drain and source; c is the gate.
  addM(g, d, s, o, ref) {
    const el = { t: 'M', a: d, b: s, c: g, vth: o.vth, k: o.k, ref };
    this.elements.push(el);
    return el;
  }

  // Call once after all joins and elements are added. groundKeys are the pins that are 0 V:
  // the GND of every board. They are one reference without being one net, so the solver
  // can still tell whether a wire joins two grounds.
  finish(groundKeys) {
    const uf = this.uf;
    this.nodeIndex = new Map();
    for (const key of [].concat(groundKeys)) this.nodeIndex.set(uf.find(key), -1);
    let n = 0;
    const idx = (key) => {
      const root = uf.find(key);
      let i = this.nodeIndex.get(root);
      if (i === undefined) { i = n++; this.nodeIndex.set(root, i); }
      return i;
    };
    for (const e of this.elements) { e.na = idx(e.a); e.nb = idx(e.b); if (e.c !== undefined) e.nc = idx(e.c); }
    this.n = n;
    this.pwm = this.elements.filter((e) => e.t === 'V' && e.pwm);
    this.pwm.forEach((e, i) => { e.pi = i; });
    // a source that follows the PWM of a pin switches with it, in the same half of the cycle
    for (const e of this.elements) {
      if (e.t === 'V' && e.follow) e.leader = this.pwm.find((p) => p.pwm.part === e.follow.part && p.pwm.gpio === e.follow.gpio) || null;
    }
    this.caps = this.elements.filter((e) => e.cap);
    this.nonlinear = this.elements.some(hasState);

    // signal nets: everything a logic signal passes through unchanged
    const sig = uf.clone();
    for (const e of this.elements) {
      if (e.t === 'R' && e.r <= SIGNAL_R && !e.nosig) sig.union(e.a, e.b);
    }
    this.sig = sig;
  }

  /* ---- solving ---- */

  // The drain current of a MOSFET for given voltages, and how it changes with them.
  channel(e, vgs, vds) {
    const vov = vgs - e.vth;
    if (vov <= 0 || vds <= 0) return { id: 0, gm: 0, gds: vov > 0 ? e.k * vov : 0 };
    if (vds < vov) return { id: e.k * (vov * vds - (vds * vds) / 2), gm: e.k * vds, gds: e.k * (vov - vds) };
    return { id: (e.k / 2) * vov * vov, gm: e.k * vov, gds: 0 };
  }

  // The conductance matrix and the right-hand side for one setting of the diodes and
  // transistors (see solveVariant for what a state is).
  assemble(low, states) {
    const n = this.n;
    const G = new Float64Array(n * n);
    const b = new Float64Array(n);
    for (let i = 0; i < n; i++) G[i * n + i] = GMIN;
    const stampG = (a, c, g) => {
      if (a >= 0) G[a * n + a] += g;
      if (c >= 0) G[c * n + c] += g;
      if (a >= 0 && c >= 0) { G[a * n + c] -= g; G[c * n + a] -= g; }
    };
    const stampI = (a, c, i) => { if (a >= 0) b[a] += i; if (c >= 0) b[c] -= i; };
    // a current g * (V[p] - V[q]) that flows from node `from` to node `to`
    const stampVC = (from, to, p, q, g) => {
      if (from >= 0) { if (p >= 0) G[from * n + p] += g; if (q >= 0) G[from * n + q] -= g; }
      if (to >= 0) { if (p >= 0) G[to * n + p] -= g; if (q >= 0) G[to * n + q] += g; }
    };
    let si = 0;
    for (const e of this.elements) {
      if (e.t === 'R') stampG(e.na, e.nb, e.g);
      else if (e.t === 'V') {
        // a supply at its limit gives that current and no more, whatever the voltage
        if (e.lim && states[si++]) { stampI(e.na, e.nb, e.lim); continue; }
        const lo = !!low && (low.has(e) || (!!e.leader && low.has(e.leader)));
        const v = !lo ? e.v : e.follow ? e.follow.v : 0;
        const g = lo && e.follow ? e.follow.g : e.g;
        stampG(e.na, e.nb, g);
        stampI(e.na, e.nb, g * v);
      } else if (e.t === 'D') {
        if (states[si]) { stampG(e.na, e.nb, e.g); stampI(e.na, e.nb, e.g * e.vf); }
        si++;
      } else if (e.t === 'Q') {
        const st = states[si++];
        if (st) {
          // base to emitter: a diode
          stampG(e.na, e.nb, e.g); stampI(e.na, e.nb, e.g * e.vf * e.pol);
          if (st === 1) {
            // collector to emitter: gain times the base current
            const bg = e.beta * e.g;
            stampVC(e.nc, e.nb, e.na, e.nb, bg); stampI(e.nc, e.nb, bg * e.vf * e.pol);
          } else if (st === 2) {
            stampG(e.nc, e.nb, e.gsat); stampI(e.nc, e.nb, e.gsat * e.vsat * e.pol);
          }
        }
      } else {
        // the channel, linearised around the voltages of the last round
        const st = states[si++];
        const ch = this.channel(e, st.vgs, st.vds);
        const ieq = ch.id - ch.gm * st.vgs - ch.gds * st.vds;
        stampVC(e.na, e.nb, e.nc, e.nb, ch.gm);
        stampG(e.na, e.nb, ch.gds + GMIN);
        stampI(e.nb, e.na, ieq);
      }
    }
    return { G, b };
  }

  // low: the PWM pins that are in the LOW part of their cycle, as a Set, or null for none
  solveVariant(low) {
    const n = this.n;
    // diodes, transistors and supplies each have a state that the loop below settles:
    //   V  false | true           a supply: at its current limit or not
    //   D  false | true           conducting or not
    //   Q  0 off, 1 active, 2 saturated, 3 base conducts but the collector has nothing to give
    //   M  { vgs, vds }           the voltages its channel was last worked out for
    const nl = this.elements.filter(hasState);
    const states = nl.map((e) => (e.t === 'D' || e.t === 'V' ? false : e.t === 'Q' ? 0 : { vgs: 0, vds: 0 }));
    const hasFet = nl.some((e) => e.t === 'M');
    const at = (V, i) => (i >= 0 ? V[i] : 0);
    let V = new Float64Array(n);
    for (let iter = 0; iter < (hasFet ? 60 : 32); iter++) {
      const { G, b } = this.assemble(low, states);
      V = solveLinear(G, b, n);
      // re-check every diode and transistor against the new voltages
      let changed = false;
      nl.forEach((e, i) => {
        if (e.t === 'V') {
          // limited while the load would take more than the limit at the full voltage
          const want = e.v - (at(V, e.na) - at(V, e.nb)) > e.lim / e.g;
          if (want !== states[i]) { states[i] = want; changed = true; }
        } else if (e.t === 'D') {
          const vd = at(V, e.na) - at(V, e.nb);
          const want = states[i] ? (vd - e.vf) * e.g > 0 : vd > e.vf;
          if (want !== states[i]) { states[i] = want; changed = true; }
        } else if (e.t === 'Q') {
          const st = states[i];
          const vbe = (at(V, e.na) - at(V, e.nb)) * e.pol, vce = (at(V, e.nc) - at(V, e.nb)) * e.pol;
          const on = st ? (vbe - e.vf) * e.g > 0 : vbe > e.vf;
          let next = 0;
          if (on) {
            if (st === 1) next = vce < e.vsat ? 2 : 1;
            else if (st === 2) {
              const ice = (vce - e.vsat) * e.gsat;
              next = ice < 0 ? 3 : ice > e.beta * (vbe - e.vf) * e.g ? 1 : 2;
            } else next = vce > e.vsat ? 1 : 3;
          }
          if (next !== st) { states[i] = next; changed = true; }
        } else {
          const st = states[i];
          const vgs = at(V, e.nc) - at(V, e.nb), vds = Math.max(0, at(V, e.na) - at(V, e.nb));
          if (Math.abs(vgs - st.vgs) > 1e-5 || Math.abs(vds - st.vds) > 1e-5) changed = true;
          states[i] = { vgs, vds };
        }
      });
      if (!changed) break;
    }
    return { V, states };
  }

  // The solution with the PWM pins of `low` (a list of their elements) in the LOW part of
  // their cycle. Worked out when it is first asked for and kept until the next solve().
  sol(low) {
    const key = low.map((p) => p.pi).sort((a, b) => a - b).join(',');
    let s = this.sols.get(key);
    if (!s) {
      const set = low.length ? new Set(low) : null;
      s = this.solveVariant(set);
      s.low = set;
      this.sols.set(key, s);
    }
    return s;
  }

  solve() {
    this.sols = new Map();
    this.ohms = new Map();
    this.all = this.sol([]);
    this.Vall = this.all.V;
    this.blend();
    this.findFloating();
    this.solved = true;
  }

  // Which pins are LOW for which share of the time, and the average that makes. Call it
  // alone when only a duty cycle changed.
  //
  // The PWM timers of a chip start their cycles together, so pins at the same frequency
  // go HIGH at the same moment and LOW one after the other, the shortest duty first: two
  // pins at 50 % are both on for half of the time and both off for the other half.
  // Pins at different frequencies slide past each other, so every combination comes up,
  // for as long as the two shares multiply to.
  blend() {
    const n = this.n;
    const groups = new Map();
    for (const p of this.pwm) {
      if (!groups.has(p.pwm.freq)) groups.set(p.pwm.freq, []);
      groups.get(p.pwm.freq).push(p);
    }
    let lists = [...groups.values()];
    // more combinations than are worth solving: then all of them count as one group
    if (lists.reduce((count, g) => count * (g.length + 1), 1) > 48) lists = [this.pwm.slice()];
    let mix = [{ low: [], w: 1 }];
    for (const g of lists) {
      const order = g.slice().sort((a, b) => clamp01(a.pwm.duty) - clamp01(b.pwm.duty));
      const parts = [];
      let at = 0;
      order.forEach((p, k) => {
        const d = clamp01(p.pwm.duty);
        if (d > at) { parts.push({ low: order.slice(0, k), w: d - at }); at = d; }
      });
      if (at < 1) parts.push({ low: order, w: 1 - at });
      const next = [];
      for (const m of mix) for (const q of parts) next.push({ low: m.low.concat(q.low), w: m.w * q.w });
      mix = next;
    }
    this.mix = mix.map((m) => ({ sol: this.sol(m.low), w: m.w }));
    const avg = new Float64Array(n);
    for (const m of this.mix) {
      const V = m.sol.V;
      for (let i = 0; i < n; i++) avg[i] += m.w * V[i];
    }
    this.Vavg = avg;
  }

  findFloating() {
    // A node floats when no path of real conductance leads to ground or to a source.
    const n = this.n;
    const adj = Array.from({ length: n + 1 }, () => []);   // index n = ground
    const ix = (i) => (i < 0 ? n : i);
    const link = (p, q) => { adj[ix(p)].push(ix(q)); adj[ix(q)].push(ix(p)); };
    let si = 0;
    for (const e of this.elements) {
      if (e.t === 'Q') {
        const st = this.all.states[si++];
        if (st) link(e.na, e.nb);
        if (st === 1 || st === 2) link(e.nc, e.nb);
        continue;
      }
      if (e.t === 'M') {
        const st = this.all.states[si++];
        if (st.vgs > e.vth) link(e.na, e.nb);
        continue;
      }
      let conducts = true;
      if (e.t === 'V' && e.lim) si++;
      else if (e.t === 'D') conducts = this.all.states[si++];
      else if (e.t === 'R') conducts = e.g >= 1e-7;
      if (conducts) link(e.na, e.nb);
    }
    const seen = new Uint8Array(n + 1);
    const stack = [n];
    seen[n] = 1;
    while (stack.length) {
      const k = stack.pop();
      for (const m of adj[k]) if (!seen[m]) { seen[m] = 1; stack.push(m); }
    }
    this.floating = seen;   // floating when seen[i] === 0
  }

  /* ---- capacitors ---- */

  // A solution holds for one moment. With every source as it is, the charge of the
  // capacitors moves on from there, and because the rest of the circuit is (piece by piece)
  // linear, it does so along exponential curves that can be worked out exactly:
  //
  //   C dV/dt = i0 + J (V - V0)
  //
  // i0 are the currents into the capacitors now, J says how those currents answer to the
  // voltage of each capacitor. A PWM pin counts with its average, like everywhere else.

  // The largest change of any capacitor voltage that h seconds at the present currents
  // would bring. Costs next to nothing; 0 means the circuit is at rest.
  capDrift(h) {
    let most = 0;
    for (const e of this.caps) most = Math.max(most, Math.abs(this.current(e).avg) * h / e.cap);
    return most;
  }

  // J[k][j]: amperes more into capacitor k per volt more on capacitor j, with every diode
  // and transistor in the state the solution left it in.
  capJacobian() {
    const caps = this.caps, m = caps.length, n = this.n;
    const J = new Float64Array(m * m);
    const add = (sol, weight) => {
      const { G } = this.assemble(sol.low, sol.states);
      for (let j = 0; j < m; j++) {
        const b = new Float64Array(n);
        if (caps[j].na >= 0) b[caps[j].na] += caps[j].g;
        if (caps[j].nb >= 0) b[caps[j].nb] -= caps[j].g;
        const V = solveLinear(G.slice(), b, n);
        for (let k = 0; k < m; k++) {
          const c = caps[k];
          J[k * m + j] += weight * (this.vAt(V, c.na) - this.vAt(V, c.nb) - (k === j ? 1 : 0)) * c.g;
        }
      }
    };
    for (const m of this.mix) add(m.sol, m.w);
    return J;
  }

  // Where the capacitors are h seconds from now. Returns { dt, dv }: dv[k] is the change of
  // capacitor k after dt seconds. dt is h, or less when a voltage would move by more than
  // `limit` volts in a circuit with diodes or transistors: their states hold for a stretch
  // of the curve only, so the caller solves again and takes the rest in a further step.
  capStep(h, limit = Infinity) {
    const caps = this.caps, m = caps.length;
    if (!m || !(h > 0)) return null;
    if (!this.nonlinear) limit = Infinity;
    const J = this.capJacobian();
    // In the coordinates u = sqrt(C) V the matrix of a passive circuit is symmetric, which
    // keeps the squaring in expm() honest when the capacitors differ by orders of magnitude.
    const root = caps.map((e) => Math.sqrt(e.cap));
    const size = m + 1;
    const A = new Float64Array(size * size);
    for (let k = 0; k < m; k++) {
      for (let j = 0; j < m; j++) A[k * size + j] = J[k * m + j] / (root[k] * root[j]);
      A[k * size + m] = this.current(caps[k]).avg / root[k];
    }
    // exp of [[A, r], [0, 0]] * dt carries the answer in its last column
    const dv = new Float64Array(m);
    let dt = h;
    for (let tries = 0; ; tries++) {
      const E = expm(A.map((x) => x * dt), size);
      let most = 0;
      for (let k = 0; k < m; k++) {
        dv[k] = E ? E[k * size + m] / root[k] : NaN;
        if (!Number.isFinite(dv[k])) return null;
        most = Math.max(most, Math.abs(dv[k]));
      }
      if (most <= limit || tries >= 12) return { dt, dv };
      dt *= Math.max(1e-3, (0.8 * limit) / most);
    }
  }

  /* ---- queries ---- */

  node(key) {
    const i = this.nodeIndex.get(this.uf.find(key));
    return i === undefined ? null : i;
  }

  vAt(V, i) { return i < 0 ? 0 : V[i]; }

  // The resistance of everything that holds a node where it is, as an input that takes a
  // sip of current from it sees it: 100 ohms behind a pin that drives it, half a megohm in
  // the middle of a divider of two 1 M resistors. Diodes and transistors count as they
  // are in the solution of this moment.
  resistanceAt(key) {
    const a = this.node(key);
    if (a === null || a < 0 || !this.solved) return 0;
    let r = this.ohms.get(a);
    if (r === undefined) {
      const sol = this.mix[0].sol;
      const { G } = this.assemble(sol.low, sol.states);
      const b = new Float64Array(this.n);
      b[a] = 1;
      const V = solveLinear(G.slice(), b, this.n);
      r = V && Number.isFinite(V[a]) ? Math.max(0, V[a]) : 0;
      this.ohms.set(a, r);
    }
    return r;
  }

  // Average voltage at a pin, or null when the pin is not part of any circuit.
  voltage(key) {
    const i = this.node(key);
    if (i === null) return null;
    return this.vAt(this.Vavg, i);
  }

  // The voltage at a pin while every PWM pin is in the HIGH part of its cycle.
  onVoltage(key) {
    const i = this.node(key);
    return i === null ? null : this.vAt(this.Vall, i);
  }

  peakVoltage(key) {
    const i = this.node(key);
    if (i === null) return null;
    let v = -Infinity;
    for (const m of this.mix) v = Math.max(v, this.vAt(m.sol.V, i));
    return v;
  }

  // The lowest voltage at a pin in any stretch of the PWM cycle.
  minVoltage(key) {
    const i = this.node(key);
    if (i === null) return null;
    let v = Infinity;
    for (const m of this.mix) v = Math.min(v, this.vAt(m.sol.V, i));
    return v;
  }

  isFloating(key) {
    const i = this.node(key);
    if (i === null) return true;
    return i >= 0 && this.floating[i] === 0;
  }

  // Voltage right now, taking the phase of every PWM pin into account. t in microseconds.
  instantVoltage(key, t) {
    const i = this.node(key);
    if (i === null) return null;
    if (i < 0) return 0;
    if (!this.pwm.length) return this.Vall[i];
    const low = this.pwm.filter((e) => {
      const phase = (t * e.pwm.freq) / 1e6;
      return phase - Math.floor(phase) >= e.pwm.duty;
    });
    return this.sol(low).V[i];
  }

  // Current through an element for one solution, flowing from a to b. low: the PWM pins
  // that are LOW in that solution (sol.low).
  currentIn(e, sol, low, which) {
    const va = this.vAt(sol.V, e.na), vb = this.vAt(sol.V, e.nb);
    if (e.t === 'R') return (va - vb) * e.g;
    if (e.t === 'V') {
      // negative = source delivers current into a
      if (e.lim && sol.states[this.stateIndex(e)]) return -e.lim;
      if (low && e.leader && low.has(e.leader)) return (va - vb - e.follow.v) * e.follow.g;
      return (va - vb - (low && low.has(e) ? 0 : e.v)) * e.g;
    }
    const st = sol.states[this.stateIndex(e)];
    if (e.t === 'D') return st ? (va - vb - e.vf) * e.g : 0;
    const vc = this.vAt(sol.V, e.nc);
    if (e.t === 'Q') {
      // which: 'b' the current into the base, otherwise the current into the collector
      const ib = st ? Math.max(0, ((va - vb) * e.pol - e.vf) * e.g) : 0;
      if (which === 'b') return ib * e.pol;
      return (st === 1 ? e.beta * ib : st === 2 ? Math.max(0, ((vc - vb) * e.pol - e.vsat) * e.gsat) : 0) * e.pol;
    }
    // a MOSFET: the current into the drain
    return this.channel(e, vc - vb, va - vb).id;
  }

  stateIndex(e) {
    if (e.si === undefined) {
      let i = 0;
      for (const x of this.elements) if (hasState(x)) x.si = i++;
    }
    return e.si;
  }

  // { avg, peak } current through an element, from its a pin to its b pin. For a transistor
  // it is the current into the collector or drain, and with which = 'b' the one into the base.
  current(e, which) {
    let avg = 0, peak = 0;
    for (const m of this.mix) {
      const i = this.currentIn(e, m.sol, m.sol.low, which);
      avg += m.w * i;
      if (Math.abs(i) > Math.abs(peak)) peak = i;
    }
    return { avg, peak };
  }

  // The average of fn(solution, read, low) over the stretches of the PWM cycle, for values
  // that are not linear in the voltages, such as the heat in a transistor. vAt(key) inside
  // fn reads a voltage of that solution.
  mean(fn) {
    const read = (sol) => (key) => { const i = this.node(key); return i === null ? null : this.vAt(sol.V, i); };
    let avg = 0;
    for (const m of this.mix) avg += m.w * fn(m.sol, read(m.sol), m.sol.low);
    return avg;
  }

  // How strongly each PWM pin swings the voltage across (a, b). Used by the buzzer.
  swings(keyA, keyB) {
    const a = this.node(keyA), b = this.node(keyB);
    if (a === null || b === null) return [];
    const out = [];
    for (const p of this.pwm) {
      const V = this.sol([p]).V;
      const hi = this.vAt(this.Vall, a) - this.vAt(this.Vall, b);
      const lo = this.vAt(V, a) - this.vAt(V, b);
      out.push({ pwm: p.pwm, ref: p.ref, swing: hi - lo });
    }
    return out;
  }

  sameSignal(keyA, keyB) { return this.sig.find(keyA) === this.sig.find(keyB); }
  signalNet(key) { return this.sig.find(key); }
}

PG.circuit = { Circuit };
})(globalThis.PG = globalThis.PG || {});

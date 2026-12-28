// scope.js
// The two views of time in the console: the Scope draws what the pins did, the Plotter
// draws the numbers the sketch printed. Both read the recorder in trace.js and paint on
// a canvas. Colours come from the style sheet, so the light and dark themes just work.

(function (PG) {
'use strict';

const VDD = 3.3;
const DIVS = 10;
// time per division, in microseconds
const TIMEBASES = [100, 200, 500, 1000, 2000, 5000, 10000, 20000, 50000, 100000, 200000, 500000, 1000000];
const SERIES_VARS = ['--series-1', '--series-2', '--series-3', '--series-4', '--series-5', '--series-6', '--series-7', '--series-8'];

// trailing zeros go only behind a decimal point: 1.50 -> 1.5, but 100 stays 100
const trim = (t) => (t.includes('.') ? t.replace(/0+$/, '').replace(/\.$/, '') : t);

function fmtTime(us) {
  const a = Math.abs(us);
  if (a >= 1e6) return trim((us / 1e6).toFixed(a >= 1e7 ? 1 : 2)) + ' s';
  if (a >= 1000) return trim((us / 1000).toFixed(a >= 1e5 ? 0 : a >= 1e4 ? 1 : 2)) + ' ms';
  return Math.round(us) + ' µs';
}

function fmtHz(hz) {
  if (hz >= 1e6) return trim((hz / 1e6).toFixed(2)) + ' MHz';
  if (hz >= 1000) return trim((hz / 1000).toFixed(2)) + ' kHz';
  return trim(hz >= 100 ? hz.toFixed(0) : hz >= 10 ? hz.toFixed(1) : hz.toFixed(2)) + ' Hz';
}

function fmtNum(v) {
  const a = Math.abs(v);
  if (a >= 100000) return v.toExponential(2);
  if (Number.isInteger(v)) return String(v);
  return trim(v.toFixed(a >= 100 ? 1 : a >= 1 ? 2 : 3));
}

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
}

// Shared canvas handling: size, pixel ratio, theme colours, pointer position.
class Surface {
  constructor(body) {
    this.body = body;
    this.canvas = el('canvas', 'viz-canvas');
    this.canvas.tabIndex = 0;
    this.tip = el('div', 'viz-tip');
    this.tip.hidden = true;
    this.empty = el('p', 'viz-empty');
    body.append(this.canvas, this.tip, this.empty);
    this.g = this.canvas.getContext('2d');
    this.w = 0; this.h = 0;
    this.colors = null;
    this.colorAge = 0;
    this.mouse = null;          // { x, y } in CSS pixels, or null
    this.canvas.addEventListener('pointermove', (e) => {
      const r = this.canvas.getBoundingClientRect();
      this.mouse = { x: e.clientX - r.left, y: e.clientY - r.top };
    });
    this.canvas.addEventListener('pointerleave', () => { this.mouse = null; });
    this.canvas.addEventListener('blur', () => { this.mouse = null; });
  }

  // Makes the canvas match its box. Returns false while the pane is hidden.
  fit() {
    const w = this.body.clientWidth, h = this.body.clientHeight;
    if (w < 40 || h < 30) return false;
    const dpr = window.devicePixelRatio || 1;
    if (w !== this.w || h !== this.h || dpr !== this.dpr) {
      this.w = w; this.h = h; this.dpr = dpr;
      this.canvas.width = Math.round(w * dpr);
      this.canvas.height = Math.round(h * dpr);
    }
    this.g.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.g.clearRect(0, 0, w, h);
    return true;
  }

  theme() {
    if (this.colors && this.colorAge++ < 30) return this.colors;
    const cs = getComputedStyle(this.body);
    const v = (name) => cs.getPropertyValue(name).trim();
    this.colors = {
      surface: v('--raised'), ink: v('--ink'), ink2: v('--ink-2'), ink3: v('--ink-3'), line: v('--line'),
      series: SERIES_VARS.map(v),
      mono: `11px ${v('--mono')}`, sans: `12px ${v('--sans')}`,
    };
    this.colorAge = 0;
    return this.colors;
  }

  showEmpty(text) {
    this.empty.hidden = !text;
    if (text && this.empty.textContent !== text) this.empty.textContent = text;
    this.canvas.style.visibility = text ? 'hidden' : '';
    if (text) this.tip.hidden = true;
  }

  // rows: [{ color, value, label }]; values lead, names follow
  showTip(x, y, title, rows) {
    const tip = this.tip;
    tip.textContent = '';
    if (title) tip.append(el('div', 'viz-tip-title', title));
    for (const r of rows) {
      const row = el('div', 'viz-tip-row');
      const key = el('i');
      key.style.background = r.color;
      row.append(key, el('b', '', r.value), el('span', '', r.label));
      tip.append(row);
    }
    tip.hidden = false;
    const tw = tip.offsetWidth, th = tip.offsetHeight;
    let left = x + 14;
    if (left + tw > this.w - 4) left = x - tw - 14;
    tip.style.left = Math.max(4, left) + 'px';
    tip.style.top = Math.max(4, Math.min(this.h - th - 4, y - th / 2)) + 'px';
  }
}

/* ------------------------------------------------------------------ */
/* Scope                                                              */
/* ------------------------------------------------------------------ */

const GUTTER_L = 66, GUTTER_R = 124, AXIS_H = 22;

class Scope {
  // pinName(gpio) gives the label printed on the board, for example "D4".
  constructor(root, { pinName, gpios }) {
    this.pinName = pinName;
    this.gpios = gpios;
    this.base = 11;               // index into TIMEBASES: 500 ms per division
    this.hold = false;
    this.holdEnd = 0;
    this.hidden = new Set();      // pins the user switched off
    this.end = 0;
    this.cursorT = null;

    const bar = el('div', 'viz-bar');
    const lab = el('label', 'viz-field');
    lab.append(el('span', '', 'Time'));
    this.selBase = el('select');
    this.selBase.setAttribute('aria-label', 'Time per division');
    TIMEBASES.forEach((us, i) => { const o = el('option', '', fmtTime(us) + ' / div'); o.value = String(i); this.selBase.append(o); });
    this.selBase.value = String(this.base);
    lab.append(this.selBase);

    this.btnHold = el('button', 'btn small toggle', 'Hold');
    this.btnHold.type = 'button';
    this.btnHold.title = 'Freeze the picture. While held, drag to look back in time.';
    this.btnHold.setAttribute('aria-pressed', 'false');

    const lab2 = el('label', 'viz-field');
    lab2.append(el('span', '', 'Pins'));
    this.selPin = el('select');
    this.selPin.setAttribute('aria-label', 'Show or hide a pin');
    lab2.append(this.selPin);

    this.read = el('span', 'viz-read');
    bar.append(lab, this.btnHold, lab2, el('span', 'grow'), this.read);

    const body = el('div', 'viz-body');
    root.append(bar, body);
    this.surf = new Surface(body);
    this.surf.canvas.setAttribute('role', 'img');
    this.surf.canvas.setAttribute('aria-label', 'Voltage over time on the pins the sketch uses');

    this.selBase.addEventListener('change', () => { this.base = Number(this.selBase.value); });
    this.btnHold.addEventListener('click', () => this.setHold(!this.hold));
    this.selPin.addEventListener('change', () => {
      const n = Number(this.selPin.value);
      this.selPin.value = '';
      if (Number.isFinite(n) && this.onToggle) this.onToggle(n);
    });

    const c = this.surf.canvas;
    c.addEventListener('wheel', (e) => {
      e.preventDefault();
      const next = Math.max(0, Math.min(TIMEBASES.length - 1, this.base + (e.deltaY > 0 ? 1 : -1)));
      if (this.hold && this.plotW) {
        // a held picture zooms around the point under the mouse, so an edge stays in view
        const frac = Math.max(0, Math.min(1, (e.clientX - c.getBoundingClientRect().left - GUTTER_L) / this.plotW));
        const at = this.end - TIMEBASES[this.base] * DIVS * (1 - frac);
        this.holdEnd = Math.max(0, Math.min(this.latest, at + TIMEBASES[next] * DIVS * (1 - frac)));
      }
      this.base = next;
      this.selBase.value = String(this.base);
    }, { passive: false });
    c.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      const startX = e.clientX, startEnd = this.end;
      let moved = false;
      const move = (ev) => {
        const dx = ev.clientX - startX;
        if (!moved && Math.abs(dx) < 4) return;
        moved = true;
        if (!this.hold) this.setHold(true);
        this.holdEnd = Math.max(0, Math.min(this.latest, startEnd - dx * this.usPerPx));
      };
      const up = () => { c.removeEventListener('pointermove', move); c.removeEventListener('pointerup', up); c.removeEventListener('pointercancel', up); };
      c.setPointerCapture(e.pointerId);
      c.addEventListener('pointermove', move);
      c.addEventListener('pointerup', up);
      c.addEventListener('pointercancel', up);
    });
    // the same read-out from the keyboard: arrows move the cursor line
    c.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault();
      e.stopPropagation();
      const step = (this.plotW || 100) / 100 * (e.key === 'ArrowLeft' ? -1 : 1);
      const x = this.surf.mouse ? this.surf.mouse.x : GUTTER_L + (this.plotW || 100);
      this.surf.mouse = { x: Math.max(GUTTER_L, Math.min(GUTTER_L + (this.plotW || 100), x + step)), y: 20, keys: true };
    });
    this.usPerPx = 1;
    this.latest = 0;
  }

  setHold(on) {
    this.hold = on;
    this.holdEnd = this.end;
    this.btnHold.setAttribute('aria-pressed', String(on));
  }

  // The pins to draw, in board order: what the sketch uses plus what the user added.
  channels(trace) {
    const list = [...trace.pins.keys()].filter((n) => !this.hidden.has(n)).sort((a, b) => a - b);
    return list.slice(0, 8);
  }

  syncPinMenu(trace) {
    const key = trace.version + '|' + [...this.hidden].join(',') + '|' + [...trace.extra].join(',');
    if (key === this.menuKey) return;
    this.menuKey = key;
    const sel = this.selPin;
    sel.textContent = '';
    const first = el('option', '', 'Show or hide…');
    first.value = '';
    sel.append(first);
    for (const n of this.gpios) {
      const shown = trace.pins.has(n) && !this.hidden.has(n);
      const o = el('option', '', `${shown ? '✓ ' : '   '}GPIO${n}  ${this.pinName(n)}`);
      o.value = String(n);
      sel.append(o);
    }
    sel.value = '';
  }

  describe(st) {
    if (!st.known) return '';
    if (st.pwm) return `${fmtHz(st.pwm.freq)} · ${Math.round(st.pwm.duty * 100)} %`;
    if (st.hz > 0) return `${fmtHz(st.hz)} · ${Math.round(st.high * 100)} %`;
    if (st.v === null) return 'floating';
    if (st.v >= 3.0) return 'HIGH';
    if (st.v <= 0.3) return 'LOW';
    return st.v.toFixed(2) + ' V';
  }

  draw(sim) {
    const trace = sim.trace;
    const s = this.surf;
    this.syncPinMenu(trace);
    const chans = this.channels(trace);
    if (!chans.length) {
      s.showEmpty(sim.state === 'stopped' && !trace.pins.size
        ? 'Press Compile. Every pin the sketch uses gets a line here, drawn over time.'
        : 'This sketch has not used a pin yet. Pick one under Pins to watch it anyway.');
      this.read.textContent = '';
      return;
    }
    s.showEmpty('');
    if (!s.fit()) return;
    const g = s.g, th = s.theme();
    const live = sim.rt && sim.state !== 'stopped' ? sim.rt.t : trace.now;
    this.latest = Math.max(trace.now, live);
    if (this.hold) this.end = Math.min(this.holdEnd, this.latest); else this.end = this.latest;
    const span = TIMEBASES[this.base] * DIVS;
    const t1 = this.end, t0 = t1 - span;
    const plotW = Math.max(40, s.w - GUTTER_L - GUTTER_R);
    this.plotW = plotW;
    const pxPerUs = plotW / span;
    this.usPerPx = 1 / pxPerUs;
    const X = (t) => GUTTER_L + (t - t0) * pxPerUs;
    const rowH = Math.max(24, Math.min(62, (s.h - AXIS_H - 6) / chans.length));
    const plotH = rowH * chans.length;

    // grid: one hairline per division
    g.lineWidth = 1;
    g.strokeStyle = th.line;
    g.beginPath();
    for (let i = 0; i <= DIVS; i++) {
      const x = Math.round(GUTTER_L + (plotW * i) / DIVS) + 0.5;
      g.moveTo(x, 4); g.lineTo(x, 4 + plotH);
    }
    g.stroke();
    g.font = th.mono;
    g.fillStyle = th.ink3;
    g.textBaseline = 'top';
    for (let i = 0; i <= DIVS; i += 2) {
      const x = GUTTER_L + (plotW * i) / DIVS;
      const dt = (i - DIVS) * TIMEBASES[this.base];
      g.textAlign = i === DIVS ? 'right' : i === 0 ? 'left' : 'center';
      g.fillText(i === DIVS ? (this.hold ? fmtTime(t1) : 'now') : '−' + fmtTime(-dt), x, 8 + plotH);
    }

    // cursor
    const m = s.mouse;
    let cursorT = null;
    if (m && m.x >= GUTTER_L && m.x <= GUTTER_L + plotW && (m.keys || m.y <= 4 + plotH)) {
      cursorT = t0 + (m.x - GUTTER_L) / pxPerUs;
      // snap to an edge close to the pointer, so a pulse can be measured exactly
      let best = 6 / pxPerUs;
      for (const n of chans) {
        const p = trace.pins.get(n);
        const i = p.indexAt(cursorT);
        for (const k of [i, i + 1]) {
          const e = p.s[k];
          if (e && k > 0 && Math.abs(e.t - cursorT) < best && e.t >= t0 && e.t <= t1) { best = Math.abs(e.t - cursorT); cursorT = e.t; }
        }
      }
    }

    const tipRows = [];
    chans.forEach((n, row) => {
      const p = trace.pins.get(n);
      const top = 4 + row * rowH;
      const yLow = top + rowH - 7, yHigh = top + 8;
      const Y = (v) => yLow - (Math.max(0, Math.min(VDD * 1.08, v)) / VDD) * (yLow - yHigh);
      const color = th.series[0];

      // row separator and labels
      g.strokeStyle = th.line;
      g.lineWidth = 1;
      g.beginPath();
      g.moveTo(0, Math.round(top + rowH) + 0.5); g.lineTo(s.w, Math.round(top + rowH) + 0.5);
      g.stroke();
      g.textBaseline = 'middle';
      g.textAlign = 'left';
      g.fillStyle = th.ink;
      g.font = th.mono.replace('11px', '600 12px');
      g.fillText('GPIO' + n, 8, top + rowH / 2 - (rowH > 34 ? 6 : 0));
      if (rowH > 34) {
        g.font = th.mono;
        g.fillStyle = th.ink3;
        g.fillText(this.pinName(n), 8, top + rowH / 2 + 8);
      }
      g.font = th.mono;
      g.fillStyle = th.ink2;
      g.fillText(this.describe(trace.stats(n, span, t1)), GUTTER_L + plotW + 10, top + rowH / 2);

      // the signal
      g.save();
      g.beginPath();
      g.rect(GUTTER_L, top, plotW, rowH);
      g.clip();
      const samples = p.s;
      let i = Math.max(0, p.indexAt(t0));
      let penY = null;
      const line = new Path2D(), band = new Path2D(), dash = new Path2D();
      for (; i < samples.length; i++) {
        const a = samples[i];
        if (a.t > t1) break;
        const from = Math.max(a.t, t0), to = Math.min(i + 1 < samples.length ? samples[i + 1].t : t1, t1);
        const x0 = X(from), x1 = X(to);
        if (a.floating) {
          const y = (yLow + yHigh) / 2;
          dash.moveTo(x0, y); dash.lineTo(x1, y);
          penY = null;
          continue;
        }
        if (a.freq) {
          const period = 1e6 / a.freq, pxPeriod = period * pxPerUs;
          const hi = Y(a.v), lo = Y(0);
          if (pxPeriod < 4) {
            // too fast to resolve at this zoom: a filled band, as on a real scope
            band.rect(x0, hi, Math.max(1, x1 - x0), lo - hi);
            line.moveTo(x0, hi); line.lineTo(x1, hi);
            line.moveTo(x0, lo); line.lineTo(x1, lo);
            penY = null;
            continue;
          }
          let k = Math.floor(from / period);
          const startHigh = from / period - k < a.duty;
          let y = startHigh ? hi : lo;
          if (penY === null) line.moveTo(x0, y); else { line.lineTo(x0, penY); line.lineTo(x0, y); }
          for (; k * period < to; k++) {
            const rise = k * period, fall = (k + a.duty) * period;
            if (rise > from && rise < to) { line.lineTo(X(rise), lo); line.lineTo(X(rise), hi); y = hi; }
            if (a.duty < 1 && fall > from && fall < to) { line.lineTo(X(fall), hi); line.lineTo(X(fall), lo); y = lo; }
          }
          line.lineTo(x1, y);
          penY = y;
          continue;
        }
        const y = Y(a.v);
        if (penY === null) line.moveTo(x0, y); else { line.lineTo(x0, penY); line.lineTo(x0, y); }
        line.lineTo(x1, y);
        penY = y;
      }
      g.globalAlpha = 0.14;
      g.fillStyle = color;
      g.fill(band);
      g.globalAlpha = 1;
      g.strokeStyle = color;
      g.lineWidth = 2;
      g.lineJoin = 'round';
      g.lineCap = 'round';
      g.stroke(line);
      g.strokeStyle = th.ink3;
      g.lineWidth = 1.5;
      g.setLineDash([6, 4]);
      g.stroke(dash);
      g.setLineDash([]);
      g.restore();

      if (cursorT !== null) {
        const idx = p.indexAt(cursorT);
        const a = idx >= 0 ? p.s[idx] : null;
        let value = '–';
        if (a) {
          if (a.floating) value = 'floating';
          else if (a.freq) value = `PWM ${fmtHz(a.freq)}, ${Math.round(a.duty * 100)} %`;
          else {
            const until = idx + 1 < p.s.length ? p.s[idx + 1].t : null;
            const level = a.v >= 3.0 ? 'HIGH' : a.v <= 0.3 ? 'LOW' : a.v.toFixed(2) + ' V';
            value = until !== null && idx > 0 ? `${level} for ${fmtTime(until - a.t)}` : level;
          }
        }
        tipRows.push({ color, value, label: 'GPIO' + n });
      }
    });

    if (cursorT !== null) {
      const x = Math.round(X(cursorT)) + 0.5;
      g.strokeStyle = th.ink2;
      g.lineWidth = 1;
      g.beginPath();
      g.moveTo(x, 4); g.lineTo(x, 4 + plotH);
      g.stroke();
      const ago = t1 - cursorT;
      const title = `${fmtTime(cursorT)} after boot` + (this.hold ? '' : ` · ${fmtTime(ago)} ago`);
      s.showTip(x, m.keys ? 4 + plotH / 2 : m.y, title, tipRows);
      this.read.textContent = '';
    } else {
      s.tip.hidden = true;
      this.read.textContent = this.hold ? 'Held. Drag to look back, scroll to zoom.' : 'Scroll to zoom, drag to look back.';
    }
  }
}

/* ------------------------------------------------------------------ */
/* Plotter                                                            */
/* ------------------------------------------------------------------ */

const WINDOWS = [[5, '5 s'], [10, '10 s'], [30, '30 s'], [60, '1 min'], [0, 'Everything']];

function niceStep(range, target) {
  const raw = range / Math.max(1, target);
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const n = raw / mag;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * mag;
}

class Plotter {
  constructor(root) {
    this.window = 30;
    this.off = new Set();         // labels the user switched off
    this.legendKey = '';

    const bar = el('div', 'viz-bar');
    const lab = el('label', 'viz-field');
    lab.append(el('span', '', 'Show the last'));
    this.selWin = el('select');
    this.selWin.setAttribute('aria-label', 'Time range');
    for (const [v, name] of WINDOWS) { const o = el('option', '', name); o.value = String(v); this.selWin.append(o); }
    this.selWin.value = '30';
    lab.append(this.selWin);
    this.legend = el('div', 'viz-legend');
    this.legend.setAttribute('role', 'group');
    this.legend.setAttribute('aria-label', 'Series. Select one to hide or show it.');
    bar.append(lab, this.legend);

    const body = el('div', 'viz-body');
    root.append(bar, body);
    this.surf = new Surface(body);
    this.surf.canvas.setAttribute('role', 'img');
    this.surf.canvas.setAttribute('aria-label', 'Line chart of the numbers the sketch printed. The Serial tab has the same numbers as text.');

    this.selWin.addEventListener('change', () => { this.window = Number(this.selWin.value); });
    this.legend.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      const label = b.dataset.label;
      if (this.off.has(label)) this.off.delete(label); else this.off.add(label);
      this.legendKey = '';
    });
    this.surf.canvas.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault();
      e.stopPropagation();
      const s = this.surf;
      const x = s.mouse ? s.mouse.x : s.w;
      s.mouse = { x: Math.max(0, Math.min(s.w, x + (e.key === 'ArrowLeft' ? -8 : 8))), y: s.h / 2, keys: true };
    });
  }

  syncLegend(list, th) {
    const key = list.map((s) => s.label + (this.off.has(s.label) ? '-' : '+')).join('|') + th.series[0];
    if (key !== this.legendKey) {
      this.legendKey = key;
      this.legend.textContent = '';
      this.valueEls = new Map();
      list.forEach((s, i) => {
        const b = el('button', 'viz-key');
        b.type = 'button';
        b.dataset.label = s.label;
        b.setAttribute('aria-pressed', String(!this.off.has(s.label)));
        b.title = this.off.has(s.label) ? 'Show this series' : 'Hide this series';
        const sw = el('i');
        sw.style.background = th.series[i];
        const val = el('b');
        this.valueEls.set(s.label, val);
        b.append(sw, el('span', '', s.label), val);
        this.legend.append(b);
      });
    }
    for (const s of list) {
      const v = this.valueEls.get(s.label);
      const text = s.pts.length ? fmtNum(s.pts[s.pts.length - 1].y) : '';
      if (v && v.textContent !== text) v.textContent = text;
    }
  }

  draw(sim) {
    const trace = sim.trace;
    const s = this.surf;
    const list = [...trace.series.values()];
    const th = s.theme();
    this.syncLegend(list, th);
    if (!list.length) {
      s.showEmpty('Nothing to plot yet. Print one line of numbers per measurement, for example Serial.println(value); or, for several lines, Serial.printf("temp:%.1f hum:%.1f\\n", t, h);');
      return;
    }
    s.showEmpty('');
    if (!s.fit()) return;
    const g = s.g;
    const now = Math.max(trace.now, sim.rt && sim.state !== 'stopped' ? sim.rt.t : 0);
    let t0 = Infinity;
    for (const x of list) if (x.pts.length) t0 = Math.min(t0, x.pts[0].t);
    if (this.window) t0 = Math.max(t0, now - this.window * 1e6);
    if (!(t0 < now)) t0 = now - 1e6;
    const shown = list.map((x, i) => ({ x, i })).filter((e) => !this.off.has(e.x.label));

    // value range over what is visible
    let lo = Infinity, hi = -Infinity;
    for (const { x } of shown) for (const p of x.pts) if (p.t >= t0) { if (p.y < lo) lo = p.y; if (p.y > hi) hi = p.y; }
    if (!(lo <= hi)) { lo = 0; hi = 1; }
    if (lo === hi) { const pad = Math.abs(lo) * 0.1 || 1; lo -= pad; hi += pad; }
    const step = niceStep(hi - lo, Math.max(2, Math.floor((s.h - 40) / 34)));
    lo = Math.floor(lo / step) * step;
    hi = Math.ceil(hi / step) * step;

    g.font = th.mono;
    const ticks = [];
    for (let v = lo; v <= hi + step / 2; v += step) ticks.push(Math.abs(v) < step / 1e6 ? 0 : v);
    const padL = Math.max(34, ...ticks.map((v) => g.measureText(fmtNum(v)).width + 14));
    const padR = 16, padT = 10, padB = 22;
    const pw = s.w - padL - padR, ph = s.h - padT - padB;
    if (pw < 30 || ph < 20) return;
    const X = (t) => padL + ((t - t0) / (now - t0)) * pw;
    const Y = (v) => padT + ph - ((v - lo) / (hi - lo)) * ph;

    g.lineWidth = 1;
    g.strokeStyle = th.line;
    g.fillStyle = th.ink3;
    g.textAlign = 'right';
    g.textBaseline = 'middle';
    g.beginPath();
    for (const v of ticks) {
      const y = Math.round(Y(v)) + 0.5;
      g.moveTo(padL, y); g.lineTo(padL + pw, y);
      g.fillText(fmtNum(v), padL - 8, y);
    }
    g.stroke();
    // time axis: seconds since boot
    const tStep = niceStep((now - t0) / 1e6, Math.max(2, Math.floor(pw / 90)));
    g.textBaseline = 'top';
    g.textAlign = 'center';
    for (let v = Math.ceil(t0 / 1e6 / tStep) * tStep; v <= now / 1e6; v += tStep) {
      g.fillText(fmtNum(Number(v.toFixed(6))) + ' s', X(v * 1e6), padT + ph + 7);
    }

    g.save();
    g.beginPath();
    g.rect(padL, padT - 6, pw + 8, ph + 12);
    g.clip();
    g.lineWidth = 2;
    g.lineJoin = 'round';
    g.lineCap = 'round';
    for (const { x, i } of shown) {
      const pts = x.pts;
      let k = 0;
      while (k < pts.length - 1 && pts[k + 1].t < t0) k++;
      if (k >= pts.length) continue;
      g.strokeStyle = th.series[i];
      g.beginPath();
      for (let j = k; j < pts.length; j++) {
        const px = X(pts[j].t), py = Y(pts[j].y);
        if (j === k) g.moveTo(px, py); else g.lineTo(px, py);
      }
      g.stroke();
      // end dot with a ring in the surface colour
      const last = pts[pts.length - 1];
      if (last.t >= t0) {
        g.fillStyle = th.surface;
        g.beginPath(); g.arc(X(last.t), Y(last.y), 6, 0, Math.PI * 2); g.fill();
        g.fillStyle = th.series[i];
        g.beginPath(); g.arc(X(last.t), Y(last.y), 4, 0, Math.PI * 2); g.fill();
      }
    }
    g.restore();

    // crosshair: snaps to the nearest printed line, lists every series there
    const m = s.mouse;
    if (m && m.x >= padL - 4 && m.x <= padL + pw + 8 && shown.length) {
      let bestT = null, bestD = Infinity;
      for (const { x } of shown) for (const p of x.pts) {
        if (p.t < t0) continue;
        const d = Math.abs(X(p.t) - m.x);
        if (d < bestD) { bestD = d; bestT = p.t; }
      }
      if (bestT !== null) {
        const cx = Math.round(X(bestT)) + 0.5;
        g.strokeStyle = th.ink2;
        g.lineWidth = 1;
        g.beginPath(); g.moveTo(cx, padT); g.lineTo(cx, padT + ph); g.stroke();
        const rows = [];
        for (const { x, i } of shown) {
          let at = null;
          for (const p of x.pts) { if (p.t <= bestT + 1) at = p; else break; }
          if (!at) continue;
          g.fillStyle = th.surface;
          g.beginPath(); g.arc(X(at.t), Y(at.y), 6, 0, Math.PI * 2); g.fill();
          g.fillStyle = th.series[i];
          g.beginPath(); g.arc(X(at.t), Y(at.y), 4, 0, Math.PI * 2); g.fill();
          rows.push({ color: th.series[i], value: fmtNum(at.y), label: x.label });
        }
        s.showTip(cx, m.keys ? padT + ph / 2 : m.y, fmtTime(bestT) + ' after boot', rows);
        return;
      }
    }
    s.tip.hidden = true;
  }
}

PG.scope = { Scope, Plotter, fmtTime, fmtHz };
})(globalThis.PG = globalThis.PG || {});

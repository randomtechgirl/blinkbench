// workbench.js
// The interactive bench: pan and zoom, placing and moving parts, and above all wires.
//
// Wires can be made two ways. Drag from one pin to another, or click a pin, click
// empty spots to lay bends, and click a second pin to finish. A selected wire shows
// handles: drag an end to re-plug it, drag a bend to move it, drag a "+" to add one.
//
// Wires are kept stiff on purpose. A wire holds at most MAX_BENDS bends. Grabbing a wire
// along its length pulls a bend out of it only while it has none; after that the grab
// moves the bend next to it, so tidying a wire never piles up more bends. A bend that is
// let go on top of its neighbour, or back in line with them, is taken out again.
//
// The bench can be shown flat (the SVG drawn here) or as a 3D scene (bench3d.js). Both
// share this file's model, selection and gestures: the 3D view only answers "what is under
// the pointer" and "where on the bench is this pixel", and draws what it finds here.

(function (PG) {
'use strict';

const { DEFS, PITCH, pinPos, partBounds, rotate, toLocal, pinKey, defaultProps, designators, pinById, isBoardPart } = PG.parts;
const { ART, SVG_DEFS } = PG.art;

const NS = 'http://www.w3.org/2000/svg';

const WIRE_COLORS = [
  { id: 'red', name: 'Red', hex: '#e23b30' },
  { id: 'black', name: 'Black', hex: '#2b2e33' },
  { id: 'yellow', name: 'Yellow', hex: '#f2c21a' },
  { id: 'green', name: 'Green', hex: '#2fa84f' },
  { id: 'blue', name: 'Blue', hex: '#2f72e3' },
  { id: 'orange', name: 'Orange', hex: '#f0861a' },
  { id: 'purple', name: 'Purple', hex: '#9b59d6' },
  { id: 'white', name: 'White', hex: '#eef1f4' },
];
const COLOR_HEX = Object.fromEntries(WIRE_COLORS.map((c) => [c.id, c.hex]));
const SIGNAL_CYCLE = ['yellow', 'green', 'blue', 'orange', 'purple', 'white'];

const MAX_BENDS = 3;              // bends one wire can hold
const BEND_NEAR = PITCH * 1.25;   // a bend this close to its neighbour is one too many
const BEND_STRAIGHT = PITCH * 0.45; // a bend this close to the straight line bends nothing

const TURN_GRIP = PITCH * 1.5;    // closer to the middle of a part than this, the pointer turns it less
const TURN_HOLD = 8;              // degrees either side of a quarter turn in which a turned part holds still
const TURN_LIFT = 7;              // how far a part comes off the 3D bench while it is turned

const snap = (v, g = PITCH) => Math.round(v / g) * g;
const el = (name, attrs = {}) => {
  const e = document.createElementNS(NS, name);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  return e;
};

// A smooth cable through the given points.
function cablePath(pts) {
  const f = (n) => n.toFixed(1);
  if (pts.length === 2) {
    const [a, b] = pts;
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    const sag = Math.min(42, len * 0.16);
    return `M${f(a.x)},${f(a.y)} Q${f((a.x + b.x) / 2)},${f((a.y + b.y) / 2 + sag)} ${f(b.x)},${f(b.y)}`;
  }
  let d = `M${f(pts[0].x)},${f(pts[0].y)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i - 1] || pts[i], p1 = pts[i], p2 = pts[i + 1], p3 = pts[i + 2] || p2;
    const c1x = p1.x + (p2.x - p0.x) / 6, c1y = p1.y + (p2.y - p0.y) / 6;
    const c2x = p2.x - (p3.x - p1.x) / 6, c2y = p2.y - (p3.y - p1.y) / 6;
    d += ` C${f(c1x)},${f(c1y)} ${f(c2x)},${f(c2y)} ${f(p2.x)},${f(p2.y)}`;
  }
  return d;
}

// How fast the dots of a current run. The speed grows with the logarithm of the current,
// so µA and A both read well.
const dotSpeed = (amps) => Math.min(170, 14 + 58 * Math.log10(1 + Math.abs(amps) / 0.0005));

// The angle a turned part is shown at. It follows the hand, and rests on every quarter turn.
function detent(deg) {
  const q = Math.round(deg / 90) * 90, d = deg - q, m = Math.abs(d);
  return m <= TURN_HOLD ? q : q + Math.sign(d) * (m - TURN_HOLD) * 45 / (45 - TURN_HOLD);
}

function distToSegment(p, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  let t = l2 ? ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

class Workbench {
  constructor(svg, opts) {
    this.svg = svg;
    this.opts = opts;
    this.sim = opts.sim;
    this.model = { parts: [], wires: [] };
    this.view = { x: 0, y: 0, k: 1 };
    this.selParts = new Set();
    this.selWire = null;
    this.selPin = null;
    this.partEls = new Map();
    this.wireEls = new Map();
    this.flowOff = new Map();
    this.thru = new Map();     // the dots that are not on a wire: key -> its path and how far it has run
    this.thruOf = undefined;   // the answer of sim.flows() they were made from
    this.wiring = null;        // click-mode wire in progress
    this.gesture = null;
    this.pointers = new Map();
    this.showFlow = true;
    this.labels = {};
    this.v3 = null;            // the 3D view, once it has loaded
    this.is3d = false;
    this.surface = svg;        // the element that receives pointer events
    this.hotPin = null;
    this.stripInfo = null;
    this.turnMode = false;     // a plain drag on a part turns it instead of moving it
    this.turn = null;          // the part that is being turned by hand, or settles after it
    this.boardCount = 0;       // how many ESP32 boards the bench holds
    this.focusId = null;       // the board whose sketch is in the editor
    this.row = null;           // where the parts that were added by a click line up: see freeSpot()
    this.net = null;           // what is joined to the picked pin or the selected wire: see findNet()

    svg.innerHTML = `
      <defs>${SVG_DEFS}
        <pattern id="benchGrid" width="${PITCH}" height="${PITCH}" patternUnits="userSpaceOnUse">
          <circle cx="0" cy="0" r="1.1" class="grid-dot"/><circle cx="${PITCH}" cy="0" r="1.1" class="grid-dot"/>
          <circle cx="0" cy="${PITCH}" r="1.1" class="grid-dot"/><circle cx="${PITCH}" cy="${PITCH}" r="1.1" class="grid-dot"/>
        </pattern>
      </defs>
      <rect class="bench-bg" width="100%" height="100%" fill="url(#benchGrid)"/>
      <g class="world">
        <g class="l-boards"></g><g class="l-parts"></g><g class="l-thru"></g><g class="l-wires"></g><g class="l-flow"></g><g class="l-pins"></g><g class="l-overlay"></g>
      </g>`;
    this.world = svg.querySelector('.world');
    this.grid = svg.querySelector('#benchGrid');
    this.L = {};
    for (const n of ['boards', 'parts', 'thru', 'wires', 'flow', 'pins', 'overlay']) this.L[n] = svg.querySelector('.l-' + n);

    this.bindSurface(svg);
  }

  bindSurface(el) {
    el.addEventListener('pointerdown', (e) => this.onDown(e));
    el.addEventListener('pointermove', (e) => this.onMove(e));
    el.addEventListener('pointerup', (e) => this.onUp(e));
    el.addEventListener('pointercancel', (e) => this.onUp(e, true));
    el.addEventListener('pointerleave', () => { if (!this.gesture) this.hover(null); });
    el.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
    el.addEventListener('contextmenu', (e) => { e.preventDefault(); this.cancelWiring(); });
    // a double click on a part that is selected by itself: the page may have something to open for it (a note: its text)
    el.addEventListener('dblclick', (e) => {
      if (!this.opts.onOpen || this.wiring || this.selWire || this.selParts.size !== 1) return;
      const under = this.partUnder(e);
      const part = under && this.part(under.id);
      if (part && this.selParts.has(part.id)) this.opts.onOpen(part);
    });
    // a press on the wheel must not start the browser's auto-scroll
    el.addEventListener('mousedown', (e) => { if (e.button === 1) e.preventDefault(); });
  }

  /* ---------------------------------------------------------------- */
  /* Flat or 3D                                                       */
  /* ---------------------------------------------------------------- */

  attach3D(view) {
    this.v3 = view;
    this.bindSurface(view.canvas);
  }

  setMode(mode) {
    const want = mode === '3d' && !!this.v3;
    this.cancelWiring();
    this.endTurn();
    this.gesture = null;
    this.pinch = null;
    this.pointers.clear();
    this.is3d = want;
    this.svg.style.display = want ? 'none' : '';
    if (this.v3) this.v3.setVisible(want);
    this.surface = want ? this.v3.canvas : this.svg;
    this.fit();
  }

  cls(name, on) {
    this.svg.classList.toggle(name, on);
    if (this.v3) this.v3.canvas.classList.toggle(name, on);
  }

  redraw() { if (this.v3) this.v3.invalidate(); }

  // The point of a part that follows the pointer when it is carried in from the palette.
  anchor(type) {
    const b = DEFS[type].box;
    if (this.is3d && !DEFS[type].isBoard) return this.footprint(type);
    return { x: b.x + b.w / 2, y: b.y + b.h / 2 };
  }

  /* ---------------------------------------------------------------- */
  /* A picture of the bench                                           */
  /* ---------------------------------------------------------------- */

  // What the bench shows, as a canvas `scale` times the size it has on the page, without
  // selection frames, handles and pin markers. Resolves to the canvas; rejects when the
  // browser cannot draw it.
  picture(scale = 2) {
    if (this.is3d) {
      const cv = this.v3.picture(scale);
      return cv ? Promise.resolve(cv) : Promise.reject(new Error('no picture'));
    }
    const r = this.svg.getBoundingClientRect();
    const w = Math.round(r.width), h = Math.round(r.height);
    if (w < 2 || h < 2) return Promise.reject(new Error('no size'));
    scale = Math.min(scale, 4096 / Math.max(w, h));
    // The drawing gets its colours and type from the style sheet of the page, which a
    // picture does not have: every element of the copy is given what the page worked out
    // for it. (Reading the rules themselves is not allowed for a page opened from a folder.)
    const PROPS = ['display', 'visibility', 'opacity', 'color', 'fill', 'fill-opacity', 'fill-rule', 'stroke', 'stroke-width', 'stroke-opacity', 'stroke-linecap', 'stroke-linejoin', 'stroke-dasharray', 'stroke-dashoffset', 'paint-order', 'font-family', 'font-size', 'font-weight', 'font-style', 'text-anchor', 'dominant-baseline', 'letter-spacing', 'filter', 'image-rendering', 'stop-color', 'stop-opacity'];
    const SKIP = '.l-overlay, .l-pins, .wire-hit, title';
    // a reference into the drawing must not point back at the page
    const local = (v) => v.replace(/url\((["']?)[^"')]*#([^"')]+)\1\)/g, 'url(#$2)');
    const selected = [...this.svg.querySelectorAll('.wire.selected')];
    for (const g of selected) g.classList.remove('selected');
    const joined = [...this.svg.querySelectorAll('.wire.net')];
    for (const g of joined) g.classList.remove('net');
    const copy = this.svg.cloneNode(true);
    // defs: inside <defs> nothing is drawn where it stands, so whether it is displayed says nothing
    const dress = (live, twin, defs) => {
      if (live.matches(SKIP)) { twin.remove(); return; }
      defs = defs || live.localName === 'defs';
      const cs = getComputedStyle(live);
      if (!defs && cs.display === 'none') { twin.remove(); return; }
      const own = twin.getAttribute('style');
      twin.setAttribute('style', (own ? own.replace(/;?\s*$/, ';') : '') + PROPS.filter((k) => !defs || k !== 'display').map((k) => `${k}:${local(cs.getPropertyValue(k))}`).join(';'));
      twin.removeAttribute('class');
      const a = [...live.children], b = [...twin.children];
      for (let i = 0; i < a.length; i++) dress(a[i], b[i], defs);
    };
    const bg = getComputedStyle(this.svg).backgroundColor;
    try {
      const a = [...this.svg.children], b = [...copy.children];
      for (let i = 0; i < a.length; i++) dress(a[i], b[i]);
    } finally {
      for (const g of selected) g.classList.add('selected');
      for (const g of joined) g.classList.add('net');
    }
    const cs = getComputedStyle(this.svg);
    copy.removeAttribute('class');
    copy.removeAttribute('id');
    copy.setAttribute('xmlns', NS);
    copy.setAttribute('xmlns:xlink', 'http://www.w3.org/1999/xlink');
    copy.setAttribute('width', Math.round(w * scale));
    copy.setAttribute('height', Math.round(h * scale));
    copy.setAttribute('viewBox', `0 0 ${w} ${h}`);
    copy.setAttribute('style', `color:${cs.color};font-family:${cs.fontFamily.replace(/"/g, "'")};font-size:${cs.fontSize}`);
    const xml = new XMLSerializer().serializeToString(copy);
    return new Promise((done, fail) => {
      const img = new Image();
      const draw = () => {
        const cv = document.createElement('canvas');
        cv.width = Math.round(w * scale); cv.height = Math.round(h * scale);
        const g = cv.getContext('2d');
        g.fillStyle = bg;
        g.fillRect(0, 0, cv.width, cv.height);
        g.drawImage(img, 0, 0, cv.width, cv.height);
        done(cv);
      };
      // the pictures inside the drawing (what the displays show) have to be decoded too before it is drawn
      img.onload = () => { (img.decode ? img.decode().catch(() => {}) : Promise.resolve()).then(draw).catch(fail); };
      img.onerror = () => fail(new Error('the drawing could not be read back'));
      // a data address, not a blob: some browsers lock a canvas that a blob was drawn on
      img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(xml);
    });
  }

  /* ---------------------------------------------------------------- */
  /* Coordinates and view                                             */
  /* ---------------------------------------------------------------- */

  toWorld(clientX, clientY) {
    if (this.is3d) return this.v3.surfacePoint(clientX, clientY);
    const r = this.svg.getBoundingClientRect();
    return { x: (clientX - r.left - this.view.x) / this.view.k, y: (clientY - r.top - this.view.y) / this.view.k };
  }

  toClient(x, y) {
    const r = this.svg.getBoundingClientRect();
    return { x: r.left + this.view.x + x * this.view.k, y: r.top + this.view.y + y * this.view.k };
  }

  applyView() {
    const { x, y, k } = this.view;
    this.world.setAttribute('transform', `translate(${x.toFixed(2)},${y.toFixed(2)}) scale(${k.toFixed(4)})`);
    this.grid.setAttribute('patternTransform', `translate(${x.toFixed(2)},${y.toFixed(2)}) scale(${k.toFixed(4)})`);
    this.svg.classList.toggle('far', k < 0.55);
    if (this.opts.onView) this.opts.onView();
  }

  zoomAt(clientX, clientY, factor) {
    if (this.is3d) { this.v3.zoomAt(clientX, clientY, factor); return; }
    const r = this.svg.getBoundingClientRect();
    const px = clientX - r.left, py = clientY - r.top;
    const k = Math.max(0.25, Math.min(4, this.view.k * factor));
    const f = k / this.view.k;
    this.view.x = px - (px - this.view.x) * f;
    this.view.y = py - (py - this.view.y) * f;
    this.view.k = k;
    this.applyView();
  }

  zoomBy(factor) {
    if (this.is3d) { this.v3.zoomBy(factor); return; }
    const r = this.svg.getBoundingClientRect();
    this.zoomAt(r.left + r.width / 2, r.top + r.height / 2, factor);
  }

  // Bounding box of everything on the bench, in world units.
  contentBounds() {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const p of this.model.parts) {
      const b = partBounds(p);
      x0 = Math.min(x0, b.x); y0 = Math.min(y0, b.y); x1 = Math.max(x1, b.x + b.w); y1 = Math.max(y1, b.y + b.h);
    }
    for (const w of this.model.wires) for (const pt of w.points || []) {
      x0 = Math.min(x0, pt.x); y0 = Math.min(y0, pt.y); x1 = Math.max(x1, pt.x); y1 = Math.max(y1, pt.y);
    }
    if (x0 === Infinity) return { x: 0, y: 0, w: 400, h: 300 };
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  }

  fit(pad = 36) {
    if (this.is3d) { this.v3.fit(); return; }
    const r = this.svg.getBoundingClientRect();
    if (r.width < 10 || r.height < 10) return;
    const b = this.contentBounds();
    const k = Math.max(0.25, Math.min(1.6, Math.min((r.width - pad * 2) / b.w, (r.height - pad * 2) / b.h)));
    this.view.k = k;
    this.view.x = (r.width - b.w * k) / 2 - b.x * k;
    this.view.y = (r.height - b.h * k) / 2 - b.y * k;
    this.applyView();
  }

  /* ---------------------------------------------------------------- */
  /* Rendering                                                        */
  /* ---------------------------------------------------------------- */

  setModel(model) {
    this.model = model;
    this.selParts = new Set([...this.selParts].filter((id) => model.parts.some((p) => p.id === id)));
    if (this.selWire && !model.wires.some((w) => w.id === this.selWire)) this.selWire = null;
    this.wiring = null;
    this.turn = null;
    this.row = null;
    this.renderAll();
  }

  part(id) { return this.model.parts.find((p) => p.id === id); }
  wire(id) { return this.model.wires.find((w) => w.id === id); }

  partTransform(p) {
    const own = `translate(${p.x},${p.y}) rotate(${p.rot || 0})`;
    return this.turned(p.id) ? `${this.turnTransform()} ${own}` : own;
  }

  // The ESP32 boards, in the order they were put on the bench.
  boards() { return this.model.parts.filter(isBoardPart); }

  // Marks the board whose sketch is in the editor. Its name tag is drawn stronger.
  setFocus(id) {
    if (id === this.focusId) return;
    this.focusId = id;
    for (const p of this.boards()) this.renderPart(p);
  }

  renderAll() {
    this.labels = designators(this.model.parts);
    this.boardCount = this.boards().length;
    this.L.boards.textContent = '';
    this.L.parts.textContent = '';
    this.partEls.clear();
    this.dropThru();
    for (const p of this.model.parts) this.renderPart(p);
    this.renderPins();
    this.renderWires();
    this.renderOverlay();
    this.frame(0);
  }

  renderPart(p) {
    const def = DEFS[p.type], art = ART[p.type];
    let g = this.partEls.get(p.id);
    if (!g) {
      g = el('g', { class: 'part part-' + p.type, 'data-id': p.id });
      // paper lies under everything else, as it does on the 3D bench
      if (def.note) this.L.boards.insertBefore(g, [...this.L.boards.children].find((c) => !c.classList.contains('part-note')) || null);
      else (def.isBoard ? this.L.boards : this.L.parts).appendChild(g);
      this.partEls.set(p.id, g);
    }
    g.setAttribute('transform', this.partTransform(p));
    let html = art.render(p);
    if (def.board) {
      // with several boards on the bench each one carries its name above the antenna
      if (this.boardCount > 1) {
        const x = def.box.x + def.box.w / 2, y = def.box.y - 9;
        html += `<text class="des board-des${p.id === this.focusId ? ' cur' : ''}" x="${x}" y="${y}" transform="rotate(${-(p.rot || 0)} ${x} ${y})">${this.labels[p.id] || ''}</text>`;
      }
    } else if (!def.isBoard && !def.fixed && art.label) {
      const { x, y } = art.label;
      // a part with two legs side by side has no room for its value: it goes under the name
      const value = art.value ? `<tspan class="value" x="${x}" dy="10.5">${art.value(p)}</tspan>` : '';
      html += `<text class="des" x="${x}" y="${y}" transform="rotate(${-(p.rot || 0)} ${x} ${y})">${this.labels[p.id] || ''}${value}</text>`;
    }
    if (def.isBoard) {
      // holes belong to the board's own layer, so parts placed on top cover them
      for (const pin of def.pins) html += `<circle class="pin hole" data-part="${p.id}" data-pin="${pin.id}" cx="${pin.x}" cy="${pin.y}" r="8.5"/>`;
    }
    g.innerHTML = html;
    g._stamp = undefined;
    this.redraw();
    return g;
  }

  renderPins() {
    let html = '';
    for (const p of this.model.parts) {
      const def = DEFS[p.type];
      if (def.isBoard) continue;
      for (const pin of def.pins) {
        const w = this.pinWorld(p, pin);
        html += `<circle class="pin" data-part="${p.id}" data-pin="${pin.id}" cx="${w.x}" cy="${w.y}" r="8.5"/>`;
      }
    }
    this.L.pins.innerHTML = html;
    this.markPin();
  }

  endPos(ref) {
    const p = this.part(ref.part);
    if (!p) return { x: 0, y: 0 };
    const pin = pinById(p, ref.pin);
    return pin ? this.pinWorld(p, pin) : { x: p.x, y: p.y };
  }

  wirePoints(w) { return [this.endPos(w.from), ...this.bends(w), this.endPos(w.to)]; }

  canAddBend(w) { return (w.points || []).length < MAX_BENDS; }

  // True if bend `index` of the path `pts` (ends included) shapes nothing: it sits on a
  // neighbouring point, or on the straight line between its neighbours.
  static slack(pts, index) {
    const p = pts[index + 1], a = pts[index], b = pts[index + 2];
    if (Math.hypot(p.x - a.x, p.y - a.y) < BEND_NEAR || Math.hypot(p.x - b.x, p.y - b.y) < BEND_NEAR) return true;
    return distToSegment(p, a, b) < BEND_STRAIGHT;
  }

  // Marks the bend being dragged if letting go now would take it out.
  markSlack(w, index) {
    this.slackBend = Workbench.slack(this.wirePoints(w), index) ? { wire: w.id, index } : null;
  }

  // Ends a drag on a bend: a slack bend is removed.
  settleBend(w, index) {
    this.slackBend = null;
    if (w.points && w.points[index] && Workbench.slack(this.wirePoints(w), index)) w.points.splice(index, 1);
    this.renderWires(); this.renderOverlay();
  }

  // Bends as a wire may keep them: none slack, no more than MAX_BENDS.
  tidyBends(from, to, points) {
    const pts = [this.endPos(from), ...points.map((pt) => ({ ...pt })), this.endPos(to)];
    for (let i = pts.length - 3; i >= 0; i--) if (Workbench.slack(pts, i)) pts.splice(i + 1, 1);
    return pts.slice(1, -1).slice(0, MAX_BENDS);
  }

  renderWires() {
    let html = '', flow = '';
    for (const w of this.model.wires) {
      const pts = this.wirePoints(w);
      const d = cablePath(pts);
      const a = pts[0], b = pts[pts.length - 1];
      const hex = COLOR_HEX[w.color] || COLOR_HEX.green;
      html += `<g class="wire${this.selWire === w.id ? ' selected' : ''}${this.net && this.net.wires.has(w.id) ? ' net' : ''}" data-id="${w.id}">
        <path class="wire-out" d="${d}"/>
        <path class="wire-body" d="${d}" stroke="${hex}"/>
        <path class="wire-shine" d="${d}"/>
        <circle class="wire-end" cx="${a.x}" cy="${a.y}" r="4.4"/><circle class="wire-end" cx="${b.x}" cy="${b.y}" r="4.4"/>
        <path class="wire-hit" d="${d}" data-wire="${w.id}"/>
      </g>`;
      flow += `<path class="flow" data-id="${w.id}" d="${d}"/>`;
    }
    this.L.wires.innerHTML = html;
    this.L.flow.innerHTML = flow;
    this.wireEls.clear();
    for (const g of this.L.wires.children) this.wireEls.set(g.dataset.id, { g, flow: null });
    for (const f of this.L.flow.children) { const rec = this.wireEls.get(f.dataset.id); if (rec) rec.flow = f; }
    this.redraw();
  }

  renderOverlay() {
    let html = '';
    this.markNet();
    // the breadboard strips that belong to the net of the picked pin or the selected wire
    for (const st of this.net ? this.net.strips : []) html += this.stripRect(st.part, st.pin, ' net');
    // selection frames
    for (const id of this.selParts) {
      const p = this.part(id);
      if (!p) continue;
      const b = partBounds(p);
      html += `<rect class="sel-box" x="${b.x - 5}" y="${b.y - 5}" width="${b.w + 10}" height="${b.h + 10}" rx="8"${this.turned(id) ? ` transform="${this.turnTransform()}"` : ''}/>`;
    }
    // the part being turned: a line from the point it turns about to the hand
    const tn = this.turn;
    if (tn && tn.at) {
      html += `<line class="turn-arm" x1="${tn.cx}" y1="${tn.cy}" x2="${tn.at.x.toFixed(1)}" y2="${tn.at.y.toFixed(1)}"/><circle class="turn-pivot" cx="${tn.cx}" cy="${tn.cy}" r="3.6"/>`;
    }
    // handles of the selected wire
    const w = this.selWire && this.wire(this.selWire);
    if (w) {
      const pts = this.wirePoints(w);
      const dragging = this.gesture && (this.gesture.type === 'bend' || this.gesture.type === 'pull');
      for (let i = 0; i < pts.length - 1 && this.canAddBend(w) && !dragging; i++) {
        const mx = (pts[i].x + pts[i + 1].x) / 2, my = (pts[i].y + pts[i + 1].y) / 2;
        // the straight midpoint is off the curve for a plain sagging wire; nudge it onto the cable
        const sag = pts.length === 2 ? Math.min(42, Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y) * 0.16) / 2 : 0;
        html += `<g class="handle mid" data-handle="mid" data-index="${i}" transform="translate(${mx},${my + sag})"><circle r="7"/><path d="M-3.2,0 H3.2 M0,-3.2 V3.2"/></g>`;
      }
      pts.forEach((pt, i) => {
        const kind = i === 0 ? 'from' : i === pts.length - 1 ? 'to' : 'pt';
        const gone = kind === 'pt' && this.slackBend && this.slackBend.wire === w.id && this.slackBend.index === i - 1;
        html += `<circle class="handle ${kind === 'pt' ? 'bend' : 'end'}${gone ? ' slack' : ''}" data-handle="${kind}" data-index="${i - 1}" cx="${pt.x}" cy="${pt.y}" r="${kind === 'pt' ? 6.5 : 7.5}"/>`;
      });
    }
    // wire being drawn
    const draft = this.wiring || (this.gesture && this.gesture.type === 'wire' && this.gesture.moved ? this.gesture : null);
    if (draft) {
      const pts = [this.endPos(draft.from), ...(draft.points || []), draft.cursor || this.endPos(draft.from)];
      html += `<path class="draft" d="${cablePath(pts)}"/>`;
      for (const pt of draft.points || []) html += `<circle class="draft-pt" cx="${pt.x}" cy="${pt.y}" r="3.5"/>`;
    }
    if (this.gesture && this.gesture.type === 'marquee' && this.gesture.rect) {
      const r = this.gesture.rect;
      html += `<rect class="marquee" x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}"/>`;
    }
    if (this.strip) html += this.strip;
    this.L.overlay.innerHTML = html;
    this.redraw();
  }

  // A frame around the holes of a breadboard that are joined to the given one.
  stripRect(part, pinId, cls = '') {
    const def = DEFS[part.type];
    const group = def.canon(pinId);
    const pins = def.pins.filter((p) => def.canon(p.id) === group);
    const xs = pins.map((p) => p.x), ys = pins.map((p) => p.y);
    const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
    return `<g transform="${this.partTransform(part)}"><rect class="strip${cls}" x="${x0 - 8}" y="${y0 - 8}" width="${x1 - x0 + 16}" height="${y1 - y0 + 16}" rx="8"/></g>`;
  }

  // Shows which breadboard holes are joined to the hovered one.
  setStrip(part, pinId) {
    this.stripInfo = part && DEFS[part.type].isBoard ? { part: part.id, pin: pinId } : null;
    const html = part && DEFS[part.type].isBoard ? this.stripRect(part, pinId) : null;
    if (html !== this.strip) { this.strip = html; this.renderOverlay(); }
  }

  // Everything that is joined by metal to the picked pin or to the selected wire: the wires,
  // the strips of the breadboards and the pins that sit in them or at the end of a wire, but
  // nothing that is reached only through a part. It is read off the bench as it lies there,
  // so it is the same whether a sketch runs or not.
  //   { pins: [{ part, pin }]      pins of parts, the starting one included
  //     strips: [{ part, pin }]    one hole of every breadboard strip, with the breadboard itself
  //     wires: Set of wire ids,  from: the pin or wire it was asked for }
  findNet() {
    const wire = this.selWire && this.wire(this.selWire);
    const start = wire ? wire.from : this.selPin;
    const first = start && this.part(start.part);
    if (!first || !pinById(first, start.pin)) { this.netKey = ''; return null; }
    // the same bench and the same start give the same net: this is asked for with every move of the pointer
    let sig = `${start.part}:${start.pin}:${wire ? wire.id : ''}`;
    for (const p of this.model.parts) sig += `|${p.id},${p.x},${p.y},${p.rot || 0}`;
    for (const w of this.model.wires) sig += `|${w.id},${w.from.part}:${w.from.pin},${w.to.part}:${w.to.pin}`;
    if (sig === this.netKey) return this.net;
    this.netKey = sig;
    const parent = new Map();
    const find = (k) => {
      let r = k;
      while (parent.has(r)) r = parent.get(r);
      while (k !== r) { const n = parent.get(k); parent.set(k, r); k = n; }
      return r;
    };
    const join = (a, b) => { const ra = find(a), rb = find(b); if (ra !== rb) parent.set(ra, rb); };
    const parts = this.model.parts;
    const breadboards = parts.filter((p) => DEFS[p.type].isBoard);
    for (const p of parts) {
      const def = DEFS[p.type];
      for (const [a, b] of def.links) join(pinKey(p, a), pinKey(p, b));
      if (def.isBoard) continue;
      for (const bb of breadboards) {
        for (const pin of def.pins) {
          const w = pinPos(p, pin), l = toLocal(bb, w.x, w.y);
          const hole = DEFS[bb.type].holeAt(l.x, l.y);
          if (hole) join(pinKey(p, pin.id), pinKey(bb, hole));
        }
      }
    }
    const ends = new Map();       // wire id -> the key of one of its ends
    for (const w of this.model.wires) {
      const a = this.part(w.from.part), b = this.part(w.to.part);
      if (!a || !b) continue;
      join(pinKey(a, w.from.pin), pinKey(b, w.to.pin));
      ends.set(w.id, pinKey(a, w.from.pin));
    }
    const root = find(pinKey(first, start.pin));
    const net = { pins: [], strips: [], wires: new Set(), from: wire ? { wire: wire.id } : { part: start.part, pin: start.pin } };
    for (const [id, key] of ends) if (find(key) === root) net.wires.add(id);
    for (const p of parts) {
      const def = DEFS[p.type];
      const seen = new Set();
      for (const pin of def.pins) {
        const key = pinKey(p, pin.id);
        if (seen.has(key) && def.isBoard) continue;
        seen.add(key);
        if (find(key) !== root) continue;
        if (def.isBoard) net.strips.push({ part: p, pin: pin.id });
        else net.pins.push({ part: p.id, pin: pin.id });
      }
    }
    return net;
  }

  // Works the net out again and marks its pins and wires in the flat drawing.
  markNet() {
    const net = this.net = this.findNet();
    for (const c of this.svg.querySelectorAll('.pin.net')) c.classList.remove('net');
    for (const [id, rec] of this.wireEls) rec.g.classList.toggle('net', !!net && net.wires.has(id));
    if (!net) return;
    for (const ref of net.pins) {
      const c = this.pinEl(ref.part, ref.pin);
      if (c) c.classList.add('net');
    }
  }

  markPin() {
    for (const c of this.svg.querySelectorAll('.pin.picked')) c.classList.remove('picked');
    if (!this.selPin) return;
    const c = this.pinEl(this.selPin.part, this.selPin.pin);
    if (c) c.classList.add('picked');
  }

  pinEl(partId, pinId) {
    return this.svg.querySelector(`.pin[data-part="${CSS.escape(partId)}"][data-pin="${CSS.escape(pinId)}"]`);
  }

  // The dots that are not on a wire: current through a part with two legs, and along a
  // breadboard strip between the holes in use. Each is a path in the coordinates of its
  // part, so it moves and turns with it. The paths are made again only when the circuit
  // has a new solution; after that a frame moves the dots and nothing else.
  flowThrough(dtMs) {
    const sim = this.sim, recs = this.thru;
    const flows = this.showFlow && !this.is3d && sim.state !== 'stopped' ? sim.flows() : null;
    if (flows !== this.thruOf) {
      this.thruOf = flows;
      for (const rec of recs.values()) rec.item = null;
      if (flows) {
        for (const it of flows.parts) this.thruRec(it.id, it.id, it);
        for (const it of flows.strips) this.thruRec(`${it.bb}:${it.a}>${it.b}`, it.bb, it);
      }
      for (const [key, rec] of recs) {
        if (rec.item) continue;
        rec.el.remove();
        recs.delete(key);
      }
    }
    for (const rec of recs.values()) {
      const p = rec.part, amps = rec.item.avg;
      const turned = this.turned(p.id);
      if (rec.x !== p.x || rec.y !== p.y || rec.rot !== p.rot || turned || rec.turned) {
        rec.x = p.x; rec.y = p.y; rec.rot = p.rot; rec.turned = turned;
        rec.el.setAttribute('transform', this.partTransform(p));
      }
      const show = Math.abs(amps) > 2e-5;
      if (rec.show !== show) { rec.show = show; rec.el.style.display = show ? 'inline' : 'none'; }
      if (show && sim.state === 'running') {
        rec.off = (rec.off - Math.sign(amps) * dotSpeed(amps) * (dtMs / 1000)) % 14;
        rec.el.style.strokeDashoffset = rec.off.toFixed(2);
      }
    }
  }

  // The path of one of those flows, kept from the last solution if it was there already.
  thruRec(key, owner, item) {
    const part = this.part(owner);
    if (!part) return;
    const pins = DEFS[part.type].pinMap, art = ART[part.type];
    // a part may say which way the current takes through it; otherwise straight from pin to pin
    const a = pins[item.bb ? item.a : item.from], b = pins[item.bb ? item.b : item.to];
    if (!a || !b) return;
    const d = (!item.bb && art.flow) || `M${a.x},${a.y} L${b.x},${b.y}`;
    let rec = this.thru.get(key);
    if (!rec) {
      rec = { el: el('path', { class: 'flow' }), part: null, item: null, d: '', off: 0, show: false };
      this.L.thru.appendChild(rec.el);
      this.thru.set(key, rec);
    }
    if (d !== rec.d) { rec.d = d; rec.el.setAttribute('d', d); }
    if (rec.part !== part) { rec.part = part; rec.x = NaN; }
    rec.item = item;
  }

  // Takes all of them away. The next frame makes those again that still have a current.
  dropThru() {
    this.L.thru.textContent = '';
    this.thru.clear();
    this.thruOf = undefined;
  }

  // Called every animation frame: only cheap, state-driven updates.
  frame(dtMs) {
    const sim = this.sim;
    this.stepTurn(dtMs);
    for (const p of this.model.parts) {
      const art = ART[p.type];
      const g = this.partEls.get(p.id);
      if (art.update && g) art.update(p, g, sim.simOf(p));
    }
    const live = sim.state !== 'stopped';
    for (const [id, rec] of this.wireEls) {
      const cur = live ? sim.wireCurrent.get(id) : null;
      const amps = cur ? cur.avg : 0;
      const hot = !!cur && Math.abs(cur.peak) > 0.5;
      if (rec.hot !== hot) { rec.hot = hot; rec.g.classList.toggle('hot', hot); }
      const show = this.showFlow && live && Math.abs(amps) > 2e-5;
      if (rec.show !== show) { rec.show = show; if (rec.flow) rec.flow.style.display = show ? 'inline' : 'none'; }
      if (show && rec.flow && sim.state === 'running') {
        let off = (this.flowOff.get(id) || 0) - Math.sign(amps) * dotSpeed(amps) * (dtMs / 1000);
        off %= 14;
        this.flowOff.set(id, off);
        rec.flow.style.strokeDashoffset = off.toFixed(2);
      }
    }
    this.flowThrough(dtMs);
    if (this.is3d) {
      try {
        this.v3.frame(dtMs);
      } catch (err) {
        // a 3D view that cannot draw must not take the bench with it: back to the flat drawing
        this.setMode('2d');
        if (this.opts.on3DError) this.opts.on3DError(err);
      }
    }
  }

  // The graphics driver can take the 3D surface away and hand it back later.
  on3DLost() { if (this.opts.on3DLost) this.opts.on3DLost(); }
  on3DRestored() { if (this.opts.on3DRestored) this.opts.on3DRestored(); }

  /* ---------------------------------------------------------------- */
  /* Selection                                                        */
  /* ---------------------------------------------------------------- */

  select({ parts = [], wire = null, pin = null } = {}) {
    this.selParts = new Set(parts);
    this.selWire = wire;
    this.selPin = pin;
    for (const [id, rec] of this.wireEls) rec.g.classList.toggle('selected', id === wire);
    this.markPin();
    this.renderOverlay();
    this.redraw();
    if (this.opts.onSelect) this.opts.onSelect();
  }

  selection() {
    return {
      parts: [...this.selParts].map((id) => this.part(id)).filter(Boolean),
      wire: this.selWire ? this.wire(this.selWire) : null,
      pin: this.selPin,
    };
  }

  /* ---------------------------------------------------------------- */
  /* Editing operations                                               */
  /* ---------------------------------------------------------------- */

  commit() { if (this.opts.onCommit) this.opts.onCommit(); }

  newId(prefix) {
    let n = 1;
    const used = new Set([...this.model.parts.map((p) => p.id), ...this.model.wires.map((w) => w.id)]);
    while (used.has(prefix + n)) n++;
    return prefix + n;
  }

  // The id for a new part. Boards are esp, esp2, esp3 … whatever their kind.
  partId(type) {
    if (!DEFS[type].board) return this.newId(type);
    if (!this.part('esp')) return 'esp';
    let n = 2;
    while (this.part('esp' + n)) n++;
    return 'esp' + n;
  }

  // Centre of the visible bench, in world units.
  viewCentre() {
    if (this.is3d) return this.v3.viewCentre();
    const r = this.svg.getBoundingClientRect();
    return this.toWorld(r.left + r.width / 2, r.top + r.height / 2);
  }

  // True if a point of the bench can be seen, clear of the bars that lie over its edges
  // (or, with `bars` false, anywhere in the view at all).
  inView(x, y, bars = true) {
    const r = this.surface.getBoundingClientRect();
    if (r.width < 10 || r.height < 10) return true;
    let c;
    if (this.is3d) {
      c = this.v3.project({ x, y: this.v3.surfaceHeight(x, y), z: y });
      if (c.z >= 1) return false;
    } else c = this.toClient(x, y);
    if (!bars) return c.x >= r.left && c.x <= r.right && c.y >= r.top && c.y <= r.bottom;
    const side = Math.min(40, r.width / 6);
    return c.x >= r.left + side && c.x <= r.right - side && c.y >= r.top + Math.min(64, r.height / 5) && c.y <= r.bottom - Math.min(76, r.height / 4);
  }

  // True if a box on the bench is in the view as a whole: its middle clear of the bars, and
  // no corner cut off by the edge.
  boxShown(b) {
    return this.inView(b.x + b.w / 2, b.y + b.h / 2)
      && [[b.x, b.y], [b.x + b.w, b.y], [b.x, b.y + b.h], [b.x + b.w, b.y + b.h]].every(([x, y]) => this.inView(x, y, false));
  }

  // A place for a part that comes without one, from a click in the shelf or from the search:
  // where it lies on no other part and can be seen. The first goes as near the middle of the
  // view as there is room; the ones after it line up to its right, level with it, and start
  // a new row below when the row runs out of the view. `part` holds the wished place.
  freeSpot(part) {
    const GAP = PITCH;
    const zero = partBounds({ ...part, x: 0, y: 0 });
    const others = this.model.parts.map(partBounds);
    const boxAt = (x, y) => ({ x: x + zero.x, y: y + zero.y, w: zero.w, h: zero.h });
    const free = (x, y) => {
      const b = boxAt(x, y);
      return !others.some((o) => b.x < o.x + o.w + GAP && b.x + b.w + GAP > o.x && b.y < o.y + o.h + GAP && b.y + b.h + GAP > o.y);
    };
    const seen = (x, y) => this.boxShown(boxAt(x, y));
    const take = (x, y, row) => {
      const b = boxAt(x, y);
      this.row = row
        ? { ...row, last: part.id, bottom: Math.max(row.bottom, b.y + b.h) }
        : { left: b.x, top: b.y, bottom: b.y + b.h, last: part.id };
      return { x, y };
    };

    // next to the part that was added last, while that one is still where it can be seen
    const row = this.row, last = row && this.part(row.last);
    if (last) {
      const lb = partBounds(last);
      // the row follows its last part when that one was moved by hand
      const moved = Math.abs(lb.y - row.top) > 0.5;
      const top = moved ? lb.y : row.top, left = moved ? lb.x : row.left, bottom = moved ? lb.y + lb.h : row.bottom;
      let x = snap(lb.x + lb.w + GAP * 2 - zero.x + PITCH / 2 - 0.01), y = snap(top - zero.y);
      if (free(x, y) && seen(x, y)) return take(x, y, { left, top, bottom });
      x = snap(left - zero.x); y = snap(bottom + GAP * 2 - zero.y + PITCH / 2 - 0.01);
      if (free(x, y) && seen(x, y)) { const b = boxAt(x, y); return take(x, y, { left, top: b.y, bottom: b.y }); }
    }

    // otherwise the free place nearest the middle of the view, in rings around it
    if (free(part.x, part.y)) return take(part.x, part.y);
    const STEP = PITCH * 2;
    let hidden = null;
    for (let ring = 1; ring <= 60; ring++) {
      const found = [];
      for (let i = -ring; i <= ring; i++) {
        for (const [dx, dy] of [[i, -ring], [i, ring], [-ring, i], [ring, i]]) {
          const x = part.x + dx * STEP, y = part.y + dy * STEP;
          if (!free(x, y)) continue;
          if (seen(x, y)) found.push({ x, y, d: Math.hypot(dx, dy) - (dx > 0 ? 0.25 : 0) - (dy >= 0 ? 0.1 : 0) });
          else if (!hidden) hidden = { x, y };
        }
      }
      if (found.length) { found.sort((p, q) => p.d - q.d); return take(found[0].x, found[0].y); }
    }
    const fall = hidden || { x: part.x, y: part.y };
    return take(fall.x, fall.y);
  }

  addPart(type, at) {
    const def = DEFS[type];
    const c = at || this.viewCentre();
    const part = { id: this.partId(type), type, x: 0, y: 0, rot: 0, props: defaultProps(type) };
    // place so the middle of the part lands on the requested point
    const an = this.anchor(type);
    part.x = snap(c.x - an.x);
    part.y = snap(c.y - an.y);
    const others = def.board && !at ? this.boards() : [];
    if (others.length) {
      // one more board goes to the right of everything on the bench, level with the first one
      const right = Math.max(...this.model.parts.map((p) => { const b = partBounds(p); return b.x + b.w; }));
      part.x = snap(right + PITCH * 4 - def.box.x);
      part.y = others[0].y;
    } else if (!at) {
      // a part that was not put anywhere by hand gets a free place of its own
      const spot = this.freeSpot(part);
      part.x = spot.x; part.y = spot.y;
    }
    this.model.parts.push(part);
    if (this.opts.onAdd) this.opts.onAdd(part, null);
    this.renderAll();
    this.select({ parts: [part.id] });
    return part;
  }

  deleteSelection() {
    if (this.selWire) {
      this.model.wires = this.model.wires.filter((w) => w.id !== this.selWire);
      this.selWire = null;
    } else if (this.selParts.size) {
      const gone = new Set([...this.selParts].filter((id) => !DEFS[this.part(id).type].fixed));
      // the bench keeps one board, whatever is selected
      const boards = this.boards();
      if (boards.length && boards.every((b) => gone.has(b.id))) {
        gone.delete(boards[0].id);
        if (this.opts.onNote) this.opts.onNote('The last board stays on the bench. To use another kind, select the board and pick it under Model.');
      }
      if (!gone.size) return false;
      this.model.parts = this.model.parts.filter((p) => !gone.has(p.id));
      this.model.wires = this.model.wires.filter((w) => !gone.has(w.from.part) && !gone.has(w.to.part));
      this.selParts = new Set();
    } else return false;
    this.renderAll();
    this.select({});
    this.commit();
    return true;
  }

  // What turns with a part: a breadboard takes the parts plugged into it along, and every
  // part the bends of the wires that begin and end on what is turning.
  turnGroup(p, skip = new Set()) {
    const riders = DEFS[p.type].isBoard ? this.passengers([p], new Set([p.id, ...skip])) : [];
    const ids = new Set([p.id, ...riders.map((q) => q.id)]);
    const wires = this.model.wires.filter((w) => ids.has(w.from.part) && ids.has(w.to.part));
    return { riders, wires };
  }

  // Turns one part a quarter turn clockwise about its middle, with all that turns with it.
  quarterTurn(p, skip = new Set()) {
    const b = partBounds(p);
    const cx = b.x + b.w / 2, cy = b.y + b.h / 2;
    const turn = (x, y) => { const r = rotate(x - cx, y - cy, 90); return { x: cx + r.x, y: cy + r.y }; };
    const { riders, wires } = this.turnGroup(p, skip);
    const np = turn(p.x, p.y);
    // keep the turned part on the grid, and move everything riding on it by the same amount
    const ox = snap(np.x) - np.x, oy = snap(np.y) - np.y;
    for (const q of [p, ...riders]) {
      const n = turn(q.x, q.y);
      q.x = n.x + ox; q.y = n.y + oy;
      q.rot = ((q.rot || 0) + 90) % 360;
    }
    for (const w of wires) w.points = (w.points || []).map((pt) => { const n = turn(pt.x, pt.y); return { x: n.x + ox, y: n.y + oy }; });
    return riders;
  }

  rotateSelection() {
    const parts = [...this.selParts].map((id) => this.part(id)).filter(Boolean);
    if (!parts.length) return;
    const done = new Set();
    // boards first: what rides on them has then already been turned
    for (const p of [...parts].sort((a, b) => (DEFS[b.type].isBoard ? 1 : 0) - (DEFS[a.type].isBoard ? 1 : 0))) {
      if (done.has(p.id)) continue;
      done.add(p.id);
      for (const q of this.quarterTurn(p, done)) done.add(q.id);
    }
    this.renderAll();
    this.sim.touch();
    this.commit();
  }

  /* ---------------------------------------------------------------- */
  /* Turning a part by hand                                           */
  /* ---------------------------------------------------------------- */

  // A part that is turned by hand stays flat on the bench and turns about its middle,
  // following the pointer. The model does not change until it is let go: until then, and
  // while it settles afterwards, this.turn says how far from the model the part is drawn:
  // turned by `angle` degrees about (cx, cy), then moved by (dx, dy). Both views draw that.

  turned(id) { return !!this.turn && this.turn.ids.has(id); }

  turnTransform() {
    const t = this.turn;
    return `translate(${t.dx.toFixed(2)},${t.dy.toFixed(2)}) rotate(${t.angle.toFixed(2)} ${t.cx} ${t.cy})`;
  }

  turnPoint(pt) {
    const t = this.turn, a = (t.angle * Math.PI) / 180, cos = Math.cos(a), sin = Math.sin(a);
    const x = pt.x - t.cx, y = pt.y - t.cy;
    return { x: t.cx + x * cos - y * sin + t.dx, y: t.cy + x * sin + y * cos + t.dy };
  }

  // Where a pin is drawn, and the bends of a wire.
  pinWorld(p, pin) {
    const w = pinPos(p, pin);
    return this.turned(p.id) ? this.turnPoint(w) : w;
  }

  bends(w) {
    const pts = w.points || [];
    return this.turn && this.turn.wires.has(w.id) ? pts.map((pt) => this.turnPoint(pt)) : pts;
  }

  startTurn(id, e, h = 0) {
    const p = this.part(id);
    if (!p || DEFS[p.type].fixed) return false;
    if (!this.selParts.has(id)) this.select({ parts: [id] });
    const b = partBounds(p);
    const { riders, wires } = this.turnGroup(p);
    this.turn = {
      ids: new Set([id, ...riders.map((q) => q.id)]), wires: new Set(wires.map((w) => w.id)),
      cx: b.x + b.w / 2, cy: b.y + b.h / 2, angle: 0, dx: 0, dy: 0, h, lift: 0, at: null, settle: null,
    };
    this.gesture = { type: 'turn', id, sx: e.clientX, sy: e.clientY, moved: false, h, raw: 0 };
    this.gesture.last = this.dragPoint(e, this.gesture);
    this.cls('panning', true);
    this.redraw();
    return true;
  }

  moveTurn(g, e) {
    const t = this.turn;
    if (!t) return;
    const at = this.dragPoint(e, g);
    const ax = g.last.x - t.cx, ay = g.last.y - t.cy, bx = at.x - t.cx, by = at.y - t.cy;
    // how far the pointer went around the middle of the part; close to the middle, where
    // a small move is a large angle, it counts for less
    const swept = (Math.atan2(ax * by - ay * bx, ax * bx + ay * by) * 180) / Math.PI;
    const grip = Math.min(1, Math.min(Math.hypot(ax, ay), Math.hypot(bx, by)) / TURN_GRIP);
    g.raw += swept * grip * grip;
    g.last = at;
    t.angle = detent(g.raw);
    t.at = at;
    this.drawTurn();
  }

  // Lets go of the part: it keeps the nearest quarter turn and settles into it.
  dropTurn(g, cancelled) {
    const t = this.turn, p = this.part(g.id);
    if (!t) return;
    if (!p) { this.endTurn(); return; }
    const quarters = cancelled ? 0 : Math.round(g.raw / 90);
    const n = ((quarters % 4) + 4) % 4;
    for (let i = 0; i < n; i++) this.quarterTurn(p);
    // what is left between the drawing and the model: the rest of the angle, and the step
    // the part took to stay on the grid
    const b = partBounds(p), cx = b.x + b.w / 2, cy = b.y + b.h / 2;
    t.angle -= quarters * 90;
    t.dx = t.cx - cx; t.dy = t.cy - cy;
    t.cx = cx; t.cy = cy;
    t.at = null;
    t.settle = { angle: t.angle, dx: t.dx, dy: t.dy, lift: t.lift, t: 0 };
    if (n) {
      this.renderAll();
      this.sim.touch();
      this.commit();
    } else this.drawTurn();
  }

  // Called every frame: a held part comes off the bench a little, one let go eases home.
  stepTurn(dtMs) {
    const t = this.turn;
    if (!t) return;
    const dt = dtMs || 16, s = t.settle;
    if (!s) {
      if (Math.abs(TURN_LIFT - t.lift) < 0.02) return;
      t.lift += (TURN_LIFT - t.lift) * Math.min(1, dt / 80);
      this.redraw();
      return;
    }
    s.t = Math.min(1, s.t + dt / 240);
    if (s.t >= 1) { this.endTurn(); return; }
    const left = Math.pow(1 - s.t, 3);
    t.angle = s.angle * left; t.dx = s.dx * left; t.dy = s.dy * left; t.lift = s.lift * left;
    if (this.is3d) this.redraw(); else this.drawTurn();
  }

  drawTurn(ids = this.turn.ids) {
    for (const id of ids) {
      const p = this.part(id), g = this.partEls.get(id);
      if (p && g) g.setAttribute('transform', this.partTransform(p));
    }
    this.renderPins(); this.renderWires(); this.renderOverlay();
  }

  // Puts a turned part where the model has it, at once.
  endTurn() {
    const t = this.turn;
    if (!t) return;
    this.turn = null;
    this.drawTurn(t.ids);
  }

  duplicateSelection() {
    const parts = [...this.selParts].map((id) => this.part(id)).filter((p) => p && !DEFS[p.type].fixed);
    if (!parts.length) return;
    const map = new Map();
    for (const p of parts) {
      const copy = JSON.parse(JSON.stringify(p));
      copy.id = this.partId(p.type);
      copy.x += PITCH * 2; copy.y += PITCH * 2;
      this.model.parts.push(copy);
      map.set(p.id, copy.id);
      if (this.opts.onAdd) this.opts.onAdd(copy, p);
    }
    for (const w of [...this.model.wires]) {
      if (map.has(w.from.part) && map.has(w.to.part)) {
        const copy = JSON.parse(JSON.stringify(w));
        copy.id = this.newId('w');
        copy.from.part = map.get(w.from.part); copy.to.part = map.get(w.to.part);
        copy.points = (copy.points || []).map((pt) => ({ x: pt.x + PITCH * 2, y: pt.y + PITCH * 2 }));
        this.model.wires.push(copy);
      }
    }
    this.renderAll();
    this.select({ parts: [...map.values()] });
    this.commit();
  }

  // The selected parts and the wires that run between them, as a copy: what Copy takes.
  copySelection() {
    const parts = [...this.selParts].map((id) => this.part(id)).filter((p) => p && !DEFS[p.type].fixed);
    if (!parts.length) return null;
    const ids = new Set(parts.map((p) => p.id));
    const wires = this.model.wires.filter((w) => ids.has(w.from.part) && ids.has(w.to.part));
    return JSON.parse(JSON.stringify({ parts, wires }));
  }

  // Puts copied parts and their wires on the bench, moved by (dx, dy), under ids of their
  // own, and selects them. added(copy, original) is told about every part as it arrives.
  // The caller commits.
  paste(data, dx, dy, added) {
    const map = new Map();
    for (const p of data.parts) {
      const copy = JSON.parse(JSON.stringify(p));
      copy.id = this.partId(p.type);
      copy.x += dx; copy.y += dy;
      this.model.parts.push(copy);
      map.set(p.id, copy.id);
      if (this.opts.onAdd) this.opts.onAdd(copy, null);
      if (added) added(copy, p);
    }
    for (const w of data.wires) {
      if (!map.has(w.from.part) || !map.has(w.to.part)) continue;
      const copy = JSON.parse(JSON.stringify(w));
      copy.id = this.newId('w');
      copy.from.part = map.get(w.from.part); copy.to.part = map.get(w.to.part);
      copy.points = (copy.points || []).map((pt) => ({ x: pt.x + dx, y: pt.y + dy }));
      this.model.wires.push(copy);
    }
    this.renderAll();
    this.select({ parts: [...map.values()] });
    return map;
  }

  nudge(dx, dy) {
    const parts = [...this.selParts].map((id) => this.part(id)).filter(Boolean);
    if (!parts.length) return;
    for (const p of parts) { p.x += dx * PITCH; p.y += dy * PITCH; }
    this.renderAll();
    this.commit();
  }

  setProp(part, key, value, { commit = true } = {}) {
    part.props[key] = value;
    this.renderPart(part);
    this.sim.touch();
    if (commit) this.commit();
  }

  setWireColor(color) {
    const w = this.selWire && this.wire(this.selWire);
    if (!w) return;
    w.color = color;
    this.renderWires();
    this.commit();
  }

  straightenWire() {
    const w = this.selWire && this.wire(this.selWire);
    if (!w || !(w.points || []).length) return;
    w.points = [];
    this.renderWires();
    this.renderOverlay();
    this.commit();
  }

  // Red for supply, black for ground, otherwise the next colour in a cycle.
  autoColor(from, to) {
    const kind = (ref) => {
      const p = this.part(ref.part);
      if (!p) return '';
      const id = ref.pin;
      if (/^GND|^K$|^N$|^[tb]n\d+$/.test(id)) return 'gnd';
      if (/^3V3(_\d+)?$|^VIN(_\d+)?$|^VCC$|^V\+$|^[tb]p\d+$/.test(id)) return 'pwr';
      return '';
    };
    const a = kind(from), b = kind(to);
    if (a === 'gnd' || b === 'gnd') return 'black';
    if (a === 'pwr' || b === 'pwr') return 'red';
    const n = this.model.wires.filter((w) => SIGNAL_CYCLE.includes(w.color)).length;
    return SIGNAL_CYCLE[n % SIGNAL_CYCLE.length];
  }

  addWire(from, to, points = []) {
    if (from.part === to.part && from.pin === to.pin) return null;
    const dup = this.model.wires.some((w) =>
      (w.from.part === from.part && w.from.pin === from.pin && w.to.part === to.part && w.to.pin === to.pin) ||
      (w.from.part === to.part && w.from.pin === to.pin && w.to.part === from.part && w.to.pin === from.pin));
    if (dup) return null;
    const w = { id: this.newId('w'), from: { ...from }, to: { ...to }, color: this.autoColor(from, to), points: this.tidyBends(from, to, points) };
    this.model.wires.push(w);
    this.renderWires();
    this.select({ wire: w.id });
    this.commit();
    return w;
  }

  cancelWiring() {
    if (!this.wiring) return false;
    this.wiring = null;
    this.cls('wiring', false);
    this.renderOverlay();
    if (this.opts.onWiring) this.opts.onWiring(false);
    return true;
  }

  /* ---------------------------------------------------------------- */
  /* Pointer handling                                                 */
  /* ---------------------------------------------------------------- */

  pinAt(clientX, clientY) {
    if (this.is3d) return this.v3.pinAt(clientX, clientY);
    for (const e of document.elementsFromPoint(clientX, clientY)) {
      if (e.classList && e.classList.contains('pin')) return { part: e.dataset.part, pin: e.dataset.pin, el: e };
      if (e === this.svg) break;
    }
    return null;
  }

  // Marks the pin a wire end would connect to if it were dropped now.
  setHot(pin) {
    const was = this.hotPin;
    if ((was && pin && was.part === pin.part && was.pin === pin.pin) || (!was && !pin)) return;
    this.hotPin = pin ? { part: pin.part, pin: pin.pin } : null;
    const pinEl = pin ? (pin.el || this.pinEl(pin.part, pin.pin)) : null;
    if (this.hotEl) this.hotEl.classList.remove('hot');
    this.hotEl = pinEl || null;
    if (pinEl) pinEl.classList.add('hot');
    this.redraw();
  }

  // What a pointer event is over. The flat view reads it off the SVG; the 3D view measures.
  pick(e) {
    if (this.is3d) return this.v3.pick(e.clientX, e.clientY);
    const t = e.target;
    const out = { handle: null, plug: null, pin: null, wire: null, act: null, part: null, h: 0 };
    if (!t || !t.closest) return out;
    const handle = t.closest('[data-handle]');
    if (handle) out.handle = { kind: handle.dataset.handle, index: Number(handle.dataset.index) };
    if (t.classList.contains('pin')) out.pin = { part: t.dataset.part, pin: t.dataset.pin };
    const act = t.closest('[data-act]'), partEl = t.closest('.part');
    if (t.classList.contains('wire-hit')) out.wire = t.dataset.wire;
    if (partEl) { out.part = partEl.dataset.id; if (act) out.act = act.dataset.act; }
    return out;
  }

  // The part under the pointer, whatever lies on top of it.
  partUnder(e) {
    if (this.is3d) {
      const hit = this.v3.hitPart(e.clientX, e.clientY);
      return hit ? { id: hit.part, h: hit.point.y } : null;
    }
    for (const t of document.elementsFromPoint(e.clientX, e.clientY)) {
      const g = t.closest && t.closest('.part');
      if (g) return { id: g.dataset.id, h: 0 };
      if (t === this.svg) break;
    }
    return null;
  }

  footprint(type) { return this.v3.constructor.footprint(type); }

  // The pointer's place on the plane a dragged part is sliding on.
  dragPoint(e, g) {
    return this.is3d ? this.v3.planePoint(e.clientX, e.clientY, g.h || 0) : this.toWorld(e.clientX, e.clientY);
  }

  hover(info, e) {
    if (this.v3) {
      const pin = info && info.kind === 'pin' ? { part: info.part, pin: info.pin } : null;
      const was = this.v3.hoverPin;
      if ((pin && (!was || was.part !== pin.part || was.pin !== pin.pin)) || (!pin && was)) { this.v3.hoverPin = pin; this.redraw(); }
    }
    if (this.opts.onHover) this.opts.onHover(info, e);
    if (info && info.kind === 'pin') this.setStrip(this.part(info.part), info.pin);
    else this.setStrip(null);
  }

  // Parts whose pins sit in a breadboard travel with it.
  passengers(boards, exclude) {
    const out = [];
    for (const p of this.model.parts) {
      if (exclude.has(p.id) || DEFS[p.type].isBoard) continue;
      const def = DEFS[p.type];
      const riding = boards.some((bb) => def.pins.some((pin) => {
        const w = pinPos(p, pin);
        const l = rotate(w.x - bb.x, w.y - bb.y, 360 - (bb.rot || 0));
        return !!DEFS[bb.type].holeAt(l.x, l.y);
      }));
      if (riding) out.push(p);
    }
    return out;
  }

  startDrag(ids, e, h = 0) {
    const moving = ids.map((id) => this.part(id)).filter(Boolean);
    const boards = moving.filter((p) => DEFS[p.type].isBoard);
    const set = new Set(ids);
    const all = [...moving, ...(boards.length ? this.passengers(boards, set) : [])];
    const movingIds = new Set(all.map((p) => p.id));
    // bends of wires that run entirely between moving parts move along too
    const ridingWires = this.model.wires.filter((w) => movingIds.has(w.from.part) && movingIds.has(w.to.part));
    this.gesture = {
      type: 'drag', sx: e.clientX, sy: e.clientY, moved: false, h,
      start: all.map((p) => ({ p, x: p.x, y: p.y })),
      wires: ridingWires.map((w) => ({ w, pts: (w.points || []).map((pt) => ({ ...pt })) })),
    };
    this.gesture.w0 = this.dragPoint(e, this.gesture);
  }

  // Used by the palette: creates a part under the pointer and keeps dragging it.
  beginExternalDrag(type, e) {
    const w = this.toWorld(e.clientX, e.clientY);
    const part = this.addPart(type, w);
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    try { this.surface.setPointerCapture(e.pointerId); } catch (_) { /* pointer already released */ }
    this.startDrag([part.id], e);
    this.gesture.moved = true;
    this.gesture.isNew = true;
    return part;
  }

  onDown(e) {
    if (e.button === 2 && !this.is3d) return;
    this.endTurn();
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (this.pointers.size === 2) { this.startPinch(); return; }
    if (this.pointers.size > 2) return;
    try { this.surface.setPointerCapture(e.pointerId); } catch (_) { /* ignore */ }
    this.hover(null);
    const world = this.toWorld(e.clientX, e.clientY);

    // The wheel button (or Alt with the left button) on a part turns it, flat on the bench.
    // With "turn by dragging" switched on, a plain drag on the body of a part does the same.
    const wheel = e.button === 1 || (e.button === 0 && e.altKey);
    if (!this.wiring && (wheel || (e.button === 0 && this.turnMode))) {
      const pk = this.pick(e);
      let id = pk.act ? null : pk.part, h = pk.h;
      if (wheel) {
        // the wheel button takes the part by its pins too, and through a wire that lies on it
        id = pk.part || (pk.pin && pk.pin.part);
        const under = id ? null : this.partUnder(e);
        if (under) { id = under.id; h = under.h; }
      }
      if (id && this.startTurn(id, e, h)) return;
    }
    // anywhere else the wheel button moves the view: it turns the 3D bench, as the right
    // button does, and pans the flat drawing
    if (this.is3d) {
      this.v3.invalidate();
      if (wheel || e.button === 2) {
        this.gesture = { type: 'orbit', sx: e.clientX, sy: e.clientY, lx: e.clientX, ly: e.clientY, moved: false };
        return;
      }
    } else if (e.button === 1) {
      this.gesture = { type: 'pan', sx: e.clientX, sy: e.clientY, vx: this.view.x, vy: this.view.y, moved: true };
      return;
    }

    // 1. a wire is being laid in click mode
    if (this.wiring) {
      const pin = this.pinAt(e.clientX, e.clientY);
      if (pin) {
        const { from, points } = this.wiring;
        this.cancelWiring();
        this.addWire(from, { part: pin.part, pin: pin.pin }, points);
      } else if (this.wiring.points.length < MAX_BENDS) {
        this.wiring.points.push({ x: snap(world.x, PITCH / 2), y: snap(world.y, PITCH / 2) });
        this.renderOverlay();
      }
      this.gesture = { type: 'none' };
      return;
    }

    const pk = this.pick(e);

    // 2. handles of the selected wire
    if (pk.handle && this.selWire) {
      const w = this.wire(this.selWire);
      const kind = pk.handle.kind;
      const index = pk.handle.index;
      if (kind === 'mid') {
        if (!this.canAddBend(w)) { this.gesture = { type: 'none' }; return; }
        w.points = w.points || [];
        w.points.splice(index, 0, { x: snap(world.x, PITCH / 2), y: snap(world.y, PITCH / 2) });
        this.gesture = { type: 'bend', w, index, moved: true, sx: e.clientX, sy: e.clientY };
        this.markSlack(w, index);
        this.renderWires(); this.renderOverlay();
      } else if (kind === 'pt') {
        // a second press on the same bend within a moment removes it (double-click)
        const now = performance.now();
        const lp = this.lastBend;
        if (lp && lp.wire === w.id && lp.index === index && now - lp.t < 420) {
          this.lastBend = null;
          w.points.splice(index, 1);
          this.renderWires(); this.renderOverlay();
          this.commit();
          this.gesture = { type: 'none' };
          return;
        }
        this.lastBend = { wire: w.id, index, t: now };
        this.gesture = { type: 'bend', w, index, moved: false, sx: e.clientX, sy: e.clientY };
      } else {
        this.gesture = { type: 'replug', w, end: kind, orig: { ...w[kind] }, moved: false, sx: e.clientX, sy: e.clientY };
      }
      return;
    }

    // 3. the plug of a wire (3D): pull it out and carry it to another pin
    if (pk.plug) {
      const w = this.wire(pk.plug.wire);
      if (this.selWire !== w.id) this.select({ wire: w.id });
      this.gesture = { type: 'replug', w, end: pk.plug.end, orig: { ...w[pk.plug.end] }, moved: false, sx: e.clientX, sy: e.clientY };
      return;
    }

    // 4. a pin: start a wire
    if (pk.pin) {
      this.gesture = { type: 'wire', from: pk.pin, sx: e.clientX, sy: e.clientY, moved: false, cursor: world, points: [] };
      return;
    }

    // 5. a control on a part (button cap, knob, ...)
    if (pk.act && pk.part) {
      const part = this.part(pk.part);
      this.gesture = { type: 'act', part, act: pk.act, sx: e.clientX, sy: e.clientY, moved: false, h: pk.h };
      this.partAction(part, pk.act, 'down', e);
      return;
    }

    // 6. a wire body
    if (pk.wire) {
      const id = pk.wire;
      this.select({ wire: id });
      this.gesture = { type: 'pull', w: this.wire(id), sx: e.clientX, sy: e.clientY, moved: false, w0: world };
      return;
    }

    // 7. a part body
    if (pk.part) {
      const id = pk.part;
      if (e.shiftKey) {
        const next = new Set(this.selParts);
        if (next.has(id)) next.delete(id); else next.add(id);
        this.select({ parts: [...next] });
        this.gesture = { type: 'none' };
        return;
      }
      if (!this.selParts.has(id)) this.select({ parts: [id] });
      this.startDrag([...this.selParts], e, pk.h);
      return;
    }

    // 8. empty bench
    if (e.shiftKey) this.gesture = { type: 'marquee', sx: e.clientX, sy: e.clientY, origin: world, moved: false };
    else {
      this.gesture = { type: 'pan', sx: e.clientX, sy: e.clientY, vx: this.view.x, vy: this.view.y, moved: false };
      if (this.is3d) this.v3.panStart(e.clientX, e.clientY);
    }
  }

  onMove(e) {
    if (this.pointers.has(e.pointerId)) this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (this.pinch) { this.movePinch(); return; }
    const g = this.gesture;
    const world = this.toWorld(e.clientX, e.clientY);

    if (!g || g.type === 'none') {
      if (this.wiring) {
        const pin = this.pinAt(e.clientX, e.clientY);
        this.setHot(pin);
        this.wiring.cursor = pin ? this.endPos(pin) : world;
        this.wiring.cursorPin = pin ? { part: pin.part, pin: pin.pin } : null;
        this.renderOverlay();
        if (pin) this.hover({ kind: 'pin', part: pin.part, pin: pin.pin }, e);
        else this.hover(null);
        return;
      }
      // plain hover
      if (e.pointerType === 'touch') return;
      const pk = this.pick(e);
      if (pk.pin && !pk.handle) this.hover({ kind: 'pin', part: pk.pin.part, pin: pk.pin.pin }, e);
      else if (pk.wire && !pk.handle) this.hover({ kind: 'wire', id: pk.wire }, e);
      else this.hover(null);
      if (this.is3d) this.v3.canvas.style.cursor = pk.plug ? 'grab' : pk.handle || pk.pin || pk.act ? 'pointer' : pk.part || pk.wire ? 'grab' : '';
      return;
    }

    const dx = e.clientX - g.sx, dy = e.clientY - g.sy;
    if (!g.moved && Math.hypot(dx, dy) > 4) g.moved = true;

    switch (g.type) {
      case 'pan':
        if (!g.moved) return;
        this.cls('panning', true);
        if (this.is3d) { this.v3.panMove(e.clientX, e.clientY); break; }
        this.view.x = g.vx + dx; this.view.y = g.vy + dy;
        this.applyView();
        break;
      case 'orbit':
        this.cls('panning', true);
        this.v3.orbit(e.clientX - g.lx, e.clientY - g.ly);
        g.lx = e.clientX; g.ly = e.clientY;
        break;
      case 'turn':
        if (g.moved) this.moveTurn(g, e);
        break;
      case 'drag': {
        if (!g.moved) return;
        const at = this.dragPoint(e, g);
        const ox = snap(at.x - g.w0.x), oy = snap(at.y - g.w0.y);
        if (g.isNew) {
          // a part fresh from the palette follows the pointer directly
          const s = g.start[0];
          const an = this.anchor(s.p.type);
          s.p.x = snap(world.x - an.x);
          s.p.y = snap(world.y - an.y);
        } else {
          for (const s of g.start) { s.p.x = s.x + ox; s.p.y = s.y + oy; }
          for (const rw of g.wires) rw.w.points = rw.pts.map((pt) => ({ x: pt.x + ox, y: pt.y + oy }));
        }
        for (const s of g.start) this.partEls.get(s.p.id).setAttribute('transform', this.partTransform(s.p));
        this.renderPins(); this.renderWires(); this.renderOverlay();
        this.sim.touch();
        if (this.opts.onView) this.opts.onView();
        break;
      }
      case 'wire': {
        if (!g.moved) return;
        const pin = this.pinAt(e.clientX, e.clientY);
        const same = pin && pin.part === g.from.part && pin.pin === g.from.pin;
        this.setHot(pin && !same ? pin : null);
        g.cursor = pin && !same ? this.endPos(pin) : world;
        g.cursorPin = pin && !same ? { part: pin.part, pin: pin.pin } : null;
        this.cls('wiring', true);
        this.renderOverlay();
        break;
      }
      case 'bend':
        if (!g.moved) return;
        this.lastBend = null;
        g.w.points[g.index] = { x: snap(world.x, PITCH / 2), y: snap(world.y, PITCH / 2) };
        this.markSlack(g.w, g.index);
        this.renderWires(); this.renderOverlay();
        break;
      case 'pull':
        if (!g.moved) return;
        if (g.index === undefined) {
          const bends = g.w.points = g.w.points || [];
          if (!bends.length) {
            // a straight wire: pull its one bend out of it
            bends.push({ x: g.w0.x, y: g.w0.y });
            g.index = 0;
          } else {
            // a wire that is bent already: take hold of the bend next to the grabbed stretch
            const pts = this.wirePoints(g.w);
            let best = 0, bd = Infinity;
            for (let i = 0; i < pts.length - 1; i++) {
              const d = distToSegment(g.w0, pts[i], pts[i + 1]);
              if (d < bd) { bd = d; best = i; }
            }
            const far = (i) => Math.hypot(bends[i].x - g.w0.x, bends[i].y - g.w0.y);
            if (best === 0) g.index = 0;
            else if (best === bends.length) g.index = best - 1;
            else g.index = far(best - 1) <= far(best) ? best - 1 : best;
          }
          // the bend keeps its distance to the pointer, so it does not jump
          g.off = { x: bends[g.index].x - g.w0.x, y: bends[g.index].y - g.w0.y };
        }
        g.w.points[g.index] = { x: snap(world.x + g.off.x, PITCH / 2), y: snap(world.y + g.off.y, PITCH / 2) };
        this.markSlack(g.w, g.index);
        this.renderWires(); this.renderOverlay();
        break;
      case 'replug': {
        if (!g.moved) return;
        const pin = this.pinAt(e.clientX, e.clientY);
        this.setHot(pin);
        // draw the loose end at the pointer by lending the wire a temporary position
        // in 3D the tip of the plug is where the pointer is, so what it points at is what it goes into
        this.loose = { wire: g.w.id, end: g.end, pos: pin ? this.endPos(pin) : this.is3d ? this.v3.hoverPoint(e.clientX, e.clientY) : world, pin: pin ? { part: pin.part, pin: pin.pin } : null };
        this.renderLoose(g);
        break;
      }
      case 'act':
        // a firm drag that starts on a control moves the part instead (except those that are dragged themselves)
        if (!['knob', 'stick', 'dial', 'screen', 'en', 'boot'].includes(g.act) && Math.hypot(dx, dy) > 12) {
          this.partAction(g.part, g.act, 'up', e, true);
          if (!this.selParts.has(g.part.id)) this.select({ parts: [g.part.id] });
          this.startDrag([...this.selParts], { clientX: g.sx, clientY: g.sy }, g.h);
          this.gesture.moved = true;
          break;
        }
        this.partAction(g.part, g.act, 'move', e, g.moved);
        break;
      case 'marquee': {
        if (!g.moved) return;
        const x = Math.min(g.origin.x, world.x), y = Math.min(g.origin.y, world.y);
        g.rect = { x, y, w: Math.abs(world.x - g.origin.x), h: Math.abs(world.y - g.origin.y) };
        this.renderOverlay();
        break;
      }
      default:
    }
  }

  // While an end is being re-plugged, redraw just that wire with a free end.
  renderLoose(g) {
    const w = g.w;
    const a = g.end === 'from' ? this.loose.pos : this.endPos(w.from);
    const b = g.end === 'to' ? this.loose.pos : this.endPos(w.to);
    const d = cablePath([a, ...(w.points || []), b]);
    const rec = this.wireEls.get(w.id);
    if (rec) {
      for (const p of rec.g.querySelectorAll('path')) p.setAttribute('d', d);
      const ends = rec.g.querySelectorAll('.wire-end');
      ends[0].setAttribute('cx', a.x); ends[0].setAttribute('cy', a.y);
      ends[1].setAttribute('cx', b.x); ends[1].setAttribute('cy', b.y);
      if (rec.flow) rec.flow.setAttribute('d', d);
    }
    const h = this.L.overlay.querySelector(`[data-handle="${g.end}"]`);
    if (h) { h.setAttribute('cx', this.loose.pos.x); h.setAttribute('cy', this.loose.pos.y); }
    this.redraw();
  }

  onUp(e, cancelled) {
    this.pointers.delete(e.pointerId);
    if (this.pinch) { if (this.pointers.size < 2) this.pinch = null; this.gesture = null; return; }
    try { this.surface.releasePointerCapture(e.pointerId); } catch (_) { /* ignore */ }
    const g = this.gesture;
    this.gesture = null;
    this.slackBend = null;
    this.cls('panning', false);
    this.setHot(null);
    this.redraw();
    if (!g || g.type === 'none') return;

    switch (g.type) {
      case 'pan':
        if (!g.moved && !cancelled) this.select({});
        break;
      case 'orbit':
        break;
      case 'turn':
        this.dropTurn(g, cancelled);
        break;
      case 'drag':
        if (g.moved) { this.renderAll(); this.commit(); }
        break;
      case 'wire': {
        this.cls('wiring', false);
        if (!g.moved) {
          // a plain click on a pin: remember it and switch to click-to-click wiring
          this.wiring = { from: g.from, points: [], cursor: null };
          this.cls('wiring', true);
          this.select({ pin: g.from });
          if (this.opts.onWiring) this.opts.onWiring(true);
          this.renderOverlay();
          break;
        }
        const pin = this.pinAt(e.clientX, e.clientY);
        if (pin && !(pin.part === g.from.part && pin.pin === g.from.pin)) this.addWire(g.from, { part: pin.part, pin: pin.pin });
        this.renderOverlay();
        break;
      }
      case 'bend':
      case 'pull':
        if (g.moved && g.index !== undefined) { this.settleBend(g.w, g.index); this.commit(); }
        break;
      case 'replug': {
        this.loose = null;
        if (g.moved) {
          const pin = this.pinAt(e.clientX, e.clientY);
          const other = g.end === 'from' ? g.w.to : g.w.from;
          if (pin && !(pin.part === other.part && pin.pin === other.pin)) {
            g.w[g.end] = { part: pin.part, pin: pin.pin };
            this.renderWires(); this.renderOverlay();
            this.commit();
            break;
          }
        }
        this.renderWires(); this.renderOverlay();
        break;
      }
      case 'act':
        this.partAction(g.part, g.act, 'up', e, g.moved);
        break;
      case 'marquee': {
        if (g.rect) {
          const r = g.rect;
          const hit = this.model.parts.filter((p) => {
            const b = partBounds(p);
            return b.x < r.x + r.w && b.x + b.w > r.x && b.y < r.y + r.h && b.y + b.h > r.y;
          }).map((p) => p.id);
          this.select({ parts: hit });
        }
        this.renderOverlay();
        break;
      }
      default:
    }
  }

  onWheel(e) {
    e.preventDefault();
    const fine = e.deltaMode === 0 && Math.abs(e.deltaY) < 40 && !e.ctrlKey;
    if (fine) {
      // two-finger scroll on a trackpad pans
      if (this.is3d) { this.v3.panPixels(e.deltaX, e.deltaY); return; }
      this.view.x -= e.deltaX; this.view.y -= e.deltaY;
      this.applyView();
    } else {
      const amount = e.ctrlKey ? e.deltaY * 0.01 : Math.sign(e.deltaY) * 0.14;
      this.zoomAt(e.clientX, e.clientY, Math.exp(-amount));
    }
  }

  startPinch() {
    const [a, b] = [...this.pointers.values()];
    this.gesture = null;
    this.cls('panning', false);
    this.pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2, a: Math.atan2(b.y - a.y, b.x - a.x) };
  }

  movePinch() {
    const pts = [...this.pointers.values()];
    if (pts.length < 2) return;
    const [a, b] = pts;
    const d = Math.hypot(a.x - b.x, a.y - b.y), cx = (a.x + b.x) / 2, cy = (a.y + b.y) / 2;
    const ang = Math.atan2(b.y - a.y, b.x - a.x);
    if (this.is3d) {
      // two fingers: slide to pan, spread to zoom, twist to turn the view
      this.v3.panPixels(this.pinch.cx - cx, this.pinch.cy - cy);
      let da = ang - this.pinch.a;
      if (da > Math.PI) da -= Math.PI * 2; else if (da < -Math.PI) da += Math.PI * 2;
      this.v3.orbit(da / 0.0065, 0);
    } else {
      this.view.x += cx - this.pinch.cx; this.view.y += cy - this.pinch.cy;
    }
    if (this.pinch.d > 0) this.zoomAt(cx, cy, d / this.pinch.d);
    this.pinch = { d, cx, cy, a: ang };
  }

  /* ---------------------------------------------------------------- */
  /* Controls that live on parts                                      */
  /* ---------------------------------------------------------------- */

  partAction(part, act, phase, e, moved) {
    const s = this.sim.simOf(part);
    const hold = (key) => {
      if (phase === 'down') { s[key] = true; this.sim.touch(); }
      else if (phase === 'up') { s[key] = false; this.sim.touch(); }
    };
    switch (act) {
      case 'press':
        if (part.props.latch) { if (phase === 'down') { s.pressed = !s.pressed; this.sim.touch(); } }
        else hold('pressed');
        if (phase === 'down' && !this.selParts.has(part.id)) this.select({ parts: [part.id] });
        break;
      case 'en': hold('en'); break;
      case 'boot': hold('boot'); break;
      case 'touch': hold('touching'); break;
      case 'shake': hold('shaking'); break;
      case 'clap':
        // a noise at the sound sensor for as long as the mouse is down on its microphone
        hold('clap');
        if (phase === 'down' && !this.selParts.has(part.id)) this.select({ parts: [part.id] });
        break;
      case 'tag':
        // a card held to the RFID reader for as long as the mouse is down
        hold('held');
        if (phase === 'down' && !this.selParts.has(part.id)) this.select({ parts: [part.id] });
        if (phase !== 'move' && this.opts.onProps) this.opts.onProps(part);
        break;
      case 'motion':
        if (phase === 'down') this.setProp(part, 'motion', true, { commit: false });
        else if (phase === 'up') this.setProp(part, 'motion', false, { commit: false });
        if (phase !== 'move' && this.opts.onProps) this.opts.onProps(part);
        break;
      case 'toggle':
        if (phase === 'down' && !this.selParts.has(part.id)) this.select({ parts: [part.id] });
        if (phase === 'up' && !moved) {
          this.setProp(part, 'pos', Number(part.props.pos) ? 0 : 1);
          if (this.opts.onProps) this.opts.onProps(part);
        }
        break;
      case 'mode':
        // the dial of the multimeter: one click further is the next thing it measures
        if (phase === 'up' && !moved) {
          const modes = Object.keys(DEFS[part.type].props.mode.options);
          this.setProp(part, 'mode', modes[(modes.indexOf(part.props.mode) + 1) % modes.length]);
          if (this.opts.onProps) this.opts.onProps(part);
        }
        break;
      case 'knob': {
        if (phase === 'down') { if (!this.selParts.has(part.id)) this.select({ parts: [part.id] }); return; }
        if (phase === 'up') { this.commit(); return; }
        // angle of the pointer around the knob centre, in the part's own frame
        const k3 = this.is3d ? this.v3.actInfo(part, 'knob') : null;
        const kc = k3 || { x: 20, y: -38 };
        const w = k3 ? this.v3.planePoint(e.clientX, e.clientY, k3.h) : this.toWorld(e.clientX, e.clientY);
        const l = rotate(w.x - part.x, w.y - part.y, 360 - (part.rot || 0));
        let deg = (Math.atan2(l.x - kc.x, -(l.y - kc.y)) * 180) / Math.PI;
        deg = Math.max(-135, Math.min(135, deg));
        const value = Math.round(((deg + 135) / 270) * 100);
        if (value !== part.props.value) {
          this.setProp(part, 'value', value, { commit: false });
          if (this.opts.onProps) this.opts.onProps(part);
        }
        break;
      }
      case 'stick': {
        if (phase === 'down') { if (!this.selParts.has(part.id)) this.select({ parts: [part.id] }); return; }
        let jx = 0, jy = 0;
        if (phase === 'move' || part.props.spring === false) {
          // where the pointer is from the centre of the stick, in the part's own frame
          const k3 = this.is3d ? this.v3.actInfo(part, 'stick') : null;
          const kc = k3 || { x: 40, y: -88 };
          const w = k3 ? this.v3.planePoint(e.clientX, e.clientY, k3.h) : this.toWorld(e.clientX, e.clientY);
          const l = rotate(w.x - part.x, w.y - part.y, 360 - (part.rot || 0));
          jx = (l.x - kc.x) / 30; jy = (l.y - kc.y) / 30;
          const len = Math.hypot(jx, jy);
          if (len > 1) { jx /= len; jy /= len; }
          jx = Math.round(jx * 25) / 25; jy = Math.round(jy * 25) / 25;
          if (phase === 'up' && !moved) return;      // a click leaves a stick without a spring where it is
        }
        if (jx !== s.jx || jy !== s.jy) { s.jx = jx; s.jy = jy; this.sim.touch(); if (this.opts.onProps) this.opts.onProps(part); }
        break;
      }
      case 'dial': {
        // The angle of the pointer around the knob, in the part's own frame. Every 18
        // degrees it has gone is one click of the encoder.
        const k3 = this.is3d ? this.v3.actInfo(part, 'dial') : null;
        const kc = k3 || { x: 40, y: -103 };
        const w = k3 ? this.v3.planePoint(e.clientX, e.clientY, k3.h) : this.toWorld(e.clientX, e.clientY);
        const l = rotate(w.x - part.x, w.y - part.y, 360 - (part.rot || 0));
        const deg = (Math.atan2(l.x - kc.x, -(l.y - kc.y)) * 180) / Math.PI;
        if (phase === 'down') { if (!this.selParts.has(part.id)) this.select({ parts: [part.id] }); this.dial = { last: deg, sum: 0 }; return; }
        if (phase === 'up' || !this.dial) { this.dial = null; return; }
        this.dial.sum += ((deg - this.dial.last + 540) % 360) - 180;
        this.dial.last = deg;
        const clicks = Math.trunc(this.dial.sum / 18);
        if (clicks) {
          this.dial.sum -= clicks * 18;
          s.queue = Math.max(-40, Math.min(40, (s.queue || 0) + clicks));
          if (this.opts.onProps) this.opts.onProps(part);
        }
        break;
      }
      case 'screen': {
        // where the pointer is on the picture of the display, in its pixels
        const S = PG.art.TFT_SCREEN;
        const k3 = this.is3d ? this.v3.actInfo(part, 'screen') : null;
        let at = null;
        if (phase !== 'up') {
          const w = k3 ? this.v3.planePoint(e.clientX, e.clientY, k3.h) : this.toWorld(e.clientX, e.clientY);
          const l = rotate(w.x - part.x, w.y - part.y, 360 - (part.rot || 0));
          at = { x: Math.max(0, Math.min(S.w - 1, Math.round(l.x - S.x))), y: Math.max(0, Math.min(S.h - 1, Math.round(l.y - S.y))) };
        }
        if (phase === 'down' && !this.selParts.has(part.id)) this.select({ parts: [part.id] });
        const was = s.touch;
        s.touch = at;
        // pressing and letting go move the T_IRQ pin; sliding the finger does not
        if (!was !== !at) { this.sim.touch(); if (this.opts.onProps) this.opts.onProps(part); }
        break;
      }
      default: {
        // a key of the keypad: key0 at the top left to key15 at the bottom right
        const key = /^key(\d+)$/.exec(act);
        if (!key || phase === 'move') break;
        const bit = 1 << Number(key[1]);
        s.down = phase === 'down' ? (s.down || 0) | bit : (s.down || 0) & ~bit;
        this.sim.touch();
        if (phase === 'down' && !this.selParts.has(part.id)) this.select({ parts: [part.id] });
        if (this.opts.onProps) this.opts.onProps(part);
      }
    }
  }
}

PG.workbench = { WIRE_COLORS, cablePath, Workbench };
})(globalThis.PG = globalThis.PG || {});

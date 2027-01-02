// bench3d.js
// The bench as a lit 3D scene. This file only draws and measures: it mirrors the model the
// workbench owns (parts, wires, selection, the wire being drawn) once per frame and answers
// questions such as "what is under the pointer" or "where on the bench is this pixel".
// All editing still happens in workbench.js, in the same flat coordinates as the 2D view.
//
// Scene axes: bench x is three.js x, bench y is three.js z, height is three.js y.

(function (PG) {
'use strict';

const THREE = globalThis.THREE;
const { DEFS, PITCH, rotate, formatOhms, formatFarads, defaultProps } = PG.parts;
const { buildPart, shapeKey, BOARD_TOP, mat } = PG.models3d;

const DEG = Math.PI / 180;
const WIRE_R = 2.5;
const FOV = 30;
const UP = new THREE.Vector3(0, 1, 0);
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

const BEAD_GAP = 30;              // how far apart the beads of a current run
const BEAD_LIFT = 3;              // how far above a surface the middle of a bead runs: it rests on it
// The speed of the beads grows with the logarithm of the current, so µA and A both read well.
const beadSpeed = (amps) => Math.min(170, 14 + 58 * Math.log10(1 + Math.abs(amps) / 0.0005));

const WIRE_HEX = { red: '#e23b30', black: '#2b2e33', yellow: '#f2c21a', green: '#2fa84f', blue: '#2f72e3', orange: '#f0861a', purple: '#9b59d6', white: '#eef1f4' };

function cssVar(name, fallback) {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return v || fallback;
}

// The way a current takes over a part from one of its pins to another, when the model does
// not say: up at the first pin, over whatever of the part stands between the two, down again.
function overTop(m, a, b) {
  const t = m.top, out = [[a.x, a.y, a.z]];
  const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / 2));
  for (let n = 0; n <= steps; n++) {
    const x = a.x + ((b.x - a.x) * n) / steps, z = a.z + ((b.z - a.z) * n) / steps;
    const i = Math.floor((x - t.x0) / t.cell), j = Math.floor((z - t.z0) / t.cell);
    const h = i >= 0 && j >= 0 && i < t.cols && j < t.rows ? t.data[j * t.cols + i] : 0;
    out.push([x, Math.max(a.y, b.y, h) + BEAD_LIFT, z]);
  }
  out.push([b.x, b.y, b.z]);
  return out;
}

// Where the middle of a part's model sits relative to its origin, so new parts land under the pointer.
const footCache = {};
function footprintCentre(type) {
  if (!footCache[type]) {
    const m = buildPart({ id: '_probe', type, x: 0, y: 0, rot: 0, props: defaultProps(type) });
    footCache[type] = { x: (m.box.min.x + m.box.max.x) / 2, y: (m.box.min.z + m.box.max.z) / 2 };
    m.dispose();
  }
  return footCache[type];
}

class Bench3D {
  static footprint(type) { return footprintCentre(type); }

  constructor(canvas, labelLayer, wb) {
    this.canvas = canvas;
    this.labelLayer = labelLayer;
    this.wb = wb;
    this.visible = false;
    this.needs = 3;
    this.animating = false;
    this.partRecs = new Map();
    this.wireRecs = new Map();
    this.labelEls = new Map();
    this.handles = [];
    this.hoverPin = null;
    this.size = { w: 1, h: 1 };
    this.cam = { tx: 300, tz: 150, az: -0.16, el: 0.66, dist: 1500 };
    this.fitted = false;

    let renderer;
    try {
      renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    } catch (_) {
      // some drivers refuse the nicer settings: ask again for the plainest surface there is
      renderer = new THREE.WebGLRenderer({ canvas, antialias: false, failIfMajorPerformanceCaveat: false });
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.toneMapping = THREE.NoToneMapping;
    this.renderer = renderer;

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(FOV, 1, 10, 20000);
    this.raycaster = new THREE.Raycaster();
    this.ndc = new THREE.Vector2();

    this.setEnvironment();
    this.scene.environmentIntensity = 0.72;

    // one sun-like lamp for highlights and shadows, soft light from everywhere else
    this.hemi = new THREE.HemisphereLight(0xffffff, 0x8d949c, 0.2);
    this.scene.add(this.hemi);
    this.key = new THREE.DirectionalLight(0xfff6ea, 1.3);
    this.key.castShadow = true;
    this.key.shadow.mapSize.set(2048, 2048);
    this.key.shadow.bias = -0.0005;
    this.key.shadow.normalBias = 0.6;
    this.key.shadow.radius = 4;
    this.scene.add(this.key, this.key.target);
    this.lightDir = new THREE.Vector3(-0.5, 1, 0.42).normalize();

    // the mat: a flat colour with the same dot grid as the 2D bench, plus a layer that only shows shadows
    this.gridCanvas = document.createElement('canvas');
    this.gridCanvas.width = this.gridCanvas.height = 64;
    this.gridTex = new THREE.CanvasTexture(this.gridCanvas);
    this.gridTex.colorSpace = THREE.SRGBColorSpace;
    this.gridTex.wrapS = this.gridTex.wrapT = THREE.RepeatWrapping;
    this.gridTex.repeat.set(1000, 1000);
    this.gridTex.anisotropy = renderer.capabilities.getMaxAnisotropy();
    const matGeo = new THREE.PlaneGeometry(20000, 20000);
    matGeo.rotateX(-Math.PI / 2);
    this.floor = new THREE.Mesh(matGeo, new THREE.MeshBasicMaterial({ map: this.gridTex }));
    this.floor.position.y = -0.05;
    this.shadowFloor = new THREE.Mesh(matGeo, new THREE.ShadowMaterial({ opacity: 0.26 }));
    this.shadowFloor.receiveShadow = true;
    this.scene.add(this.floor, this.shadowFloor);
    this.scene.fog = new THREE.Fog(0xffffff, 1000, 8000);

    this.partsRoot = new THREE.Group();
    this.wiresRoot = new THREE.Group();
    this.overlayRoot = new THREE.Group();
    this.scene.add(this.partsRoot, this.wiresRoot, this.overlayRoot);

    // moving beads that show current
    this.flow = new THREE.InstancedMesh(new THREE.SphereGeometry(3.1, 12, 8), new THREE.MeshBasicMaterial({ color: '#fffbe6' }), 1200);
    this.flowOff = new Map();
    this.paths = new Map();          // the currents that are not in a wire: key -> path on the bench
    this.pathsOf = null;             // the answer of sim.flows() they were made from
    this.layoutRev = 0;              // counts up whenever a part is built, moved or taken away
    this.flow.frustumCulled = false;
    this.flow.count = 0;
    this.flow.raycast = () => {};
    // a dark rim around every bead, the far side of a slightly larger ball: a pale bead
    // would be lost on the breadboard without it
    this.flowRim = new THREE.InstancedMesh(new THREE.SphereGeometry(3.85, 12, 8), new THREE.MeshBasicMaterial({ color: '#1d2126', side: THREE.BackSide }), 1200);
    this.flowRim.instanceMatrix = this.flow.instanceMatrix;
    this.flowRim.frustumCulled = false;
    this.flowRim.count = 0;
    this.flowRim.raycast = () => {};
    this.scene.add(this.flow, this.flowRim);

    this.housingGeo = { 14: new THREE.BoxGeometry(7, 14, 7), 20: new THREE.BoxGeometry(7, 20, 7) };
    this.hotMat = new THREE.MeshStandardMaterial({ color: '#ff3b30', emissive: '#ff2a1f', emissiveIntensity: 1.6, roughness: 0.4 });
    this.outlineMat = new THREE.MeshBasicMaterial({ color: '#b5541c', transparent: true, opacity: 0.4, depthWrite: false });
    this.draftMat = new THREE.MeshBasicMaterial({ color: '#b5541c', transparent: true, opacity: 0.85 });
    this.stripMat = new THREE.MeshBasicMaterial({ color: '#b5541c', transparent: true, opacity: 0.3, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -6, polygonOffsetUnits: -6 });
    // the halo of a wire that is joined to the picked pin or the selected wire, fainter than a selected one
    this.netMat = new THREE.MeshBasicMaterial({ color: '#b5541c', transparent: true, opacity: 0.26, depthWrite: false });
    this.netStrips = [];
    this.lineMat = new THREE.LineBasicMaterial({ color: '#b5541c', transparent: true, opacity: 0.95 });
    this.armMat = new THREE.LineBasicMaterial({ color: '#b5541c', transparent: true, opacity: 0.9, depthTest: false, depthWrite: false });
    this.sprites = [];
    this.spriteTex = {};
    this.draft = null;
    this.strip = null;
    this.marquee = null;
    this.arm = null;

    this.applyTheme();
    this.themeWatch = new MutationObserver(() => this.applyTheme());
    this.themeWatch.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    if (window.matchMedia) {
      const mq = window.matchMedia('(prefers-color-scheme: dark)');
      if (mq.addEventListener) mq.addEventListener('change', () => this.applyTheme());
    }
    canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); this.wb.on3DLost(); });
    canvas.addEventListener('webglcontextrestored', () => {
      // everything that lived on the graphics card is gone: make the reflections and the parts again
      this.setEnvironment();
      this.rebuildAll();
      this.wb.on3DRestored();
    });
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => this.rebuildAll());
  }

  /* ---------------------------------------------------------------- */
  /* Look                                                             */
  /* ---------------------------------------------------------------- */

  // A small studio of bright panels. Shiny parts mirror it, which is where the glints come from.
  contextLost() { return this.renderer.getContext().isContextLost(); }

  // Reflections are a nicety: without them the bench still works, only duller.
  setEnvironment() {
    try {
      const old = this.scene.environment;
      this.scene.environment = this.makeEnvironment();
      if (old) old.dispose();
    } catch (err) {
      console.warn('The 3D bench runs without reflections.', err);
      this.scene.environment = null;
    }
  }

  makeEnvironment() {
    const pm = new THREE.PMREMGenerator(this.renderer);
    const room = new THREE.Scene();
    // a bright ceiling, dimmer walls and a dark floor give even white parts some shading
    const face = (v) => new THREE.MeshBasicMaterial({ color: new THREE.Color(v, v, v * 1.03), side: THREE.BackSide });
    const shell = new THREE.Mesh(new THREE.BoxGeometry(40, 24, 40), [face(0.34), face(0.4), face(0.82), face(0.12), face(0.3), face(0.44)]);
    shell.position.y = 6;
    room.add(shell);
    const panel = (w, h, x, y, z, power, color = 0xffffff) => {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(power), side: THREE.DoubleSide }));
      m.position.set(x, y, z);
      m.lookAt(0, 0, 0);
      room.add(m);
    };
    panel(9, 6, -7, 12, 6, 12);               // the main softbox, above and to the left
    panel(3, 12, 15, 7, -6, 8, 0xc4d9ff);     // a cool strip on the right
    panel(16, 2.4, 0, 9, -17, 7, 0xffe3c6);   // a warm strip at the back
    panel(5, 5, -4, 17.5, 9, 8);              // a lamp in the ceiling, towards the front
    panel(2, 2, 9, 14, 10, 20);               // a small hard lamp: the sharp glint on metal and glass
    const target = pm.fromScene(room, 0.03);
    room.traverse((o) => {
      if (o.geometry) o.geometry.dispose();
      for (const m of [].concat(o.material || [])) m.dispose();
    });
    pm.dispose();
    return target.texture;
  }

  applyTheme() {
    const bench = cssVar('--bench', '#dbe2e9');
    const grid = cssVar('--grid', '#b1bdc9');
    const accent = cssVar('--accent', '#b5541c');
    const dark = new THREE.Color(bench).getHSL({}).l < 0.4;
    this.dark = dark;
    this.accent = accent;
    const g = this.gridCanvas.getContext('2d');
    g.fillStyle = bench; g.fillRect(0, 0, 64, 64);
    g.fillStyle = grid;
    for (const [x, y] of [[0, 0], [64, 0], [0, 64], [64, 64]]) { g.beginPath(); g.arc(x, y, 3.6, 0, 7); g.fill(); }
    this.gridTex.needsUpdate = true;
    this.scene.background = new THREE.Color(bench);
    this.scene.fog.color.set(bench);
    this.shadowFloor.material.opacity = dark ? 0.5 : 0.26;
    this.scene.environmentIntensity = dark ? 0.6 : 0.72;
    this.key.intensity = dark ? 1.15 : 1.3;
    for (const m of [this.outlineMat, this.draftMat, this.stripMat, this.netMat, this.lineMat, this.armMat]) m.color.set(accent);
    for (const t of Object.values(this.spriteTex)) t.dispose();
    this.spriteTex = {};
    for (const s of this.sprites) s.userData.kind = null;
    this.invalidate(4);
  }

  spriteTexture(kind) {
    if (this.spriteTex[kind]) return this.spriteTex[kind];
    const cv = document.createElement('canvas');
    cv.width = cv.height = 64;
    const g = cv.getContext('2d');
    const a = this.accent;
    g.lineWidth = 7;
    if (kind === 'end' || kind === 'bend') {
      g.fillStyle = '#ffffff'; g.strokeStyle = a;
      g.beginPath(); g.arc(32, 32, kind === 'end' ? 23 : 20, 0, 7); g.fill(); g.stroke();
    } else if (kind === 'mid') {
      g.fillStyle = a; g.beginPath(); g.arc(32, 32, 24, 0, 7); g.fill();
      g.strokeStyle = '#ffffff'; g.lineWidth = 6; g.lineCap = 'round';
      g.beginPath(); g.moveTo(20, 32); g.lineTo(44, 32); g.moveTo(32, 20); g.lineTo(32, 44); g.stroke();
    } else if (kind === 'ring') {
      g.strokeStyle = a; g.beginPath(); g.arc(32, 32, 25, 0, 7); g.stroke();
      g.fillStyle = 'rgba(255,255,255,0.28)'; g.fill();
    } else if (kind === 'picked') {
      g.fillStyle = a; g.beginPath(); g.arc(32, 32, 26, 0, 7); g.fill();
      g.fillStyle = '#ffffff'; g.beginPath(); g.arc(32, 32, 9, 0, 7); g.fill();
    } else if (kind === 'dot') {
      g.fillStyle = a; g.beginPath(); g.arc(32, 32, 20, 0, 7); g.fill();
    }
    const t = new THREE.CanvasTexture(cv);
    t.colorSpace = THREE.SRGBColorSpace;
    this.spriteTex[kind] = t;
    return t;
  }

  invalidate(frames = 2) { this.needs = Math.max(this.needs, frames); }

  setVisible(on) {
    this.visible = on;
    this.canvas.style.display = on ? 'block' : 'none';
    this.labelLayer.style.display = on ? 'block' : 'none';
    if (on) { this.resize(); this.invalidate(4); return; }
    // a hidden view keeps no beads
    this.paths.clear();
    this.pathsOf = null;
    this.flow.count = this.flowRim.count = 0;
  }

  resize() {
    const w = this.canvas.clientWidth, h = this.canvas.clientHeight;
    if (w < 2 || h < 2) return false;
    if (w !== this.size.w || h !== this.size.h) {
      this.size = { w, h };
      this.renderer.setSize(w, h, false);
      this.camera.aspect = w / h;
      this.updateCamera();
    }
    return true;
  }

  rebuildAll() {
    for (const rec of this.partRecs.values()) rec.key = null;
    this.invalidate(4);
  }

  /* ---------------------------------------------------------------- */
  /* Camera                                                           */
  /* ---------------------------------------------------------------- */

  updateCamera() {
    const c = this.cam;
    c.el = clamp(c.el, 0.04, 1.28);
    c.dist = clamp(c.dist, 160, 9000);
    const se = Math.sin(c.el), ce = Math.cos(c.el);
    this.camera.position.set(c.tx + c.dist * se * Math.sin(c.az), c.dist * ce, c.tz + c.dist * se * Math.cos(c.az));
    this.camera.lookAt(c.tx, 0, c.tz);
    this.camera.near = Math.max(8, c.dist * 0.03);
    this.camera.far = c.dist * 6 + 4000;
    this.camera.updateProjectionMatrix();
    this.camera.updateMatrixWorld(true);
    this.scene.fog.near = c.dist * 1.7;
    this.scene.fog.far = c.dist * 5.5 + 2000;
    this.invalidate();
  }

  rect() { return this.canvas.getBoundingClientRect(); }

  setRay(cx, cy) {
    const r = this.rect();
    this.ndc.set(((cx - r.left) / r.width) * 2 - 1, -((cy - r.top) / r.height) * 2 + 1);
    this.raycaster.setFromCamera(this.ndc, this.camera);
    return this.raycaster.ray;
  }

  // Where the line of sight through a pixel meets the horizontal plane at height h.
  planePoint(cx, cy, h = 0) {
    const ray = this.setRay(cx, cy);
    const o = ray.origin, d = ray.direction;
    const t = d.y < -1e-4 ? Math.min((h - o.y) / d.y, 30000) : 30000;
    return { x: o.x + d.x * t, y: o.z + d.z * t, h };
  }

  // The same, but landing on top of a breadboard where there is one.
  surfacePoint(cx, cy) {
    for (const p of this.wb.model.parts) {
      if (!DEFS[p.type].isBoard) continue;
      const pt = this.planePoint(cx, cy, BOARD_TOP);
      if (this.onBoard(p, pt.x, pt.y)) return pt;
    }
    return this.planePoint(cx, cy, 0);
  }

  onBoard(board, x, y) {
    const b = DEFS[board.type].box;
    const l = rotate(x - board.x, y - board.y, 360 - (board.rot || 0));
    return l.x >= b.x && l.x <= b.x + b.w && l.y >= b.y && l.y <= b.y + b.h;
  }

  surfaceHeight(x, y) {
    for (const p of this.wb.model.parts) if (DEFS[p.type].isBoard && this.onBoard(p, x, y)) return BOARD_TOP;
    return 0;
  }

  // Screen position of a point in the scene, in client pixels. z > 1 means behind the camera.
  project(v) {
    const p = this._proj || (this._proj = new THREE.Vector3());
    p.copy(v).project(this.camera);
    const r = this.rect();
    return { x: r.left + (p.x * 0.5 + 0.5) * r.width, y: r.top + (-p.y * 0.5 + 0.5) * r.height, z: p.z };
  }

  // Pixels per bench unit at a point in the scene.
  scaleAt(v) {
    const fwd = this._fwd || (this._fwd = new THREE.Vector3());
    this.camera.getWorldDirection(fwd);
    const depth = Math.max(1, (v.x - this.camera.position.x) * fwd.x + (v.y - this.camera.position.y) * fwd.y + (v.z - this.camera.position.z) * fwd.z);
    return this.size.h / (2 * Math.tan((FOV * DEG) / 2) * depth);
  }

  zoomAt(cx, cy, factor) {
    const before = this.planePoint(cx, cy);
    this.cam.dist = clamp(this.cam.dist / factor, 160, 9000);
    this.updateCamera();
    const after = this.planePoint(cx, cy);
    this.cam.tx += before.x - after.x; this.cam.tz += before.y - after.y;
    this.updateCamera();
  }

  zoomBy(factor) {
    const r = this.rect();
    this.zoomAt(r.left + r.width / 2, r.top + r.height / 2, factor);
  }

  panStart(cx, cy) { this.panFrom = this.planePoint(cx, cy); }

  panMove(cx, cy) {
    const now = this.planePoint(cx, cy);
    this.cam.tx += this.panFrom.x - now.x; this.cam.tz += this.panFrom.y - now.y;
    this.updateCamera();
  }

  panPixels(dx, dy) {
    const r = this.rect();
    const a = this.planePoint(r.left + r.width / 2, r.top + r.height / 2);
    const b = this.planePoint(r.left + r.width / 2 + dx, r.top + r.height / 2 + dy);
    this.cam.tx += b.x - a.x; this.cam.tz += b.y - a.y;
    this.updateCamera();
  }

  orbit(dx, dy) {
    this.cam.az -= dx * 0.0065;
    this.cam.el -= dy * 0.0055;
    this.updateCamera();
  }

  viewCentre() {
    const r = this.rect();
    return this.surfacePoint(r.left + r.width / 2, r.top + r.height / 2);
  }

  // Frames everything on the bench, keeping the current viewing angle.
  fit(resetAngle = false) {
    if (!this.resize()) return;
    const b = this.wb.contentBounds();
    const c = this.cam;
    if (resetAngle) { c.az = -0.16; c.el = 0.66; }
    c.tx = b.x + b.w / 2; c.tz = b.y + b.h / 2;
    const corners = [];
    for (const x of [b.x, b.x + b.w]) for (const z of [b.y, b.y + b.h]) for (const y of [0, 48]) corners.push(new THREE.Vector3(x, y, z));
    const { w, h } = this.size;
    // leave room for the bar at the top and the hint and buttons at the bottom
    const x0 = -1 + 36 / w, x1 = 1 - 36 / w, y0 = -1 + 104 / h, y1 = 1 - 112 / h;
    const minDist = h / (2 * Math.tan((FOV * DEG) / 2) * 1.6);
    const v = new THREE.Vector3();
    const span = () => {
      let ax = 1e9, bx = -1e9, ay = 1e9, by = -1e9;
      for (const p of corners) {
        v.copy(p).project(this.camera);
        ax = Math.min(ax, v.x); bx = Math.max(bx, v.x); ay = Math.min(ay, v.y); by = Math.max(by, v.y);
      }
      return { ax, bx, ay, by };
    };
    for (let i = 0; i < 7; i++) {
      this.updateCamera();
      let s = span();
      c.dist = clamp(c.dist * Math.max((s.bx - s.ax) / (x1 - x0), (s.by - s.ay) / (y1 - y0)), minDist, 9000);
      this.updateCamera();
      s = span();
      const r = this.rect();
      const ox = ((s.ax + s.bx) / 2 - (x0 + x1) / 2) * 0.5 * r.width, oy = -((s.ay + s.by) / 2 - (y0 + y1) / 2) * 0.5 * r.height;
      const p0 = this.planePoint(r.left + r.width / 2, r.top + r.height / 2);
      const p1 = this.planePoint(r.left + r.width / 2 + ox, r.top + r.height / 2 + oy);
      c.tx += p1.x - p0.x; c.tz += p1.y - p0.y;
    }
    this.updateCamera();
    this.fitted = true;
  }

  /* ---------------------------------------------------------------- */
  /* Mirroring the model                                              */
  /* ---------------------------------------------------------------- */

  // Which breadboard, if any, a part is plugged into.
  boardUnder(part, boards) {
    const def = DEFS[part.type];
    for (const bb of boards) {
      const hole = DEFS[bb.type].holeAt;
      for (const pin of def.pins) {
        const r = rotate(pin.x, pin.y, part.rot || 0);
        const l = rotate(part.x + r.x - bb.x, part.y + r.y - bb.y, 360 - (bb.rot || 0));
        if (hole(l.x, l.y)) return bb;
      }
    }
    return null;
  }

  syncParts(dt) {
    const wb = this.wb;
    const parts = wb.model.parts;
    const boards = parts.filter((p) => DEFS[p.type].isBoard);
    const seen = new Set();
    for (const p of parts) {
      seen.add(p.id);
      let rec = this.partRecs.get(p.id);
      const key = shapeKey(p);
      if (!rec || rec.key !== key) {
        const old = rec;
        if (old) { this.partsRoot.remove(old.m.group); old.m.dispose(); }
        const m = buildPart(p);
        m.group.matrixAutoUpdate = false;
        rec = { id: p.id, key, m, part: p, shown: old ? old.shown : undefined, selBox: null, propsKey: '' };
        rec.centre = m.box.getCenter(new THREE.Vector3());
        this.partsRoot.add(m.group);
        this.partRecs.set(p.id, rec);
        this.layoutRev++;
        this.invalidate(3);
      }
      rec.part = p;
      const isBoard = !!DEFS[p.type].isBoard;
      const under = isBoard ? null : this.boardUnder(p, boards);
      rec.board = under ? under.id : null;
      rec.elev = under ? BOARD_TOP : 0;
      const pk = JSON.stringify(p.props);
      if (pk !== rec.propsKey) { rec.propsKey = pk; this.invalidate(); }
    }
    for (const [id, rec] of this.partRecs) {
      if (seen.has(id)) continue;
      this.partsRoot.remove(rec.m.group);
      rec.m.dispose();
      this.partRecs.delete(id);
      this.layoutRev++;
      this.invalidate(3);
    }

    // transforms. A part that is being turned by hand is drawn where the workbench has it for
    // now: turned about the upright axis through its middle, and a little off the bench.
    const tn = wb.turn;
    const cos = tn ? Math.cos(tn.angle * DEG) : 1, sin = tn ? Math.sin(tn.angle * DEG) : 0;
    const pos = new THREE.Vector3(), quat = new THREE.Quaternion(), spin = new THREE.Quaternion();
    if (tn) spin.setFromAxisAngle(UP, -tn.angle * DEG);
    let moving = false;
    for (const rec of this.partRecs.values()) {
      const p = rec.part, g = rec.m.group;
      if (rec.shown === undefined) rec.shown = rec.elev;
      const de = rec.elev - rec.shown;
      if (Math.abs(de) > 0.2) { rec.shown += de * Math.min(1, dt / 70 || 1); moving = true; } else rec.shown = rec.elev;
      pos.set(p.x, rec.shown, p.y);
      quat.setFromAxisAngle(UP, -(p.rot || 0) * DEG);
      if (tn && tn.ids.has(p.id)) {
        const x = p.x - tn.cx, z = p.y - tn.cy;
        pos.set(tn.cx + x * cos - z * sin + tn.dx, rec.shown + tn.lift, tn.cy + x * sin + z * cos + tn.dy);
        quat.premultiply(spin);
      }
      if (!g.position.equals(pos) || !g.quaternion.equals(quat)) {
        g.position.copy(pos); g.quaternion.copy(quat);
        g.updateMatrix();
        this.layoutRev++;
        this.invalidate();
      }
    }
    if (moving) this.animating = true;
  }

  // Where a wire meets a pin: the foot of its plug, and which way is "up" for that part right now.
  // A pin under the body of its part has its plug next to the body (models3d.js finds the
  // spot); `lead` is then the pin itself. With asPlug false the answer is always the pin.
  attach(ref, asPlug = true) {
    const rec = this.partRecs.get(ref.part);
    const up = new THREE.Vector3(0, 1, 0);
    if (!rec) return { base: new THREE.Vector3(), up, style: 'leg', hh: 14, off: 1 };
    const pl = rec.m.pinLocal(ref.pin) || { x: 0, y: 0, z: 0, style: 'leg' };
    const at = asPlug && pl.plug ? pl.plug : pl;
    const base = new THREE.Vector3(at.x, pl.y, at.z).applyMatrix4(rec.m.group.matrix);
    up.applyQuaternion(rec.m.group.quaternion);
    const end = { base, up, style: pl.style, hh: pl.style === 'leg' ? 14 : 20, off: pl.style === 'post' ? 0 : 1.2 };
    if (at !== pl) end.lead = new THREE.Vector3(pl.x, pl.y, pl.z).applyMatrix4(rec.m.group.matrix);
    return end;
  }

  // A loose end. One held at the pointer (pt.tip) hangs exactly where the pointer is.
  freeEnd(pt, lift = 22) {
    const h = pt.h === undefined ? this.surfaceHeight(pt.x, pt.y) : pt.h;
    return { base: new THREE.Vector3(pt.x, pt.tip ? h : h + lift, pt.y), up: new THREE.Vector3(0, 1, 0), style: 'free', hh: 14, off: 0 };
  }

  // The point on the pointer's ray that floats `lift` above the surface under the pointer:
  // where the tip of a plug is while it is carried to another pin.
  hoverPoint(cx, cy, lift = 10) {
    const pt = this.planePoint(cx, cy, this.surfacePoint(cx, cy).h + lift);
    pt.tip = true;
    return pt;
  }

  // How high the parts stand at a spot on the bench.
  heightAt(x, z) {
    let top = 0;
    for (const rec of this.partRecs.values()) {
      const t = rec.m.top, g = rec.m.group, q = g.quaternion;
      if (!t) continue;
      const dx = x - g.position.x, dz = z - g.position.z;
      const cos = 1 - 2 * q.y * q.y, sin = 2 * q.y * q.w;
      const i = Math.floor((dx * cos - dz * sin - t.x0) / t.cell), j = Math.floor((dx * sin + dz * cos - t.z0) / t.cell);
      if (i < 0 || j < 0 || i >= t.cols || j >= t.rows) continue;
      const h = t.data[j * t.cols + i];
      if (h > 0 && h + g.position.y > top) top = h + g.position.y;
    }
    return top;
  }

  // Leads a cable over whatever stands in its way. `base` is the cable as it would hang over
  // an empty bench; the answer is the same points, raised where needed, or `base` itself.
  overParts(base, a, b) {
    const n = base.length, need = new Float32Array(n), lift = new Float32Array(n);
    const atPlug = (p, e) => Math.hypot(p.x - e.base.x, p.z - e.base.z) < 8;
    let any = false;
    for (let i = 1; i < n - 1; i++) {
      const p = base[i];
      if (atPlug(p, a) || atPlug(p, b)) continue;       // a cable comes straight out of its plug
      const h = this.heightAt(p.x, p.z) + WIRE_R + 1.5 - p.y;
      if (h > 0.05) { need[i] = lift[i] = h; any = true; }
    }
    if (!any) return base;
    // no steps: the cable climbs and comes down at a slope
    for (let i = 1; i < n - 1; i++) lift[i] = Math.max(lift[i], lift[i - 1] - 0.9 * base[i].distanceTo(base[i - 1]));
    for (let i = n - 2; i > 0; i--) lift[i] = Math.max(lift[i], lift[i + 1] - 0.9 * base[i].distanceTo(base[i + 1]));
    for (let pass = 0; pass < 2; pass++) {
      let prev = lift[0];
      for (let i = 1; i < n - 1; i++) { const cur = lift[i]; lift[i] = Math.max(need[i], (prev + 2 * cur + lift[i + 1]) / 4); prev = cur; }
    }
    return base.map((p, i) => (lift[i] > 0 ? new THREE.Vector3(p.x, p.y + lift[i], p.z) : p));
  }

  // The control points of a cable between two ends, by way of its bends.
  wirePath(a, b, bends, openEnd = false) {
    const a1 = a.base.clone().addScaledVector(a.up, a.off + a.hh);
    const b1 = openEnd ? b.base.clone() : b.base.clone().addScaledVector(b.up, b.off + b.hh);
    const ctrl = [a1, a1.clone().addScaledVector(a.up, 7)];
    const stations = [0];
    if (!bends.length) {
      const d = Math.hypot(a1.x - b1.x, a1.z - b1.z);
      const mid = a1.clone().add(b1).multiplyScalar(0.5);
      mid.y = Math.max(a1.y, b1.y) + clamp(4 + d * 0.1, 7, 40);
      ctrl.push(mid);
    } else {
      for (const pt of bends) { stations.push(ctrl.length); ctrl.push(new THREE.Vector3(pt.x, Math.max(this.surfaceHeight(pt.x, pt.y), this.heightAt(pt.x, pt.y)) + 6, pt.y)); }
    }
    if (!openEnd) ctrl.push(b1.clone().addScaledVector(b.up, 7));
    stations.push(ctrl.length);
    ctrl.push(b1);
    return { ctrl, stations };
  }

  wireMaterial(color, hot) {
    if (hot) return this.hotMat;
    return mat(WIRE_HEX[color] || WIRE_HEX.green, { rough: 0.4, clearcoat: 0.3 });
  }

  housing(end) {
    const m = new THREE.Mesh(this.housingGeo[end.hh], mat('#1a1b1e', { rough: 0.45 }));
    m.position.copy(end.base).addScaledVector(end.up, end.off + end.hh / 2);
    m.quaternion.setFromUnitVectors(UP, end.up);
    m.castShadow = true; m.receiveShadow = true;
    if (!end.lead) return m;
    // the pin is under the body of its part: a bare lead runs from it to the plug
    const g = new THREE.Group();
    const from = end.lead.clone().addScaledVector(end.up, 1.4), to = end.base.clone().addScaledVector(end.up, 1.4);
    const lead = new THREE.Mesh(new THREE.CylinderGeometry(1.1, 1.1, from.distanceTo(to), 8), mat('#c9ced4', { rough: 0.3, metal: 0.9 }));
    lead.position.copy(from).add(to).multiplyScalar(0.5);
    lead.quaternion.setFromUnitVectors(UP, to.clone().sub(from).normalize());
    lead.castShadow = true;
    g.add(m, lead);
    return g;
  }

  syncWires() {
    const wb = this.wb, sim = wb.sim;
    const live = sim.state !== 'stopped';
    const seen = new Set();
    for (const w of wb.model.wires) {
      seen.add(w.id);
      const loose = wb.loose && wb.loose.wire === w.id ? wb.loose : null;
      const looseEnd = loose ? (loose.pin ? this.attach(loose.pin) : this.freeEnd(loose.pos)) : null;
      const a = loose && loose.end === 'from' ? looseEnd : this.attach(w.from);
      const b = loose && loose.end === 'to' ? looseEnd : this.attach(w.to);
      const cur = live ? sim.wireCurrent.get(w.id) : null;
      const hot = !!cur && Math.abs(cur.peak) > 0.5;
      const sel = wb.selWire === w.id;
      const joined = !sel && !!wb.net && wb.net.wires.has(w.id);
      const path = this.wirePath(a, b, wb.bends(w));
      let key = w.color + (hot ? 'H' : '') + (sel ? 'S' : '') + (joined ? 'N' : '');
      for (const v of path.ctrl) key += `;${v.x.toFixed(1)},${v.y.toFixed(1)},${v.z.toFixed(1)}`;
      let rec = this.wireRecs.get(w.id);
      // the cable over an empty bench, as closely spaced points; then led over what is in its way
      let base = rec && rec.key === key ? rec.base : null, at = base ? rec.at : null;
      if (!base) {
        // a point about every 6 units along each stretch; at[i] is where control point i went
        const through = new THREE.CatmullRomCurve3(path.ctrl, false, 'centripetal'), last = path.ctrl.length - 1;
        base = [path.ctrl[0].clone()];
        at = [0];
        for (let k = 0; k < last; k++) {
          const steps = clamp(Math.ceil(path.ctrl[k].distanceTo(path.ctrl[k + 1]) / 6), 1, 60);
          for (let j = 1; j <= steps; j++) base.push(through.getPoint((k + j / steps) / last));
          at.push(base.length - 1);
        }
      }
      const pts = this.overParts(base, a, b);
      if (rec && rec.key === key && rec.pts.length === pts.length && rec.pts.every((p, i) => Math.abs(p.y - pts[i].y) < 0.25)) continue;
      if (rec) this.dropWire(rec);
      const curve = new THREE.CatmullRomCurve3(pts, false, 'centripetal');
      const len = curve.getLength();
      const group = new THREE.Group();
      const tube = new THREE.Mesh(new THREE.TubeGeometry(curve, clamp(Math.round(len / 5), 18, 110), WIRE_R, 8, false), this.wireMaterial(w.color, hot));
      tube.castShadow = true;        // a cable this thin only shadows itself badly, so it receives none
      group.add(tube, this.housing(a), this.housing(b));
      if (sel || joined) {
        const halo = new THREE.Mesh(new THREE.TubeGeometry(curve, clamp(Math.round(len / 6), 16, 90), WIRE_R + 2.2, 8, false), sel ? this.outlineMat : this.netMat);
        halo.renderOrder = 4;
        halo.raycast = () => {};
        group.add(halo);
      }
      this.wiresRoot.add(group);
      const tip = (e) => e.base.clone().addScaledVector(e.up, e.off);
      rec = { id: w.id, key, base, at, pts, group, tube, curve, len, ctrl: path.ctrl, stations: path.stations, samples: curve.getPoints(48), plugs: { from: [tip(a), path.ctrl[0]], to: [tip(b), path.ctrl[path.ctrl.length - 1]] } };
      this.wireRecs.set(w.id, rec);
      this.invalidate();
    }
    for (const [id, rec] of this.wireRecs) {
      if (seen.has(id)) continue;
      this.dropWire(rec);
      this.wireRecs.delete(id);
      this.invalidate();
    }
  }

  dropWire(rec) {
    this.wiresRoot.remove(rec.group);
    rec.group.traverse((o) => { if (o.geometry && !Object.values(this.housingGeo).includes(o.geometry)) o.geometry.dispose(); });
  }

  /* ---------------------------------------------------------------- */
  /* Selection frames, handles and other overlays                     */
  /* ---------------------------------------------------------------- */

  sprite(i, kind, pos, px, worldSized) {
    let s = this.sprites[i];
    if (!s) {
      s = new THREE.Sprite(new THREE.SpriteMaterial({ depthTest: false, depthWrite: false, transparent: true }));
      s.renderOrder = 30;
      s.raycast = () => {};
      this.overlayRoot.add(s);
      this.sprites[i] = s;
    }
    if (s.userData.kind !== kind) { s.material.map = this.spriteTexture(kind); s.material.needsUpdate = true; s.userData.kind = kind; }
    s.material.sizeAttenuation = !!worldSized;
    s.position.copy(pos);
    const size = worldSized ? px : (px / this.size.h) * 2 * Math.tan((FOV * DEG) / 2);
    s.scale.set(size, size, 1);
    s.visible = true;
  }

  syncOverlay() {
    const wb = this.wb;
    let n = 0;
    this.handles = [];

    // frames around selected parts
    for (const rec of this.partRecs.values()) {
      const want = wb.selParts.has(rec.id);
      if (want && !rec.selBox) {
        const size = rec.m.box.getSize(new THREE.Vector3()).addScalar(7);
        const edges = new THREE.EdgesGeometry(new THREE.BoxGeometry(size.x, size.y, size.z));
        rec.selBox = new THREE.LineSegments(edges, this.lineMat);
        rec.selBox.position.copy(rec.centre);
        rec.selBox.raycast = () => {};
        rec.selBox.userData.ghost = true;
        rec.m.group.add(rec.selBox);
      } else if (!want && rec.selBox) {
        rec.m.group.remove(rec.selBox);
        rec.selBox.geometry.dispose();
        rec.selBox = null;
      }
    }

    // handles of the selected wire
    const rec = wb.selWire ? this.wireRecs.get(wb.selWire) : null;
    if (rec) {
      const { ctrl, stations, curve, at, pts } = rec;
      // a place given in control points (2.5 is half way from the third to the fourth) on the finished cable
      const along = (c) => { const k = Math.min(Math.floor(c), at.length - 2); return curve.getPoint((at[k] + (c - k) * (at[k + 1] - at[k])) / (pts.length - 1)); };
      const last = ctrl.length - 1;
      const selW = wb.wire(wb.selWire);
      const dragging = wb.gesture && (wb.gesture.type === 'bend' || wb.gesture.type === 'pull');
      const slack = wb.slackBend && wb.slackBend.wire === wb.selWire ? wb.slackBend.index : -1;
      // no "+" while a bend is being dragged, or once the wire holds all the bends it may
      for (let i = 0; i < stations.length - 1 && selW && wb.canAddBend(selW) && !dragging; i++) {
        const i0 = stations[i], i1 = stations[i + 1];
        let c;
        if (stations.length === 2) c = last / 2;
        else c = i0 + (i1 - i0) * (i === 0 ? 0.62 : i === stations.length - 2 ? 0.38 : 0.5);
        const pos = along(c);
        this.handles.push({ kind: 'mid', index: i, pos });
        this.sprite(n++, 'mid', pos, 15);
      }
      stations.forEach((ci, i) => {
        const kind = i === 0 ? 'from' : i === stations.length - 1 ? 'to' : 'pt';
        const pos = kind === 'pt' ? pts[at[ci]] : ctrl[ci];
        this.handles.push({ kind, index: i - 1, pos });
        // a bend that would be taken out if it were let go now is drawn hollow
        this.sprite(n++, kind !== 'pt' ? 'end' : slack === i - 1 ? 'ring' : 'bend', pos, kind === 'pt' ? 14 : 17);
      });
    }

    // pins: the one a wire starts from, the one a dragged end would land on, the one under the pointer
    const mark = (pin, kind, size) => {
      if (!pin || !this.partRecs.has(pin.part)) return;
      const a = this.attach(pin, false);
      const lift = a.style === 'post' ? 9 : a.style === 'hole' ? 0.6 : 3;
      this.sprite(n++, kind, a.base.clone().addScaledVector(a.up, lift), size, true);
    };
    // the pins on the net of the picked pin or the selected wire
    const net = wb.net;
    if (net) for (const ref of net.pins.slice(0, 80)) if (!wb.selPin || ref.part !== wb.selPin.part || ref.pin !== wb.selPin.pin) mark(ref, 'ring', 15);
    if (wb.selPin) mark(wb.selPin, 'picked', 15);
    if (wb.hotPin) mark(wb.hotPin, 'ring', 24);
    else if (this.hoverPin && !wb.gesture) mark(this.hoverPin, 'ring', 21);

    // the part being turned: a line from the point it turns about to the hand
    if (this.arm) { this.overlayRoot.remove(this.arm); this.arm.geometry.dispose(); this.arm = null; }
    const tn = wb.turn;
    if (tn && tn.at) {
      const y = (tn.h || 0) + tn.lift;
      const pivot = new THREE.Vector3(tn.cx, y, tn.cy);
      this.arm = new THREE.Line(new THREE.BufferGeometry().setFromPoints([pivot, new THREE.Vector3(tn.at.x, y, tn.at.y)]), this.armMat);
      this.arm.raycast = () => {};
      this.arm.renderOrder = 25;
      this.overlayRoot.add(this.arm);
      this.sprite(n++, 'dot', pivot, 9);
    }
    for (let i = n; i < this.sprites.length; i++) this.sprites[i].visible = false;

    // the wire being drawn
    if (this.draft) { this.overlayRoot.remove(this.draft); this.draft.geometry.dispose(); this.draft = null; }
    const d = wb.wiring || (wb.gesture && wb.gesture.type === 'wire' && wb.gesture.moved ? wb.gesture : null);
    if (d && d.cursor && this.partRecs.has(d.from.part)) {
      const a = this.attach(d.from);
      const b = d.cursorPin ? this.attach(d.cursorPin) : this.freeEnd(d.cursor, 9);
      if (a.base.distanceTo(b.base) > 2) {
        const path = this.wirePath(a, b, d.points || [], !d.cursorPin);
        const curve = new THREE.CatmullRomCurve3(path.ctrl, false, 'centripetal');
        this.draft = new THREE.Mesh(new THREE.TubeGeometry(curve, 48, WIRE_R * 0.8, 6, false), this.draftMat);
        this.draft.raycast = () => {};
        this.overlayRoot.add(this.draft);
      }
    }

    // the breadboard strip joined to the hovered hole, and the strips on the net that is shown
    const stripMesh = (partId, pinId) => {
      const srec = this.partRecs.get(partId);
      if (!srec || !DEFS[srec.part.type].isBoard) return null;
      const def = DEFS[srec.part.type];
      const group = def.canon(pinId);
      const pins = def.pins.filter((p) => def.canon(p.id) === group);
      if (!pins.length) return null;
      const xs = pins.map((p) => p.x), ys = pins.map((p) => p.y);
      const x0 = Math.min(...xs) - 8, x1 = Math.max(...xs) + 8, y0 = Math.min(...ys) - 8, y1 = Math.max(...ys) + 8;
      const geo = new THREE.PlaneGeometry(x1 - x0, y1 - y0);
      geo.rotateX(-Math.PI / 2);
      geo.translate((x0 + x1) / 2, BOARD_TOP + 0.3, (y0 + y1) / 2);
      const mesh = new THREE.Mesh(geo, this.stripMat);
      mesh.matrixAutoUpdate = false;
      mesh.matrix.copy(srec.m.group.matrix);
      mesh.raycast = () => {};
      mesh.renderOrder = 3;
      this.overlayRoot.add(mesh);
      return mesh;
    };
    if (this.strip) { this.overlayRoot.remove(this.strip); this.strip.geometry.dispose(); this.strip = null; }
    for (const m of this.netStrips) { this.overlayRoot.remove(m); m.geometry.dispose(); }
    this.netStrips = [];
    const si = wb.stripInfo;
    if (net) {
      for (const st of net.strips) {
        // the hovered strip is drawn once, not twice over
        if (si && si.part === st.part.id && DEFS[st.part.type].canon(si.pin) === DEFS[st.part.type].canon(st.pin)) continue;
        const m = stripMesh(st.part.id, st.pin);
        if (m) this.netStrips.push(m);
      }
    }
    if (si) this.strip = stripMesh(si.part, si.pin);

    // the selection rectangle
    if (this.marquee) { this.overlayRoot.remove(this.marquee); this.marquee.geometry.dispose(); this.marquee = null; }
    const mq = wb.gesture && wb.gesture.type === 'marquee' ? wb.gesture.rect : null;
    if (mq) {
      const y = 1.2;
      const pts = [[mq.x, mq.y], [mq.x + mq.w, mq.y], [mq.x + mq.w, mq.y + mq.h], [mq.x, mq.y + mq.h]].map(([x, z]) => new THREE.Vector3(x, y, z));
      this.marquee = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(pts), this.lineMat);
      this.marquee.renderOrder = 20;
      this.marquee.material.depthTest = true;
      this.overlayRoot.add(this.marquee);
    }
  }

  updateFlow(dtMs) {
    const wb = this.wb, sim = wb.sim;
    const live = sim.state !== 'stopped';
    const secs = sim.state === 'running' ? dtMs / 1000 : 0;
    let n = 0;
    if (wb.showFlow && live) {
      const m = this._m4 || (this._m4 = new THREE.Matrix4());
      const v = this._v3 || (this._v3 = new THREE.Vector3());
      for (const rec of this.wireRecs.values()) {
        const cur = sim.wireCurrent.get(rec.id);
        if (!cur || Math.abs(cur.avg) <= 2e-5 || rec.len < 10) continue;
        let s = this.flowOff.get(rec.id) || 0;
        if (secs) {
          s = (((s + Math.sign(cur.avg) * beadSpeed(cur.avg) * secs) % BEAD_GAP) + BEAD_GAP) % BEAD_GAP;
          this.flowOff.set(rec.id, s);
        }
        for (; s < rec.len && n < 1200; s += BEAD_GAP) {
          rec.curve.getPointAt(s / rec.len, v);
          this.flow.setMatrixAt(n++, m.makeTranslation(v.x, v.y, v.z));
        }
      }
      // the same beads where the current goes on: through the parts and along the strips
      this.syncPaths(sim.flows());
      for (const rec of this.paths.values()) {
        const amps = rec.item.avg, { pts, at, gap } = rec;
        if (Math.abs(amps) <= 2e-5 || rec.len < 6) continue;
        let s = (((rec.off + Math.sign(amps) * beadSpeed(amps) * secs) % gap) + gap) % gap;
        rec.off = s;
        for (let i = 1; s < rec.len && n < 1200; s += gap) {
          while (at[i] < s) i++;
          const t = (s - at[i - 1]) / (at[i] - at[i - 1] || 1), j = i * 3;
          this.flow.setMatrixAt(n++, m.makeTranslation(pts[j - 3] + (pts[j] - pts[j - 3]) * t, pts[j - 2] + (pts[j + 1] - pts[j - 2]) * t, pts[j - 1] + (pts[j + 2] - pts[j - 1]) * t));
        }
      }
    } else if (this.paths.size) {
      this.paths.clear();
      this.pathsOf = null;
    }
    this.flow.count = this.flowRim.count = n;
    this.flow.instanceMatrix.needsUpdate = true;
  }

  // One path for every current that is not in a wire: through a part with two legs, and
  // along a breadboard strip between the holes in use. The list is gone through again for
  // a new solution of the circuit; a path is laid out again when a part has moved.
  syncPaths(flows) {
    const paths = this.paths;
    if (flows !== this.pathsOf) {
      this.pathsOf = flows;
      for (const rec of paths.values()) rec.item = null;
      for (const it of flows.parts) this.pathRec(it.id, it.id, it);
      for (const it of flows.strips) this.pathRec(`${it.bb}:${it.a}>${it.b}`, it.bb, it);
      for (const [key, rec] of paths) if (!rec.item) paths.delete(key);
    }
    for (const rec of paths.values()) if (rec.rev !== this.layoutRev) this.layPath(rec);
  }

  pathRec(key, owner, item) {
    let rec = this.paths.get(key);
    if (!rec) {
      rec = { owner, item, pts: null, at: null, len: 0, gap: BEAD_GAP, off: 0, rev: -1 };
      this.paths.set(key, rec);
    }
    rec.item = item;
  }

  // Works out where a path is on the bench: rec.pts are its points, rec.at how far along
  // the path each of them is. The beads are spread so that a whole number of them fits: as
  // one leaves at the end, the next comes in at the start.
  layPath(rec) {
    const part = this.partRecs.get(rec.owner), it = rec.item;
    rec.rev = this.layoutRev;
    rec.len = 0;
    if (!part) return;
    const m = part.m, a = m.pinLocal(it.bb ? it.a : it.from), b = m.pinLocal(it.bb ? it.b : it.to);
    if (!a || !b) return;
    // a strip is under the surface of its board: its beads run on top of it
    const local = it.bb ? [[a.x, a.y + BEAD_LIFT, a.z], [b.x, b.y + BEAD_LIFT, b.z]] : m.flow || overTop(m, a, b);
    const count = local.length;
    if (!rec.pts || rec.pts.length !== count * 3) { rec.pts = new Float32Array(count * 3); rec.at = new Float32Array(count); }
    const { pts, at } = rec, v = this._v3 || (this._v3 = new THREE.Vector3());
    let len = 0;
    for (let i = 0; i < count; i++) {
      v.set(local[i][0], local[i][1], local[i][2]).applyMatrix4(m.group.matrix);
      const j = i * 3;
      if (i) len += Math.hypot(v.x - pts[j - 3], v.y - pts[j - 2], v.z - pts[j - 1]);
      pts[j] = v.x; pts[j + 1] = v.y; pts[j + 2] = v.z;
      at[i] = len;
    }
    rec.len = at[count - 1];
    rec.gap = rec.len / Math.max(1, Math.round(rec.len / BEAD_GAP));
  }

  labelText(p) {
    const des = this.wb.labels[p.id] || '';
    let val = '';
    if (p.type === 'resistor') val = formatOhms(Number(p.props.ohms) || 220);
    else if (DEFS[p.type].cap) val = formatFarads(Number(p.props.nf) || DEFS[p.type].cap.def);
    else if (p.type === 'dht22') val = `${Number(p.props.temperature).toFixed(1)} °C · ${Math.round(p.props.humidity)} %`;
    else if (p.type === 'hcsr04') val = `${Math.round(p.props.distance)} cm`;
    else if (p.type === 'ntc') val = `${Number(p.props.temperature).toFixed(1)} °C`;
    else if (p.type === 'soil') val = `${Math.round(p.props.moisture)} %`;
    else if (p.type === 'mic') val = `sound ${Math.round(p.props.level)} %`;
    else if (p.type === 'bme280') val = `${Number(p.props.temperature).toFixed(1)} °C · ${Math.round(p.props.humidity)} % · ${Math.round(p.props.pressure)} hPa`;
    else if (p.type === 'mpu6050') val = `roll ${Math.round(p.props.roll)}° · pitch ${Math.round(p.props.pitch)}° · turn ${Math.round(p.props.yaw)}°`;
    else if (p.type === 'ds3231') { const s = this.wb.sim.simOf(p); if (s.dev && s.sec !== undefined) val = PG.sensors.clockText(s.sec * 1000); }
    else if (p.type === 'ds18b20') val = `${Number(p.props.temperature).toFixed(1)} °C`;
    else if (p.type === 'stepper') val = `${Math.round(this.wb.sim.simOf(p).angle || 0) % 360}°`;
    else if (p.type === 'servo') { const s = this.wb.sim.simOf(p); val = `${Math.round(s.angle === undefined ? 90 : s.angle)}°`; }
    else if (p.type === 'battery') val = `${p.props.volts} V`;
    else if (p.type === 'gps') val = DEFS.gps.where(p);
    else if (p.type === 'motor') { const rpm = Math.abs(this.wb.sim.simOf(p).rpm || 0); if (rpm >= 5) val = `${Math.round(rpm / 10) * 10} rpm`; }
    return [des, val];
  }

  updateLabels() {
    const seen = new Set();
    const r = this.rect();
    const v = new THREE.Vector3();
    for (const rec of this.partRecs.values()) {
      const p = rec.part, def = DEFS[p.type];
      if (def.isBoard || def.fixed || def.note) continue;   // a note says what it has to say itself
      // an ESP32 board carries its name only when there is more than one
      if (def.board && this.wb.boardCount < 2) continue;
      seen.add(rec.id);
      let el = this.labelEls.get(rec.id);
      if (!el) {
        el = document.createElement('div');
        el.className = 'label3d';
        el.innerHTML = '<b></b><span></span>';
        this.labelLayer.appendChild(el);
        this.labelEls.set(rec.id, el);
      }
      const [des, val] = this.labelText(p);
      const text = des + '|' + val;
      if (el._text !== text) { el._text = text; el.firstChild.textContent = des; el.lastChild.textContent = val; }
      const cur = !!def.board && p.id === this.wb.focusId;
      if (el._cur !== cur) { el._cur = cur; el.classList.toggle('board', !!def.board); el.classList.toggle('cur', cur); }
      v.set(rec.m.labelAt[0], rec.m.labelAt[1], rec.m.labelAt[2]).applyMatrix4(rec.m.group.matrix);
      const scale = this.scaleAt(v);
      const s = this.project(v);
      const show = s.z < 1 && scale > 0.5;
      if (show) {
        el.style.transform = `translate(${(s.x - r.left).toFixed(1)}px, ${(s.y - r.top).toFixed(1)}px) translate(-50%, -100%)`;
        el.style.opacity = scale < 0.62 ? '0.5' : '1';
      }
      if (el._show !== show) { el._show = show; el.style.display = show ? 'block' : 'none'; }
    }
    for (const [id, el] of this.labelEls) if (!seen.has(id)) { el.remove(); this.labelEls.delete(id); }
  }

  // The scene as it is on the screen, `scale` times as large, without the frames, handles
  // and markers that belong to editing. The labels of the parts, which are HTML over the
  // canvas, are drawn in. Returns a canvas, or null while there is nothing to show.
  picture(scale) {
    if (!this.visible || !this.resize()) return null;
    const { w, h } = this.size;
    scale = Math.min(scale, 4096 / Math.max(w, h));
    const hidden = [];
    const hide = (o) => { if (o && o.visible) { o.visible = false; hidden.push(o); } };
    hide(this.overlayRoot);
    for (const rec of this.partRecs.values()) hide(rec.selBox);
    for (const rec of this.wireRecs.values()) for (const o of rec.group.children) if (o.material === this.outlineMat || o.material === this.netMat) hide(o);
    const out = document.createElement('canvas');
    out.width = Math.round(w * scale); out.height = Math.round(h * scale);
    const ratio = this.renderer.getPixelRatio();
    try {
      this.renderer.setPixelRatio(scale);
      this.renderer.setSize(w, h, false);
      this.renderer.render(this.scene, this.camera);
      // at once: the browser keeps what was rendered only until it has shown it
      const g = out.getContext('2d');
      g.drawImage(this.canvas, 0, 0, out.width, out.height);
      this.drawLabels(g, scale);
    } finally {
      for (const o of hidden) o.visible = true;
      this.renderer.setPixelRatio(ratio);
      this.renderer.setSize(w, h, false);
      this.invalidate(4);
    }
    return out;
  }

  drawLabels(g, scale) {
    const r = this.rect();
    const halo = getComputedStyle(this.labelLayer.parentElement).backgroundColor;
    g.save();
    g.scale(scale, scale);
    g.textBaseline = 'middle';
    g.textAlign = 'left';
    g.lineJoin = 'round';
    for (const el of this.labelEls.values()) {
      if (!el._show) continue;
      const cs = getComputedStyle(el);
      g.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
      for (const piece of el.children) {
        const str = piece.textContent;
        if (!str) continue;
        const b = piece.getBoundingClientRect(), ps = getComputedStyle(piece);
        const x = b.left - r.left, y = b.top - r.top + b.height / 2;
        g.globalAlpha = Number(cs.opacity);
        g.strokeStyle = halo;
        g.lineWidth = 3.5;
        g.strokeText(str, x, y);
        g.globalAlpha = Number(cs.opacity) * Number(ps.opacity);
        g.fillStyle = ps.color;
        g.fillText(str, x, y);
      }
    }
    g.restore();
  }

  fitShadow() {
    const b = this.wb.contentBounds();
    const key = [b.x, b.y, b.w, b.h].map((n) => Math.round(n / 40)).join(',');
    if (key === this.shadowKey) return;
    this.shadowKey = key;
    const cx = b.x + b.w / 2, cz = b.y + b.h / 2;
    const r = Math.hypot(b.w, b.h) / 2 + 180;
    this.key.target.position.set(cx, 0, cz);
    this.key.position.set(cx, 0, cz).addScaledVector(this.lightDir, 1600);
    const cam = this.key.shadow.camera;
    cam.left = -r; cam.right = r; cam.top = r; cam.bottom = -r; cam.near = 200; cam.far = 3200;
    cam.updateProjectionMatrix();
    this.key.target.updateMatrixWorld();
  }

  // Called every animation frame while the 3D view is showing.
  frame(dtMs) {
    if (!this.visible || !this.resize()) return;
    const wb = this.wb, sim = wb.sim;
    const now = performance.now();
    this.animating = false;
    this.syncParts(dtMs);
    wb.net = wb.findNet();       // what is joined to the picked pin follows the bench as it is changed
    this.syncWires();
    for (const rec of this.partRecs.values()) {
      const s = sim.simOf(rec.part);
      if (rec.m.update) rec.m.update(rec.part, s, now);
      if (rec.m.animated && rec.m.animated(s, rec.part)) this.animating = true;
    }
    if (sim.state !== this.lastState || wb.showFlow !== this.lastFlow) { this.lastState = sim.state; this.lastFlow = wb.showFlow; this.invalidate(4); }
    if (this.needs > 0 || this.animating || sim.state === 'running') {
      this.fitShadow();
      this.syncOverlay();
      this.updateFlow(dtMs || 0);
      this.renderer.render(this.scene, this.camera);
      this.updateLabels();
      if (this.needs > 0) this.needs--;
    }
  }

  /* ---------------------------------------------------------------- */
  /* What is under the pointer                                        */
  /* ---------------------------------------------------------------- */

  hitPart(cx, cy) {
    this.setRay(cx, cy);
    const hits = this.raycaster.intersectObjects(this.partsRoot.children, true);
    for (const h of hits) {
      const u = h.object.userData;
      if (u.ghost || !u.part) continue;
      return { part: u.part, act: u.act || null, point: h.point, distance: h.distance };
    }
    return null;
  }

  // The pin nearest the pointer, if it is close enough and not hidden behind something.
  pinNear(cx, cy, hit) {
    const ray = this.setRay(cx, cy);
    const camPos = this.camera.position;
    let best = null, bd = Infinity;
    const v = new THREE.Vector3();
    for (const rec of this.partRecs.values()) {
      const p = rec.part, def = DEFS[p.type];
      if (def.isBoard) continue;
      for (const pin of def.pins) {
        const pl = rec.m.pinLocal(pin.id);
        if (!pl) continue;
        v.set(pl.x, pl.y + (pl.style === 'post' ? 9 : 2.5), pl.z).applyMatrix4(rec.m.group.matrix);
        const s = this.project(v);
        if (s.z > 1) continue;
        const d = Math.hypot(s.x - cx, s.y - cy);
        const reach = Math.max(7, 8.5 * this.scaleAt(v));
        if (d > reach || d >= bd) continue;
        if (hit && hit.part !== rec.id && hit.distance < camPos.distanceTo(v) - 16) continue;
        bd = d; best = { part: rec.id, pin: pin.id };
      }
    }
    if (best) return best;
    // breadboard holes are found exactly, on the plane of the board's surface
    for (const rec of this.partRecs.values()) {
      const p = rec.part, def = DEFS[p.type];
      if (!def.isBoard) continue;
      if (hit && hit.part !== rec.id) continue;
      const inv = this._inv || (this._inv = new THREE.Matrix4());
      inv.copy(rec.m.group.matrix).invert();
      const o = ray.origin.clone().applyMatrix4(inv), d = ray.direction.clone().transformDirection(inv);
      if (Math.abs(d.y) < 1e-5) continue;
      const t = (BOARD_TOP - o.y) / d.y;
      if (t <= 0) continue;
      const lx = o.x + d.x * t, lz = o.z + d.z * t;
      const sx = Math.round(lx / PITCH) * PITCH, sz = Math.round(lz / PITCH) * PITCH;
      if (Math.hypot(lx - sx, lz - sz) > 8.6) continue;
      const id = def.holeAt(sx, sz);
      if (id) return { part: rec.id, pin: id };
    }
    return null;
  }

  wireNear(cx, cy) {
    let best = null, bd = 7.5;
    for (const rec of this.wireRecs.values()) {
      let prev = null;
      for (const pt of rec.samples) {
        const s = this.project(pt);
        if (s.z > 1) { prev = null; continue; }
        if (prev) {
          const dx = s.x - prev.x, dy = s.y - prev.y;
          const l2 = dx * dx + dy * dy;
          const t = l2 ? clamp(((cx - prev.x) * dx + (cy - prev.y) * dy) / l2, 0, 1) : 0;
          const d = Math.hypot(cx - (prev.x + t * dx), cy - (prev.y + t * dy));
          if (d < bd) { bd = d; best = rec.id; }
        }
        prev = { x: s.x, y: s.y };
      }
    }
    return best;
  }

  pinAt(cx, cy) { return this.pinNear(cx, cy, this.hitPart(cx, cy)); }

  // The plug of a wire under the pointer: { wire, end }.
  plugNear(cx, cy, hit) {
    let best = null, bd = Infinity;
    const camPos = this.camera.position;
    for (const rec of this.wireRecs.values()) {
      for (const end of ['from', 'to']) {
        const [foot, top] = rec.plugs[end];
        const a = this.project(foot), b = this.project(top);
        if (a.z > 1 || b.z > 1) continue;
        const dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy;
        const t = l2 ? clamp(((cx - a.x) * dx + (cy - a.y) * dy) / l2, 0, 1) : 0;
        const d = Math.hypot(cx - (a.x + t * dx), cy - (a.y + t * dy));
        if (d > Math.max(5, 4.6 * this.scaleAt(top)) || d >= bd) continue;
        if (hit && hit.distance < camPos.distanceTo(top) - 14) continue;      // something stands in front of it
        bd = d; best = { wire: rec.id, end };
      }
    }
    return best;
  }

  // One answer for a press or a hover: a wire handle, the plug of a wire, a pin, a wire, a
  // control on a part, or a part. A plug comes with the pin it is in.
  pick(cx, cy) {
    const out = { handle: null, plug: null, pin: null, wire: null, act: null, part: null, h: 0 };
    let bd = 13;
    for (const h of this.handles) {
      const s = this.project(h.pos);
      const d = Math.hypot(s.x - cx, s.y - cy);
      if (s.z < 1 && d < bd) { bd = d; out.handle = { kind: h.kind, index: h.index }; }
    }
    if (out.handle) return out;
    const hit = this.hitPart(cx, cy);
    if (hit) out.h = hit.point.y;
    out.plug = this.plugNear(cx, cy, hit);
    if (out.plug) {
      const w = this.wb.wire(out.plug.wire);
      if (w) out.pin = { ...w[out.plug.end] };
      return out;
    }
    if (!(hit && hit.act)) {
      out.pin = this.pinNear(cx, cy, hit);
      if (out.pin) return out;
    }
    out.wire = this.wireNear(cx, cy);
    if (out.wire) return out;
    if (hit) { out.part = hit.part; out.act = hit.act; }
    return out;
  }

  // Centre and height of a control such as the potentiometer knob, in the part's own frame.
  actInfo(part, act) {
    const rec = this.partRecs.get(part.id);
    const a = rec && rec.m.acts[act];
    return a ? { x: a.x, y: a.y, h: (rec.shown || 0) + a.h } : null;
  }
}

PG.bench3d = { footprintCentre, Bench3D };
})(globalThis.PG = globalThis.PG || {});

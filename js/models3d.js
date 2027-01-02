// models3d.js
// A 3D model for every part on the bench.
//
// Coordinates: a part's own frame is the same one the 2D drawing uses (x to the right,
// "y" towards the front of the bench, 20 units per breadboard hole), plus height. In
// three.js terms that is (x, height, y). Each builder returns the group to draw, where a
// wire meets each pin, and an update function for whatever changes while the sketch runs.

(function (PG) {
'use strict';

const THREE = globalThis.THREE;
const { BOARDS, LIST: BOARD_LIST } = PG.board;
const { DEFS, LED_COLORS, IR_LED, BB_ROWS, BB_COLS, PITCH, BATTERIES, CAPS, KEYPAD, SEGMENTS, SEG_SHAPE, MATRIX, IR, resistorBands, formatFarads, capCode, canSize, heatLevel } = PG.parts;
const { lcdCanvas, oledCanvas, tftCanvas, TFT_SCREEN, silkTint, rgbLook, antennaPoints } = PG.art;

const BOARD_TOP = 30;      // height of a breadboard's surface above the mat

const FONT = 'ui-monospace, "SF Mono", "Cascadia Mono", Menlo, Consolas, "DejaVu Sans Mono", monospace';
const DEG = Math.PI / 180;

/* ------------------------------------------------------------------ */
/* Shared materials and textures                                      */
/* ------------------------------------------------------------------ */

const matCache = new Map();

// A cached standard material. clearcoat adds the lacquered look of solder mask or glass.
function mat(color, o = {}) {
  const key = color + '|' + JSON.stringify(o);
  let m = matCache.get(key);
  if (!m) {
    const base = { color, roughness: o.rough === undefined ? 0.5 : o.rough, metalness: o.metal || 0, flatShading: !!o.flat };
    m = o.clearcoat !== undefined
      ? new THREE.MeshPhysicalMaterial({ ...base, clearcoat: o.clearcoat, clearcoatRoughness: o.ccRough === undefined ? 0.15 : o.ccRough })
      : new THREE.MeshStandardMaterial(base);
    m.userData.shared = true;
    matCache.set(key, m);
  }
  return m;
}

const steel = () => mat('#cfd4da', { metal: 1, rough: 0.2 });
const tin = () => mat('#c3c8ce', { metal: 1, rough: 0.38 });
const gold = () => mat('#e8bd62', { metal: 1, rough: 0.22 });
const copper = () => mat('#e08e54', { metal: 1, rough: 0.18 });
const blackPlastic = () => mat('#17181b', { rough: 0.42 });
const chip = () => mat('#0f1012', { rough: 0.32 });

let glowTex = null;
function glowTexture() {
  if (glowTex) return glowTex;
  const cv = document.createElement('canvas');
  cv.width = cv.height = 128;
  const g = cv.getContext('2d');
  const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.22, 'rgba(255,255,255,0.55)');
  grad.addColorStop(0.55, 'rgba(255,255,255,0.14)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 128, 128);
  glowTex = new THREE.CanvasTexture(cv);
  glowTex.colorSpace = THREE.SRGBColorSpace;
  return glowTex;
}

function roundedRect(x0, z0, x1, z1, r) {
  const s = new THREE.Shape();
  r = Math.max(0.01, Math.min(r, (x1 - x0) / 2, (z1 - z0) / 2));
  s.moveTo(x0 + r, z0);
  s.lineTo(x1 - r, z0); s.absarc(x1 - r, z0 + r, r, -Math.PI / 2, 0, false);
  s.lineTo(x1, z1 - r); s.absarc(x1 - r, z1 - r, r, 0, Math.PI / 2, false);
  s.lineTo(x0 + r, z1); s.absarc(x0 + r, z1 - r, r, Math.PI / 2, Math.PI, false);
  s.lineTo(x0, z0 + r); s.absarc(x0 + r, z0 + r, r, Math.PI, Math.PI * 1.5, false);
  return s;
}

function text(g, str, x, y, o = {}) {
  g.font = `${o.weight || 600} ${o.size || 6.4}px ${FONT}`;
  g.fillStyle = o.color || '#eef1f4';
  g.textAlign = o.align || 'center';
  g.textBaseline = 'alphabetic';
  g.fillText(str, x, y);
}

/* ------------------------------------------------------------------ */
/* The builder kit                                                    */
/* ------------------------------------------------------------------ */

class Kit {
  constructor(type) {
    this.type = type;
    this.group = new THREE.Group();
    this.cur = this.group;
    this.owned = [];          // materials and textures that belong to this one part
    this.pins = {};
    this.pinFn = null;
    this.update = null;
    this.flow = null;         // the way a current takes through the part, from its first pin to its second
    this.acts = {};
  }

  own(x) { this.owned.push(x); return x; }
  put(mesh) { this.cur.add(mesh); return mesh; }

  // Runs fn with a sub-group as the target; act marks it as a control you can press.
  sub(act, fn, at) {
    const g = new THREE.Group();
    if (act) g.userData.act = act;
    if (at) g.position.set(at[0], at[1], at[2]);
    this.cur.add(g);
    const prev = this.cur;
    this.cur = g;
    fn(g);
    this.cur = prev;
    return g;
  }

  // An upright extrusion of a flat outline, from height y0 to y1, with softened edges.
  extrude(m, shape, y0, y1, bevel = 0.6) {
    const b = Math.min(bevel, (y1 - y0) / 2 - 0.01);
    const geo = new THREE.ExtrudeGeometry(shape, {
      depth: y1 - y0 - 2 * b, bevelEnabled: b > 0.02, bevelThickness: b, bevelSize: b, bevelOffset: -b, bevelSegments: 2, curveSegments: 8,
    });
    geo.rotateX(Math.PI / 2);
    geo.translate(0, y1 - b, 0);
    return this.put(new THREE.Mesh(geo, m));
  }

  slab(m, x0, z0, x1, z1, y0, y1, r = 2, bevel = 0.6) {
    return this.extrude(m, roundedRect(x0, z0, x1, z1, r), y0, y1, bevel);
  }

  box(m, x0, x1, y0, y1, z0, z1) {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(x1 - x0, y1 - y0, z1 - z0), m);
    mesh.position.set((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
    return this.put(mesh);
  }

  cyl(m, x, z, r, y0, y1, seg = 24, rTop = r) {
    const mesh = new THREE.Mesh(new THREE.CylinderGeometry(rTop, r, y1 - y0, seg), m);
    mesh.position.set(x, (y0 + y1) / 2, z);
    return this.put(mesh);
  }

  // A cylinder lying along the front-to-back axis.
  cylZ(m, x, y, r, z0, z1, seg = 28) {
    const geo = new THREE.CylinderGeometry(r, r, z1 - z0, seg);
    geo.rotateX(Math.PI / 2);
    const mesh = new THREE.Mesh(geo, m);
    mesh.position.set(x, y, (z0 + z1) / 2);
    return this.put(mesh);
  }

  // A shape turned on a lathe around a vertical axis. profile is [[radius, height], ...] bottom to top.
  lathe(m, x, z, profile, seg = 32) {
    const geo = new THREE.LatheGeometry(profile.map(([r, y]) => new THREE.Vector2(r, y)), seg);
    const mesh = new THREE.Mesh(geo, m);
    mesh.position.set(x, 0, z);
    return this.put(mesh);
  }

  tube(m, pts, r = 1.2, seg = 20) {
    const curve = new THREE.CatmullRomCurve3(pts.map((p) => new THREE.Vector3(p[0], p[1], p[2])), false, 'catmullrom', 0.2);
    return this.put(new THREE.Mesh(new THREE.TubeGeometry(curve, seg, r, 7, false), m));
  }

  legs(pins, y1, y0 = -5, r = 1.25, m = tin()) {
    for (const p of pins) this.cyl(m, p.x, p.y, r, y0, y1, 8);
  }

  // A canvas to paint on in part units; s is pixels per unit.
  tex(w, h, s, draw) {
    const cv = document.createElement('canvas');
    cv.width = Math.round(w * s); cv.height = Math.round(h * s);
    const g = cv.getContext('2d');
    g.scale(s, s);
    draw(g, w, h);
    const t = new THREE.CanvasTexture(cv);
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 8;
    return this.own(t);
  }

  flatMat(map, o = {}) {
    return this.own(new THREE.MeshStandardMaterial({
      map, transparent: !o.opaque, roughness: o.rough === undefined ? 0.6 : o.rough, metalness: o.metal || 0,
      depthWrite: !!o.opaque, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    }));
  }

  // Printing on a horizontal surface, seen from above.
  decal(map, x0, z0, x1, z1, y, o = {}) {
    const geo = new THREE.PlaneGeometry(x1 - x0, z1 - z0);
    geo.rotateX(-Math.PI / 2);
    const mesh = new THREE.Mesh(geo, o.material || this.flatMat(map, o));
    mesh.position.set((x0 + x1) / 2, y, (z0 + z1) / 2);
    mesh.userData.flat = true;
    return this.put(mesh);
  }

  // Printing on an upright face that looks towards the front of the bench.
  decalV(map, x0, y0, x1, y1, z, o = {}) {
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(x1 - x0, y1 - y0), o.material || this.flatMat(map, o));
    mesh.position.set((x0 + x1) / 2, (y0 + y1) / 2, z);
    mesh.userData.flat = true;
    return this.put(mesh);
  }

  // A soft halo that always faces the viewer. Scale and opacity are set by update().
  // Light is added to what is behind it. On a pale bench that only bleaches: with `paint`
  // the halo is laid over it in its own colour instead, and stays as strong as that colour.
  glow(color, x, y, z, size, paint = false) {
    const m = this.own(new THREE.SpriteMaterial({ map: glowTexture(), color, blending: paint ? THREE.NormalBlending : THREE.AdditiveBlending, depthWrite: false, transparent: true, opacity: 0 }));
    const s = new THREE.Sprite(m);
    s.position.set(x, y, z);
    s.scale.set(size, size, 1);
    s.userData.ghost = true;
    s.raycast = () => {};
    return this.put(s);
  }

  // Light spilling onto the surface below.
  pool(color, x, z, r, y = 0.4, paint = false) {
    const geo = new THREE.PlaneGeometry(r * 2, r * 2);
    geo.rotateX(-Math.PI / 2);
    const m = this.own(new THREE.MeshBasicMaterial({ map: glowTexture(), color, blending: paint ? THREE.NormalBlending : THREE.AdditiveBlending, depthWrite: false, transparent: true, opacity: 0, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 }));
    const mesh = new THREE.Mesh(geo, m);
    mesh.position.set(x, y, z);
    mesh.userData.ghost = true;
    mesh.raycast = () => {};
    return this.put(mesh);
  }

  pin(id, x, y, z, style = 'leg') { this.pins[id] = { x, y, z, style }; }
}

// The dome of a 5 mm LED: a collar, a straight barrel and a rounded top.
function lensProfile(r, y0, barrel) {
  const pts = [[0, y0], [r + 1.5, y0], [r + 1.5, y0 + 3], [r, y0 + 3], [r, y0 + 3 + barrel]];
  for (let a = 15; a <= 90; a += 15) pts.push([r * Math.cos(a * DEG), y0 + 3 + barrel + r * Math.sin(a * DEG)]);
  return pts;
}

function emissive(k, color, o = {}) {
  return k.own(new THREE.MeshPhysicalMaterial({
    color, roughness: o.rough === undefined ? 0.14 : o.rough, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.08,
    emissive: new THREE.Color(o.emissive || color), emissiveIntensity: 0,
  }));
}

const rgbOf = (c) => [((c >> 16) & 255) / 255, ((c >> 8) & 255) / 255, (c & 255) / 255];

// The lens of an LED. Lit, it shines in its colour, and paler in the middle of what the eye
// sees of it: that core is added in the shader, where the lens faces the viewer.
function ledLens(k, color, o = {}) {
  const m = emissive(k, color, o);
  const core = { value: new THREE.Color(0, 0, 0) };
  m.onBeforeCompile = (shader) => {
    shader.uniforms.ledCore = core;
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', 'uniform vec3 ledCore;\n#include <common>')
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        { float facing = max(dot(normalize(vNormal), normalize(vViewPosition)), 0.0); totalEmissiveRadiance += ledCore * pow(facing, 5.0); }`);
  };
  m.customProgramCacheKey = () => 'ledLens';
  m.userData.core = core.value;
  return m;
}

// The colour of an LED's light with most of the white taken out of it. The glow colours of
// the flat drawing are pale, because there they are blurred; a lens in that colour looks washed out.
function pureColor(hex) {
  const c = rgbOf(parseInt(hex.slice(1), 16));
  const w = Math.min(c[0], c[1], c[2]) * 0.8;
  return new THREE.Color().setRGB((c[0] - w) / (1 - w), (c[1] - w) / (1 - w), (c[2] - w) / (1 - w), THREE.SRGBColorSpace);
}

// What a lit LED adds to its model: the shining lens, a haze around it and a pool of its
// colour on what it stands on. (x, y, z) is the middle of the dome, r its radius. The answer
// sets all of it for a colour and a brightness of 0 to about 2.2, where 1 is the full glow.
function ledLight(k, lens, x, y, z, r) {
  // the haze twice: added light first, which shows on a dark bench, then the painted colour
  const bloom = k.glow('#ffffff', x, y, z, r * 5);
  const halo = k.glow('#ffffff', x, y, z, r * 5, true);
  const pool = k.pool('#ffffff', x, z, r * 4.4, 0.4, true);
  const white = new THREE.Color(1, 1, 1);
  bloom.renderOrder = -1;
  bloom.visible = halo.visible = pool.visible = false;
  return (color, b) => {
    const on = b > 0.004;
    bloom.visible = halo.visible = pool.visible = on;
    // a faint LED is still plainly on
    lens.emissiveIntensity = Math.pow(Math.min(b, 1.3), 0.7) * 1.1;
    if (!on) { lens.userData.core.setScalar(0); return; }
    lens.emissive.copy(color);
    lens.userData.core.copy(color).lerp(white, 0.5).multiplyScalar(b * b * 1.25);
    // an overdriven LED cannot get more colourful than its colour: its light reaches further
    halo.material.color.copy(color);
    halo.material.opacity = Math.min(0.85, b * 0.75);
    halo.scale.setScalar(r * (4.2 + 2.6 * Math.min(b, 2.2)));
    bloom.material.color.copy(color);
    bloom.material.opacity = Math.min(0.7, b * 0.55);
    bloom.scale.copy(halo.scale);
    pool.material.color.copy(color);
    pool.material.opacity = Math.min(0.55, b * 0.4);
    pool.scale.setScalar(0.62 + 0.3 * Math.min(b, 2.2));
  };
}


// A breakout board on a pin header: the pins go down into a breadboard and the board lies
// flat above them. draw paints the printing on its top, in the part's own coordinates.
const PCB_TOP = 11.6;
function breakout(k, def, color, x0, z0, x1, z1, draw) {
  const P = def.pins;
  k.legs(P, PCB_TOP + 1.6, -5, 1.2, gold());
  k.box(blackPlastic(), P[0].x - 5, P[P.length - 1].x + 5, 3, 9, -5, 5);
  k.slab(mat(color, { rough: 0.42, clearcoat: 0.6, ccRough: 0.25 }), x0, z0, x1, z1, 9, PCB_TOP, 5, 0.4);
  const silk = k.tex(x1 - x0, z1 - z0, 5, (g) => {
    g.translate(-x0, -z0);
    for (const p of P) {
      g.fillStyle = '#d9b45a'; g.beginPath(); g.arc(p.x, p.y, 5.2, 0, 7); g.fill();
    }
    draw(g);
  });
  k.decal(silk, x0, z0, x1, z1, PCB_TOP + 0.05, { rough: 0.5 });
}
// a mounting hole with its ring of copper, painted on the printing
function ringHole(g, x, y, r = 4.6) {
  g.fillStyle = '#c9b36a'; g.beginPath(); g.arc(x, y, r, 0, 7); g.fill();
  g.fillStyle = '#0a0b0d'; g.beginPath(); g.arc(x, y, r * 0.6, 0, 7); g.fill();
}
// the small brown and black parts soldered around a chip
function smallParts(k, list, color = '#b79a6a') {
  for (const [x, z, w, d] of list) k.box(mat(color, { rough: 0.6 }), x, x + w, PCB_TOP, PCB_TOP + 2.6, z, z + d);
}
// a flat ring that lights up around a control while it is held
function haloRing(k, shape, y, color = '#ffb070') {
  const m = k.own(new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide }));
  const geo = new THREE.ShapeGeometry(shape, 24);
  geo.rotateX(Math.PI / 2);
  const ring = new THREE.Mesh(geo, m);
  ring.position.y = y;
  ring.userData.ghost = true;
  ring.raycast = () => {};
  return k.put(ring);
}
function circleRing(r0, r1) {
  const s = new THREE.Shape();
  s.absarc(0, 0, r1, 0, Math.PI * 2, false);
  const h = new THREE.Path();
  h.absarc(0, 0, r0, 0, Math.PI * 2, true);
  s.holes.push(h);
  return s;
}

// The LEDs of a ring, a strip or a matrix of WS2812s, in the order of the data wire: each
// spot is [x, z] or [x, z, the angle it is turned by], on a board whose top is at height y.
// Returns what update() has to do for them.
function pixelLeds(k, spots, size, y) {
  const white = mat('#f1f3f5', { rough: 0.35 });
  const px = [];
  for (const [x, z, turn] of spots) {
    const body = new THREE.Mesh(new THREE.BoxGeometry(size, 3, size), white);
    body.position.set(x, y + 1.5, z);
    body.rotation.y = -(turn || 0);
    k.put(body);
    const die = k.own(new THREE.MeshBasicMaterial({ color: '#2a2d31' }));
    k.cyl(die, x, z, size * 0.34, y + 3, y + 3.3, 14);
    px.push({ die, halo: k.glow('#000000', x, y + 5, z, size * 5) });
  }
  let stamp;
  const off = new THREE.Color('#2a2d31'), c = new THREE.Color();
  return (p, s) => {
    if (stamp === s.stamp) return;
    stamp = s.stamp;
    px.forEach((q, i) => {
      const v = s.colors && i < s.colors.length ? s.colors[i] : 0;
      const [r, g, b] = rgbOf(v);
      const m = Math.max(r, g, b);
      if (!m) { q.die.color.copy(off); q.halo.material.opacity = 0; return; }
      // LEDs look bright long before the number reaches 255
      const lvl = Math.pow(m, 0.45);
      c.setRGB(r / m, g / m, b / m);
      q.halo.material.color.copy(c);
      q.halo.material.opacity = 0.25 + lvl * 0.7;
      // the die itself is darker while the LED is dim, so that a fade can be seen on it
      q.die.color.copy(c).multiplyScalar(0.4 + 0.6 * lvl);
    });
  };
}

/* ------------------------------------------------------------------ */
/* Parts                                                              */
/* ------------------------------------------------------------------ */

// A DevKitC-style board: the module at the top, the USB sockets at the bottom, laid out
// by the same numbers as its flat drawing (board.geo).
function devkitC(b) {
  return (k) => {
    const G = b.geo, W = G.W, L = G.L, M = G.mod, P = G.pcb;
    const mini = b.look.mod === 'mini';
    const pcb = mat('#15171b', { rough: 0.46, metal: 0.1, clearcoat: 0.8, ccRough: 0.16 });
    const can = mat('#d6dbe0', { metal: 1, rough: 0.17 });
    for (const [x, z] of [[12, -40], [W - 12, -40], [12, L + 4], [W - 12, L + 4]]) k.cyl(blackPlastic(), x, z, 5, 0, 8, 16);
    k.slab(pcb, P.x0, P.y0, P.x1, P.y1, 8, 12, 7, 0.5);

    const C = G.chip, R = G.reg;
    const silk = k.tex(P.x1 - P.x0, P.y1 - P.y0, 4, (g) => {
      g.translate(-P.x0, -P.y0);
      g.strokeStyle = '#272c34'; g.lineWidth = 1.1;
      g.beginPath();
      g.moveTo(22, M.y1 + 6); g.lineTo(W - 22, M.y1 + 6);
      g.moveTo(G.cx, C.y1); g.lineTo(G.cx, G.usb[0].y0 - 12);
      g.moveTo(26, C.y1 + 14); g.lineTo(W - 26, C.y1 + 14);
      g.stroke();
      g.fillStyle = '#aab0b8';
      for (let x = C.x0 + 5; x <= C.x1 - 4; x += 7) { g.fillRect(x - 1, C.y0 - 4, 2, 4); g.fillRect(x - 1, C.y1, 2, 4); }
      for (const p of b.HEADER) {
        text(g, p.label, p.side === 'L' ? 10 : W - 10, p.index * PITCH + 2.4, { align: p.side === 'L' ? 'left' : 'right', color: silkTint(p), size: 6.4 });
      }
      text(g, 'PWR', G.pwr.x, G.pwr.y + 14, { color: '#aeb5bd', size: 6 });
      text(g, `RGB · ${b.led.gpio}`, G.rgb.x, G.rgb.y + 19, { color: '#aeb5bd', size: 6 });
      text(g, b.enLabel, G.btn.rst.x, G.btn.rst.y + 26, { size: 6.6 });
      text(g, 'BOOT', G.btn.boot.x, G.btn.boot.y + 26, { size: 6.6 });
      for (const u of G.usb) text(g, u.label, (u.x0 + u.x1) / 2, u.y0 - 5, { color: '#aeb5bd', size: 6 });
    });
    k.decal(silk, P.x0, P.y0, P.x1, P.y1, 12.05, { rough: 0.5 });

    // the radio module: its own little board with the antenna, under a metal can
    k.slab(mat('#101216', { rough: 0.5, clearcoat: 0.5 }), M.x0, M.y0, M.x1, M.y1, 12, 14.4, 3, 0.3);
    const ant = k.tex(M.x1 - M.x0, M.y1 - M.y0, 4, (g) => {
      g.translate(-M.x0, -M.y0);
      g.strokeStyle = '#e3b85c'; g.lineWidth = mini ? 2.6 : 3.2; g.lineJoin = 'round';
      g.beginPath();
      antennaPoints(M.x0 + 12, M.y0 + 9, M.x1 - 12, M.can - 3).forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
      g.stroke();
      g.fillStyle = '#e3b85c';
      for (let y = M.can + 6; y <= M.y1 - 8; y += 9.7) { g.fillRect(M.x0, y, 4.4, 5.4); g.fillRect(M.x1 - 4.4, y, 4.4, 5.4); }
    });
    k.decal(ant, M.x0, M.y0, M.x1, M.y1, 14.45, { rough: 0.3, metal: 0.9 });
    const cx0 = M.x0 + 8, cx1 = M.x1 - 8, cz0 = M.can + 3, cz1 = M.y1 - 6;
    k.slab(can, cx0, cz0, cx1, cz1, 14.4, 26, 5, 1.4);
    const canText = k.tex(cx1 - cx0, cz1 - cz0, 4, (g, w, h) => {
      g.strokeStyle = 'rgba(70,78,88,0.5)'; g.lineWidth = 0.7;
      g.strokeRect(5, 5, w - 10, h - 10);
      const ty = h * (mini ? 0.36 : 0.34);
      text(g, b.module, w / 2, ty, { color: '#2e343b', size: mini ? 8.4 : 9.6 });
      b.look.lines.forEach((t, i) => text(g, t, w / 2, ty + 16 + i * (mini ? 11 : 12), { color: i ? '#59616a' : '#4a525b', size: mini ? 5 : 6.1, weight: 500 }));
    });
    k.decal(canText, cx0, cz0, cx1, cz1, 26.05, { rough: 0.7 });

    // chips and small parts
    k.slab(chip(), C.x0, C.y0, C.x1, C.y1, 12, 16.5, 1.5, 0.3);
    k.slab(chip(), R.x0, R.y0, R.x1, R.y1, 12, 17, 1.5, 0.3);
    k.box(tin(), R.x0 + 4, R.x1 - 4, 12, 13.6, R.y1, R.y1 + 5);
    for (const [x, z] of [[W - 62, C.y1 + 5], [W - 46, C.y1 + 5]]) {
      k.box(mat('#b79a6a', { rough: 0.6 }), x + 2.5, x + 9.5, 12, 16.4, z, z + 7);
      k.box(tin(), x, x + 2.5, 12, 16.6, z, z + 7); k.box(tin(), x + 9.5, x + 12, 12, 16.6, z, z + 7);
    }
    const pwr = emissive(k, '#5a1f1c', { emissive: '#ff4a3d', rough: 0.3 });
    k.box(pwr, G.pwr.x - 5.5, G.pwr.x + 5.5, 12, 15, G.pwr.y - 3.2, G.pwr.y + 3.3);
    const gPwr = k.glow('#ff5548', G.pwr.x, 17, G.pwr.y, 34);

    // the addressable LED: a white package with a clear window
    k.slab(mat('#ecebe5', { rough: 0.5 }), G.rgb.x - 9, G.rgb.y - 9, G.rgb.x + 9, G.rgb.y + 9, 12, 16.4, 2.5, 0.4);
    const lens = emissive(k, '#cfd3d0', { emissive: '#ffffff', rough: 0.2 });
    k.cyl(lens, G.rgb.x, G.rgb.y, 6.2, 16.4, 17.2, 24);
    const gRgb = k.glow('#ffffff', G.rgb.x, 20, G.rgb.y, 76);

    // reset and BOOT
    const capMat = mat('#131518', { rough: 0.35 });
    const btn = (act, at) => {
      let cap;
      k.sub(act, () => {
        k.slab(tin(), at.x - 15, at.y - 15, at.x + 15, at.y + 15, 12, 19, 3, 0.8);
        cap = k.cyl(capMat, at.x, at.y, 8.5, 19, 24, 24);
      });
      return cap;
    };
    const capEn = btn('en', G.btn.rst), capBoot = btn('boot', G.btn.boot);

    // USB sockets
    for (const u of G.usb) {
      const top = u.kind === 'c' ? 25 : 23.5;
      k.slab(steel(), u.x0, u.y0, u.x1, u.y1, 12, top, u.kind === 'c' ? 5 : 3, 1);
      k.box(mat('#0a0b0c', { rough: 0.6 }), u.x0 + 8, u.x1 - 8, 15.5, top - 3, u.y1 - 2, u.y1 + 0.3);
    }

    // pin headers: a plastic strip and a gold post for every pin
    k.box(blackPlastic(), -7.5, 7.5, 12, 18, -7.5, L + 7.5);
    k.box(blackPlastic(), W - 7.5, W + 7.5, 12, 18, -7.5, L + 7.5);
    const posts = new THREE.InstancedMesh(new THREE.BoxGeometry(4.2, 17, 4.2), gold(), b.HEADER.length);
    const m4 = new THREE.Matrix4();
    b.HEADER.forEach((p, i) => {
      const x = p.side === 'L' ? 0 : W, z = p.index * PITCH;
      posts.setMatrixAt(i, m4.makeTranslation(x, 26.5, z));
      k.pin(p.id, x, 18, z, 'post');
    });
    k.put(posts);

    k.update = (part, s) => {
      const on = !!s.power;
      pwr.emissiveIntensity = on ? 2.4 : 0;
      gPwr.material.opacity = on ? 0.75 : 0;
      const look = rgbLook(on && s.rgb ? s.rgb : [0, 0, 0]);
      if (look.on) { lens.emissive.setHex(look.hex); gRgb.material.color.setHex(look.hex); }
      lens.color.setHex(look.on ? look.hex : 0xcfd3d0);
      lens.emissiveIntensity = look.on * 4;
      gRgb.material.opacity = look.on * 0.9;
      capEn.position.y = s.en ? 19 : 21.5;
      capBoot.position.y = s.boot ? 19 : 21.5;
    };
  };
}

const BUILD = {
  esp32(k) {
    const HEADER = BOARDS.esp32.HEADER;
    const pcb = mat('#191c21', { rough: 0.46, metal: 0.1, clearcoat: 0.8, ccRough: 0.16 });
    const can = mat('#d6dbe0', { metal: 1, rough: 0.17 });
    for (const [x, z] of [[-2, -40], [202, -40], [-2, 340], [202, 340]]) k.cyl(steel(), x, z, 5, 0, 8, 16);
    k.slab(pcb, -14, -52, 214, 352, 8, 12, 7, 0.5);

    // silkscreen, copper traces and solder pads printed on the board
    const silk = k.tex(228, 404, 4, (g) => {
      g.translate(14, 52);
      g.strokeStyle = '#2b3038'; g.lineWidth = 1.1;
      g.beginPath();
      g.moveTo(20, 150); g.lineTo(180, 150); g.moveTo(20, 150); g.lineTo(20, 260); g.moveTo(180, 150); g.lineTo(180, 282);
      g.moveTo(52, 214); g.lineTo(148, 214); g.moveTo(100, 206); g.lineTo(100, 318);
      g.stroke();
      for (const [x, y] of [[-2, -40], [202, -40], [-2, 340], [202, 340]]) {
        g.fillStyle = '#c9b36a'; g.beginPath(); g.arc(x, y, 6.4, 0, 7); g.fill();
        g.fillStyle = '#0a0b0d'; g.beginPath(); g.arc(x, y, 3.4, 0, 7); g.fill();
      }
      g.fillStyle = '#aab0b8';
      for (let x = 82; x <= 114; x += 8) { g.fillRect(x - 1, 162, 2, 4); g.fillRect(x - 1, 206, 2, 4); }
      for (const p of HEADER) {
        const y = p.index * PITCH;
        const tint = p.kind === 'gnd' ? '#9aa3ad' : p.kind === '3v3' || p.kind === 'vin' ? '#ff9b8a' : '#eef1f4';
        text(g, p.label, p.side === 'L' ? 11 : 189, y + 2.4, { align: p.side === 'L' ? 'left' : 'right', color: tint, size: 6.6 });
      }
      text(g, 'PWR', 55.5, 185, { color: '#aeb5bd', size: 6 });
      text(g, 'D2', 144.5, 185, { color: '#aeb5bd', size: 6 });
      text(g, 'EN', 49, 328);
      text(g, 'BOOT', 151, 328);
    });
    k.decal(silk, -14, -52, 214, 352, 12.05, { rough: 0.5 });

    // the radio module: its own little board with the antenna, under a metal can
    k.slab(mat('#101216', { rough: 0.5, clearcoat: 0.5 }), 29, -60, 171, 142, 12, 14.4, 3, 0.3);
    const ant = k.tex(142, 202, 4, (g) => {
      g.translate(-29, 60);
      g.strokeStyle = '#e3b85c'; g.lineWidth = 3.2; g.lineJoin = 'round';
      g.beginPath();
      g.moveTo(42, -18);
      for (const [x, y] of [[42, -50], [58, -50], [58, -28], [72, -28], [72, -50], [88, -50], [88, -28], [102, -28], [102, -50], [118, -50], [118, -28], [132, -28], [132, -50], [160, -50], [160, -22]]) g.lineTo(x, y);
      g.stroke();
      g.fillStyle = '#e3b85c';
      for (let y = -2; y <= 134; y += 9.7) { g.fillRect(29, y, 5, 5.4); g.fillRect(166, y, 5, 5.4); }
    });
    k.decal(ant, 29, -60, 171, 142, 14.45, { rough: 0.3, metal: 0.9 });
    k.slab(can, 38, -10, 162, 136, 14.4, 26, 5, 1.4);
    const canText = k.tex(124, 146, 4, (g) => {
      g.strokeStyle = 'rgba(70,78,88,0.5)'; g.lineWidth = 0.7;
      g.strokeRect(6, 6, 112, 134);
      text(g, 'ESP-WROOM-32', 62, 56, { color: '#2e343b', size: 12.5 });
      text(g, 'Wi-Fi + Bluetooth · 4 MB flash', 62, 74, { color: '#4a525b', size: 6.6, weight: 500 });
      text(g, '240 MHz dual core · 3.3 V logic', 62, 120, { color: '#59616a', size: 6, weight: 500 });
    });
    k.decal(canText, 38, -10, 162, 136, 26.05, { rough: 0.7 });

    // chips and small parts
    k.slab(chip(), 80, 166, 120, 206, 12, 16.5, 1.5, 0.3);
    k.slab(chip(), 126, 226, 162, 250, 12, 18, 1.5, 0.3);
    k.box(tin(), 132, 156, 12, 14, 250, 257);
    for (const [x, z] of [[40, 232], [40, 246], [62, 232], [62, 246], [136, 196], [150, 196]]) {
      k.box(mat('#b79a6a', { rough: 0.6 }), x + 2.5, x + 9.5, 12, 16.4, z, z + 7);
      k.box(tin(), x, x + 2.5, 12, 16.6, z, z + 7); k.box(tin(), x + 9.5, x + 12, 12, 16.6, z, z + 7);
    }
    const pwr = emissive(k, '#5a1f1c', { emissive: '#ff4a3d', rough: 0.3 });
    const d2 = emissive(k, '#16305c', { emissive: '#5aa2ff', rough: 0.3 });
    k.box(pwr, 50, 61, 12, 15, 168, 174.5);
    k.box(d2, 139, 150, 12, 15, 168, 174.5);
    const gPwr = k.glow('#ff5548', 55.5, 17, 171.2, 34);
    const gD2 = k.glow('#4d9bff', 144.5, 17, 171.2, 40);

    // EN and BOOT
    const capMat = mat('#131518', { rough: 0.35 });
    const btn = (act, x) => {
      let cap;
      k.sub(act, () => {
        k.slab(tin(), x - 15, 286, x + 15, 316, 12, 19, 3, 0.8);
        cap = k.cyl(capMat, x, 301, 8.5, 19, 24, 24);
      });
      return cap;
    };
    const capEn = btn('en', 49), capBoot = btn('boot', 151);

    // USB socket
    k.slab(steel(), 76, 318, 124, 362, 12, 27, 3, 1);
    k.box(mat('#0a0b0c', { rough: 0.6 }), 84, 116, 15.5, 23.5, 360, 362.3);

    // pin headers: a plastic strip and a gold post for every pin
    k.box(blackPlastic(), -7.5, 7.5, 12, 18, -7.5, 287.5);
    k.box(blackPlastic(), 192.5, 207.5, 12, 18, -7.5, 287.5);
    const posts = new THREE.InstancedMesh(new THREE.BoxGeometry(4.2, 17, 4.2), gold(), HEADER.length);
    const m4 = new THREE.Matrix4();
    HEADER.forEach((p, i) => {
      const x = p.side === 'L' ? 0 : 200, z = p.index * PITCH;
      posts.setMatrixAt(i, m4.makeTranslation(x, 26.5, z));
      k.pin(p.id, x, 18, z, 'post');
    });
    k.put(posts);

    k.update = (part, s) => {
      const on = !!s.power;
      pwr.emissiveIntensity = on ? 2.4 : 0;
      gPwr.material.opacity = on ? 0.75 : 0;
      const b = on ? s.led || 0 : 0;
      d2.emissiveIntensity = b * 3;
      gD2.material.opacity = b * 0.9;
      capEn.position.y = s.en ? 19 : 21.5;
      capBoot.position.y = s.boot ? 19 : 21.5;
    };
  },

  breadboard(k) {
    k.slab(mat('#ebe6d9', { rough: 0.58 }), -24, -28, 604, 368, 0, BOARD_TOP, 8, 1.2);
    const top = k.tex(620, 388, 3, (g) => {
      g.translate(20, 24);
      g.fillStyle = '#efeadd'; g.fillRect(-20, -24, 620, 388);
      g.fillStyle = '#d6cfbd'; g.fillRect(-20, 42, 620, 1.2); g.fillRect(-20, 298, 620, 1.2);
      // the groove down the middle
      const groove = g.createLinearGradient(0, 161, 0, 179);
      groove.addColorStop(0, '#b9b19c'); groove.addColorStop(0.25, '#cbc4b1'); groove.addColorStop(0.8, '#d9d2c0'); groove.addColorStop(1, '#f7f3e8');
      g.fillStyle = groove; g.fillRect(-20, 161, 620, 18);
      const rail = (y, color, sign) => {
        g.fillStyle = color; g.globalAlpha = 0.85; g.fillRect(-6, y - 0.8, 592, 1.6); g.globalAlpha = 1;
        text(g, sign, -15, y + 3.6, { color, size: 11, weight: 700 });
        text(g, sign, 595, y + 3.6, { color, size: 11, weight: 700 });
      };
      rail(-12, '#d8362b', '+'); rail(32, '#2b63c9', '−'); rail(308, '#d8362b', '+'); rail(352, '#2b63c9', '−');
      for (let c = 0; c < BB_COLS; c++) {
        if (c === 0 || (c + 1) % 5 === 0) {
          text(g, String(c + 1), c * PITCH, BB_ROWS.a - 11, { color: '#8d8674', size: 7, weight: 500 });
          text(g, String(c + 1), c * PITCH, BB_ROWS.j + 17, { color: '#8d8674', size: 7, weight: 500 });
        }
      }
      for (const r of 'abcdefghij') {
        text(g, r, -14, BB_ROWS[r] + 2.6, { color: '#8d8674', size: 7, weight: 500 });
        text(g, r, 594, BB_ROWS[r] + 2.6, { color: '#8d8674', size: 7, weight: 500 });
      }
      // holes: a chamfered rim around a dark square
      for (const p of DEFS.breadboard.pins) {
        g.fillStyle = '#d2cab7'; g.fillRect(p.x - 4.3, p.y - 4.3, 8.6, 8.6);
        g.fillStyle = '#f8f5ec'; g.fillRect(p.x - 4.3, p.y + 3.5, 8.6, 0.8);
        g.fillStyle = '#2c2a25'; g.fillRect(p.x - 3.2, p.y - 3.2, 6.4, 6.4);
        g.fillStyle = '#4a463d'; g.fillRect(p.x - 3.2, p.y + 1.6, 6.4, 1.6);
      }
    });
    k.decal(top, -20, -24, 600, 364, BOARD_TOP + 0.04, { opaque: true, rough: 0.58 });
    const pinMap = DEFS.breadboard.pinMap;
    k.pinFn = (id) => { const p = pinMap[id]; return p ? { x: p.x, y: BOARD_TOP, z: p.y, style: 'hole' } : null; };
  },

  led(k, part) {
    const col = part.type === 'irled' ? IR_LED : LED_COLORS[part.props.color] || LED_COLORS.red;
    k.tube(tin(), [[0, -5, 0], [0, 17, 0], [5, 25, 0], [5, 28, 0]], 1.2, 12);
    k.tube(tin(), [[20, -5, 0], [20, 17, 0], [15, 25, 0], [15, 28, 0]], 1.2, 12);
    const lens = ledLens(k, col.dark);
    k.lathe(lens, 10, 0, lensProfile(11, 26, 11));
    // the anode is the leg to mark: current has to enter here
    const plus = k.tex(9, 9, 10, (g) => { text(g, '+', 4.5, 7.6, { color: '#c2331f', size: 10, weight: 700 }); });
    k.decal(plus, -11, -1, -2, 8, 0.5);
    const shine = ledLight(k, lens, 10, 42, 0, 11);
    const dark = new THREE.Color(col.dark), lit = new THREE.Color(col.lens), burnt = new THREE.Color('#3a3a3a'), light = pureColor(col.glow);
    k.update = (p, s) => {
      const b = s.burned ? 0 : s.bright || 0;
      lens.color.copy(s.burned ? burnt : dark).lerp(s.burned ? burnt : lit, Math.min(1, 0.2 + b * 0.9));
      shine(light, b);
    };
    // the way of the current, for the moving beads: up the anode, through the lens, down the cathode
    k.flow = [[0, 0, 0], [0, 17, 0], [5, 25, 0], [5, 36, 0], [15, 36, 0], [15, 25, 0], [20, 17, 0], [20, 0, 0]];
    k.labelAt = [10, 58, 0];
  },

  rgbled(k) {
    k.tube(tin(), [[0, -5, 0], [0, 13, 0], [24, 26, 0], [24, 30, 0]], 1.15, 12);
    k.tube(tin(), [[20, -5, 0], [20, 13, 0], [28, 26, 0], [28, 30, 0]], 1.15, 12);
    k.tube(tin(), [[40, -5, 0], [40, 13, 0], [32, 26, 0], [32, 30, 0]], 1.15, 12);
    k.tube(tin(), [[60, -5, 0], [60, 13, 0], [36, 26, 0], [36, 30, 0]], 1.15, 12);
    const minus = k.tex(9, 9, 10, (g) => { text(g, '−', 4.5, 7.4, { color: '#2459b8', size: 10, weight: 700 }); });
    k.decal(minus, 15.5, 2, 24.5, 11, 0.5);
    const lens = ledLens(k, '#d5dbe0', { rough: 0.3 });
    k.lathe(lens, 30, 0, lensProfile(13.5, 28, 12));
    const shine = ledLight(k, lens, 30, 46, 0, 13.5);
    const idle = new THREE.Color('#d5dbe0'), dead = new THREE.Color('#444444'), c = new THREE.Color();
    k.update = (p, s) => {
      const r = s.burned ? 0 : s.r || 0, g = s.burned ? 0 : s.g || 0, b = s.burned ? 0 : s.b || 0;
      const m = Math.max(r, g, b);
      if (m < 0.01) {
        lens.color.copy(s.burned ? dead : idle);
        shine(c, 0);
        return;
      }
      // the hue of the three dies together; how bright the strongest of them is sets the level
      c.setRGB(r / m, g / m, b / m);
      lens.color.copy(idle).lerp(c, Math.min(1, m * 1.2));
      shine(c, m);
    };
    k.labelAt = [30, 64, 0];
  },

  resistor(k, part) {
    const bands = resistorBands(Number(part.props.ohms) || 220).colors;
    k.tube(tin(), [[0, -5, 0], [0, 5, 0], [2.5, 7.5, 0], [77.5, 7.5, 0], [80, 5, 0], [80, -5, 0]], 1.15, 40);
    // the body is turned around the lead: two shoulders with a slimmer waist
    const prof = [[0, -21], [5.2, -21], [7.3, -19], [7.5, -15.5], [6.4, -12], [6.4, 12], [7.5, 15.5], [7.3, 19], [5.2, 21], [0, 21]];
    // a material of its own: the body glows when it is hot and chars when it burns
    const lacquer = k.own(new THREE.MeshPhysicalMaterial({ color: '#dcc79c', roughness: 0.32, clearcoat: 0.6, clearcoatRoughness: 0.15, emissive: new THREE.Color('#ff3408'), emissiveIntensity: 0 }));
    const body = k.lathe(lacquer, 0, 0, prof, 24);
    body.rotation.z = -Math.PI / 2;
    body.position.set(40, 7.5, 0);
    const fresh = new THREE.Color('#dcc79c'), charred = new THREE.Color('#1d1814');
    const ember = k.glow('#ff5a1c', 40, 9, 0, 46);
    k.update = (p, s) => {
      const h = s.burned ? 0 : heatLevel('resistor', s);
      lacquer.color.copy(fresh).lerp(charred, s.burned ? 1 : h * 0.5);
      lacquer.emissiveIntensity = h * 1.6;
      ember.material.opacity = h * 0.55;
    };
    [[-12.1, 3.8], [-5.6, 3.8], [0.9, 3.8], [12.9, 3.8]].forEach(([at, w], i) => {
      const ring = new THREE.Mesh(new THREE.CylinderGeometry(i === 3 ? 6.75 : 6.6, i === 3 ? 6.75 : 6.6, w, 24, 1, true), mat(bands[i], { rough: 0.38, metal: i === 3 ? 0.7 : 0 }));
      ring.rotation.z = -Math.PI / 2;
      ring.position.set(40 + at, 7.5, 0);
      k.put(ring);
    });
    k.labelAt = [40, 22, 0];
  },

  // a ceramic disc, dipped in lacquer, with its value as a three-digit code
  capacitor(k, part) {
    const nf = Number(part.props.nf) || CAPS.capacitor.def;
    k.tube(tin(), [[0, -5, 0], [0, 9, 0], [5, 17, 0], [5, 22, 0]], 1.15, 12);
    k.tube(tin(), [[20, -5, 0], [20, 9, 0], [15, 17, 0], [15, 22, 0]], 1.15, 12);
    const lacquer = k.own(new THREE.MeshPhysicalMaterial({ color: '#dc9440', roughness: 0.36, clearcoat: 0.7, clearcoatRoughness: 0.2 }));
    const disc = new THREE.Mesh(new THREE.SphereGeometry(12, 28, 18), lacquer);
    disc.scale.set(1, 0.94, 0.3);
    disc.position.set(10, 30, 0);
    k.put(disc);
    // the lacquer runs a little way down both leads
    for (const x of [5, 15]) k.cyl(lacquer, x, 0, 1.9, 16.5, 22, 10, 2.4);
    const code = k.tex(16, 9, 12, (g) => { text(g, capCode(nf), 8, 7.2, { color: '#5a2f0b', size: 8, weight: 700 }); });
    k.decalV(code, 2, 26, 18, 35, 3.75, { rough: 0.5 });
    const fresh = new THREE.Color('#dc9440'), charred = new THREE.Color('#2a2019');
    k.update = (p, s) => { lacquer.color.copy(s.burst ? charred : fresh); };
    // up one lead, round the rim of the disc, down the other
    k.flow = [[0, 0, 0], [0, 9, 0], [5, 17, 0]];
    for (let a = 245; a >= -65; a -= 15.5) k.flow.push([10 + 13.4 * Math.cos(a * DEG), 30 + 12.7 * Math.sin(a * DEG), 0]);
    k.flow.push([15, 17, 0], [20, 9, 0], [20, 0, 0]);
    k.labelAt = [10, 50, 0];
  },

  // an electrolytic can in its sleeve: the light stripe marks the minus leg
  elcap(k, part) {
    const nf = Number(part.props.nf) || CAPS.elcap.def;
    const { w, h } = canSize(nf);
    const r = w / 2, y0 = 4, y1 = y0 + h;
    k.legs(DEFS.elcap.pins, y0 + 1);
    k.cyl(blackPlastic(), 10, 0, r - 1.2, y0 - 1.2, y0 + 0.4, 28);
    const sleeve = k.own(new THREE.MeshPhysicalMaterial({ color: '#22345f', roughness: 0.38, clearcoat: 0.5, clearcoatRoughness: 0.25 }));
    k.lathe(sleeve, 10, 0, [[r - 1.4, y0], [r, y0 + 1.4], [r, y0 + 3.2], [r - 0.7, y0 + 4], [r, y0 + 4.8], [r, y1 - 1.2], [r - 1.6, y1], [r - 3, y1]], 36);
    const lid = k.own(new THREE.MeshStandardMaterial({ color: '#d3d8de', metalness: 1, roughness: 0.3 }));
    k.cyl(lid, 10, 0, r - 2.6, y1 - 1.4, y1 - 0.2, 32);
    // the vent: lines scored into the lid, where the can opens if it must
    const vent = k.tex(w, w, 8, (g) => {
      g.strokeStyle = 'rgba(60,66,74,0.7)'; g.lineWidth = 0.6; g.lineCap = 'round';
      const c = w / 2, a = r - 5;
      g.beginPath();
      g.moveTo(c - a * 0.8, c); g.lineTo(c + a * 0.8, c);
      g.moveTo(c, c); g.lineTo(c - a * 0.45, c - a * 0.7);
      g.moveTo(c, c); g.lineTo(c + a * 0.45, c + a * 0.7);
      g.stroke();
    });
    k.decal(vent, 10 - r, -r, 10 + r, r, y1 - 0.15, { rough: 0.4, metal: 0.8 });
    // printing wraps round the sleeve: u runs round the can, v up it
    const band = (tex, mid, arc, from, to) => {
      const geo = new THREE.CylinderGeometry(r + 0.12, r + 0.12, to - from, 20, 1, true, mid - arc / 2, arc);
      const mesh = new THREE.Mesh(geo, k.flatMat(tex, { rough: 0.5 }));
      mesh.position.set(10, (from + to) / 2, 0);
      mesh.userData.flat = true;
      return k.put(mesh);
    };
    const arc = 0.95, bh = h - 9;
    const stripe = k.tex(r * arc, bh, 10, (g, tw, th) => {
      g.fillStyle = '#c2cbdc'; g.fillRect(0, 0, tw, th);
      g.fillStyle = '#27324d';
      for (let y = 5; y < th - 3; y += 9) g.fillRect(tw / 2 - 2.6, y, 5.2, 1.5);
    });
    band(stripe, 1.2, arc, y0 + 5.5, y0 + 5.5 + bh);              // on the side of the minus leg, turned a little to the front
    const value = formatFarads(nf).replace(' ', '');
    const print = k.tex(r * 1.5, bh, 10, (g, tw, th) => {
      g.translate(tw / 2, th / 2); g.rotate(-Math.PI / 2);
      text(g, value, 0, -1.2, { color: '#e4eaf6', size: 6.6, weight: 700 });
      text(g, `${CAPS.elcap.maxV} V`, 0, 6.2, { color: '#9fb0d0', size: 5.2, weight: 600 });
    });
    band(print, -0.25, 1.5, y0 + 5.5, y0 + 5.5 + bh);             // towards the front
    const plus = k.tex(9, 9, 10, (g) => { text(g, '+', 4.5, 7.6, { color: '#c2331f', size: 10, weight: 700 }); });
    k.decal(plus, 10 - r - 10, -1, 10 - r - 1, 8, 0.5);
    // what is left of the lid once the can has burst
    const torn = k.lathe(mat('#4a3b2f', { rough: 0.8, flat: true }), 10, 0, [[r - 2.6, y1 - 0.4], [r - 4, y1 + 4.5], [r * 0.45, y1 + 1.5], [r * 0.2, y1 + 6], [0, y1 + 2.5]], 9);
    torn.visible = false;
    const blue = new THREE.Color('#22345f'), charred = new THREE.Color('#1d1a19');
    k.update = (p, s) => {
      torn.visible = !!s.burst;
      sleeve.color.copy(s.burst ? charred : blue);
    };
    k.labelAt = [10, y1 + 14, 0];
  },

  button(k, part) {
    const caps = { red: '#d63a30', blue: '#2d6fd8', green: '#2f9e4d', yellow: '#e2b318', black: '#2a2d32' };
    for (const p of DEFS.button.pins) k.box(tin(), p.x - 1.7, p.x + 1.7, -5, 8, p.y < 30 ? p.y - 0.6 : 52, p.y < 30 ? 8 : p.y + 0.6);
    k.slab(mat('#26292e', { rough: 0.45 }), -6, 6, 46, 54, 1, 15, 4, 0.8);
    k.slab(tin(), -3.5, 8.5, 43.5, 51.5, 15, 16.2, 3, 0.3);
    for (const [x, z] of [[1, 13], [39, 13], [1, 47], [39, 47]]) k.cyl(mat('#3b3f46', { rough: 0.5 }), x, z, 2, 16.2, 17, 10);
    let cap;
    k.sub('press', () => {
      cap = k.lathe(mat(caps[part.props.color] || caps.red, { rough: 0.3, clearcoat: 0.5 }), 20, 30, [[0, 16], [13.5, 16], [13.5, 24.5], [12.6, 26], [11, 26.8], [0, 27]], 28);
    });
    k.update = (p, s) => { cap.position.y = s.pressed ? -3.2 : 0; };
    k.labelAt = [20, 34, 30];
  },

  slide(k, part) {
    k.legs(DEFS.slide.pins, 3);
    let lever;
    k.sub('toggle', () => {
      k.slab(tin(), -10, -10, 50, 10, 2, 16, 2, 0.8);
      k.box(mat('#111315', { rough: 0.5 }), 0, 40, 15.6, 16.3, -5.5, 5.5);
      lever = k.slab(mat('#eceef0', { rough: 0.35 }), -7, -4, 7, 4, 16, 27, 1.5, 0.7);
    });
    const target = (p) => (Number(p.props.pos) === 1 ? 30 : 10);
    lever.position.x = target(part);
    k.update = (p) => { lever.position.x += (target(p) - lever.position.x) * 0.35; };
    k.animated = (s, p) => Math.abs(lever.position.x - target(p)) > 0.05;
    k.labelAt = [20, 34, 0];
  },

  pot(k) {
    k.legs(DEFS.pot.pins, 4);
    const shell = k.own(new THREE.MeshPhysicalMaterial({ color: '#2a5db3', roughness: 0.4, clearcoat: 0.4, clearcoatRoughness: 0.15, emissive: new THREE.Color('#ff3408'), emissiveIntensity: 0 }));
    k.slab(shell, -10, -46, 50, 8, 3, 22, 5, 1);
    const blue = new THREE.Color('#2a5db3'), charred = new THREE.Color('#1d1814');
    const ember = k.glow('#ff5a1c', 20, 14, -19, 70);
    const ticks = k.tex(60, 54, 6, (g) => {
      g.translate(10, 46);
      g.strokeStyle = 'rgba(223,231,245,0.8)'; g.lineWidth = 1.1;
      for (let i = 0; i <= 10; i++) {
        const t = (-135 + i * 27) * DEG;
        g.beginPath(); g.moveTo(20 + Math.sin(t) * 21.5, -19 - Math.cos(t) * 21.5); g.lineTo(20 + Math.sin(t) * 25.5, -19 - Math.cos(t) * 25.5); g.stroke();
      }
    });
    k.decal(ticks, -10, -46, 50, 8, 22.05);
    const knob = k.sub('knob', () => {
      k.lathe(mat('#eef0f3', { rough: 0.3, clearcoat: 0.6 }), 0, 0, [[0, 22], [19, 22], [19, 25], [16.5, 26], [15.5, 39], [14, 41], [0, 41.4]], 36);
      k.box(mat('#d8452f', { rough: 0.4 }), -1.7, 1.7, 41.2, 42.2, -15, 0);
    }, [20, 0, -19]);
    k.update = (p, s) => {
      knob.rotation.y = -(-135 + (Number(p.props.value) / 100) * 270) * DEG;
      const h = s.burned ? 0 : heatLevel('pot', s);
      shell.color.copy(blue).lerp(charred, s.burned ? 0.85 : h * 0.4);
      shell.emissiveIntensity = h * 0.55;
      ember.material.opacity = h * 0.32;
    };
    k.acts.knob = { x: 20, y: -19, h: 41 };
    k.labelAt = [20, 52, -19];
  },

  ldr(k) {
    k.legs(DEFS.ldr.pins, 20);
    k.cyl(mat('#e4dfd2', { rough: 0.45 }), 10, 0, 13.5, 20, 25, 28);
    const face = k.tex(27, 27, 8, (g) => {
      g.fillStyle = '#e9e4d8'; g.beginPath(); g.arc(13.5, 13.5, 13.4, 0, 7); g.fill();
      g.strokeStyle = '#c44a2d'; g.lineWidth = 1.7; g.lineJoin = 'round';
      g.beginPath(); g.moveTo(4.5, 7.5);
      for (const [x, y] of [[22.5, 7.5], [22.5, 10.5], [4.5, 10.5], [4.5, 13.5], [22.5, 13.5], [22.5, 16.5], [4.5, 16.5], [4.5, 19.5], [22.5, 19.5]]) g.lineTo(x, y);
      g.stroke();
    });
    k.decal(face, -3.5, -13.5, 23.5, 13.5, 25.05, { rough: 0.12 });
    const sun = k.glow('#ffe27a', 10, 30, 0, 64);
    k.update = (p) => { sun.material.opacity = (Number(p.props.light) / 100) * 0.5; };
    k.labelAt = [10, 36, 0];
  },

  // a bead of epoxy on two wires that spread to the pitch of the holes
  ntc(k) {
    k.tube(tin(), [[0, -5, 0], [0, 12, 0], [6, 23, 0], [6, 30, 0]], 1.1, 12);
    k.tube(tin(), [[20, -5, 0], [20, 12, 0], [14, 23, 0], [14, 30, 0]], 1.1, 12);
    k.lathe(mat('#1b1d20', { rough: 0.25, clearcoat: 0.7 }), 10, 0, [[0, 21], [3, 21.6], [6.4, 25], [9, 30], [9.6, 34.5], [8.6, 39.4], [5.6, 42.8], [0, 43.8]], 28);
    // warmer than the room shows as a red halo, colder as a blue one
    const halo = k.glow('#ff6a3c', 10, 34, 0, 58);
    const hot = new THREE.Color('#ff6a3c'), cold = new THREE.Color('#6ab4ff');
    k.update = (p) => {
      const off = Math.max(-1, Math.min(1, (Number(p.props.temperature) - 25) / 70));
      halo.material.color.copy(off >= 0 ? hot : cold);
      halo.material.opacity = Math.abs(off) * 0.5;
    };
    k.flow = [[0, 0, 0], [0, 12, 0], [6, 23, 0], [6, 34, 0], [14, 34, 0], [14, 23, 0], [20, 12, 0], [20, 0, 0]];
    k.labelAt = [10, 54, 0];
  },

  // the probe of a capacitive soil moisture sensor, lying flat on its pins
  soil(k) {
    const P = DEFS.soil.pins;
    k.legs(P, PCB_TOP + 1.6, -5, 1.2, gold());
    k.box(blackPlastic(), P[0].x - 5, P[P.length - 1].x + 5, 3, 9, -5, 5);
    const blade = (path, y0) => { path.moveTo(-12, y0); path.lineTo(52, y0); path.lineTo(52, -184); path.lineTo(20, -213); path.lineTo(-12, -184); path.closePath(); };
    const outline = new THREE.Shape();
    blade(outline, 12);
    k.extrude(mat('#17191c', { rough: 0.42, clearcoat: 0.6, ccRough: 0.25 }), outline, 9, PCB_TOP, 0.4);
    const silk = k.tex(64, 226, 5, (g) => {
      g.translate(12, 214);
      g.fillStyle = '#24272c';
      g.beginPath(); g.moveTo(-6, -82); g.lineTo(17, -82); g.lineTo(17, -200); g.lineTo(-6, -180); g.closePath(); g.fill();
      g.beginPath(); g.moveTo(23, -82); g.lineTo(46, -82); g.lineTo(46, -180); g.lineTo(23, -200); g.closePath(); g.fill();
      g.fillStyle = '#e9edf1'; g.fillRect(-12, -78.7, 64, 1.4);
      for (const p of P) { g.fillStyle = '#d9b45a'; g.beginPath(); g.arc(p.x, p.y, 5.2, 0, 7); g.fill(); }
      ['GND', 'VCC', 'AOUT'].forEach((t, i) => text(g, t, P[i].x, -9.4, { color: '#e9edf1', size: 5 }));
      text(g, 'Capacitive Soil', 20, -66, { color: '#e9edf1', size: 5 });
      text(g, 'Moisture Sensor v1.2', 20, -59, { color: '#e9edf1', size: 5 });
    });
    k.decal(silk, -12, -214, 52, 12, PCB_TOP + 0.05, { rough: 0.5 });
    // the wetter the soil, the bluer the blade
    const water = k.decal(k.tex(64, 136, 3, (g) => {
      g.translate(12, 214);
      g.fillStyle = '#3d8bff';
      g.beginPath(); blade(g, -78); g.fill();
    }), -12, -214, 52, -78, PCB_TOP + 0.14, { rough: 0.2 });
    water.renderOrder = 1;      // over the printing, which is see-through as well
    k.box(chip(), 11, 29, PCB_TOP, PCB_TOP + 3, -50, -35);
    smallParts(k, [[-5, -48, 8, 4.6], [37, -48, 8, 4.6], [-5, -38, 8, 4.6], [37, -38, 8, 4.6]]);
    k.update = (p) => { water.material.opacity = Math.max(0, Math.min(1, Number(p.props.moisture) / 100)) * 0.36; };
    k.labelAt = [20, 30, -120];
  },

  // two springy blades in a glass tube, and the magnet that closes them
  reed(k) {
    k.tube(tin(), [[0, -5, 0], [0, 5, 0], [2.5, 7.5, 0], [14, 7.5, 0]], 1.15, 14);
    k.tube(tin(), [[80, -5, 0], [80, 5, 0], [77.5, 7.5, 0], [66, 7.5, 0]], 1.15, 14);
    let upper, magnet;
    k.sub('toggle', () => {
      upper = k.box(mat('#8f969e', { metal: 1, rough: 0.3 }), 14, 44, 8.1, 8.9, -1.6, 1.6);
      k.box(mat('#aab1b9', { metal: 1, rough: 0.3 }), 36, 66, 6.1, 6.9, -1.6, 1.6);
      const glass = k.own(new THREE.MeshPhysicalMaterial({ color: '#bfe6cc', roughness: 0.05, transparent: true, opacity: 0.34, clearcoat: 1, clearcoatRoughness: 0.05, depthWrite: false }));
      const tube = k.lathe(glass, 0, 0, [[0, -29], [4, -28.4], [6.6, -26], [7.5, -22], [7.5, 22], [6.6, 26], [4, 28.4], [0, 29]], 24);
      tube.rotation.z = -Math.PI / 2;
      tube.position.set(40, 7.5, 0);
      magnet = k.sub(null, () => {
        k.box(mat('#d63a30', { rough: 0.4 }), 23, 40, 0, 9, -5.5, 5.5);
        k.box(mat('#2d6fd8', { rough: 0.4 }), 40, 57, 0, 9, -5.5, 5.5);
        const poles = k.tex(34, 11, 8, (g) => { text(g, 'N', 8.5, 8.3, { color: '#ffffff', size: 8, weight: 700 }); text(g, 'S', 25.5, 8.3, { color: '#ffffff', size: 8, weight: 700 }); });
        k.decal(poles, 23, -5.5, 57, 5.5, 9.06);
      });
    });
    // the model is built with the magnet away, so that the box around it holds both places
    const near = (p) => Number(p.props.pos) === 1;
    const place = (p) => (near(p) ? -17 : -45);
    magnet.position.z = -45;
    k.update = (p, s) => {
      magnet.position.z += (place(p) - magnet.position.z) * 0.3;
      const closed = typeof s.closed === 'boolean' ? s.closed : near(p);
      upper.position.y = closed ? 7.3 : 8.5;
    };
    k.animated = (s, p) => Math.abs(magnet.position.z - place(p)) > 0.05;
    k.labelAt = [40, 16, -17];
  },

  // a ball in a metal can on two legs: click it and the legs bend over to the right
  tilt(k) {
    k.legs(DEFS.tilt.pins, 14, -5, 1.15);
    // the two bends, one inside the other, around the point the can turns about
    const bends = [24, 4].map((r) => {
      const arc = new THREE.Mesh(new THREE.TorusGeometry(r, 1.15, 8, 20, 100 * DEG), tin());
      arc.rotation.z = 80 * DEG;
      arc.position.set(24, 14, 0);
      arc.visible = false;
      return k.put(arc);
    });
    const can = k.sub('toggle', () => {
      k.cyl(tin(), -24, 0, 1.15, 0, 6, 8);
      k.cyl(tin(), -4, 0, 1.15, 0, 6, 8);
      k.cyl(mat('#23262b', { rough: 0.5 }), -14, 0, 11.6, 6, 12, 24);
      k.lathe(steel(), -14, 0, [[0, 12], [12, 12], [12, 42], [10.6, 46.5], [7, 49.4], [0, 50.2]], 28);
    }, [24, 14, 0]);
    const lean = (p) => (Number(p.props.pos) === 1 ? -100 * DEG : 0);
    k.update = (p) => {
      can.rotation.z += (lean(p) - can.rotation.z) * 0.3;
      for (const arc of bends) arc.visible = can.rotation.z < -50 * DEG;
    };
    k.animated = (s, p) => Math.abs(can.rotation.z - lean(p)) > 0.004;
    k.labelAt = [10, 72, 0];
  },

  buzzer(k) {
    k.legs(DEFS.buzzer.pins, 4);
    k.lathe(mat('#1b1d21', { rough: 0.36 }), 20, 0, [[0, 3], [25, 3], [25, 36], [23.5, 38], [0, 38]], 40);
    const top = k.tex(50, 50, 6, (g) => {
      g.strokeStyle = '#3a3e45'; g.lineWidth = 1.2; g.beginPath(); g.arc(25, 25, 19, 0, 7); g.stroke();
      g.fillStyle = '#040405'; g.beginPath(); g.arc(25, 25, 4.6, 0, 7); g.fill();
      text(g, '+', 9, 19, { color: '#cfd4da', size: 10, weight: 700 });
    });
    k.decal(top, -5, -25, 45, 25, 38.05, { rough: 0.4 });
    const ringMat = k.own(new THREE.MeshBasicMaterial({ color: '#ffb070', transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide }));
    const rings = [0, 1].map(() => {
      const geo = new THREE.RingGeometry(24, 26.4, 48);
      geo.rotateX(-Math.PI / 2);
      const m = new THREE.Mesh(geo, ringMat.clone());
      k.own(m.material);
      m.position.set(20, 40, 0);
      m.userData.ghost = true;
      m.raycast = () => {};
      return k.put(m);
    });
    k.update = (p, s, now) => {
      const on = s.vol > 0.02;
      rings.forEach((r, i) => {
        const ph = ((now / 520) + i * 0.5) % 1;
        r.scale.setScalar(1 + ph * 0.9);
        r.position.y = 40 + ph * 14;
        r.material.opacity = on ? (1 - ph) * 0.85 : 0;
      });
    };
    k.animated = (s) => s.vol > 0.02;
    k.labelAt = [20, 48, 0];
  },

  servo(k) {
    k.legs(DEFS.servo.pins, 4);
    k.slab(blackPlastic(), -8, -6, 48, 6, 3, 17, 1.5, 0.6);
    // the servo's own leads leave the back half of its connector; a wire plugs into the front half
    for (const p of DEFS.servo.pins) k.pin(p.id, p.x, 16, 2.2, 'leg');
    const lead = (x, x2, color) => k.tube(mat(color, { rough: 0.5 }), [[x, 16, -3.6], [x, 24, -9], [(x + x2) / 2, 7, -46], [x2, 9, -80], [x2, 12, -96]], 1.7, 28);
    lead(0, 14, '#6b4423'); lead(20, 20, '#d12c2c'); lead(40, 26, '#f08a1c');
    const blue = mat('#2f72dc', { rough: 0.3, clearcoat: 0.6 });
    k.slab(blue, -24, -140, 64, -94, 0, 54, 4, 1.2);
    k.slab(blue, -38, -139, 78, -95, 34, 39.5, 3, 0.8);
    for (const x of [-31, 71]) k.cyl(mat('#0c0d0f', { rough: 0.7 }), x, -117, 3.4, 39.4, 39.7, 14);
    k.cyl(blue, 42, -117, 15, 54, 62, 32);
    k.cyl(blue, 12, -117, 8, 54, 59, 24);
    const name = k.tex(40, 14, 8, (g) => { text(g, 'SG90', 20, 10.5, { color: '#dbe7fb', size: 9, weight: 700 }); });
    k.decalV(name, 0, 14, 40, 28, -93.9, { rough: 0.3 });
    k.cyl(mat('#f2f3f4', { rough: 0.4 }), 42, -117, 5.5, 62, 68, 20);
    const arm = new THREE.Shape();
    arm.moveTo(-5, 0); arm.lineTo(-2.5, -41); arm.absarc(0, -41, 2.5, Math.PI, 0, true);
    arm.lineTo(5, 0); arm.lineTo(2.5, 25); arm.absarc(0, 25, 2.5, 0, Math.PI, true); arm.lineTo(-5, 0);
    const horn = k.sub(null, () => {
      k.extrude(mat('#f4f5f6', { rough: 0.38 }), arm, 66.5, 69.5, 0.5);
      for (const z of [-33, -23, -13]) k.cyl(mat('#8f959c', { rough: 0.6 }), 0, z, 1.3, 69.4, 69.7, 10);
      k.cyl(steel(), 0, 0, 3.6, 69.5, 71, 16);
    }, [42, 0, -117]);
    k.update = (p, s) => { horn.rotation.y = -((s.angle === undefined ? 90 : s.angle) - 90) * DEG; };
    k.labelAt = [42, 84, -117];
  },

  dht22(k) {
    k.legs(DEFS.dht22.pins, 18);
    k.slab(mat('#f3f4f5', { rough: 0.5 }), -10, -15, 70, 9, 16, 90, 3, 1);
    const face = k.tex(80, 74, 6, (g) => {
      g.fillStyle = '#f6f7f8'; g.fillRect(0, 0, 80, 74);
      for (let r = 0; r < 5; r++) for (let c = 0; c < 6; c++) {
        g.fillStyle = '#8c9299'; g.fillRect(7 + c * 11.4, 6 + r * 9, 7.5, 4.6);
        g.fillStyle = '#c9cdd2'; g.fillRect(7 + c * 11.4, 9.4 + r * 9, 7.5, 1.2);
      }
      text(g, 'DHT22', 40, 63, { color: '#5a616a', size: 8, weight: 700 });
    });
    k.decalV(face, -9, 17, 69, 89, 9.06, { opaque: true, rough: 0.5 });
    k.labelAt = [30, 100, -3];
  },

  hcsr04(k) {
    k.legs(DEFS.hcsr04.pins, 20);
    k.box(blackPlastic(), -6, 66, 14, 19, -3.4, 3.4);
    const board = mat('#1f5fa8', { rough: 0.4, clearcoat: 0.6, ccRough: 0.25 });
    const pcb = new THREE.Mesh(new THREE.BoxGeometry(176, 86, 5), board);
    pcb.position.set(30, 61, -2.5);
    k.put(pcb);
    const mesh = k.tex(48, 48, 6, (g) => {
      g.fillStyle = '#23262b'; g.beginPath(); g.arc(24, 24, 24, 0, 7); g.fill();
      g.fillStyle = '#0b0c0e';
      for (let y = 2; y < 48; y += 4) for (let x = 2; x < 48; x += 4) { if (Math.hypot(x - 24, y - 24) < 22.5) { g.beginPath(); g.arc(x, y, 1.1, 0, 7); g.fill(); } }
    });
    for (const x of [-14, 74]) {
      k.cylZ(steel(), x, 64, 31, 0, 26);
      k.decalV(mesh, x - 24, 40, x + 24, 88, 26.06, { rough: 0.6 });
    }
    const xtal = new THREE.Mesh(new THREE.CapsuleGeometry(4.6, 15, 6, 14), steel());
    xtal.rotation.z = Math.PI / 2;
    xtal.position.set(30, 95, 4.4);
    k.put(xtal);
    const silk = k.tex(176, 22, 6, (g) => {
      g.translate(58, 0);
      text(g, 'T', -14, 9, { color: '#d6e4f7', size: 7, weight: 700 }); text(g, 'R', 74, 9, { color: '#d6e4f7', size: 7, weight: 700 });
      ['Vcc', 'Trig', 'Echo', 'Gnd'].forEach((t, i) => text(g, t, i * 20, 16, { color: '#d6e4f7', size: 5.6 }));
    });
    k.decalV(silk, -58, 18, 118, 40, 0.06, { rough: 0.4 });
    // sound leaving the transmitter
    const waves = [0, 1].map(() => {
      const m = k.own(new THREE.MeshBasicMaterial({ color: '#ffb070', transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide }));
      const r = new THREE.Mesh(new THREE.RingGeometry(21, 23.4, 48), m);
      r.position.set(-14, 64, 30);
      r.userData.ghost = true;
      r.raycast = () => {};
      return k.put(r);
    });
    let showUntil = 0;
    k.update = (p, s, now) => {
      if (s.busy) showUntil = now + 160;
      const on = now < showUntil;
      waves.forEach((r, i) => {
        const ph = ((now / 420) + i * 0.5) % 1;
        r.position.z = 30 + ph * 46;
        r.scale.setScalar(1 + ph * 0.7);
        r.material.opacity = on ? (1 - ph) * 0.85 : 0;
      });
    };
    k.animated = (s) => !!s.busy || performance.now() < showUntil;
    k.labelAt = [30, 114, 0];
  },

  pir(k) {
    for (const p of DEFS.pir.pins) k.tube(tin(), [[p.x, -5, 0], [p.x, 9, 0], [p.x, 12.5, -4], [p.x, 13.2, -20]], 1.2, 14);
    k.slab(mat('#1f7a4d', { rough: 0.42, clearcoat: 0.6, ccRough: 0.25 }), -28, -94, 68, -16, 12, 15, 5, 0.4);
    for (const [x, z] of [[-20, -86], [60, -86], [-20, -24], [60, -24]]) k.cyl(steel(), x, z, 3.4, 0, 12, 12);
    k.box(blackPlastic(), -6, 46, 15, 18, -24, -17);
    const domeMat = k.own(new THREE.MeshPhysicalMaterial({ color: '#f4f5f6', roughness: 0.16, clearcoat: 1, clearcoatRoughness: 0.1, flatShading: true, emissive: new THREE.Color('#ff5a48'), emissiveIntensity: 0 }));
    k.sub('motion', () => {
      k.slab(mat('#eceef0', { rough: 0.4 }), -12, -88, 52, -24, 15, 21, 4, 0.8);
      const dome = new THREE.Mesh(new THREE.SphereGeometry(30, 14, 7, 0, Math.PI * 2, 0, Math.PI / 2), domeMat);
      dome.position.set(20, 21, -56);
      k.put(dome);
    });
    const halo = k.glow('#ff5a48', 20, 40, -56, 120);
    const idle = new THREE.Color('#f4f5f6'), seen = new THREE.Color('#ffd0c8');
    k.update = (p, s) => {
      domeMat.color.copy(p.props.motion ? seen : idle);
      domeMat.emissiveIntensity = s.out ? 0.5 : 0;
      halo.material.opacity = s.out ? 0.42 : 0;
    };
    k.labelAt = [20, 62, -56];
  },

  touch(k) {
    k.tube(copper(), [[0, -5, 0], [0, 5, 0], [0, 7.4, -4], [0, 7.4, -20]], 1.6, 14);
    for (const [x, z] of [[-18, -62], [18, -62], [-18, -26], [18, -26]]) k.cyl(blackPlastic(), x, z, 3, 0, 6, 12);
    let ring;
    k.sub('touch', () => {
      k.slab(copper(), -26, -70, 26, -18, 6, 9, 11, 0.9);
      const print = k.tex(52, 52, 6, (g) => {
        g.translate(26, 70);
        g.strokeStyle = 'rgba(120,62,22,0.8)'; g.lineWidth = 1.6; g.lineCap = 'round';
        for (const [rx, ry, cy] of [[5, 7, -33], [10, 12, -37], [15, 16, -43]]) { g.beginPath(); g.ellipse(0, cy, rx, ry, 0, Math.PI * 1.08, Math.PI * 1.92); g.stroke(); }
        g.beginPath(); g.moveTo(0, -34); g.lineTo(0, -28); g.stroke();
      });
      k.decal(print, -26, -70, 26, -18, 9.05, { rough: 0.3, metal: 0.8 });
      const m = k.own(new THREE.MeshBasicMaterial({ color: '#ffb070', transparent: true, opacity: 0, depthWrite: false }));
      const outline = roundedRect(-30, -74, 30, -14, 14);
      outline.holes.push(roundedRect(-27.4, -71.4, 27.4, -16.6, 11.6));
      const geo = new THREE.ShapeGeometry(outline, 10);
      geo.rotateX(Math.PI / 2);
      ring = new THREE.Mesh(geo, m);
      m.side = THREE.DoubleSide;
      ring.position.y = 9.4;
      ring.userData.ghost = true;
      ring.raycast = () => {};
      k.put(ring);
    });
    k.update = (p, s) => { ring.material.opacity = s.touching ? 1 : 0; };
    k.labelAt = [0, 22, -44];
  },

  neopixel(k, part) {
    const n = Number(part.props.pixels) || 12;
    const size = n > 16 ? 6.5 : 9;
    for (const p of DEFS.neopixel.pins) k.tube(tin(), [[p.x, -5, 0], [p.x, 5, 0], [p.x, 8, -6], [20 + (p.x - 20) * 0.9, 9.4, -25]], 1.2, 14);
    const ring = new THREE.Shape();
    ring.absarc(20, -80, 62, 0, Math.PI * 2, false);
    const hole = new THREE.Path();
    hole.absarc(20, -80, 40, 0, Math.PI * 2, true);
    ring.holes.push(hole);
    k.extrude(mat('#141619', { rough: 0.45, clearcoat: 0.6, ccRough: 0.25 }), ring, 8, 11, 0.4).geometry.computeVertexNormals();
    for (const [x, z] of [[-34, -80], [74, -80], [20, -134]]) k.cyl(blackPlastic(), x, z, 3, 0, 8, 10);
    const names = k.tex(52, 9, 8, (g) => { ['G', '5V', 'DI'].forEach((t, i) => text(g, t, 6 + i * 20, 6.5, { color: '#aeb5bd', size: 5.4 })); });
    k.decal(names, -6, -36, 46, -27, 11.05);
    const spots = [];
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 - Math.PI / 2;
      spots.push([20 + Math.cos(a) * 51, -80 + Math.sin(a) * 51, a]);
    }
    k.update = pixelLeds(k, spots, size, 11);
    k.labelAt = [20, 26, -80];
  },

  // The strip lies a little above the bench on feet, as the ring does, so that its
  // leads can bend down into a breadboard.
  strip(k, part) {
    const def = DEFS.strip, P = def.pins;
    for (const p of P) k.tube(tin(), [[p.x, -5, 0], [p.x, 5, 0], [p.x, 8, -6], [p.x, 9.2, -24]], 1.2, 14);
    k.slab(mat('#141619', { rough: 0.45, clearcoat: 0.6, ccRough: 0.25 }), -12, -46, 412, -18, 8, 10.4, 2.5, 0.4);
    for (const x of [-4, 98, 200, 302, 404]) k.cyl(blackPlastic(), x, -38, 3, 0, 8, 10);
    const print = k.tex(424, 28, 5, (g) => {
      g.translate(12, 46);
      g.strokeStyle = 'rgba(205,122,58,0.7)'; g.lineWidth = 1.5;
      g.beginPath(); g.moveTo(58, -43); g.lineTo(382, -43); g.moveTo(58, -21); g.lineTo(382, -21); g.stroke();
      g.fillStyle = '#d9b45a';
      for (const p of P) g.fillRect(p.x - 4.5, -27, 9, 7);
      g.fillStyle = '#aeb5bd';
      for (const x of [50, 385]) { g.beginPath(); g.moveTo(x, -35.5); g.lineTo(x + 5, -32); g.lineTo(x, -28.5); g.fill(); }
      ['G', '5V', 'DI', 'DO'].forEach((t, i) => text(g, t, P[i].x, -31, { color: '#aeb5bd', size: 5.4 }));
    });
    k.decal(print, -12, -46, 412, -18, 10.45);
    k.update = pixelLeds(k, def.spots(part), def.ledSize(part), 10.4);
    k.labelAt = [200, 26, -32];
  },

  neomatrix(k, part) {
    const def = DEFS.neomatrix, P = def.pins, spots = def.spots(part);
    for (const p of P) k.tube(tin(), [[p.x, -5, 0], [p.x, 5, 0], [p.x, 8, -6], [p.x, 9.4, -28]], 1.2, 14);
    k.slab(mat('#141619', { rough: 0.45, clearcoat: 0.6, ccRough: 0.25 }), -18, -198, 158, -22, 8, 11, 4, 0.4);
    for (const [x, z] of [[-10, -190], [150, -190], [-10, -34], [150, -34]]) k.cyl(blackPlastic(), x, z, 3, 0, 8, 10);
    const print = k.tex(176, 176, 4, (g) => {
      g.translate(18, 198);
      // a thin line from LED to LED shows the way the data takes
      g.strokeStyle = '#3b4048'; g.lineWidth = 1.1; g.lineJoin = 'round';
      g.beginPath();
      spots.forEach(([x, z], i) => (i ? g.lineTo(x, z) : g.moveTo(x, z)));
      g.stroke();
      ['G', '5V', 'DI', 'DO'].forEach((t, i) => text(g, t, P[i].x, -25.5, { color: '#aeb5bd', size: 5.4 }));
    });
    k.decal(print, -18, -198, 158, -22, 11.05);
    k.update = pixelLeds(k, spots, def.ledSize(part), 11);
    k.labelAt = [70, 22, -210];
  },

  mic(k) {
    const def = DEFS.mic;
    breakout(k, def, '#a8282c', -14, -118, 74, 12, (g) => {
      ringHole(g, 56, -72, 5);
      ['AO', 'G', '+', 'DO'].forEach((t, i) => text(g, t, def.pins[i].x, -9.4, { color: '#f3d3d4', size: 5.2 }));
    });
    smallParts(k, [[-8, -52, 8, 4.6], [-8, -42, 8, 4.6], [52, -52, 8, 4.6], [52, -42, 8, 4.6]]);
    // the comparator
    k.slab(chip(), 14, -52, 46, -34, PCB_TOP, PCB_TOP + 3.4, 1.5, 0.3);
    const name = k.tex(32, 18, 8, (g) => { text(g, 'LM393', 16, 11.4, { color: '#8f98a3', size: 4.6 }); });
    k.decal(name, 14, -52, 46, -34, PCB_TOP + 3.45, { rough: 0.4 });
    // the trimmer that sets the threshold: its slot turns with the setting
    k.slab(mat('#2a5db3', { rough: 0.4, clearcoat: 0.4 }), -2, -86, 28, -60, PCB_TOP, PCB_TOP + 11, 2, 0.6);
    const screw = k.sub(null, () => {
      k.cyl(gold(), 0, 0, 8, PCB_TOP + 11, PCB_TOP + 12.4, 24);
      k.box(mat('#5a4310', { rough: 0.6 }), -1, 1, PCB_TOP + 12.4, PCB_TOP + 12.7, -7, 7);
    }, [13, 0, -73]);
    const pwr = emissive(k, '#5a1f1c', { emissive: '#ff4a3d', rough: 0.3 });
    k.box(pwr, -7, 1, PCB_TOP, PCB_TOP + 2.4, -28, -23);
    const out = emissive(k, '#1f3a22', { emissive: '#4dff7a', rough: 0.3 });
    k.box(out, 59, 67, PCB_TOP, PCB_TOP + 2.4, -28, -23);
    // the microphone: a metal can with felt over its opening
    const top = PCB_TOP + 15;
    k.sub('clap', () => {
      k.cyl(steel(), 30, -106, 17, PCB_TOP, top, 32);
      k.cyl(mat('#17181b', { rough: 0.95 }), 30, -106, 12.5, top, top + 0.3, 28);
    });
    const around = (r0, r1, color) => { const ring = haloRing(k, circleRing(r0, r1), top + 0.6, color); ring.position.x = 30; ring.position.z = -106; return ring; };
    const ring = around(19, 21.6);
    const waves = [around(25.5, 27.5, '#4d9bff'), around(32.5, 34.5, '#4d9bff')];
    k.update = (p, s) => {
      pwr.emissiveIntensity = s.powered ? 1.6 : 0;
      out.emissiveIntensity = s.out ? 1.6 : 0;
      ring.material.opacity = s.clap ? 1 : 0;
      for (const w of waves) w.material.opacity = (s.loud || 0) * 0.8;
      screw.rotation.y = -(-135 + (Number(p.props.threshold) / 100) * 270) * DEG;
    };
    k.labelAt = [30, 38, -126];
  },

  lcd1602(k, part) {
    const addr = '0x' + (Number(part.props.addr) || 39).toString(16).toUpperCase();
    for (const [x, z] of [[26, -34], [342, -34], [26, 96], [342, 96]]) k.cyl(steel(), x, z, 5, 0, 10, 14);
    k.slab(mat('#1d6b45', { rough: 0.42, clearcoat: 0.6, ccRough: 0.25 }), -10, -44, 352, 106, 10, 13, 5, 0.4);
    const silk = k.tex(362, 150, 4, (g) => {
      g.translate(10, 44);
      for (const [x, y] of [[26, -34], [342, -34], [26, 96], [342, 96]]) {
        g.fillStyle = '#c9b36a'; g.beginPath(); g.arc(x, y, 5.6, 0, 7); g.fill();
        g.fillStyle = '#0a0b0d'; g.beginPath(); g.arc(x, y, 3, 0, 7); g.fill();
      }
      ['GND', 'VCC', 'SDA', 'SCL'].forEach((t, i) => text(g, t, 10, i * 20 + 2.2, { color: '#d5ecd9', size: 5.8, align: 'left' }));
      text(g, 'LCD 1602 · I2C ' + addr, 184, 97, { color: '#d5ecd9', size: 6.6 });
    });
    k.decal(silk, -10, -44, 352, 106, 13.05, { rough: 0.5 });
    k.slab(mat('#121417', { rough: 0.36, metal: 0.5 }), 40, -26, 330, 78, 13, 30, 4, 1.2);
    const bg = k.own(new THREE.MeshBasicMaterial({ color: '#15203f' }));
    const scr = new THREE.PlaneGeometry(272, 80);
    scr.rotateX(-Math.PI / 2);
    const screen = new THREE.Mesh(scr, bg);
    screen.position.set(185, 30.06, 26);
    k.put(screen);
    const cv = lcdCanvas(null, false);
    const dots = new THREE.CanvasTexture(cv);
    dots.colorSpace = THREE.SRGBColorSpace;
    dots.magFilter = THREE.NearestFilter;
    k.own(dots);
    k.decal(dots, 55, 2.7, 315, 49.3, 30.12, { material: k.own(new THREE.MeshBasicMaterial({ map: dots, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 })) });
    // a pane of glass over the display catches the light
    const glass = k.own(new THREE.MeshPhysicalMaterial({ color: '#ffffff', transparent: true, opacity: 0.1, roughness: 0.04, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.03, depthWrite: false }));
    const pane = k.decal(null, 49, -14, 321, 66, 30.3, { material: glass });
    pane.userData.ghost = true;
    k.box(blackPlastic(), -6.5, 6.5, 13, 18, -8, 68);
    const posts = new THREE.InstancedMesh(new THREE.BoxGeometry(4.2, 15, 4.2), gold(), 4);
    const m4 = new THREE.Matrix4();
    DEFS.lcd1602.pins.forEach((p, i) => { posts.setMatrixAt(i, m4.makeTranslation(p.x, 25.5, p.y)); k.pin(p.id, p.x, 18, p.y, 'post'); });
    k.put(posts);
    let stamp;
    k.update = (p, s, now) => {
      const blink = s.model && s.model.blink ? Math.floor(now / 450) : 0;
      const key = s.stamp + ':' + blink + ':' + !!s.powered;
      if (stamp === key) return;
      stamp = key;
      const lit = s.powered && s.model && s.model.backlight;
      bg.color.set(!s.powered ? '#15203f' : lit ? '#1f49d8' : '#16255a');
      lcdCanvas(s.model, s.powered, cv);
      dots.needsUpdate = true;
    };
    k.animated = (s) => !!(s.model && s.model.blink);
    k.labelAt = [185, 44, -44];
  },

  oled(k, part) {
    const addr = '0x' + (Number(part.props.addr) || 60).toString(16).toUpperCase();
    for (const [x, z] of [[-18, 20], [78, 20], [-18, 110], [78, 110]]) k.cyl(steel(), x, z, 4, 0, 8, 12);
    k.slab(mat('#17325c', { rough: 0.42, clearcoat: 0.6, ccRough: 0.25 }), -26, -10, 86, 118, 8, 11, 5, 0.4);
    const silk = k.tex(112, 128, 5, (g) => {
      g.translate(26, 10);
      for (const [x, y] of [[-18, 20], [78, 20], [-18, 110], [78, 110]]) {
        g.fillStyle = '#c9b36a'; g.beginPath(); g.arc(x, y, 4.4, 0, 7); g.fill();
        g.fillStyle = '#0a0b0d'; g.beginPath(); g.arc(x, y, 2.4, 0, 7); g.fill();
      }
      ['GND', 'VCC', 'SCL', 'SDA'].forEach((t, i) => text(g, t, i * 20, 16, { color: '#cfdcf2', size: 5.6 }));
      text(g, 'SSD1306 · ' + addr, 30, 108, { color: '#8ea6cf', size: 5.6 });
    });
    k.decal(silk, -26, -10, 86, 118, 11.05, { rough: 0.5 });
    k.slab(mat('#030406', { rough: 0.06, clearcoat: 1, ccRough: 0.03 }), -22, 33, 82, 95, 11, 13.6, 2, 0.4);
    const cv = document.createElement('canvas');
    cv.width = 128; cv.height = 64;
    const dots = new THREE.CanvasTexture(cv);
    dots.colorSpace = THREE.SRGBColorSpace;
    dots.magFilter = THREE.NearestFilter;
    k.own(dots);
    const lit = k.own(new THREE.MeshBasicMaterial({ map: dots, transparent: true, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }));
    const picture = k.decal(dots, -18, 40, 78, 88, 13.66, { material: lit });
    picture.visible = false;
    k.box(blackPlastic(), -7.5, 67.5, 11, 16, -6.5, 6.5);
    const posts = new THREE.InstancedMesh(new THREE.BoxGeometry(4.2, 15, 4.2), gold(), 4);
    const m4 = new THREE.Matrix4();
    DEFS.oled.pins.forEach((p, i) => { posts.setMatrixAt(i, m4.makeTranslation(p.x, 23.5, p.y)); k.pin(p.id, p.x, 16, p.y, 'post'); });
    k.put(posts);
    let stamp;
    k.update = (p, s) => {
      const key = s.stamp + ':' + !!s.powered;
      if (stamp === key) return;
      stamp = key;
      const on = !!(s.model && s.powered);
      picture.visible = on;
      if (on) { oledCanvas(s.model, cv); dots.needsUpdate = true; }
    };
    k.labelAt = [30, 36, -8];
  },

  mpu6050(k) {
    const def = DEFS.mpu6050;
    let pwr, ring, plate;
    // everything but the pins trembles while the module is shaken
    const body = k.sub(null, () => {
      breakout(k, def, '#1b4f9c', -10, -104, 150, 12, (g) => {
        ringHole(g, 2, -92); ringHole(g, 138, -92);
        def.pins.forEach((p) => text(g, p.id, p.x, -9.4, { color: '#cfdcf2', size: 5.2 }));
        text(g, 'GY-521', 40, -90, { color: '#8ea6cf', size: 5.6, align: 'left' });
        g.strokeStyle = '#cfdcf2'; g.lineWidth = 1.1; g.lineCap = 'round'; g.lineJoin = 'round';
        g.beginPath();
        g.moveTo(118, -56); g.lineTo(136, -56); g.moveTo(132, -59); g.lineTo(136, -56); g.lineTo(132, -53);
        g.moveTo(118, -56); g.lineTo(118, -72); g.moveTo(115, -68); g.lineTo(118, -72); g.lineTo(121, -68);
        g.stroke();
        text(g, 'X', 141, -54, { color: '#cfdcf2', size: 5 }); text(g, 'Y', 118, -75, { color: '#cfdcf2', size: 5 });
      });
      smallParts(k, [[18, -88, 8, 4.6], [30, -88, 8, 4.6], [104, -40, 8, 4.6], [116, -40, 8, 4.6], [26, -46, 4.6, 8]]);
      k.slab(chip(), 96, -90, 118, -76, PCB_TOP, PCB_TOP + 3.4, 1.5, 0.3);
      pwr = emissive(k, '#5a1f1c', { emissive: '#ff4a3d', rough: 0.3 });
      k.box(pwr, 22, 30, PCB_TOP, PCB_TOP + 2.4, -66, -61);
      k.sub('shake', () => {
        k.slab(chip(), 52, -74, 88, -38, PCB_TOP, PCB_TOP + 3.6, 2, 0.3);
        const name = k.tex(36, 36, 8, (g) => {
          g.fillStyle = '#3d4047'; g.beginPath(); g.arc(5.5, 5.5, 1.6, 0, 7); g.fill();
          text(g, 'MPU', 18, 21, { color: '#8f98a3', size: 4.8 }); text(g, '6050', 18, 27.5, { color: '#8f98a3', size: 4.8 });
        });
        k.decal(name, 52, -74, 88, -38, PCB_TOP + 3.65, { rough: 0.4 });
      });
      const outline = roundedRect(48, -78, 92, -34, 5);
      outline.holes.push(roundedRect(50.6, -75.4, 89.4, -36.6, 3));
      ring = haloRing(k, outline, PCB_TOP + 4.2);
    });
    // How the module is held, as a pane of glass above it: the sliders tilt and turn it.
    const glass = k.own(new THREE.MeshStandardMaterial({ color: '#7fb4ff', transparent: true, opacity: 0.34, roughness: 0.2, depthWrite: false }));
    plate = k.sub(null, () => {
      const pane = k.box(glass, -56, 56, -1, 1, -40, 40);
      const nose = k.box(k.own(new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.7, depthWrite: false })), 40, 56, -1.2, 1.2, -3, 3);
      for (const m of [pane, nose]) { m.userData.ghost = true; m.raycast = () => {}; }
    }, [70, 74, -46]);
    plate.rotation.order = 'YZX';
    k.update = (p, s, now) => {
      pwr.emissiveIntensity = s.powered ? 1.6 : 0;
      ring.material.opacity = s.shaking ? 1 : 0;
      body.position.set(s.shaking ? Math.sin(now / 13) * 2.4 : 0, 0, s.shaking ? Math.cos(now / 17) * 2 : 0);
      const q = p.props, roll = Number(q.roll) || 0, pitch = Number(q.pitch) || 0, yaw = Number(q.yaw) || 0;
      plate.visible = !!(roll || pitch || yaw);
      plate.rotation.set(roll * DEG, yaw * DEG, -pitch * DEG);
    };
    k.animated = (s) => !!s.shaking;
    k.labelAt = [70, 30, -112];
  },

  bme280(k, part) {
    const def = DEFS.bme280;
    const addr = '0x' + (Number(part.props.addr) || 118).toString(16).toUpperCase();
    breakout(k, def, '#5a2f87', -15, -96, 75, 12, (g) => {
      ringHole(g, 30, -84, 5.4);
      def.pins.forEach((p) => text(g, p.id, p.x, -9.4, { color: '#d9c8ef', size: 5.2 }));
      text(g, 'BME280', 30, -28, { color: '#d9c8ef', size: 6, weight: 700 });
      text(g, 'I2C ' + addr, 30, -20, { color: '#b59fd6', size: 5 });
    });
    k.slab(steel(), 20, -62, 40, -42, PCB_TOP, PCB_TOP + 4.6, 1.5, 0.5);
    k.cyl(mat('#1c1f24', { rough: 0.8 }), 25.5, -56.5, 1.7, PCB_TOP + 4.6, PCB_TOP + 4.75, 10);
    smallParts(k, [[-6, -58, 8, 4.6], [52, -58, 8, 4.6], [-6, -46, 8, 4.6], [52, -46, 8, 4.6]]);
    k.labelAt = [30, 30, -104];
  },

  ds3231(k, part) {
    const def = DEFS.ds3231;
    breakout(k, def, '#1b4f9c', -30, -246, 130, 12, (g) => {
      ringHole(g, -18, -234); ringHole(g, 118, -234);
      def.pins.forEach((p) => text(g, p.id, p.x, -9.4, { color: '#cfdcf2', size: 5.2 }));
    });
    // the holder of the coin cell, and the cell in it
    k.cyl(mat('#0e1114', { rough: 0.5 }), 50, -158, 63, PCB_TOP, PCB_TOP + 5, 40);
    for (const x of [-12, 104]) k.box(tin(), x, x + 8, PCB_TOP, PCB_TOP + 13, -176, -140);
    if (part.props.battery !== false) {
      k.cyl(mat('#d2d7dc', { metal: 1, rough: 0.28 }), 50, -158, 57, PCB_TOP + 5, PCB_TOP + 11.5, 48);
      const face = k.tex(114, 114, 4, (g) => {
        g.strokeStyle = 'rgba(86,93,102,0.6)'; g.lineWidth = 0.8;
        g.beginPath(); g.arc(57, 57, 48, 0, 7); g.stroke();
        text(g, 'CR2032', 57, 53, { color: '#565d66', size: 10, weight: 700 });
        text(g, '3 V  +', 57, 67, { color: '#565d66', size: 8 });
      });
      k.decal(face, -7, -215, 107, -101, PCB_TOP + 11.55, { rough: 0.4, metal: 0.6 });
      k.box(tin(), 26, 74, PCB_TOP + 11.5, PCB_TOP + 13, -214, -198);
    } else {
      k.cyl(gold(), 50, -158, 20, PCB_TOP + 5, PCB_TOP + 5.6, 28);
    }
    k.slab(chip(), 12, -80, 88, -40, PCB_TOP, PCB_TOP + 5, 2, 0.4);
    for (const x of [18, 28, 38, 48, 58, 68, 78]) { k.box(tin(), x - 1.6, x + 1.6, PCB_TOP, PCB_TOP + 2.4, -86, -80); k.box(tin(), x - 1.6, x + 1.6, PCB_TOP, PCB_TOP + 2.4, -40, -34); }
    const name = k.tex(76, 40, 6, (g) => {
      g.fillStyle = '#3d4047'; g.beginPath(); g.arc(6.5, 33.5, 1.8, 0, 7); g.fill();
      text(g, 'DS3231', 38, 24, { color: '#8f98a3', size: 7, weight: 700 });
    });
    k.decal(name, 12, -80, 88, -40, PCB_TOP + 5.05, { rough: 0.4 });
    smallParts(k, [[-20, -70, 8, 4.6], [-20, -56, 8, 4.6], [102, -70, 8, 4.6], [102, -56, 4.6, 8]]);
    const pwr = emissive(k, '#5a1f1c', { emissive: '#ff4a3d', rough: 0.3 });
    k.box(pwr, 110, 118, PCB_TOP, PCB_TOP + 2.4, -34, -29);
    k.update = (p, s) => { pwr.emissiveIntensity = s.powered ? 1.6 : 0; };
    k.labelAt = [50, 40, -254];
  },

  encoder(k) {
    const def = DEFS.encoder;
    breakout(k, def, '#15171b', -35, -196, 115, 12, (g) => {
      ringHole(g, -22, -183); ringHole(g, 102, -183);
      ['GND', '+', 'SW', 'DT', 'CLK'].forEach((t, i) => text(g, t, i * 20, -9.4, { color: '#dfe4ea', size: 5.2 }));
    });
    smallParts(k, [[-24, -44, 4.6, 9], [-12, -44, 4.6, 9], [0, -44, 4.6, 9]], '#3b3f46');
    k.slab(tin(), -8, -151, 88, -55, PCB_TOP, 36, 4, 1);
    k.cyl(steel(), 40, -103, 15, 36, 47, 24);
    const knob = k.sub('dial', () => {
      const grip = [[0, 45], [33, 45], [35, 47], [35, 72], [32.5, 76], [0, 76]];
      k.lathe(mat('#1c1d21', { rough: 0.5 }), 0, 0, grip, 40);
      // the ribs a finger holds on to
      const ribs = new THREE.InstancedMesh(new THREE.BoxGeometry(1.8, 23, 2.4), mat('#2c2e34', { rough: 0.6 }), 24);
      const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), one = new THREE.Vector3(1, 1, 1);
      for (let i = 0; i < 24; i++) {
        const a = (i * Math.PI) / 12;
        ribs.setMatrixAt(i, m4.compose(new THREE.Vector3(Math.sin(a) * 35, 59.5, Math.cos(a) * 35), q.setFromAxisAngle(up, a), one));
      }
      k.put(ribs);
      k.box(mat('#e9edf1', { rough: 0.4 }), -1.6, 1.6, 76, 76.8, -30, -16);
      k.sub('press', () => { k.cyl(mat('#2b2d33', { rough: 0.7 }), 0, 0, 13, 75.6, 77, 24); });
    }, [40, 0, -103]);
    const ring = haloRing(k, circleRing(37, 40), 78);
    ring.position.set(40, 78, -103);
    k.update = (p, s) => {
      knob.rotation.y = -((s.pos || 0) + ((s.phase || 0) * (s.dir || 1)) / 4) * 18 * DEG;
      knob.position.y = s.pressed ? -3 : 0;
      ring.material.opacity = s.pressed ? 1 : 0;
    };
    k.acts.dial = { x: 40, y: -103, h: 77 };
    k.labelAt = [40, 90, -103];
  },

  tft(k) {
    const def = DEFS.tft, S = TFT_SCREEN;
    const names = ['VCC', 'GND', 'CS', 'RESET', 'DC', 'MOSI', 'SCK', 'LED', 'MISO', 'T_CLK', 'T_CS', 'T_DIN', 'T_DO', 'T_IRQ'];
    breakout(k, def, '#a3222a', -14, -386, 274, 14, (g) => {
      for (const [x, y] of [[-3, -375], [263, -375], [-3, 3], [263, 3]]) ringHole(g, x, y, 4.2);
      def.pins.forEach((p, i) => {
        g.save(); g.translate(p.x + 1.8, -9); g.rotate(-Math.PI / 2);
        text(g, names[i], 0, 0, { color: '#f3d9db', size: 5, align: 'left' });
        g.restore();
      });
    });
    // two feet under the far edge, so that the board lies level when it is not in a breadboard
    for (const x of [-3, 263]) k.cyl(mat('#e6e8ea', { rough: 0.5 }), x, -375, 4.2, 0, 9, 12);
    // the panel: a white frame with the backlight in it, under black glass
    k.slab(mat('#e9ebed', { rough: 0.5 }), 2, -374, 258, -34, PCB_TOP, 17, 3, 0.5);
    const glassTop = 18.4;
    const cv = document.createElement('canvas');
    cv.width = S.w; cv.height = S.h;
    const dots = new THREE.CanvasTexture(cv);
    dots.colorSpace = THREE.SRGBColorSpace;
    dots.magFilter = THREE.NearestFilter;
    k.own(dots);
    const lit = k.own(new THREE.MeshBasicMaterial({ map: dots, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }));
    let picture;
    k.sub('screen', () => {
      k.slab(mat('#0b0c0e', { rough: 0.08, clearcoat: 1, ccRough: 0.03 }), 2, -374, 258, -34, 17, glassTop, 3, 0.4);
      picture = k.decal(dots, S.x, S.y, S.x + S.w, S.y + S.h, glassTop + 0.06, { material: lit });
    });
    picture.visible = false;
    const ring = haloRing(k, circleRing(7.5, 10), glassTop + 0.4);
    let stamp;
    k.update = (p, s) => {
      if (s.touch) ring.position.set(S.x + s.touch.x, glassTop + 0.4, S.y + s.touch.y);
      ring.material.opacity = s.touch ? 1 : 0;
      if (stamp === s.stamp) return;
      stamp = s.stamp;
      const glow = s.powered ? s.lit || 0 : 0;
      picture.visible = glow > 0;
      if (!picture.visible) return;
      // the backlight is what makes the picture visible: half the light, half as bright
      lit.color.setScalar(0.06 + 0.94 * glow);
      if (s.shown) tftCanvas(s.shown, cv);
      else { const g = cv.getContext('2d'); g.fillStyle = '#f4f6f8'; g.fillRect(0, 0, S.w, S.h); }
      dots.needsUpdate = true;
    };
    k.acts.screen = { x: 0, y: 0, h: glassTop };
    k.labelAt = [130, 34, -392];
  },

  joystick(k) {
    for (const p of DEFS.joystick.pins) k.tube(tin(), [[p.x, -5, 0], [p.x, 9, 0], [p.x, 12.5, -4], [p.x, 13.2, -20]], 1.2, 14);
    k.slab(mat('#22262d', { rough: 0.42, clearcoat: 0.6, ccRough: 0.25 }), -20, -148, 100, -14, 12, 15, 5, 0.4);
    for (const [x, z] of [[-11, -139], [91, -139], [-11, -34], [91, -34]]) k.cyl(steel(), x, z, 3.6, 0, 12, 12);
    k.box(blackPlastic(), -6, 86, 15, 18, -24, -17);
    const silk = k.tex(120, 14, 6, (g) => {
      ['GND', '+5V', 'VRx', 'VRy', 'SW'].forEach((t, i) => text(g, t, 20 + i * 20, 9, { color: '#dfe4ea', size: 5.6 }));
    });
    k.decal(silk, -20, -40, 100, -26, 15.05, { rough: 0.5 });
    k.slab(tin(), 6, -122, 74, -54, 15, 36, 4, 1);
    const blue = mat('#2a5db3', { rough: 0.4, clearcoat: 0.4 });
    k.box(blue, 74, 88, 15, 34, -104, -70);
    k.box(blue, 23, 57, 15, 34, -54, -40);
    k.cyl(mat('#0c0d0f', { rough: 0.8 }), 40, -88, 22, 36, 36.6, 28);
    // the stick tilts about a point inside the housing
    const stick = k.sub('stick', () => {
      k.cyl(blackPlastic(), 0, 0, 5, 4, 26, 14);
      k.lathe(mat('#1c1d21', { rough: 0.55 }), 0, 0, [[0, 22], [9, 22], [20, 27], [26.5, 31], [27, 35], [24.5, 38.5], [12, 40], [0, 40]], 36);
      k.sub('press', () => { k.cyl(mat('#2b2d33', { rough: 0.7 }), 0, 0, 10, 39.6, 40.8, 24); });
    }, [40, 26, -88]);
    k.update = (p, s) => {
      stick.rotation.z = -(s.jx || 0) * 0.4;
      stick.rotation.x = (s.jy || 0) * 0.4;
      stick.position.y = s.pressed ? 23.5 : 26;
    };
    k.acts.stick = { x: 40, y: -88, h: 62 };
    k.labelAt = [40, 82, -88];
  },

  nmos(k) {
    for (const p of DEFS.nmos.pins) k.box(tin(), p.x - 2, p.x + 2, -5, 24, -1, 1);
    // the metal tab, with the hole for a heat sink
    const plate = new THREE.Shape();
    plate.moveTo(-16, 22); plate.lineTo(56, 22); plate.lineTo(56, 112); plate.lineTo(52, 116); plate.lineTo(-12, 116); plate.lineTo(-16, 112); plate.lineTo(-16, 22);
    const hole = new THREE.Path();
    hole.absarc(20, 98, 7.5, 0, Math.PI * 2, true);
    plate.holes.push(hole);
    const tab = new THREE.Mesh(new THREE.ExtrudeGeometry(plate, { depth: 5, bevelEnabled: false, curveSegments: 16 }), tin());
    tab.position.z = -17;
    k.put(tab);
    const body = k.own(new THREE.MeshStandardMaterial({ color: '#1c1d20', roughness: 0.42, emissive: new THREE.Color('#ff3408'), emissiveIntensity: 0 }));
    k.box(body, -16, 56, 22, 78, -12, 9);
    const face = k.tex(72, 56, 6, (g) => {
      text(g, DEFS.nmos.fet.model, 36, 28, { color: '#cfd4da', size: 9, weight: 700 });
      ['G', 'D', 'S'].forEach((t, i) => text(g, t, 16 + i * 20, 51, { color: '#9aa3ad', size: 6.4, weight: 700 }));
    });
    k.decalV(face, -16, 22, 56, 78, 9.06, { rough: 0.4 });
    const ember = k.glow('#ff5a1c', 20, 52, 4, 110);
    const fresh = new THREE.Color('#1c1d20'), charred = new THREE.Color('#3a2a22');
    k.update = (p, s) => {
      const h = s.burned ? 0 : heatLevel('nmos', s);
      body.color.copy(s.burned ? charred : fresh);
      body.emissiveIntensity = h * 0.9;
      ember.material.opacity = h * 0.4;
    };
    k.labelAt = [20, 128, -6];
  },

  diode(k) {
    k.tube(tin(), [[0, -5, 0], [0, 5, 0], [2.5, 7.5, 0], [77.5, 7.5, 0], [80, 5, 0], [80, -5, 0]], 1.3, 40);
    const epoxy = k.own(new THREE.MeshStandardMaterial({ color: '#1b1c1f', roughness: 0.4, emissive: new THREE.Color('#ff3408'), emissiveIntensity: 0 }));
    const body = k.lathe(epoxy, 0, 0, [[0, -20], [6.6, -20], [7.4, -19], [7.4, 19], [6.6, 20], [0, 20]], 24);
    body.rotation.z = -Math.PI / 2;
    body.position.set(40, 7.5, 0);
    // the ring marks the cathode
    const ring = new THREE.Mesh(new THREE.CylinderGeometry(7.55, 7.55, 6, 24, 1, true), mat('#d3d7dc', { rough: 0.45 }));
    ring.rotation.z = -Math.PI / 2;
    ring.position.set(53, 7.5, 0);
    k.put(ring);
    const ember = k.glow('#ff5a1c', 40, 9, 0, 46);
    const fresh = new THREE.Color('#1b1c1f'), charred = new THREE.Color('#4a362c');
    k.update = (p, s) => {
      const h = s.burned ? 0 : heatLevel('diode', s);
      epoxy.color.copy(s.burned ? charred : fresh);
      epoxy.emissiveIntensity = h * 1.4;
      ember.material.opacity = h * 0.5;
    };
    k.labelAt = [40, 22, 0];
  },

  motor(k) {
    k.legs(DEFS.motor.pins, 5);
    const lead = (x, x2, color) => k.tube(mat(color, { rough: 0.5 }), [[x, 4, 0], [x, 9, -6], [(x + x2) / 2, 5, -18], [x2, 6, -30]], 1.7, 20);
    lead(0, -6, '#d12c2c'); lead(20, 26, '#17181b');
    // a round can with two flat sides, standing on its end cap
    const can = new THREE.Shape();
    can.moveTo(-24, -85.1); can.absarc(10, -64, 40, Math.PI + 0.556, -0.556, false);
    can.lineTo(44, -42.9); can.absarc(10, -64, 40, 0.556, Math.PI - 0.556, false); can.lineTo(-24, -85.1);
    k.cyl(mat('#efe9d6', { rough: 0.6 }), 10, -64, 33, 0, 10, 32);
    k.extrude(mat('#c9ced4', { metal: 1, rough: 0.32 }), can, 9, 70, 1.2);
    k.cyl(tin(), 10, -64, 11, 70, 75, 24);
    k.cyl(steel(), 10, -64, 2.4, 75, 96, 12);
    const blade = new THREE.Shape();
    blade.moveTo(0, 0); blade.bezierCurveTo(10, -16, 36, -14, 48, -2); blade.bezierCurveTo(38, 6, 12, 6, 0, 0);
    const yellow = mat('#f2b233', { rough: 0.45 });
    const prop = k.sub(null, () => {
      for (const turn of [0, Math.PI]) {
        k.extrude(yellow, blade, 88, 90, 0.4).rotation.y = turn;
      }
      k.cyl(mat('#d99a1e', { rough: 0.45 }), 0, 0, 6.5, 85, 93, 20);
    }, [10, 0, -64]);
    const haze = k.own(new THREE.MeshBasicMaterial({ color: '#f2b233', transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide }));
    const disc = k.cyl(haze, 10, -64, 48, 88.6, 89.4, 40);
    disc.userData.ghost = true;
    disc.raycast = () => {};
    k.update = (p, s) => {
      const fast = Math.min(1, Math.abs(s.rpm || 0) / 9000);
      prop.rotation.y = -(s.spin || 0) * Math.PI * 2;
      haze.opacity = fast * 0.28;
    };
    k.animated = (s) => Math.abs(s.rpm || 0) > 5;
    // along the red lead into the motor and back out along the black one
    k.flow = [[0, 0, 0], [0, 4, 0], [0, 9, -6], [-3, 5, -18], [-6, 6, -30], [-2, 6, -40], [22, 6, -40], [26, 6, -30], [23, 5, -18], [20, 9, -6], [20, 4, 0], [20, 0, 0]];
    k.labelAt = [10, 112, -64];
  },

  relay(k) {
    const def = DEFS.relay;
    for (const p of def.pins.slice(0, 3)) k.tube(tin(), [[p.x, -5, 0], [p.x, 9, 0], [p.x, 12.5, -4], [p.x, 13.2, -20]], 1.2, 14);
    k.slab(mat('#262a31', { rough: 0.42, clearcoat: 0.6, ccRough: 0.25 }), -32, -164, 72, -12, 12, 15, 5, 0.4);
    for (const [x, z] of [[-24, -116], [64, -116], [-24, -22], [64, -22]]) k.cyl(steel(), x, z, 3.2, 0, 12, 12);
    k.box(blackPlastic(), -6, 46, 15, 18, -23, -16);
    const silk = k.tex(104, 152, 6, (g) => {
      g.translate(32, 164);
      ['GND', 'VCC', 'IN'].forEach((t, i) => text(g, t, i * 20, -27, { color: '#dfe4ea', size: 5.6 }));
      [['NO', -20], ['COM', 20], ['NC', 60]].forEach(([t, x]) => text(g, t, x, -114, { color: '#dfe4ea', size: 5.6 }));
    });
    k.decal(silk, -32, -164, 72, -12, 15.05, { rough: 0.5 });
    // the screw terminals
    k.box(mat('#2f8a4e', { rough: 0.5 }), -30, 70, 15, 40, -158, -122);
    for (const p of def.pins.filter((q) => q.screw)) {
      k.cyl(steel(), p.x, p.y, 7.5, 40, 41.4, 20);
      k.box(mat('#555b63', { rough: 0.6 }), p.x - 5.5, p.x + 5.5, 41.3, 41.7, p.y - 0.9, p.y + 0.9);
      k.pin(p.id, p.x, 40, p.y, 'hole');
    }
    k.slab(mat('#2c6fd6', { rough: 0.35, clearcoat: 0.5 }), -12, -108, 52, -50, 15, 64, 3, 1.2);
    // on the lid: where the contact rests
    const lid = (toX) => k.tex(64, 58, 6, (g) => {
      g.translate(12, 108);
      g.strokeStyle = g.fillStyle = '#e8f0ff'; g.lineWidth = 1.6; g.lineCap = 'round';
      for (const [x, y] of [[4, -92], [20, -62], [36, -92]]) { g.beginPath(); g.arc(x, y, 2.6, 0, 7); g.fill(); }
      g.beginPath(); g.moveTo(20, -62); g.lineTo(toX, -88); g.stroke();
    });
    const off = k.decal(lid(34), -12, -108, 52, -50, 64.05, { rough: 0.4 });
    const on = k.decal(lid(6), -12, -108, 52, -50, 64.05, { rough: 0.4 });
    k.box(chip(), -26, -12, 15, 19, -44, -35);
    const lamp = emissive(k, '#5a1f1a', { emissive: '#ff4a3a', rough: 0.3 });
    k.box(lamp, 54, 62, 15, 18, -41, -35);
    const halo = k.glow('#ff4a3a', 58, 20, -38, 34);
    k.update = (p, s) => {
      on.visible = !!s.on; off.visible = !s.on;
      lamp.emissiveIntensity = s.on ? 2.4 : 0;
      halo.material.opacity = s.on ? 0.7 : 0;
    };
    k.labelAt = [20, 78, -80];
  },

  battery(k, part) {
    const b = BATTERIES[part.props.volts] || BATTERIES[6];
    const rows = b.cells > 4 ? 2 : 1, cols = b.cells / rows;
    const w = 104 / cols, len = 104 / rows, r = Math.min(13, w / 2 - 2);
    k.legs(DEFS.battery.pins, 5);
    const lead = (x, x2, color) => k.tube(mat(color, { rough: 0.5 }), [[x, 4, 0], [x, 9, -5], [(x + x2) / 2, 5, -13], [x2, 8, -22]], 1.7, 20);
    lead(0, -14, '#d12c2c'); lead(20, 34, '#17181b');
    // the holder: a tray with a wall around it
    const black = blackPlastic();
    k.slab(black, -48, -136, 68, -20, 0, 4, 6, 0.6);
    const wall = r + 6;
    k.box(black, -48, -44, 3, wall, -134, -22); k.box(black, 64, 68, 3, wall, -134, -22);
    k.box(black, -46, 66, 3, wall, -136, -132); k.box(black, -46, 66, 3, wall, -24, -20);
    if (rows === 2) k.box(black, -44, 64, 3, wall, -80, -76);
    const jacket = mat('#23262b', { rough: 0.35, clearcoat: 0.5 }), band = mat('#c98a2b', { metal: 0.6, rough: 0.3 });
    for (let row = 0; row < rows; row++) {
      for (let c = 0; c < cols; c++) {
        const x = -42 + (c + 0.5) * w, z0 = -130 + row * len + 5, z1 = -130 + (row + 1) * len - 5, up = (row + c) % 2 === 0;
        const cut = up ? z0 + (z1 - z0) * 0.28 : z1 - (z1 - z0) * 0.28;
        k.cylZ(jacket, x, 4 + r, r, up ? cut : z0, up ? z1 : cut);
        k.cylZ(band, x, 4 + r, r, up ? z0 : cut, up ? cut : z1);
        k.cylZ(steel(), x, 4 + r, 3.6, up ? z0 - 2.5 : z1, up ? z0 : z1 + 2.5, 12);
      }
    }
    // along the red lead, past the ends of the cells behind the wall of the holder, and back
    k.flow = [[0, 0, 0], [0, 4, 0], [0, 9, -5], [-7, 5, -13], [-14, 8, -22], [-14, 8, -26.5], [34, 8, -26.5], [34, 8, -22], [27, 5, -13], [20, 9, -5], [20, 4, 0], [20, 0, 0]];
    k.labelAt = [10, r * 2 + 22, -78];
  },

  nrf24(k) {
    const def = DEFS.nrf24;
    k.slab(mat('#15171b', { rough: 0.4, clearcoat: 0.6, ccRough: 0.25 }), -70, -138, 10, 16, 2, 4.8, 3, 0.4);
    const silk = k.tex(80, 154, 6, (g) => {
      g.translate(70, 138);
      g.strokeStyle = '#d8b24a'; g.lineWidth = 2.6; g.lineJoin = 'round';
      g.beginPath();
      antennaPoints(-63, -131, 3, -104).forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
      g.stroke();
      g.fillStyle = '#8a6a3c';
      for (const [x, y, w, h] of [[-62, -92, 8, 4.6], [-62, -80, 8, 4.6], [-36, -96, 4.6, 8], [-26, -50, 8, 4.6], [-60, -52, 4.6, 8]]) g.fillRect(x, y, w, h);
      for (const p of def.pins) text(g, p.id, p.x, p.y ? -30 : 13.6, { color: '#cfd4da', size: 4.7 });
    });
    k.decal(silk, -70, -138, 10, 16, 4.85, { rough: 0.45 });
    k.box(chip(), -46, -20, 4.8, 7.4, -84, -58);
    k.slab(steel(), -10, -90, 3, -56, 4.8, 9.4, 5, 1);
    // a header of two rows; a wire plugs onto each pin from above
    k.box(blackPlastic(), -67.5, 7.5, 4.8, 9.8, -27.5, 7.5);
    const posts = new THREE.InstancedMesh(new THREE.BoxGeometry(4.2, 15, 4.2), gold(), def.pins.length);
    const m4 = new THREE.Matrix4();
    def.pins.forEach((p, i) => { posts.setMatrixAt(i, m4.makeTranslation(p.x, 17.3, p.y)); k.pin(p.id, p.x, 9.8, p.y, 'post'); });
    k.put(posts);
    // a flash over the antenna for every packet
    const flash = k.glow('#7fd0ff', -30, 16, -118, 80);
    let seen = 0, showUntil = 0;
    k.update = (p, s, now) => {
      const stamp = s.radio ? s.radio.stamp : 0;
      if (stamp !== seen) { if (stamp > seen) showUntil = now + 160; seen = stamp; }
      flash.material.opacity = now < showUntil ? 0.75 : 0;
    };
    k.animated = () => performance.now() < showUntil;
    k.labelAt = [-30, 30, -70];
  },

  // a note: a sheet of paper flat on the bench, written on so that it reads from above.
  // It stays under the height at which cables start to go around things. Notes that lie on
  // each other are a stack: the later one (by its number) is the upper one, as in the flat view.
  note(k, part) {
    const n = PG.parts.noteLayout(part);
    const x0 = -n.w / 2, z0 = -n.h / 2, x1 = n.w / 2, z1 = n.h / 2;
    // the lamps of the bench bleach pale paper: it is given more colour than the flat drawing has
    const paper = '#' + [1, 3, 5].map((i) => Math.round(255 * Math.pow(parseInt(n.paper.slice(i, i + 2), 16) / 255, 1.9)).toString(16).padStart(2, '0')).join('');
    const y0 = 0.05 + ((parseInt(String(part.id).replace(/^\D+/, ''), 10) || 0) % 12) * 0.09;
    k.slab(mat(paper, { rough: 0.95 }), x0, z0, x1, z1, y0, y0 + 0.3, 1.2, 0.1);
    const print = k.tex(n.w, n.h, 4, (g) => {
      g.fillStyle = paper;
      g.fillRect(0, 0, n.w, n.h);
      // an edge, so that one sheet on another can be told from it
      g.strokeStyle = 'rgba(0, 0, 0, 0.22)';
      g.lineWidth = 1.2;
      g.strokeRect(0.6, 0.6, n.w - 1.2, n.h - 1.2);
      g.translate(n.w / 2, n.h / 2);
      g.font = `400 ${n.size}px ${n.font}`;
      g.fillStyle = n.ink;
      g.textAlign = 'left';
      g.textBaseline = 'alphabetic';
      n.lines.forEach((line, i) => { if (line) g.fillText(line, x0 + n.pad, z0 + n.pad + n.size * 0.82 + i * n.step); });
    });
    k.decal(print, x0 + 0.6, z0 + 0.6, x1 - 0.6, z1 - 0.6, y0 + 0.34, { rough: 0.95, opaque: true });
    k.labelAt = [0, 6, 0];
  },

  router(k) {
    const white = mat('#eef0f2', { rough: 0.45, clearcoat: 0.3 }), grey = mat('#d9dde2', { rough: 0.6 });
    k.slab(white, -106, -50, 106, 36, 2, 26, 12, 2);
    k.slab(grey, -98, -42, 98, -4, 26, 27.2, 7, 0.4);
    for (const x of [-98, 98]) for (const z of [-40, 26]) k.cyl(blackPlastic(), x * 0.92, z, 5, 0, 2.4, 14);
    // two antennas on hinges at the back, standing up
    const black = blackPlastic();
    for (const x of [-74, 74]) {
      k.box(black, x - 8, x + 8, 8, 22, -58, -48);
      k.cyl(black, x, -54, 4.6, 20, 118, 14, 3.4);
    }
    // the lights on the top
    const lamps = [-70, -42, -14, 14].map((x) => {
      const m = emissive(k, '#3ddc84', { rough: 0.3 });
      k.cyl(m, x, 12, 3.4, 26, 27.4, 14);
      return m;
    });
    lamps[3].color.set('#ffb454'); lamps[3].emissive.set('#ffb454');
    const print = k.tex(212, 86, 4, (g) => {
      g.translate(106, 50);
      ['PWR', '2.4G', '5G', 'LAN'].forEach((t, i) => text(g, t, -70 + i * 28, 24, { color: '#7c858f', size: 5.6 }));
      text(g, 'WiFi', 84, 17, { color: '#8a929b', size: 8 });
    });
    k.decal(print, -106, -50, 106, 36, 26.1, { rough: 0.5 });
    const flash = k.glow('#7fd0ff', 0, 126, -54, 120);
    let seen = 0, showUntil = 0;
    k.update = (p, s, now) => {
      if (s.stamp !== seen) { if (s.stamp > seen) showUntil = now + 140; seen = s.stamp; }
      const busy = now < showUntil;
      flash.material.opacity = busy ? 0.55 : 0;
      const level = [s.on ? 1 : 0, s.on && s.bands.includes(2) ? (busy && Math.floor(now / 70) % 2 ? 0.35 : 1) : 0, s.on && s.bands.includes(5) ? (busy && Math.floor(now / 70) % 2 ? 0.35 : 1) : 0, s.on ? 1 : 0];
      lamps.forEach((m, i) => { m.emissiveIntensity = 0.05 + level[i] * 1.6; });
    };
    k.animated = () => performance.now() < showUntil;
    k.labelAt = [0, 60, 20];
  },

  // a NEO-6M GPS receiver: the board on its pin header, and the ceramic antenna lying behind it on a short cable
  gps(k) {
    const def = DEFS.gps;
    breakout(k, def, '#1c4fa0', -30, -150, 90, 12, (g) => {
      ringHole(g, -19, -139); ringHole(g, 79, -139);
      def.pins.forEach((p) => text(g, p.id, p.x, -9.4, { color: '#cfdcf2', size: 5.2 }));
    });
    // the receiver under its shield, the cell that keeps its clock going, the memory chip
    k.slab(steel(), 0, -120, 60, -44, PCB_TOP, PCB_TOP + 7, 2, 0.6);
    const name = k.tex(60, 76, 6, (g) => {
      text(g, 'NEO-6M', 30, 36, { color: '#565d66', size: 9, weight: 700 });
      text(g, 'GPS', 30, 47, { color: '#6b727b', size: 6 });
    });
    k.decal(name, 0, -120, 60, -44, PCB_TOP + 7.05, { rough: 0.3, metal: 0.6 });
    k.cyl(mat('#d2d7dc', { metal: 1, rough: 0.28 }), 76, -66, 9, PCB_TOP, PCB_TOP + 5, 24);
    k.slab(chip(), 68, -108, 84, -96, PCB_TOP, PCB_TOP + 3.4, 1, 0.3);
    smallParts(k, [[-22, -108, 8, 4.6], [-22, -94, 8, 4.6], [-22, -80, 8, 4.6], [70, -38, 8, 4.6]]);
    // the antenna socket and the cable to the antenna
    k.cyl(gold(), 30, -134, 5.5, PCB_TOP, PCB_TOP + 3.2, 16);
    k.tube(blackPlastic(), [[30, PCB_TOP + 3, -134], [30, PCB_TOP + 7, -146], [36, 12, -160], [30, 8, -173]], 1.6, 18);
    k.slab(mat('#d9d2c0', { rough: 0.55 }), -10, -252, 70, -172, 0, 14, 3, 0.8);
    k.slab(mat('#d5d9de', { metal: 1, rough: 0.3 }), 0, -242, 60, -182, 14, 14.8, 2, 0.3);
    k.cyl(tin(), 39, -219, 2.6, 14.8, 15.6, 12);
    // the light that flashes with every report once there is a fix
    const fix = emissive(k, '#1f3a2a', { emissive: '#5dff9c', rough: 0.3 });
    k.box(fix, -22, -14, PCB_TOP, PCB_TOP + 2.4, -56, -51);
    const halo = k.glow('#5dff9c', -18, PCB_TOP + 5, -53.5, 34);
    k.update = (p, s) => { fix.emissiveIntensity = s.led ? 2.2 : 0; halo.material.opacity = s.led ? 0.75 : 0; };
    k.animated = (s) => !!s.has;
    k.labelAt = [30, 34, -256];
  },

  // a multimeter lying on its back: the display, the dial, two sockets and a test lead in each
  meter(k, part) {
    const TOP = 26;
    k.slab(mat('#e0a21a', { rough: 0.55 }), -25, -262, 105, -42, 0, TOP, 15, 2.4);
    k.slab(mat('#2b2f35', { rough: 0.5 }), -17, -254, 97, -50, TOP, TOP + 2, 9, 0.6);
    const print = k.tex(114, 204, 5, (g) => {
      g.translate(17, 254);
      for (const [deg, t] of [[-52, 'V'], [0, 'Ω'], [52, 'A']]) {
        const a = deg * DEG;
        text(g, t, 40 + Math.sin(a) * 47, -132 - Math.cos(a) * 47, { color: '#d3d8de', size: 11, weight: 700 });
      }
      text(g, 'COM', 22, -80, { color: '#aeb5bd', size: 5.6, weight: 700 });
      text(g, 'VΩA', 58, -80, { color: '#aeb5bd', size: 5.6, weight: 700 });
    });
    k.decal(print, -17, -254, 97, -50, TOP + 2.05, { rough: 0.5 });
    // the display: painted again whenever the reading changes
    const cv = document.createElement('canvas');
    cv.width = 636; cv.height = 300;
    const lcd = new THREE.CanvasTexture(cv);
    lcd.colorSpace = THREE.SRGBColorSpace;
    lcd.anisotropy = 8;
    k.own(lcd);
    k.slab(mat('#15171a', { rough: 0.4 }), -15, -248, 95, -194, TOP + 2, TOP + 3, 4, 0.4);
    k.decal(lcd, -13, -246, 93, -196, TOP + 3.06, { material: k.own(new THREE.MeshBasicMaterial({ map: lcd, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 })) });
    const paint = (r, note) => {
      const g = cv.getContext('2d');
      g.setTransform(6, 0, 0, 6, 0, 0);
      g.fillStyle = '#b9c4a6'; g.fillRect(0, 0, 106, 50);
      text(g, r.text, 83, 39, { color: '#1b1f18', size: 21, weight: 700, align: 'right' });
      g.font = '700 10px system-ui, sans-serif'; g.textAlign = 'right'; g.fillText(r.unit, 102, 39);
      g.font = '700 7px system-ui, sans-serif'; g.textAlign = 'left'; g.fillStyle = '#3c4434'; g.fillText(note, 5, 11);
      lcd.needsUpdate = true;
    };
    // the dial: click it to go from volts to ohms to amps
    const turnOf = (p) => ({ volts: -52, ohms: 0, amps: 52 }[p.props.mode] || 0);
    const dial = k.sub('mode', () => {
      k.lathe(mat('#17191c', { rough: 0.45 }), 0, 0, [[0, TOP + 2], [33, TOP + 2], [33, TOP + 7], [30, TOP + 9], [0, TOP + 9]], 40);
      k.slab(mat('#3a3f47', { rough: 0.4 }), -7, -31, 7, 31, TOP + 9, TOP + 17, 7, 1.2);
      k.box(mat('#f4f5f6', { rough: 0.4 }), -1.4, 1.4, TOP + 17, TOP + 17.5, -28, -11);
    }, [40, 0, -136]);
    dial.rotation.y = -turnOf(part) * DEG;
    k.acts.mode = { x: 40, y: -136, h: TOP + 17 };
    // the sockets, the plugs in them, and the leads to the two probes that stand on their tips
    const lead = (x, jack, color) => {
      const m = mat(color, { rough: 0.5 });
      k.cyl(mat('#0c0d0f', { rough: 0.5 }), jack, -66, 9, TOP + 2, TOP + 3.4, 20);
      k.cyl(m, jack, -66, 5, TOP + 3.4, TOP + 20, 14);
      k.cyl(tin(), x, 0, 1.25, -5, 14, 8);
      k.cyl(m, x, 0, 3.6, 14, 44, 12);
      k.tube(m, [[jack, TOP + 19, -66], [jack, TOP + 34, -62], [(x + jack) / 2, 52, -36], [x, 58, -10], [x, 43, 0]], 1.7, 28);
    };
    lead(0, 22, '#17181b'); lead(80, 58, '#d12c2c');
    // from the black probe up its lead, through the meter and down the red one
    k.flow = [[0, 0, 0], [0, 43, 0], [0, 58, -10], [11, 52, -36], [22, TOP + 34, -62], [22, TOP + 19, -66], [22, TOP + 3, -66], [58, TOP + 3, -66], [58, TOP + 19, -66], [58, TOP + 34, -62], [69, 52, -36], [80, 58, -10], [80, 43, 0], [80, 0, 0]];
    let shown;
    k.update = (p, s) => {
      dial.rotation.y += (-turnOf(p) * DEG - dial.rotation.y) * 0.35;
      const r = DEFS.meter.reading(p, s);
      const note = r.note || (p.props.mode === 'ohms' ? '' : 'DC');
      const key = r.text + '|' + r.unit + '|' + note;
      if (key !== shown) { shown = key; paint(r, note); }
    };
    k.animated = (s, p) => Math.abs(-turnOf(p) * DEG - dial.rotation.y) > 0.002;
    k.labelAt = [40, 62, -262];
  },

  // a membrane keypad: sixteen domes under a printed foil, and a flat tail to its connector
  keypad(k) {
    const P = DEFS.keypad.pins, K = KEYPAD;
    const sans = 'system-ui, "Segoe UI", Helvetica, Arial, sans-serif';
    k.legs(P, 9, -5, 1.2, gold());
    k.box(blackPlastic(), -6, 146, 3, 12, -6, 6);
    // the foil
    k.slab(mat('#1a1c21', { rough: 0.5, clearcoat: 0.3, ccRough: 0.4 }), -30, -252, 170, -54, 0, 2.4, 9, 0.5);
    const print = k.tex(200, 198, 4, (g) => {
      g.translate(30, 252);
      g.strokeStyle = '#d9dde2'; g.lineWidth = 1.1;
      g.beginPath(); g.roundRect(-24, -246, 188, 186, 7); g.stroke();
      // the tail leaves under the foil
      g.fillStyle = 'rgba(255,255,255,0.05)'; g.fillRect(-4, -60, 148, 6);
    });
    k.decal(print, -30, -252, 170, -54, 2.45, { rough: 0.5 });
    const blue = mat('#2a62c4', { rough: 0.45, clearcoat: 0.4, ccRough: 0.3 }), red = mat('#c7362f', { rough: 0.45, clearcoat: 0.4, ccRough: 0.3 });
    const keys = [];
    for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) {
      const ch = K.keys[r][c], cx = K.x0 + c * K.dx, cz = K.y0 + r * K.dy, hw = K.w / 2, hh = K.h / 2;
      let ring;
      const g3 = k.sub('key' + (r * 4 + c), () => {
        k.slab(/[0-9]/.test(ch) ? blue : red, cx - hw, cz - hh, cx + hw, cz + hh, 2.2, 4, 5, 0.7);
        const legend = k.tex(K.w, K.h, 6, (g) => {
          g.strokeStyle = 'rgba(255,255,255,0.75)'; g.lineWidth = 1;
          g.beginPath(); g.roundRect(2.2, 2.2, K.w - 4.4, K.h - 4.4, 3.4); g.stroke();
          g.font = `700 ${ch === '*' ? 26 : 19}px ${sans}`; g.fillStyle = '#ffffff'; g.textAlign = 'center'; g.textBaseline = 'middle';
          g.fillText(ch, K.w / 2, K.h / 2 + (ch === '*' ? 6.5 : 1.2));
        });
        k.decal(legend, cx - hw, cz - hh, cx + hw, cz + hh, 4.05, { rough: 0.45 });
        const outline = roundedRect(cx - hw - 2.6, cz - hh - 2.6, cx + hw + 2.6, cz + hh + 2.6, 7);
        outline.holes.push(roundedRect(cx - hw - 0.4, cz - hh - 0.4, cx + hw + 0.4, cz + hh + 0.4, 5));
        ring = haloRing(k, outline, 4.3);
      });
      keys.push({ g: g3, ring });
    }
    // the tail: eight silver tracks in clear plastic, flat on the bench, then up into the connector
    const tail = k.tex(148, 24, 6, (g, w, h) => {
      g.fillStyle = '#e9e6dc'; g.fillRect(0, 0, w, h);
      g.fillStyle = '#aeb3ba';
      for (const p of P) g.fillRect(p.x + 4 - 3.4, 0, 6.8, h);
    });
    tail.wrapT = THREE.RepeatWrapping;
    const path = [[-54, 1.0], [-34, 1.0], [-22, 2.2], [-12, 7.5], [-7, 11.2], [-4, 11.6]];
    const pos = [], uv = [], idx = [];
    path.forEach(([z, y], i) => {
      pos.push(-4, y, z, 144, y, z); uv.push(0, i / (path.length - 1), 1, i / (path.length - 1));
      if (i) { const a = i * 2 - 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
    });
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    const strip = new THREE.Mesh(geo, k.own(new THREE.MeshStandardMaterial({ map: tail, roughness: 0.4, metalness: 0.2, side: THREE.DoubleSide })));
    strip.userData.flat = true;
    k.put(strip);
    k.update = (p, s) => {
      keys.forEach((q, i) => {
        const down = !!((s.down || 0) & (1 << i));
        q.g.position.y = down ? -1.1 : 0;
        q.ring.material.opacity = down ? 1 : 0;
      });
    };
    k.labelAt = [70, 14, -262];
  },

  // one digit: eight LEDs behind a black face with milky windows, in a case with two rows of legs
  sevenseg(k, part) {
    const def = DEFS.sevenseg;
    const col = LED_COLORS[part.props.color] || LED_COLORS.red;
    const top = 41, x0 = -10, z0 = -135, x1 = 90, z1 = 15;
    k.legs(def.pins, 6);
    k.slab(mat('#dcdcd5', { rough: 0.5 }), x0, z0, x1, z1, 2.5, top, 3, 0.9);
    // the digit leans a little to the right; SEG_SHAPE is a field of 13 by 18
    const S = 5.4, ox = 19, oy = 27, lean = 0.1;
    const segs = (g, paint) => {
      g.save();
      g.transform(S, 0, -lean * S, S, ox + lean * S * 18, oy);
      SEGMENTS.forEach((id, i) => {
        const style = paint(i);
        if (!style) return;
        g.fillStyle = style;
        g.beginPath();
        const q = SEG_SHAPE[id];
        if (Array.isArray(q)) { q.forEach(([x, y], n) => (n ? g.lineTo(x, y) : g.moveTo(x, y))); g.closePath(); } else g.arc(q.cx, q.cy, q.r, 0, 7);
        g.fill();
      });
      g.restore();
    };
    const face = k.tex(x1 - x0, z1 - z0, 6, (g, w, h) => {
      g.fillStyle = '#121316'; g.beginPath(); g.roundRect(1.5, 1.5, w - 3, h - 3, 2.5); g.fill();
      segs(g, () => '#474a50');
    });
    k.decal(face, x0, z0, x1, z1, top + 0.05, { opaque: true, rough: 0.35 });
    // what is lit, painted over the face without shading
    const cv = document.createElement('canvas');
    cv.width = (x1 - x0) * 6; cv.height = (z1 - z0) * 6;
    const lit = new THREE.CanvasTexture(cv);
    lit.colorSpace = THREE.SRGBColorSpace;
    k.own(lit);
    const litMat = k.own(new THREE.MeshBasicMaterial({ map: lit, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 }));
    const picture = k.decal(lit, x0, z0, x1, z1, top + 0.12, { material: litMat });
    picture.visible = false;
    // the type on the side: the letter tells which leg the LEDs share
    const name = k.tex(100, 30, 8, (g) => { text(g, part.props.common === 'anode' ? '5161BS' : '5161AS', 50, 19, { color: '#6a6e74', size: 9, weight: 700 }); });
    k.decalV(name, x0, 6, x1, 36, z1 + 0.06, { rough: 0.5 });
    // the light lies flat over the face: a halo standing upright would cut through the case
    const halo = k.pool(col.glow, 40, -60, 96, top + 0.3);
    const pool = k.pool(col.glow, 40, -60, 120);
    let seen = '';
    k.update = (p, s) => {
      const b = SEGMENTS.map((_, i) => (s.seg && s.seg[i] && s.seg[i].burned ? -1 : Math.min(2.2, (s.lit && s.lit[i]) || 0)));
      const key = b.map((v) => Math.round(v * 24)).join(',');
      if (key === seen) return;
      seen = key;
      const any = b.some((v) => v !== 0);
      picture.visible = any;
      const sum = b.reduce((a, v) => a + Math.max(0, v), 0);
      halo.material.opacity = Math.min(0.5, sum * 0.09);
      pool.material.opacity = Math.min(0.4, sum * 0.07);
      if (!any) return;
      const g = cv.getContext('2d');
      g.setTransform(6, 0, 0, 6, 0, 0);
      g.clearRect(0, 0, x1 - x0, z1 - z0);
      // a soft bloom under the bars, then the bars themselves
      g.save(); g.filter = 'blur(14px)'; g.globalAlpha = 0.55;
      segs(g, (i) => (b[i] > 0.02 ? col.glow : null));
      g.restore();
      segs(g, (i) => {
        if (b[i] < 0) return '#2b211c';
        if (b[i] <= 0.02) return null;
        const a = Math.min(1, 0.3 + b[i] * 0.7);
        const [r, gg, bb] = [1, 3, 5].map((n) => parseInt(col.glow.slice(n, n + 2), 16));
        // overdriven, the colour washes out towards white
        const w = Math.max(0, Math.min(0.6, (b[i] - 1) * 0.5));
        return `rgba(${Math.round(r + (255 - r) * w)},${Math.round(gg + (255 - gg) * w)},${Math.round(bb + (255 - bb) * w)},${a.toFixed(3)})`;
      });
      lit.needsUpdate = true;
    };
    k.labelAt = [40, top + 8, -146];
  },

  // four digits and a colon on a small board, with the driver chip underneath
  tm1637(k) {
    const def = DEFS.tm1637;
    breakout(k, def, '#1a4f9c', -70, -100, 130, 14, (g) => {
      for (const [x, y] of [[-60, -90], [120, -90], [-60, 4], [120, 4]]) ringHole(g, x, y, 4.6);
      def.pins.forEach((p) => text(g, p.id, p.x, -9.4, { color: '#cfdcf2', size: 5.2 }));
      text(g, 'TM1637', 100, -9.4, { color: '#8ea6cf', size: 5.4 });
    });
    const bx0 = -46, bz0 = -88, bx1 = 106, bz1 = -24, top = PCB_TOP + 24;
    k.slab(mat('#e4e4de', { rough: 0.5 }), bx0, bz0, bx1, bz1, PCB_TOP, top, 2, 0.8);
    // where the four digits stand on the face, and the colon between the second and the third
    const S = 2.4, DX = [12, 44, 84, 116], oy = 9.4, lean = 0.09;
    const digits = (g, paint) => {
      DX.forEach((dx, d) => {
        g.save();
        g.transform(S, 0, -lean * S, S, dx + lean * S * 18, oy);
        SEGMENTS.slice(0, 7).forEach((id, i) => {
          const style = paint(d, i);
          if (!style) return;
          g.fillStyle = style;
          g.beginPath();
          SEG_SHAPE[id].forEach(([x, y], n) => (n ? g.lineTo(x, y) : g.moveTo(x, y)));
          g.closePath(); g.fill();
        });
        g.restore();
      });
      const style = paint(1, 7);
      if (style) { g.fillStyle = style; for (const [x, y] of [[76.8, 23], [75.2, 39]]) { g.beginPath(); g.arc(x, y, 2.5, 0, 7); g.fill(); } }
    };
    const face = k.tex(bx1 - bx0, bz1 - bz0, 6, (g, w, h) => {
      g.fillStyle = '#101114'; g.beginPath(); g.roundRect(1.2, 1.2, w - 2.4, h - 2.4, 1.5); g.fill();
      digits(g, () => '#3b2526');
    });
    k.decal(face, bx0, bz0, bx1, bz1, top + 0.05, { opaque: true, rough: 0.3 });
    const cv = document.createElement('canvas');
    cv.width = (bx1 - bx0) * 6; cv.height = (bz1 - bz0) * 6;
    const lit = new THREE.CanvasTexture(cv);
    lit.colorSpace = THREE.SRGBColorSpace;
    k.own(lit);
    const litMat = k.own(new THREE.MeshBasicMaterial({ map: lit, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 }));
    const picture = k.decal(lit, bx0, bz0, bx1, bz1, top + 0.12, { material: litMat });
    picture.visible = false;
    const halo = k.pool('#ff4a3d', 30, -56, 112, top + 0.3);
    let stamp;
    k.update = (p, s) => {
      const key = s.stamp + ':' + !!s.powered;
      if (stamp === key) return;
      stamp = key;
      const m = s.powered && s.model && s.model.on ? s.model : null;
      let n = 0;
      if (m) for (let d = 0; d < 4; d++) for (let i = 0; i < 8; i++) n += (m.seg[d] >> i) & 1;
      picture.visible = n > 0;
      const level = m ? (m.bright + 1) / 8 : 0;
      halo.material.opacity = Math.min(0.5, n * 0.022) * (0.3 + 0.7 * level);
      if (!n) return;
      const g = cv.getContext('2d');
      g.setTransform(6, 0, 0, 6, 0, 0);
      g.clearRect(0, 0, bx1 - bx0, bz1 - bz0);
      const on = (d, i) => ((m.seg[d] >> i) & 1 ? '#ff3d2e' : null);
      g.save(); g.filter = 'blur(9px)'; g.globalAlpha = 0.6 * level;
      digits(g, on);
      g.restore();
      g.globalAlpha = 0.3 + 0.7 * level;
      digits(g, on);
      g.globalAlpha = 1;
      lit.needsUpdate = true;
    };
    k.labelAt = [30, top + 14, -106];
  },

  // a 28BYJ-48 with its driver board: the board on the pins, the motor behind it, shaft up
  stepper(k) {
    const def = DEFS.stepper;
    breakout(k, def, '#1c6a3f', -28, -100, 128, 13, (g) => {
      ringHole(g, -18, -90, 4.4); ringHole(g, 118, -90, 4.4);
      ['IN1', 'IN2', 'IN3', 'IN4', '−', '+'].forEach((t, i) => text(g, t, i * 20, -9.4, { color: '#d5ecd9', size: i > 3 ? 7 : 5.2 }));
      ['A', 'B', 'C', 'D'].forEach((t, i) => text(g, t, 4 + i * 17, -29.5, { color: '#d5ecd9', size: 5.2 }));
      text(g, '5-12V', 104, -20, { color: '#9fc7a8', size: 4.8 });
      text(g, 'ULN2003', 104, -50, { color: '#9fc7a8', size: 4.8 });
      text(g, 'STEPPER', 104, -43, { color: '#9fc7a8', size: 4.8 });
    });
    // the driver chip in its DIP case
    k.slab(chip(), 8, -66, 76, -42, PCB_TOP + 1.4, PCB_TOP + 9, 1.5, 0.4);
    for (let i = 0; i < 8; i++) for (const z of [-68.5, -41.5]) k.box(tin(), 11.6 + i * 8.2, 14.8 + i * 8.2, PCB_TOP, PCB_TOP + 5, z - 1.6, z + 1.6);
    const name = k.tex(68, 24, 8, (g) => {
      g.fillStyle = '#34373d'; g.beginPath(); g.arc(3, 12, 2.4, Math.PI * 1.5, Math.PI * 0.5); g.fill();
      text(g, 'ULN2003A', 36, 14.4, { color: '#8f98a3', size: 6.6, weight: 700 });
    });
    k.decal(name, 8, -66, 76, -42, PCB_TOP + 9.05, { rough: 0.4 });
    // four LEDs, one for each coil, and their resistors
    const lamps = [0, 1, 2, 3].map((i) => {
      const x = 4 + i * 17;
      const m = emissive(k, '#5a1f1c', { emissive: '#ff4a3d', rough: 0.3 });
      k.box(m, x - 3.6, x + 3.6, PCB_TOP, PCB_TOP + 2.6, -24.5, -19.5);
      return { m, halo: k.glow('#ff5548', x, PCB_TOP + 5, -22, 30) };
    });
    smallParts(k, [[0.5, -37.5, 7, 4], [17.5, -37.5, 7, 4], [34.5, -37.5, 7, 4], [51.5, -37.5, 7, 4]], '#2b2d33');
    // the white socket the motor plugs into
    const CX = [32, 44, 56, 68, 80];
    k.slab(mat('#eeeee8', { rough: 0.5 }), 22, -97, 90, -79, PCB_TOP, PCB_TOP + 17, 1.5, 0.6);
    k.slab(mat('#f6f6f1', { rough: 0.5 }), 25, -95, 87, -81, PCB_TOP + 17, PCB_TOP + 23, 1.2, 0.6);
    // the motor: a can of sheet metal, standing on its back
    const cx = 50, cz = -178, R = 56, H = 60;
    const can = mat('#c9ced4', { metal: 1, rough: 0.3 });
    k.lathe(can, cx, cz, [[0, 0], [R - 2, 0], [R, 2], [R, H - 2], [R - 2, H], [0, H]], 48);
    // the two ears it is screwed down by
    const ears = roundedRect(cx - 82, cz - 13, cx + 82, cz + 13, 13);
    for (const x of [cx - 70, cx + 70]) { const h = new THREE.Path(); h.absarc(x, cz, 7, 0, Math.PI * 2, true); ears.holes.push(h); }
    k.extrude(can, ears, H - 4, H - 1, 0.4);
    // the blue cap over the place where the wires are soldered on
    const cap = mat('#2c6fd0', { rough: 0.4, clearcoat: 0.4 });
    k.slab(cap, cx - 30, cz + R - 12, cx + 30, cz + R + 8, 4, 46, 4, 1.2);
    const wires = ['#2f6fe0', '#e88ab4', '#f0c61e', '#f08a1c', '#d12c2c'];
    wires.forEach((c, i) => {
      const x = cx - 14 + i * 7, to = CX[i];
      k.tube(mat(c, { rough: 0.5 }), [[x, 26, cz + R + 6], [x, 30, cz + R + 13], [(x + to) / 2, 46, -103], [to, 44, -90], [to, PCB_TOP + 21, -88]], 1.9, 22);
    });
    const label = k.tex(92, 44, 6, (g, w, h) => {
      g.fillStyle = '#eceff2'; g.beginPath(); g.roundRect(0.5, 0.5, w - 1, h - 1, 3); g.fill();
      text(g, '28BYJ-48', w / 2, 17, { color: '#2e343b', size: 9.6, weight: 700 });
      text(g, '5 V DC', w / 2, 29, { color: '#4a525b', size: 7 });
      text(g, 'stepper · 1 : 64', w / 2, 38.5, { color: '#59616a', size: 5 });
    });
    k.decal(label, cx - 46, cz + 2, cx + 46, cz + 46, H + 0.05, { rough: 0.6 });
    // the shaft comes out off centre, through a raised bearing
    const sx = cx, sz = cz - 28;
    k.cyl(can, sx, sz, 19, H, H + 7, 32);
    k.cyl(mat('#b88a3e', { metal: 1, rough: 0.3 }), sx, sz, 11, H + 7, H + 9, 24);
    const flat = new THREE.Shape();
    const a0 = Math.asin(5 / 8.5);
    flat.absarc(0, 0, 8.5, a0, Math.PI - a0, false); flat.absarc(0, 0, 8.5, Math.PI + a0, -a0, false); flat.closePath();
    const arm = new THREE.Shape();
    arm.moveTo(-7, 0); arm.lineTo(-3, -40); arm.lineTo(0, -44); arm.lineTo(3, -40); arm.lineTo(7, 0); arm.absarc(0, 0, 13, 0, Math.PI, false); arm.closePath();
    const shaft = k.sub(null, () => {
      k.extrude(mat('#d8b56a', { metal: 1, rough: 0.25 }), flat, H + 9, H + 44, 0.5);
      // a pointer pushed onto the shaft, so that the eye can follow it
      k.extrude(mat('#f4f5f6', { rough: 0.38 }), arm, H + 30, H + 34, 0.5);
      k.cyl(mat('#f4f5f6', { rough: 0.38 }), 0, 0, 13, H + 30, H + 34, 24);
      k.box(mat('#d8452f', { rough: 0.4 }), -2.6, 2.6, H + 34, H + 34.8, -41, -15);
    }, [sx, 0, sz]);
    k.update = (p, s) => {
      shaft.rotation.y = -(s.angle || 0) * DEG;
      lamps.forEach((q, i) => {
        const v = Math.max(0, Math.min(1, (s.led && s.led[i]) || 0));
        q.m.emissiveIntensity = v * 2.4;
        q.halo.material.opacity = v * 0.7;
      });
    };
    k.animated = (s) => Math.abs(s.rpm || 0) > 0.01;
    k.labelAt = [cx, H + 58, sz];
  },

  // a TO-92 case, flat side to the front
  ds18b20(k) {
    k.tube(tin(), [[0, -5, 0], [0, 9, 0], [11, 19, 0], [11, 26, 0]], 1.15, 14);
    k.tube(tin(), [[20, -5, 0], [20, 26, 0]], 1.15, 6);
    k.tube(tin(), [[40, -5, 0], [40, 9, 0], [29, 19, 0], [29, 26, 0]], 1.15, 14);
    const epoxy = k.own(new THREE.MeshStandardMaterial({ color: '#1c1d20', roughness: 0.42, emissive: new THREE.Color('#ff3408'), emissiveIntensity: 0 }));
    const outline = new THREE.Shape();
    outline.moveTo(2.8, 6); outline.lineTo(37.2, 6); outline.absarc(20, -2, 19, 0.435, Math.PI - 0.435, true); outline.lineTo(2.8, 6);
    k.extrude(epoxy, outline, 22, 52, 0.8);
    const face = k.tex(34, 30, 8, (g) => {
      text(g, 'DALLAS', 17, 11, { color: '#9aa3ad', size: 5, weight: 700 });
      text(g, 'DS18B20', 17, 20, { color: '#cfd4da', size: 6.2, weight: 700 });
    });
    k.decalV(face, 3, 22, 37, 52, 6.06, { rough: 0.4 });
    const names = k.tex(64, 10, 8, (g) => { ['GND', 'DQ', 'VDD'].forEach((t, i) => text(g, t, 12 + i * 20, 7.6, { color: '#8a8f96', size: 6, weight: 700 })); });
    k.decal(names, -12, 4, 52, 14, 0.5);
    const ember = k.glow('#ff5a1c', 20, 38, 3, 60);
    const fresh = new THREE.Color('#1c1d20'), charred = new THREE.Color('#4a362c');
    k.update = (p, s) => {
      epoxy.color.copy(s.fried ? charred : fresh);
      // wired the wrong way round it cooks itself
      epoxy.emissiveIntensity = s.fried ? 0.5 : 0;
      ember.material.opacity = s.fried ? 0.3 : 0;
    };
    k.labelAt = [20, 64, 0];
  },

  // a microSD socket on a board of its own, with a regulator and a level shifter for 5 V
  sdcard(k, part) {
    const def = DEFS.sdcard;
    const has = part.props.card !== false;
    breakout(k, def, '#1a4f9c', -12, -192, 112, 13, (g) => {
      ringHole(g, 0, -180, 4.4); ringHole(g, 100, -180, 4.4);
      def.pins.forEach((p) => text(g, p.id, p.x, -9.4, { color: '#cfdcf2', size: 4.7 }));
      text(g, 'MicroSD Card Adapter', 50, -22, { color: '#8ea6cf', size: 5 });
    });
    // the socket: a lid of sheet metal, open towards the far edge
    const lid = mat('#cfd4da', { metal: 1, rough: 0.24 });
    k.slab(lid, 12, -170, 88, -80, PCB_TOP, PCB_TOP + 7.4, 2, 0.6);
    const stamped = k.tex(76, 90, 6, (g, w, h) => {
      g.strokeStyle = 'rgba(70,78,88,0.55)'; g.lineWidth = 0.8;
      g.strokeRect(6, 8, w - 12, h - 30);
      g.beginPath(); g.moveTo(6, h - 14); g.lineTo(w - 6, h - 14); g.stroke();
      g.fillStyle = 'rgba(40,46,54,0.5)';
      for (const x of [14, 34, 54]) g.fillRect(x, h - 10, 8, 5);
      text(g, 'micro SD', w / 2, 40, { color: 'rgba(60,68,78,0.8)', size: 7, weight: 700 });
      g.beginPath(); g.moveTo(w / 2 - 8, 56); g.lineTo(w / 2 + 8, 56); g.lineTo(w / 2, 48); g.closePath(); g.fill();
    });
    k.decal(stamped, 12, -170, 88, -80, PCB_TOP + 7.45, { rough: 0.4, metal: 0.7 });
    k.box(mat('#08090a', { rough: 0.7 }), 16, 84, PCB_TOP + 1.4, PCB_TOP + 5.6, -171, -169.4);
    if (has) {
      // the card: its notched corner and its ridge stick out of the socket
      const card = new THREE.Shape();
      card.moveTo(17, -110); card.lineTo(83, -110); card.lineTo(83, -182); card.lineTo(79, -186); card.lineTo(79, -194); card.lineTo(77, -196);
      card.lineTo(19, -196); card.lineTo(17, -194); card.lineTo(17, -110);
      k.extrude(mat('#16181c', { rough: 0.45 }), card, PCB_TOP + 1.8, PCB_TOP + 5.2, 0.4);
      k.box(mat('#16181c', { rough: 0.45 }), 21, 75, PCB_TOP + 5.2, PCB_TOP + 6.6, -195, -191.5);
      const size = Number(part.props.size) || 8;
      const print = k.tex(62, 26, 8, (g) => {
        g.fillStyle = '#c7362f'; g.fillRect(0, 9, 62, 17);
        text(g, `${size} GB`, 31, 21.6, { color: '#ffffff', size: 9, weight: 700 });
        text(g, size > 2 ? 'micro SDHC' : 'micro SD', 31, 6.4, { color: '#aeb5bd', size: 5.2 });
      });
      k.decal(print, 19, -196, 81, -170, PCB_TOP + 5.25, { rough: 0.5 });
    }
    // regulator, level shifter and what goes with them
    k.slab(chip(), 14, -66, 44, -46, PCB_TOP, PCB_TOP + 5.4, 1.5, 0.4);
    k.box(tin(), 20, 38, PCB_TOP, PCB_TOP + 3, -72, -66);
    for (const x of [17, 27, 37]) k.box(tin(), x, x + 4, PCB_TOP, PCB_TOP + 2, -46, -41);
    k.slab(chip(), 58, -70, 92, -44, PCB_TOP, PCB_TOP + 4.6, 1.5, 0.4);
    for (let i = 0; i < 7; i++) for (const z of [-73, -41]) k.box(tin(), 60.6 + i * 4.6, 62.8 + i * 4.6, PCB_TOP, PCB_TOP + 2, z - 2.4, z + 2.4);
    smallParts(k, [[-6, -64, 4.6, 9], [100, -120, 4.6, 9], [100, -100, 4.6, 9], [-6, -120, 4.6, 9], [48, -62, 4.6, 9]]);
    smallParts(k, [[-6, -100, 4.6, 9], [-6, -84, 4.6, 9], [100, -84, 4.6, 9]], '#2b2d33');
    k.labelAt = [50, 34, -200];
  },

  // a DIP-16 case astride the gap of a breadboard, the notch to the left
  hc595(k) {
    const P = DEFS.hc595.pins;
    for (const p of P) {
      const far = p.y < -30;                 // the row behind the gap
      const zi = far ? p.y + 5 : p.y - 5;    // where the leg leaves the case
      k.box(tin(), p.x - 1.3, p.x + 1.3, -5, 8, p.y - 0.7, p.y + 0.7);
      k.box(tin(), p.x - 3.2, p.x + 3.2, 6, 14, p.y - 0.7, p.y + 0.7);
      k.box(tin(), p.x - 3.2, p.x + 3.2, 12.6, 14, Math.min(zi, p.y) - 0.7, Math.max(zi, p.y) + 0.7);
    }
    const x0 = -9, x1 = 149, z0 = -55, z1 = -5;
    const body = new THREE.Shape();
    body.moveTo(x0, z0); body.lineTo(x1, z0); body.lineTo(x1, z1); body.lineTo(x0, z1);
    body.lineTo(x0, -24); body.absarc(x0, -30, 6, Math.PI / 2, -Math.PI / 2, true); body.lineTo(x0, z0);
    k.extrude(chip(), body, 8, 24, 0.8);
    const print = k.tex(x1 - x0, z1 - z0, 6, (g) => {
      g.translate(-x0, -z0);
      text(g, '74HC595', 74, -25.4, { color: '#8f98a3', size: 11, weight: 700 });
      // the dot next to pin 1
      g.fillStyle = '#3a3d43'; g.beginPath(); g.arc(4, -13, 3, 0, 7); g.fill();
    });
    k.decal(print, x0, z0, x1, z1, 24.05, { rough: 0.4 });
    k.labelAt = [70, 34, -30];
  },

  // the PCF8574 comes in the same case as the 74HC595
  pcf8574(k) {
    const P = DEFS.pcf8574.pins;
    for (const p of P) {
      const far = p.y < -30;                 // the row behind the gap
      const zi = far ? p.y + 5 : p.y - 5;    // where the leg leaves the case
      k.box(tin(), p.x - 1.3, p.x + 1.3, -5, 8, p.y - 0.7, p.y + 0.7);
      k.box(tin(), p.x - 3.2, p.x + 3.2, 6, 14, p.y - 0.7, p.y + 0.7);
      k.box(tin(), p.x - 3.2, p.x + 3.2, 12.6, 14, Math.min(zi, p.y) - 0.7, Math.max(zi, p.y) + 0.7);
    }
    const x0 = -9, x1 = 149, z0 = -55, z1 = -5;
    const body = new THREE.Shape();
    body.moveTo(x0, z0); body.lineTo(x1, z0); body.lineTo(x1, z1); body.lineTo(x0, z1);
    body.lineTo(x0, -24); body.absarc(x0, -30, 6, Math.PI / 2, -Math.PI / 2, true); body.lineTo(x0, z0);
    k.extrude(chip(), body, 8, 24, 0.8);
    const print = k.tex(x1 - x0, z1 - z0, 6, (g) => {
      g.translate(-x0, -z0);
      text(g, 'PCF8574', 74, -25.4, { color: '#8f98a3', size: 11, weight: 700 });
      // the dot next to pin 1
      g.fillStyle = '#3a3d43'; g.beginPath(); g.arc(4, -13, 3, 0, 7); g.fill();
    });
    k.decal(print, x0, z0, x1, z1, 24.05, { rough: 0.4 });
    k.labelAt = [70, 34, -30];
  },

  ads1115(k) {
    const def = DEFS.ads1115;
    breakout(k, def, '#1b4f9c', -14, -74, 194, 12, (g) => {
      ringHole(g, -1, -61); ringHole(g, 181, -61);
      def.pins.forEach((p) => text(g, p.id, p.x, -9.4, { color: '#cfdcf2', size: 5.2 }));
      text(g, 'ADS1115', 90, -62.5, { color: '#cfdcf2', size: 6.4, weight: 700 });
      text(g, '16-bit ADC · I2C', 90, -26, { color: '#8ea6cf', size: 5.2 });
      // the ten small legs of the chip
      g.fillStyle = '#c3c8ce';
      for (let i = 0; i < 5; i++) { g.fillRect(80.6 + i * 4.4, -57.6, 2.2, 3); g.fillRect(80.6 + i * 4.4, -39.4, 2.2, 3); }
    });
    k.slab(chip(), 78, -55, 102, -39, PCB_TOP, PCB_TOP + 3.2, 1.2, 0.3);
    k.cyl(mat('#3d4047', { rough: 0.8 }), 81.6, -51.4, 1.2, PCB_TOP + 3.2, PCB_TOP + 3.35, 10);
    smallParts(k, [[50, -56, 8, 4.6], [50, -45, 8, 4.6], [122, -56, 8, 4.6], [122, -45, 8, 4.6], [140, -52, 4.6, 8], [34, -52, 4.6, 8]]);
    k.labelAt = [90, 30, -82];
  },

  // a MAX7219 module: the 8 by 8 matrix sits on the board, a header at each end
  max7219(k) {
    const def = DEFS.max7219;
    const x0 = -16, z0 = -56, x1 = 216, z1 = 136, top = 4.8;
    k.slab(mat('#1a4f9c', { rough: 0.42, clearcoat: 0.6, ccRough: 0.25 }), x0, z0, x1, z1, 2, top, 5, 0.4);
    const silk = k.tex(x1 - x0, z1 - z0, 5, (g) => {
      g.translate(-x0, -z0);
      for (const [x, y] of [[-6, -46], [206, -46], [-6, 126], [206, 126]]) ringHole(g, x, y, 4.4);
      ['VCC', 'GND', 'DIN', 'CS', 'CLK'].forEach((t, i) => text(g, t, 7.5, i * 20 + 1.8, { color: '#cfdcf2', size: 4.5, align: 'left' }));
      ['VCC', 'GND', 'DOUT', 'CS', 'CLK'].forEach((t, i) => text(g, t, 192.5, i * 20 + 1.8, { color: '#cfdcf2', size: 4.5, align: 'right' }));
      text(g, 'MAX7219', 100, -45, { color: '#8ea6cf', size: 5.4 });
    });
    k.decal(silk, x0, z0, x1, z1, top + 0.05, { rough: 0.5 });
    // the headers: a wire plugs onto each pin from above
    for (const x of [0, 200]) k.box(blackPlastic(), x - 5, x + 5, top, top + 5, -8, 88);
    const posts = new THREE.InstancedMesh(new THREE.BoxGeometry(4.2, 15, 4.2), gold(), def.pins.length);
    const m4 = new THREE.Matrix4();
    def.pins.forEach((p, i) => { posts.setMatrixAt(i, m4.makeTranslation(p.x, top + 12.5, p.y)); k.pin(p.id, p.x, top + 5, p.y, 'post'); });
    k.put(posts);
    // the matrix: 64 LEDs behind round windows in a black face
    const bx0 = 20, bz0 = -40, bx1 = 180, bz1 = 120, face = top + 27;
    k.slab(mat('#e6e6e0', { rough: 0.5 }), bx0, bz0, bx1, bz1, top, face, 2, 0.8);
    const dots = (g, paint) => {
      for (let r = 0; r < 8; r++) for (let c = 0; c < 8; c++) {
        const style = paint(r, c);
        if (!style) continue;
        g.fillStyle = style;
        g.beginPath(); g.arc(10 + c * 20, 10 + r * 20, 7.4, 0, 7); g.fill();
      }
    };
    const dark = k.tex(160, 160, 5, (g, w, h) => {
      g.fillStyle = '#111215'; g.beginPath(); g.roundRect(1, 1, w - 2, h - 2, 2); g.fill();
      dots(g, () => '#404248');
    });
    k.decal(dark, bx0, bz0, bx1, bz1, face + 0.05, { opaque: true, rough: 0.35 });
    const cv = document.createElement('canvas');
    cv.width = cv.height = 800;
    const lit = new THREE.CanvasTexture(cv);
    lit.colorSpace = THREE.SRGBColorSpace;
    k.own(lit);
    const litMat = k.own(new THREE.MeshBasicMaterial({ map: lit, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 }));
    const picture = k.decal(lit, bx0, bz0, bx1, bz1, face + 0.12, { material: litMat });
    picture.visible = false;
    const halo = k.pool('#ff4a3d', 100, 40, 150, face + 0.3);
    let stamp;
    k.update = (p, s) => {
      const key = s.stamp + ':' + !!s.powered;
      if (stamp === key) return;
      stamp = key;
      const on = (r, c) => (s.powered && MATRIX.on(s, r, c) ? '#ff3d2e' : null);
      let n = 0;
      for (let r = 0; r < 8; r++) for (let c = 0; c < 8; c++) if (on(r, c)) n++;
      picture.visible = n > 0;
      const level = n ? MATRIX.level(s) : 0;
      halo.material.opacity = Math.min(0.5, n * 0.012) * (0.35 + 0.65 * level);
      if (!n) return;
      const g = cv.getContext('2d');
      g.setTransform(5, 0, 0, 5, 0, 0);
      g.clearRect(0, 0, 160, 160);
      g.save(); g.filter = 'blur(8px)'; g.globalAlpha = 0.25 + 0.4 * level;
      dots(g, on);
      g.restore();
      // the dimmest of the sixteen steps is still plain to see
      g.globalAlpha = 0.5 + 0.5 * level;
      dots(g, on);
      g.globalAlpha = 1;
      lit.needsUpdate = true;
    };
    k.labelAt = [100, face + 12, -60];
  },

  // a VS1838B: black epoxy on three legs, the dome over the photodiode to the front
  irrecv(k) {
    for (const p of DEFS.irrecv.pins) k.tube(tin(), [[p.x, -5, 0], [p.x, 26, 0]], 1.15, 6);
    const epoxy = mat('#16171b', { rough: 0.3, clearcoat: 0.7, ccRough: 0.2 });
    k.extrude(epoxy, roundedRect(-4, -9, 44, 5, 2.5), 22, 76, 1.4);
    const dome = new THREE.Mesh(new THREE.SphereGeometry(15, 28, 18), epoxy);
    dome.scale.z = 0.62;
    dome.position.set(20, 54, 4.2);
    k.put(dome);
    const names = k.tex(64, 10, 8, (g) => { ['OUT', 'GND', 'VCC'].forEach((t, i) => text(g, t, 12 + i * 20, 7.6, { color: '#8a8f96', size: 6, weight: 700 })); });
    k.decal(names, -12, 4, 52, 14, 0.5);
    k.labelAt = [20, 88, 0];
  },

  // a slim remote control lying on the bench, its LED at the far end
  irremote(k) {
    const sans = 'system-ui, "Segoe UI", Helvetica, Arial, sans-serif';
    const top = 11;
    k.slab(mat('#1c1e23', { rough: 0.5, clearcoat: 0.3, ccRough: 0.4 }), -58, -192, 58, 192, 0, top, 20, 2.4);
    const foil = k.tex(116, 384, 4, (g) => {
      g.translate(58, 192);
      g.strokeStyle = 'rgba(217,221,226,0.5)'; g.lineWidth = 1;
      g.beginPath(); g.roundRect(-52, -150, 104, 324, 16); g.stroke();
    });
    k.decal(foil, -58, -192, 58, 192, top + 0.05, { rough: 0.5 });
    const cap = (c) => mat(c, { rough: 0.45, clearcoat: 0.4, ccRough: 0.3 });
    const keys = IR.keys.map((key, n) => {
      const cx = IR.x0 + (n % IR.cols) * IR.dx, cz = IR.y0 + Math.floor(n / IR.cols) * IR.dy, r = IR.r;
      const digit = /^[0-9]$/.test(key.label), power = n === 0;
      let ring;
      const g3 = k.sub('key' + n, () => {
        k.cyl(cap(power ? '#c7362f' : digit ? '#f1f2f0' : '#aeb7c4'), cx, cz, r, top - 1, top + 3.2, 32);
        const legend = k.tex(r * 2, r * 2, 8, (g) => {
          const len = key.label.length;
          g.font = `700 ${len === 1 ? 15 : len < 4 ? 9.4 : len === 4 ? 7 : 6.4}px ${sans}`;
          g.fillStyle = power ? '#ffffff' : '#1b1d22'; g.textAlign = 'center'; g.textBaseline = 'middle';
          g.fillText(key.label, r, r + (len === 1 ? 1 : 0.5));
        });
        k.decal(legend, cx - r, cz - r, cx + r, cz + r, top + 3.25, { rough: 0.45 });
        ring = haloRing(k, circleRing(r + 0.6, r + 3.4), top + 2.2);
        ring.position.x = cx; ring.position.z = cz;
      });
      return { g: g3, ring };
    });
    // the LED looks out of the far end
    const lamp = emissive(k, '#cfc3cb', { emissive: '#ff4f6e', rough: 0.2 });
    const bulb = new THREE.Mesh(new THREE.SphereGeometry(4.6, 20, 14), lamp);
    bulb.position.set(0, 6, -191.5);
    k.put(bulb);
    const halo = k.glow('#ff5a78', 0, 7, -196, 54);
    k.update = (p, s) => {
      keys.forEach((q, i) => {
        const down = !!((s.down || 0) & (1 << i));
        q.g.position.y = down ? -1.6 : 0;
        q.ring.material.opacity = down ? 1 : 0;
      });
      lamp.emissiveIntensity = s.lit ? 2.6 : 0;
      halo.material.opacity = s.lit ? 0.8 : 0;
    };
    k.animated = (s) => !!s.down;
    k.labelAt = [0, 26, -204];
  },

  // an RC522 reader: the antenna is the coil of tracks that takes up most of the board
  rc522(k) {
    const def = DEFS.rc522;
    breakout(k, def, '#1a4f9c', -12, -234, 152, 13, (g) => {
      for (const [x, y] of [[20, -40], [120, -40]]) ringHole(g, x, y, 4.2);
      ['SDA', 'SCK', 'MOSI', 'MISO', 'IRQ', 'GND', 'RST', '3.3V'].forEach((t, i) => text(g, t, i * 20, -9.4, { color: '#cfdcf2', size: 4.3 }));
      text(g, 'RFID-RC522', 70, -24, { color: '#8ea6cf', size: 5.2 });
    });
    // the chip, its crystal and what goes with them
    k.slab(chip(), 54, -80, 86, -48, PCB_TOP, PCB_TOP + 3.6, 1.5, 0.4);
    k.slab(steel(), 98, -76, 130, -62, PCB_TOP, PCB_TOP + 5.2, 6, 1);
    smallParts(k, [[36, -78, 4.6, 9], [36, -62, 4.6, 9], [92, -54, 9, 4.6], [110, -54, 9, 4.6], [44, -44, 9, 4.6]]);
    smallParts(k, [[2, -78, 9, 4.6], [128, -50, 4.6, 9]], '#2b2d33');
    const lamp = emissive(k, '#5a1f1a', { emissive: '#ff4a3a', rough: 0.3 });
    k.box(lamp, 8, 16, PCB_TOP, PCB_TOP + 2.6, -62, -56);
    const halo = k.glow('#ff4a3a', 12, PCB_TOP + 5, -59, 30);
    let card, fob;
    k.sub('tag', () => {
      const coil = k.tex(152, 136, 5, (g) => {
        g.strokeStyle = '#4c8ae0'; g.lineWidth = 2.2;
        for (let i = 0; i < 4; i++) { g.beginPath(); g.roundRect(5 + i * 5.4, 5 + i * 5.4, 142 - i * 10.8, 126 - i * 10.8, 9 - i * 1.5); g.stroke(); }
      });
      k.decal(coil, -6, -230, 146, -94, PCB_TOP + 0.1, { rough: 0.45 });
      // the two tags: a card, and a fob for a key ring
      card = k.slab(mat('#f3f4f2', { rough: 0.4, clearcoat: 0.5, ccRough: 0.3 }), -6, -230, 146, -134, PCB_TOP + 0.4, PCB_TOP + 2.8, 9, 0.6);
      const drop = new THREE.Shape();
      const a = 40 * DEG;
      drop.absarc(70, -160, 30, -a, Math.PI + a, false);
      drop.absarc(70, -214, 11, Math.PI + 0.35, -0.35, false);
      drop.closePath();
      const eye = new THREE.Path();
      eye.absarc(70, -214, 5, 0, Math.PI * 2, true);
      drop.holes.push(eye);
      fob = k.extrude(mat('#1f5fd0', { rough: 0.35, clearcoat: 0.6, ccRough: 0.2 }), drop, PCB_TOP + 0.4, PCB_TOP + 8.4, 2);
    });
    k.update = (p, s) => {
      lamp.emissiveIntensity = s.powered ? 2.4 : 0;
      halo.material.opacity = s.powered ? 0.7 : 0;
      const on = p.props.present === true || !!s.held;
      card.visible = on && p.props.tag !== 'fob';
      fob.visible = on && p.props.tag === 'fob';
    };
    k.labelAt = [70, 30, -240];
  },

  // an L298N module: the chip stands against its heat sink, screw terminals on three sides
  l298n(k) {
    const def = DEFS.l298n, T = 8.8;
    const x0 = -56, z0 = -212, x1 = 276, z1 = 16;
    const holes = [[x0 + 12, z0 + 12], [x1 - 12, z0 + 12], [x0 + 12, -34], [x1 - 12, -34]];
    for (const [x, z] of holes) k.cyl(steel(), x, z, 5, 0, T - 2.8, 12);
    k.slab(mat('#b3261e', { rough: 0.42, clearcoat: 0.6, ccRough: 0.25 }), x0, z0, x1, z1, T - 2.8, T, 6, 0.4);
    const silk = k.tex(x1 - x0, z1 - z0, 4, (g) => {
      g.translate(-x0, -z0);
      for (const [x, y] of holes) ringHole(g, x, y, 5.4);
      const ink = '#f6dcd8';
      ['ENA', 'IN1', 'IN2', 'IN3', 'IN4', 'ENB'].forEach((t, i) => text(g, t, 120 + i * 20, 12.6, { color: ink, size: 4.6 }));
      ['+12V', 'GND', '+5V'].forEach((t, i) => text(g, t, i * 40, -24, { color: ink, size: 5.4 }));
      text(g, 'OUT1', -20, -78, { color: ink, size: 5.4, align: 'left' });
      text(g, 'OUT2', -20, -118, { color: ink, size: 5.4, align: 'left' });
      text(g, 'OUT4', 240, -78, { color: ink, size: 5.4, align: 'right' });
      text(g, 'OUT3', 240, -118, { color: ink, size: 5.4, align: 'right' });
      text(g, 'L298N', 110, -124, { color: ink, size: 7, weight: 700 });
    });
    k.decal(silk, x0, z0, x1, z1, T + 0.05, { rough: 0.5 });
    // the screw terminals: one of three ways at the front, one of two at each side
    const blue = mat('#2a62c4', { rough: 0.5 });
    const dark = mat('#0b0c0e', { rough: 0.7 });
    k.box(blue, -18, 98, T, T + 26, -15, 14);
    k.box(blue, -55, -24, T, T + 26, -138, -62);
    k.box(blue, 244, 275, T, T + 26, -138, -62);
    for (const p of def.pins.filter((q) => q.screw)) {
      k.cyl(steel(), p.x, p.y, 7.5, T + 26, T + 27.4, 20);
      k.box(mat('#555b63', { rough: 0.6 }), p.x - 5.5, p.x + 5.5, T + 27.3, T + 27.7, p.y - 0.9, p.y + 0.9);
      // where the wire goes in
      if (p.y === 0) k.box(dark, p.x - 6, p.x + 6, T + 4, T + 13, 13.6, 14.3);
      else if (p.x < 0) k.box(dark, -55.3, -54.6, T + 4, T + 13, p.y - 6, p.y + 6);
      else k.box(dark, 274.6, 275.3, T + 4, T + 13, p.y - 6, p.y + 6);
      k.pin(p.id, p.x, T + 26, p.y, 'hole');
    }
    // the header for the six control pins
    const head = def.pins.filter((q) => !q.screw);
    k.box(blackPlastic(), 111, 229, T, T + 5, -5, 5);
    for (const x of [120, 220]) k.box(blackPlastic(), x - 5, x + 5, T, T + 5, -19, -5);
    const posts = new THREE.InstancedMesh(new THREE.BoxGeometry(4.2, 15, 4.2), gold(), head.length + 2);
    const m4 = new THREE.Matrix4();
    head.forEach((p, i) => { posts.setMatrixAt(i, m4.makeTranslation(p.x, T + 12.5, p.y)); k.pin(p.id, p.x, T + 5, p.y, 'post'); });
    // behind each enable pin a pin with 5 V, for the jumper
    [120, 220].forEach((x, i) => posts.setMatrixAt(head.length + i, m4.makeTranslation(x, T + 12.5, -14)));
    k.put(posts);
    const caps = k.sub(null, () => {
      for (const x of [120, 220]) k.slab(mat('#23262c', { rough: 0.45 }), x - 5.6, -19.6, x + 5.6, 5.6, T + 5.2, T + 18.5, 1.5, 0.8);
    });
    // the heat sink: a plate the chip is screwed to, and fins behind it
    const sink = mat('#1a1b1e', { rough: 0.5, metal: 0.55 });
    k.box(sink, 56, 164, T + 2, T + 100, -170, -162);
    for (let i = 0; i < 9; i++) k.box(sink, 56 + i * 13, 60 + i * 13, T + 2, T + 100, -208, -170);
    // the chip: fifteen legs in two rows, a metal tab against the sink
    // It is the chip that gets hot: it glows as it nears its limit, and is charred once it gave up.
    const hot = k.own(new THREE.MeshStandardMaterial({ color: '#1c1d20', roughness: 0.42, emissive: new THREE.Color('#ff3408'), emissiveIntensity: 0 }));
    k.box(hot, 72, 148, T + 12, T + 58, -162, -151);
    const ember = k.glow('#ff5a1c', 110, T + 40, -146, 150);
    const fresh = new THREE.Color('#1c1d20'), charred = new THREE.Color('#3a2a22');
    k.box(tin(), 72, 148, T + 58, T + 84, -162, -159.5);
    k.cylZ(steel(), 110, T + 71, 6, -159.5, -156.5, 20);
    for (let i = 0; i < 15; i++) {
      const x = 77 + i * 4.7, z = i % 2 ? -146 : -154;
      k.box(tin(), x - 1, x + 1, T, T + 13, z - 1, z + 1);
    }
    // two capacitors, the regulator for 5 V and the eight diodes
    for (const x of [14, 206]) {
      k.cyl(mat('#1d2a44', { rough: 0.4 }), x, -182, 17, T, T + 46, 28);
      k.cyl(mat('#c9ced4', { metal: 1, rough: 0.3 }), x, -182, 15.4, T + 46, T + 46.6, 28);
    }
    k.box(chip(), 34, 68, T, T + 9, -116, -90);
    k.box(tin(), 34, 68, T, T + 3, -126, -116);
    for (let i = 0; i < 4; i++) for (const x of [2, 196]) k.box(mat('#2b2d33', { rough: 0.6 }), x, x + 22, T, T + 5.4, -100 + i * 15, -91 + i * 15);
    const lamp = emissive(k, '#5a1f1a', { emissive: '#ff4a3a', rough: 0.3 });
    k.box(lamp, 80, 88, T, T + 2.6, -47, -41);
    const halo = k.glow('#ff4a3a', 84, T + 5, -44, 34);
    k.update = (p, s) => {
      caps.visible = p.props.jumpers !== false;
      lamp.emissiveIntensity = s.powered ? 2.4 : 0;
      halo.material.opacity = s.powered ? 0.7 : 0;
      const h = s.burned ? 0 : heatLevel('l298n', s);
      hot.color.copy(s.burned ? charred : fresh);
      hot.emissiveIntensity = h * 0.9;
      ember.material.opacity = h * 0.4;
    };
    k.labelAt = [110, T + 112, -186];
  },
};

BUILD.irled = BUILD.led;

// Properties that change a part's shape or printing. Anything else is handled by update().
const SHAPE_PROPS = {
  led: ['color'], resistor: ['ohms'], capacitor: ['nf'], elcap: ['nf'], button: ['color'], neopixel: ['pixels'], strip: ['pixels'], neomatrix: ['layout'], lcd1602: ['addr'], oled: ['addr'], battery: ['volts'], bme280: ['addr'], ds3231: ['battery'],
  sevenseg: ['color', 'common'], sdcard: ['card', 'size'], note: ['text', 'color', 'size'],
};

function shapeKey(part) {
  const keys = SHAPE_PROPS[part.type] || [];
  return part.type + '|' + keys.map((key) => part.props[key]).join('|');
}

// How high a part stands over each spot of its footprint, in its own coordinates, on a grid
// of TOP_CELL units. The bench leads cables over whatever is in their way with it. Every
// mesh counts as the box around it; one turned around the vertical counts as a cylinder.
const TOP_CELL = 4, TOP_PAD = 3.5;
const ROUND = new Set(['LatheGeometry', 'CylinderGeometry', 'SphereGeometry', 'CircleGeometry']);

function solids(group) {
  const out = [], m4 = new THREE.Matrix4(), b = new THREE.Box3();
  const add = (o, m) => {
    b.copy(o.geometry.boundingBox).applyMatrix4(m);
    if (b.max.y < 1.5) return;
    const e = m.elements;
    out.push({
      x0: b.min.x, x1: b.max.x, z0: b.min.z, z1: b.max.z, y0: b.min.y, y1: b.max.y,
      round: ROUND.has(o.geometry.type) && Math.abs(e[4]) < 1e-3 && Math.abs(e[6]) < 1e-3,
    });
  };
  group.traverse((o) => {
    if (!(o.isMesh || o.isInstancedMesh) || o.userData.ghost) return;
    if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
    if (o.isInstancedMesh) for (let i = 0; i < o.count; i++) { o.getMatrixAt(i, m4); add(o, m4.premultiply(o.matrixWorld)); }
    else add(o, o.matrixWorld);
  });
  return out;
}

// True if the solid covers the spot (x, z), reaching `pad` beyond its own outline.
function covers(s, x, z, pad) {
  if (x < s.x0 - pad || x > s.x1 + pad || z < s.z0 - pad || z > s.z1 + pad) return false;
  if (!s.round) return true;
  const rx = (s.x1 - s.x0) / 2 + pad, rz = (s.z1 - s.z0) / 2 + pad;
  const dx = (x - (s.x0 + s.x1) / 2) / rx, dz = (z - (s.z0 + s.z1) / 2) / rz;
  return dx * dx + dz * dz <= 1;
}

function heightMap(list, box) {
  const x0 = box.min.x - TOP_PAD - TOP_CELL, z0 = box.min.z - TOP_PAD - TOP_CELL;
  const cols = Math.ceil((box.max.x + TOP_PAD - x0) / TOP_CELL) + 2, rows = Math.ceil((box.max.z + TOP_PAD - z0) / TOP_CELL) + 2;
  const data = new Float32Array(cols * rows);
  for (const s of list) {
    const i0 = Math.max(0, Math.floor((s.x0 - TOP_PAD - x0) / TOP_CELL)), i1 = Math.min(cols - 1, Math.ceil((s.x1 + TOP_PAD - x0) / TOP_CELL));
    const j0 = Math.max(0, Math.floor((s.z0 - TOP_PAD - z0) / TOP_CELL)), j1 = Math.min(rows - 1, Math.ceil((s.z1 + TOP_PAD - z0) / TOP_CELL));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      if (data[j * cols + i] >= s.y1 || !covers(s, x0 + (i + 0.5) * TOP_CELL, z0 + (j + 0.5) * TOP_CELL, TOP_PAD)) continue;
      data[j * cols + i] = s.y1;
    }
  }
  return { x0, z0, cols, rows, cell: TOP_CELL, data };
}

// A pin that sits under the body of its part has no room for the plug of a wire. Such a
// plug goes into the next free spot one hole further on, as it would on a breadboard.
function plugSpots(k, def, list, box) {
  // leads are thin, and a plug slides over them: only something broad is in the way
  const bodies = list.filter((s) => Math.min(s.x1 - s.x0, s.z1 - s.z0) > 5);
  const blocked = (x, z, pad = 2.5) => bodies.some((s) => s.y0 < 12 && s.y1 > 3 && covers(s, x, z, pad));
  for (const p of def.pins) {
    const pin = k.pins[p.id];
    if (!pin || !pin.auto || !blocked(pin.x, pin.z)) continue;
    // first the side where the body ends soonest, front before back
    const front = box.max.z - pin.z <= pin.z - box.min.z ? 1 : -1, right = box.max.x - pin.x <= pin.x - box.min.x ? 1 : -1;
    for (const n of [1, 2, 3]) {
      const spot = [[0, front], [0, -front], [right, 0], [-right, 0]].map(([dx, dz]) => ({ x: pin.x + dx * n * PITCH, z: pin.z + dz * n * PITCH }))
        .find((c) => !blocked(c.x, c.z, 4.5) && !def.pins.some((q) => Math.abs(q.x - c.x) < 1 && Math.abs(q.y - c.z) < 1));
      if (spot) { pin.plug = spot; break; }
    }
  }
}

// Builds the model of one part.
function buildPart(part) {
  const k = new Kit(part.type);
  BUILD[part.type](k, part);
  const def = DEFS[part.type];
  if (!k.pinFn) {
    for (const p of def.pins) if (!k.pins[p.id]) { k.pin(p.id, p.x, 0, p.y, 'leg'); k.pins[p.id].auto = true; }
  }
  k.group.traverse((o) => {
    if (o.isMesh || o.isInstancedMesh) {
      const ghost = !!o.userData.ghost;
      o.castShadow = !ghost && !o.userData.flat;
      o.receiveShadow = !ghost;
    }
  });
  // every mesh knows which part and which control it belongs to
  const tag = (o, act) => {
    const a = o.userData.act || act;
    o.userData.part = part.id;
    if (a) o.userData.act = a;
    for (const c of o.children) tag(c, a);
  };
  tag(k.group, null);
  const box = new THREE.Box3();
  k.group.updateMatrixWorld(true);
  k.group.traverse((o) => {
    if ((o.isMesh || o.isInstancedMesh) && !o.userData.ghost) {
      if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
      if (o.isInstancedMesh) { o.computeBoundingBox(); box.union(o.boundingBox.clone().applyMatrix4(o.matrixWorld)); }
      else box.union(o.geometry.boundingBox.clone().applyMatrix4(o.matrixWorld));
    }
  });
  box.min.y = Math.max(box.min.y, 0);
  const list = solids(k.group);
  if (!k.pinFn) plugSpots(k, def, list, box);
  return {
    group: k.group,
    box,
    top: heightMap(list, box),
    pinLocal: k.pinFn || ((id) => k.pins[id] || null),
    flow: k.flow || null,
    update: k.update,
    animated: k.animated || null,
    acts: k.acts,
    labelAt: k.labelAt || [(box.min.x + box.max.x) / 2, box.max.y + 8, (box.min.z + box.max.z) / 2],
    dispose() {
      k.group.traverse((o) => { if (o.geometry) o.geometry.dispose(); });
      for (const x of k.owned) x.dispose();
    },
  };
}

// Both small transistors: a TO-92 case, flat side to the front.
for (const type of ['npn', 'pnp']) {
  const o = DEFS[type].bjt;
  BUILD[type] = (k) => {
    k.tube(tin(), [[0, -5, 0], [0, 9, 0], [11, 19, 0], [11, 26, 0]], 1.15, 14);
    k.tube(tin(), [[20, -5, 0], [20, 26, 0]], 1.15, 6);
    k.tube(tin(), [[40, -5, 0], [40, 9, 0], [29, 19, 0], [29, 26, 0]], 1.15, 14);
    const epoxy = k.own(new THREE.MeshStandardMaterial({ color: '#1c1d20', roughness: 0.42, emissive: new THREE.Color('#ff3408'), emissiveIntensity: 0 }));
    const outline = new THREE.Shape();
    outline.moveTo(2.8, 6); outline.lineTo(37.2, 6); outline.absarc(20, -2, 19, 0.435, Math.PI - 0.435, true); outline.lineTo(2.8, 6);
    k.extrude(epoxy, outline, 22, 52, 0.8);
    const face = k.tex(34, 30, 8, (g) => {
      text(g, o.model, 17, 13, { color: '#cfd4da', size: 6.6, weight: 700 });
      text(g, o.pnp ? 'PNP' : 'NPN', 17, 23, { color: '#9aa3ad', size: 6, weight: 700 });
    });
    k.decalV(face, 3, 22, 37, 52, 6.06, { rough: 0.4 });
    const names = k.tex(60, 10, 8, (g) => { ['E', 'B', 'C'].forEach((t, i) => text(g, t, 10 + i * 20, 8, { color: '#8a8f96', size: 8, weight: 700 })); });
    k.decal(names, -10, 4, 50, 14, 0.5);
    const ember = k.glow('#ff5a1c', 20, 38, 3, 60);
    const fresh = new THREE.Color('#1c1d20'), charred = new THREE.Color('#4a362c');
    k.update = (p, s) => {
      const h = s.burned ? 0 : heatLevel(type, s);
      epoxy.color.copy(s.burned ? charred : fresh);
      epoxy.emissiveIntensity = h * 1.2;
      ember.material.opacity = h * 0.45;
    };
    k.labelAt = [20, 64, 0];
  };
}

for (const b of BOARD_LIST) if (b.geo) BUILD[b.type] = devkitC(b);

PG.models3d = { BOARD_TOP, mat, shapeKey, buildPart };
})(globalThis.PG = globalThis.PG || {});

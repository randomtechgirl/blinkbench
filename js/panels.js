// panels.js
// Builds the content of the Examples, Inspect and Reference tabs. Everything here
// returns HTML strings; main.js owns the DOM and the event handling.

(function (PG) {
'use strict';

const { DEFS, describeHole, formatAmps, formatVolts, formatOhms, pinById, LED_COLORS, isBoardPart, THERMAL, AMBIENT, formatTemp, formatWatts } = PG.parts;
const { thumbnail } = PG.art;
const { EXAMPLES, EXAMPLE_GROUPS, buildExample } = PG.examples;
const { PART_DOCS } = PG.partdocs;
const BRD = PG.board;
const { FUNCS, CLASSES } = PG.api;
const { highlight } = PG.editor;

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const codeBlock = (code) => `<pre class="code"><code>${highlight(code)}</code></pre>`;

/* ------------------------------------------------------------------ */
/* Examples                                                           */
/* ------------------------------------------------------------------ */

// The kinds of part an example puts on the bench, for the search.
// A board is among them only where there is more than one, which is then the point of it.
const exampleParts = new Map();
function partsOf(x) {
  if (!exampleParts.has(x.id)) {
    const parts = buildExample(x).parts;
    const boards = parts.filter(isBoardPart).length;
    exampleParts.set(x.id, [...new Set(parts.filter((p) => boards > 1 || !isBoardPart(p)).map((p) => p.type))]);
  }
  return exampleParts.get(x.id);
}

// what the search looks through, in lower case
const exampleText = new Map();
function textOf(x) {
  if (!exampleText.has(x.id)) {
    const group = EXAMPLE_GROUPS.find((g) => g.id === x.group);
    exampleText.set(x.id, [x.title, x.about, group ? group.name : '', x.board ? BRD.BOARDS[x.board].name : '', ...partsOf(x).map((t) => DEFS[t].name)].join(' ').toLowerCase());
  }
  return exampleText.get(x.id);
}

function exampleRow(x, currentId, tag) {
  const cur = x.id === currentId;
  return `<li><button class="example-card${cur ? ' current' : ''}" data-example="${x.id}" title="${esc(x.about)}">
    <span class="txt"><b>${esc(x.title)}</b><small>${esc(x.about)}</small>${x.board ? `<small class="on-board">Board: ${esc(BRD.BOARDS[x.board].name)}</small>` : ''}</span>
    ${cur ? '<span class="tag">on the bench</span>' : tag ? `<span class="tag dim">${esc(tag)}</span>` : ''}
  </button></li>`;
}

// The frame of the tab. The list below the search field is renderExampleItems().
function renderExamples() {
  return `
    <div class="pane-head">
      <h2>Examples</h2>
      <p>Click one to put it on the bench and run it. Undo brings the old bench back.</p>
      <div class="ex-tools">
        <input type="search" id="ex-find" placeholder="Find among ${EXAMPLES.length} examples: servo, OLED, WiFi" aria-label="Find an example" autocomplete="off" spellcheck="false">
        <button class="btn" data-empty title="Clear the bench: only the board stays, with a fresh sketch">New empty bench</button>
      </div>
    </div>
    <div id="ex-list"></div>`;
}

// query: what was typed into the search field. open: the id of the group that is unfolded.
function renderExampleItems(currentId, query, open) {
  const words = String(query || '').toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length) {
    // a search: one list across the groups
    const found = EXAMPLES.filter((x) => words.every((w) => textOf(x).includes(w)));
    if (!found.length) return `<p class="ex-none">No example matches “${esc(query.trim())}”.</p>`;
    const name = (x) => (EXAMPLE_GROUPS.find((g) => g.id === x.group) || { name: '' }).name;
    return `<ul class="example-list found">${found.map((x) => exampleRow(x, currentId, name(x))).join('')}</ul>`;
  }
  let html = '';
  for (const g of EXAMPLE_GROUPS) {
    const items = EXAMPLES.filter((x) => x.group === g.id);
    if (!items.length) continue;
    const here = items.some((x) => x.id === currentId);
    html += `<details class="ex-group${here ? ' has-current' : ''}" name="ex-group" data-group="${g.id}"${g.id === open ? ' open' : ''}>
      <summary><span class="ex-name">${esc(g.name)}</span><span class="ex-count">${items.length}</span></summary>
      <ul class="example-list">${items.map((x) => exampleRow(x, currentId)).join('')}</ul>
    </details>`;
  }
  return html;
}

/* ------------------------------------------------------------------ */
/* Inspect                                                            */
/* ------------------------------------------------------------------ */

// quiet: a data output on a bus, which lets go of its line while its part is not spoken to
const volts = (pv, quiet) => {
  if (!pv) return '<span class="dim">not connected</span>';
  if (pv.v === null) return '<span class="dim">not connected</span>';
  if (pv.floating && quiet) return '<span class="dim">silent: nobody is talking to the part right now</span>';
  return `<b class="num">${formatVolts(pv.v)}</b>${pv.floating ? ' <span class="chip warn">floating</span>' : ''}`;
};

function renderInspectEmpty() {
  return `
    <div class="pane-head">
      <h2>Inspect</h2>
      <p>Select a part, a wire or a pin on the bench to see what it is, how to wire it, and its live voltages and currents while the simulation runs.</p>
    </div>
    <h3 class="group">Working on the bench</h3>
    <dl class="howto">
      <dt>Add a part</dt><dd>Click it in the parts list, or drag it onto the bench.</dd>
      <dt>Move</dt><dd>Drag a part. Pins snap to the grid, and a pin that lands on a breadboard hole is plugged in.</dd>
      <dt>Wire</dt><dd>Drag from one pin to another. Or click a pin, click empty spots to place up to three bends, then click the second pin.</dd>
      <dt>Reroute a wire</dt><dd>Grab it anywhere and pull. A straight wire gets a bend; a bent one moves the bend nearest to your grip. Select the wire to see its handles: drag a plus for another bend (three at most), double-click a bend to remove it.</dd>
      <dt>Re-plug a wire</dt><dd>On the 3D bench, take hold of its plug and carry it to a different pin. In the flat drawing, select the wire and drag the round handle at either end.</dd>
      <dt>Change a part</dt><dd>Select it. Its settings appear in the bar above the bench.</dd>
      <dt>Rotate, copy, delete</dt><dd><kbd>R</kbd>, <kbd>Ctrl</kbd>+<kbd>D</kbd>, <kbd>Delete</kbd>.</dd>
      <dt>Turn by hand</dt><dd>Hold the mouse wheel down on a part and drag around it: the part stays flat on the bench and turns about its middle, following the pointer. Let go and it keeps the nearest quarter turn. A breadboard takes along what is plugged into it. <kbd>Alt</kbd>+drag does the same, and so does a plain drag while the turn button in the bar above the bench is on. It works the same on the 3D bench and in the flat drawing.</dd>
      <dt>Select several</dt><dd><kbd>Shift</kbd>+click parts, or <kbd>Shift</kbd>+drag a box on the empty bench.</dd>
      <dt>Look around</dt><dd>Drag the empty bench to pan. Scroll or pinch to zoom. On the 3D bench, drag with the right mouse button (or twist with two fingers) to turn the view; the cube button puts it back.</dd>
      <dt>3D or flat</dt><dd>The <b>3D</b> button at the bottom right of the bench, or <kbd>V</kbd>, switches between the lit 3D scene and a flat drawing. Both show the same circuit and work the same way. If the 3D view cannot start, the button is crossed out; click it to read why and to try again.</dd>
      <dt>Measure</dt><dd>Hover over any pin while the sketch runs to read its voltage. Hover over a wire to read its current.</dd>
    </dl>`;
}

function renderInspectPart(part, label) {
  const def = DEFS[part.type];
  const doc = PART_DOCS[part.type] || {};
  let html = `
    <div class="part-head">
      <div class="thumb">${thumbnail(part.type)}</div>
      <div>
        <p class="eyebrow">${esc(label || def.des)}</p>
        <h2>${esc(def.name)}</h2>
        <p>${esc(def.blurb)}</p>
      </div>
    </div>
    <div id="inspect-live" class="live"></div>`;
  if (def.note) {
    // the words of a note are written here; main.js hands every change to the bench
    const spec = def.props.text;
    html += `<label class="note-edit"><span>Text</span><textarea id="note-text" rows="7" maxlength="${spec.max}" spellcheck="false" autocomplete="off">${esc(part.props.text === undefined ? '' : part.props.text)}</textarea></label>`;
  }
  if (part.type === 'sdcard') html += '<div id="inspect-card"></div>';
  if (def.board) html += boardFacts(def.board) + '<div id="inspect-card"></div>';
  if (doc.what) html += `<h4>What it is</h4>${doc.what.map((p) => `<p>${esc(p)}</p>`).join('')}`;
  if (doc.wiring) {
    html += `<h4>How to connect it</h4><table class="kv"><tbody>${doc.wiring.map(([a, b]) => `<tr><th>${esc(a)}</th><td>${esc(b)}</td></tr>`).join('')}</tbody></table>`;
  }
  if (doc.code) {
    html += `<h4>Minimal sketch</h4>${codeBlock(doc.code)}
      <div class="row"><button class="btn small" data-copy-doc="${part.type}">Copy</button><button class="btn small" data-use-doc="${part.type}">Put it in the editor</button></div>`;
  }
  if (doc.tips) html += `<h4>Good to know</h4><ul>${doc.tips.map((t) => `<li>${esc(t)}</li>`).join('')}</ul>`;
  if (doc.example) {
    const x = EXAMPLES.find((e) => e.id === doc.example);
    if (x) html += `<p class="see"><button class="link" data-example="${x.id}">Example: ${esc(x.title)}</button></p>`;
  }
  return html;
}

// What sets one board apart from the others, as a small table.
function boardFacts(b) {
  const bands = b.is5G ? '2.4 GHz and 5 GHz' : '2.4 GHz only';
  const analog = Object.values(b.GPIO).filter((g) => g.adc).length;
  return `<table class="kv"><tbody>
      <tr><th>Module</th><td>${esc(b.module)}, ${b.cpu.flashMB} MB flash</td></tr>
      <tr><th>Processor</th><td>${b.cpu.cores === 2 ? 'two' : 'one'} ${esc(b.cpu.arch)} core${b.cpu.cores === 2 ? 's' : ''}, ${b.cpu.mhz} MHz</td></tr>
      <tr><th>WiFi</th><td>${esc(b.radio.wifi)}, <b>${bands}</b></td></tr>
      <tr><th>Also</th><td>${esc(b.radio.extra)}</td></tr>
      <tr><th>Pins</th><td>${b.gpios.length} GPIOs on the header, ${analog} analog inputs${b.touch ? `, ${b.touch.pins.length} touch pins` : ''}${b.dac.length ? `, ${b.dac.length} DAC outputs` : ''}</td></tr>
      <tr><th>LED</th><td>${b.led.rgb ? `addressable RGB LED on GPIO${b.led.gpio}` : `blue LED on GPIO${b.led.gpio}`}</td></tr>
    </tbody></table>
    <p class="dim">Another kind of board in its place: <b>Model</b>, in the bar above the bench. One more board next to it: <b>Boards</b>, at the top of the parts list. Each board has a sketch of its own. Select a board and the editor shows its sketch; the list above the editor switches between them too.</p>`;
}

const fileSize = (n) => (n < 2000 ? `${n} byte${n === 1 ? '' : 's'}` : n < 2e6 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`);

// What is on the card of an SD module, with what can be done to it. It is there whether a
// sketch runs or not. fs: the card's CardFs or null; kept: whether it is saved with the bench.
// w: the words, which differ for the files in the flash of a board (renderFlash).
const CARD_WORDS = {
  title: 'On the card', lead: '',
  empty: 'The card is empty. A sketch makes files on it with SD.open(); Add files puts files from this computer on it.',
  add: 'Put files from this computer on the card', zip: 'All files of the card in one .zip archive', clear: 'Empty the card', clearAlways: false,
  kept: 'The card is kept with the bench: it is still there after the page is reloaded, and it travels with Share.',
  left: 'The card holds more than is kept with the bench (256 KB), so after the page is reloaded it is empty, and Share leaves it out. Save the files you need.',
};
function renderCard(part, fs, kept, w = CARD_WORDS) {
  const list = fs ? [...fs.files].filter(([k]) => k !== '/') : [];
  const SHOWN = 60;
  let html = `<h4>${w.title}</h4>${w.lead}`;
  if (list.length) {
    html += `<table class="kv card-files"><tbody>${list.slice(0, SHOWN).map(([k, e]) => `<tr><th><code>${esc(k)}${e.dir ? '/' : ''}</code></th><td>${e.dir
      ? '<span class="dim">folder</span>'
      : `<span class="dim">${fileSize(e.data.length)}</span>`}<span class="file-acts">${e.dir ? '' : `<button class="link" data-card-view="${esc(k)}">View</button><button class="link" data-card-save="${esc(k)}">Save</button>`}<button class="link" data-card-del="${esc(k)}">Remove</button></span></td></tr>`).join('')}</tbody></table>`;
    if (list.length > SHOWN) html += `<p class="dim">And ${list.length - SHOWN} more.</p>`;
    const last = fs.last && fs.files.get(fs.last);
    if (last && !last.dir && last.data.length) {
      // the end of the file that was written last, as text: what a logger has just added
      const tail = last.data.slice(-240).map((c) => (c === 10 || (c >= 32 && c < 127) ? String.fromCharCode(c) : c === 13 ? '' : '·')).join('');
      html += `<p class="card-tail">The end of <code>${esc(fs.last)}</code>, which was written last:</p><pre class="file-tail">${esc(tail)}</pre>`;
    }
  } else html += `<p class="dim">${w.empty}</p>`;
  html += `<div class="row"><button class="btn small" data-card-add title="${w.add}">Add files…</button>${list.some(([, e]) => !e.dir)
    ? `<button class="btn small" data-card-zip title="${w.zip}">Save all as .zip</button>` : ''}${list.length || w.clearAlways
    ? `<button class="btn small" data-card-clear>${w.clear}</button>` : ''}</div>`;
  if (list.length) html += `<p class="dim">${kept ? w.kept : w.left}</p>`;
  return html;
}

// What a board keeps in its flash besides the sketch: the block of the EEPROM library and
// the files of LittleFS or SPIFFS. Like the card it is there whether a sketch runs or not.
// view: { eeprom: what flash.js says about the block or null, fs, kind, prefs: how many values Preferences holds }
function renderFlash(part, view, kept) {
  let html = '';
  const ee = view.eeprom;
  if (ee) {
    const hex = Array.from(ee.bytes.subarray(0, 16), (b) => b.toString(16).padStart(2, '0')).join(' ');
    html += `<h4>EEPROM</h4><table class="kv"><tbody>
      <tr><th>Size</th><td><b class="num">${ee.size}</b> bytes${ee.open ? '' : ' <span class="dim">as they were last committed</span>'}</td></tr>
      ${ee.open ? `<tr><th>State</th><td>${ee.unsaved
    ? '<span class="chip warn">not committed</span> <span class="dim">the changes are in the memory only, until EEPROM.commit()</span>'
    : '<span class="chip ok">committed</span>'}</td></tr>` : ''}
      <tr><th>Bytes</th><td><span class="num">${hex}</span>${ee.size > 16 ? ' <span class="dim">and so on</span>' : ''}</td></tr>
    </tbody></table>`;
  }
  const lib = view.kind === 'spiffs' ? 'SPIFFS' : 'LittleFS';
  const lead = !view.fs ? ''
    : view.kind ? `<p class="dim">The data partition is formatted as ${lib}${view.kind === 'spiffs' ? ', which has no folders' : ''}.</p>`
      : '<p class="dim">No sketch has mounted these files yet. They are there for LittleFS or SPIFFS, whichever the sketch begins with.</p>';
  html += renderCard(part, view.fs, kept, {
    title: 'Files in the flash', lead,
    empty: view.fs
      ? `There are no files. A sketch makes them with ${lib}.open(); Add files puts files from this computer there, as the data upload of the Arduino IDE does.`
      : 'The data partition is not formatted, as on a board that is new: LittleFS.begin(true) formats it. Add files puts files from this computer there, as the data upload of the Arduino IDE does.',
    add: 'Put files from this computer into the flash of the board', zip: 'All files of the flash in one .zip archive',
    clear: 'Erase the flash', clearAlways: !!(view.fs || ee || view.prefs),
    kept: 'The flash is kept with the bench: it is still there after the page is reloaded, and it travels with Share.',
    left: 'The files take more than is kept with the bench (256 KB), so after the page is reloaded they are gone, and Share leaves them out. Save the ones you need. The EEPROM and the values of Preferences are kept.',
  });
  return html;
}

// Rows of measured values for the selected part. Returns [[label, html], ...].
function readout(part, s, sim) {
  const rows = [];
  const pv = (id) => sim.pinVoltage(part, id);
  const drop = (a, b) => { const x = pv(a), y = pv(b); return x && y && x.v !== null && y.v !== null ? x.v - y.v : null; };
  const state = (ok, on, off) => `<span class="chip ${ok ? 'ok' : ''}">${ok ? on : off}</span>`;
  // how warm a part that can overheat is right now, and how that sits with it
  const temp = () => {
    const th = THERMAL[part.type], t = s.temp === undefined ? AMBIENT : s.temp;
    const mark = s.burned ? '' : t >= th.max - (th.max - th.hot) * 0.25 ? ' <span class="chip err">about to fail</span>' : t >= th.hot ? ' <span class="chip warn">hot</span>' : '';
    rows.push(['Temperature', `<b class="num">${formatTemp(t)}</b>${mark} <span class="dim">gives up at ${th.max} °C</span>`]);
  };
  switch (part.type) {
    case 'led':
    case 'irled': {
      rows.push(['Current', `<b class="num">${formatAmps(s.i || 0)}</b>${s.peak > (s.i || 0) * 1.05 + 1e-5 ? ` average, ${formatAmps(s.peak)} peak` : ''}`]);
      const d = drop('A', 'K');
      if (d !== null) rows.push(['Voltage across', `<b class="num">${formatVolts(d)}</b>`]);
      temp();
      rows.push(['State', s.burned ? '<span class="chip err">burned out</span>' : s.reversed ? '<span class="chip warn">reversed</span>' : state(s.bright > 0.02, 'lit', 'dark')]);
      if (part.type === 'irled') rows.push(['Sent', s.marks ? `<b class="num">${s.marks}</b> <span class="dim">flashes at a carrier frequency, which is what a receiver sees</span>` : '<span class="dim">nothing yet: steady light means nothing to an IR receiver</span>']);
      break;
    }
    case 'rgbled': {
      ['Red', 'Green', 'Blue'].forEach((name, i) => {
        rows.push([name, `<b class="num">${formatAmps((s.cur && s.cur[i]) || 0)}</b>`]);
      });
      temp();
      if (s.burned) rows.push(['State', '<span class="chip err">burned out</span>']);
      break;
    }
    case 'resistor': {
      const d = drop('1', '2');
      const r = Number(part.props.ohms) || 220;
      if (d !== null) {
        const i = Math.abs(d) / r;
        rows.push(['Voltage across', `<b class="num">${formatVolts(Math.abs(d))}</b>`]);
        rows.push(['Current', `<b class="num">${formatAmps(i)}</b> <span class="dim">= V ÷ ${formatOhms(r)}</span>`]);
        rows.push(['Heat', `<b class="num">${(Math.abs(d) * i * 1000).toFixed(1)} mW</b> <span class="dim">rated for 250 mW</span>`]);
      }
      temp();
      if (s.burned) rows.push(['State', '<span class="chip err">burned through</span>']);
      break;
    }
    case 'capacitor':
    case 'elcap': {
      const o = DEFS[part.type].cap, v = s.vc || 0, i = s.i || 0;
      rows.push(['Voltage across', `<b class="num">${formatVolts(v)}</b> <span class="dim">rated for ${o.maxV} V</span>`]);
      rows.push(['Current', `<b class="num">${formatAmps(Math.abs(i))}</b>${Math.abs(i) >= 1e-6 ? ` <span class="dim">${i > 0 === v >= 0 ? 'charging' : 'discharging'}</span>` : ''}`]);
      rows.push(['State', s.burst ? '<span class="chip err">burst</span>' : o.polar && v < -1 ? '<span class="chip warn">reversed</span>' : state(Math.abs(v) > 0.05, 'charged', 'empty')]);
      break;
    }
    case 'button': rows.push(['Contact', state(!!s.pressed, 'closed', 'open')]); break;
    case 'slide': rows.push(['Common connects to', `<b>${Number(part.props.pos) ? 'throw 2 (right)' : 'throw 1 (left)'}</b>`]); break;
    case 'pot': {
      rows.push(['Knob', `<b class="num">${part.props.value} %</b>`]);
      const w = pv('W');
      if (w && w.v !== null) rows.push(['analogRead() would give', `<b class="num">${Math.max(0, Math.min(4095, Math.round((w.v / 3.3) * 4095)))}</b>`]);
      if (s.amps > 1e-6) rows.push(['Track current', `<b class="num">${formatAmps(s.amps)}</b>`]);
      temp();
      if (s.burned) rows.push(['State', '<span class="chip err">track burned</span>']);
      break;
    }
    case 'ldr': rows.push(['Light', `<b class="num">${part.props.light} %</b>`], ['Resistance now', `<b class="num">${formatOhms(Math.round(s.ohms || 0))}</b>`]); break;
    case 'ntc': rows.push(['Temperature', `<b class="num">${Number(part.props.temperature).toFixed(1)} °C</b>`], ['Resistance now', `<b class="num">${formatOhms(Math.round(s.ohms || 0))}</b>`]); break;
    case 'soil': {
      rows.push(['Power', state(!!s.powered, 'ok', 'off')]);
      rows.push(['Moisture', `<b class="num">${Math.round(part.props.moisture)} %</b>`]);
      const out = drop('AOUT', 'GND');
      if (s.powered && out !== null) rows.push(['AOUT', `<b class="num">${formatVolts(out)}</b> <span class="dim">lower means wetter</span>`]);
      break;
    }
    case 'reed': rows.push(['Magnet', `<b>${Number(part.props.pos) ? 'near' : 'away'}</b>`], ['Contact', state(typeof s.closed === 'boolean' ? s.closed : Number(part.props.pos) === 1, 'closed', 'open')]); break;
    case 'tilt': rows.push(['Position', `<b>${Number(part.props.pos) ? 'tipped over' : 'upright'}</b>`], ['Contact', state(typeof s.closed === 'boolean' ? s.closed : Number(part.props.pos) !== 1, 'closed', 'open')]); break;
    case 'buzzer': rows.push(['Sound', s.freq > 0 && s.vol > 0.02 ? `<b class="num">${Math.round(s.freq)} Hz</b>` : '<span class="dim">silent</span>']); break;
    case 'servo':
      rows.push(['Power', state(!!s.powered, 'ok', 'needs 5 V')]);
      if (s.powered) rows.push(['Supply current', `<b class="num">${formatAmps(s.amps || 0)}</b> <span class="dim">${s.moving ? 'motor turning' : 'holding still'}</span>`]);
      rows.push(['Arm angle', `<b class="num">${Math.round(s.angle || 0)}°</b>${s.src ? ` <span class="dim">signal on ${esc(s.src.name)}</span>` : ''}`]);
      break;
    case 'dht22':
      rows.push(['Power', state(!!s.powered, 'ok', 'off')]);
      rows.push(['Air around it', `<b class="num">${Number(part.props.temperature).toFixed(1)} °C</b>, <b class="num">${part.props.humidity} %</b>`]);
      break;
    case 'hcsr04':
      rows.push(['Power', state(!!s.powered, 'ok', 'needs 5 V')]);
      rows.push(['Obstacle at', `<b class="num">${part.props.distance} cm</b> <span class="dim">echo ${Math.round(part.props.distance * 58.31)} µs</span>`]);
      rows.push(['Measurements', `<b class="num">${s.pings || 0}</b>`]);
      break;
    case 'pir':
      rows.push(['Power', state(!!s.powered, 'ok', 'needs 5 V')]);
      rows.push(['Output', state(!!s.out, 'HIGH: motion', 'LOW')]);
      break;
    case 'touch': rows.push(['Finger', state(!!s.touching, 'touching', 'away')]); break;
    case 'neopixel':
    case 'strip':
    case 'neomatrix':
      rows.push(['Power', state(!!s.powered, 'ok', 'off')]);
      if (s.powered) rows.push(['Supply current', `<b class="num">${formatAmps(s.amps || 0)}</b> <span class="dim">up to 60 mA for each LED at full white</span>`]);
      rows.push(['Data from', s.src ? `<b>${esc(s.src.name)}</b>`
        : s.up ? `<b>DOUT of ${esc(sim.label(s.up))}</b>${s.skip ? ` <span class="dim">the first LED here is pixel ${s.skip} of the sketch</span>` : ''}`
        : '<span class="dim">no GPIO connected</span>']);
      break;
    case 'mic': {
      rows.push(['Power', state(!!s.powered, 'ok', 'off')]);
      rows.push(['Sound', `<b class="num">${Math.round((s.loud || 0) * 100)} %</b>${s.clap ? ' <span class="chip warn">clap</span>' : ''}`]);
      rows.push(['DO', s.powered ? state(!!s.out, 'HIGH: loud', 'LOW') + ` <span class="dim">switches at ${Math.round(part.props.threshold)} %</span>` : '<span class="dim">off</span>']);
      break;
    }
    case 'lcd1602':
    case 'oled': {
      rows.push(['Power', state(!!s.powered, 'ok', part.type === 'oled' ? 'off' : 'needs 5 V')]);
      const addr = '0x' + Number(part.props.addr).toString(16).toUpperCase();
      // the board that has a pin on both lines, if there is one
      const sda = (s.sda || []).find((a) => (s.scl || []).some((b) => b.chip === a.chip));
      const scl = sda && s.scl.find((b) => b.chip === sda.chip);
      rows.push(['I2C', `address <b class="num">${addr}</b>${sda ? ` <span class="dim">SDA GPIO${sda.gpio}, SCL ${esc(scl.name)}</span>` : ' <span class="dim">bus not wired</span>'}`]);
      break;
    }
    case 'mpu6050':
    case 'bme280':
    case 'ds3231': {
      rows.push(['Power', s.fried ? '<span class="chip err">destroyed by 5 V</span>' : state(!!s.powered, 'ok', 'off')]);
      const addr = '0x' + DEFS[part.type].i2c(part, s).toString(16).toUpperCase();
      const sda = (s.sda || []).find((a) => (s.scl || []).some((b) => b.chip === a.chip));
      const scl = sda && s.scl.find((b) => b.chip === sda.chip);
      rows.push(['I2C', `address <b class="num">${addr}</b>${sda ? ` <span class="dim">SDA GPIO${sda.gpio}, SCL ${esc(scl.name)}</span>` : ' <span class="dim">bus not wired</span>'}`]);
      if (part.type === 'mpu6050') {
        const d = s.dev, m = d && s.powered ? d.measure() : null;
        if (d && s.powered) rows.push(['Chip', d.asleep ? '<span class="chip">asleep</span> <span class="dim">until register 0x6B is cleared</span>' : '<span class="chip ok">measuring</span>']);
        if (m) {
          rows.push(['Acceleration', `<b class="num">${m.a.map((v) => v.toFixed(2)).join(' / ')} g</b> <span class="dim">x / y / z</span>`]);
          rows.push(['Rotation', `<b class="num">${m.g.map((v) => v.toFixed(0)).join(' / ')} °/s</b>`]);
        }
        if (s.shaking) rows.push(['Motion', '<span class="chip warn">shaken</span>']);
      } else if (part.type === 'bme280') {
        rows.push(['Air around it', `<b class="num">${Number(part.props.temperature).toFixed(1)} °C</b>, <b class="num">${part.props.humidity} %</b>, <b class="num">${part.props.pressure} hPa</b>`]);
      } else {
        const d = s.dev, ck = s.clock;
        if (d && s.sec !== undefined) rows.push(['Time', `<b class="num">${esc(PG.sensors.clockText(s.sec * 1000))}</b>`]);
        rows.push(['Coin cell', part.props.battery !== false ? '<span class="chip ok">fitted</span> <span class="dim">keeps the time without supply</span>' : '<span class="chip">none</span> <span class="dim">the time is lost when the supply goes</span>']);
        if (ck && ck.lost) rows.push(['Oscillator', '<span class="chip warn">has stopped</span> <span class="dim">rtc.lostPower() is true until the clock is set</span>']);
        if (d && s.powered) rows.push(['SQW', (d.ctrl & 0x1C) === 0 ? '<b>1 Hz</b> square wave' : d.ctrl & 4 ? state(!!s.sqw, 'LOW: alarm', 'HIGH') : `<b>${[1, 1.024, 4.096, 8.192][(d.ctrl >> 3) & 3]} kHz</b> square wave`]);
      }
      break;
    }
    case 'keypad': {
      const K = PG.parts.KEYPAD, held = [];
      for (let i = 0; i < 16; i++) if ((s.down || 0) & (1 << i)) held.push(`<b>${esc(K.keys[i >> 2][i & 3])}</b> <span class="dim">joins row ${(i >> 2) + 1} and column ${(i & 3) + 1}</span>`);
      rows.push(['Key held', held.length ? held.join(', ') : '<span class="dim">none</span>']);
      break;
    }
    case 'sevenseg': {
      const names = PG.parts.SEGMENTS;
      const on = names.filter((_, i) => (s.lit ? s.lit[i] : 0) > 0.02);
      rows.push(['Kind', `<b>common ${part.props.common === 'anode' ? 'anode' : 'cathode'}</b> <span class="dim">a segment lights while its pin is ${part.props.common === 'anode' ? 'LOW' : 'HIGH'}</span>`]);
      rows.push(['Lit', on.length ? `<b>${on.join(' ')}</b>` : '<span class="dim">nothing</span>']);
      const total = (s.cur || []).reduce((a, b) => a + b, 0);
      if (total > 1e-6) rows.push(['Current', `<b class="num">${formatAmps(total)}</b> <span class="dim">through the common leg, ${formatAmps(Math.max(...s.cur))} in the brightest segment</span>`]);
      const dead = names.filter((_, i) => s.seg && s.seg[i].burned);
      if (dead.length) rows.push(['State', `<span class="chip err">burned out: ${dead.join(' ')}</span>`]);
      else if (s.reversed) rows.push(['State', '<span class="chip warn">wired for the other kind</span>']);
      break;
    }
    case 'tm1637': {
      rows.push(['Power', state(!!s.powered, 'ok', 'off')]);
      if (s.powered) rows.push(['Supply current', `<b class="num">${formatAmps(s.amps || 0)}</b>`]);
      const m = s.model;
      rows.push(['Display', m ? `<span class="chip ok">driven</span> <span class="dim">CLK GPIO${s.tm.clk}, DIO GPIO${s.tm.dio}</span>` : s.tm ? `<span class="chip warn">nothing shown</span> <span class="dim">${esc(s.why)}</span>` : '<span class="dim">no TM1637Display in a sketch has its CLK pin here</span>']);
      if (m) rows.push(['Brightness', m.on ? `<b class="num">${m.bright}</b> <span class="dim">of 7</span>` : '<span class="dim">switched off by setBrightness()</span>']);
      break;
    }
    case 'stepper': {
      rows.push(['Power', state(!!s.powered, 'ok', 'needs 5 V')]);
      if (s.powered) rows.push(['Supply current', `<b class="num">${formatAmps(s.amps || 0)}</b> <span class="dim">about 100 mA for every coil that is on</span>`]);
      const coils = [0, 1, 2, 3].filter((i) => ((s.mask || 0) >> i) & 1).map((i) => 'IN' + (i + 1));
      rows.push(['Coils on', coils.length ? `<b>${coils.join(' ')}</b>` : '<span class="dim">none: the shaft is held by the gearbox alone</span>']);
      rows.push(['Shaft', `<b class="num">${(s.angle || 0).toFixed(1)}°</b> <span class="dim">${Math.round((s.rotor || 0) / 2)} steps from where it started</span>`]);
      rows.push(['Speed', Math.abs(s.rpm || 0) >= 0.05 ? `<b class="num">${Math.abs(s.rpm).toFixed(1)}</b> turns a minute, ${s.rpm > 0 ? 'clockwise' : 'anticlockwise'}` : '<span class="dim">standing still</span>']);
      if (s.lost) rows.push(['Steps', '<span class="chip warn">lost some</span> <span class="dim">the coils changed faster than the rotor could follow</span>']);
      break;
    }
    case 'hc595': {
      const bits = (v) => (v || 0).toString(2).padStart(8, '0');
      rows.push(['Power', state(!!s.powered, 'ok', 'off')]);
      rows.push(['Outputs', !s.powered ? '<span class="dim">off</span>' : s.oe
        ? `<b class="num">${bits(s.out)}</b> <span class="dim">Q7 on the left, Q0 on the right; 0x${(s.out || 0).toString(16).toUpperCase().padStart(2, '0')}</span>`
        : '<span class="chip warn">let go</span> <span class="dim">OE is not LOW</span>']);
      if (s.powered) {
        rows.push(['Shifted in', `<b class="num">${bits(s.sr)}</b> <span class="dim">${s.reset ? 'held at zero: MR is not HIGH' : s.sr === s.out ? 'the same as the outputs' : 'reaches the outputs at the next rising edge of STCP'}</span>`]);
        rows.push(['Q7S', `<b class="num">${s.q7s ? 'HIGH' : 'LOW'}</b>`]);
        if (s.amps > 0.0005) rows.push(['Output current', `<b class="num">${formatAmps(s.amps)}</b> <span class="dim">of 70 mA for the whole chip</span>`]);
      }
      break;
    }
    case 'pcf8574':
    case 'ads1115': {
      const d = s.dev;
      rows.push(['Power', state(!!s.powered, 'ok', 'off')]);
      const addr = '0x' + DEFS[part.type].i2c(part, s).toString(16).toUpperCase();
      const sda = (s.sda || []).find((a) => (s.scl || []).some((b) => b.chip === a.chip));
      const scl = sda && s.scl.find((b) => b.chip === sda.chip);
      rows.push(['I2C', `address <b class="num">${addr}</b>${sda ? ` <span class="dim">SDA GPIO${sda.gpio}, SCL ${esc(scl.name)}</span>` : ' <span class="dim">bus not wired</span>'}`]);
      if (!d || !s.powered) break;
      if (part.type === 'pcf8574') {
        const bits = (v) => (v || 0).toString(2).padStart(8, '0');
        rows.push(['Written', `<b class="num">${bits(d.out)}</b> <span class="dim">P7 on the left, P0 on the right; a 0 pulls its pin to GND, a 1 lets it go</span>`]);
        rows.push(['On the pins', `<b class="num">${bits(d.pins)}</b> <span class="dim">what a read returns now</span>`]);
        rows.push(['INT', d.int ? '<span class="chip warn">LOW</span> <span class="dim">a pin has changed since the last read</span>' : '<span class="chip">let go</span>']);
        if (s.amps > 0.0005) rows.push(['Current into the pins', `<b class="num">${formatAmps(s.amps)}</b> <span class="dim">of 100 mA for the whole chip</span>`]);
      } else {
        const [p, n] = PG.sensors.ADS_MUX[d.mux];
        for (let i = 0; i < 4; i++) rows.push(['A' + i, s.open && s.open[i] ? '<span class="dim">not connected</span>' : `<b class="num">${d.volts[i].toFixed(3)} V</b>`]);
        const counts = d.value >= 0x8000 ? d.value - 0x10000 : d.value;
        rows.push(['Measures', `<b>A${p}</b> against <b>${n < 0 ? 'GND' : 'A' + n}</b>, up to <b class="num">${d.range} V</b>, ${d.single ? 'one conversion at a time' : `<b class="num">${d.rate}</b> conversions a second`}`]);
        rows.push(['Last result', `<b class="num">${counts}</b> <span class="dim">of 32767, which is ${((counts * d.range) / 32768).toFixed(4)} V</span>`]);
      }
      break;
    }
    case 'max7219': {
      rows.push(['Power', state(!!s.powered, 'ok', 'needs 5 V')]);
      if (s.powered) {
        const lit = s.test ? 64 : s.shut ? 0 : PG.parts.MATRIX.lit(s);
        rows.push(['Display', s.test ? '<span class="chip warn">display test</span> <span class="dim">all LEDs on at full brightness</span>'
          : s.shut ? '<span class="dim">asleep: the chip waits for shutdown(0, false)</span>'
            : `<b class="num">${lit}</b> of 64 LEDs lit, brightness <b class="num">${s.bright}</b> <span class="dim">of 15</span>`]);
        if (!s.shut && s.limit < 7) rows.push(['Rows driven', `<b class="num">${s.limit + 1}</b> <span class="dim">of 8: the scan limit</span>`]);
        rows.push(['Supply current', `<b class="num">${formatAmps(s.amps || 0)}</b>`]);
        rows.push(['Taken in', `<b class="num">${s.words || 0}</b> <span class="dim">times 16 bits at a rising CS</span>`]);
      }
      break;
    }
    case 'irrecv': {
      rows.push(['Power', state(!!s.powered, 'ok', 'off')]);
      const f = s.last, hex = (v) => '0x' + v.toString(16).toUpperCase().padStart(2, '0');
      const key = f && !f.unknown ? PG.parts.IR.keys.find((k) => k.cmd === f.command) : null;
      rows.push(['Last seen', !f ? '<span class="dim">nothing yet: press a key on an IR remote control</span>'
        : f.unknown ? `<span class="dim">a code that fits no protocol,</span> <b class="num">${f.marks}</b> <span class="dim">marks and spaces</span>`
        : `<b>${esc(PG.sensors.irCode.PROTOCOLS[f.protocol].name)}</b><span class="dim">, address</span> <b class="num">${hex(f.address)}</b><span class="dim">, command</span> <b class="num">${hex(f.command)}</b>${key ? ` <span class="dim">(${esc(key.label)} on the remote)</span>` : ''}${f.repeat ? ' <span class="dim">held down</span>' : ''}`]);
      if (s.count) rows.push(['Frames', `<b class="num">${s.count}</b>`]);
      break;
    }
    case 'irremote': {
      const key = s.key >= 0 ? PG.parts.IR.keys[s.key] : null;
      const kind = PG.parts.IR.remotes[part.props.protocol] ? part.props.protocol : 'nec';
      const proto = PG.sensors.irCode.PROTOCOLS[kind];
      rows.push(['Key', key ? `<b>${esc(key.label)}</b> <span class="dim">command</span> <b class="num">0x${key.cmd.toString(16).toUpperCase().padStart(2, '0')}</b>` : '<span class="dim">none pressed</span>']);
      rows.push(['Sends', `<b>${esc(proto.name)}</b><span class="dim">, address</span> <b class="num">0x${PG.parts.IR.remotes[kind].address.toString(16).toUpperCase().padStart(2, '0')}</b><span class="dim">, at ${proto.khz} kHz, again every ${Math.round(proto.period / 1000)} ms while a key is held</span>`]);
      if (s.sent) rows.push(['Frames sent', `<b class="num">${s.sent}</b>`]);
      break;
    }
    case 'rc522': {
      rows.push(['Power', s.fried ? '<span class="chip err">destroyed by more than 3.6 V</span>' : state(!!s.powered, 'ok', 'needs 3.3 V')]);
      rows.push(['MFRC522 library', s.lib && !s.why ? '<span class="chip ok">talking to it</span>' : s.lib ? `<span class="chip warn">no answer</span> <span class="dim">${esc(s.why)}</span>` : '<span class="dim">not started: PCD_Init() has not run</span>']);
      const on = part.props.present === true || s.held;
      const tag = PG.sensors.tagOf(part, s);
      rows.push(['Tag', `${part.props.tag === 'fob' ? 'Blue key fob' : 'White card'}, ${on ? '<b>on the reader</b>' : '<span class="dim">not on the reader: hold the mouse down on the antenna, or tick the box</span>'}`]);
      rows.push(['Its number', `<b class="num">${tag.uidText()}</b> <span class="dim">MIFARE Classic 1K</span>`]);
      if (s.reads) rows.push(['Read', `<b class="num">${s.reads}</b> <span class="dim">times</span>`]);
      if (tag.writes) {
        const dead = [];
        for (let sector = 0; sector < 16; sector++) if (!tag.bits(sector * 4 + 3).ok) dead.push(sector);
        rows.push(['Written to', `<span class="dim">by a sketch, and saved with the bench.</span> <button class="link" data-tag-reset title="A blank tag with the same number: every block empty, both keys FF FF FF FF FF FF">Reset the tag</button>`]);
        if (dead.length) rows.push(['Locked', `<span class="chip warn">sector ${dead.join(', ')}</span> <span class="dim">its access bits are not valid</span>`]);
      }
      break;
    }
    case 'l298n': {
      rows.push(['Power', s.burned ? '<span class="chip err">burned out</span>' : state(!!s.powered, 'ok', (s.vs || 0) < 4.5 ? 'needs 5 V or more at +12V' : 'needs 5 V at +5V')]);
      rows.push(['Motor supply', `<b class="num">${formatVolts(s.vs || 0)}</b> <span class="dim">the chip keeps about 2 V of it</span>`]);
      rows.push(['+5V', `<b class="num">${formatVolts(s.v5 || 0)}</b>`]);
      const pct = (x) => `${Math.round(x * 100)} %`;
      for (const ch of [0, 1]) {
        const a = s.in[ch * 2], b = s.in[ch * 2 + 1], en = s.en[ch];
        const what = !s.powered ? '<span class="dim">off</span>'
          : en <= 0 ? '<span class="dim">off: its enable pin is not HIGH</span>'
            : Math.abs(a - b) < 0.01 ? `<span class="dim">braking: both inputs ${a > 0.5 ? 'HIGH' : 'LOW'}</span>`
              : `<b>${a > b ? 'forwards' : 'backwards'}</b>${en < 0.995 || Math.abs(a - b) < 0.995 ? ` at <b class="num">${pct(en * Math.abs(a - b))}</b>` : ''}, <b class="num">${formatAmps(Math.abs(s.cur[ch * 2] || 0))}</b>`;
        rows.push([`Motor ${ch ? 'B' : 'A'}`, what]);
      }
      temp();
      break;
    }
    case 'ds18b20': {
      rows.push(['Power', s.fried ? '<span class="chip err">destroyed: it was in backwards</span>' : state(!!s.powered, 'ok', 'off')]);
      rows.push(['Around it', `<b class="num">${Number(part.props.temperature).toFixed(1)} °C</b>`]);
      const d = s.dev;
      if (d) {
        rows.push(['Address', `<b class="num">${Array.from(d.rom, (b) => b.toString(16).toUpperCase().padStart(2, '0')).join(' ')}</b>`]);
        if (s.powered) rows.push(['Last measurement', `<b class="num">${((d.raw << 16 >> 16) / 16).toFixed(d.bits - 8)} °C</b> <span class="dim">at ${d.bits} bits${d.raw === 85 * 16 ? '; 85 °C is what the chip holds before its first one' : ''}</span>`]);
      }
      const dq = (s.dq || [])[0];
      rows.push(['Data line', dq ? `<b>${esc(dq.name)}</b>` : '<span class="dim">no GPIO connected</span>']);
      break;
    }
    case 'sdcard': {
      rows.push(['Power', state(!!s.powered, 'ok', 'off')]);
      rows.push(['Card', part.props.card === false ? '<span class="chip">none in the slot</span>' : `<b>${Number(part.props.size) || 8} GB</b>`]);
      rows.push(['SD library', s.sd && !s.why ? (s.sd.mounted ? `<span class="chip ok">card found</span> <span class="dim">CS GPIO${s.sd.cs}</span>` : '<span class="chip">SD.begin() has not found it</span>') : s.sd ? `<span class="chip warn">no answer</span> <span class="dim">${esc(s.why)}</span>` : '<span class="dim">no SD.begin() with its CS pin</span>']);
      break;
    }
    case 'encoder':
      rows.push(['Position', `<b class="num">${s.pos || 0}</b> <span class="dim">clicks since the start, clockwise counts up</span>`]);
      rows.push(['Contacts', `CLK ${state(!!(PG.parts.ENCODER_PHASES[s.phase] || [0])[0], 'closed', 'open')} DT ${state(!!(PG.parts.ENCODER_PHASES[s.phase] || [0, 0])[1], 'closed', 'open')}`]);
      rows.push(['Button', state(!!s.pressed, 'pressed', 'released')]);
      break;
    case 'tft': {
      rows.push(['Power', state(!!s.powered, 'ok', 'needs 3.3 V')]);
      rows.push(['Backlight', s.lit ? `<b class="num">${Math.round(s.lit * 100)} %</b>` : '<span class="dim">off: LED pin is not HIGH</span>']);
      rows.push(['Display', s.tft && !s.why ? `<span class="chip ok">driven</span> <span class="dim">CS GPIO${s.tft.cs}, DC GPIO${s.tft.dc}</span>` : s.tft ? `<span class="chip warn">no picture</span> <span class="dim">${esc(s.why)}</span>` : '<span class="dim">no sketch has started it</span>']);
      rows.push(['Touch', s.touch ? `<b class="num">x ${s.touch.x}, y ${s.touch.y}</b> <span class="dim">pixels from the corner opposite the pins</span>` : '<span class="dim">not touched</span>']);
      break;
    }
    case 'joystick': {
      const dir = (v, lo, hi) => (v < -0.15 ? lo : v > 0.15 ? hi : 'middle');
      const adc = (id) => { const x = pv(id); return x && x.v !== null ? Math.max(0, Math.min(4095, Math.round((x.v / 3.3) * 4095))) : null; };
      const x = adc('VRX'), y = adc('VRY');
      rows.push(['Stick', `<b>${dir(s.jx || 0, 'left', 'right')}</b>, <b>${dir(s.jy || 0, 'away from the pins', 'towards the pins')}</b>`]);
      if (x !== null) rows.push(['analogRead() of VRx', `<b class="num">${x}</b>`]);
      if (y !== null) rows.push(['analogRead() of VRy', `<b class="num">${y}</b>`]);
      rows.push(['Button', state(!!s.pressed, 'pressed', 'released')]);
      break;
    }
    case 'npn':
    case 'pnp': {
      rows.push(['Base current', `<b class="num">${formatAmps(s.ib || 0)}</b>`]);
      rows.push(['Collector current', `<b class="num">${formatAmps(s.ic || 0)}</b>${s.icPeak > (s.ic || 0) * 1.05 + 1e-5 ? ` average, ${formatAmps(s.icPeak)} peak` : ''}`]);
      if (!s.burned && s.mode !== 'off') rows.push(['Collector to emitter', `<b class="num">${formatVolts(Math.abs(s.vce || 0))}</b> <span class="dim">while on</span>`]);
      temp();
      const chips = { off: '<span class="chip">off</span>', active: '<span class="chip warn">partly on</span>', saturated: '<span class="chip ok">fully on</span>', idle: '<span class="chip">base driven, nothing to switch</span>' };
      rows.push(['State', s.burned ? '<span class="chip err">burned out</span>' : chips[s.mode] || chips.off]);
      break;
    }
    case 'nmos': {
      rows.push(['Gate to source', `<b class="num">${formatVolts(s.vgs || 0)}</b> <span class="dim">switches fully from about 2.5 V</span>`]);
      rows.push(['Drain current', `<b class="num">${formatAmps(s.id || 0)}</b>${s.idPeak > (s.id || 0) * 1.05 + 1e-5 ? ` average, ${formatAmps(s.idPeak)} peak` : ''}`]);
      if (!s.burned && s.id > 1e-5) rows.push(['Drain to source', `<b class="num">${formatVolts(Math.abs(s.vds || 0))}</b> <span class="dim">while on</span>`]);
      temp();
      rows.push(['State', s.burned ? '<span class="chip err">burned out</span>' : s.back > 0.001 ? '<span class="chip warn">conducts backwards</span>' : s.partial ? '<span class="chip warn">partly on</span>' : s.id > 1e-5 ? '<span class="chip ok">on</span>' : '<span class="chip">off</span>']);
      break;
    }
    case 'diode':
      rows.push(['Current', `<b class="num">${formatAmps(s.i || 0)}</b>${s.peak > (s.i || 0) * 1.05 + 1e-5 ? ` average, ${formatAmps(s.peak)} peak` : ''} <span class="dim">rated for 1 A</span>`]);
      temp();
      rows.push(['State', s.burned ? '<span class="chip err">burned out</span>' : s.i > 1e-6 ? '<span class="chip ok">conducts</span>' : s.blocking ? '<span class="chip">blocks</span>' : '<span class="chip">idle</span>']);
      break;
    case 'motor': {
      const rpm = Math.round(Math.abs(s.rpm || 0) / 10) * 10;
      rows.push(['Speed', `<b class="num">${rpm} rpm</b>${rpm ? ` <span class="dim">${s.rpm > 0 ? 'clockwise' : 'anticlockwise'}</span>` : ''}`]);
      rows.push(['Voltage across', `<b class="num">${formatVolts(Math.abs(s.v || 0))}</b>`]);
      rows.push(['Current', `<b class="num">${formatAmps(Math.abs(s.i || 0))}</b>`]);
      rows.push(['Load on the shaft', `<b class="num">${part.props.load} %</b>`]);
      if (s.stalled) rows.push(['State', '<span class="chip warn">stalled</span>']);
      break;
    }
    case 'relay':
      rows.push(['Power', state(!!s.powered, 'ok', 'needs 5 V')]);
      rows.push(['Coil', state(!!s.on, 'on', 'off')]);
      rows.push(['COM connects to', `<b>${s.on ? 'NO' : 'NC'}</b>`]);
      rows.push(['Switched', `<b class="num">${s.clicks || 0}</b> times`]);
      break;
    case 'battery':
      rows.push(['Voltage at the poles', `<b class="num">${formatVolts((drop('P', 'N')) || 0)}</b> <span class="dim">${part.props.volts} V without a load</span>`]);
      rows.push(['Current', `<b class="num">${formatAmps(Math.abs(s.i || 0))}</b>${s.i < -1e-4 ? ' <span class="chip warn">flowing in</span>' : ''}`]);
      break;
    case 'nrf24': {
      const q = s.radio;
      rows.push(['Power', s.fried ? '<span class="chip err">destroyed by more than 3.6 V</span>' : state(!!s.powered, 'ok', 'needs 3.3 V')]);
      const first = (list) => (list && list[0] ? `GPIO${list[0].gpio}` : '<span class="dim">open</span>');
      rows.push(['SPI', `SCK ${first(s.sck)}, MOSI ${first(s.mosi)}, MISO ${first(s.miso)}`]);
      rows.push(['CE, CSN', `${first(s.ce)}, ${first(s.csn)}`]);
      if (!q) { rows.push(['Radio', '<span class="dim">no RF24 object in a sketch has begun on this CSN pin</span>']); break; }
      const d = q.dev;
      rows.push(['Mode', !d.up ? '<span class="chip">powered down</span>' : d.listening ? '<span class="chip ok">listening</span>' : '<span class="chip">standby, ready to send</span>']);
      rows.push(['Channel', `<b class="num">${d.channel}</b> <span class="dim">${d.mhz} MHz, ${d.spec.name}</span>`]);
      rows.push(['Power', `<b class="num">${d.dbm} dBm</b> <span class="dim">RF24_PA_${PG.nrf24.PA_NAME[d.pa]}</span>`]);
      rows.push(['Packets', `<b class="num">${q.sent}</b> sent, <b class="num">${q.lost}</b> without an answer, <b class="num">${q.got}</b> received, <b class="num">${d.count.retries}</b> repeated`]);
      if (d.rx.length) rows.push(['Waiting to be read', `<b class="num">${d.rx.length}</b> of 3`]);
      // the other modules, as this one hears them
      const me = sim.radios().find((r) => r.sys === 'nrf24' && r.id === part.id);
      const others = me ? me.hears.filter((h) => h.sys === 'nrf24') : [];
      if (others.length) {
        rows.push(['Hears', others.map((h) => `${esc(h.label)} <span class="num">${PG.radio.metresText(h.metres)}</span> away at <b class="num">${Math.round(h.dbm)} dBm</b>`
          + (h.dbm < me.need ? ` <span class="chip warn">below the ${me.need} dBm of ${esc(me.rate)}</span>` : '')).join('<br>')]);
      }
      break;
    }
    case 'gps': {
      rows.push(['Power', state(!!s.powered, 'ok', 'off')]);
      if (!s.powered) break;
      rows.push(['Fix', s.has ? '<span class="chip ok">has a fix</span> <span class="dim">8 satellites</span>'
        : part.props.fix === false ? '<span class="chip warn">none</span> <span class="dim">no sky in view</span>' : '<span class="chip">searching</span> <span class="dim">a few seconds after power-up</span>']);
      if (s.has) rows.push(['Position', `<b class="num">${esc(DEFS.gps.where(part, s))}</b>, <b class="num">${Math.round(part.props.altitude)} m</b>${Number(part.props.speed) > 0 ? ` <span class="dim">moving at ${Number(part.props.speed)} km/h, heading ${Number(part.props.course)}°</span>` : ''}`]);
      if (s.had && s.utc) rows.push(['Time', `<b class="num">${esc(PG.sensors.clockText(s.utc))}</b> <span class="dim">UTC</span>`]);
      const to = (s.tx || []).filter((r) => r.rt);
      const ports = to.flatMap((r) => r.rt.uarts.filter((u) => u.begun && u.rxPin === r.gpio).map((u) => `${u.name}${u.baud === 9600 ? '' : ` at ${u.baud} baud, which is the wrong speed`}`));
      rows.push(['TX', to.length ? `<b class="num">9600</b> baud to ${esc(to.map((r) => r.name).join(', '))} <span class="dim">${ports.length ? 'read by ' + esc(ports.join(', ')) : 'no serial port reads there'}</span>` : '<span class="dim">not wired to a GPIO</span>']);
      if (s.line) rows.push(['Last sent', `<code>${esc(s.line)}</code>`]);
      break;
    }
    case 'meter': {
      const r = DEFS.meter.reading(part, s);
      const mode = part.props.mode;
      rows.push(['Reading', `<b class="num">${esc(r.text)} ${esc(r.unit)}</b>${r.note ? ` <span class="chip ok">${esc(r.note)}</span>` : ''}`]);
      if (!s.on) { rows.push(['Display', '<span class="dim">dashes: the bench is stopped, and nothing on it has power</span>']); break; }
      if (mode === 'volts') {
        if (s.hi - s.lo > 0.01) rows.push(['Swings', `<b class="num">${formatVolts(s.lo)}</b> to <b class="num">${formatVolts(s.hi)}</b> <span class="dim">a PWM pin switches it; the display shows the average</span>`]);
        rows.push(['Between the probes', '<b class="num">10 MΩ</b> <span class="dim">it takes next to no current</span>']);
      } else if (mode === 'amps') {
        if (Math.abs(s.ipeak || 0) - Math.abs(s.i || 0) > 1e-5) rows.push(['Peak', `<b class="num">${formatAmps(Math.abs(s.ipeak))}</b> <span class="dim">a PWM pin switches it; the display shows the average</span>`]);
        rows.push(['Between the probes', '<b class="num">0.1 Ω</b> <span class="dim">the current runs through the meter</span>']);
      } else {
        rows.push(['Test current', `<b class="num">${formatAmps(Math.abs(s.itest || 0))}</b> <span class="dim">from 1 V behind 1 kΩ</span>`]);
      }
      break;
    }
    case 'router': {
      const r = sim.routers.get(part.id);
      if (!r || !r.cfg) break;
      const on = r.bands();
      rows.push(['Network', on.length ? `<b>${esc(r.cfg.ssid)}</b> <span class="dim">${r.cfg.pass ? 'WPA2' : 'open'}</span>` : '<span class="chip">off the air</span>']);
      for (const b of on) rows.push([b === 5 ? '5 GHz' : '2.4 GHz', `channel <b class="num">${r.radios[b].ch}</b>, <span class="num">${r.radios[b].dbm} dBm</span>, <span class="dim num">${esc(r.aps[b].mac)}</span>`]);
      rows.push(['Address', `<b class="num">${esc(r.ip)}</b> <span class="dim">hands out ${esc(r.ip.replace(/\d+$/, '100'))} and up</span>`]);
      const who = (mac) => { const c = sim.chipList.find((x) => x.netDev && x.netDev.sta.mac === mac); return c ? esc(c.label) : `<span class="num">${esc(mac)}</span>`; };
      const st = r.stations();
      rows.push(['Stations', st.length ? st.map((x) => `${who(x.mac)} <span class="num">${esc((r.server.leases.get(x.mac) || {}).ip || '')}</span> <span class="dim num">${Math.round((r.radios[x.band].peers.get(x.mac) || {}).rssi || 0)} dBm, ${x.band === 5 ? '5' : '2.4'} GHz</span>`).join('<br>') : '<span class="dim">none</span>']);
      rows.push(['Frames', `<b class="num">${r.radios[2].count.tx + r.radios[5].count.tx}</b> sent, <b class="num">${r.radios[2].count.rx + r.radios[5].count.rx}</b> received, <b class="num">${r.radios[2].count.retries + r.radios[5].count.retries}</b> repeated`]);
      rows.push(['Uplink', r.online
        ? `<span class="chip ok">on</span> <span class="dim">outside it is</span> <span class="num">${esc(r.wanIp)}</span><span class="dim">, about ${Math.round((2 * r.wanLag + 1500) / 1000)} ms to the servers and back;</span> <b class="num">${r.passed.out}</b> packet${r.passed.out === 1 ? '' : 's'} out, <b class="num">${r.passed.in}</b> in`
        : '<span class="chip">off</span> <span class="dim">the time server and the MQTT broker are out of reach</span>']);
      break;
    }
    default:
  }
  return rows;
}

// What the WiFi chip of a board is doing, as rows of the Inspect table.
function wifiRows(sim, chip) {
  const w = sim.wifiState(chip);
  if (!w) return '';
  const dbm = (x) => (x === null || x === undefined ? '' : `<span class="num">${Math.round(x)} dBm</span>`);
  const rows = [];
  rows.push(['Radio', `${['off', 'station', 'access point', 'station and access point'][w.mode]}, ${w.band === 5 ? '5 GHz' : '2.4 GHz'} channel <b class="num">${w.channel}</b>, <span class="num">${w.power} dBm</span>`]);
  if (w.sta) {
    const s = w.sta;
    const why = { none: 'no access point with that name answers', failed: 'the password was refused', lost: 'the access point fell silent', down: 'disconnected', idle: 'not joined', joining: 'looking for the network' }[s.status] || s.status;
    rows.push(['Station', s.state === 'run'
      ? `<b>${esc(s.ssid)}</b> ${dbm(s.rssi)}${s.ip ? `<br><b class="num">${esc(s.ip)}</b> <span class="dim">gateway ${esc(s.gw)}</span>` : '<br><span class="dim">asking for an address…</span>'}`
      : s.state === 'idle' ? `<span class="chip${s.status === 'failed' || s.status === 'none' ? ' warn' : ''}">${why}</span>${s.ssid ? ` <span class="dim">${esc(s.ssid)}</span>` : ''}`
        : `<span class="chip">${{ scan: 'scanning', auth: 'authenticating', assoc: 'associating', key: 'proving the password' }[s.state] || s.state}</span> <span class="dim">${esc(s.ssid)}</span>`]);
  }
  if (w.ap) {
    const who = (mac) => { const c = sim.chipList.find((x) => x.netDev && x.netDev.sta.mac === mac); return c ? esc(c.label) : mac.startsWith(sim.laptop.mac.slice(0, 11)) ? 'this computer' : `<span class="num">${esc(mac)}</span>`; };
    rows.push(['Access point', `<b>${esc(w.ap.ssid)}</b> <span class="dim">${w.ap.secure ? 'WPA2' : 'open'}</span>, <b class="num">${esc(w.ap.ip)}</b>`]);
    rows.push(['Its stations', w.ap.stations.length ? w.ap.stations.map((x) => `${who(x.mac)} <span class="num">${esc(x.ip)}</span> ${dbm(x.rssi)}`).join('<br>') : '<span class="dim">none</span>']);
  }
  if (w.now) rows.push(['ESP-NOW', `<b class="num">${w.now.peers}</b> peer${w.now.peers === 1 ? '' : 's'}, <b class="num">${w.now.sent}</b> delivered, <b class="num">${w.now.failed}</b> without an answer, <b class="num">${w.now.got}</b> received`]);
  const clk = chip.rt && chip.rt.clk;
  if (clk && (clk.sntp.on || chip.sysTime)) {
    const ms = PG.timelib.clockMs(chip.rt), sn = clk.sntp;
    rows.push(['Clock', ms > 1e12
      ? `<b class="num">${esc(new Date(ms).toISOString().slice(0, 19).replace('T', ' '))}</b> <span class="dim">UTC${sn.count ? `, set ${sn.count} time${sn.count === 1 ? '' : 's'} by ${esc(sn.servers[0] || 'a time server')}` : ''}; time zone</span> <span class="num">${esc(clk.tz.text)}</span>`
      : `<span class="chip">not set</span> <span class="dim">${sn.on ? `waiting for ${esc(sn.servers[0])}` : 'no time server named'}</span>`]);
  }
  rows.push(['MAC address', `<span class="num">${esc(w.mac)}</span>`]);
  rows.push(['Frames', `<b class="num">${w.frames.tx}</b> sent, <b class="num">${w.frames.rx}</b> received, <b class="num">${w.frames.retries}</b> repeated, <b class="num">${w.frames.failed}</b> given up`]);
  return rows.map(([k, v]) => `<tr><th>${k}</th><td>${v}</td></tr>`).join('');
}

// The tasks of a sketch that has made some with xTaskCreate(), loop() among them.
function taskRows(rt) {
  const tasks = PG.rtos.list(rt);
  if (!tasks.length) return '';
  return `<tr><th>Tasks</th><td>${tasks.map((t) => `${esc(t.name)}: priority <span class="num">${t.prio}</span>, ${t.core === 'any' ? 'any core' : `core <span class="num">${t.core}</span>`}, ${t.state}`).join('<br>')}</td></tr>`;
}

function renderInspectLive(part, sim) {
  const def = DEFS[part.type];
  const running = sim.state !== 'stopped';
  if (part.type === 'breadboard') return running ? '<p class="dim">Hover over a hole to read the voltage on its strip.</p>' : '';
  if (!running) return '<p class="dim">Press Compile to see live voltages and currents here.</p>';
  if (isBoardPart(part)) {
    const b = def.board;
    const chip = sim.chip(part.id);
    if (!chip || !chip.rt) return '<p class="dim">This board came onto the bench while the others were running, so it has no sketch yet. Press Compile to start them all together.</p>';
    const rt = chip.rt;
    const t = rt.t / 1e6;
    const asleep = chip.state === 'sleeping' && chip.sleep;
    const flash = chip.flashEntries();
    const ports = rt.uarts.filter((u) => u.port && u.begun);
    const show = (v) => esc(typeof v === 'string' ? `"${v.length > 24 ? v.slice(0, 24) + '…' : v}"` : String(v));
    return `<table class="kv"><tbody>
      <tr><th>State</th><td><b>${asleep ? 'deep sleep' : chip.state}</b></td></tr>
      ${asleep
    ? `<tr><th>Asleep for</th><td><b class="num">${(chip.sleep.slept / 1e6).toFixed(1)} s</b> simulated</td></tr>`
    : `<tr><th>Running for</th><td><b class="num">${t.toFixed(1)} s</b> simulated</td></tr>`}
      <tr><th>3V3 pin</th><td>${volts(sim.pinVoltage(part, '3V3'))}</td></tr>
      <tr><th>${esc(b.vinLabel)} pin</th><td>${volts(sim.pinVoltage(part, 'VIN'))}</td></tr>
      ${ports.map((u) => `<tr><th>${u.name}</th><td><span class="num">${u.baud}</span> baud, RX ${u.rxPin < 0 ? 'none' : 'GPIO' + u.rxPin}, TX ${u.txPin < 0 ? 'none' : 'GPIO' + u.txPin}${u.rx.length ? `, <span class="num">${u.rx.length}</span> waiting` : ''}</td></tr>`).join('')}
      ${wifiRows(sim, chip)}
      ${taskRows(rt)}
      ${flash.length ? `<tr><th>Flash</th><td>${flash.slice(0, 8).map((e) => `<span class="num">${esc(e.group)}/${esc(e.key)} = ${show(e.value)}</span>`).join('<br>')}${flash.length > 8 ? `<br>and ${flash.length - 8} more` : ''}</td></tr>` : ''}
    </tbody></table><p class="dim">The Pins tab below the bench lists every GPIO of the board that is picked above the editor, with its mode and voltage.</p>`;
  }
  const s = sim.simOf(part);
  let html = '<table class="kv"><tbody>';
  for (const [k, v] of readout(part, s, sim)) html += `<tr><th>${k}</th><td>${v}</td></tr>`;
  for (const pin of def.pins) html += `<tr><th>${esc(pin.label || pin.id)}</th><td>${volts(sim.pinVoltage(part, pin.id), pin.quiet)}</td></tr>`;
  return html + '</tbody></table>';
}

// Description of a single pin: ESP32 header pin, breadboard hole or part lead.
function pinInfo(part, pinId) {
  const def = DEFS[part.type];
  if (isBoardPart(part)) {
    const b = def.board;
    const h = b.PIN_BY_ID[pinId];
    if (!h) return { title: pinId, text: '' };
    if (h.kind !== 'gpio') { const p = BRD.powerPinInfo(h.kind, b); return { title: p.title, text: p.text, kind: h.kind }; }
    const g = b.GPIO[h.gpio] || {};
    return { title: gpioTitle(h), text: g.note || '', caps: BRD.gpioCaps(h.gpio, b), gpio: h.gpio, rating: g.rating, adc: !!g.adc };
  }
  if (def.isBoard) return describeHole(pinId);
  const pin = pinById(part, pinId);
  return { title: `${def.name}: ${pin ? pin.label || pin.id : pinId}`, text: pin ? pin.desc || '' : '' };
}

// "D4 · GPIO4" where the board prints a name of its own, plain "GPIO4" where it prints the number.
const gpioTitle = (h) => (/^(IO)?\d+$/.test(h.label) ? `GPIO${h.gpio}` : `${h.label} · GPIO${h.gpio}`);

const RATING = {
  best: ['ok', 'Safe for anything'],
  ok: ['', 'Fine, with a caveat'],
  care: ['warn', 'Use with care'],
  input: ['info', 'Input only'],
};

function renderInspectPin(part, pinId, label) {
  const info = pinInfo(part, pinId);
  let html = `
    <div class="pane-head">
      <p class="eyebrow">${esc(label || DEFS[part.type].name)} · pin</p>
      <h2>${esc(info.title)}</h2>
      ${info.rating ? `<p><span class="chip ${RATING[info.rating][0]}">${RATING[info.rating][1]}</span></p>` : ''}
      <p>${esc(info.text)}</p>
      ${info.caps && info.caps.length ? `<p class="chips">${info.caps.map((c) => `<span class="chip cap-${c.k}">${esc(c.t)}</span>`).join('')}</p>` : ''}
    </div>
    <div id="inspect-live" class="live"></div>
    <p class="dim">A wire is started from this pin. Click another pin to connect it, click the empty bench to place a bend, or press <kbd>Esc</kbd> to cancel.</p>`;
  if (info.gpio !== undefined) {
    html += `<h4>In a sketch</h4>${codeBlock(`pinMode(${info.gpio}, OUTPUT);\ndigitalWrite(${info.gpio}, HIGH);\n\npinMode(${info.gpio}, INPUT_PULLUP);\nint state = digitalRead(${info.gpio});${info.adc ? `\n\nint raw = analogRead(${info.gpio});   // 0 ... 4095` : ''}`)}`;
  }
  return html;
}

function renderPinLive(part, pinId, sim) {
  if (sim.state === 'stopped') return '<p class="dim">Press Compile to see the live voltage here.</p>';
  let html = `<table class="kv"><tbody><tr><th>Voltage</th><td>${volts(sim.pinVoltage(part, pinId))}</td></tr>`;
  if (isBoardPart(part)) {
    const h = DEFS[part.type].board.PIN_BY_ID[pinId];
    if (h && h.kind === 'gpio') {
      const g = sim.gpioState(sim.chip(part.id), h.gpio);
      if (g) html += `<tr><th>Mode</th><td><b>${esc(g.mode)}</b>${g.isr ? ' <span class="chip info">interrupt</span>' : ''}</td></tr>`;
    }
  }
  return html + '</tbody></table>';
}

function renderInspectWire(wire, a, b) {
  return `
    <div class="pane-head">
      <p class="eyebrow">Jumper wire</p>
      <h2>${esc(a)} to ${esc(b)}</h2>
      <p>A wire joins two points so they share the same voltage. Its colour is only a label for you; the convention is red for supply, black for ground.</p>
    </div>
    <div id="inspect-live" class="live"></div>
    <h4>Editing this wire</h4>
    <ul>
      <li>Drag a round end handle to plug that end into a different pin. On the 3D bench the plug itself can be dragged as well.</li>
      <li>Drag a filled handle, or the wire itself, to move a bend. A straight wire gets its first bend that way.</li>
      <li>Drag a small plus handle to add another bend. A wire holds three at most.</li>
      <li>Double-click a bend to remove it, or drop it onto its neighbour or back in line.</li>
      <li>Pick a colour or straighten the wire in the bar above the bench.</li>
      <li>Press <kbd>Delete</kbd> to remove it.</li>
    </ul>`;
}

function renderWireLive(wire, sim, pv) {
  if (sim.state === 'stopped') return '<p class="dim">Press Compile to see the current through this wire.</p>';
  const cur = sim.wireCurrent.get(wire.id);
  const amps = cur ? Math.abs(cur.avg) : 0;
  return `<table class="kv"><tbody>
    <tr><th>Current</th><td><b class="num">${formatAmps(amps)}</b>${cur && Math.abs(cur.peak) > amps * 1.05 + 1e-5 ? ` average, ${formatAmps(Math.abs(cur.peak))} peak` : ''}</td></tr>
    <tr><th>Voltage</th><td>${volts(pv)}</td></tr>
  </tbody></table>${amps < 2e-5 ? '<p class="dim">No current is flowing. Either the circuit is open somewhere, or this wire only carries a signal to an input, which draws almost nothing.</p>' : ''}`;
}

/* ------------------------------------------------------------------ */
/* Reference                                                          */
/* ------------------------------------------------------------------ */

// The pinout of the board on the bench.
function pinoutTable(b) {
  const row = (h) => {
    if (h.kind !== 'gpio') {
      const p = BRD.powerPinInfo(h.kind, b);
      return `<tr><th>${esc(h.label)}</th><td><span class="chip">${h.kind === 'gnd' ? 'Ground' : h.kind === 'en' ? 'Reset' : h.kind === 'nc' ? 'Not connected' : 'Power'}</span></td><td>${esc(p.text)}</td></tr>`;
    }
    const g = b.GPIO[h.gpio] || {};
    const caps = BRD.gpioCaps(h.gpio, b).filter((c) => !(g.rating === 'input' && c.t === 'Input only')).map((c) => `<span class="chip cap-${c.k}">${esc(c.t)}</span>`).join('');
    return `<tr><th>${esc(h.label)}<small>GPIO${h.gpio}</small></th><td><span class="chip ${RATING[g.rating] ? RATING[g.rating][0] : ''}">${RATING[g.rating] ? RATING[g.rating][1] : ''}</span>${caps}</td><td>${esc(g.note || '')}</td></tr>`;
  };
  // a ground or supply pin that comes up several times is explained once per side
  const rows = (side) => {
    const seen = new Set();
    return b.HEADER.filter((h) => h.side === side).map((h) => {
      if (h.kind === 'gpio') return row(h);
      if (seen.has(h.kind)) return `<tr><th>${esc(h.label)}</th><td><span class="chip">${h.kind === 'gnd' ? 'Ground' : h.kind === 'nc' ? 'Not connected' : 'Power'}</span></td><td class="dim">As above.</td></tr>`;
      seen.add(h.kind);
      return row(h);
    }).join('');
  };
  const names = Object.entries(b.consts).filter(([k]) => !/^(A|T)\d+$/.test(k) && k !== 'BUILTIN_LED');
  return `
    <p><b>${esc(b.name)}.</b> ${esc(b.intro)} The tables follow the board from the antenna end down to the USB socket${b.geo && b.geo.usb.length > 1 ? 's' : ''}. The pinout shown here is always that of the board whose sketch is in the editor.</p>
    <h4>Left side</h4><table class="pins"><tbody>${rows('L')}</tbody></table>
    <h4>Right side</h4><table class="pins"><tbody>${rows('R')}</tbody></table>
    <h4>Quick picks</h4>
    <ul>${b.picks.map(([k, v]) => `<li><b>${esc(k)}:</b> ${esc(v)}</li>`).join('')}</ul>
    <h4>Pin names in a sketch</h4>
    <p>These names stand for a pin number on this board: ${names.map(([k, v]) => `<code>${esc(k)}</code> = ${v}`).join(', ')}.${b.led.rgb ? ` <code>LED_BUILTIN</code> is not a real pin here: it is the number that <code>digitalWrite()</code> and <code>rgbLedWrite()</code> take for the RGB LED on GPIO${b.led.gpio}.` : ''}</p>
    <h4>The radio</h4>
    <p>${esc(b.radio.wifi)} on ${b.is5G ? '<b>2.4 GHz and 5 GHz</b>' : '2.4 GHz'}, plus ${esc(b.radio.extra)}. ${b.is5G
    ? 'This is the one board here with a dual-band radio. <code>WiFi.setBandMode()</code> chooses the band, <code>WiFi.getBand()</code> and <code>WiFi.channel()</code> say where the connection ended up, and the band setting of the WiFi router on the bench decides what the network offers.'
    : 'A network that only exists on 5 GHz is invisible to this board. Set the WiFi router on the bench to 5 GHz to see what that looks like from a sketch.'}</p>`;
}

// What firmware can use: the headers of the sdk folder with what each of them declares.
function firmwareReference() {
  const fw = PG.firmware;
  let html = '';
  let last = null;
  for (const [header, owner, names] of fw.SUPPORTED) {
    if (header !== last) { html += `${last === null ? '' : '</div>'}<div class="fw-api"><h4><code>&lt;${esc(header)}&gt;</code></h4>`; last = header; }
    html += `<p>${owner ? `<b>${esc(owner)}</b> ` : ''}${names.map((n) => `<code>${esc(n)}</code>`).join(' ')}</p>`;
  }
  return html + '</div>';
}

function apiReference() {
  const groups = new Map();
  for (const [name, f] of Object.entries(FUNCS)) {
    if (f.quiet) continue;            // a variant that the entry next to it already explains
    if (!groups.has(f.group)) groups.set(f.group, []);
    groups.get(f.group).push({ name, sig: f.sig || name + '()', doc: f.doc || '' });
  }
  let html = '<input id="api-filter" class="filter" type="search" placeholder="Filter functions, for example analog or delay" aria-label="Filter the function list">';
  html += '<div id="api-list">';
  for (const [g, items] of groups) {
    html += `<section class="api-group"><h4>${esc(g)}</h4>${items.map((i) => `<div class="api" data-api="${esc(i.name)}"><code>${esc(i.sig)}</code><p>${esc(i.doc)}</p></div>`).join('')}</section>`;
  }
  for (const [name, c] of Object.entries(CLASSES)) {
    if (c.inside) continue;           // an object inside another one: listed there
    html += `<section class="api-group"><h4>${esc(c.title || name)}</h4>`;
    html += `<div class="api lead-api" data-api="${esc(name)}"><p>${esc(c.doc || '')}</p>${c.include ? `<code>#include &lt;${esc(c.include)}&gt;</code>` : ''}${c.construct ? `<code>${esc(c.construct)}</code>` : ''}</div>`;
    const seen = new Set();
    const inner = Object.values(c.fields || {}).filter((t) => t && t.cls && CLASSES[t.cls] && CLASSES[t.cls].inside === name).map((t) => CLASSES[t.cls].methods);
    for (const methods of [c.methods, ...inner]) {
      for (const [m, d] of Object.entries(methods)) {
        const sig = d.sig || `${m}()`;
        if (seen.has(sig) || d.quiet) continue;
        seen.add(sig);
        html += `<div class="api" data-api="${esc(name)}.${esc(m)}"><code>${esc(sig)}</code><p>${esc(d.doc || '')}</p></div>`;
      }
    }
    html += '</section>';
  }
  return html + '</div><p id="api-none" class="dim" hidden>Nothing matches that filter.</p>';
}

const SHORTCUTS = [
  ['Ctrl + Enter', 'Compile the sketch and run it'],
  ['F8', 'Pause the sketch, or let a paused one run on'],
  ['F9', 'In the editor: set or remove a breakpoint on the line of the cursor'],
  ['Shift + F9', 'In the editor: give the breakpoint on the line of the cursor a condition, or a hit to wait for'],
  ['F2', 'On the name of a file above the editor: rename the file'],
  ['F10', 'While paused: run one line (step)'],
  ['F11 / Shift + F11', 'While paused: step into a function, or run until it returns'],
  ['R', 'Rotate the selected parts by 90°'],
  ['Delete', 'Remove the selected parts or wire'],
  ['Ctrl + D', 'Duplicate the selected parts'],
  ['Ctrl + Z / Ctrl + Shift + Z', 'Undo and redo changes on the bench'],
  ['Arrow keys', 'Nudge the selected parts by one grid step'],
  ['Esc', 'Cancel the wire being drawn, or clear the selection'],
  ['F', 'Fit the whole circuit into view'],
  ['V', 'Switch between the 3D bench and the flat drawing'],
  ['Wheel button + drag', 'On a part: turn it on the bench. On the empty bench: turn the 3D view, or pan the flat drawing'],
  ['Alt + drag', 'The same as the wheel button, for a trackpad'],
  ['Right button + drag', 'Turn the view around the bench'],
  ['+ and −', 'Zoom in and out'],
  ['Shift + click', 'Add a part to the selection'],
  ['Shift + drag', 'Select several parts with a box'],
  ['Tab / Shift + Tab', 'In the editor: indent or outdent'],
  ['Ctrl + /', 'In the editor: comment or uncomment lines'],
  ['Ctrl + F', 'In the editor: find a word in the file that is open. Enter and F3 go to the next match, Shift with either to the one before. All files and All boards in the bar look through every file of the sketch, or the sketches of all boards'],
  ['Ctrl + H', 'In the editor: find and replace (Cmd + Alt + F on a Mac)'],
  ['F1', 'In the editor: what the name at the cursor is. F1 once more opens its entry in this tab'],
  ['Shift + Alt + F', 'In the editor: tidy the indentation and the spaces of the file, or of the selected lines'],
  ['Shift twice', 'Search parts, examples, the functions of this tab and things the page can do'],
];

// board: the one whose pinout the page opens with
function renderReference(board = BRD.BOARDS[BRD.DEFAULT]) {
  return `
    <div class="pane-head">
      <h2>Reference</h2>
      <p>Pin functions, every Arduino call the simulator understands, the electronics you need for these circuits, and an honest list of what is simulated and what is not.</p>
    </div>

    <details class="ref" open>
      <summary>Electronics in five minutes</summary>
      <div class="ref-body">
        <h4>Voltage, current, resistance</h4>
        <p><b>Voltage</b> (volts, V) is the push that drives electricity, measured between two points. <b>Current</b> (amperes, A) is how much flows. <b>Resistance</b> (ohms, Ω) is how hard a part makes it for current to flow. Ohm’s law connects them:</p>
        <p class="formula">V = I × R &nbsp;&nbsp; I = V ÷ R &nbsp;&nbsp; R = V ÷ I</p>
        <p>The ESP32 works with 3.3 V. Typical currents on the bench are a few milliamps (1 mA = 0.001 A).</p>
        <h4>Circuits are loops</h4>
        <p>Current leaves a supply or an output pin, passes through parts, and must return to GND. No return path, no current. All GND points are the same point electrically.</p>
        <h4>Series resistor for an LED</h4>
        <p>Subtract the LED’s forward voltage from the supply and divide by the current you want.</p>
        <div class="calc" id="calc-led">
          <label>Supply <select data-k="vs"><option value="3.3">3.3 V (GPIO or 3V3)</option><option value="5">5 V (VIN)</option></select></label>
          <label>LED <select data-k="vf">${Object.values(LED_COLORS).map((c) => `<option value="${c.vf}">${esc(c.name)} (${c.vf} V)</option>`).join('')}</select></label>
          <label>Current <select data-k="ma"><option value="2">2 mA (dim)</option><option value="5" selected>5 mA</option><option value="10">10 mA</option><option value="20">20 mA (maximum)</option></select></label>
          <output></output>
        </div>
        <h4>Voltage divider</h4>
        <p>Two resistors in series split a voltage in proportion to their values. The output is taken where they meet. This is how a 5 V signal becomes 3.3 V, and how a resistive sensor becomes a voltage.</p>
        <p class="formula">V<sub>out</sub> = V<sub>in</sub> × R2 ÷ (R1 + R2)</p>
        <div class="calc" id="calc-div">
          <label>V in <input type="number" data-k="vin" value="5" step="0.1" min="0" max="24"> V</label>
          <label>R1 (top) <input type="number" data-k="r1" value="1000" step="100" min="1"> Ω</label>
          <label>R2 (bottom) <input type="number" data-k="r2" value="2000" step="100" min="1"> Ω</label>
          <output></output>
        </div>
        <h4>Digital and analog</h4>
        <p>A digital pin knows two states. As an output it is driven to 3.3 V (HIGH) or 0 V (LOW). As an input it reports HIGH above roughly 2.5 V and LOW below roughly 0.8 V. An analog input measures the actual voltage and returns 0 to 4095. An “analog output” on most pins is really PWM: fast switching whose average looks like a voltage to slow things such as LEDs and eyes.</p>
        <h4>Pull-up and pull-down</h4>
        <p>An input with nothing connected floats and reads noise. A resistor to 3.3 V (pull-up) or to GND (pull-down) gives it a resting level that a button can then override. INPUT_PULLUP switches on a built-in 45 kΩ pull-up.</p>
      </div>
    </details>

    <details class="ref">
      <summary>Pinout: <span id="ref-board">${esc(board.name)}</span></summary>
      <div class="ref-body" id="ref-pinout">${pinoutTable(board)}</div>
    </details>

    <details class="ref">
      <summary>Arduino functions</summary>
      <div class="ref-body">${apiReference()}</div>
    </details>

    <details class="ref">
      <summary>Supported C++</summary>
      <div class="ref-body">
        <p>Sketches are written in the Arduino flavour of C++. The simulator translates them in the browser. It covers what beginner and intermediate sketches use:</p>
        <ul>
          <li>Types: <code>int</code>, <code>long</code>, <code>unsigned</code> variants, <code>byte</code>, <code>uint8_t</code> to <code>uint32_t</code>, <code>float</code>, <code>double</code>, <code>bool</code>, <code>char</code>, <code>String</code>. Integers wrap around at their real sizes, and dividing two integers drops the remainder, as on the chip.</li>
          <li><code>const</code>, <code>static</code> and <code>volatile</code> variables, <code>#define</code> constants, <code>enum</code>.</li>
          <li>Arrays with one or two dimensions, <code>char</code> buffers with <code>strcpy</code>, <code>strlen</code> and <code>sprintf</code>, and <code>sizeof</code>.</li>
          <li>Your own functions, with prototypes, default arguments and array parameters.</li>
          <li><code>if</code>, <code>else</code>, <code>for</code> (including range-based), <code>while</code>, <code>do</code>, <code>switch</code>, <code>break</code>, <code>continue</code>, the ternary operator, and all arithmetic, comparison, logic and bit operators.</li>
          <li>Raw strings, <code>R"rawliteral( ... )rawliteral"</code>, for long texts such as a web page.</li>
          <li>Functions written in place as a callback, <code>[]() { ... }</code>, as long as they take no parameters.</li>
          <li><code>RTC_DATA_ATTR</code> on global and <code>static</code> variables.</li>
          <li><code>#include</code> lines are accepted for the bundled libraries: Wire, SPI, RF24, WiFi, WebServer, Preferences, Ticker, ESP32Servo, DHT, Adafruit_NeoPixel, LiquidCrystal_I2C, Adafruit_GFX, Adafruit_SSD1306, Adafruit_ILI9341, XPT2046_Touchscreen, Adafruit_MPU6050, Adafruit_BME280, PCF8574, Adafruit_ADS1X15, RTClib, Keypad, TM1637Display, Stepper, AccelStepper, OneWire, DallasTemperature, SD, EEPROM, LittleFS, SPIFFS, LedControl, IRremote, MFRC522, TinyGPS++, NTPClient and PubSubClient.</li>
          <li>A variable handed over by its address where a library asks for it, as in <code>radio.read(&amp;value, sizeof(value))</code>.</li>
          <li>A sketch in several files, with <code>#include "file.h"</code>, <code>#pragma once</code>, include guards and <code>extern</code>: see “Several files” below.</li>
        </ul>
        <p>Not supported: your own <code>struct</code> and <code>class</code> types, pointers and references (apart from <code>const char*</code> text, <code>&amp;Wire</code> and the library calls above), templates, <code>goto</code>, and libraries other than the ones listed. The compiler says so in plain words when it meets one of these.</p>
      </div>
    </details>

    <details class="ref">
      <summary>Several files</summary>
      <div class="ref-body">
        <p>A sketch can be more than its <code>.ino</code> file. The row of names above the editor lists its files: the <b>+</b> adds one, a double-click on the name of the open file (or F2) renames it, the × next to it removes it, and files dropped on the page are added. Every board has its own files. They are compiled the way the Arduino IDE compiles a sketch folder:</p>
        <table class="kv narrow"><tbody>
          <tr><th><code>.ino</code></th><td>All <code>.ino</code> files are joined into one, the sketch first and the others in alphabetical order. Functions can be called before the place they are written at. A variable has to be declared above the line that uses it, also across the joined files.</td></tr>
          <tr><th><code>.h</code> <code>.hpp</code></th><td>A header is read wherever <code>#include "name.h"</code> stands, once for every file that includes it. <code>#pragma once</code> on its first line, or an include guard, keeps one file from reading it twice.</td></tr>
          <tr><th><code>.cpp</code> <code>.c</code></th><td>Compiled on its own. It knows only what it declares itself or includes, needs <code>#include &lt;Arduino.h&gt;</code> for the Arduino functions, and can call a function only below its declaration. A <code>.c</code> file is C: C++ files reach its functions through <code>extern "C"</code>.</td></tr>
        </tbody></table>
        <h4>What files share</h4>
        <ul>
          <li>A function: its body in one <code>.cpp</code> file, its prototype (<code>void motorBegin(int pin);</code>) in a header that the others include. Default values of parameters go into the prototype.</li>
          <li>A variable: <code>extern int count;</code> in the header, <code>int count = 0;</code> in one <code>.cpp</code> file. That holds for objects too: <code>extern Servo arm;</code></li>
          <li><code>#define</code>, <code>const</code> values, <code>enum</code>, <code>struct</code> and <code>typedef</code> in a header are there for every file that includes it; each file gets its own copy. A <code>const char*</code> text is a variable: write <code>const char* const</code>, or use <code>extern</code>.</li>
          <li><code>static</code> in front of a global variable or a function keeps it to its file, so two files can use the same name.</li>
        </ul>
        <p>What is defined twice, declared but defined nowhere, or declared differently from its definition is reported with the files involved. Breakpoints, the Variables list and the Problems tab name the file along with the line.</p>
        <p>Not available: folders such as <code>src/</code>, libraries from outside, and anything the single-file sketch cannot do either (see “Supported C++”).</p>
      </div>
    </details>

    <details class="ref">
      <summary>Firmware (.wasm)</summary>
      <div class="ref-body">
        <p>A board runs its sketch, or a firmware file in place of it: C or C++ that was compiled to WebAssembly with the SDK in the <code>sdk</code> folder of Blinkbench. The firmware calls the same simulated Arduino core, WiFi stack and part libraries as a sketch, so the circuit, the radio and the capture of the Network tab work as they do for a sketch. Boards with sketches and boards with firmware run side by side.</p>
        <h4>Build</h4>
        <p class="formula">python3 sdk/build.py --board esp32 -o app.wasm src/*.cpp</p>
        <p>This needs Emscripten; <code>sdk/README.md</code> has the CMake preset and the Docker image that do the same. <code>--board</code> is one of <code>esp32</code>, <code>esp32s3</code>, <code>esp32c3</code>, <code>esp32c5</code>, <code>esp32c6</code>: pin names such as <code>LED_BUILTIN</code> become numbers when the file is built.</p>
        <h4>Load</h4>
        <p>Code tab, pick the board, switch it to <b>Firmware</b> and choose the <code>.wasm</code> file, or drop the file anywhere on the page. The file is kept in this browser (IndexedDB) and is not part of a shared bench.</p>
        <h4>Not available for firmware</h4>
        <ul>
          <li>Breakpoints, stepping and the Variables list. Pause and Continue work.</li>
          <li>Anything the headers below do not declare: registers, FreeRTOS tasks, ESP-IDF drivers, files. The linker refuses what is undefined; a file that still imports something unknown is reported in the Problems tab with the names.</li>
          <li>Simulated time for the firmware's own calculations. Time passes in library calls only, so a loop that calls nothing takes no time and, if it never ends, freezes the page. A build with <code>--cpu-time</code> counts an estimate of ${PG.firmware.BLOCK_CYCLES} processor cycles for every basic block of the firmware's own code and gives such loops back to the page.</li>
          <li>Raw bytes on I2C and SPI, C++ exceptions, and a crash on a NULL pointer: address 0 is ordinary memory in WebAssembly.</li>
        </ul>
        <h4>Headers and what they declare</h4>
        ${firmwareReference()}
      </div>
    </details>

    <details class="ref">
      <summary>What is simulated, and what is not</summary>
      <div class="ref-body">
        <h4>Modelled</h4>
        <ul>
          <li><b>The circuit.</b> Every time something changes, the bench is solved as a DC network: supplies, resistors, diodes, the forward voltage of each LED colour, transistors, the 30 Ω output resistance of a GPIO and its 45 kΩ pull resistors. Voltages and currents you read are the result of that calculation.</li>
          <li><b>Time.</b> The sketch runs on a simulated clock with microsecond resolution. <code>delay()</code>, <code>millis()</code>, <code>micros()</code>, <code>pulseIn()</code> and the serial baud rate all follow it, so timing does not depend on how busy the browser is. The speed control stretches or compresses that clock.</li>
          <li><b>PWM</b> as an average: brightness and current scale with the duty cycle.</li>
          <li><b>Transistors.</b> An NPN or PNP transistor is off, partly on or fully on, depending on its base current and its load; the MOSFET follows its gate voltage and has the diode from source to drain that every power MOSFET has. A battery pack has an internal resistance, so its voltage drops under load.</li>
          <li><b>The motor.</b> It speeds up and slows down over a fraction of a second, generates a voltage of its own while it turns, and draws its full current when it starts or is held. With PWM its speed follows the duty cycle. With a diode across it, or at an L298N, its winding keeps the current going through the pauses of the PWM, so it draws what the average voltage makes it draw.</li>
          <li><b>Heat.</b> LEDs, resistors, potentiometers, diodes and transistors warm up with the power they turn into heat and cool down again. One that is overloaded slightly runs hot; one that is overloaded badly glows and burns out after a few seconds. The Inspect tab shows the temperature.</li>
          <li><b>Capacitors.</b> A capacitor charges and discharges through the resistance around it, along the curve the time constant R × C gives, in the simulated time of the sketch. It keeps its charge through a reset of the board. An electrolytic one that is in backwards bursts after some seconds.</li>
          <li><b>Supply current.</b> A servo draws about 10 mA holding still and about 220 mA while it turns. A NeoPixel ring draws up to 60 mA for each LED, depending on the colours it shows.</li>
          <li><b>A supply with limits.</b> USB gives about 1 A at VIN and the regulator of the board 600 mA at 3V3. What asks for more pulls the voltage down, and below about 2.6 V the brownout detector restarts the chip. A GPIO does not stand 5 V: its protection diodes hold it near 3.9 V, and more than 20 mA through them damage the pin until the next Compile.</li>
          <li><b>Starting up.</b> The sketch begins 0.3 s after a reset, with every pin let go until then. The boot pin held LOW in that moment puts the chip into download mode, and GPIO12 held HIGH keeps a classic ESP32 from starting, as GPIO45 does on the S3.</li>
          <li><b>Contacts.</b> A push button, the slide switch and the buttons under the encoder knob and the joystick bounce for a millisecond or two when they change over. A relay takes about 8 ms to pull in and 4 ms to fall back.</li>
          <li><b>The analog input of the chip.</b> Readings jitter by a few steps. The classic ESP32 reads 0 below about 0.14 V and 4095 from about 3.15 V on, the attenuation sets the range, and <code>analogReadMilliVolts()</code> corrects the curve. Behind more than some ten kilohms the readings scatter and come out low, and the pins of ADC2 read 0 while WiFi is on. Sensors do not give the same figure twice either.</li>
          <li><b>Mistakes.</b> Missing resistors, reversed LEDs, short circuits, 5 V on a GPIO, floating inputs, under-powered modules, wrong pins for analog or touch, and common coding slips all produce an explanation in the Problems tab.</li>
          <li><b>Protocols at the level a sketch sees them:</b> I2C addresses and the displays behind them, the DHT22 reading cycle, the HC-SR04 echo timing, NeoPixel data, servo pulses.</li>
          <li><b>Radio between boards.</b> Two boards with an nRF24L01 each send each other packets. A packet arrives when the receiver is powered, wired, listening, set to the same address, channel, data rate and packet length, and near enough: the signal follows from the distance between the two modules on the bench, from <code>setPALevel()</code> and from <code>setDataRate()</code>. The acknowledgement and every repeat are transmissions of their own, so <code>write()</code> takes as long as they do. When it returns false after its repeats, the Problems tab names what differs, or the distance and the level the packets arrive at. The modules share the air with the WiFi radios: an nRF24L01 channel inside a busy WiFi channel loses packets, and the WiFi frames need more repeats.</li>
          <li><b>History.</b> Every change on a pin is recorded with its exact simulated time. The Scope tab draws it, and PWM and servo signals are drawn from their frequency and duty cycle. The Plotter tab draws the numbers a sketch prints.</li>
          <li><b>Memory that survives.</b> The flash of a board keeps the values of Preferences, what <code>EEPROM.commit()</code> wrote and the files of LittleFS or SPIFFS through every reset, through Stop and Compile, and it is saved with the bench. <code>RTC_DATA_ATTR</code> variables last through deep sleep. A board that is new on the bench, and every board of an example, starts with an erased flash.</li>
          <li><b>Deep sleep.</b> The sketch ends, the pins let go, and the timer or an RTC pin starts the board again from <code>setup()</code>.</li>
          <li><b>WiFi, frame by frame.</b> The bench is a room for radio waves. A board that calls <code>WiFi.softAP()</code> sends a beacon ten times a second; a board that calls <code>WiFi.begin()</code> scans the channels, authenticates, proves its password in a four-way handshake and asks for an address over DHCP. Every frame has a channel, a data rate, a length and a time in the air; it is acknowledged, repeated up to seven times at falling rates, or lost. Radios wait for a free channel, and two that send at once collide.</li>
          <li><b>Signal strength from distance.</b> The level one radio hears another at follows from where the two parts lie: free-space loss for the first metres, a steeper fall after that, a few dB of shadowing that changes from place to place, and a flutter from frame to frame. Drag a board away and <code>WiFi.RSSI()</code> sinks, the data rate drops, frames are repeated, and at about -95 dBm the connection breaks. The Network tab sets how many metres a centimetre of the bench stands for.</li>
          <li><b>Packets.</b> On top of the frames runs a small IP stack: ARP, DHCP, UDP and TCP with its handshake, sequence numbers, acknowledgements, window, retransmissions and orderly close. <code>WiFiUDP</code>, <code>WiFiClient</code>, <code>WiFiServer</code>, <code>WebServer</code> and <code>HTTPClient</code> sit on it, and ESP-NOW sends its messages straight as frames. The Network tab lists every frame with what it carries.</li>
          <li><b>Something behind the router.</b> A WiFi router with its uplink on passes packets for other addresses to the outside and translates the addresses on the way. Out there, under any host name, a time server answers NTP requests on UDP port 123 and an MQTT broker listens on TCP port 1883. <code>configTime()</code> and <code>getLocalTime()</code>, <code>NTPClient</code> and <code>PubSubClient</code> reach them with real packets, and so does a sketch that writes the bytes itself. The MQTT view of the Network tab lists the messages that pass the broker and can publish one.</li>
          <li><b>A web server on the board.</b> The Network tab is a browser on a computer that hangs on every router by cable and joins the network of a board over WiFi. Its requests travel as TCP packets to the running sketch, and the answer is shown as a page.</li>
          <li><b>Five boards.</b> Each has its own header, its own GPIO numbers and its own limits: which pins are analog, whether there are touch pins or a DAC, which pin names exist, and whether the LED is a plain one or an addressable RGB LED.</li>
          <li><b>Several boards on one bench.</b> Each board has a sketch, a serial monitor and a pin history of its own, and all of them share one clock and one circuit. A pin of one board that is wired to a pin of another is read there like any other voltage, interrupts included. <code>Serial1</code> and <code>Serial2</code> carry text over such a wire, from a TX pin to an RX pin. Compile and Stop act on all boards together; a board is reset on its own with its EN button.</li>
          <li><b>The WiFi bands.</b> A router sends on 2.4 GHz, on 5 GHz or on both. Only the ESP32-C5 hears 5 GHz; the other boards cannot join a network that is on 5 GHz alone, and their scan does not list it. A 5 GHz signal fades faster with distance.</li>
        </ul>
        <h4>Simplified or left out</h4>
        <ul>
          <li>Inductors, and anything that changes gradually over time apart from the charge of a capacitor, heat and the speed of the motor. A capacitor sees a PWM pin as its average voltage: the ripple a real one leaves on top is not shown. It has no leakage, and pulses that a sketch makes by hand thousands of times a frame are lumped together. The supply gives way under a load that lasts, but it has no noise and no short dips, so a capacitor across the supply changes nothing. A motor or relay coil that is switched off produces no voltage spike here; the Problems tab reminds you of the diode a real one needs.</li>
          <li>The internet. Nothing leaves this page, and what is behind the routers is small: a time server and an MQTT broker, simulated like the rest. There is no web site to fetch, no other service, and no TLS, so no <code>https</code>, no <code>WiFiClientSecure</code> and no MQTT on port 8883. The broker speaks MQTT 3.1.1 without user accounts; the time server has the clock of this computer. Scripts inside a served page are not run, and its images are left out. There is no Bluetooth, Zigbee or Thread on any board.</li>
          <li>Inside the radio. Frames are whole things with a length and a rate, not modulated bits: whether one arrives is drawn from its signal-to-noise ratio and its length. WPA2 is the real exchange of four messages with a wrong password failing where it really fails, but nothing is encrypted, and the same goes for ESP-NOW with <code>encrypt</code> set. There is no power save, no frame aggregation, no RTS/CTS, no 40 MHz channels and no roaming logic beyond "the strongest access point with that name". The room has no walls: obstacles are a smooth few dB that depend on the place, not something you can draw.</li>
          <li>Inside the IP stack. Packets carry their fields as values, not as bytes with checksums, and nothing arrives corrupted: a frame is either received whole or not at all. There is no fragmentation, no IPv6, no multicast groups and no mDNS; a router knows the boards by their DHCP host name instead. A board does not route between its station side and its access point side.</li>
          <li>Between boards: every board is powered over USB from the same computer, so all their grounds are joined even without a wire, and the Problems tab only notes a missing ground wire. Boards take turns in steps of 100 microseconds, so a pulse shorter than that can be missed by the board that listens. A serial wire carries whole characters, not bits, and the Scope shows its TX pin resting HIGH. None can be an I2C device for another. The nRF24L01 radio is simulated as whole packets, not as SPI bytes: there are no acknowledgement payloads, and its settings live in the sketch, so they are gone with a reset of the board and not with the power of the module.</li>
          <li>Waking from deep sleep by a pin on the C3, C5 and C6, which use other functions than <code>esp_sleep_enable_ext0_wakeup()</code>. The timer wake-up works on every board.</li>
          <li>The pull resistors of <code>pinMode()</code> are treated as switched off during deep sleep. Real boards differ here; an external resistor works on all of them.</li>
          <li>Burned parts are replaced when you press Compile. Real ones are not.</li>
          <li>Heat stays inside each part: parts do not warm their neighbours, and the DHT22 does not feel them. An overloaded output pin is only reported, not damaged; a pin is damaged by a voltage above its supply alone. Motors, relays and batteries do not wear out or run empty.</li>
          <li>Execution speed. A pass through a loop or a call of a function costs a quarter of a microsecond here, whatever is in it, and the functions of the core have typical times of their own. That is the right size for an ESP32, not a count of its instructions.</li>
          <li>Two cores at the same moment. The tasks of <code>xTaskCreate()</code> share the one clock of their board: the cores decide which tasks may run, and those take turns in slices of a millisecond. Stacks and the heap are not counted, so a stack that is too small does no harm here. There are no event groups, stream buffers or queue sets, no <code>esp_timer</code> and no light sleep.</li>
          <li>The debugger does not stop inside an interrupt handler or a Ticker function. The condition of a breakpoint and the entries of the watch list read values and change nothing: they take no assignments and call none of the sketch's own functions.</li>
        </ul>
        <p>Circuits that work here are wired correctly. Before powering real hardware, still double-check the supply voltage of every module and the direction of every LED.</p>
      </div>
    </details>

    <details class="ref">
      <summary>Keyboard shortcuts</summary>
      <div class="ref-body">
        <table class="kv keys"><tbody>${SHORTCUTS.map(([k, t]) => `<tr><th>${k.split(' / ').map((c) => c.split(' + ').map((x) => `<kbd>${esc(x)}</kbd>`).join('+')).join(' or ')}</th><td>${esc(t)}</td></tr>`).join('')}</tbody></table>
      </div>
    </details>`;
}

// Wires up the two calculators and the function filter after renderReference().
function bindReference(root) {
  const led = root.querySelector('#calc-led');
  const div = root.querySelector('#calc-div');
  const E12 = [100, 120, 150, 180, 220, 270, 330, 390, 470, 560, 680, 820, 1000, 1200, 1500, 1800, 2200, 2700, 3300, 4700, 10000];
  const val = (box, k) => Number(box.querySelector(`[data-k="${k}"]`).value);
  const ledCalc = () => {
    const vs = val(led, 'vs'), vf = val(led, 'vf'), ma = val(led, 'ma');
    const out = led.querySelector('output');
    if (vs - vf <= 0.05) { out.textContent = 'This LED needs more voltage than the supply offers. It will not light properly.'; return; }
    const r = (vs - vf) / (ma / 1000);
    const pick = E12.find((x) => x >= r) || E12[E12.length - 1];
    out.innerHTML = `(${vs} − ${vf}) ÷ ${ma / 1000} = <b>${Math.round(r)} Ω</b>. Use the next standard value up: <b>${formatOhms(pick)}</b>, which gives ${(((vs - vf) / pick) * 1000).toFixed(1)} mA.`;
  };
  const divCalc = () => {
    const vin = val(div, 'vin'), r1 = val(div, 'r1'), r2 = val(div, 'r2');
    const out = div.querySelector('output');
    if (!(r1 > 0) || !(r2 > 0)) { out.textContent = 'Enter two resistor values above zero.'; return; }
    const v = (vin * r2) / (r1 + r2);
    out.innerHTML = `V out = <b>${v.toFixed(2)} V</b>, with ${formatAmps(vin / (r1 + r2))} flowing through the divider.${v > 3.6 ? ' That is too high for an ESP32 pin.' : ''}`;
  };
  led.addEventListener('input', ledCalc);
  div.addEventListener('input', divCalc);
  ledCalc(); divCalc();

  const filter = root.querySelector('#api-filter');
  filter.addEventListener('input', () => {
    const q = filter.value.trim().toLowerCase();
    let any = false;
    for (const g of root.querySelectorAll('.api-group')) {
      let shown = 0;
      const title = g.querySelector('h4').textContent.toLowerCase();
      for (const a of g.querySelectorAll('.api')) {
        const hit = !q || title.includes(q) || a.textContent.toLowerCase().includes(q);
        a.hidden = !hit;
        if (hit) shown++;
      }
      g.hidden = shown === 0;
      if (shown) any = true;
    }
    root.querySelector('#api-none').hidden = any;
  });
}

PG.panels = { esc, exampleParts: partsOf, renderExamples, renderExampleItems, renderCard, renderFlash, fileSize, renderInspectEmpty, renderInspectPart, renderInspectLive, pinInfo, renderInspectPin, renderPinLive, renderInspectWire, renderWireLive, renderReference, bindReference, pinoutTable };
})(globalThis.PG = globalThis.PG || {});

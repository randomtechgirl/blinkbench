// net.js
// The Network tab. Four views of the simulated network:
//   Browser   a small browser on the computer that hangs on every router by cable and
//             joins the network of a board over WiFi. A request travels as TCP packets to
//             the sketch that listens at that address (Simulator.http), and the answer is
//             shown as a page.
//   Packets   every frame that was in the air, WiFi and nRF24L01 alike, the way a
//             packet sniffer lists them
//   Air       the radios on the bench, how far apart they are and how well they hear
//             each other
//   MQTT      the messages that pass the broker behind the routers (inet.js), its clients,
//             and a form that publishes a message by hand
// Nothing here ever touches the real network:
//  - the answer is taken apart and rebuilt from a list of harmless elements and
//    attributes, so scripts, frames, images and anything else with an address of its own
//    never reach the document;
//  - links and forms carry their targets in data attributes and are turned into new
//    simulated requests by this file.

(function (PG) {
'use strict';

const { RATES, KIND_NAME, REASON_TEXT, describe: describeFrame, isGroup } = PG.wifi;
const { describe: describePacket, toText } = PG.ip;
const { addressText } = PG.nrf24;
const { topicMatches, validFilter, payloadText } = PG.inet;
const { SCALES } = PG.sim;
const HOME = 'http://192.168.4.1/';        // the address a board gives its own network

/* ------------------------------------------------------------------ */
/* Taking a page apart                                                */
/* ------------------------------------------------------------------ */

const KEEP = new Set(('a abbr address article aside b big blockquote br button caption center cite code col colgroup dd del ' +
  'details dfn div dl dt em fieldset figcaption figure font footer form h1 h2 h3 h4 h5 h6 header hr i input ins kbd label ' +
  'legend li main mark meter nav ol optgroup option output p pre progress q s samp section select small span strike strong ' +
  'sub summary sup table tbody td textarea tfoot th thead tr tt u ul var wbr').split(' '));
// gone together with everything inside
const DROP = new Set(('script iframe frame frameset object embed applet link meta base noscript template svg math audio video ' +
  'source track canvas picture map area title head style dialog portal').split(' '));
const ATTRS = new Set(('align bgcolor border cellpadding cellspacing checked class color cols colspan dir disabled for height high ' +
  'id label lang low max maxlength min minlength multiple name open optimum pattern placeholder readonly required reversed ' +
  'rows rowspan selected size span start step title type valign value width wrap role').split(' '));
const INPUT_TYPES = new Set(('text number range checkbox radio submit button reset password hidden color date time email search ' +
  'tel url month week datetime-local').split(' '));

// A style sheet or a style attribute without anything that could fetch a file.
function cleanCss(css) {
  let dropped = false;
  css = String(css).replace(/\/\*[\s\S]*?\*\//g, '');
  if (css.includes('\\')) return { css: '', dropped: true };          // an escape could spell url() in disguise
  css = css.replace(/:host\b/gi, ':not(*)');                         // the page styles itself, never the box it is shown in
  css = css.replace(/@import[^;]*;?/gi, () => { dropped = true; return ''; });
  css = css.replace(/@font-face\s*\{[^}]*\}/gi, () => { dropped = true; return ''; });
  css = css.replace(/(?:url|image-set|-webkit-image-set|image|cross-fade|element|src)\s*\([^)]*\)?/gi, () => { dropped = true; return 'none'; });
  return { css, dropped };
}

// Turns the text of an answer into nodes that are safe to show.
// Returns { html, title, refresh, notes } where html is a detached <html> element.
function sanitize(text) {
  const doc = new DOMParser().parseFromString(String(text), 'text/html');      // inert: nothing in it runs or loads
  const out = { html: null, title: '', refresh: null, scripts: 0, outside: 0 };
  const sheets = [];

  const titleEl = doc.querySelector('title');
  if (titleEl) out.title = titleEl.textContent.trim().slice(0, 80);
  for (const m of doc.querySelectorAll('meta[http-equiv]')) {
    if ((m.getAttribute('http-equiv') || '').toLowerCase() !== 'refresh') continue;
    const mm = /^\s*(\d+(?:\.\d+)?)\s*(?:[;,]\s*(?:url\s*=\s*)?['"]?([^'"]*)['"]?)?\s*$/i.exec(m.getAttribute('content') || '');
    if (mm) out.refresh = { seconds: Math.max(1, Number(mm[1])), url: mm[2] || '' };
  }
  out.scripts = doc.querySelectorAll('script').length;
  for (const s of doc.querySelectorAll('style')) {
    const c = cleanCss(s.textContent);
    if (c.dropped) out.outside++;
    sheets.push(c.css);
  }
  for (const l of doc.querySelectorAll('link[rel~="stylesheet" i], iframe, object, embed, audio, video')) { void l; out.outside++; }

  const copyAttrs = (from, to, tag) => {
    for (const a of from.attributes) {
      const name = a.name.toLowerCase();
      if (name === 'style') {
        const c = cleanCss(a.value);
        if (c.dropped) out.outside++;
        if (c.css.trim()) to.setAttribute('style', c.css);
      } else if (name === 'href' && tag === 'a') to.setAttribute('data-href', a.value);
      else if (name === 'action' && tag === 'form') to.setAttribute('data-action', a.value);
      else if (name === 'method' && tag === 'form') to.setAttribute('data-method', a.value);
      else if (name === 'formaction' && (tag === 'button' || tag === 'input')) to.setAttribute('data-action', a.value);
      else if (name === 'formmethod' && (tag === 'button' || tag === 'input')) to.setAttribute('data-method', a.value);
      else if (name === 'type' && tag === 'input') to.setAttribute('type', INPUT_TYPES.has(a.value.toLowerCase()) ? a.value.toLowerCase() : 'text');
      else if (name === 'type' && tag === 'button') to.setAttribute('type', /^(button|reset)$/i.test(a.value) ? a.value.toLowerCase() : 'submit');
      else if (name === 'type' && tag !== 'ol' && tag !== 'ul' && tag !== 'li') { /* no meaning elsewhere */ }
      else if (ATTRS.has(name) || name.startsWith('aria-')) to.setAttribute(name, a.value);
    }
  };

  const walk = (from, to) => {
    for (const node of from.childNodes) {
      if (node.nodeType === 3) { to.appendChild(document.createTextNode(node.nodeValue)); continue; }
      if (node.nodeType !== 1) continue;
      const tag = node.localName;
      if (tag === 'img') {
        out.outside++;
        const ph = document.createElement('span');
        ph.className = 'pg-img';
        ph.textContent = node.getAttribute('alt') ? `[image: ${node.getAttribute('alt')}]` : '[image]';
        to.appendChild(ph);
        continue;
      }
      if (DROP.has(tag)) continue;
      if (!KEEP.has(tag) || node.namespaceURI !== 'http://www.w3.org/1999/xhtml') { walk(node, to); continue; }   // unknown: keep what is inside
      const el = document.createElement(tag);
      copyAttrs(node, el, tag);
      if (tag === 'a' && el.hasAttribute('data-href')) { el.setAttribute('role', 'link'); el.setAttribute('tabindex', '0'); }
      if (tag === 'textarea') el.textContent = node.textContent;
      else walk(node, el);
      to.appendChild(el);
    }
  };

  const html = document.createElement('html');
  const body = document.createElement('body');
  if (doc.documentElement) copyAttrs(doc.documentElement, html, 'html');
  if (doc.body) { copyAttrs(doc.body, body, 'body'); walk(doc.body, body); }
  if (sheets.join('').trim()) {
    const st = document.createElement('style');
    st.textContent = sheets.join('\n');
    html.appendChild(st);
  }
  html.appendChild(body);
  out.html = html;
  return out;
}

/* ------------------------------------------------------------------ */
/* The panel                                                          */
/* ------------------------------------------------------------------ */

// what a browser shows by default: black serif text on white
const PAGE_CSS = `
:host { all: initial; display: block; min-height: 100%; background: #fff; color-scheme: light; }
html { display: block; min-height: 100%; background: #fff; color: #000; font: 16px/1.2 "Times New Roman", Times, serif; overflow-wrap: break-word; }
a[data-href] { color: LinkText; text-decoration: underline; cursor: pointer; }
a[data-href]:focus-visible { outline: 2px solid Highlight; outline-offset: 1px; }
.pg-img { display: inline-block; padding: 2px 6px; border: 1px dashed #999; color: #666; font: 12px sans-serif; }
`;

const STATUS_TEXT = { 200: 'OK', 201: 'Created', 204: 'No Content', 301: 'Moved Permanently', 302: 'Found', 303: 'See Other', 304: 'Not Modified',
  307: 'Temporary Redirect', 308: 'Permanent Redirect', 400: 'Bad Request', 401: 'Unauthorized', 403: 'Forbidden', 404: 'Not Found',
  405: 'Method Not Allowed', 500: 'Internal Server Error', 501: 'Not Implemented', 503: 'Service Unavailable' };

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function fmtMs(ms) {
  if (ms < 1) return '<1 ms';
  if (ms < 1000) return Math.round(ms) + ' ms';
  return (ms / 1000).toFixed(1) + ' s';
}

const SCALE_TEXT = { 1: '1 cm', 10: '10 cm', 100: '1 m', 1000: '10 m' };
const metres = PG.radio.metresText;
const hex = (n, w = 2) => n.toString(16).toUpperCase().padStart(w, '0');

// The fastest data rate that still gets through at a signal level, or null.
function rateAt(dbm, band) {
  let best = null;
  for (const r of RATES) {
    if (band === 5 && r.kind === 'dsss') continue;
    if (r.sens <= dbm - 5 && (!best || r.mbps > best.mbps)) best = r;
  }
  if (!best && dbm >= (band === 5 ? -93 : -98)) best = RATES[band === 5 ? 3 : 0];
  return best;
}

// Bytes as a sniffer shows them: offset, hex, text.
function hexDump(bytes, max = 256) {
  const lines = [];
  const n = Math.min(bytes.length, max);
  for (let o = 0; o < n; o += 16) {
    const part = Array.from(bytes.subarray(o, Math.min(n, o + 16)));
    lines.push(`${hex(o, 4)}  ${part.map((b) => hex(b)).join(' ').padEnd(47)}  ${part.map((b) => (b >= 32 && b < 127 ? String.fromCharCode(b) : '.')).join('')}`);
  }
  if (bytes.length > max) lines.push(`… ${bytes.length - max} more bytes`);
  return lines.join('\n');
}

class NetPanel {
  // chip: returns the board the rest of the page is looking at
  constructor(root, sim, chip) {
    this.sim = sim;
    this.chip = chip;
    this.cur = null;            // the request whose answer the page view is waiting for or showing
    this.shown = null;          // the request that is on screen
    this.url = '';              // address of the page on screen
    this.hops = 0;              // redirects followed in a row
    this.refresh = null;        // { at, url } for <meta http-equiv="refresh">
    this.logKey = '';
    this.typed = false;         // the user has put an address of their own into the field
    this.mode = 'browser';      // browser | packets | air | mqtt
    this.capAir = null;         // the capture list that is on screen belongs to this run of the air
    this.capSeq = 0;            // the last captured frame that has a row
    this.capPaused = null;      // while paused: the number of the last frame that is shown
    this.capFilter = '';
    this.capSel = null;         // the frame whose details are open
    this.airKey = '';
    this.airAt = 0;
    this.mqLog = null;          // the list of messages on screen belongs to this broker
    this.mqSeq = 0;             // the last entry of its log that has a row
    this.mqTopic = '';          // the topic filter typed above the list
    this.mqAll = true;          // also list who connected, subscribed and left
    this.mqKey = '';

    const bar = el('div', 'viz-bar net-bar');
    const tabs = el('div', 'net-tabs');
    tabs.setAttribute('role', 'group');
    tabs.setAttribute('aria-label', 'View');
    this.tabs = {};
    for (const [id, text, title] of [['browser', 'Browser', 'A browser on the computer that is connected to the networks on the bench'],
      ['packets', 'Packets', 'Every WiFi frame and nRF24L01 packet that was in the air, as a packet sniffer lists them'],
      ['air', 'Air', 'The radios on the bench, the distance between them and how well they hear each other'],
      ['mqtt', 'MQTT', 'The messages that pass the MQTT broker behind the routers, and a form to publish one']]) {
      const b = el('button', 'btn small', text);
      b.type = 'button';
      b.title = title;
      b.addEventListener('click', () => this.show(id));
      this.tabs[id] = b;
      tabs.appendChild(b);
    }
    bar.appendChild(tabs);

    /* ---- browser controls ---- */
    this.browserBar = el('div', 'net-tools');
    this.via = el('select', 'net-via');
    this.via.title = 'The network the request goes over. Automatic picks the one the address belongs to.';
    this.via.setAttribute('aria-label', 'Network');
    const form = el('form', 'net-go');
    this.reload = el('button', 'btn small net-reload');
    this.reload.type = 'button';
    this.reload.title = 'Load the page again';
    this.reload.setAttribute('aria-label', 'Load the page again');
    this.reload.innerHTML = '<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><path d="M13 8a5 5 0 1 1-1.5-3.6M13 2.5v3h-3" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    this.reload.addEventListener('click', () => { if (this.url) this.go(this.url); else form.requestSubmit(); });
    this.input = el('input', 'net-url');
    this.input.type = 'text';
    this.input.spellcheck = false;
    this.input.autocomplete = 'off';
    this.input.setAttribute('aria-label', 'Address');
    this.input.placeholder = HOME;
    this.input.addEventListener('input', () => { this.typed = this.input.value !== ''; });
    const go = el('button', 'btn small primary', 'Go');
    go.type = 'submit';
    form.append(this.reload, this.input, go);
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      let url = this.input.value.trim() || this.input.placeholder;
      if (!/^[a-z][a-z0-9+.-]*:/i.test(url)) url = 'http://' + url.replace(/^\/+/, '');
      this.go(url);
    });
    this.where = el('span', 'viz-read net-where');
    this.browserBar.append(this.via, form, this.where);

    /* ---- capture controls ---- */
    this.packetBar = el('div', 'net-tools');
    const check = (text, title, get, set) => {
      const l = el('label', 'net-check');
      const c = el('input');
      c.type = 'checkbox';
      c.checked = get();
      c.addEventListener('change', () => set(c.checked));
      l.title = title;
      l.append(c, el('span', '', text));
      return l;
    };
    this.filter = el('input', 'net-filter');
    this.filter.type = 'text';
    this.filter.spellcheck = false;
    this.filter.autocomplete = 'off';
    this.filter.placeholder = 'Filter: tcp, dhcp, ESP1, 192.168.4.2 …';
    this.filter.setAttribute('aria-label', 'Filter the frames');
    this.filter.addEventListener('input', () => { this.capFilter = this.filter.value.trim().toLowerCase(); this.rebuildCapture(); });
    this.pauseBtn = el('button', 'btn small', 'Pause');
    this.pauseBtn.type = 'button';
    this.pauseBtn.title = 'Stops the list from growing. The simulation goes on, and so does the capture behind it.';
    this.pauseBtn.addEventListener('click', () => {
      this.capPaused = this.capPaused === null ? this.sim.air.logSeq : null;
      this.pauseBtn.textContent = this.capPaused === null ? 'Pause' : 'Continue';
      this.pauseBtn.classList.toggle('on', this.capPaused !== null);
    });
    const clear = el('button', 'btn small', 'Clear');
    clear.type = 'button';
    clear.addEventListener('click', () => { this.sim.air.log.length = 0; this.rebuildCapture(); });
    this.capRead = el('span', 'viz-read net-where');
    this.packetBar.append(
      this.filter,
      check('Beacons', 'Also list the beacons: every access point sends one about ten times a second', () => !sim.air.capture.hide.has('beacon'), (v) => { sim.air.capture.hide[v ? 'delete' : 'add']('beacon'); }),
      check('ACKs', 'Also list the acknowledgements that follow every frame sent to one receiver', () => !sim.air.capture.hide.has('ack'), (v) => { sim.air.capture.hide[v ? 'delete' : 'add']('ack'); }),
      this.pauseBtn, clear, this.capRead,
    );

    /* ---- air controls ---- */
    this.airBar = el('div', 'net-tools');
    const scaleLabel = el('label', 'net-check');
    scaleLabel.title = 'How far apart the radios are, going by where their parts lie. With 1 m, a board ten centimetres from a router on the bench is ten metres away from it.';
    this.scale = el('select', 'net-scale');
    for (const n of SCALES) { const o = el('option', '', `1 cm on the bench is ${SCALE_TEXT[n]}`); o.value = String(n); this.scale.appendChild(o); }
    this.scale.addEventListener('change', () => { sim.setRadioScale(Number(this.scale.value)); if (this.onScale) this.onScale(sim.radioScale); this.airKey = ''; });
    scaleLabel.append(el('span', '', 'Distance'), this.scale);
    this.airRead = el('span', 'viz-read net-where');
    this.airBar.append(scaleLabel, this.airRead);

    /* ---- MQTT controls ---- */
    this.mqBar = el('div', 'net-tools');
    this.mqFilter = el('input', 'net-filter');
    this.mqFilter.type = 'text';
    this.mqFilter.spellcheck = false;
    this.mqFilter.autocomplete = 'off';
    this.mqFilter.placeholder = 'Subscribe: bench/#, +/temperature …';
    this.mqFilter.title = 'Lists only the messages of these topics, the way a subscription picks them: + stands for one level, # for all the rest. Empty lists everything.';
    this.mqFilter.setAttribute('aria-label', 'Topics to list');
    this.mqFilter.addEventListener('input', () => { this.mqTopic = this.mqFilter.value.trim(); this.mqSeq = 0; this.mqRows.textContent = ''; this.update(true); });
    this.mqRead = el('span', 'viz-read net-where');
    this.mqBar.append(
      this.mqFilter,
      check('Clients', 'Also list who connected, subscribed and left', () => this.mqAll, (v) => { this.mqAll = v; this.mqSeq = 0; this.mqRows.textContent = ''; this.update(true); }),
      this.mqRead,
    );

    bar.append(this.browserBar, this.packetBar, this.airBar, this.mqBar);

    /* ---- browser ---- */
    this.browser = el('div', 'net-body');
    const main = el('div', 'net-main');
    this.status = el('div', 'net-status');
    this.status.hidden = true;
    this.view = el('div', 'net-view');
    this.view.tabIndex = -1;
    this.doc = el('div', 'net-doc');
    this.root = this.doc.attachShadow({ mode: 'open' });
    this.msg = el('div', 'net-msg');
    this.view.append(this.doc, this.msg);
    main.append(this.status, this.view);
    const side = el('div', 'net-side');
    side.append(el('div', 'net-side-head', 'Requests'));
    this.log = el('ol', 'net-log');
    side.appendChild(this.log);
    this.browser.append(main, side);

    /* ---- packets ---- */
    this.packets = el('div', 'net-cap');
    const listBox = el('div', 'net-cap-list');
    const table = el('table', 'net-frames');
    const thead = el('thead');
    const hr = el('tr');
    for (const [text, cls] of [['No.', 'n'], ['Time', 't'], ['From', 'a'], ['To', 'a'], ['Protocol', 'p'], ['Info', 'i'], ['', 'k'], ['Bytes', 'n b'], ['Rate', 'r'], ['Signal', 'n s']]) hr.appendChild(el('th', cls, text));
    thead.appendChild(hr);
    this.rows = el('tbody');
    table.append(thead, this.rows);
    this.capNone = el('p', 'net-none', 'Nothing has been on the air yet. A sketch that calls WiFi.begin(), WiFi.softAP() or esp_now_init() switches its radio on; a WiFi router from the parts shelf sends as soon as the simulation runs.');
    listBox.append(table, this.capNone);
    this.capList = listBox;
    this.detail = el('div', 'net-detail');
    this.detail.hidden = true;
    this.packets.append(listBox, this.detail);
    this.rows.addEventListener('click', (e) => {
      const tr = e.target.closest('tr');
      if (!tr || !tr._e) return;
      this.select(this.capSel === tr._e ? null : tr._e);
    });

    /* ---- air ---- */
    this.air = el('div', 'net-air');

    /* ---- MQTT ---- */
    this.mqtt = el('div', 'net-mq');
    const mqMain = el('div', 'net-cap');
    this.mqList = el('div', 'net-cap-list');
    const mqTable = el('table', 'net-frames net-msgs');
    const mqHead = el('tr');
    for (const [text, cls] of [['Time', 't'], ['Client', 'a'], ['Topic', 'p'], ['Message', 'i'], ['', 'k'], ['Sent to', 'n']]) mqHead.appendChild(el('th', cls, text));
    const mqThead = el('thead');
    mqThead.appendChild(mqHead);
    this.mqRows = el('tbody');
    mqTable.append(mqThead, this.mqRows);
    this.mqNone = el('p', 'net-none');
    this.mqList.append(mqTable, this.mqNone);
    this.mqSide = el('div', 'net-detail net-mq-side');
    mqMain.append(this.mqList, this.mqSide);
    const pub = el('form', 'net-mq-form');
    const field = (cls, label, placeholder) => {
      const i = el('input', cls);
      i.type = 'text';
      i.spellcheck = false;
      i.autocomplete = 'off';
      i.placeholder = placeholder;
      i.setAttribute('aria-label', label);
      return i;
    };
    this.mqPubTopic = field('net-filter net-mq-topic', 'Topic', 'Topic: bench/led');
    this.mqPubText = field('net-filter net-mq-text', 'Message', 'Message: on');
    this.mqRetain = el('input');
    this.mqRetain.type = 'checkbox';
    const keep = el('label', 'net-check');
    keep.title = 'The broker keeps the message and hands it to everybody who subscribes to the topic later. An empty retained message removes the one that is kept.';
    keep.append(this.mqRetain, el('span', '', 'Retain'));
    const send = el('button', 'btn small primary', 'Publish');
    send.type = 'submit';
    this.mqSaid = el('span', 'net-mq-said');
    this.mqSaid.setAttribute('role', 'status');
    pub.append(this.mqPubTopic, this.mqPubText, keep, send, this.mqSaid);
    pub.addEventListener('submit', (e) => {
      e.preventDefault();
      const topic = this.mqPubTopic.value.trim();
      const err = sim.mqttPublish(topic, this.mqPubText.value, this.mqRetain.checked);
      this.mqSaid.textContent = this.mqSaid.title = err || `Published on ${topic}`;
      this.mqSaid.classList.toggle('bad', !!err);
      this.update(true);
    });
    this.mqtt.append(mqMain, pub);

    root.append(bar, this.browser, this.packets, this.air, this.mqtt);

    this.root.addEventListener('click', (e) => this.onClick(e));
    this.root.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      const a = e.target.closest && e.target.closest('a[data-href]');
      if (a && e.target === a) { e.preventDefault(); this.follow(a.getAttribute('data-href')); }
    });
    this.root.addEventListener('submit', (e) => this.onSubmit(e));
    this.showIntro();
    this.show('browser');
  }

  show(mode) {
    this.mode = mode;
    for (const [id, b] of Object.entries(this.tabs)) { b.classList.toggle('on', id === mode); b.setAttribute('aria-pressed', String(id === mode)); }
    this.browserBar.hidden = this.browser.hidden = mode !== 'browser';
    this.packetBar.hidden = this.packets.hidden = mode !== 'packets';
    this.airBar.hidden = this.air.hidden = mode !== 'air';
    this.mqBar.hidden = this.mqtt.hidden = mode !== 'mqtt';
    this.airKey = '';
    this.update(true);
  }

  showIntro() {
    this.doc.hidden = true;
    this.msg.hidden = false;
    this.msg.replaceChildren(
      el('b', '', 'A browser on the networks of the bench'),
      el('p', '', 'This is the browser of a computer next to the bench. It is connected by cable to every WiFi router on the bench, and it joins the network a board opens with WiFi.softAP() the way a phone would. When a sketch runs a WebServer, type the address of the board above and press Go: the request travels there as TCP packets, and the answer appears here as a page. Links and forms on it work.'),
      el('p', '', 'A board that joined a router is at an address such as http://192.168.1.100/, and the router also knows it by its host name. A board with its own network is at http://192.168.4.1/. The Packets view lists every frame on the way; the Air view shows how well the radios hear each other.'),
      el('p', '', 'Nothing leaves this page: there is no real network behind this tab, and no web sites. Behind a router with its uplink on, a simulated time server and an MQTT broker answer the boards; the MQTT view lists what passes the broker.'),
    );
  }

  showMessage(title, text, extra) {
    this.doc.hidden = true;
    this.msg.hidden = false;
    const nodes = [el('b', '', title), el('p', '', text)];
    if (extra) nodes.push(el('p', 'dim', extra));
    this.msg.replaceChildren(...nodes);
  }

  // Asks the board for an address and shows what comes back.
  go(url, method, body, hop) {
    this.hops = hop ? this.hops + 1 : 0;
    this.refresh = null;
    this.input.value = url;
    this.typed = true;
    this.cur = this.sim.http(method || 'GET', url, body || '', this.via.value);
    this.setStatus('Waiting for the board…', '');
    this.update(true);
  }

  // A link or form target on the page, seen from the page's own address.
  resolve(target) {
    try { return new URL(target, this.url || HOME); } catch (_) { return null; }
  }

  follow(target, method, body) {
    if (target == null) return;
    const t = String(target).trim();
    if (/^#/.test(t)) return;
    if (/^javascript:/i.test(t)) { this.setStatus('That link runs a script. Scripts are not run in this browser.', 'warn'); return; }
    const u = this.resolve(t);
    if (!u) { this.setStatus('That link is not an address.', 'warn'); return; }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') { this.setStatus(`A ${u.protocol} link leads out of this browser. It was not followed.`, 'warn'); return; }
    this.go(u.href, method, body);
  }

  onClick(e) {
    const t = e.target;
    if (!t || !t.closest) return;
    const control = t.closest('button, input, select, textarea, label, summary');
    if (control && control.closest('form')) return;                 // the form deals with it
    const a = t.closest('a[data-href]');
    if (!a) return;
    e.preventDefault();
    this.follow(a.getAttribute('data-href'));
  }

  onSubmit(e) {
    e.preventDefault();
    const form = e.target;
    const sub = e.submitter || null;
    let data;
    try { data = new FormData(form, sub); } catch (_) {
      data = new FormData(form);
      if (sub && sub.name) data.append(sub.name, sub.value);
    }
    const pairs = new URLSearchParams();
    for (const [k, v] of data) if (typeof v === 'string') pairs.append(k, v);
    const method = ((sub && sub.getAttribute('data-method')) || form.getAttribute('data-method') || 'get').toLowerCase() === 'post' ? 'POST' : 'GET';
    const action = (sub && sub.getAttribute('data-action')) || form.getAttribute('data-action') || '';
    const u = this.resolve(action || this.url);
    if (!u) return;
    if (method === 'POST') this.go(u.href, 'POST', pairs.toString());
    else { u.search = pairs.toString(); u.hash = ''; this.go(u.href); }
  }

  setStatus(text, kind) {
    this.status.hidden = !text;
    this.status.textContent = text;
    this.status.className = 'net-status' + (kind ? ' ' + kind : '');
  }

  // Puts a finished request on screen.
  render(rec) {
    this.shown = rec;
    if (rec.state === 'failed') {
      this.setStatus('', '');
      this.showMessage('This page can’t be reached', rec.error, rec.url);
      return;
    }
    const loc = rec.headers.find((h) => h[0].toLowerCase() === 'location');
    if (rec.status >= 300 && rec.status < 400 && loc) {
      if (this.hops >= 5) { this.showMessage('Too many redirects', 'The board keeps sending the browser to another address. Check the Location headers in the sketch.', rec.url); return; }
      const u = this.resolve(loc[1]);
      this.url = rec.url;
      if (u) { this.go(u.href, 'GET', '', true); return; }
    }
    this.url = rec.url;
    const type = (rec.type || 'text/plain').split(';')[0].trim().toLowerCase();
    const notes = [];
    this.msg.hidden = true;
    this.doc.hidden = false;
    const style = el('style');
    style.textContent = PAGE_CSS;
    let title = '';
    if (type === 'text/html') {
      const page = sanitize(rec.text);
      title = page.title;
      if (page.scripts) notes.push(page.scripts === 1 ? 'a script was not run' : `${page.scripts} scripts were not run`);
      if (page.outside) notes.push('files from other addresses were left out');
      this.root.replaceChildren(style, page.html);
      if (page.refresh) {
        const u = this.resolve(page.refresh.url || rec.url);
        if (u) this.refresh = { at: performance.now() + page.refresh.seconds * 1000, url: u.href };
        notes.push(`reloads every ${page.refresh.seconds} s`);
      }
    } else {
      const html = document.createElement('html');
      const body = document.createElement('body');
      const pre = el('pre', '', rec.text);
      pre.style.cssText = 'margin:0;white-space:pre-wrap;font:13px/1.4 monospace';
      body.appendChild(pre);
      html.appendChild(body);
      this.root.replaceChildren(style, html);
    }
    this.view.scrollTop = 0;
    const kind = rec.status >= 400 ? 'warn' : '';
    this.setStatus([`${rec.status} ${STATUS_TEXT[rec.status] || ''}`.trim(), type, fmtMs(rec.ms), rec.network ? `over “${rec.network}”` : '', title ? `“${title}”` : '', ...notes].filter(Boolean).join(' · '), kind);
  }

  renderLog() {
    const list = this.sim.net.log;
    const key = list.map((r) => r.id + r.state).join(',');
    if (key === this.logKey) return;
    this.logKey = key;
    const stick = this.log.scrollTop + this.log.clientHeight >= this.log.scrollHeight - 8;
    const rows = list.map((r) => {
      const li = el('li', r.state === 'failed' ? 'bad' : r.state === 'waiting' ? 'wait' : r.status >= 400 ? 'warn' : '');
      const path = r.path + (r.query ? '?' + r.query : '');
      li.append(el('span', 'm', r.method), el('span', 'p', r.host ? r.host + (r.port === 80 ? '' : ':' + r.port) + path : path),
        el('span', 's', r.state === 'failed' ? 'failed' : r.state === 'waiting' ? '…' : String(r.status)),
        el('span', 'd', r.state === 'waiting' ? '' : fmtMs(r.ms)));
      li.title = r.state === 'failed' ? r.error : `${r.method} ${r.url}` + (r.body ? `\n${r.body}` : '');
      return li;
    });
    if (!rows.length) rows.push(el('li', 'none', 'No requests yet.'));
    this.log.replaceChildren(...rows);
    if (stick) this.log.scrollTop = this.log.scrollHeight;
  }

  /* ---- the capture ---- */

  // What a row shows for one captured frame.
  line(e) {
    if (e.sys === 'nrf24') {
      const ack = e.kind === 'ack';
      const bytes = ack ? 0 : e.pkt.bytes;
      return {
        from: e.from.label, to: ack ? e.to.label : `"${addressText(e.pkt.addr)}"${e.to ? ' ' + e.to.label : ''}`, proto: 'nRF24', more: '', unicast: !ack,
        info: (ack ? `Acknowledgement to "${addressText(e.of.addr)}"` : `Packet, ${bytes} byte${bytes === 1 ? '' : 's'} of data`) + (e.retry ? '  [repeat]' : ''),
        state: ack ? (e.got === false ? 'lost' : '') : e.acked === true ? 'ok' : e.acked === false || e.got === false ? 'lost' : '',
      };
    }
    const sim = this.sim, f = e.frame;
    const d = describeFrame(f, describePacket);
    const who = (mac) => (isGroup(mac) ? 'everyone' : sim.nameOf(mac) || mac);
    let from = who(f.ta || (e.from.ifs[0] && e.from.ifs[0].mac) || ''), to = who(f.ra);
    // a data frame goes by way of the access point: show the two ends, as a sniffer does for IP
    if (f.kind === 'data' && f.proto !== 'ip') { from = who(f.sa || f.ta); to = who(f.da || f.ra); }
    else if (f.kind === 'data') {
      if (d.src && d.src !== '0.0.0.0') from = `${who(f.sa || f.ta)} ${d.src}`; else if (f.sa) from = who(f.sa);
      if (d.dst) to = /\.255$/.test(d.dst) ? `everyone ${d.dst}` : `${who(f.da || f.ra)} ${d.dst}`; else if (f.da) to = who(f.da);
    }
    if (e.kind === 'ack') from = e.from.label;
    const unicast = !isGroup(f.ra) && e.kind !== 'ack';
    const state = e.kind === 'ack' ? (e.got === false ? 'lost' : '') : !unicast ? '' : e.acked === true ? 'ok' : e.acked === false || e.got === false ? 'lost' : e.got === null ? '' : 'ok';
    return { from, to, proto: d.proto, info: d.info + (e.retry ? '  [repeat]' : ''), more: d.more || '', state, unicast };
  }

  row(e) {
    const l = this.line(e);
    const tr = el('tr', `p-${l.proto.toLowerCase().replace(/[^a-z0-9]/g, '')}${l.state === 'lost' ? ' lost' : ''}${e.retry ? ' retry' : ''}${e === this.capSel ? ' sel' : ''}`);
    tr._e = e;
    tr._k = `${e.got}${e.acked}`;
    const cells = [[String(e.n), 'n'], [(e.t / 1e6).toFixed(6), 't'], [l.from, 'a'], [l.to, 'a'], [l.proto, 'p'], [l.info, 'i'],
      [l.state === 'lost' ? 'lost' : l.state === 'ok' && e.kind !== 'ack' ? 'ack' : '', 'k'], [String(e.len), 'n b'], [e.rate, 'r'],
      [e.rssi === null || e.rssi === undefined ? '' : `${Math.round(e.rssi)} dBm`, 'n s']];
    for (const [text, cls] of cells) tr.appendChild(el('td', cls, text));
    tr._text = `${l.from} ${l.to} ${l.proto} ${l.info} ${l.more} ch${e.ch} ${e.rate} ${l.state}`.toLowerCase();
    return tr;
  }

  matches(tr) {
    if (!this.capFilter) return true;
    return this.capFilter.split(/\s+/).every((w) => (w[0] === '!' || w[0] === '-' ? w.length < 2 || !tr._text.includes(w.slice(1)) : tr._text.includes(w)));
  }

  rebuildCapture() {
    this.rows.textContent = '';
    this.capSeq = 0;
    this.updateCapture();
  }

  updateCapture() {
    const air = this.sim.air;
    if (this.capAir !== air.log) { this.capAir = air.log; this.rows.textContent = ''; this.capSeq = 0; this.select(null); }
    const log = air.log;
    if (log.length && log[0].n > this.capSeq + 1 && this.capSeq && !this.rows.firstChild) this.capSeq = 0;
    const stick = this.capList.scrollTop + this.capList.clientHeight >= this.capList.scrollHeight - 12;
    // frames that were still in the air when their row was made
    const recent = this.rows.children;
    for (let i = Math.max(0, recent.length - 60); i < recent.length; i++) {
      const tr = recent[i], e = tr._e;
      if (tr._k !== `${e.got}${e.acked}`) { const fresh = this.row(e); if (this.matches(fresh)) tr.replaceWith(fresh); else tr.remove(); }
    }
    const limit = this.capPaused === null ? Infinity : this.capPaused;
    let added = 0;
    if (log.length && log[log.length - 1].n > this.capSeq) {
      // the log is in order: find the first frame without a row
      let i = log.length - 1;
      while (i > 0 && log[i - 1].n > this.capSeq) i--;
      const frag = document.createDocumentFragment();
      for (; i < log.length; i++) {
        const e = log[i];
        if (e.n > limit) break;
        this.capSeq = e.n;
        const tr = this.row(e);
        if (this.matches(tr)) { frag.appendChild(tr); added++; }
      }
      this.rows.appendChild(frag);
    }
    while (this.rows.children.length > 1500) this.rows.firstChild.remove();
    if (added && stick) this.capList.scrollTop = this.capList.scrollHeight;
    this.capNone.hidden = this.rows.children.length > 0;
    if (this.capNone.hidden === false) this.capNone.textContent = log.length ? 'No frame matches the filter.' : 'Nothing has been on the air yet. A sketch that calls WiFi.begin(), WiFi.softAP() or esp_now_init() switches its radio on; a WiFi router from the parts shelf sends as soon as the simulation runs; an nRF24L01 sends with radio.write().';
    const s = air.stats;
    const read = `${s.frames} frames · ${s.retries} repeated · ${s.lost} given up · ${s.collisions} collisions`;
    if (this.capRead.textContent !== read) this.capRead.textContent = read;
  }

  select(e) {
    this.capSel = e;
    for (const tr of this.rows.children) tr.classList.toggle('sel', tr._e === e);
    this.detail.hidden = !e;
    this.packets.classList.toggle('open', !!e);
    if (!e) return;
    const sim = this.sim, f = e.frame;
    const who = (mac) => (mac ? `${mac}${isGroup(mac) ? ' (everyone)' : sim.nameOf(mac) ? ` (${sim.nameOf(mac)})` : ''}` : '');
    const sections = [];
    const sec = (title, rows) => sections.push([title, rows.filter((r) => r && r[1] !== undefined && r[1] !== '')]);

    const nrf = e.sys === 'nrf24';
    sec('On the air', [
      ['Time', `${(e.t / 1e6).toFixed(6)} s`],
      ['Sent by', e.from.label],
      ['Channel', nrf ? `${e.ch} (${e.mhz} MHz)` : `${e.ch} (${e.band === 5 ? '5' : '2.4'} GHz)`],
      ['Data rate', e.rate],
      ['Power', `${e.dbm} dBm`],
      ['Length', `${e.len} bytes, ${Math.round(e.us)} µs in the air`],
      e.to ? ['Receiver', `${e.to.label}, ${e.got ? 'received' : 'not received'}${e.rssi === null ? '' : ` at ${Math.round(e.rssi)} dBm`}, ${metres(sim.air.metres(e.from, e.to))} away`] : null,
      nrf && e.kind !== 'ack' ? ['Acknowledged', e.acked === undefined ? 'not asked for: the sender has acknowledgements switched off' : e.acked === true ? 'yes' : e.acked === false || e.got === false ? 'no: the sender repeats the packet' : 'pending'] : null,
      !nrf && e.kind !== 'ack' && !isGroup(f.ra) ? ['Acknowledged', e.acked === true ? 'yes' : e.acked === false || e.got === false ? 'no: the sender repeats the frame' : e.to ? 'pending' : 'no: nobody with that address heard it'] : null,
      !nrf && e.kind !== 'ack' && isGroup(f.ra) ? ['Acknowledged', 'never: a frame to everyone is sent once'] : null,
    ]);
    if (nrf) {
      const k = e.kind === 'ack' ? e.of : e.pkt;
      sec('nRF24L01+ (Enhanced ShockBurst)', [
        ['Type', e.kind === 'ack' ? 'Acknowledgement, no data' : 'Packet'],
        ['Address', `"${addressText(k.addr)}"`],
        e.kind === 'ack' ? null : ['Data', `${k.bytes} byte${k.bytes === 1 ? '' : 's'}, ${k.dynamic ? 'the length travels with the packet' : 'a length both radios have agreed on'}`],
        e.kind === 'ack' ? null : ['Holds', k.text !== undefined ? `"${k.text}"` : k.vals.length > 16 ? `${k.vals.slice(0, 16).join(', ')}, …` : k.vals.join(', ')],
        e.kind === 'ack' ? null : ['Attempt', e.retry ? 'a repeat: no acknowledgement came for the one before' : 'first'],
      ]);
    } else if (e.kind === 'ack') {
      sec('IEEE 802.11', [['Type', 'Acknowledgement (control)'], ['Receiver', who(f.ra)], ['For', e.of ? `${describeFrame(e.of, describePacket).proto}: ${describeFrame(e.of, describePacket).info}` : '']]);
    } else {
      const type = f.kind === 'data' || f.kind === 'null' ? 'data' : 'management';
      sec('IEEE 802.11', [
        ['Type', `${KIND_NAME[f.kind] || (f.kind === 'action' ? 'Action, vendor specific' : 'Data')} (${type})`],
        ['Receiver', who(f.ra)],
        ['Transmitter', who(f.ta)],
        ['BSSID', f.bssid ? who(f.bssid) : ''],
        f.kind === 'data' ? ['Destination', who(f.da)] : null,
        f.kind === 'data' ? ['Source', who(f.sa)] : null,
        f.kind === 'data' ? ['Direction', f.toDS ? 'station to access point (To DS)' : 'access point to station (From DS)'] : null,
        ['Sequence number', String(f.seq)],
        ['Attempt', `${e.retry ? 'a repeat (retry flag set)' : 'first'}`],
        f.kind === 'data' ? ['Protected', f.secure ? 'yes, WPA2 (CCMP adds 16 bytes)' : 'no'] : null,
        f.ssid !== undefined ? ['SSID', f.ssid === '' ? (f.kind === 'probe-req' ? '(any)' : '(hidden)') : f.ssid] : null,
        f.kind === 'beacon' || f.kind === 'probe-resp' ? ['Says', `channel ${f.ch}, ${f.secure ? 'WPA2' : 'open'}, beacon every 102.4 ms`] : null,
        f.step ? ['Step', `${f.step} of 2`] : null,
        f.status !== undefined ? ['Status', f.status === 0 ? '0, accepted' : `${f.status}, refused`] : null,
        f.aid ? ['Station number', String(f.aid)] : null,
        f.reason ? ['Reason', `${f.reason}: ${REASON_TEXT[f.reason] || 'unspecified'}`] : null,
      ]);
    }
    let payload = null;
    if (nrf) payload = null;
    else if (f.kind === 'action') {
      sec('ESP-NOW', [['Vendor', '18:FE:34 (Espressif)'], ['Data', `${f.data.length} bytes`]]);
      payload = f.data;
    } else if (f.kind === 'data' && f.proto === 'eapol') {
      const what = { 1: 'the access point sends its random number', 2: 'the station sends its random number and proves it knows the password', 3: 'the access point proves the same and hands over the group key', 4: 'the station confirms' };
      sec('EAPOL (WPA2 key handshake)', [['Message', `${f.pkt.msg} of 4: ${what[f.pkt.msg]}`], f.pkt.nonce !== undefined ? ['Random number', hex(f.pkt.nonce >>> 0, 8)] : null, f.pkt.mic !== undefined ? ['Check value', hex(f.pkt.mic >>> 0, 8)] : null]);
    } else if (f.kind === 'data' && f.proto === 'arp') {
      const p = f.pkt;
      sec('ARP', [['Operation', p.op === 1 ? 'request' : 'reply'], ['Sender', `${p.spa} at ${p.sha}`], ['Target', `${p.tpa}${p.op === 2 ? ' at ' + p.tha : ''}`]]);
    } else if (f.kind === 'data' && f.proto === 'ip') {
      const p = f.pkt;
      sec('IPv4', [['Source', p.src], ['Destination', p.dst], ['Protocol', p.proto.toUpperCase()], ['Total length', `${p.len} bytes`], ['Identification', String(p.id)], ['Time to live', String(p.ttl)]]);
      if (p.proto === 'udp') {
        const u = p.udp, a = u.app;
        sec('UDP', [['Source port', String(u.sport)], ['Destination port', String(u.dport)], ['Length', `${u.size} bytes of data`]]);
        if (a && a.dhcp) sec('DHCP', [['Message', a.dhcp], ['Client', who(a.mac)], ['Address', a.ip || a.want || ''], ['Server', a.server || ''], ['Subnet mask', a.mask || ''], ['Router', a.gw || ''], ['Name server', a.dns && a.dns !== '0.0.0.0' ? a.dns : ''], ['Host name', a.name || ''], ['Lease', a.lease ? `${a.lease} s` : '']]);
        else if (a && a.dns) sec('DNS', [['Message', a.dns], ['Name', a.name], ['Address', a.ip || (a.dns === 'answer' ? 'no such name' : '')]]);
        else {
          payload = u.data;
          const ntp = u.sport === PG.inet.NTP_PORT || u.dport === PG.inet.NTP_PORT ? PG.inet.ntpFields(u.data) : null;
          if (ntp) sec('NTP', ntp);
        }
      } else if (p.proto === 'tcp') {
        const t = p.tcp;
        const names = { S: 'SYN', A: 'ACK', F: 'FIN', R: 'RST', P: 'PSH' };
        sec('TCP', [['Source port', String(t.sport)], ['Destination port', String(t.dport)],
          ['Flags', [...'SFRPA'].filter((c) => t.flags.includes(c)).map((c) => names[c]).join(', ')],
          ['Sequence number', `${t.rseq} (relative), ${t.seq >>> 0} on the wire`],
          t.flags.includes('A') ? ['Acknowledges', `${t.rack} (relative): every byte before it has arrived`] : null,
          ['Window', `${t.win} bytes: how much the sender of this segment can still take`],
          t.mss ? ['Largest segment', `${t.mss} bytes`] : null,
          ['Data', `${t.data.length} bytes`]]);
        if (t.data.length) payload = t.data;
        const mq = t.data.length && (t.sport === PG.inet.MQTT_PORT || t.dport === PG.inet.MQTT_PORT) ? PG.inet.mqttInfo(t.data) : null;
        if (mq) sec('MQTT', mq.split('; ').map((line, i) => [i ? `${i + 1}.` : 'Packet', line]));
      }
    }
    const frag = document.createDocumentFragment();
    const close = el('button', 'btn small net-close', 'Close');
    close.type = 'button';
    close.addEventListener('click', () => this.select(null));
    const head = el('div', 'net-detail-head');
    head.append(el('b', '', `Frame ${e.n}`), close);
    frag.appendChild(head);
    for (const [title, rows] of sections) {
      const box = el('section');
      box.appendChild(el('h5', '', title));
      const dl = el('dl');
      for (const [k, v] of rows) dl.append(el('dt', '', k), el('dd', '', v));
      box.appendChild(dl);
      frag.appendChild(box);
    }
    if (payload && payload.length) {
      const box = el('section');
      box.appendChild(el('h5', '', `Data (${payload.length} bytes)`));
      box.appendChild(el('pre', 'net-hex', hexDump(payload)));
      const text = toText(payload.subarray(0, 600));
      if (/^[\x09\x0a\x0d\x20-\x7e]{4,}$/.test(text)) box.appendChild(el('pre', 'net-text', text));
      frag.appendChild(box);
    }
    this.detail.replaceChildren(frag);
    this.detail.scrollTop = 0;
  }

  /* ---- the broker ---- */

  mqRow(e, label) {
    const tr = el('tr', `mq-${e.kind}`);
    const lost = { closed: 'closed the connection', lost: 'the connection broke', timeout: 'was silent for longer than one and a half keep-alive times and is taken for gone', 'taken over': 'another client connected with the same id',
      garbled: 'sent something that is not MQTT', refused: 'was refused', slow: 'did not take its messages fast enough', disconnect: 'said goodbye' };
    let topic = '', text = '', flag = '', to = '';
    if (e.kind === 'publish') {
      topic = e.topic;
      text = payloadText(e.payload);
      flag = [e.retain ? 'retained' : '', e.will ? 'will' : '', e.qos ? `QoS ${e.qos}` : ''].filter(Boolean).join(', ');
      to = String(e.to);
      if (!e.payload.length) text = e.retain ? '(empty: removes the kept message)' : '(empty)';
    } else if (e.kind === 'connect') text = `connected${e.keep ? `, keep-alive ${e.keep} s` : ', no keep-alive'}${e.will ? `, will on ${e.will}` : ''}${e.clean ? '' : ', session kept'}`;
    else if (e.kind === 'disconnect') text = `gone: ${lost[e.why] || e.why}`;
    else if (e.kind === 'subscribe') { topic = e.topic; text = `subscribed${e.qos ? `, QoS ${e.qos}` : ''}`; }
    else if (e.kind === 'unsubscribe') { topic = e.topic; text = 'unsubscribed'; }
    const who = el('td', 'a', e.client);
    if (label) who.title = label;
    tr.append(el('td', 't', (e.t / 1e6).toFixed(3)), who, el('td', 'p', topic), el('td', 'i', text), el('td', 'k', flag), el('td', 'n', to));
    return tr;
  }

  updateMqtt() {
    const sim = this.sim, m = sim.mqtt();
    const filter = this.mqTopic, ok = !filter || validFilter(filter);
    this.mqFilter.classList.toggle('bad', !ok);
    // a new run has a new broker: what was said about a message sent to the old one goes
    if (this.mqLog !== m.log) { this.mqLog = m.log; this.mqRows.textContent = ''; this.mqSeq = 0; this.mqQuiet(); }
    const labels = new Map(m.clients.filter((c) => c.label).map((c) => [c.id, c.label]));
    const stick = this.mqList.scrollTop + this.mqList.clientHeight >= this.mqList.scrollHeight - 12;
    let added = 0;
    const frag = document.createDocumentFragment();
    for (const e of m.log) {
      if (e.n <= this.mqSeq) continue;
      this.mqSeq = e.n;
      if (e.kind === 'publish' ? filter && !(ok && topicMatches(filter, e.topic)) : !this.mqAll || !!filter) continue;
      frag.appendChild(this.mqRow(e, labels.get(e.client)));
      added++;
    }
    this.mqRows.appendChild(frag);
    while (this.mqRows.children.length > 600) this.mqRows.firstChild.remove();
    if (added && stick) this.mqList.scrollTop = this.mqList.scrollHeight;
    const none = this.mqRows.children.length === 0;
    this.mqNone.hidden = !none;
    if (none) {
      const text = !ok ? 'That is not a topic filter. + stands for one whole level and # for all the rest, at the end: bench/+/state, bench/#.'
        : m.log.length ? 'No message on these topics yet.'
          : sim.state === 'stopped' ? 'The broker starts with the simulation. Press Compile.'
            : 'Nothing has passed the broker yet. It is behind every WiFi router whose uplink is on, at port 1883 under any host name: a sketch reaches it with PubSubClient, client.setServer("broker.hivemq.com", 1883). The form below publishes a message by hand.';
      if (this.mqNone.textContent !== text) this.mqNone.textContent = text;
    }
    const online = m.clients.filter((c) => c.online);
    const read = `${online.length} client${online.length === 1 ? '' : 's'} · ${m.retained.length} kept message${m.retained.length === 1 ? '' : 's'}`;
    if (this.mqRead.textContent !== read) this.mqRead.textContent = read;
    // who is connected and what the broker keeps
    const key = JSON.stringify([m.clients.map((c) => [c.id, c.online, c.label, c.subs, c.will, c.keep]), m.retained.map((r) => [r.topic, r.payload.length, payloadText(r.payload, 60)])]);
    if (key === this.mqKey) return;
    this.mqKey = key;
    const box = (title, rows, empty, cls) => {
      const sec = el('section', cls);
      sec.appendChild(el('h5', '', title));
      if (!rows.length) sec.appendChild(el('p', 'dim', empty));
      const dl = el('dl');
      for (const [k, v] of rows) dl.append(el('dt', '', k), el('dd', '', v));
      if (rows.length) sec.appendChild(dl);
      return sec;
    };
    this.mqSide.replaceChildren(
      box('Clients', m.clients.map((c) => [c.id, `${c.online ? c.label || 'connected' : 'away, session kept'}${c.subs.length ? `\nsubscribed to ${c.subs.join(', ')}` : '\nno subscriptions'}${c.will ? `\nwill on ${c.will}` : ''}`]), 'Nobody is connected.'),
      box('Kept messages', m.retained.map((r) => [r.topic, payloadText(r.payload, 60)]), 'None. A message published as retained is kept here and handed to everybody who subscribes later.', 'net-mq-kept'),
    );
  }

  /* ---- the air ---- */

  updateAir() {
    const sim = this.sim, now = performance.now();
    if (this.scale.value !== String(sim.radioScale)) this.scale.value = String(sim.radioScale);
    if (now - this.airAt < 250 && this.airKey) return;
    this.airAt = now;
    const radios = sim.radios();
    const s = sim.air.stats;
    const read = sim.state === 'stopped' ? '' : `${s.frames} frames · ${s.retries} repeated · ${s.lost} given up · ${s.collisions} collisions`;
    if (this.airRead.textContent !== read) this.airRead.textContent = read;
    // two radios of the same kind can talk; two of different kinds can only be in each other's way
    const pairs = [], cross = [];
    for (let i = 0; i < radios.length; i++) {
      for (const h of radios[i].hears) {
        if (h.sys !== radios[i].sys) { if (h.ov !== -Infinity) cross.push({ tx: h, rx: radios[i], dbm: h.dbm + h.ov }); continue; }
        const j = radios.findIndex((r) => r.id === h.id);
        if (j < i) continue;
        const back = radios[j].hears.find((x) => x.id === radios[i].id);
        pairs.push({ a: radios[i], b: radios[j], metres: h.metres, ab: back ? back.dbm : null, ba: h.dbm, same: radios[i].ch === radios[j].ch && radios[i].rate === radios[j].rate });
      }
    }
    const key = JSON.stringify([sim.state === 'stopped', radios.map((r) => [r.id, r.label, r.band, r.ch, r.rate, r.dbm, r.count.tx, r.count.rx, r.count.retries, r.roles.map((x) => [x.text, x.stations, x.rssi === null || x.rssi === undefined ? null : Math.round(x.rssi)])]),
      pairs.map((p) => [Math.round(p.metres * 100), Math.round(p.ab), Math.round(p.ba)]), cross.map((c) => [Math.round(c.tx.metres * 100), Math.round(c.dbm)])]);
    if (key === this.airKey) return;
    this.airKey = key;
    const frag = document.createDocumentFragment();
    if (!radios.length) {
      frag.appendChild(el('p', 'net-none', sim.state === 'stopped'
        ? 'The simulation is not running. Press Compile: the radios of the routers, of the boards whose sketches use WiFi and of the nRF24L01 modules show up here.'
        : 'No radio is switched on. A sketch switches its WiFi radio on with WiFi.begin(), WiFi.softAP() or WiFi.mode(), and an nRF24L01 with radio.begin(); a WiFi router from the parts shelf is on as soon as the simulation runs.'));
      this.air.replaceChildren(frag);
      return;
    }
    const table = (heads, rows) => {
      const t = el('table', 'net-table');
      const h = el('tr');
      for (const x of heads) h.appendChild(el('th', '', x));
      const head = el('thead');
      head.appendChild(h);
      const body = el('tbody');
      for (const cells of rows) {
        const tr = el('tr');
        for (const c of cells) { const td = el('td'); if (c instanceof Node) td.appendChild(c); else td.textContent = c; tr.appendChild(td); }
        body.appendChild(tr);
      }
      t.append(head, body);
      return t;
    };
    // a level as `to` hears it: for WiFi with the fastest rate it carries, for an nRF24L01
    // against what its data rate needs
    const bar = (dbm, to) => {
      let cls, text;
      if (to.sys === 'nrf24') {
        const over = dbm - to.need;
        cls = over < 0 ? 'none' : over >= 12 ? 'good' : over >= 4 ? 'fair' : 'weak';
        text = over < 0 ? `out of range at ${to.rate}` : `${Math.round(over)} dB to spare at ${to.rate}`;
      } else {
        const rate = rateAt(dbm, to.band);
        cls = !rate ? 'none' : dbm >= -67 ? 'good' : dbm >= -80 ? 'fair' : 'weak';
        text = rate ? `up to ${rate.name}` : 'out of range';
      }
      const box = el('span', 'net-level ' + cls);
      const fill = el('i');
      fill.style.width = `${Math.max(0, Math.min(100, (dbm + 100) / 70 * 100))}%`;
      const meter = el('span', 'm');
      meter.appendChild(fill);
      box.append(meter, el('span', 'v', `${Math.round(dbm)} dBm`), el('span', 'r', text));
      return box;
    };
    const where = (r) => (r.sys === 'nrf24' ? `${r.ch} (${r.mhz} MHz, ${r.rate})` : `${r.ch} (${r.band === 5 ? '5' : '2.4'} GHz)`);
    const kind = (r) => (r.sys === 'nrf24' ? 'nRF24L01' : 'WiFi');
    frag.appendChild(el('h4', '', 'Radios'));
    frag.appendChild(table(['Device', 'Radio', 'Doing', 'Channel', 'Power', 'Frames'], radios.map((r) => [
      r.label,
      kind(r),
      r.roles.map((x) => x.text + (x.stations !== undefined ? `, ${x.stations} station${x.stations === 1 ? '' : 's'}` : '') + (x.rssi !== null && x.rssi !== undefined ? `, ${Math.round(x.rssi)} dBm` : '')).join('; ') || 'listening',
      where(r),
      `${r.dbm} dBm`,
      `${r.count.tx} sent, ${r.count.rx} received, ${r.count.retries} repeated`,
    ])));
    frag.appendChild(el('h4', '', 'Between them'));
    if (!pairs.length) frag.appendChild(el('p', 'net-none', 'No two radios of the same kind are on the same band, so nobody hears anybody.'));
    else {
      const other = (p) => (p.same ? '' : p.a.ch !== p.b.ch ? ` (channel ${p.b.ch}, not ${p.a.ch})` : ` (${p.b.rate}, not ${p.a.rate})`);
      frag.appendChild(table(['From', 'To', 'Distance', 'Signal there', 'Signal back'], pairs.map((p) => [
        p.a.label, p.b.label + other(p), metres(p.metres),
        p.ab === null ? '' : bar(p.ab, p.b), bar(p.ba, p.a),
      ])));
      frag.appendChild(el('p', 'net-note', 'The signal follows from the distance between the parts on the bench: drag one and watch it change. WiFi: from about -67 dBm the fastest rates work; below about -90 dBm frames get lost and are repeated at slower rates; near -95 dBm the connection breaks. nRF24L01: a packet needs -82 dBm at 2 Mbit/s, -85 dBm at 1 Mbit/s and -94 dBm at 250 kbit/s. Two radios on different channels do not hear each other, however close they are.'));
    }
    if (cross.length) {
      frag.appendChild(el('h4', '', 'Sharing a frequency'));
      frag.appendChild(table(['Sender', 'In the band of', 'Distance', 'Arrives there at'], cross.map((c) => {
        const cell = el('span', 'net-level ' + (c.dbm >= c.rx.floor ? 'weak' : 'good'));
        cell.append(el('span', 'v', `${Math.round(c.dbm)} dBm`), el('span', 'r', c.dbm >= c.rx.floor ? 'in the way while it sends' : 'too weak to matter'));
        return [`${c.tx.label} (${c.tx.sys === 'nrf24' ? 'nRF24L01' : 'WiFi'} channel ${c.tx.ch})`, `${c.rx.label} (${kind(c.rx)} channel ${c.rx.ch})`, metres(c.tx.metres), cell];
      })));
      frag.appendChild(el('p', 'net-note', 'WiFi and the nRF24L01 use the same 2.4 GHz band and cannot read each other, so each is noise for the other. A WiFi signal is about 22 MHz wide around 2407 + 5 x channel MHz; an nRF24L01 signal is 1 or 2 MHz wide at 2400 + channel MHz. The level is what of the sender falls into the band of the receiver. Channels that do not overlap are not listed.'));
    }
    this.air.replaceChildren(frag);
  }

  // Called with every animation frame while the tab is open, and once when something changed.
  update(visible) {
    const sim = this.sim;
    const chip = this.chip();
    const state = chip ? chip.state : 'stopped';
    const addr = sim.boardAddress(chip);
    if (this.mode === 'browser') {
      const w = sim.wifiState(chip);
      const who = chip && sim.chipList.length > 1 ? chip.label : 'Board';
      let where;
      if (state === 'stopped') where = `${who} is off`;
      else if (state === 'sleeping') where = `${who} is in deep sleep`;
      else if (!w) where = `${who}: WiFi is off`;
      else if (w.sta && w.sta.ip) where = `${who} is at ${w.sta.ip} on “${w.sta.ssid}” · channel ${w.channel}, ${Math.round(w.sta.rssi)} dBm`;
      else if (w.ap) where = `${who} is at ${w.ap.ip}, its own network “${w.ap.ssid}” · channel ${w.channel}`;
      else if (w.sta && w.sta.state !== 'idle') where = `${who} is joining “${w.sta.ssid}”…`;
      else if (w.sta && w.sta.status === 'none') where = `${who} cannot find “${w.sta.ssid}”`;
      else if (w.sta && w.sta.status === 'failed') where = `${who}: the password was refused`;
      else where = `${who} is on no network`;
      if (this.where.textContent !== where) this.where.textContent = where;
      // the networks the request can go over
      const nets = sim.networks();
      const key = nets.map((n) => n.key + n.ssid).join('|');
      if (key !== this.viaKey) {
        this.viaKey = key;
        const keep = this.via.value;
        const opts = [['auto', 'Network: automatic'], ...nets.map((n) => [n.key, `${n.kind === 'router' ? 'Cable to' : 'WiFi of'} ${n.label}: “${n.ssid}”`])];
        this.via.replaceChildren(...opts.map(([v, t]) => { const o = el('option', '', t); o.value = v; return o; }));
        this.via.value = opts.some(([v]) => v === keep) ? keep : 'auto';
        this.via.hidden = nets.length < 2;
      }
      // the address field offers the board that is being looked at, until the user types one
      if (addr && !this.typed && document.activeElement !== this.input && this.input.value !== `http://${addr}/` && (!this.input.value || this.offered === this.input.value)) {
        this.input.value = this.offered = `http://${addr}/`;
      }
      this.renderLog();
    }
    if (this.cur && this.cur.state !== 'waiting') {
      const rec = this.cur;
      this.cur = null;
      this.render(rec);
    } else if (this.cur && sim.state === 'paused') this.setStatus('Waiting for the board… The simulation is paused.', '');
    if (visible && this.refresh && !this.cur && sim.state === 'running' && performance.now() >= this.refresh.at) this.go(this.refresh.url);
    if (visible && this.mode === 'packets') this.updateCapture();
    if (visible && this.mode === 'air') this.updateAir();
    if (visible && this.mode === 'mqtt') this.updateMqtt();
  }

  // Takes away the line that says how the last Publish of the form went.
  mqQuiet() {
    this.mqSaid.textContent = this.mqSaid.title = '';
    this.mqSaid.classList.remove('bad');
  }

  // A new sketch is on the board: forget the page of the old one.
  reset() {
    this.mqQuiet();
    this.cur = null;
    this.shown = null;
    this.refresh = null;
    this.url = '';
    this.typed = false;
    this.input.value = '';
    this.setStatus('', '');
    this.root.replaceChildren();
    this.showIntro();
    this.logKey = null;
    this.airKey = '';
  }
}

PG.net = { NetPanel, sanitize, cleanCss };

})(globalThis.PG = globalThis.PG || {});

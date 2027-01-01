// editor.js
// A small code editor: a transparent <textarea> on top of a highlighted <pre>.
// The textarea does the editing, so selection, undo and mobile keyboards behave
// natively; the <pre> underneath only paints colours.
// While you type, a list next to the caret offers what fits there (complete.js).
// Brackets and quotes come in pairs: typing one adds its partner, and the bracket next to
// the caret is marked together with the one it belongs to.

(function (PG) {
'use strict';

const { CONSTS, PIN_CONSTS, FLOAT_CONSTS, FUNCS, CLASSES, OBJECTS } = PG.api;

const KEYWORDS = new Set(['if', 'else', 'for', 'while', 'do', 'switch', 'case', 'default', 'break', 'continue', 'return',
  'const', 'static', 'volatile', 'unsigned', 'signed', 'enum', 'sizeof', 'true', 'false', 'nullptr', 'IRAM_ATTR', 'RTC_DATA_ATTR']);
const TYPES = new Set(['void', 'int', 'long', 'short', 'float', 'double', 'char', 'bool', 'boolean', 'byte', 'word', 'String', 'size_t',
  'uint8_t', 'int8_t', 'uint16_t', 'int16_t', 'uint32_t', 'int32_t', 'uint64_t', 'int64_t', 'auto', ...Object.keys(CLASSES)]);
const BUILTIN_FN = new Set([...Object.keys(FUNCS), 'setup', 'loop']);
const BUILTIN_CONST = new Set([...Object.keys(CONSTS), ...PIN_CONSTS, ...Object.keys(FLOAT_CONSTS)]);
const BUILTIN_OBJ = new Set(Object.keys(OBJECTS));

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
// Whether the character at `at` has a backslash in front of it that is not itself escaped.
const escaped = (s, at) => { let n = 0; while (at - n > 0 && s[at - n - 1] === '\\') n++; return n % 2 === 1; };

// The letter in front of an entry of the completion list.
const KIND_LETTER = { function: 'f', method: 'f', variable: 'v', field: 'v', constant: 'c', pin: 'p', object: 'o', class: 't', type: 't', keyword: 'k', header: 'h', directive: '#' };
const PAGE = 8;       // entries the list shows at once

// What is typed, and what the editor puts behind the caret to go with it.
const PAIRS = { '(': ')', '[': ']', '{': '}', '"': '"', "'": "'" };
const OPENERS = '([{', CLOSERS = ')]}';
const INDENT = '  ';

// 1 comment · 2 string, a raw string R"x( ... )x" over several lines included (3 is its marker) ·
// 4 preprocessor line · 5 number · 6 word
const TOKEN = /(\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$))|(\bR"([^\s()\\"]{0,16})\([\s\S]*?(?:\)\3"|(?![\s\S]))|"(?:[^"\\\n]|\\.)*"?|'(?:[^'\\\n]|\\.)*'?)|(^[ \t]*#[^\n]*)|(\b(?:0[xX][0-9a-fA-F]+|0[bB][01]+|\d+\.?\d*(?:[eE][+-]?\d+)?)[uUlLfF]*\b)|([A-Za-z_]\w*)/gm;

function highlight(code) {
  let out = '', last = 0;
  TOKEN.lastIndex = 0;
  let m;
  while ((m = TOKEN.exec(code))) {
    out += esc(code.slice(last, m.index));
    last = m.index + m[0].length;
    const text = esc(m[0]);
    if (m[1]) out += `<span class="t-com">${text}</span>`;
    else if (m[2]) out += `<span class="t-str">${text}</span>`;
    else if (m[4]) out += `<span class="t-pre">${text}</span>`;
    else if (m[5]) out += `<span class="t-num">${text}</span>`;
    else {
      const w = m[6];
      if (KEYWORDS.has(w)) out += `<span class="t-kw">${text}</span>`;
      else if (TYPES.has(w)) out += `<span class="t-type">${text}</span>`;
      else if (BUILTIN_CONST.has(w)) out += `<span class="t-const">${text}</span>`;
      else if (BUILTIN_FN.has(w) || BUILTIN_OBJ.has(w)) out += `<span class="t-fn">${text}</span>`;
      else out += text;
    }
    if (m[0].length === 0) TOKEN.lastIndex++;
  }
  return out + esc(code.slice(last));
}

class Editor {
  // getBoard returns the board the sketch is for, so the list offers the pin names it has.
  // getFiles returns the other files of the sketch, [{ name, code }]: what they declare is offered too.
  constructor(root, { onChange, onGutter, getBoard, getFiles } = {}) {
    this.root = root;
    this.onChange = onChange;
    this.onGutter = onGutter;
    this.getBoard = getBoard;
    this.getFiles = getFiles;
    root.classList.add('editor');
    root.innerHTML = `
      <div class="ed-gutter" aria-hidden="true" title="Click a line number to stop the sketch there (F9)"></div>
      <div class="ed-main">
        <div class="ed-cur" hidden></div>
        <div class="ed-band" hidden></div>
        <div class="ed-match" hidden></div>
        <div class="ed-match" hidden></div>
        <pre class="ed-hl" aria-hidden="true"><code></code></pre>
        <textarea id="code-input" class="ed-input" spellcheck="false" autocapitalize="off" autocomplete="off" autocorrect="off" wrap="off" aria-label="Sketch code" aria-autocomplete="list" aria-controls="ed-complete-list"></textarea>
      </div>`;
    this.gutter = root.querySelector('.ed-gutter');
    this.pre = root.querySelector('.ed-hl');
    this.codeEl = root.querySelector('.ed-hl code');
    this.ta = root.querySelector('.ed-input');
    this.band = root.querySelector('.ed-band');
    this.main = root.querySelector('.ed-main');
    this.cur = root.querySelector('.ed-cur');
    this.matchEls = [...root.querySelectorAll('.ed-match')];
    this.errorLine = null;
    this.warnLines = new Set();
    this.execLine = null;
    this.stopLine = null;
    this.breaks = new Set();
    this.lineCount = 0;

    this.ta.addEventListener('input', (e) => { this.paint(); this.afterInput(e); if (this.onChange) this.onChange(this.value); });
    this.ta.addEventListener('scroll', () => { this.syncScroll(); this.placeComplete(); });
    this.ta.addEventListener('keydown', (e) => this.onKey(e));
    this.ta.addEventListener('mousedown', () => this.closeComplete());
    this.ta.addEventListener('blur', () => this.closeComplete());
    window.addEventListener('resize', () => this.closeComplete());
    // the caret has moved: the line it is on and the bracket next to it are marked anew
    const moved = () => this.marksLater();
    for (const type of ['focus', 'blur', 'keyup', 'mouseup', 'select', 'selectionchange']) this.ta.addEventListener(type, moved);
    document.addEventListener('selectionchange', () => { if (document.activeElement === this.ta) moved(); });
    window.addEventListener('resize', moved);
    this.initComplete();
    this.gutter.addEventListener('click', (e) => {
      const ln = e.target.closest('.ln');
      if (ln && this.onGutter) this.onGutter(Number(ln.dataset.line));
    });
  }

  lineHeight() {
    if (!this.lh) this.lh = parseFloat(getComputedStyle(this.ta).lineHeight) || 19.4;
    return this.lh;
  }

  // The gap between the line numbers and the first column, as the style sheet sets it.
  padLeft() {
    if (this.pad === undefined) this.pad = parseFloat(getComputedStyle(this.ta).paddingLeft) || 0;
    return this.pad;
  }

  get value() { return this.ta.value; }
  set value(v) {
    this.closeComplete();
    this.ta.value = v;
    this.ta.scrollTop = 0;
    this.paint();
  }

  // How far the text is scrolled down, so a file can come back where it was left.
  get scrollTop() { return this.ta.scrollTop; }
  set scrollTop(y) { this.ta.scrollTop = y; this.syncScroll(); }

  // Puts the caret behind the last character: a file that was just made is ready to type in.
  focusEnd() {
    this.ta.focus();
    this.ta.setSelectionRange(this.ta.value.length, this.ta.value.length);
  }

  syncScroll() {
    this.pre.scrollTop = this.ta.scrollTop;
    this.pre.scrollLeft = this.ta.scrollLeft;
    this.gutter.scrollTop = this.ta.scrollTop;
    this.placeBand();
    this.placeMarks();
  }

  // The bar across the line where the sketch is waiting.
  placeBand() {
    this.band.hidden = !this.stopLine;
    if (!this.stopLine) return;
    const lh = this.lineHeight();
    this.band.style.height = lh + 'px';
    this.band.style.transform = `translateY(${10 + (this.stopLine - 1) * lh - this.ta.scrollTop}px)`;
  }

  paint() {
    const code = this.ta.value;
    // the trailing newline keeps the last empty line tall in the <pre>
    this.codeEl.innerHTML = highlight(code) + '\n';
    const lines = code.split('\n').length;
    if (lines !== this.lineCount) {
      this.lineCount = lines;
      let html = '';
      for (let i = 1; i <= lines; i++) html += `<div class="ln" data-line="${i}">${i}</div>`;
      this.gutter.innerHTML = html + '<div class="ln-pad"></div>';
      this.marked = null;
    }
    this.markLines();
    this.syncScroll();
  }

  markLines() {
    const key = `${this.errorLine}|${this.execLine}|${[...this.warnLines].join(',')}|${[...this.breaks].join(',')}`;
    if (this.marked === key) return;
    this.marked = key;
    for (const ln of this.gutter.querySelectorAll('.ln.err, .ln.exec, .ln.warn, .ln.bp')) ln.classList.remove('err', 'exec', 'warn', 'bp');
    const mark = (line, cls) => {
      const ln = line && this.gutter.children[line - 1];
      if (ln && ln.classList.contains('ln')) ln.classList.add(cls);
    };
    for (const w of this.warnLines) mark(w, 'warn');
    for (const b of this.breaks) mark(b, 'bp');
    mark(this.execLine, 'exec');
    mark(this.errorLine, 'err');
  }

  setError(line) { this.errorLine = line || null; this.markLines(); }
  setWarnings(lines) { this.warnLines = new Set(lines); this.markLines(); }
  setExecLine(line) { if (line !== this.execLine) { this.execLine = line || null; this.markLines(); } }
  setBreaks(lines) { this.breaks = new Set(lines); this.markLines(); }

  // Marks the whole line the sketch is waiting on, and scrolls it into view once.
  setStopLine(line) {
    line = line || null;
    if (line === this.stopLine) return;
    this.stopLine = line;
    if (line) {
      const lh = this.lineHeight();
      const y = 10 + (line - 1) * lh;
      if (y < this.ta.scrollTop + lh || y > this.ta.scrollTop + this.ta.clientHeight - 3 * lh) {
        this.ta.scrollTop = Math.max(0, y - this.ta.clientHeight / 3);
      }
    }
    this.syncScroll();
  }

  caretLine() { return this.ta.value.slice(0, this.ta.selectionStart).split('\n').length; }

  // Scrolls a line into view and puts the caret there.
  goToLine(line) {
    const lines = this.ta.value.split('\n');
    let pos = 0;
    for (let i = 0; i < Math.min(line - 1, lines.length); i++) pos += lines[i].length + 1;
    this.ta.focus();
    this.ta.setSelectionRange(pos, pos + (lines[line - 1] || '').length);
    const lh = parseFloat(getComputedStyle(this.ta).lineHeight) || 20;
    this.ta.scrollTop = Math.max(0, (line - 4) * lh);
    this.syncScroll();
  }

  insert(text) {
    // execCommand keeps the browser's own undo history intact
    this.ta.focus();
    let ok = false;
    this.inserting = true;      // not typed by hand: the completion list stays out of it
    try { ok = document.execCommand('insertText', false, text); } catch (_) { ok = false; }
    this.inserting = false;
    if (!ok) {
      const { selectionStart: a, selectionEnd: b } = this.ta;
      this.ta.setRangeText(text, a, b, 'end');
      this.ta.dispatchEvent(new Event('input', { bubbles: true }));
    }
  }

  // Takes out what is selected. Like insert(), it stays in the browser's undo history.
  remove() {
    this.ta.focus();
    let ok = false;
    try { ok = document.execCommand('delete'); } catch (_) { ok = false; }
    if (!ok) {
      const { selectionStart: a, selectionEnd: b } = this.ta;
      this.ta.setRangeText('', a, b, 'end');
      this.ta.dispatchEvent(new Event('input', { bubbles: true }));
    }
  }

  // Scrolls just far enough for a place in the sketch to show. Moving the caret from the
  // script does not do that by itself.
  reveal(pos) {
    const ta = this.ta;
    this.syncScroll();
    const at = this.charBox(pos);
    const box = ta.getBoundingClientRect();
    const lh = this.lineHeight();
    const pad = this.padLeft();
    if (at.x < box.left + pad) ta.scrollLeft = Math.max(0, ta.scrollLeft - (box.left + pad - at.x));
    else if (at.x > box.left + ta.clientWidth - 24) ta.scrollLeft += at.x - (box.left + ta.clientWidth - 24);
    if (at.top < box.top + lh) ta.scrollTop = Math.max(0, ta.scrollTop - (box.top + lh - at.top));
    else if (at.bottom > box.top + ta.clientHeight - lh) ta.scrollTop += at.bottom - (box.top + ta.clientHeight - lh);
    this.syncScroll();
  }

  /* ---------------------------------------------------------------- */
  /* Brackets and quotes                                              */
  /* ---------------------------------------------------------------- */

  // The comments and strings of the sketch, [{ from, to, kind, closed }], in their order.
  // A bracket inside one of them is text, not a bracket.
  spans(value) {
    if (this.spanOf === value) return this.spanList;
    const list = [];
    TOKEN.lastIndex = 0;
    let m;
    while ((m = TOKEN.exec(value))) {
      const text = m[0];
      if (m[1]) list.push({ from: m.index, to: m.index + text.length, kind: 'comment', closed: text[1] === '*' && text.length >= 4 && text.endsWith('*/') });
      else if (m[2]) {
        const raw = text[0] === 'R';
        const closed = raw ? text.length >= 5 && text.endsWith(')' + (m[3] || '') + '"')
          : text.length >= 2 && text.endsWith(text[0]) && !escaped(text, text.length - 1);
        list.push({ from: m.index, to: m.index + text.length, kind: 'string', closed });
      }
      if (!text.length) TOKEN.lastIndex++;
    }
    this.spanOf = value;
    this.spanList = list;
    this.spanMask = null;
    return list;
  }

  // What the caret is in: 'code', a 'string' or a 'comment'.
  contextAt(value, pos) {
    for (const s of this.spans(value)) {
      if (s.from >= pos) break;
      if (pos < s.to || (pos === s.to && !s.closed)) return s.kind;
    }
    // a line for the preprocessor is one piece to the highlighter: its strings are found here
    const lineStart = value.lastIndexOf('\n', pos - 1) + 1;
    const before = value.slice(lineStart, pos);
    if (!/^[ \t]*#/.test(before)) return 'code';
    let quote = '';
    for (let i = 0; i < before.length; i++) {
      const c = before[i];
      if (quote) { if (c === '\\') i++; else if (c === quote) quote = ''; }
      else if (c === '"' || c === "'") quote = c;
      else if (c === '/' && before[i + 1] === '/') return 'comment';
    }
    return quote ? 'string' : 'code';
  }

  // The bracket that belongs to the one at `at`, or -1.
  matchOf(value, at) {
    const list = this.spans(value);
    if (!this.spanMask) {
      this.spanMask = new Uint8Array(value.length);
      for (const s of list) this.spanMask.fill(1, s.from, s.to);
    }
    const mask = this.spanMask;
    if (mask[at]) return -1;
    const ch = value[at];
    const opens = OPENERS.includes(ch);
    const open = opens ? ch : OPENERS[CLOSERS.indexOf(ch)];
    const close = PAIRS[open];
    const step = opens ? 1 : -1;
    let depth = 0;
    for (let i = at; i >= 0 && i < value.length; i += step) {
      const c = value[i];
      if ((c !== open && c !== close) || mask[i]) continue;
      depth += c === open ? 1 : -1;
      if (!depth) return i;
    }
    return -1;
  }

  // The bracket at the caret and its partner, [at, partner], or null. The one in front of
  // the caret comes first, as that is the one that was just typed.
  bracketPair(value, pos) {
    for (const at of [pos - 1, pos]) {
      const ch = value[at];
      if (!ch || !(OPENERS.includes(ch) || CLOSERS.includes(ch))) continue;
      const other = this.matchOf(value, at);
      if (other >= 0) return [at, other];
    }
    return null;
  }

  marksLater() {
    if (this.marksDue) return;
    this.marksDue = requestAnimationFrame(() => { this.marksDue = 0; this.placeMarks(); });
  }

  // The tint on the line the caret is in, and the frames around a pair of brackets.
  placeMarks() {
    const ta = this.ta;
    const { selectionStart: a, selectionEnd: b, value } = ta;
    const on = document.activeElement === ta && a === b;
    this.cur.hidden = !on;
    let pair = null;
    if (on) {
      const lh = this.lineHeight();
      let line = 0;
      for (let i = value.indexOf('\n'); i >= 0 && i < a; i = value.indexOf('\n', i + 1)) line++;
      this.cur.style.height = lh + 'px';
      this.cur.style.transform = `translateY(${10 + line * lh - ta.scrollTop}px)`;
      pair = this.bracketPair(value, a);
    }
    const frame = pair && this.main.getBoundingClientRect();
    this.matchEls.forEach((el, i) => {
      const rect = pair && this.glyphRect(pair[i]);
      el.hidden = !rect;
      if (!rect) return;
      el.style.width = rect.width + 'px';
      el.style.height = rect.height + 'px';
      el.style.transform = `translate(${rect.left - frame.left}px, ${rect.top - frame.top}px)`;
    });
  }

  // A bracket or a quote was typed. Returns true when the key is used up.
  pairKey(key, a, b, value) {
    const ta = this.ta;
    const close = PAIRS[key];
    if (a !== b) {
      // around what is selected, which stays selected
      if (!close) return false;
      this.insert(key + value.slice(a, b) + close);
      ta.setSelectionRange(a + 1, b + 1);
      return true;
    }
    const next = value[a] || '';
    const lineStart = value.lastIndexOf('\n', a - 1) + 1;
    const before = value.slice(lineStart, a);
    const include = /^[ \t]*#[ \t]*include\b/.test(before);
    const quote = key === '"' || key === "'";
    const where = this.contextAt(value, a);

    // the partner is there already: the caret steps over it
    if (next === key && (CLOSERS.includes(key) || (key === '>' && include) || (quote && where === 'string' && !escaped(value, a)))) {
      this.closeComplete();
      ta.setSelectionRange(a + 1, a + 1);
      this.marksLater();
      return true;
    }

    // no partner in front of a word, inside a string, or for an apostrophe in a comment
    let pair = '';
    if (include) { if ((key === '<' || key === '"') && /include[ \t]*$/.test(before)) pair = key === '<' ? '<>' : '""'; }
    else if (close && where !== 'string' && (!quote || (where === 'code' && !/[\w"'\\]/.test(value[a - 1] || '')))) pair = key + close;
    if (!pair || (next && !/[\s)\]};,]/.test(next))) return false;
    const manual = this.ac ? this.ac.manual : false;
    this.insert(pair);
    ta.setSelectionRange(a + 1, a + 1);
    this.complete(manual);
    return true;
  }

  // Backspace with nothing selected. Returns true when the key is used up.
  backspace(a, value) {
    const ta = this.ta;
    const prev = value[a - 1], next = value[a];
    // a pair with nothing in it goes as one
    let empty = !!prev && OPENERS.includes(prev) && PAIRS[prev] === next;
    if (!empty && (prev === '"' || prev === "'") && next === prev) empty = this.spans(value).some((s) => s.from === a - 1 && s.to === a + 1);
    if (empty) {
      ta.setSelectionRange(a - 1, a + 1);
      this.remove();
      return true;
    }
    // in the indent, one step at a time
    const lineStart = value.lastIndexOf('\n', a - 1) + 1;
    const lead = value.slice(lineStart, a);
    if (lead.length >= INDENT.length && /^ +$/.test(lead)) {
      ta.setSelectionRange(a - (lead.length % INDENT.length || INDENT.length), a);
      this.remove();
      return true;
    }
    return false;
  }

  // Alt+Up and Alt+Down carry the lines of the selection past their neighbour. With Shift
  // they leave a copy behind.
  moveLines(dir, copy) {
    const ta = this.ta;
    const { selectionStart: a, selectionEnd: b, value } = ta;
    const from = value.lastIndexOf('\n', a - 1) + 1;
    // a selection that ends at the start of a line does not take that line along
    let to = value.indexOf('\n', b > a && value[b - 1] === '\n' ? b - 1 : b);
    if (to < 0) to = value.length;
    const block = value.slice(from, to);
    let shift = 0;
    if (copy) {
      ta.setSelectionRange(to, to);
      this.insert('\n' + block);
      if (dir > 0) shift = block.length + 1;
    } else if (dir < 0) {
      if (!from) return;
      const start = from >= 2 ? value.lastIndexOf('\n', from - 2) + 1 : 0;
      const neighbour = value.slice(start, from - 1);
      ta.setSelectionRange(start, to);
      this.insert(block + '\n' + neighbour);
      shift = -(neighbour.length + 1);
    } else {
      if (to === value.length) return;
      let end = value.indexOf('\n', to + 1);
      if (end < 0) end = value.length;
      const neighbour = value.slice(to + 1, end);
      ta.setSelectionRange(from, end);
      this.insert(neighbour + '\n' + block);
      shift = neighbour.length + 1;
    }
    ta.setSelectionRange(a + shift, b + shift);
    this.reveal(dir > 0 ? b + shift : a + shift);
  }

  onKey(e) {
    const ta = this.ta;
    const { selectionStart: a, selectionEnd: b, value } = ta;

    if (this.ac && this.completeKey(e)) return;
    if (e.ctrlKey && !e.metaKey && !e.altKey && (e.code === 'Space' || e.key === ' ')) {
      e.preventDefault();
      this.complete(true);
      return;
    }

    if (e.key === 'F9') {
      e.preventDefault();
      if (this.onGutter) this.onGutter(this.caretLine());
      return;
    }

    if (e.key === 'Tab') {
      e.preventDefault();
      const lineStart = value.lastIndexOf('\n', a - 1) + 1;
      if (a === b && !e.shiftKey) { this.insert('  '); return; }
      // indent or outdent every selected line
      const block = value.slice(lineStart, b);
      const changed = e.shiftKey ? block.replace(/^ {1,2}/gm, '') : block.replace(/^/gm, '  ');
      ta.setSelectionRange(lineStart, b);
      this.insert(changed);
      ta.setSelectionRange(lineStart, lineStart + changed.length);
      return;
    }

    if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      const lineStart = value.lastIndexOf('\n', a - 1) + 1;
      const line = value.slice(lineStart, a);
      const indent = /^[ \t]*/.exec(line)[0];
      const opens = /[{(\[]\s*$/.test(line);
      // between a pair of brackets: the closing one moves to a line of its own
      const closes = opens && value[b] === PAIRS[line.trimEnd().slice(-1)];
      if (opens && closes) {
        this.insert('\n' + indent + '  \n' + indent);
        const pos = a + 1 + indent.length + 2;
        ta.setSelectionRange(pos, pos);
        this.reveal(pos);
      } else {
        this.insert('\n' + indent + (opens ? '  ' : ''));
      }
      return;
    }

    // A character is being typed. AltGr, which many keyboards need for { and [, arrives as Ctrl+Alt.
    const typing = e.key.length === 1 && !e.isComposing && !e.metaKey && !(e.ctrlKey && !e.altKey);
    if (typing && this.pairKey(e.key, a, b, value)) { e.preventDefault(); return; }

    if (e.key === 'Backspace' && a === b && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if (this.backspace(a, value)) e.preventDefault();
      return;
    }

    if (e.key === 'Home' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      // to the first letter of the line, and from there to the very start
      e.preventDefault();
      const focus = a !== b && ta.selectionDirection !== 'backward' ? b : a;
      const anchor = focus === a ? b : a;
      const lineStart = value.lastIndexOf('\n', focus - 1) + 1;
      const first = lineStart + /^[ \t]*/.exec(value.slice(lineStart))[0].length;
      const to = focus === first ? lineStart : first;
      if (e.shiftKey) ta.setSelectionRange(Math.min(anchor, to), Math.max(anchor, to), to < anchor ? 'backward' : 'forward');
      else ta.setSelectionRange(to, to);
      this.reveal(to);
      return;
    }

    if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && e.altKey && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      this.moveLines(e.key === 'ArrowDown' ? 1 : -1, e.shiftKey);
      return;
    }

    if (typing && e.key === '}' && a === b) {
      // a closing brace on an otherwise empty line steps back one level
      const lineStart = value.lastIndexOf('\n', a - 1) + 1;
      const line = value.slice(lineStart, a);
      if (/^[ \t]+$/.test(line) && line.length >= 2) {
        e.preventDefault();
        ta.setSelectionRange(a - 2, a);
        this.insert('}');
      }
      return;
    }

    if (e.key === '/' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      const lineStart = value.lastIndexOf('\n', a - 1) + 1;
      let lineEnd = value.indexOf('\n', b);
      if (lineEnd < 0) lineEnd = value.length;
      const block = value.slice(lineStart, lineEnd);
      const all = block.split('\n').every((l) => /^\s*\/\//.test(l) || !l.trim());
      const changed = all ? block.replace(/^(\s*)\/\/ ?/gm, '$1') : block.replace(/^(\s*)(?=\S)/gm, '$1// ');
      ta.setSelectionRange(lineStart, lineEnd);
      this.insert(changed);
      ta.setSelectionRange(lineStart, lineStart + changed.length);
    }
  }

  /* ---------------------------------------------------------------- */
  /* Completion                                                       */
  /* ---------------------------------------------------------------- */

  // The list lives in <body>, so the edge of the editor does not cut it off.
  initComplete() {
    const box = document.createElement('div');
    box.className = 'ed-complete';
    box.hidden = true;
    box.innerHTML = '<ul id="ed-complete-list" role="listbox" aria-label="Suggestions"></ul><div class="ac-doc" hidden></div>';
    document.body.appendChild(box);
    this.acBox = box;
    this.acList = box.firstChild;
    this.acDoc = box.lastChild;
    this.ac = null;            // { from, to, typed, items, member, index, manual } while the list is open
    // a click must not take the caret out of the sketch
    box.addEventListener('mousedown', (e) => e.preventDefault());
    box.addEventListener('click', (e) => {
      const li = e.target.closest('li');
      if (li && this.ac) this.acceptComplete(Number(li.dataset.i));
    });
  }

  // After every change of the text: typing opens the list or narrows it, deleting narrows it,
  // and anything else (paste, undo, an example being loaded) closes it.
  afterInput(e) {
    const type = (e && e.inputType) || '';
    const typed = !this.inserting && (type === 'insertText' || type === 'insertCompositionText');
    if (typed) this.complete(this.ac ? this.ac.manual : false);
    else if (this.ac && type.startsWith('delete')) this.complete(this.ac.manual, true);
    else this.closeComplete();
  }

  // Asks what fits at the caret and shows it. manual: asked for with Ctrl+Space.
  // deleting: the list is open and a character was just removed.
  complete(manual, deleting) {
    const { selectionStart: a, selectionEnd: b, value } = this.ta;
    const open = !!this.ac;
    const r = a === b ? PG.complete.suggest(value, a, { board: this.getBoard && this.getBoard(), files: this.getFiles && this.getFiles(), manual, open }) : null;
    // deleting back past the word the list was for closes it, and so does deleting all of
    // a word the list was asked for
    if (!r || (deleting && (r.from !== this.ac.from || (manual && !r.typed && !r.member)))) { this.closeComplete(); return; }
    this.ac = { ...r, index: 0, manual };
    const mark = (label) => {
      const at = r.typed ? label.toLowerCase().indexOf(r.typed.toLowerCase()) : -1;
      if (at < 0) return esc(label);
      return `${esc(label.slice(0, at))}<b>${esc(label.slice(at, at + r.typed.length))}</b>${esc(label.slice(at + r.typed.length))}`;
    };
    this.acList.innerHTML = r.items.map((it, i) =>
      `<li id="ed-ac-${i}" role="option" data-i="${i}" aria-selected="false"><i class="k-${it.kind}">${KIND_LETTER[it.kind] || ''}</i><span>${mark(it.label)}</span><small>${esc(it.detail || '')}</small></li>`).join('');
    this.acBox.hidden = false;
    this.acList.scrollTop = 0;
    this.selectComplete(0);
    this.placeComplete();
  }

  closeComplete() {
    if (!this.ac) return;
    this.ac = null;
    this.acBox.hidden = true;
    this.acList.innerHTML = '';
    this.ta.removeAttribute('aria-activedescendant');
  }

  selectComplete(index) {
    const ac = this.ac;
    const old = this.acList.children[ac.index];
    if (old) { old.classList.remove('sel'); old.setAttribute('aria-selected', 'false'); }
    ac.index = Math.max(0, Math.min(ac.items.length - 1, index));
    const li = this.acList.children[ac.index];
    li.classList.add('sel');
    li.setAttribute('aria-selected', 'true');
    this.ta.setAttribute('aria-activedescendant', li.id);
    // keep the selected entry inside the part of the list that shows
    const list = this.acList;
    if (li.offsetTop < list.scrollTop) list.scrollTop = li.offsetTop - 3;
    else if (li.offsetTop + li.offsetHeight > list.scrollTop + list.clientHeight) list.scrollTop = li.offsetTop + li.offsetHeight - list.clientHeight + 3;

    const it = ac.items[ac.index];
    this.acDoc.hidden = !(it.sig || it.doc);
    this.acDoc.innerHTML = (it.sig ? `<code>${esc(it.sig)}</code>` : '') + (it.doc ? `<p>${esc(it.doc)}</p>` : '');
    // the note under the list changes height, and a list above the caret has to stay there
    if (this.acAbove) this.placeComplete();
  }

  // Puts the selected entry in place of what was typed.
  acceptComplete(index) {
    const { from, to, items } = this.ac;
    const it = items[index];
    this.closeComplete();
    let text = it.insert;
    const next = this.ta.value[to] || '';
    if (next === '(') text = text.replace(/\(\)?$/, '');      // the bracket is there already
    // a call gets both of its brackets, and the caret goes between them
    const call = text.endsWith('(') && (!next || /[\s)\]};,]/.test(next));
    this.ta.setSelectionRange(from, to);
    this.insert(call ? text + ')' : text);
    const end = from + text.length;
    if (call) this.ta.setSelectionRange(end, end);
    // a header between < > or quotes that are there already: the caret leaves them
    else if (it.kind === 'header' && /[>"]/.test(this.ta.value[end] || '')) this.ta.setSelectionRange(end + 1, end + 1);
    if (it.then) this.complete(false);        // #include <  goes straight on to the headers
  }

  // The keys the open list takes for itself. Returns true when the key is used up.
  completeKey(e) {
    const ac = this.ac;
    const plain = !e.ctrlKey && !e.metaKey && !e.altKey;
    const n = ac.items.length;
    switch (e.key) {
      case 'ArrowDown': if (!plain) break; e.preventDefault(); this.selectComplete((ac.index + 1) % n); return true;
      case 'ArrowUp': if (!plain) break; e.preventDefault(); this.selectComplete((ac.index + n - 1) % n); return true;
      case 'PageDown': e.preventDefault(); this.selectComplete(ac.index + PAGE); return true;
      case 'PageUp': e.preventDefault(); this.selectComplete(ac.index - PAGE); return true;
      case 'Escape': e.preventDefault(); e.stopPropagation(); this.closeComplete(); return true;
      case 'Enter': case 'Tab': {
        if (!plain || e.shiftKey) break;
        // nothing to add: the key does what it always does
        if (ac.items[ac.index].insert === ac.typed) break;
        e.preventDefault();
        this.acceptComplete(ac.index);
        return true;
      }
      case 'Shift': case 'Control': case 'Alt': case 'Meta': case 'CapsLock': return false;
      default:
        // typing goes on and narrows the list; anything else moves the caret away from it
        if (e.key.length === 1 || e.key === 'Backspace' || e.key === 'Delete' || e.key === 'Process' || e.key === 'Unidentified') return false;
    }
    this.closeComplete();
    return false;
  }

  // The box a character of the sketch takes up on the screen, or null when it has none.
  // The <pre> under the textarea holds the same text in the same place, so it is asked.
  glyphRect(i) {
    const walker = document.createTreeWalker(this.codeEl, NodeFilter.SHOW_TEXT);
    let node, left = i;
    while ((node = walker.nextNode()) && left >= node.length) left -= node.length;
    if (!node) return null;
    const range = document.createRange();
    range.setStart(node, left);
    range.setEnd(node, left + 1);
    const rect = range.getClientRects()[0];
    return rect && rect.height ? rect : null;
  }

  // Where the caret would be in front of a character: { x, top, bottom }.
  charBox(pos) {
    const code = this.ta.value;
    const lineStart = code.lastIndexOf('\n', pos - 1) + 1;
    const end = pos < code.length && code[pos] !== '\n';
    const a = end ? pos : pos - 1;
    if (a >= lineStart) {
      const rect = this.glyphRect(a);
      if (rect) return { x: end ? rect.left : rect.right, top: rect.top, bottom: rect.bottom };
    }
    // an empty line, or a browser that does not answer: count lines and columns
    const box = this.pre.getBoundingClientRect();
    const lh = this.lineHeight();
    if (!this.cw) {
      const probe = document.createElement('span');
      probe.textContent = '0'.repeat(40);
      this.codeEl.appendChild(probe);
      this.cw = probe.getBoundingClientRect().width / 40 || 7.5;
      probe.remove();
    }
    const cols = code.slice(lineStart, pos).replace(/\t/g, '  ').length;
    const top = box.top + 10 + (code.slice(0, pos).split('\n').length - 1) * lh - this.ta.scrollTop;
    return { x: box.left + this.padLeft() + cols * this.cw - this.ta.scrollLeft, top, bottom: top + lh };
  }

  // Under the word being typed, its entries in line with the word; above it when there is no room below.
  placeComplete() {
    if (!this.ac) return;
    const box = this.acBox;
    const at = this.charBox(this.ac.from);
    const ed = this.ta.getBoundingClientRect();
    if (at.bottom < ed.top || at.top > ed.bottom) { this.closeComplete(); return; }     // scrolled out of sight
    const w = box.offsetWidth, h = box.offsetHeight;
    const vw = document.documentElement.clientWidth, vh = document.documentElement.clientHeight;
    const lead = this.acList.firstChild ? this.acList.firstChild.children[1].offsetLeft : 0;
    this.acAbove = at.bottom + 4 + h > vh && at.top - 4 - h >= 0;
    box.style.left = Math.max(4, Math.min(vw - w - 4, at.x - lead - 1)) + 'px';
    box.style.top = (this.acAbove ? at.top - 4 - h : at.bottom + 4) + 'px';
  }
}

PG.editor = { highlight, Editor };
})(globalThis.PG = globalThis.PG || {});

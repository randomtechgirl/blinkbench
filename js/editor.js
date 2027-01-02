// editor.js
// A small code editor: a transparent <textarea> on top of a highlighted <pre>.
// The textarea does the editing, so selection, undo and mobile keyboards behave
// natively; the <pre> underneath only paints colours.
// While you type, a list next to the caret offers what fits there (complete.js).
// Brackets and quotes come in pairs: typing one adds its partner, and the bracket next to
// the caret is marked together with the one it belongs to.
// Ctrl+F opens a bar under the text that finds, and replaces, in the file that is open.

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
// Find and replace have other keys on a Mac, where Cmd+H hides the window.
const MAC = /Mac|iPhone|iPad/.test((typeof navigator !== 'undefined' && navigator.platform) || '');
const wordChar = (c) => !!c && /\w/.test(c);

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
  // files is what the find bar needs to look through more than the open file:
  //   list(scope) -> [{ board, label, name, code, here }], scope 'sketch' or 'bench'; here marks the open file
  //   open(board, name) puts a file into the editor, write(board, name, code) changes one that is not open
  // onReference(id) opens the Reference at an entry, say(text) shows a short message.
  constructor(root, { onChange, onGutter, onGutterMore, getBoard, getFiles, files, onReference, say } = {}) {
    this.root = root;
    this.onChange = onChange;
    this.onGutter = onGutter;
    this.onGutterMore = onGutterMore;      // Shift+click, right click or Shift+F9: the condition of a breakpoint
    this.getBoard = getBoard;
    this.getFiles = getFiles;
    this.files = files || null;
    this.onReference = onReference;
    this.say = say || (() => {});
    root.classList.add('editor');
    root.innerHTML = `
      <div class="ed-gutter" aria-hidden="true" title="Click a line number to stop the sketch there (F9). Right click or Shift+click: stop there on a condition (Shift+F9)"></div>
      <div class="ed-main">
        <div class="ed-cur" hidden></div>
        <div class="ed-band" hidden></div>
        <div class="ed-match" hidden></div>
        <div class="ed-match" hidden></div>
        <pre class="ed-finds" aria-hidden="true"><code></code></pre>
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
    this.breakNotes = new Map();   // line -> the condition of its breakpoint, as the marker's hint says it
    this.lineCount = 0;

    this.ta.addEventListener('input', (e) => {
      this.paint(); this.afterInput(e);
      // the text before this change goes along: the breakpoints follow their lines by it
      const was = this.before;
      this.before = this.value;
      if (this.onChange) this.onChange(this.value, was);
    });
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
    this.initFind();
    this.initHover();
    this.gutter.addEventListener('click', (e) => {
      const ln = e.target.closest('.ln');
      if (!ln) return;
      if (e.shiftKey && this.onGutterMore) this.onGutterMore(Number(ln.dataset.line));
      else if (this.onGutter) this.onGutter(Number(ln.dataset.line));
    });
    this.gutter.addEventListener('contextmenu', (e) => {
      const ln = e.target.closest('.ln');
      if (!ln || !this.onGutterMore) return;
      e.preventDefault();
      this.onGutterMore(Number(ln.dataset.line));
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
    this.hideHover();
    this.ta.value = v;
    this.before = this.ta.value;
    this.ta.scrollTop = 0;
    this.paint();
  }

  // How far the text is scrolled down, so a file can come back where it was left.
  get scrollTop() { return this.ta.scrollTop; }
  set scrollTop(y) { this.ta.scrollTop = y; this.syncScroll(); }

  // Back to typing, with the caret where it was.
  focus() { this.ta.focus(); }

  // Puts the caret behind the last character: a file that was just made is ready to type in.
  focusEnd() {
    this.ta.focus();
    this.ta.setSelectionRange(this.ta.value.length, this.ta.value.length);
  }

  syncScroll() {
    this.pre.scrollTop = this.ta.scrollTop;
    this.pre.scrollLeft = this.ta.scrollLeft;
    this.findPre.scrollTop = this.ta.scrollTop;
    this.findPre.scrollLeft = this.ta.scrollLeft;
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
    if (this.finding) this.findRefresh(false);
    this.syncScroll();
  }

  markLines() {
    const key = `${this.errorLine}|${this.execLine}|${[...this.warnLines].join(',')}|${[...this.breaks].join(',')}|${[...this.breakNotes].join(';')}`;
    if (this.marked === key) return;
    this.marked = key;
    for (const ln of this.gutter.querySelectorAll('.ln.err, .ln.exec, .ln.warn, .ln.bp')) { ln.classList.remove('err', 'exec', 'warn', 'bp', 'bpc'); ln.removeAttribute('title'); }
    const mark = (line, cls) => {
      const ln = line && this.gutter.children[line - 1];
      if (ln && ln.classList.contains('ln')) ln.classList.add(cls);
    };
    for (const w of this.warnLines) mark(w, 'warn');
    for (const b of this.breaks) mark(b, 'bp');
    // a breakpoint with a condition looks different and says its condition
    for (const [line, note] of this.breakNotes) {
      const ln = this.breaks.has(line) && this.gutter.children[line - 1];
      if (ln && ln.classList.contains('ln')) { ln.classList.add('bpc'); ln.title = note; }
    }
    mark(this.execLine, 'exec');
    mark(this.errorLine, 'err');
  }

  setError(line) { this.errorLine = line || null; this.markLines(); }
  setWarnings(lines) { this.warnLines = new Set(lines); this.markLines(); }
  setExecLine(line) { if (line !== this.execLine) { this.execLine = line || null; this.markLines(); } }
  // notes: for the breakpoints with a condition, Map(line -> the text of the marker's hint)
  setBreaks(lines, notes) { this.breaks = new Set(lines); this.breakNotes = new Map(notes || []); this.markLines(); }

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
    if (this.findKey(e)) return;
    if (e.key === 'Escape' && this.finding) { e.preventDefault(); this.closeFind(); return; }
    // F1: what the name at the caret is; once more, its entry in the Reference
    if (e.key === 'F1' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
      e.preventDefault();
      this.closeComplete();
      if (this.hover && this.hover.ref) this.hoverReference();
      else if (!this.hover && !this.showHover(a, true)) this.say('Nothing is known about the name at the caret.');
      return;
    }
    if (e.shiftKey && e.altKey && !e.ctrlKey && !e.metaKey && e.code === 'KeyF') { e.preventDefault(); this.formatCode(); return; }
    if (e.ctrlKey && !e.metaKey && !e.altKey && (e.code === 'Space' || e.key === ' ')) {
      e.preventDefault();
      this.complete(true);
      return;
    }

    if (e.key === 'F9') {
      e.preventDefault();
      if (e.shiftKey && this.onGutterMore) this.onGutterMore(this.caretLine());
      else if (this.onGutter) this.onGutter(this.caretLine());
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
  /* Find and replace                                                 */
  /* ---------------------------------------------------------------- */

  // The bar sits under the text, so it covers none of it. The matches are painted on a
  // layer of their own below the colours: the same text, with only the matches filled in.
  initFind() {
    this.findPre = this.root.querySelector('.ed-finds');
    this.findCode = this.findPre.firstChild;
    const bar = document.createElement('div');
    bar.className = 'ed-find';
    bar.hidden = true;
    bar.setAttribute('role', 'search');
    bar.setAttribute('aria-label', 'Find in this file');
    const arrow = (d) => `<svg viewBox="0 0 16 16" aria-hidden="true" class="stroke"><path d="${d}"/></svg>`;
    bar.innerHTML = `
      <div class="ed-find-row">
        <button class="btn small icon toggle" data-find="swap" aria-pressed="false" title="Replace (${MAC ? 'Cmd+Alt+F' : 'Ctrl+H'})" aria-label="Replace">${arrow('M6 3.5 10.5 8 6 12.5')}</button>
        <input class="ed-find-q" type="text" placeholder="Find" aria-label="Find in this file" autocomplete="off" autocapitalize="off" spellcheck="false">
        <span class="ed-find-n" role="status"></span>
        <button class="btn small icon toggle" data-find="case" aria-pressed="false" title="Match case" aria-label="Match case">Aa</button>
        <button class="btn small icon toggle" data-find="word" aria-pressed="false" title="Whole words only" aria-label="Whole words only"><span class="ed-find-word">ab</span></button>
        <button class="btn small toggle" data-find="sketch" aria-pressed="false" title="Look in every file of this sketch" hidden>All files</button>
        <button class="btn small toggle" data-find="bench" aria-pressed="false" title="Look in the sketches of all boards" hidden>All boards</button>
        <button class="btn small icon" data-find="prev" title="Previous match (Shift+Enter)" aria-label="Previous match">${arrow('M8 13V3.5M4 7.2l4-4 4 4')}</button>
        <button class="btn small icon" data-find="next" title="Next match (Enter)" aria-label="Next match">${arrow('M8 3v9.5M4 8.8l4 4 4-4')}</button>
        <button class="btn small icon" data-find="close" title="Close (Esc)" aria-label="Close the find bar">${arrow('M4 4l8 8M12 4l-8 8')}</button>
      </div>
      <div class="ed-find-row ed-find-rep" hidden>
        <input class="ed-find-r" type="text" placeholder="Replace with" aria-label="Replace with" autocomplete="off" autocapitalize="off" spellcheck="false">
        <button class="btn small" data-find="one" title="Replace this match and go to the next (Enter)">Replace</button>
        <button class="btn small" data-find="all" title="Replace every match in this file">Replace all</button>
        <button class="btn small" data-find="back" title="Put back what Replace all changed in the files" hidden>Undo</button>
      </div>`;
    // the matches in the other files, above the fields
    const list = document.createElement('div');
    list.className = 'ed-find-list';
    list.hidden = true;
    list.setAttribute('role', 'group');
    list.setAttribute('aria-label', 'Matches in all files');
    bar.prepend(list);
    this.findListEl = list;
    this.findScope = 'file';   // 'file', 'sketch': every file of this sketch, 'bench': of every board
    this.findFiles = [];       // the files looked through, each with its matches
    this.findAll = [];         // every match of every file, in the order of the list
    this.findUndo = null;      // what the last Replace all across files changed
    this.root.appendChild(bar);
    this.findBar = bar;
    this.findQ = bar.querySelector('.ed-find-q');
    this.findR = bar.querySelector('.ed-find-r');
    this.findN = bar.querySelector('.ed-find-n');
    this.findRep = bar.querySelector('.ed-find-rep');
    this.findHits = [];        // [{ from, to }] in the order of the text
    this.findAt = -1;          // the match that is the current one
    this.findCase = false;
    this.findWord = false;

    this.findQ.addEventListener('input', () => this.findRefresh(true));
    bar.addEventListener('click', (e) => {
      const b = e.target.closest('[data-find]');
      if (!b) return;
      switch (b.dataset.find) {
        case 'swap': this.showReplace(this.findRep.hidden); break;
        case 'case': case 'word': {
          const on = b.getAttribute('aria-pressed') !== 'true';
          b.setAttribute('aria-pressed', String(on));
          if (b.dataset.find === 'case') this.findCase = on; else this.findWord = on;
          this.findRefresh(true);
          break;
        }
        case 'sketch': case 'bench':
          this.findScope = this.findScope === b.dataset.find ? 'file' : b.dataset.find;
          this.findRefresh(true);
          break;
        case 'prev': this.findStep(-1); break;
        case 'next': this.findStep(1); break;
        case 'one': this.replaceOne(); break;
        case 'all': this.replaceAll(); break;
        case 'back': this.replaceBack(); break;
        case 'close': this.closeFind(); break;
        default:
      }
    });
    list.addEventListener('click', (e) => {
      const hit = e.target.closest('[data-hit]');
      if (hit) this.findOpen(Number(hit.dataset.hit));
    });
    bar.addEventListener('keydown', (e) => {
      if (this.findKey(e)) return;
      // the arrow keys walk the list of matches, from the find field and back
      if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && !list.hidden && (e.target === this.findQ || list.contains(e.target))) {
        const hits = [...list.querySelectorAll('[data-hit]')];
        const at = hits.indexOf(e.target);
        const to = at < 0 ? (e.key === 'ArrowDown' ? list.querySelector('.now') || hits[0] : null) : hits[at + (e.key === 'ArrowDown' ? 1 : -1)] || (e.key === 'ArrowUp' ? this.findQ : null);
        if (to) { e.preventDefault(); to.focus(); }
        return;
      }
      if (e.key === 'Escape') {
        // not the bench's business: there Esc drops the selection
        e.preventDefault(); e.stopPropagation();
        this.closeFind();
      } else if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey && !e.altKey && e.target.tagName === 'INPUT') {
        e.preventDefault();
        if (e.target === this.findR) this.replaceOne(); else this.findStep(e.shiftKey ? -1 : 1);
      }
    });
  }

  get finding() { return !this.findBar.hidden; }

  showReplace(on) {
    this.findRep.hidden = !on;
    this.findBar.querySelector('[data-find="swap"]').setAttribute('aria-pressed', String(on));
    this.syncScroll();
  }

  // Opens the bar, or goes back into it. What is selected within one line is what it looks for.
  // scope 'sketch' or 'bench' opens it looking through all files, where there are several.
  openFind(replace, scope) {
    const { selectionStart: a, selectionEnd: b, value } = this.ta;
    this.closeComplete();
    if (scope) this.findScope = scope;
    const picked = value.slice(a, b);
    if (picked && picked.length <= 200 && !picked.includes('\n')) this.findQ.value = picked;
    this.findBar.hidden = false;
    if (replace) this.showReplace(true);
    this.findRefresh(true);
    // with something to look for already there, Ctrl+H goes on to what it becomes
    const field = replace && this.findQ.value ? this.findR : this.findQ;
    field.focus();
    field.select();
  }

  // Closes the bar. The caret goes back into the text, with the current match selected.
  closeFind() {
    if (!this.finding) return;
    this.findBar.hidden = true;
    this.findHits = [];
    this.findAt = -1;
    this.findCode.textContent = '';
    this.ta.focus();
    this.syncScroll();
  }

  // The keys that find in the text and in the bar alike. Returns true when the key is used up.
  findKey(e) {
    const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    const mod = e.ctrlKey || e.metaKey;
    if (mod && !e.altKey && !e.shiftKey && key === 'f') this.openFind(false);
    else if (MAC ? e.metaKey && e.altKey && e.code === 'KeyF' : e.ctrlKey && !e.altKey && !e.shiftKey && key === 'h') this.openFind(true);
    else if (e.key === 'F3' || (MAC && e.metaKey && !e.altKey && key === 'g')) {
      if (!this.finding) this.openFind(false);
      this.findStep(e.shiftKey ? -1 : 1);
    } else return false;
    e.preventDefault();
    return true;
  }

  // Every place in the file where the text of the find field stands.
  findMatches(value = this.ta.value) {
    const q = this.findQ.value;
    const out = [];
    if (!q) return out;
    const re = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), this.findCase ? 'g' : 'gi');
    // a whole word ends where letters, digits and _ end; an edge of the query that is no letter needs no such end
    const head = this.findWord && wordChar(q[0]), tail = this.findWord && wordChar(q[q.length - 1]);
    let m;
    while ((m = re.exec(value))) {
      const from = m.index, to = from + m[0].length;
      if ((head && wordChar(value[from - 1])) || (tail && wordChar(value[to]))) { re.lastIndex = from + 1; continue; }
      out.push({ from, to });
    }
    return out;
  }

  // Looks the file through again. seek: the find field or a switch next to it has changed,
  // so the first match from the caret on becomes the current one and comes into view.
  // Otherwise the text has changed under the bar, and nothing moves.
  findRefresh(seek) {
    const list = this.findHits = this.findMatches();
    const { selectionStart: a, selectionEnd: b, value } = this.ta;
    let at = list.findIndex((m) => m.from >= a);
    if (at < 0) at = list.length ? 0 : -1;
    this.findAt = at;
    let html = '', last = 0;
    list.forEach((m, i) => {
      html += `${esc(value.slice(last, m.from))}<mark${i === at ? ' class="now"' : ''}>${esc(value.slice(m.from, m.to))}</mark>`;
      last = m.to;
    });
    // the trailing newline keeps this layer as tall as the one with the colours
    this.findCode.innerHTML = list.length ? html + esc(value.slice(last)) + '\n' : '';
    this.findGather();
    this.findQ.classList.toggle('none', !!this.findQ.value && !(this.findScope === 'file' ? list.length : this.findAll.length));
    this.findCount();
    if (seek && at >= 0 && !(list[at].from === a && list[at].to === b)) this.findGo(at);
    else if (seek && at >= 0) this.findShow(list[at]);
  }

  findCount() {
    const n = this.findHits.length;
    if (this.findScope === 'file') {
      this.findN.textContent = n ? `${this.findAt + 1} of ${n}` : this.findQ.value ? 'No matches' : '';
      return;
    }
    // all files: the place of the current match among all of them
    const all = this.findAll, now = this.findHits[this.findAt];
    const at = now ? all.findIndex((h) => h.here && h.from === now.from) : -1;
    const files = this.findFiles.filter((f) => f.hits.length).length;
    this.findN.textContent = all.length ? `${at >= 0 ? at + 1 + ' of ' : ''}${all.length} in ${files} file${files === 1 ? '' : 's'}` : this.findQ.value ? 'No matches' : '';
    const el = this.findListEl, old = el.querySelector('.now'), next = at >= 0 ? el.querySelector(`[data-hit="${at}"]`) : null;
    if (old && old !== next) old.classList.remove('now');
    if (next && old !== next) {
      next.classList.add('now');
      // into view within the list, which is all that may scroll
      const top = next.offsetTop - el.offsetTop, lead = next.previousElementSibling && !next.previousElementSibling.matches('[data-hit]') ? next.previousElementSibling.offsetHeight : 0;
      if (top - lead < el.scrollTop) el.scrollTop = top - lead;
      else if (top + next.offsetHeight > el.scrollTop + el.clientHeight) el.scrollTop = top + next.offsetHeight - el.clientHeight;
    }
  }

  // Makes one match the current one: it is selected in the text and scrolled into view.
  findGo(i) {
    const marks = this.findCode.children;
    if (marks[this.findAt]) marks[this.findAt].classList.remove('now');
    this.findAt = i;
    if (marks[i]) marks[i].classList.add('now');
    const m = this.findHits[i];
    // the selection moves without the caret leaving the bar
    const active = document.activeElement;
    this.ta.setSelectionRange(m.from, m.to);
    if (active && active !== document.activeElement) active.focus();
    this.findCount();
    this.findShow(m);
  }

  findShow(m) {
    const ta = this.ta, lh = this.lineHeight();
    const y = 10 + (ta.value.slice(0, m.from).split('\n').length - 1) * lh;
    if (y < ta.scrollTop + lh || y > ta.scrollTop + ta.clientHeight - 2 * lh) ta.scrollTop = Math.max(0, y - ta.clientHeight / 3);
    // back to the left edge when the match shows from there: a far match of another file may have moved the view
    if (ta.scrollLeft && this.charBox(m.to).x + ta.scrollLeft < ta.getBoundingClientRect().left + ta.clientWidth - 24) ta.scrollLeft = 0;
    this.reveal(m.to);
    this.reveal(m.from);
  }

  // To the match after the caret, or the one before it, and around the ends of the file.
  // With all files looked through, the end of one file leads on into the next that has a match.
  findStep(dir) {
    let list = this.findHits;
    const { selectionStart: a, selectionEnd: b } = this.ta;
    let i = -1;
    if (dir > 0) i = list.findIndex((m) => m.from > a || (m.from === a && m.to !== b));
    else for (let k = list.length - 1; k >= 0 && i < 0; k--) if (list[k].from < a) i = k;
    if (i < 0 && this.findScope !== 'file' && this.files) {
      const files = this.findFiles, here = files.findIndex((f) => f.here);
      for (let k = 1; k < files.length; k++) {
        const f = files[(here + dir * k + files.length * k) % files.length];
        if (!f.hits.length) continue;
        if (!this.files.open(f.board, f.name)) return;
        list = this.findHits;          // the file has come into the editor, and its matches with it
        if (list.length) this.findGo(dir > 0 ? 0 : list.length - 1);
        return;
      }
    }
    if (!list.length) return;
    if (i < 0) i = dir > 0 ? 0 : list.length - 1;
    this.findGo(i);
  }

  // Puts text in place of a stretch of the file, as one step of the undo history, and
  // leaves the caret where it was in the bar.
  findEdit(from, to, text) {
    const active = document.activeElement;
    this.ta.setSelectionRange(from, to);
    if (text) this.insert(text); else this.remove();
    if (active && active !== this.ta && this.findBar.contains(active)) active.focus();
  }

  get locked() { return this.ta.readOnly || this.ta.disabled; }

  // Replaces the current match and goes on to the next. A match that is not selected yet
  // is shown first, so nothing is replaced unseen.
  replaceOne() {
    if (this.locked) return;
    // nothing in this file, but the bar looks through others: on to the next that has a match
    if (!this.findHits.length) { if (this.findScope !== 'file') this.findStep(1); return; }
    const { selectionStart: a, selectionEnd: b } = this.ta;
    const m = this.findHits.find((x) => x.from === a && x.to === b);
    if (!m) { this.findStep(1); return; }
    this.findEdit(m.from, m.to, this.findR.value);
    this.findStep(1);
  }

  // Replaces every match at once: one step for Undo to take back.
  replaceAll() {
    if (this.findScope !== 'file' && this.files && this.findFiles.some((f) => !f.here && f.hits.length)) { this.replaceEverywhere(); return; }
    const list = this.findHits;
    if (this.locked || !list.length) return;
    const value = this.ta.value, text = this.findR.value;
    const first = list[0].from;
    let out = '', at = first;
    for (const m of list) { out += value.slice(at, m.from) + text; at = m.to; }
    const top = this.ta.scrollTop;
    this.findEdit(first, at, out);
    this.ta.scrollTop = top;
    this.syncScroll();
    this.findN.textContent = `${list.length} replaced`;
  }

  /* ---------------------------------------------------------------- */
  /* Find in all files                                                */
  /* ---------------------------------------------------------------- */

  // Looks through the other files too, when the bar is set to, and lists what it finds.
  findGather() {
    const bar = this.findBar;
    const every = this.files ? this.files.list('bench') : [];
    const open = every.find((f) => f.here);
    const mine = open ? every.filter((f) => f.board === open.board).length : 0;
    const boards = new Set(every.map((f) => f.board)).size;
    // a switch is there while there is more than one file, or board, to look through
    if ((this.findScope === 'sketch' && mine < 2) || (this.findScope === 'bench' && boards < 2)) this.findScope = 'file';
    const scope = this.findScope;
    for (const [name, on] of [['sketch', mine > 1], ['bench', boards > 1]]) {
      const b = bar.querySelector(`[data-find="${name}"]`);
      b.hidden = !on;
      b.setAttribute('aria-pressed', String(scope === name));
    }
    bar.querySelector('[data-find="all"]').title = scope === 'file' ? 'Replace every match in this file' : scope === 'sketch' ? 'Replace every match in every file of this sketch' : 'Replace every match in the sketches of all boards';
    const back = bar.querySelector('[data-find="back"]');
    if (back.hidden !== !this.findUndo) back.hidden = !this.findUndo;

    this.findFiles = [];
    this.findAll = [];
    if (scope !== 'file' && this.findQ.value) {
      for (const f of scope === 'bench' ? every : every.filter((x) => x.board === open.board)) {
        const code = f.here ? this.ta.value : f.code;
        const hits = this.findMatches(code);
        let line = 1, from = 0;
        for (const m of hits) {
          for (let nl = code.indexOf('\n', from); nl >= 0 && nl < m.from; nl = code.indexOf('\n', from)) { line++; from = nl + 1; }
          let end = code.indexOf('\n', m.from);
          if (end < 0) end = code.length;
          this.findAll.push({ board: f.board, name: f.name, here: f.here, from: m.from, to: m.to, line, start: from, end, code });
        }
        this.findFiles.push({ board: f.board, label: f.label, name: f.name, here: f.here, code, hits });
      }
    }
    this.findList();
  }

  // The list of matches by file and line. It is written anew only when it has changed.
  findList() {
    const el = this.findListEl;
    const MOST = 300;
    let html = '', k = 0, file = null;
    for (const h of this.findAll) {
      if (k >= MOST) break;
      if (!file || file.board !== h.board || file.name !== h.name) {
        file = this.findFiles.find((f) => f.board === h.board && f.name === h.name);
        html += `<div class="ed-find-file">${this.findScope === 'bench' ? esc(file.label) + ' · ' : ''}${esc(file.name)}<span>${file.hits.length}</span></div>`;
      }
      // the line around the match, without its indentation, and from further in when the match is far to the right
      let from = h.start;
      while (from < h.from && /\s/.test(h.code[from])) from++;
      const far = h.from - from > 48;
      if (far) from = h.from - 32;
      const to = Math.min(h.end, h.to + 160);
      html += `<button type="button" class="ed-find-hit" data-hit="${k}" title="Open ${esc(h.name)} at line ${h.line}"><span>${h.line}</span><code>${far ? '…' : ''}${esc(h.code.slice(from, h.from))}<mark>${esc(h.code.slice(h.from, h.to))}</mark>${esc(h.code.slice(h.to, to))}</code></button>`;
      k++;
    }
    if (this.findAll.length > MOST) html += `<div class="ed-find-file">and ${this.findAll.length - MOST} more</div>`;
    if (html !== this.findListHtml) {
      const at = el.contains(document.activeElement) ? document.activeElement.dataset.hit : undefined;
      const top = el.scrollTop;
      el.innerHTML = this.findListHtml = html;
      el.scrollTop = top;
      const again = at !== undefined && el.querySelector(`[data-hit="${at}"]`);
      if (again) again.focus(); else if (at !== undefined) this.findQ.focus();
    }
    if (el.hidden !== !html) { el.hidden = !html; this.syncScroll(); }
  }

  // Opens the file of a match of the list, with the match selected.
  findOpen(k) {
    const hit = this.findAll[k];
    if (!hit) return;
    if (!hit.here && !this.files.open(hit.board, hit.name)) return;
    const i = this.findHits.findIndex((m) => m.from === hit.from);
    if (i >= 0) this.findGo(i);
  }

  // Replace all in every file the bar looks through. The open file changes as one step of
  // its undo history; the others have no such history, so what they were is kept for the
  // Undo button of the bar.
  replaceEverywhere() {
    if (this.locked) return;
    const text = this.findR.value;
    const files = this.findFiles.filter((f) => f.hits.length);
    const undo = [];
    let count = 0;
    const put = (f) => {
      let out = '', at = 0;
      for (const m of f.hits) { out += f.code.slice(at, m.from) + text; at = m.to; }
      return out + f.code.slice(at);
    };
    for (const f of files) {
      if (f.here) continue;
      const after = put(f);
      if (!this.files.write(f.board, f.name, after)) continue;
      undo.push({ board: f.board, name: f.name, before: f.code, after });
      count += f.hits.length;
    }
    const here = files.find((f) => f.here);
    if (here) {
      const first = here.hits[0].from, last = here.hits[here.hits.length - 1].to;
      const after = put(here);
      const top = this.ta.scrollTop;
      this.findEdit(first, last, after.slice(first, after.length - (here.code.length - last)));
      this.ta.scrollTop = top;
      this.syncScroll();
      undo.push({ board: here.board, name: here.name, before: here.code, after: this.ta.value });
      count += here.hits.length;
    }
    this.findUndo = undo.length ? undo : null;
    this.findRefresh(false);
    const told = `${count} replaced in ${undo.length} file${undo.length === 1 ? '' : 's'}`;
    this.findN.textContent = told;
    if (undo.length) this.say(`${told}. Undo in the find bar puts them back.`);
  }

  // Takes back the last Replace all across files. A file that was changed since stays as it is.
  replaceBack() {
    const list = this.findUndo;
    if (!list || !this.files) return;
    const now = this.files.list('bench');
    let done = 0;
    for (const u of list) {
      const f = now.find((x) => x.board === u.board && x.name === u.name);
      if (!f || (f.here ? this.ta.value : f.code) !== u.after) continue;
      if (f.here) {
        // only the stretch that differs, so the caret and the view stay close to where they were
        const a = u.after, b = u.before;
        let head = 0, tail = 0;
        while (head < a.length && head < b.length && a[head] === b[head]) head++;
        while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
        const top = this.ta.scrollTop;
        this.findEdit(head, a.length - tail, b.slice(head, b.length - tail));
        this.ta.scrollTop = top;
        this.syncScroll();
        done++;
      } else if (this.files.write(u.board, u.name, u.before)) done++;
    }
    this.findUndo = null;
    this.findRefresh(false);
    this.findN.textContent = `Put back in ${done} file${done === 1 ? '' : 's'}`;
    if (done < list.length) this.say(`${list.length - done} file${list.length - done === 1 ? ' was' : 's were'} changed since and stay${list.length - done === 1 ? 's' : ''} as ${list.length - done === 1 ? 'it is' : 'they are'}.`);
  }

  /* ---------------------------------------------------------------- */
  /* Tidying the code                                                 */
  /* ---------------------------------------------------------------- */

  // Sets the indentation and the spaces of the file right, or of the selected lines.
  // One step for Undo; the caret stays with the text it was in.
  formatCode() {
    if (this.locked || !PG.format) return false;
    const ta = this.ta, value = ta.value;
    const { selectionStart: a, selectionEnd: b } = ta;
    const lineOf = (p) => value.slice(0, p).split('\n').length - 1;
    const part = a !== b;
    const opts = { indent: INDENT };
    if (part) {
      opts.from = lineOf(a);
      // a selection that ends in front of a line does not take that line in
      opts.to = lineOf(b > a && value[b - 1] === '\n' ? b - 1 : b);
    }
    const res = PG.format.format(value, opts);
    if (res.error) { this.say(res.error); return false; }
    if (res.code === value) { this.say(part ? 'The selected lines are tidy already.' : 'This file is tidy already.'); return true; }
    const before = value.split('\n'), after = res.code.split('\n');
    let first = 0, last = before.length - 1;
    while (first < last && before[first] === after[first]) first++;
    while (last > first && before[last] === after[last]) last--;
    const startOf = (lines, n) => { let p = 0; for (let i = 0; i < n; i++) p += lines[i].length + 1; return p; };
    // where a place of the old text is in the new: on its line, behind as many characters that are no spaces
    const moved = (p) => {
      const n = lineOf(p), col = p - startOf(before, n);
      const old = before[n], now = after[n];
      const ink = old.slice(0, col).replace(/\s+/g, '').length;
      let i = 0, seen = 0;
      while (i < now.length && seen < ink) { if (!/\s/.test(now[i])) seen++; i++; }
      // in front of a character it stays in front of it, whatever space has come between
      if (col < old.length && !/\s/.test(old[col])) while (i < now.length && /\s/.test(now[i])) i++;
      else if (!ink) i = Math.min(col, now.length - now.trimStart().length);
      return startOf(after, n) + i;
    };
    const na = moved(a), nb = part ? moved(b) : na;
    const top = ta.scrollTop, left = ta.scrollLeft;
    const from = startOf(before, first);
    ta.setSelectionRange(from, startOf(before, last) + before[last].length);
    this.insert(after.slice(first, last + 1).join('\n'));
    ta.setSelectionRange(na, nb);
    ta.scrollTop = top;
    ta.scrollLeft = left;
    this.syncScroll();
    this.say(`${res.lines} line${res.lines === 1 ? '' : 's'} tidied${part ? ' in the selection' : ''}.`);
    return true;
  }

  /* ---------------------------------------------------------------- */
  /* What a name is                                                   */
  /* ---------------------------------------------------------------- */

  // The note lives in <body>, like the completion list. It comes when the mouse rests on a
  // name, or with F1 for the name at the caret, and goes with the next key, click or scroll.
  initHover() {
    const box = document.createElement('div');
    box.className = 'ed-hover';
    box.hidden = true;
    box.setAttribute('role', 'status');
    document.body.appendChild(box);
    this.hoverBox = box;
    this.hover = null;          // what is shown: { from, to, ref, keyed }
    this.hoverWait = 0;         // the mouse is resting
    this.hoverGone = 0;         // the mouse has left the name
    const ta = this.ta;
    const later = () => { clearTimeout(this.hoverGone); this.hoverGone = setTimeout(() => this.hideHover(), 240); };
    ta.addEventListener('mousemove', (e) => {
      clearTimeout(this.hoverWait);
      this.hoverWait = 0;
      if (e.buttons) { this.hideHover(); return; }
      const x = e.clientX, y = e.clientY;
      if (this.hover && !this.hover.keyed) {
        const pos = this.posAt(x, y);
        if (pos !== null && pos >= this.hover.from && pos < this.hover.to) { clearTimeout(this.hoverGone); return; }
        later();
      }
      this.hoverWait = setTimeout(() => { this.hoverWait = 0; this.hoverAt(x, y); }, 450);
    });
    ta.addEventListener('mouseleave', () => { clearTimeout(this.hoverWait); this.hoverWait = 0; if (this.hover && !this.hover.keyed) later(); });
    box.addEventListener('mouseenter', () => clearTimeout(this.hoverGone));
    box.addEventListener('mouseleave', () => { if (this.hover && !this.hover.keyed) later(); });
    box.addEventListener('mousedown', (e) => e.preventDefault());       // the caret stays in the text
    box.addEventListener('click', (e) => { if (e.target.closest('.eh-ref')) this.hoverReference(); });
    const away = () => { clearTimeout(this.hoverWait); this.hoverWait = 0; this.hideHover(); };
    for (const type of ['input', 'scroll', 'mousedown', 'blur', 'wheel']) ta.addEventListener(type, away);
    window.addEventListener('resize', away);
    window.addEventListener('blur', away);
    // any key ends it; Escape is used up by that
    document.addEventListener('keydown', (e) => {
      if (['Shift', 'Control', 'Alt', 'Meta'].includes(e.key)) return;
      if (e.key === 'F1' && e.target === ta) return;
      clearTimeout(this.hoverWait);
      this.hoverWait = 0;
      if (!this.hover) return;
      // the caret is somewhere else: F1 still opens the entry the note offers
      const open = e.key === 'F1' && this.hover.ref && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey;
      if (open) this.hoverReference(); else this.hideHover();
      if (open || e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); }
    }, true);
  }

  // The place in the text under a point of the window, or null where no character is.
  posAt(x, y) {
    const value = this.ta.value;
    const box = this.pre.getBoundingClientRect();
    const row = Math.floor((y - box.top - 10 + this.ta.scrollTop) / this.lineHeight());
    if (row < 0) return null;
    let start = 0;
    for (let i = 0; i < row; i++) { start = value.indexOf('\n', start) + 1; if (!start) return null; }
    let end = value.indexOf('\n', start);
    if (end < 0) end = value.length;
    const col = (x - box.left - this.padLeft() + this.ta.scrollLeft) / this.charWidth();
    if (col < 0 || end === start) return null;
    let i = start, c = 0;
    while (i < end) { const w = value[i] === '\t' ? 2 - (c % 2) : 1; if (c + w > col) break; c += w; i++; }
    if (i >= end) return null;
    // the glyph itself has the last word: a letter the font lacks is wider or narrower than the rest
    for (let k = 0; k < 8; k++) {
      const r = this.glyphRect(i);
      if (!r) break;
      if (x < r.left && i > start) i--;
      else if (x >= r.right && i < end - 1) i++;
      else return x >= r.left && x < r.right ? i : null;
    }
    return i;
  }

  hoverAt(x, y) {
    if (this.ac || this.findBar.contains(document.activeElement)) return;
    const pos = this.posAt(x, y);
    if (pos === null || !wordChar(this.ta.value[pos])) { this.hideHover(); return; }
    this.showHover(pos, false);
  }

  // Shows what the name at a place of the text is. Returns false when nothing is known about it.
  showHover(pos, keyed) {
    const d = PG.complete.describe ? PG.complete.describe(this.ta.value, pos, { board: this.getBoard ? this.getBoard() : undefined, files: this.getFiles ? this.getFiles() : [] }) : null;
    if (!d) { this.hideHover(); return false; }
    clearTimeout(this.hoverGone);
    if (this.hover && this.hover.from === d.from && this.hover.to === d.to) { this.hover.keyed = keyed; return true; }
    const ref = d.ref && this.onReference ? d.ref : null;
    // the ways to call a function are one line each
    const sig = d.sig.split(/\s+\/\s+/).map((line) => `<code>${highlight(line)}</code>`).join('');
    this.hoverBox.innerHTML = sig + (d.doc ? `<p>${esc(d.doc)}</p>` : '') + (d.note ? `<p class="eh-note">${esc(d.note)}</p>` : '')
      + (ref ? '<button type="button" class="eh-ref" tabindex="-1">Open in the Reference<kbd>F1</kbd></button>' : '');
    this.hoverBox.hidden = false;
    this.hover = { from: d.from, to: d.to, ref, keyed };
    this.placeHover();
    return true;
  }

  hideHover() {
    clearTimeout(this.hoverGone);
    if (!this.hover) return;
    this.hover = null;
    this.hoverBox.hidden = true;
  }

  hoverReference() {
    const ref = this.hover && this.hover.ref;
    this.hideHover();
    if (ref && this.onReference) this.onReference(ref);
  }

  // Under the line of the name, or above it when there is more room: never on the line itself.
  placeHover() {
    const box = this.hoverBox, h = this.hover;
    const at = this.charBox(h.from);
    const ed = this.ta.getBoundingClientRect();
    if (at.bottom < ed.top || at.top > ed.bottom) { this.hideHover(); return; }
    const vw = document.documentElement.clientWidth, vh = document.documentElement.clientHeight;
    box.style.maxHeight = '';
    const w = box.offsetWidth, height = box.offsetHeight;
    const under = vh - 4 - (at.bottom + 4), over = at.top - 4 - 4;
    const below = height <= under || under >= over;
    box.style.maxHeight = Math.max(40, below ? under : over) + 'px';
    box.style.left = Math.max(4, Math.min(vw - w - 4, at.x - 9)) + 'px';
    box.style.top = (below ? at.bottom + 4 : at.top - 4 - Math.min(height, over)) + 'px';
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
    const cols = code.slice(lineStart, pos).replace(/\t/g, '  ').length;
    const top = box.top + 10 + (code.slice(0, pos).split('\n').length - 1) * lh - this.ta.scrollTop;
    return { x: box.left + this.padLeft() + cols * this.charWidth() - this.ta.scrollLeft, top, bottom: top + lh };
  }

  // The width of one character of the code font.
  charWidth() {
    if (!this.cw) {
      const probe = document.createElement('span');
      probe.textContent = '0'.repeat(40);
      this.codeEl.appendChild(probe);
      this.cw = probe.getBoundingClientRect().width / 40 || 7.5;
      probe.remove();
    }
    return this.cw;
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

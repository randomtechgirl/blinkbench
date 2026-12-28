// editor.js
// A small code editor: a transparent <textarea> on top of a highlighted <pre>.
// The textarea does the editing, so selection, undo and mobile keyboards behave
// natively; the <pre> underneath only paints colours.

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
  constructor(root, { onChange, onGutter } = {}) {
    this.root = root;
    this.onChange = onChange;
    this.onGutter = onGutter;
    root.classList.add('editor');
    root.innerHTML = `
      <div class="ed-gutter" aria-hidden="true" title="Click a line number to stop the sketch there (F9)"></div>
      <div class="ed-main">
        <div class="ed-band" hidden></div>
        <pre class="ed-hl" aria-hidden="true"><code></code></pre>
        <textarea id="code-input" class="ed-input" spellcheck="false" autocapitalize="off" autocomplete="off" autocorrect="off" wrap="off" aria-label="Sketch code"></textarea>
      </div>`;
    this.gutter = root.querySelector('.ed-gutter');
    this.pre = root.querySelector('.ed-hl');
    this.codeEl = root.querySelector('.ed-hl code');
    this.ta = root.querySelector('.ed-input');
    this.band = root.querySelector('.ed-band');
    this.errorLine = null;
    this.warnLines = new Set();
    this.execLine = null;
    this.stopLine = null;
    this.breaks = new Set();
    this.lineCount = 0;

    this.ta.addEventListener('input', () => { this.paint(); if (this.onChange) this.onChange(this.value); });
    this.ta.addEventListener('scroll', () => this.syncScroll());
    this.ta.addEventListener('keydown', (e) => this.onKey(e));
    this.gutter.addEventListener('click', (e) => {
      const ln = e.target.closest('.ln');
      if (ln && this.onGutter) this.onGutter(Number(ln.dataset.line));
    });
  }

  lineHeight() {
    if (!this.lh) this.lh = parseFloat(getComputedStyle(this.ta).lineHeight) || 19.4;
    return this.lh;
  }

  get value() { return this.ta.value; }
  set value(v) {
    this.ta.value = v;
    this.ta.scrollTop = 0;
    this.paint();
  }

  syncScroll() {
    this.pre.scrollTop = this.ta.scrollTop;
    this.pre.scrollLeft = this.ta.scrollLeft;
    this.gutter.scrollTop = this.ta.scrollTop;
    this.placeBand();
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
    try { ok = document.execCommand('insertText', false, text); } catch (_) { ok = false; }
    if (!ok) {
      const { selectionStart: a, selectionEnd: b } = this.ta;
      this.ta.setRangeText(text, a, b, 'end');
      this.ta.dispatchEvent(new Event('input', { bubbles: true }));
    }
  }

  onKey(e) {
    const ta = this.ta;
    const { selectionStart: a, selectionEnd: b, value } = ta;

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
      const closes = value[b] === '}';
      if (opens && closes) {
        this.insert('\n' + indent + '  \n' + indent);
        const pos = a + 1 + indent.length + 2;
        ta.setSelectionRange(pos, pos);
      } else {
        this.insert('\n' + indent + (opens ? '  ' : ''));
      }
      return;
    }

    if (e.key === '}' && a === b) {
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
}

PG.editor = { highlight, Editor };
})(globalThis.PG = globalThis.PG || {});

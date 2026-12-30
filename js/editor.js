// editor.js
// A small code editor: a transparent <textarea> on top of a highlighted <pre>.
// The textarea does the editing, so selection, undo and mobile keyboards behave
// natively; the <pre> underneath only paints colours.
// While you type, a list next to the caret offers what fits there (complete.js).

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

// The letter in front of an entry of the completion list.
const KIND_LETTER = { function: 'f', method: 'f', variable: 'v', field: 'v', constant: 'c', pin: 'p', object: 'o', class: 't', type: 't', keyword: 'k', header: 'h', directive: '#' };
const PAGE = 8;       // entries the list shows at once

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
  constructor(root, { onChange, onGutter, getBoard } = {}) {
    this.root = root;
    this.onChange = onChange;
    this.onGutter = onGutter;
    this.getBoard = getBoard;
    root.classList.add('editor');
    root.innerHTML = `
      <div class="ed-gutter" aria-hidden="true" title="Click a line number to stop the sketch there (F9)"></div>
      <div class="ed-main">
        <div class="ed-band" hidden></div>
        <pre class="ed-hl" aria-hidden="true"><code></code></pre>
        <textarea id="code-input" class="ed-input" spellcheck="false" autocapitalize="off" autocomplete="off" autocorrect="off" wrap="off" aria-label="Sketch code" aria-autocomplete="list" aria-controls="ed-complete-list"></textarea>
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

    this.ta.addEventListener('input', (e) => { this.paint(); this.afterInput(e); if (this.onChange) this.onChange(this.value); });
    this.ta.addEventListener('scroll', () => { this.syncScroll(); this.placeComplete(); });
    this.ta.addEventListener('keydown', (e) => this.onKey(e));
    this.ta.addEventListener('mousedown', () => this.closeComplete());
    this.ta.addEventListener('blur', () => this.closeComplete());
    window.addEventListener('resize', () => this.closeComplete());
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

  get value() { return this.ta.value; }
  set value(v) {
    this.closeComplete();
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
    this.inserting = true;      // not typed by hand: the completion list stays out of it
    try { ok = document.execCommand('insertText', false, text); } catch (_) { ok = false; }
    this.inserting = false;
    if (!ok) {
      const { selectionStart: a, selectionEnd: b } = this.ta;
      this.ta.setRangeText(text, a, b, 'end');
      this.ta.dispatchEvent(new Event('input', { bubbles: true }));
    }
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
    const r = a === b ? PG.complete.suggest(value, a, { board: this.getBoard && this.getBoard(), manual, open }) : null;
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
    if (this.ta.value[to] === '(') text = text.replace(/\(\)?$/, '');      // the bracket is there already
    this.ta.setSelectionRange(from, to);
    this.insert(text);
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

  // Where a character of the sketch is on the screen: { x, top, bottom }.
  // The <pre> under the textarea holds the same text in the same place, so it is asked.
  charBox(pos) {
    const code = this.ta.value;
    const lineStart = code.lastIndexOf('\n', pos - 1) + 1;
    const end = pos < code.length && code[pos] !== '\n';
    const a = end ? pos : pos - 1;
    if (a >= lineStart) {
      const walker = document.createTreeWalker(this.codeEl, NodeFilter.SHOW_TEXT);
      let node, left = a;
      while ((node = walker.nextNode()) && left >= node.length) left -= node.length;
      if (node) {
        const range = document.createRange();
        range.setStart(node, left);
        range.setEnd(node, left + 1);
        const rect = range.getClientRects()[0];
        if (rect && rect.height) return { x: end ? rect.left : rect.right, top: rect.top, bottom: rect.bottom };
      }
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
    return { x: box.left + 12 + cols * this.cw - this.ta.scrollLeft, top, bottom: top + lh };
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

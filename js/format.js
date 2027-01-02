// format.js
// Tidies the text of a sketch file: the indentation follows the braces, spaces at the ends
// of lines go, and a comma or an operator with "=" in it gets the space it lacks.
// Nothing here touches the page. The editor asks format() and puts the answer in place.
//
// The line breaks stay where they are, so a line keeps its number, and only spaces and
// tabs between tokens are added or taken away. That is checked before the result is
// handed out: see same().

(function (PG) {
'use strict';

const OPS = ['<<=', '>>=', '...', '->*', '->', '::', '++', '--', '&&', '||', '==', '!=', '<=', '>=',
  '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '<<', '>>', '##'];
// the operators that get a space on both sides
const SPACED = new Set(['=', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '<<=', '>>=', '==', '!=', '<=', '>=']);
const RAW_PREFIX = new Set(['R', 'u8R', 'uR', 'UR', 'LR']);
const isSpace = (c) => c === ' ' || c === '\t';
const isIdStart = (c) => (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c === '_' || c === '$';
const isDigit = (c) => c >= '0' && c <= '9';
const isIdPart = (c) => isIdStart(c) || isDigit(c);

// The text as pieces, [{ k, s, e }] with s..e the place in the text. k is
//   ws   spaces and tabs            nl   the end of a line
//   com  // comment                 blk  /* comment */
//   pp   a line for the preprocessor, with the lines a backslash joins to it
//   str  "text", 'c' or R"( raw )"  num  a number          id  a word          op  anything else
function lex(code) {
  const toks = [];
  const n = code.length;
  let i = 0, fresh = true;            // fresh: nothing but spaces on this line so far
  const push = (k, s, e) => { toks.push({ k, s, e }); };
  // the end of a quoted text that starts at `at`; it stops at the end of the line
  const quoted = (at) => {
    const q = code[at];
    let j = at + 1;
    while (j < n && code[j] !== q && code[j] !== '\n') j += code[j] === '\\' && j + 1 < n ? 2 : 1;
    return j < n && code[j] === q ? j + 1 : Math.min(j, n);
  };
  while (i < n) {
    const c = code[i];
    if (c === '\n') { push('nl', i, i + 1); i++; fresh = true; continue; }
    if (isSpace(c)) {
      let j = i + 1;
      while (j < n && isSpace(code[j])) j++;
      push('ws', i, j); i = j; continue;
    }
    if (c === '#' && fresh) {
      // to the end of the line, and on while a backslash or an open comment joins the next one
      let j = i;
      while (j < n) {
        const d = code[j];
        if (d === '\n') {
          let b = j - 1;
          while (b >= i && isSpace(code[b])) b--;
          if (code[b] !== '\\') break;
          j++;
        } else if (d === '"' || d === "'") j = quoted(j);
        else if (d === '/' && code[j + 1] === '/') { while (j < n && code[j] !== '\n') j++; }
        else if (d === '/' && code[j + 1] === '*') { const end = code.indexOf('*/', j + 2); j = end < 0 ? n : end + 2; }
        else j++;
      }
      push('pp', i, j); i = j; fresh = false; continue;
    }
    fresh = false;
    if (c === '/' && code[i + 1] === '/') {
      let j = i;
      while (j < n && code[j] !== '\n') j++;
      push('com', i, j); i = j; continue;
    }
    if (c === '/' && code[i + 1] === '*') {
      const end = code.indexOf('*/', i + 2);
      const j = end < 0 ? n : end + 2;
      push('blk', i, j); i = j; continue;
    }
    if (c === '"' || c === "'") { const j = quoted(i); push('str', i, j); i = j; continue; }
    if (isDigit(c) || (c === '.' && isDigit(code[i + 1] || ''))) {
      let j = i + 1;
      while (j < n) {
        const d = code[j];
        if (isIdPart(d) || d === '.') j++;
        else if (d === "'" && isIdPart(code[j + 1] || '')) j++;                                   // 1'000'000
        else if ((d === '+' || d === '-') && /[eEpP]/.test(code[j - 1])) j++;                      // 1e-3
        else break;
      }
      push('num', i, j); i = j; continue;
    }
    if (isIdStart(c)) {
      let j = i + 1;
      while (j < n && isIdPart(code[j])) j++;
      if (code[j] === '"' && RAW_PREFIX.has(code.slice(i, j))) {
        // R"mark( anything, over as many lines as it likes )mark"
        const open = code.indexOf('(', j + 1);
        const mark = open < 0 ? null : code.slice(j + 1, open);
        if (mark !== null && mark.length <= 16 && !/[\s()\\"]/.test(mark)) {
          const end = code.indexOf(')' + mark + '"', open + 1);
          const k = end < 0 ? n : end + mark.length + 2;
          push('str', i, k); i = k; continue;
        }
      }
      push('id', i, j); i = j; continue;
    }
    let op = c;
    for (const o of OPS) if (code.startsWith(o, i)) { op = o; break; }
    push('op', i, i + op.length); i += op.length;
  }
  return toks;
}

/* ------------------------------------------------------------------ */
/* The check                                                          */
/* ------------------------------------------------------------------ */

// A second reading of the quoted texts, written apart from lex() on purpose: what one of
// them gets wrong the other is unlikely to get wrong the same way.
// Words and numbers are matched too, so that the ' in 1'000 is not taken for a quote.
const QUOTED = /\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|\b(?:u8|[uUL])?R"([^\s()\\"]{0,16})\([\s\S]*?(?:\)\1"|(?![\s\S]))|[A-Za-z_$][\w$]*|\.?\d(?:[\w.]|'(?=\w))*|"(?:[^"\\\n]|\\.)*"?|'(?:[^'\\\n]|\\.)*'?/g;
const squeeze = (s) => s.replace(/[ \t]/g, '');

function quotedTexts(code) {
  const out = [];
  QUOTED.lastIndex = 0;
  let m;
  while ((m = QUOTED.exec(code))) {
    const c = m[0][0];
    if (c === '"' || c === "'" || m[1] !== undefined) out.push(m[0]);
    if (!m[0].length) QUOTED.lastIndex++;
  }
  return out;
}

// True when `after` is the same program as `before`: the same pieces in the same order,
// with nothing changed inside a quoted text or a line for the preprocessor.
function same(before, after) {
  if (before === after) return true;
  if (squeeze(before) !== squeeze(after)) return false;
  const key = (code) => lex(code).filter((t) => t.k !== 'ws').map((t) => {
    const text = code.slice(t.s, t.e);
    return t.k + ':' + (t.k === 'com' || t.k === 'blk' ? squeeze(text) : text);
  });
  const a = key(before), b = key(after);
  if (a.length !== b.length || a.some((x, i) => x !== b[i])) return false;
  const qa = quotedTexts(before), qb = quotedTexts(after);
  if (qa.length !== qb.length || qa.some((x, i) => x !== qb[i])) return false;
  // and what the compiler of this page reads, where it is there and can read the file alone
  const compiler = PG.compiler;
  if (compiler && compiler.tokenize) {
    let ta = null;
    try { ta = compiler.tokenize(before).tokens; } catch (_) { ta = null; }
    if (ta) {
      let tb;
      try { tb = compiler.tokenize(after).tokens; } catch (_) { return false; }
      if (ta.length !== tb.length || ta.some((t, i) => t.t !== tb[i].t || t.v !== tb[i].v)) return false;
    }
  }
  return true;
}

/* ------------------------------------------------------------------ */
/* Formatting                                                         */
/* ------------------------------------------------------------------ */

// Tidies `code`. opts.indent is the text of one step of indentation (two spaces unless
// given), and opts.from and opts.to, when given, are the first and the last line to touch,
// counted from 0: the rest is read, so that the lines know how deep they are, and left as
// it is. Returns { code, lines } with the number of lines that changed, or { code, error }
// with the text as it was when the result could not be trusted.
function format(code, opts = {}) {
  const unit = typeof opts.indent === 'string' && /^ +$/.test(opts.indent) ? opts.indent.length : 2;
  const toks = lex(code);
  const starts = [0];
  for (let i = 0; i < code.length; i++) if (code[i] === '\n') starts.push(i + 1);
  const L = starts.length;
  const endOf = (l) => (l + 1 < L ? starts[l + 1] - 1 : code.length);
  const first = Math.max(0, opts.from === undefined ? 0 : opts.from);
  const last = Math.min(L - 1, opts.to === undefined ? L - 1 : opts.to);

  // how far a line is indented now, in columns
  const oldCols = new Array(L);
  for (let l = 0; l < L; l++) {
    let col = 0;
    for (let i = starts[l]; i < code.length && isSpace(code[i]); i++) col += code[i] === '\t' ? unit - (col % unit) : 1;
    oldCols[l] = col;
  }
  // indent: the new indentation, or null for a line that keeps its own
  // frozen: not a character of the line changes · keepTail: the spaces at its end stay
  // shift: the line lies inside a block comment that starts on that line, and moves with it
  const info = Array.from({ length: L }, () => ({ indent: null, frozen: false, keepTail: false, shift: -1 }));

  let line = 0;
  const lineAt = (pos) => { while (line + 1 < L && starts[line + 1] <= pos) line++; while (starts[line] > pos) line--; return line; };
  for (const t of toks) {
    if (t.k !== 'blk' && t.k !== 'str' && t.k !== 'pp') continue;
    const a = lineAt(t.s), b = lineAt(Math.max(t.s, t.e - 1));
    if (t.k === 'pp') { for (let l = a; l <= b; l++) info[l].frozen = true; continue; }
    for (let l = a + 1; l <= b; l++) { if (t.k === 'str') info[l].frozen = true; else info[l].shift = a; }
    if (t.k === 'str') for (let l = a; l < b; l++) info[l].keepTail = true;
    // a text that is never closed runs to the end of its line, spaces and all
    if (t.k === 'str' && isSpace(code[t.e - 1])) info[b].keepTail = true;
  }
  // a backslash at the end of a line joins the next line to it: both are left alone
  for (let l = 0; l < L; l++) {
    let e = endOf(l);
    while (e > starts[l] && isSpace(code[e - 1])) e--;
    if (code[e - 1] === '\\') { info[l].keepTail = true; if (l + 1 < L) info[l + 1].frozen = true; }
  }

  const text = (t) => code.slice(t.s, t.e);
  const sig = (t) => t.k === 'str' || t.k === 'num' || t.k === 'id' || t.k === 'op';
  const nextSig = (at) => { for (let k = at + 1; k < toks.length; k++) if (sig(toks[k])) return toks[k]; return null; };
  const isOp = (t, v) => !!t && t.k === 'op' && text(t) === v;
  const isWord = (t, v) => !!t && t.k === 'id' && text(t) === v;
  // the indentation a line ends up with: the new one where there is one
  const colsOf = (l) => (info[l].indent !== null && !info[l].frozen ? info[l].indent : oldCols[l]);

  // What is open. A block holds statements; an init holds the values between the braces of
  // an initialiser or an enum; a paren is ( ) or [ ]; a ctrl is the one statement that
  // follows an if, else, for, while or do without braces.
  //   indent  where a statement, or a value, starts inside it
  //   stmt    the statement that is being read, { indent, old, ... }, or null between two
  const stack = [{ type: 'top', indent: 0, stmt: null }];
  const top = () => stack[stack.length - 1];
  let elseAt = null;              // the indentation of the if that an "else" next in line belongs to

  // A line that goes on with a statement that started further up keeps its distance to
  // the start of that statement, and gets one step when it has none.
  const carry = (stmt, l, least) => { const rel = oldCols[l] - stmt.old; return stmt.indent + (rel > 0 ? rel : least); };

  // Where a line belongs whose first piece is t. code: the piece is code, not a comment.
  function indentFor(t, at, l) {
    const v = text(t), code_ = sig(t), op = t.k === 'op';
    if (op && v === '}') {
      for (let i = stack.length - 1; i > 0; i--) if (stack[i].type === 'block' || stack[i].type === 'init') return stack[i].close;
      return 0;
    }
    if (op && (v === ')' || v === ']')) {
      for (let i = stack.length - 1; i > 0 && stack[i].type !== 'block' && stack[i].type !== 'init'; i--) {
        if (stack[i].type === 'paren') return carry(stack[i].stmt, l, 0);
      }
    }
    const c = top();
    if (c.type === 'paren') return carry(c.stmt, l, unit);
    if (c.type === 'init') return c.indent;
    if (c.stmt) return op && v === '{' ? c.stmt.indent : carry(c.stmt, l, unit);
    if (code_ && t.k === 'id' && v === 'else' && elseAt !== null) return elseAt;
    if (c.isSwitch) {
      const lead = code_ ? t : nextSig(at);
      const label = isWord(lead, 'case') || isWord(lead, 'default');
      return label ? c.indent : c.indent + (c.seenLabel ? unit : 0);
    }
    return c.indent;
  }

  // The head of an if, for, while or switch is complete, or an else or a do was read.
  function headDone(stmt, at) {
    if (!stmt.ctrl) return;
    const n = nextSig(at);
    if (!n || isOp(n, '{') || isOp(n, ';')) return;
    stack.push({ type: 'ctrl', kw: stmt.ctrl, indent: stmt.indent + unit, owner: stmt.indent, stmt: null });
  }

  // The statement being read is over. One that was the body of an if without braces ends
  // that if as well, unless an else follows.
  function endStmt(at) {
    while (top().type === 'paren' || top().type === 'init') stack.pop();
    top().stmt = null;
    const n = nextSig(at);
    elseAt = null;
    while (top().type === 'ctrl') {
      const k = stack.pop();
      top().stmt = null;
      if (isWord(n, 'else') && k.kw === 'if') { elseAt = k.owner; break; }
    }
  }

  let fresh = true;
  let prev = null;                // the piece of code before this one
  for (let at = 0; at < toks.length; at++) {
    const t = toks[at];
    if (t.k === 'nl') { fresh = true; continue; }
    if (t.k === 'ws') continue;
    const l = lineAt(t.s);
    if (fresh && t.k !== 'pp') info[l].indent = indentFor(t, at, l);
    const lead = fresh;
    fresh = false;
    if (!sig(t)) continue;
    const v = text(t), op = t.k === 'op';
    const before = prev;
    prev = t;

    if (op && v === '}') {
      let i = stack.length - 1;
      while (i > 0 && stack[i].type !== 'block' && stack[i].type !== 'init') i--;
      if (i === 0) continue;
      const closed = stack[i];
      stack.length = i;
      if (closed.type === 'block') endStmt(at);
      continue;
    }
    if (op && (v === ')' || v === ']')) {
      let i = stack.length - 1;
      while (i > 0 && stack[i].type === 'ctrl') i--;
      if (stack[i].type !== 'paren') continue;
      const p = stack[i];
      stack.length = i;
      if (p.head) headDone(p.head, at);
      continue;
    }
    const c = top();
    if (c.type === 'paren' || c.type === 'init') {
      // inside brackets a statement is whatever line the bracket stands on
      const here = c.type === 'paren' ? c.stmt : { indent: colsOf(l), old: oldCols[l] };
      if (op && (v === '(' || v === '[')) stack.push({ type: 'paren', stmt: here, head: null });
      else if (op && v === '{') stack.push({ type: 'init', indent: colsOf(l) + unit, close: colsOf(l) });
      continue;
    }

    if (!c.stmt) {
      c.stmt = { indent: colsOf(l), old: oldCols[l], ctrl: null, want: false, label: false, isEnum: false };
      const s = c.stmt;
      if (lead && info[l].frozen) s.indent = oldCols[l];
      elseAt = null;
      if (op && v === ';') { endStmt(at); continue; }
      if (t.k === 'id') {
        if (v === 'case' || v === 'default') { s.label = true; if (c.isSwitch) c.seenLabel = true; }
        else if (v === 'if' || v === 'for' || v === 'while' || v === 'switch') { s.ctrl = v; s.want = true; }
        else if (v === 'else' || v === 'do') { s.ctrl = v; headDone(s, at); }
        else if (v === 'enum') s.isEnum = true;
        else if (isOp(nextSig(at), ':')) s.label = true;            // a label, or public: in a struct
        continue;
      }
    }
    const s = c.stmt;
    const want = s.want;
    s.want = false;
    if (t.k === 'id' && v === 'enum') s.isEnum = true;
    if (!op) continue;
    if (v === '(' || v === '[') {
      if (v === '(') s.isEnum = false;
      stack.push({ type: 'paren', stmt: s, head: want && v === '(' ? s : null });
    } else if (v === '{') {
      const init = s.isEnum || isOp(before, '=') || isOp(before, ',') || isWord(before, 'return');
      if (init) stack.push({ type: 'init', indent: s.indent + unit, close: s.indent });
      else stack.push({ type: 'block', indent: s.indent + unit, close: s.indent, isSwitch: s.ctrl === 'switch', seenLabel: false, stmt: null });
    } else if (v === ';') endStmt(at);
    else if (v === ':' && s.label) c.stmt = null;
  }

  // the spaces a comma or an operator lacks: the places in the text where one goes in
  const gaps = [];
  for (let at = 0, before = null; at < toks.length; at++) {
    const t = toks[at];
    if (!sig(t)) continue;
    const was = before;
    before = t;
    if (t.k !== 'op') continue;
    const v = text(t);
    const l = lineAt(t.s);
    if (info[l].frozen || l < first || l > last) continue;
    const after = code[t.e];
    const open = after !== undefined && after !== '\n' && !isSpace(after);
    if (v === ',') {
      if (open && !')]}'.includes(after)) gaps.push(t.e);
    } else if (SPACED.has(v)) {
      if (isWord(was, 'operator')) continue;
      if (v === '=' && isOp(was, '[') && isOp(nextSig(at), ']')) continue;      // [=] of a lambda
      if (t.s > starts[l] && !isSpace(code[t.s - 1])) gaps.push(t.s);
      if (open) gaps.push(t.e);
    }
  }

  const out = [];
  let changed = 0, g = 0;
  for (let l = 0; l < L; l++) {
    const a = starts[l], b = endOf(l);
    const was = code.slice(a, b);
    while (g < gaps.length && gaps[g] < a) g++;
    const f = info[l];
    if (l < first || l > last || f.frozen) { out.push(was); continue; }
    let i = a;
    while (i < b && isSpace(code[i])) i++;
    let body = '';
    for (let from = i; ;) {
      const to = g < gaps.length && gaps[g] <= b ? gaps[g] : -1;
      if (to < 0) { body += code.slice(from, b); break; }
      body += code.slice(from, to) + ' ';
      from = to;
      g++;
    }
    if (!f.keepTail) body = body.replace(/[ \t]+$/, '');
    let cols = oldCols[l], own = code.slice(a, i);
    if (f.shift >= 0) {
      // a line inside a block comment moves as far as the line the comment starts on
      const o = info[f.shift];
      const delta = f.shift >= first && f.shift <= last && !o.frozen && o.indent !== null ? o.indent - oldCols[f.shift] : 0;
      if (delta) { cols = Math.max(0, cols + delta); own = ' '.repeat(cols); }
    } else if (f.indent !== null) { cols = f.indent; own = ' '.repeat(cols); }
    const now = body ? own + body : f.keepTail ? was : '';
    if (now !== was) changed++;
    out.push(now);
  }
  const result = out.join('\n');
  if (!same(code, result)) {
    return { code, lines: 0, error: 'The file was left as it is: tidying it would have changed more than its spaces. That should not happen; the text may hold something the formatter does not understand.' };
  }
  return { code: result, lines: changed };
}

PG.format = { format, lex, same };
})(globalThis.PG = globalThis.PG || {});

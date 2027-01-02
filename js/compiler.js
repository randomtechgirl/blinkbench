// compiler.js
// Translates a subset of Arduino C++ into a JavaScript generator program.
//
//   tokenize()  text -> tokens, including #define / #ifdef / #include "file.h" handling
//   Parser      tokens -> syntax tree
//   Gen         syntax tree -> JavaScript source, with enough static typing to get
//               integer division, char printing and narrow-integer wrap-around right
//
// A sketch is one file or several, as in the Arduino IDE. The .ino files together are one
// translation unit and every .cpp or .c file is one of its own; a header is compiled
// wherever it is included. Each unit is read with its own macros, types and declarations,
// and the Linker joins them: one definition per function and per variable, found by the
// other units through a prototype or an extern declaration.
//
// A place in the source is one number: the index of the file times FILE_STEP plus the line.
// For the first file, the sketch itself, that is simply the line.
//
// Every user function becomes a generator (function*), so delay() can suspend the
// sketch and the simulator can advance virtual time. User identifiers are prefixed
// with "$" in the output, so they can never collide with JavaScript names.

(function (PG) {
'use strict';

const { CONSTS, PIN_CONSTS, FLOAT_CONSTS, FUNCS, CLASSES, OBJECTS, CLASS_ALIASES, STRING_METHODS } = PG.api;

const FILE_STEP = 100000;       // lines a file can have; see the note on places above
// A place -> { file: index in the list of files, line }
const locate = (pos) => ({ file: Math.floor((pos || 0) / FILE_STEP), line: (pos || 0) % FILE_STEP });

// line is a place while the error travels through the compiler; compile() turns it into
// the line and the name of the file (`file`) before it leaves.
class CompileError extends Error {
  constructor(message, line, col) {
    super(message);
    this.name = 'CompileError';
    this.line = line || 1;
    this.col = col || 1;
  }
}

/* ------------------------------------------------------------------ */
/* Tokenizer                                                          */
/* ------------------------------------------------------------------ */

const PUNCT = [
  '<<=', '>>=', '...', '->', '::',
  '++', '--', '&&', '||', '==', '!=', '<=', '>=', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '<<', '>>',
  '+', '-', '*', '/', '%', '=', '<', '>', '!', '~', '&', '|', '^', '?', ':', ';', ',', '.', '(', ')', '[', ']', '{', '}',
];

const ESCAPES = { n: '\n', t: '\t', r: '\r', 0: '\0', '\\': '\\', "'": "'", '"': '"', a: '\x07', b: '\b', f: '\f', v: '\v', e: '\x1b', '?': '?' };

function isIdStart(c) { return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c === '_'; }
function isDigit(c) { return c >= '0' && c <= '9'; }
function isIdPart(c) { return isIdStart(c) || isDigit(c); }

function lexRaw(src, startLine) {
  // Lexes plain C++ text (no directives). Returns tokens with line/col.
  const toks = [];
  let i = 0, line = startLine || 1, lineStart = 0;
  const n = src.length;
  const err = (msg) => { throw new CompileError(msg, line, i - lineStart + 1); };

  while (i < n) {
    const c = src[i];
    if (c === '\n') { line++; i++; lineStart = i; continue; }
    if (c === ' ' || c === '\t' || c === '\r') { i++; continue; }
    if (c === '\\' && src[i + 1] === '\n') { i += 2; line++; lineStart = i; continue; }
    if (c === '/' && src[i + 1] === '/') { while (i < n && src[i] !== '\n') i++; continue; }
    if (c === '/' && src[i + 1] === '*') {
      const startL = line;
      i += 2;
      while (i < n && !(src[i] === '*' && src[i + 1] === '/')) { if (src[i] === '\n') { line++; lineStart = i + 1; } i++; }
      if (i >= n) throw new CompileError('This /* comment is never closed with */', startL, 1);
      i += 2;
      continue;
    }
    const col = i - lineStart + 1;

    // raw string: R"delimiter( any text, line breaks and quotes included )delimiter"
    if (c === 'R' && src[i + 1] === '"') {
      const open = src.indexOf('(', i + 2);
      const delim = open < 0 ? null : src.slice(i + 2, open);
      if (delim === null || delim.length > 16 || /[\s\\)"]/.test(delim)) err('A raw string starts with R"( and ends with )"');
      const close = src.indexOf(')' + delim + '"', open + 1);
      if (close < 0) throw new CompileError(`This raw string is never closed with )${delim}"`, line, col);
      const text = src.slice(open + 1, close);
      toks.push({ t: 'str', v: text, line, col });
      for (let k = i; k < close; k++) if (src[k] === '\n') { line++; lineStart = k + 1; }
      i = close + delim.length + 2;
      continue;
    }

    if (isIdStart(c)) {
      let j = i + 1;
      while (j < n && isIdPart(src[j])) j++;
      toks.push({ t: 'id', v: src.slice(i, j), line, col });
      i = j;
      continue;
    }

    if (isDigit(c) || (c === '.' && isDigit(src[i + 1] || ''))) {
      let j = i, isFloat = false, value;
      if (c === '0' && (src[i + 1] === 'x' || src[i + 1] === 'X')) {
        j = i + 2;
        while (j < n && /[0-9a-fA-F]/.test(src[j])) j++;
        if (j === i + 2) err('Incomplete hexadecimal number');
        value = parseInt(src.slice(i + 2, j), 16);
      } else if (c === '0' && (src[i + 1] === 'b' || src[i + 1] === 'B') && /[01]/.test(src[i + 2] || '')) {
        j = i + 2;
        while (j < n && /[01]/.test(src[j])) j++;
        value = parseInt(src.slice(i + 2, j), 2);
      } else {
        while (j < n && isDigit(src[j])) j++;
        if (src[j] === '.' && src[j + 1] !== '.') { isFloat = true; j++; while (j < n && isDigit(src[j])) j++; }
        if ((src[j] === 'e' || src[j] === 'E') && (isDigit(src[j + 1] || '') || ((src[j + 1] === '+' || src[j + 1] === '-') && isDigit(src[j + 2] || '')))) {
          isFloat = true; j += 2;
          while (j < n && isDigit(src[j])) j++;
        }
        const text = src.slice(i, j);
        if (!isFloat && text.length > 1 && text[0] === '0' && /^[0-7]+$/.test(text)) value = parseInt(text, 8);
        else value = Number(text);
      }
      // suffixes: u, l, ul, ull, f
      let k = j;
      while (k < n && /[uUlL]/.test(src[k])) k++;
      if (k === j && (src[k] === 'f' || src[k] === 'F')) { isFloat = true; k++; }
      if (k < n && isIdPart(src[k])) err(`"${src.slice(i, k + 1)}" is not a valid number`);
      toks.push({ t: 'num', v: value, isFloat, line, col });
      i = k;
      continue;
    }

    if (c === '"' || c === "'") {
      let j = i + 1, out = '';
      while (j < n && src[j] !== c) {
        if (src[j] === '\n') err(c === '"' ? 'This string is missing its closing "' : "This character is missing its closing '");
        if (src[j] === '\\') {
          const e = src[j + 1];
          if (e === 'x') {
            let k = j + 2;
            while (k < n && k < j + 4 && /[0-9a-fA-F]/.test(src[k])) k++;
            out += String.fromCharCode(parseInt(src.slice(j + 2, k), 16) || 0);
            j = k;
            continue;
          }
          if (e >= '0' && e <= '7') {
            let k = j + 1;
            while (k < n && k < j + 4 && src[k] >= '0' && src[k] <= '7') k++;
            out += String.fromCharCode(parseInt(src.slice(j + 1, k), 8));
            j = k;
            continue;
          }
          out += (e in ESCAPES) ? ESCAPES[e] : e;
          j += 2;
          continue;
        }
        out += src[j++];
      }
      if (j >= n) err(c === '"' ? 'This string is missing its closing "' : "This character is missing its closing '");
      if (c === '"') toks.push({ t: 'str', v: out, line, col });
      else {
        if (out.length !== 1) err(`A character in single quotes must be exactly one character. For text, use double quotes: "${out}"`);
        toks.push({ t: 'chr', v: out.charCodeAt(0), line, col });
      }
      i = j + 1;
      continue;
    }

    let matched = null;
    for (const p of PUNCT) { if (src.startsWith(p, i)) { matched = p; break; } }
    if (!matched) err(`Unexpected character "${c}"`);
    toks.push({ t: 'op', v: matched, line, col });
    i += matched.length;
  }
  return toks;
}

function stripComment(text) {
  // removes // and /* */ from a single directive line, respecting strings
  let out = '', i = 0, q = null;
  while (i < text.length) {
    const c = text[i];
    if (q) { out += c; if (c === '\\') { out += text[i + 1] || ''; i += 2; continue; } if (c === q) q = null; i++; continue; }
    if (c === '"' || c === "'") { q = c; out += c; i++; continue; }
    if (c === '/' && text[i + 1] === '/') break;
    if (c === '/' && text[i + 1] === '*') { const e = text.indexOf('*/', i + 2); if (e < 0) break; i = e + 2; out += ' '; continue; }
    out += c; i++;
  }
  return out.trim();
}

const MAIN_FILE = 'sketch.ino';      // what the sketch itself is called among its files
// Headers of the C library: they do not bring the Arduino functions with them.
const C_HEADERS = new Set(['math.h', 'stdio.h', 'stdlib.h', 'string.h', 'stdint.h']);

// What a file of a sketch is, by its name: 'ino' (part of the sketch itself), 'header'
// (read where it is included), 'source' (compiled on its own), or null.
function fileKind(name) {
  if (/\.ino$/i.test(name)) return 'ino';
  if (/\.(h|hpp)$/i.test(name)) return 'header';
  if (/\.(cpp|c)$/i.test(name)) return 'source';
  return null;
}

// Reads one translation unit into a list of tokens.
//   files   every file of the sketch, [{ name, code }]; a place names a file by its index
//   roots   the indexes of the files the unit is made of: the .ino files, or one .cpp file
//   isC     the unit is a .c file, which is compiled as C
// An #include of a file of the sketch is read in place, with the macros that are defined
// at that point; any other #include is noted in `includes`.
// Returns { tokens, includes, macros, used, counts }: used holds the files that were read,
// and counts says how often each of them added code (a second reading that an include guard
// skips adds none).
function tokenize(files, roots, isC) {
  if (typeof files === 'string') files = [{ name: MAIN_FILE, code: files }];
  if (!roots) roots = [0];
  const macros = new Map();   // name -> tokens
  for (const [name, value] of [['ESP32', 1], ['ARDUINO', 10819], ['ARDUINO_ARCH_ESP32', 1], ['__cplusplus', isC ? 0 : 201703]]) {
    if (value) macros.set(name, [{ t: 'num', v: value, isFloat: false, line: 1, col: 1 }]);
  }
  const includes = [];
  const out = [];
  const once = new Set();     // files that said #pragma once
  const used = new Set();
  const counts = new Map();
  const stack = [];           // the files being read, the innermost last

  function expandInto(tok, target, depth) {
    if (tok.t === 'id' && macros.has(tok.v) && depth < 20) {
      for (const m of macros.get(tok.v)) expandInto({ ...m, line: tok.line, col: tok.col }, target, depth + 1);
    } else target.push(tok);
  }

  // #include: a file of the sketch is read here and now, a library is only noted.
  function include(name, quoted, lineNo, fail) {
    const plain = name.replace(/^\.\//, '');
    let at = files.findIndex((f) => f.name === plain);
    if (at >= 0 && !quoted && KNOWN_HEADERS.has(plain)) at = -1;      // <Wire.h> is the library, whatever the sketch holds
    if (at < 0) {
      if (quoted && !KNOWN_HEADERS.has(name)) {
        const near = files.find((f) => f.name.toLowerCase() === plain.toLowerCase());
        if (near) fail(`There is no file "${name}" in this sketch, but there is "${near.name}". Capital and small letters count.`);
        if (/[\\/]/.test(plain)) fail(`"${name}" names a folder, and a sketch here is a flat list of files. Add the file to the sketch and include it by its name alone.`);
        fail(`There is no file "${name}" in this sketch, and no built-in library of that name. Add the file with the + next to the file names, or check the spelling.`);
      }
      includes.push({ name, line: lineNo });
      return;
    }
    const kind = fileKind(files[at].name);
    if (kind !== 'header') {
      fail(kind === 'ino' ? `"${plain}" is a part of the sketch itself: all .ino files are joined into one before compiling, so it needs no #include.`
        : `"${plain}" is compiled on its own, so it cannot be included. Put the declarations other files need into a header (${plain.replace(/\.\w+$/, '.h')}) and include that.`);
    }
    if (once.has(at)) return;
    if (stack.length > 40) fail(`"${plain}" includes itself, directly or through another header. Put #pragma once on its first line.`);
    read(at);
  }

  function read(fi) {
    const base = fi * FILE_STEP;
    const lines = files[fi].code.replace(/\r\n?/g, '\n').split('\n');
    if (lines.length >= FILE_STEP) throw new CompileError(`${files[fi].name} is too long for this simulator`, base + 1, 1);
    used.add(fi);
    stack.push(fi);
    const before = out.length;
    const condStack = [];       // { taken, parentActive, line }
    let active = true;
    let inBlockComment = false;
    let rawEnd = null;            // inside a raw string that runs over several lines: its closing text
    let chunk = '', chunkLine = base + 1;

    const flush = () => {
      if (chunk.trim()) {
        const raw = lexRaw(chunk, chunkLine);
        for (const t of raw) expandInto(t, out, 0);
      }
      chunk = '';
    };

    for (let li = 0; li < lines.length; li++) {
      const text = lines[li];
      const lineNo = base + li + 1;
      const trimmed = text.trimStart();

      if (!inBlockComment && !rawEnd && trimmed.startsWith('#')) {
        // join continuation lines
        let full = trimmed;
        let extra = 0;
        while (full.endsWith('\\') && li + 1 < lines.length) { full = full.slice(0, -1) + ' ' + lines[++li]; extra++; }
        flush();
        chunkLine = lineNo + extra + 1;
        const body = stripComment(full.slice(1));
        const m = /^([a-zA-Z_]+)\s*(.*)$/.exec(body);
        if (!m) continue;
        const dir = m[1], rest = m[2].trim();
        const fail = (msg) => { throw new CompileError(msg, lineNo, 1); };

        if (dir === 'ifdef' || dir === 'ifndef' || dir === 'if') {
          let cond;
          if (dir === 'ifdef') cond = macros.has(rest);
          else if (dir === 'ifndef') cond = !macros.has(rest);
          else cond = evalIf(rest, macros);
          condStack.push({ parentActive: active, taken: cond, line: lineNo });
          active = active && cond;
        } else if (dir === 'elif' || dir === 'else') {
          const top = condStack[condStack.length - 1];
          if (!top) fail(`#${dir} without a matching #if`);
          const cond = dir === 'else' ? true : evalIf(rest, macros);
          active = top.parentActive && !top.taken && cond;
          if (active) top.taken = true;
        } else if (dir === 'endif') {
          const top = condStack.pop();
          if (!top) fail('#endif without a matching #if');
          active = top.parentActive;
        } else if (!active) {
          // skipped region
        } else if (dir === 'include') {
          const inc = /^([<"])([^>"]+)[>"]/.exec(rest);
          if (!inc) fail('#include needs a file name, for example #include <Wire.h>');
          include(inc[2].trim(), inc[1] === '"', lineNo, fail);
        } else if (dir === 'define') {
          const dm = /^([A-Za-z_][A-Za-z0-9_]*)(\(?)(.*)$/.exec(rest);
          if (!dm) fail('#define needs a name, for example #define LED_PIN 4');
          if (dm[2] === '(') fail(`Macros with parameters, such as ${dm[1]}(...), are not supported here. Write a normal function instead.`);
          const repl = lexRaw(dm[3], lineNo);
          const expanded = [];
          for (const t of repl) expandInto(t, expanded, 0);
          macros.set(dm[1], expanded);
        } else if (dir === 'undef') {
          macros.delete(rest);
        } else if (dir === 'pragma' || dir === 'error' || dir === 'warning' || dir === 'line') {
          if (dir === 'error') fail('#error ' + rest);
          if (dir === 'pragma' && /^once\b/.test(rest)) once.add(fi);
        } else {
          fail(`Unknown preprocessor directive #${dir}`);
        }
        continue;
      }

      if (!active) {
        // keep line numbering, drop content (but track block comments roughly)
        if (!chunk) chunkLine = lineNo + 1;
        else chunk += '\n';
        continue;
      }
      if (!chunk) chunkLine = lineNo;
      chunk += text + '\n';
      // track /* */ across lines so a '#' inside a comment is not a directive
      let k = 0;
      while (k < text.length) {
        if (inBlockComment) { const e = text.indexOf('*/', k); if (e < 0) break; inBlockComment = false; k = e + 2; continue; }
        if (rawEnd) { const e = text.indexOf(rawEnd, k); if (e < 0) break; k = e + rawEnd.length; rawEnd = null; continue; }
        const ch = text[k];
        if (ch === 'R' && text[k + 1] === '"' && !(k > 0 && isIdPart(text[k - 1]))) {
          const open = text.indexOf('(', k + 2);
          if (open >= 0) { rawEnd = ')' + text.slice(k + 2, open) + '"'; k = open + 1; continue; }
        }
        if (ch === '"' || ch === "'") { k++; while (k < text.length && text[k] !== ch) { if (text[k] === '\\') k++; k++; } k++; continue; }
        if (ch === '/' && text[k + 1] === '/') break;
        if (ch === '/' && text[k + 1] === '*') { inBlockComment = true; k += 2; continue; }
        k++;
      }
    }
    flush();
    if (condStack.length) throw new CompileError('This #if is never closed with #endif', condStack[condStack.length - 1].line, 1);
    stack.pop();
    if (out.length > before) counts.set(fi, (counts.get(fi) || 0) + 1);
    return base + lines.length;
  }

  let last = 1;
  for (const fi of roots) last = read(fi);
  out.push({ t: 'eof', v: '<end of file>', what: roots[0] === 0 ? 'the end of the sketch' : `the end of ${files[roots[0]].name}`, line: last, col: 1 });
  return { tokens: out, includes, macros, used, counts };
}

function evalIf(expr, macros) {
  let e = expr.replace(/defined\s*\(\s*(\w+)\s*\)|defined\s+(\w+)/g, (_, a, b) => (macros.has(a || b) ? '1' : '0'));
  e = e.replace(/[A-Za-z_]\w*/g, (name) => {
    const m = macros.get(name);
    return m && m.length === 1 && m[0].t === 'num' ? String(m[0].v) : '0';
  });
  if (!/^[\d\s()!&|<>=+\-*/%.]*$/.test(e)) return true;
  // tiny safe evaluator: only digits and operators reach here; evaluate by hand
  try { return !!evalArith(e); } catch (_) { return true; }
}

function evalArith(text) {
  // recursive descent over || && comparison + - * / ! ()
  let i = 0;
  const ws = () => { while (text[i] === ' ') i++; };
  const peek = (s) => { ws(); return text.startsWith(s, i); };
  const eat = (s) => { if (peek(s)) { i += s.length; return true; } return false; };
  const prim = () => {
    ws();
    if (eat('(')) { const v = or(); eat(')'); return v; }
    if (eat('!')) return prim() ? 0 : 1;
    if (eat('-')) return -prim();
    const m = /^\d+(\.\d+)?/.exec(text.slice(i));
    if (!m) throw new Error('bad');
    i += m[0].length;
    return Number(m[0]);
  };
  const mul = () => { let v = prim(); for (;;) { if (eat('*')) v *= prim(); else if (eat('/')) v /= prim(); else if (eat('%')) v %= prim(); else return v; } };
  const add = () => { let v = mul(); for (;;) { if (eat('+')) v += mul(); else if (peek('-')) { i++; v -= mul(); } else return v; } };
  const cmp = () => {
    let v = add();
    for (;;) {
      if (eat('==')) v = v === add() ? 1 : 0; else if (eat('!=')) v = v !== add() ? 1 : 0;
      else if (eat('<=')) v = v <= add() ? 1 : 0; else if (eat('>=')) v = v >= add() ? 1 : 0;
      else if (eat('<')) v = v < add() ? 1 : 0; else if (eat('>')) v = v > add() ? 1 : 0;
      else return v;
    }
  };
  const and = () => { let v = cmp(); while (eat('&&')) { const r = cmp(); v = v && r ? 1 : 0; } return v; };
  const or = () => { let v = and(); while (eat('||')) { const r = and(); v = v || r ? 1 : 0; } return v; };
  return or();
}

/* ------------------------------------------------------------------ */
/* Types                                                              */
/* ------------------------------------------------------------------ */

const QUALIFIERS = new Set(['const', 'static', 'volatile', 'extern', 'inline', 'constexpr', 'register', 'IRAM_ATTR', 'ARDUINO_ISR_ATTR', 'PROGMEM', 'RTC_DATA_ATTR', 'DRAM_ATTR', 'mutable']);
const BASE_WORDS = new Set(['void', 'bool', 'boolean', 'char', 'short', 'int', 'long', 'float', 'double', 'signed', 'unsigned',
  'byte', 'word', 'size_t', 'uint8_t', 'int8_t', 'uint16_t', 'int16_t', 'uint32_t', 'int32_t', 'uint64_t', 'int64_t', 'String', 'auto',
  'uint', 'ulong', 'time_t', 'IPAddress']);

const SIMPLE_TYPES = {
  void: 'void', bool: 'bool', boolean: 'bool', char: 'char', byte: 'u8', word: 'u16', size_t: 'u32',
  uint8_t: 'u8', int8_t: 'i8', uint16_t: 'u16', int16_t: 'i16', uint32_t: 'u32', int32_t: 'i32', uint64_t: 'u64', int64_t: 'i64',
  float: 'float', double: 'float', String: 'String', auto: 'unknown', uint: 'u32', ulong: 'u32', time_t: 'i64', IPAddress: 'String',
};

const INT_TYPES = new Set(['bool', 'char', 'i8', 'u8', 'i16', 'u16', 'i32', 'u32', 'i64', 'u64']);
const TYPE_SIZE = { bool: 1, char: 1, i8: 1, u8: 1, i16: 2, u16: 2, i32: 4, u32: 4, i64: 8, u64: 8, float: 4, String: 16, unknown: 4, void: 1 };
const TYPE_LABEL = { bool: 'bool', char: 'char', i8: 'int8_t', u8: 'uint8_t', i16: 'int16_t', u16: 'uint16_t', i32: 'int', u32: 'unsigned long', i64: 'long long', u64: 'unsigned long long', float: 'float', String: 'String', unknown: 'auto', void: 'void' };

const isInt = (t) => typeof t === 'string' && INT_TYPES.has(t);
const isFloat = (t) => t === 'float';
const isArr = (t) => t && typeof t === 'object' && 'arr' in t;
const isCls = (t) => t && typeof t === 'object' && 'cls' in t;
const isStruct = (t) => t && typeof t === 'object' && 'struct' in t;
const typeLabel = (t) => (isArr(t) ? typeLabel(t.arr) + '[]' : isCls(t) ? t.cls : isStruct(t) ? t.struct : TYPE_LABEL[t] || String(t));

function arithType(a, b) {
  if (a === 'unknown' || b === 'unknown') return 'unknown';
  if (a === 'float' || b === 'float') return 'float';
  if (!isInt(a) || !isInt(b)) return 'unknown';
  if (a === 'u64' || b === 'u64') return 'u64';
  if (a === 'i64' || b === 'i64') return 'i64';
  if (a === 'u32' || b === 'u32') return 'u32';
  return 'i32';
}

/* ------------------------------------------------------------------ */
/* Parser                                                             */
/* ------------------------------------------------------------------ */

const BIN_PREC = {
  '||': 1, '&&': 2, '|': 3, '^': 4, '&': 5, '==': 6, '!=': 6,
  '<': 7, '>': 7, '<=': 7, '>=': 7, '<<': 8, '>>': 8, '+': 9, '-': 9, '*': 10, '/': 10, '%': 10,
};
const ASSIGN_OPS = new Set(['=', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '<<=', '>>=']);
const UNSUPPORTED_KEYWORDS = {
  class: 'Classes are not supported in this simulator. Use plain functions and global variables.',
  union: 'Unions are not supported in this simulator.',
  template: 'Templates are not supported in this simulator.',
  namespace: 'Namespaces are not supported in this simulator.',
  using: '"using" is not supported in this simulator.',
  goto: 'goto is not supported in this simulator. Use loops and functions.',
  try: 'Exceptions are not available on Arduino.',
  throw: 'Exceptions are not available on Arduino.',
  new: 'Dynamic allocation with new is not supported in this simulator.',
  delete: 'Dynamic allocation with delete is not supported in this simulator.',
};

const LIB_ENUMS = ['sntp_sync_status_t', 'esp_sleep_wakeup_cause_t', 'gpio_num_t', 'esp_err_t', 'wl_status_t', 'wifi_band_t', 'wifi_band_mode_t', 'wifi_auth_mode_t',
  'WiFiEvent_t', 'arduino_event_id_t', 'wifi_mode_t', 'wifi_power_t', 'wifi_interface_t', 'wifi_second_chan_t', 'esp_now_send_status_t', 'esp_mac_type_t', 'wifi_err_reason_t', 'KeyState', 'sdcard_type_t',
  'eNotifyAction', 'eTaskState'];
// what a callback gets handed, and what a sketch fills in itself (those can be declared)
const LIB_STRUCTS = ['WiFiEventInfo_t', 'arduino_event_info_t', 'esp_now_recv_info_t', 'esp_now_recv_info', 'wifi_tx_info_t', 'esp_now_peer_info_t', 'sensors_event_t', 'TS_Point', 'decode_results', 'MIFARE_Key', 'MFRC522_Uid', 'esp_task_wdt_config_t'];
const DECLARABLE = new Set(['esp_now_peer_info_t', 'sensors_event_t', 'TS_Point', 'decode_results', 'MIFARE_Key', 'esp_task_wdt_config_t']);
// names the libraries give to plain types. fixed: an array of that many, as in "DeviceAddress probe;"
const LIB_TYPES = [['KeypadEvent', 'char'], ['DeviceAddress', { arr: 'u8', fixed: 8 }],
  ['MFRC522_StatusCode', 'i32'], ['MFRC522_PICC_Type', 'i32'], ['MFRC522_PICC_Command', 'i32'], ['decode_type_t', 'i32'], ['IRData', 'unknown'],
  // FreeRTOS and the hardware timers: handles are values the sketch only hands on
  ['TaskHandle_t', 'unknown'], ['QueueHandle_t', 'unknown'], ['SemaphoreHandle_t', 'unknown'], ['TimerHandle_t', 'unknown'],
  ['TaskFunction_t', 'unknown'], ['portMUX_TYPE', 'unknown'], ['hw_timer_t', 'unknown'],
  ['TickType_t', 'u32'], ['BaseType_t', 'i32'], ['UBaseType_t', 'u32']];
// Of those, the ones that stand for a thing of a library. A variable of such a type holds
// whatever it is given, a pointer to one is the same thing again, and without a value it is NULL.
const HANDLE_TYPES = new Set(['TaskHandle_t', 'QueueHandle_t', 'SemaphoreHandle_t', 'TimerHandle_t', 'TaskFunction_t', 'portMUX_TYPE', 'hw_timer_t']);

// Names that stand for a number which depends on the chip of the board.
const CHIP_CONSTS = {
  ARDUINO_RUNNING_CORE: (b) => (b.cpu.cores > 1 ? 1 : 0),
  CONFIG_ARDUINO_RUNNING_CORE: (b) => (b.cpu.cores > 1 ? 1 : 0),
  portNUM_PROCESSORS: (b) => b.cpu.cores,
  configNUM_CORES: (b) => b.cpu.cores,
  SOC_CPU_CORES_NUM: (b) => b.cpu.cores,
};

// A type that a library class keeps inside itself, as in MFRC522::MIFARE_Key key; The three
// tokens become one, with the name the type has in the tables above.
function scopedTypes(tokens) {
  const out = [];
  for (let i = 0; i < tokens.length; i++) {
    const a = tokens[i], b = tokens[i + 1], c = tokens[i + 2];
    // fs::File is the File of the SD card and of the file systems in the flash
    if (a.t === 'id' && a.v === 'fs' && b && b.t === 'op' && b.v === '::' && c && c.t === 'id' && c.v === 'File') { out.push(c); i += 2; continue; }
    const types = a.t === 'id' && Object.prototype.hasOwnProperty.call(CLASSES, a.v) ? CLASSES[a.v].types : null;
    if (types && b && b.t === 'op' && b.v === '::' && c && c.t === 'id' && Object.prototype.hasOwnProperty.call(types, c.v)) {
      out.push({ ...a, v: types[c.v] });
      i += 2;
    } else {
      // MFRC522::Something name: a declaration with a type the class does not have
      const d = tokens[i + 3];
      if (types && b && b.t === 'op' && b.v === '::' && c && c.t === 'id' && d && d.t === 'id' && !(CLASSES[a.v].consts && c.v in CLASSES[a.v].consts)) {
        throw new CompileError(`${a.v} has no type called "${c.v}". It has: ${Object.keys(types).map((n) => `${a.v}::${n}`).join(', ')}.`, c.line, c.col);
      }
      out.push(a);
    }
  }
  return out;
}

class Parser {
  constructor(tokens) {
    this.toks = scopedTypes(tokens);
    this.p = 0;
    // enum names of the libraries -> 'i32'; their structs -> 'unknown', read field by field
    this.userTypes = new Map([...LIB_ENUMS.map((n) => [n, 'i32']), ...LIB_STRUCTS.map((n) => [n, 'unknown']), ...LIB_TYPES]);
  }

  get tok() { return this.toks[this.p]; }
  peek(k = 1) { return this.toks[Math.min(this.p + k, this.toks.length - 1)]; }
  next() { return this.toks[this.p++]; }
  isOp(v) { const t = this.tok; return t.t === 'op' && t.v === v; }
  isId(v) { const t = this.tok; return t.t === 'id' && (v === undefined || t.v === v); }
  eatOp(v) { if (this.isOp(v)) { this.p++; return true; } return false; }

  fail(msg, tok) { tok = tok || this.tok; throw new CompileError(msg, tok.line, tok.col); }

  describe(tok) {
    if (tok.t === 'eof') return tok.what || 'the end of the sketch';
    if (tok.t === 'str') return 'a string';
    if (tok.t === 'num') return `"${tok.v}"`;
    if (tok.t === 'chr') return 'a character';
    return `"${tok.v}"`;
  }

  expectOp(v, context) {
    if (this.isOp(v)) return this.next();
    const prev = this.toks[this.p - 1];
    if (v === ';' && prev) {
      // The classic one. Point at the end of the previous line, like GCC does.
      throw new CompileError(`Missing ";" ${context || 'at the end of this statement'}`, prev.line, prev.col + String(prev.v).length);
    }
    this.fail(`Expected "${v}" ${context || ''} but found ${this.describe(this.tok)}`.replace('  ', ' '));
  }

  expectId(context) {
    if (this.tok.t === 'id') return this.next();
    this.fail(`Expected a name ${context || ''} but found ${this.describe(this.tok)}`.replace('  ', ' '));
  }

  // ---- types

  isClassName(name) { return name in CLASSES || name in CLASS_ALIASES; }

  isTypeStart(tok = this.tok) {
    if (tok.t !== 'id') return false;
    return QUALIFIERS.has(tok.v) || BASE_WORDS.has(tok.v) || this.isClassName(tok.v) || this.userTypes.has(tok.v) || tok.v === 'struct';
  }

  parseTypeSpec() {
    // qualifiers and base type words in any order
    const start = this.tok;
    let isConst = false, isStatic = false, isRtc = false, isExtern = false, isInline = false;
    const words = [];
    const written = [];           // the words of the type itself, for the debugger's list
    let cls = null, user = null;
    for (;;) {
      const t = this.tok;
      if (t.t !== 'id') break;
      if (!QUALIFIERS.has(t.v) && !(cls || user)) written.push(t.v);
      if (QUALIFIERS.has(t.v)) {
        if (t.v === 'const' || t.v === 'constexpr') isConst = true;
        if (t.v === 'static') isStatic = true;
        if (t.v === 'extern') isExtern = true;
        if (t.v === 'inline') isInline = true;
        if (t.v === 'RTC_DATA_ATTR') isRtc = true;
        this.p++;
        continue;
      }
      if (cls || user) break;
      if (t.v === 'struct' && !words.length) {
        // "struct Message m;" is the C way to write "Message m;"
        const n = this.peek();
        if (n.t !== 'id' || !isStruct(this.userTypes.get(n.v))) this.fail(n.t === 'id' ? `There is no struct called "${n.v}" above this line` : 'Expected the name of a struct after "struct"', n);
        this.p++;
        continue;
      }
      if (BASE_WORDS.has(t.v)) {
        // a second base word is only legal in combinations such as "unsigned long"
        if (words.length && !this.combinable(words, t.v)) { written.pop(); break; }
        words.push(t.v);
        this.p++;
        continue;
      }
      if (!words.length && this.isClassName(t.v)) { cls = CLASS_ALIASES[t.v] || t.v; this.p++; continue; }
      if (!words.length && this.userTypes.has(t.v)) { user = t.v; this.p++; continue; }
      written.pop();              // not part of the type after all
      break;
    }
    let type;
    if (cls) type = { cls };
    else if (user) type = this.userTypes.get(user);
    else if (!words.length) this.fail(`Expected a type but found ${this.describe(this.tok)}`, start);
    else type = this.combineWords(words, start);
    return { type, isConst, isStatic, isRtc, isExtern, isInline, tok: start, struct: user && DECLARABLE.has(user) ? user : null, handle: !!user && HANDLE_TYPES.has(user), label: written.join(' ') };
  }

  combinable(words, w) {
    const multi = new Set(['unsigned', 'signed', 'long', 'short', 'int', 'char']);
    return multi.has(w) && words.every((x) => multi.has(x));
  }

  combineWords(words, tok) {
    if (words.length === 1 && words[0] in SIMPLE_TYPES) return SIMPLE_TYPES[words[0]];
    const has = (w) => words.includes(w);
    const unsigned = has('unsigned');
    const longs = words.filter((w) => w === 'long').length;
    if (has('char')) return unsigned ? 'u8' : has('signed') ? 'i8' : 'char';
    if (has('short')) return unsigned ? 'u16' : 'i16';
    if (longs >= 2) return unsigned ? 'u64' : 'i64';
    if (longs === 1 || has('int') || has('signed') || unsigned) return unsigned ? 'u32' : 'i32';
    this.fail(`"${words.join(' ')}" is not a type this simulator knows`, tok);
  }

  // After a type spec: optional * or & in front of a declarator name.
  // this.constSelf says whether the thing declared is const itself: "const int x" and
  // "char* const p" are, "const char* p" is a pointer that can change. It decides whether
  // a global variable belongs to its file alone.
  parsePointerSuffix(spec) {
    let type = spec.type;
    this.constSelf = spec.isConst;
    this.stars = 0;               // how many * the declarator has, for the debugger's list
    while (this.isOp('*') || this.isOp('&')) {
      const t = this.next();
      this.stars++;
      if (t.v === '&') this.fail('Reference parameters and variables (&) are not supported in this simulator. Return a value or use a global variable.', t);
      if (spec.handle) { /* hw_timer_t *timer: the handle itself */ }
      else if (type === 'char') type = 'String';            // char* is treated as text
      else if (type === 'String') type = { arr: 'String', ptr: true };
      else type = { arr: type, ptr: true };
      this.constSelf = false;
      while (this.isId('const')) { this.p++; this.constSelf = true; }
    }
    return type;
  }

  // ---- program

  parseProgram() {
    const decls = [];
    const cBlocks = [];           // the extern "C" { blocks that are open
    let cNext = false;            // extern "C" in front of a single declaration
    while (this.tok.t !== 'eof') {
      if (this.eatOp(';')) continue;
      if (this.isId('extern') && this.peek().t === 'str') {
        // extern "C": what follows is linked the way a .c file names its functions
        const kw = this.next(), lang = this.next();
        if (lang.v !== 'C' && lang.v !== 'C++') this.fail(`extern "${lang.v}" does not exist. The only one in use is extern "C".`, lang);
        if (this.eatOp('{')) cBlocks.push({ tok: kw, c: lang.v === 'C' });
        else cNext = lang.v === 'C';
        continue;
      }
      if (cBlocks.length && this.isOp('}')) { this.next(); cBlocks.pop(); continue; }
      const d = this.parseTopLevel();
      if (cNext || (cBlocks.length && cBlocks[cBlocks.length - 1].c)) d.cLink = true;
      cNext = false;
      decls.push(d);
    }
    if (cBlocks.length) this.fail('This extern "C" { is never closed with "}"', cBlocks[cBlocks.length - 1].tok);
    return { kind: 'Program', decls };
  }

  parseTopLevel() {
    const t = this.tok;
    if (t.t === 'id' && t.v in UNSUPPORTED_KEYWORDS) this.fail(UNSUPPORTED_KEYWORDS[t.v]);
    if (this.isId('enum')) return this.parseEnum();
    if (this.isId('typedef')) return this.parseTypedef(true);
    if (this.isStructDef()) return this.parseStructDef(true);
    if (!this.isTypeStart()) {
      if (t.t === 'id' && this.peek().t === 'id') {
        this.fail(`"${t.v}" is not a type this simulator knows. Supported types include int, long, float, bool, char, byte, String, and the library classes listed in the Reference tab.`);
      }
      this.fail(`Code must be inside a function such as setup() or loop(). Found ${this.describe(t)} at the top level.`);
    }
    const spec = this.parseTypeSpec();
    const type = this.parsePointerSuffix(spec);
    const nameTok = this.expectId('after the type');
    if (this.isOp('(') && this.looksLikeFunction(type)) return this.parseFunction(type, nameTok, spec);
    return this.parseVarDeclRest(spec, type, nameTok, true);
  }

  // Distinguishes "int f(int a) {...}" and "int f();" from "Servo s(1, 2);".
  looksLikeFunction(type) {
    // scan to matching ')'
    let depth = 0, k = this.p;
    for (; k < this.toks.length; k++) {
      const t = this.toks[k];
      if (t.t === 'op' && t.v === '(') depth++;
      else if (t.t === 'op' && t.v === ')') { depth--; if (depth === 0) break; }
      else if (t.t === 'eof') break;
    }
    const after = this.toks[k + 1];
    if (after && after.t === 'op' && after.v === '{') return true;
    const first = this.toks[this.p + 1];
    const classy = isCls(type) || type === 'String';
    if (!classy) return true;
    // class type: prototype only if params are empty/void or start with a type
    if (first.t === 'op' && first.v === ')') return type === 'String';
    return this.isTypeStart(first) && this.toks[this.p + 2].t === 'id';
  }

  // ---- structs and typedef

  // "struct Name {" or "struct {": the definition of a struct, not the use of one.
  isStructDef() {
    if (!this.isId('struct')) return false;
    const a = this.peek(), b = this.peek(2);
    return (a.t === 'op' && a.v === '{') || (a.t === 'id' && b.t === 'op' && b.v === '{');
  }

  // The part in braces: fields with plain types, arrays of them, and other structs.
  parseStructBody() {
    const kw = this.next();
    const tag = this.tok.t === 'id' ? this.next() : null;
    this.expectOp('{', 'to start the fields of the struct');
    const fields = [];
    while (!this.isOp('}')) {
      if (this.tok.t === 'eof') this.fail('This struct is never closed with "}"', kw);
      if (!this.isTypeStart()) this.fail(`Expected the type of a field but found ${this.describe(this.tok)}`);
      const spec = this.parseTypeSpec();
      for (;;) {
        const type = this.parsePointerSuffix(spec);
        const id = this.expectId('for the field');
        if (this.isOp('(')) this.fail('Functions inside a struct are not supported in this simulator. Write a normal function that takes the struct.', id);
        const dims = [];
        while (this.eatOp('[')) { dims.push(this.parseCond()); this.expectOp(']', 'to close the array size'); }
        let init = null;
        if (this.eatOp('=')) init = this.isOp('{') ? this.parseInitList() : this.parseAssign();
        if (fields.some((f) => f.name === id.v)) this.fail(`This struct already has a field called "${id.v}"`, id);
        fields.push({ name: id.v, type, dims, init, tok: id });
        if (!this.eatOp(',')) break;
      }
      this.expectOp(';', 'after the field');
    }
    this.expectOp('}', 'to end the struct');
    return { kw, tag, fields };
  }

  defineStruct(name, tok) {
    if (this.userTypes.has(name) || this.isClassName(name) || BASE_WORDS.has(name)) this.fail(`"${name}" is already the name of a type`, tok);
    this.userTypes.set(name, { struct: name });
  }

  // struct Name { ... };   or with variables right behind it: struct { ... } point;
  parseStructDef(topLevel) {
    const { kw, tag, fields } = this.parseStructBody();
    const name = tag ? tag.v : `struct${this.anon = (this.anon || 0) + 1}`;
    this.defineStruct(name, tag || kw);
    const node = { kind: 'Struct', name, fields, line: kw.line, tok: tag || kw, vars: null };
    if (this.eatOp(';')) return node;
    const spec = { type: { struct: name }, isConst: false, isStatic: false, isRtc: false, tok: kw, struct: null };
    const type = this.parsePointerSuffix(spec);
    node.vars = this.parseVarDeclRest(spec, type, this.expectId('after the struct'), topLevel);
    return node;
  }

  // typedef struct { ... } Name;   typedef enum { ... } Name;   typedef uint8_t Name;
  parseTypedef() {
    const kw = this.next();
    if (this.isStructDef()) {
      const { tag, fields } = this.parseStructBody();
      const alias = this.expectId('for the name of the new type');
      this.defineStruct(alias.v, alias);
      // "typedef struct Tag { ... } Name;": both names mean the same
      if (tag && tag.v !== alias.v && !this.userTypes.has(tag.v)) this.userTypes.set(tag.v, { struct: alias.v });
      this.expectOp(';', 'after the typedef');
      return { kind: 'Struct', name: alias.v, fields, line: kw.line, tok: alias, vars: null };
    }
    if (this.isId('enum')) return this.parseEnum(true);
    if (!this.isTypeStart()) this.fail(`Expected a type after typedef but found ${this.describe(this.tok)}`);
    const spec = this.parseTypeSpec();
    const type = this.parsePointerSuffix(spec);
    if (this.isOp('(')) this.fail('A typedef for a function pointer is not supported in this simulator. Pass the name of the function directly.', this.tok);
    const alias = this.expectId('for the name of the new type');
    if (this.isOp('[')) this.fail('A typedef for an array is not supported in this simulator. Declare the array where it is used.', this.tok);
    if (this.userTypes.has(alias.v) || this.isClassName(alias.v) || BASE_WORDS.has(alias.v)) this.fail(`"${alias.v}" is already the name of a type`, alias);
    this.userTypes.set(alias.v, type);
    this.expectOp(';', 'after the typedef');
    return { kind: 'Empty', line: kw.line };
  }

  parseEnum(typedef) {
    const kw = this.next();
    if (this.isId('class') || this.isId('struct')) this.fail('"enum class" is not supported in this simulator. Use a plain enum.');
    let name = null;
    if (this.tok.t === 'id') name = this.next().v;
    if (this.eatOp(':')) this.parseTypeSpec();
    this.expectOp('{', 'to start the enum list');
    const items = [];
    while (!this.isOp('}')) {
      const id = this.expectId('for the enum value');
      let value = null;
      if (this.eatOp('=')) value = this.parseCond();
      items.push({ name: id.v, value, tok: id });
      if (!this.eatOp(',')) break;
    }
    this.expectOp('}', 'to end the enum list');
    if (name) this.userTypes.set(name, 'i32');
    if (typedef) this.userTypes.set(this.expectId('for the name of the new type').v, 'i32');
    // "enum X {...} var;" is rare; just require the semicolon
    this.expectOp(';', 'after the enum');
    return { kind: 'Enum', name, items, line: kw.line };
  }

  // A function without a name, written where it is used: []() { ... }
  // Only the form that takes nothing and returns nothing, which is what callbacks need.
  parseLambda(open) {
    while (!this.isOp(']')) {
      if (this.tok.t === 'eof') this.fail('This "[" is never closed', open);
      this.p++;                        // capture list: [], [&], [=], [this] all mean the same here
    }
    this.p++;
    if (this.eatOp('(')) {
      if (this.isId('void')) this.p++;
      if (!this.isOp(')')) this.fail('A function written in place with []() { ... } cannot take parameters in this simulator. Write a normal function and pass its name.', this.tok);
      this.p++;
    }
    if (!this.isOp('{')) this.fail(`Expected "{" to start the body of the function but found ${this.describe(this.tok)}`);
    const body = this.parseBlock();
    return { kind: 'Lambda', body, tok: open };
  }

  parseFunction(retType, nameTok, spec) {
    // static and inline: the function belongs to the file it is written in
    const own = { isStatic: spec.isStatic, isInline: spec.isInline };
    this.expectOp('(');
    const params = [];
    if (this.isId('void') && this.peek().t === 'op' && this.peek().v === ')') this.p++;
    while (!this.isOp(')')) {
      const spec = this.parseTypeSpec();
      let type = this.parsePointerSuffix(spec);
      let label = writtenType(spec, this.stars, 0);
      let name = null, tok = this.tok;
      if (this.tok.t === 'id') name = this.next().v;
      while (this.eatOp('[')) {
        if (!this.isOp(']')) this.parseCond();
        this.expectOp(']');
        type = { arr: type, ptr: true };
        if (label) label += '[]';
      }
      let def = null;
      if (this.eatOp('=')) def = this.parseAssign();
      params.push({ type, name, def, tok, label });
      if (!this.eatOp(',')) break;
    }
    this.expectOp(')', 'after the parameter list');
    if (this.eatOp(';')) return { kind: 'Proto', name: nameTok.v, ret: retType, params, line: nameTok.line, tok: nameTok, ...own };
    if (!this.isOp('{')) this.fail(`Expected "{" to start the body of ${nameTok.v}() but found ${this.describe(this.tok)}`);
    const body = this.parseBlock();
    return { kind: 'Func', name: nameTok.v, ret: retType, params, body, line: nameTok.line, tok: nameTok, ...own };
  }

  // Parses the rest of "type name ..." after the first name has been read.
  parseVarDeclRest(spec, firstType, firstName, topLevel) {
    const decls = [];
    let type = firstType, nameTok = firstName;
    for (;;) {
      const d = { name: nameTok.v, tok: nameTok, type, dims: [], init: null, ctorArgs: null, constSelf: this.constSelf, stars: this.stars };
      while (this.eatOp('[')) {
        d.dims.push(this.isOp(']') ? null : this.parseCond());
        this.expectOp(']', 'to close the array size');
      }
      if (this.isOp('(')) {
        // constructor arguments: LiquidCrystal_I2C lcd(0x27, 16, 2);
        this.next();
        d.ctorArgs = [];
        while (!this.isOp(')')) { d.ctorArgs.push(this.parseAssign()); if (!this.eatOp(',')) break; }
        this.expectOp(')', 'after the constructor arguments');
      } else if (this.eatOp('=')) {
        d.init = this.isOp('{') ? this.parseInitList() : this.parseAssign();
      } else if (this.isOp('{')) {
        d.init = this.parseInitList();
        if (!d.dims.length && d.init.items.length === 1) d.init = d.init.items[0];
      }
      decls.push(d);
      if (!this.eatOp(',')) break;
      type = this.parsePointerSuffix(spec);
      nameTok = this.expectId('for the next variable');
    }
    this.expectOp(';', `after the declaration of "${decls[decls.length - 1].name}"`);
    return { kind: 'VarDecl', spec, decls, line: firstName.line, topLevel: !!topLevel };
  }

  parseInitList() {
    const open = this.expectOp('{');
    const items = [];
    while (!this.isOp('}')) {
      items.push(this.isOp('{') ? this.parseInitList() : this.parseAssign());
      if (!this.eatOp(',')) break;
    }
    this.expectOp('}', 'to close the list that starts with "{"');
    return { kind: 'InitList', items, tok: open };
  }

  // ---- statements

  parseBlock() {
    const open = this.expectOp('{');
    const body = [];
    while (!this.isOp('}')) {
      if (this.tok.t === 'eof') throw new CompileError('This "{" is never closed with "}"', open.line, open.col);
      body.push(this.parseStatement());
    }
    this.next();
    return { kind: 'Block', body, line: open.line };
  }

  parseStatement() {
    const t = this.tok;
    if (t.t === 'op') {
      if (t.v === '{') return this.parseBlock();
      if (t.v === ';') { this.next(); return { kind: 'Empty', line: t.line }; }
    }
    if (t.t === 'id') {
      switch (t.v) {
        case 'if': return this.parseIf();
        case 'while': return this.parseWhile();
        case 'do': return this.parseDo();
        case 'for': return this.parseFor();
        case 'switch': return this.parseSwitch();
        case 'return': {
          this.next();
          let arg = null;
          if (!this.isOp(';')) arg = this.parseExpr();
          this.expectOp(';', 'after return');
          return { kind: 'Return', arg, line: t.line, tok: t };
        }
        case 'break': this.next(); this.expectOp(';', 'after break'); return { kind: 'Break', line: t.line, tok: t };
        case 'continue': this.next(); this.expectOp(';', 'after continue'); return { kind: 'Continue', line: t.line, tok: t };
        case 'else': this.fail('This "else" has no matching "if". Check for a stray ";" or "}" before it.');
        case 'case': case 'default':
          if (t.v === 'case' || (this.peek().t === 'op' && this.peek().v === ':')) this.fail(`"${t.v}" can only appear inside a switch block`);
          break;
        case 'enum': return this.parseEnum();
        case 'typedef': return this.parseTypedef();
        default:
      }
      if (this.isStructDef()) return this.parseStructDef(false);
      if (t.v in UNSUPPORTED_KEYWORDS) this.fail(UNSUPPORTED_KEYWORDS[t.v]);
      if (this.isTypeStart() && this.startsDeclaration()) {
        const spec = this.parseTypeSpec();
        const type = this.parsePointerSuffix(spec);
        const nameTok = this.expectId('after the type');
        return this.parseVarDeclRest(spec, type, nameTok, false);
      }
      // "foo bar;" where foo is unknown -> most likely a misspelled type
      if (this.peek().t === 'id' && !(t.v in UNSUPPORTED_KEYWORDS) && t.v !== 'sizeof') {
        this.fail(`"${t.v}" is not a type this simulator knows. Check the spelling, or see the Reference tab for supported types.`);
      }
    }
    const expr = this.parseExpr();
    this.expectOp(';');
    return { kind: 'Expr', expr, line: t.line };
  }

  // "String(5)" or "int(x)" at statement start is an expression, not a declaration.
  startsDeclaration() {
    const t = this.tok, n = this.peek();
    if (QUALIFIERS.has(t.v)) return true;
    if (n.t === 'op' && (n.v === '(' || n.v === '.')) return false;
    return true;
  }

  parseParenCond(what) {
    this.expectOp('(', `after "${what}"`);
    const e = this.parseExpr();
    this.expectOp(')', `to close the condition of "${what}"`);
    return e;
  }

  parseIf() {
    const t = this.next();
    const test = this.parseParenCond('if');
    if (this.isOp(';')) {
      const semi = this.tok;
      // if (x); { ... }  is almost always a bug
      if (this.peek().t === 'op' && this.peek().v === '{') this.fail('There is a ";" right after the if condition, so the block below always runs. Remove the ";".', semi);
    }
    const then = this.parseStatement();
    let other = null;
    if (this.isId('else')) { this.next(); other = this.parseStatement(); }
    return { kind: 'If', test, then, other, line: t.line };
  }

  parseWhile() {
    const t = this.next();
    const test = this.parseParenCond('while');
    const body = this.parseStatement();
    return { kind: 'While', test, body, line: t.line };
  }

  parseDo() {
    const t = this.next();
    const body = this.parseStatement();
    if (!this.isId('while')) this.fail('A do block must end with while (condition);');
    this.next();
    const test = this.parseParenCond('while');
    this.expectOp(';', 'after do ... while (...)');
    return { kind: 'DoWhile', test, body, line: t.line };
  }

  parseFor() {
    const t = this.next();
    this.expectOp('(', 'after "for"');
    let init = null;
    if (this.isOp(';')) this.next();
    else if (this.isTypeStart() && this.startsDeclaration()) {
      const spec = this.parseTypeSpec();
      const type = this.parsePointerSuffix(spec);
      const nameTok = this.expectId('after the type');
      if (this.eatOp(':')) {
        // range-based for
        const iter = this.parseExpr();
        this.expectOp(')', 'to close the for header');
        const body = this.parseStatement();
        return { kind: 'ForRange', type, name: nameTok.v, tok: nameTok, iter, body, line: t.line };
      }
      init = this.parseVarDeclRest(spec, type, nameTok, false);
    } else {
      init = { kind: 'Expr', expr: this.parseExpr(), line: t.line };
      this.expectOp(';', 'after the first part of the for header');
    }
    let test = null;
    if (!this.isOp(';')) test = this.parseExpr();
    this.expectOp(';', 'after the for condition. A for header has three parts separated by ";"');
    let update = null;
    if (!this.isOp(')')) update = this.parseExpr();
    this.expectOp(')', 'to close the for header');
    const body = this.parseStatement();
    return { kind: 'For', init, test, update, body, line: t.line };
  }

  parseSwitch() {
    const t = this.next();
    const disc = this.parseParenCond('switch');
    this.expectOp('{', 'to start the switch body');
    const cases = [];
    let cur = null;
    while (!this.isOp('}')) {
      if (this.tok.t === 'eof') this.fail('This switch is never closed with "}"', t);
      if (this.isId('case')) {
        this.next();
        const test = this.parseCond();
        this.expectOp(':', 'after the case value');
        cur = { test, body: [] };
        cases.push(cur);
      } else if (this.isId('default')) {
        this.next();
        this.expectOp(':', 'after default');
        cur = { test: null, body: [] };
        cases.push(cur);
      } else {
        if (!cur) this.fail('Statements in a switch must come after a "case" or "default" label');
        cur.body.push(this.parseStatement());
      }
    }
    this.next();
    return { kind: 'Switch', disc, cases, line: t.line };
  }

  // ---- expressions

  parseExpr() {
    const first = this.parseAssign();
    if (!this.isOp(',')) return first;
    const exprs = [first];
    while (this.eatOp(',')) exprs.push(this.parseAssign());
    return { kind: 'Comma', exprs, tok: first.tok };
  }

  parseAssign() {
    const left = this.parseCond();
    const t = this.tok;
    if (t.t === 'op' && ASSIGN_OPS.has(t.v)) {
      this.next();
      const right = this.isOp('{') ? this.parseInitList() : this.parseAssign();
      return { kind: 'Assign', op: t.v, left, right, tok: t };
    }
    return left;
  }

  parseCond() {
    const test = this.parseBinary(1);
    if (this.isOp('?')) {
      const t = this.next();
      const a = this.parseAssign();
      this.expectOp(':', 'in the ?: expression');
      const b = this.parseAssign();
      return { kind: 'Cond', test, a, b, tok: t };
    }
    return test;
  }

  parseBinary(minPrec) {
    let left = this.parseUnary();
    for (;;) {
      const t = this.tok;
      if (t.t !== 'op') break;
      const prec = BIN_PREC[t.v];
      if (!prec || prec < minPrec) break;
      this.next();
      const right = this.parseBinary(prec + 1);
      left = { kind: 'Binary', op: t.v, left, right, tok: t };
    }
    return left;
  }

  isCastAhead() {
    // "(" type-words [*] ")"
    if (!this.isOp('(')) return false;
    let k = this.p + 1;
    if (!this.isTypeStart(this.toks[k])) return false;
    while (this.toks[k].t === 'id' && (QUALIFIERS.has(this.toks[k].v) || BASE_WORDS.has(this.toks[k].v) || this.userTypes.has(this.toks[k].v) || this.isClassName(this.toks[k].v) || this.toks[k].v === 'struct')) k++;
    while (this.toks[k].t === 'op' && this.toks[k].v === '*') k++;
    return this.toks[k].t === 'op' && this.toks[k].v === ')';
  }

  parseUnary() {
    const t = this.tok;
    if (t.t === 'op') {
      if (t.v === '!' || t.v === '~' || t.v === '-' || t.v === '+') {
        this.next();
        return { kind: 'Unary', op: t.v, arg: this.parseUnary(), tok: t };
      }
      if (t.v === '++' || t.v === '--') {
        this.next();
        return { kind: 'Update', op: t.v, prefix: true, arg: this.parseUnary(), tok: t };
      }
      if (t.v === '&') {
        // &Wire -> Wire. addr: it was written as an address, which matters where a void * is expected
        this.next();
        const e = this.parseUnary();
        e.addr = true;
        return e;
      }
      if (t.v === '*') { this.next(); return { kind: 'Deref', arg: this.parseUnary(), tok: t }; }
      if (t.v === '(' && this.isCastAhead()) {
        this.next();
        const spec = this.parseTypeSpec();
        const type = this.parsePointerSuffix(spec);
        this.expectOp(')');
        return { kind: 'Cast', type, arg: this.parseUnary(), tok: t };
      }
    }
    if (t.t === 'id' && t.v === 'sizeof') {
      this.next();
      if (this.isOp('(') && this.isTypeStart(this.peek())) {
        this.next();
        const spec = this.parseTypeSpec();
        const type = this.parsePointerSuffix(spec);
        this.expectOp(')');
        return { kind: 'Sizeof', type, tok: t };
      }
      return { kind: 'Sizeof', arg: this.parseUnary(), tok: t };
    }
    return this.parsePostfix();
  }

  parseArgs() {
    const args = [];
    while (!this.isOp(')')) {
      args.push(this.parseAssign());
      if (!this.eatOp(',')) break;
    }
    this.expectOp(')', 'to close the argument list');
    return args;
  }

  parsePostfix() {
    let e = this.parsePrimary();
    for (;;) {
      const t = this.tok;
      if (t.t !== 'op') break;
      if (t.v === '(') { this.next(); e = { kind: 'Call', callee: e, args: this.parseArgs(), tok: e.tok || t }; }
      else if (t.v === '[') { this.next(); const index = this.parseExpr(); this.expectOp(']', 'to close the index'); e = { kind: 'Index', obj: e, index, tok: t }; }
      else if (t.v === '.' || t.v === '->' || t.v === '::') { this.next(); const name = this.expectId('after "."'); e = { kind: 'Member', obj: e, name: name.v, tok: name }; }
      else if (t.v === '++' || t.v === '--') { this.next(); e = { kind: 'Update', op: t.v, prefix: false, arg: e, tok: t }; }
      else break;
    }
    return e;
  }

  parsePrimary() {
    const t = this.next();
    switch (t.t) {
      case 'num': return { kind: 'Num', v: t.v, isFloat: t.isFloat, tok: t };
      case 'chr': return { kind: 'Chr', v: t.v, tok: t };
      case 'str': {
        let v = t.v;
        while (this.tok.t === 'str') v += this.next().v;   // "a" "b" joins
        return { kind: 'Str', v, tok: t };
      }
      case 'id': {
        if (t.v === 'true') return { kind: 'Bool', v: true, tok: t };
        if (t.v === 'false') return { kind: 'Bool', v: false, tok: t };
        if (t.v === 'nullptr') return { kind: 'Num', v: 0, isFloat: false, tok: t };
        if (t.v in UNSUPPORTED_KEYWORDS) this.fail(UNSUPPORTED_KEYWORDS[t.v], t);
        if (t.v === 'static_cast' || t.v === 'reinterpret_cast' || t.v === 'const_cast') {
          this.expectOp('<');
          const spec = this.parseTypeSpec();
          const type = this.parsePointerSuffix(spec);
          this.expectOp('>');
          this.expectOp('(');
          const arg = this.parseExpr();
          this.expectOp(')');
          return { kind: 'Cast', type, arg, tok: t };
        }
        if (t.v === 'IPAddress' && this.isOp('(')) {
          this.next();
          return { kind: 'Call', callee: { kind: 'Id', name: 'IPAddress', tok: t }, args: this.parseArgs(), tok: t };
        }
        // function-style casts: int(x), float(x), byte(x). String(...) stays a call.
        if (BASE_WORDS.has(t.v) && t.v !== 'String' && this.isOp('(')) {
          this.p--;
          const spec = this.parseTypeSpec();
          this.expectOp('(');
          const arg = this.parseExpr();
          this.expectOp(')');
          // word(high, low) puts two bytes together
          if (t.v === 'word' && arg.kind === 'Comma' && arg.exprs.length === 2) {
            const part = (e) => ({ kind: 'Cast', type: 'u8', arg: e, tok: t });
            const high = { kind: 'Binary', op: '<<', left: part(arg.exprs[0]), right: { kind: 'Num', v: 8, isFloat: false, tok: t }, tok: t };
            return { kind: 'Cast', type: spec.type, arg: { kind: 'Binary', op: '|', left: high, right: part(arg.exprs[1]), tok: t }, tok: t };
          }
          return { kind: 'Cast', type: spec.type, arg, tok: t };
        }
        if (BASE_WORDS.has(t.v) && t.v !== 'String') this.fail(`Unexpected type name "${t.v}" inside an expression`, t);
        return { kind: 'Id', name: t.v, tok: t };
      }
      case 'op':
        if (t.v === '(') {
          const e = this.parseExpr();
          this.expectOp(')', 'to close the "("');
          return { kind: 'Paren', expr: e, tok: t };
        }
        if (t.v === '[') return this.parseLambda(t);
        if (t.v === '{') this.fail('A "{ ... }" list can only be used to initialise a variable or array', t);
        this.fail(`Unexpected ${this.describe(t)}. An expression was expected here.`, t);
      // eslint-disable-next-line no-fallthrough
      default:
        this.fail(`Unexpected ${this.describe(t)}`, t);
    }
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* Code generation                                                    */
/* ------------------------------------------------------------------ */

function distance(a, b) {
  // Levenshtein, for "did you mean" hints
  const m = a.length, n = b.length;
  if (Math.abs(m - n) > 3) return 99;
  const d = [];
  for (let i = 0; i <= m; i++) d[i] = [i];
  for (let j = 1; j <= n; j++) d[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
  }
  return d[m][n];
}

// One variable for the debugger: [name, a function that reads it, its type, and the type as
// the sketch wrote it where that reads differently].
function varRow(name, v) {
  const type = typeLabel(v.type);
  const shown = v.label && v.label !== type ? ',' + JSON.stringify(v.label) : '';
  return `[${JSON.stringify(name)},()=>${v.js},${JSON.stringify(type)}${shown}]`;
}

class Scope {
  constructor(parent) { this.parent = parent; this.vars = new Map(); }
  lookup(name) { for (let s = this; s; s = s.parent) { if (s.vars.has(name)) return s.vars.get(name); } return null; }
  names(out = []) { for (let s = this; s; s = s.parent) out.push(...s.vars.keys()); return out; }
}

// The type of a variable the way the sketch wrote it: "uint32_t", "char *", "TaskHandle_t",
// "int[]". Null where the sketch left it to the compiler (auto).
function writtenType(spec, stars, dims) {
  if (!spec || !spec.label || spec.label === 'auto') return null;
  return spec.label + (stars ? ' ' + '*'.repeat(stars) : '') + '[]'.repeat(dims || 0);
}

// How a declaration of a variable or a parameter is written: "int count", "char name[]".
function declText(type, name) {
  if (isArr(type)) return name ? `${typeLabel(type.arr)} ${name}[]` : `${typeLabel(type.arr)}*`;
  return name ? `${typeLabel(type)} ${name}` : typeLabel(type);
}

// The prototype of a function, as a header would hold it.
const protoText = (f) => `${declText(f.ret)} ${f.name}(${f.params.map((p) => declText(p.type, p.name)).join(', ')})`;

// Two types that mean the same in a declaration. Text is a String here whether it was
// written as char* or as char[], and a type the compiler could not pin down fits anything.
function sameType(a, b) {
  const norm = (t) => { const l = typeLabel(t); return l === 'char[]' ? 'String' : l; };
  return a === 'unknown' || b === 'unknown' || norm(a) === norm(b);
}

// What two declarations of one function disagree in, or null.
function protoDiff(a, b) {
  if (a.params.length !== b.params.length) return 'parameters';
  if (!sameType(a.ret, b.ret)) return 'type';
  return a.params.every((p, i) => sameType(p.type, b.params[i].type)) ? null : 'parameters';
}

// Joins the translation units of a sketch. Every unit generates its own code; the linker
// knows which unit defines each function and variable that the others can reach, and in
// the end checks that everything a unit only declared is defined somewhere.
class Linker {
  constructor(files, units) {
    this.files = files;
    this.units = units;
    this.multi = units.length > 1;
    this.funcs = new Map();       // name -> { unit, sig }: the functions other units can call
    this.vars = new Map();        // name -> { unit, tok, d, type }: the variables other units can reach
    this.needs = [];              // { gen, sig, tok }: a function used where it is only declared
    this.externs = [];            // { gen, name, v }: a variable declared with extern
    this.uid = 0;
    this.warnings = [];
    this.usedClasses = new Set();
    this.stmtLines = new Set();   // places that hold a statement: where a breakpoint can sit
  }

  fileOf(tok) { return (this.files[locate(tok.line).file] || this.files[0]).name; }
  // "line 4", or "line 4 of motor.h" when the sketch has more than one file
  where(tok) { return `line ${locate(tok.line).line}${this.files.length > 1 ? ' of ' + this.fileOf(tok) : ''}`; }
  fail(msg, tok) { throw new CompileError(msg, tok ? tok.line : 1, tok ? tok.col : 1); }

  // Says that two units both define the same thing. what: 'function' or 'variable'.
  twice(what, name, a, b, fix) {
    const fa = this.fileOf(a.tok), fb = this.fileOf(b.tok);
    const subject = what === 'function' ? `The function ${name}()` : `"${name}"`;
    if (fa === fb) {
      // one header, read by both units
      this.fail(`${subject} is defined in ${fa}, and both ${a.unit.file} and ${b.unit.file} include that file, so the sketch would hold it twice. ${fix}`, b.tok);
    }
    this.fail(`${subject} is defined twice: on ${this.where(a.tok)} and here in ${fb}. ${what === 'function' ? 'Keep one of the two.' : `Keep one of the two; the other file reaches it with an extern declaration.`}`, b.tok);
  }

  // Every sketch has setup() and loop(), in the sketch itself or in one of its files.
  entry() {
    const at = { line: 1, col: 1 };
    if (!this.funcs.has('setup')) this.fail('Every sketch needs a setup() function:\n\nvoid setup() {\n  // runs once\n}', at);
    if (!this.funcs.has('loop')) this.fail('Every sketch needs a loop() function:\n\nvoid loop() {\n  // runs again and again\n}', at);
  }

  // After all units are generated: what was only declared has to exist somewhere.
  resolve() {
    for (const n of this.needs) {
      const def = this.funcs.get(n.sig.name);
      const name = n.sig.name, here = n.gen.unit.file;
      if (!def) {
        if (!this.multi) this.fail(`The function ${name}() is declared but never defined`, n.sig.tok);
        this.fail(`${name}() is declared on ${this.where(n.sig.tok)}, but no file of the sketch defines it. Write its body in the sketch or in a .cpp file.`, n.tok);
      }
      if (protoDiff(n.sig, def.sig)) {
        this.fail(`${name}() is declared as "${protoText(n.sig)}" on ${this.where(n.sig.tok)}, but ${def.unit.file} defines it as "${protoText(def.sig)}". Both have to say the same, or ${here} will not find it.`, n.tok);
      }
      if (n.sig.c !== def.sig.c) {
        const cFile = def.sig.c ? def.unit.file : here;
        this.fail(`${name}() is defined in ${def.unit.file}, but ${here} looks for it under another name: ${cFile} is compiled as C, and C++ files name their functions differently. `
          + `Wrap the declaration that the C++ files read: extern "C" { ${protoText(def.sig)}; }  In a header that both read, put #ifdef __cplusplus around the two lines with extern "C" { and }.`, n.tok);
      }
    }
    for (const { name, v } of this.externs) {
      const def = this.vars.get(name);
      if (!def) {
        if (v.used) this.fail(`"${name}" is declared with extern on ${this.where(v.tok)}, but no file of the sketch defines it. Add the definition to the sketch or to one .cpp file: ${declText(v.type, name)};`, v.used);
      } else if (def.type && !sameType(def.type, v.type)) {
        this.fail(`"${name}" is declared here as "${declText(v.type, name)}", but ${def.unit.file} defines it as "${declText(def.type, name)}"`, v.tok);
      }
    }
    // a prototype nobody defines and nobody calls is no error, but probably unfinished
    for (const u of this.units) {
      for (const f of u.gen.funcs.values()) {
        if (!f.defined && !f.needed && !this.funcs.has(f.name)) u.gen.warn(`${f.name}() is declared, but no file defines it yet`, f.tok);
      }
    }
  }
}

class Gen {
  // unit: the translation unit this code is for, { index, file, base, strict, isC, includes }
  constructor(ast, unit, link, board) {
    this.ast = ast;
    this.unit = unit;
    this.link = link;
    this.includes = unit.includes;
    this.board = board;         // the board the sketch is for: it decides what SDA, A0 and LED_BUILTIN mean
    this.funcs = new Map();     // name -> { name, ret, params, defined, internal, js, first, tok, c }
    this.globals = new Scope(null);
    this.scope = this.globals;
    this.body = [];             // the unit's global variables, enums and structs
    this.funcCode = [];
    this.statics = [];          // hoisted static locals
    this.declIdx = Infinity;    // which declaration at the top level is being generated
    this.curFunc = null;
    this.loopDepth = 0;
    this.switchDepth = 0;
    this.warnings = link.warnings;
    this.usedClasses = link.usedClasses;
    this.stmtLines = link.stmtLines;
    this.staticVars = [];         // static locals, for the debugger's variable list
    this.rtcVars = [];            // variables marked RTC_DATA_ATTR
    this.structs = new Map();     // name -> { name, js, fields: Map(field -> type) }
  }

  fail(msg, tok) { throw new CompileError(msg, tok ? tok.line : this.unit.base + 1, tok ? tok.col : 1); }
  warn(msg, tok) { this.warnings.push({ message: msg, line: tok ? tok.line : this.unit.base + 1 }); }

  // The JavaScript name of something global. What only its own file can see (static, const,
  // the values of an enum) carries the number of the unit, so two files can each have one.
  gname(name, internal) { return internal && this.link.multi ? `$${name}$${this.unit.index}` : '$' + name; }

  // The function a name stands for at the place where it is used. A .cpp file knows a
  // function from its first declaration on; among the .ino files the order does not matter,
  // because the Arduino IDE writes their prototypes itself.
  fn(name) {
    const f = this.funcs.get(name);
    return f && (!this.unit.strict || f.first <= this.declIdx) ? f : null;
  }

  // A function is called or handed on: one that this unit only declares must come from another.
  useFn(f, tok) {
    if (!f.defined && !f.needed) { f.needed = true; this.link.needs.push({ gen: this, sig: f, tok }); }
    return f.js;
  }

  // A .cpp file gets the Arduino functions only through an #include; the .ino file has it built in.
  needsArduino(name, tok) {
    const u = this.unit;
    if (!u.strict || u.arduino || u.toldArduino) return;
    u.toldArduino = true;
    this.warn(`${u.file} uses ${name} without #include <Arduino.h>. The Arduino IDE adds that line to the .ino file only; every other file has to write it out.`, tok);
  }

  // The code in front of every statement: it records the line and lets the debugger
  // stop there. The list of local variables is only built when it really stops, and
  // each one is read through its own function, because a variable declared further down
  // (in a switch, say) may not exist yet.
  at(line) {
    this.stmtLines.add(line);
    const scopes = [];
    for (let sc = this.scope; sc && sc !== this.globals; sc = sc.parent) scopes.unshift(sc);
    const rows = new Map();
    for (const sc of scopes) {
      for (const [name, v] of sc.vars) {
        if (!v.js || isCls(v.type)) continue;
        rows.set(name, varRow(name, v));
      }
    }
    const fn = this.curFunc ? JSON.stringify(this.curFunc.name) : 'null';
    // a breakpoint stops at the first statement of its line and not again at the others
    const later = line === this.atLine && this.curFunc === this.atFunc ? ',1' : '';
    this.atLine = line;
    this.atFunc = this.curFunc;
    return `rt.L=${line};if(rt.bp&&rt.brk(()=>[${[...rows.values()].join(',')}],${fn}${later}))yield;`;
  }

  // The global variables and static locals, for the debugger: [name, read, type].
  // Those of a .cpp file carry its name, since two files can each have a "count".
  varRows() {
    const rows = [];
    const file = this.unit.index ? this.unit.file : '';
    for (const [name, v] of this.globals.vars) {
      if (!v.js || v.ext || v.isConst || v.isArrayConst || isCls(v.type)) continue;
      rows.push(varRow(file ? `${name} (${file})` : name, v));
    }
    for (const v of this.staticVars) {
      rows.push(varRow(`${v.name} (static in ${v.fn}${file ? ', ' + file : ''})`, v));
    }
    return rows;
  }

  // The constants of the unit, which the list above leaves out: the conditions of
  // breakpoints and the watch expressions of the debugger may name them.
  constRows() {
    const rows = [];
    for (const [name, v] of this.globals.vars) {
      if (!v.js || v.ext || isCls(v.type) || !(v.isConst || v.isArrayConst)) continue;
      rows.push(varRow(name, v));
    }
    return rows;
  }

  // ---- program

  // Pass 1: what the unit declares and defines at its top level. Function signatures
  // first, so the order of the functions in an .ino file does not matter; and the linker
  // learns which functions and variables other units can reach.
  collect() {
    const link = this.link, unit = this.unit;
    const externs = new Set();      // variables this unit has declared with extern so far
    this.ast.decls.forEach((d, i) => {
      if (d.kind === 'Func' || d.kind === 'Proto') this.collectFunc(d, i);
      const vars = d.kind === 'VarDecl' ? d : d.kind === 'Struct' ? d.vars : null;
      if (!vars) return;
      for (const v of vars.decls) {
        const sp = vars.spec;
        if (sp.isExtern && !v.init && !v.ctorArgs) { v.link = 'decl'; externs.add(v.name); continue; }
        // static and const variables belong to their file, unless extern says otherwise
        const internal = sp.isStatic || (v.constSelf && !sp.isExtern && !externs.has(v.name));
        v.link = internal ? 'int' : 'ext';
        if (internal) continue;
        const other = link.vars.get(v.name);
        if (other && other.unit !== unit) {
          const text = declText(v.dims.length ? { arr: v.type } : v.type, v.name);
          link.twice('variable', v.name, other, { unit, tok: v.tok },
            `A header should only announce it: write "extern ${text};" there, and put "${text};" with its value into one .cpp file.`
            + (sp.isConst && !v.constSelf ? ` For a text that never changes, "const char* const ${v.name}" in the header works too.` : ''));
        }
        if (!other) link.vars.set(v.name, { unit, tok: v.tok, d: v, type: null });
      }
    });
    for (const f of this.funcs.values()) {
      if (!f.defined && f.internal) this.fail(`${f.name}() is declared static, so only ${unit.file} can define it, and it does not`, f.tok);
      if (!f.defined || f.internal) continue;
      const other = link.funcs.get(f.name);
      if (other) link.twice('function', f.name, { unit: other.unit, tok: other.sig.tok }, { unit, tok: f.tok }, `A header should only hold the prototype "${protoText(f)};". Move the body into a .cpp file, or write "inline" in front of it.`);
      link.funcs.set(f.name, { unit, sig: f });
    }
  }

  collectFunc(d, i) {
    const prev = this.funcs.get(d.name);
    const isDef = d.kind === 'Func';
    if (prev && prev.defined && isDef) this.fail(`The function ${d.name}() is defined twice`, d.tok);
    if (d.name in FUNCS && isDef) this.warn(`Your function ${d.name}() replaces the built-in ${d.name}()`, d.tok);
    const f = {
      name: d.name, ret: d.ret,
      // a default value can stand in the prototype alone, as it usually does in a header
      params: d.params.map((p, k) => ({ type: p.type, name: p.name || (prev && prev.params[k] ? prev.params[k].name : null), def: p.def || (prev && prev.params[k] ? prev.params[k].def : null), tok: p.tok })),
      defined: isDef || !!(prev && prev.defined),
      internal: prev ? prev.internal : !!(d.isStatic || d.isInline),
      first: prev ? prev.first : i,
      tok: isDef || !prev ? d.tok : prev.tok,               // where it is defined, or else first declared
      c: prev ? prev.c : !!(d.cLink || this.unit.isC),
    };
    if (prev) {
      const diff = protoDiff(prev, f);
      if (diff) {
        this.fail(`${d.name}() is declared as "${protoText(prev)}" on ${this.link.where(prev.tok)}, and as "${protoText(f)}" here. `
          + (diff === 'type' ? 'Both have to return the same type.' : 'Two functions with one name and different parameters are not supported in this simulator: give them different names.'), d.tok);
      }
    }
    f.js = this.gname(d.name, f.internal);
    this.funcs.set(d.name, f);
  }

  // Pass 2: the code. Declarations come in the order they were written, so a variable is
  // known from its line on, as in C.
  emit() {
    this.ast.decls.forEach((d, i) => {
      this.declIdx = i;
      if (d.kind === 'Func') this.funcCode.push(this.genFunc(d));
      else if (d.kind === 'VarDecl') this.body.push(this.genVarDecl(d, true));
      else if (d.kind === 'Enum') this.body.push(this.genEnum(d));
      else if (d.kind === 'Struct') this.body.push(this.genStruct(d, true));
    });
    this.declIdx = Infinity;
  }

  // A struct becomes a function that makes one: rt.structType() works out where each field
  // lies in memory, so that sizeof and the bytes that go over a radio are those of the chip.
  genStruct(d, isGlobal) {
    if (this.structs.has(d.name)) this.fail(`The struct "${d.name}" is defined twice`, d.tok);
    const js = '$S_' + d.name + (this.link.multi ? '$' + this.unit.index : '');
    const fields = new Map();
    const rows = d.fields.map((f) => {
      const base = f.type;
      if (isArr(base)) this.fail(`The field "${f.name}" is a pointer. Pointers inside a struct are not supported in this simulator, and their bytes would mean nothing on another board. Use an array with a fixed size.`, f.tok);
      if (isCls(base)) this.fail(`An object such as ${base.cls} cannot be a field of a struct in this simulator. Keep it as a variable of its own.`, f.tok);
      if (base === 'void' || base === 'unknown') this.fail(`The field "${f.name}" needs a plain type such as int, float, bool or char`, f.tok);
      if (isStruct(base) && !this.structs.has(base.struct)) this.fail(`The struct "${base.struct}" has to be defined above the one that uses it`, f.tok);
      if (isStruct(base) && f.dims.length > 1) this.fail('An array of structs inside a struct can have one size only', f.tok);
      let type = base;
      for (let i = f.dims.length - 1; i >= 0; i--) type = { arr: type };
      fields.set(f.name, type);
      const dims = f.dims.length ? `[${f.dims.map((e) => this.expr(e).code).join(',')}]` : 'null';
      const init = f.init ? `()=>(${this.fieldInit(type, f.init, f.dims.length)})` : 'null';
      return `[${JSON.stringify(f.name)},${isStruct(base) ? 'null' : JSON.stringify(base)},${dims},${isStruct(base) ? this.structs.get(base.struct).js : 'null'},${init}]`;
    });
    this.structs.set(d.name, { name: d.name, js, fields });
    let code = `const ${js}=rt.structType(${JSON.stringify(d.name)},[${rows.join(',')}]);`;
    if (d.vars) code += this.genVarDecl(d.vars, isGlobal);
    return code;
  }

  // The struct a type stands for, also behind a pointer (msg->field), or null.
  structOf(t) {
    if (isArr(t) && t.ptr) t = t.arr;
    if (!isStruct(t)) return null;
    const S = this.structs.get(t.struct);
    if (!S) this.fail(`The struct "${t.struct}" is used before it is defined`, null);
    return S;
  }

  // { 1, 2.5, true }: the values of the fields in their order.
  structInit(S, list) {
    const fields = [...S.fields];
    if (list.items.length > fields.length) this.fail(`${S.name} has ${fields.length} field${fields.length === 1 ? '' : 's'}, but this list gives ${list.items.length} values`, list.tok);
    return `[${list.items.map((it, i) => this.fieldInit(fields[i][1], it)).join(',')}]`;
  }

  fieldInit(type, it) {
    if (isStruct(type)) {
      if (it.kind === 'InitList') return this.structInit(this.structOf(type), it);
      const e = this.expr(it);
      if (!isStruct(e.type) || e.type.struct !== type.struct) this.fail(`This field is a ${type.struct}: give it a { } list or another ${type.struct}`, it.tok);
      return `${e.code}.$list()`;
    }
    if (isArr(type)) {
      let leaf = type, depth = 0;
      while (isArr(leaf)) { leaf = leaf.arr; depth++; }
      if (it.kind === 'Str' && (leaf === 'char' || leaf === 'u8' || leaf === 'i8')) return JSON.stringify(it.v);
      if (it.kind !== 'InitList') this.fail('An array field is initialised with a list in braces', it.tok);
      if (isStruct(leaf)) return `[${it.items.map((x) => this.fieldInit(leaf, x)).join(',')}]`;
      return this.initList(it, leaf, depth);
    }
    return this.coerce(this.expr(it), type, it.tok);
  }

  genEnum(d) {
    const lines = [];
    let prev = null;
    for (const it of d.items) {
      const js = this.scope === this.globals ? this.gname(it.name, true) : '$' + it.name;
      if (this.scope.vars.has(it.name)) this.fail(`"${it.name}" is already declared`, it.tok);
      let code;
      if (it.value) code = this.expr(it.value).code;
      else code = prev ? `${prev}+1` : '0';
      this.scope.vars.set(it.name, { type: 'i32', js, isConst: true });
      lines.push(`const ${js}=${code};`);
      prev = js;
    }
    return lines.join('');
  }

  genFunc(d) {
    const fn = this.funcs.get(d.name);
    this.curFunc = { name: d.name, ret: d.ret };
    const scope = new Scope(this.globals);
    const params = [];
    const prelude = [];
    for (const p of d.params) {
      if (!p.name) { params.push('$_' + (this.link.uid++)); continue; }
      if (scope.vars.has(p.name)) this.fail(`Two parameters are both called "${p.name}"`, p.tok);
      const js = '$' + p.name;
      scope.vars.set(p.name, { type: p.type, js, isConst: false, label: p.label });
      if (p.def) {
        const saved = this.scope; this.scope = this.globals;
        params.push(`${js}=${this.coerce(this.expr(p.def), p.type)}`);
        this.scope = saved;
      } else params.push(js);
    }
    const saved = this.scope;
    this.scope = scope;
    const body = d.body.body.map((s) => this.stmt(s)).join('\n');
    this.scope = saved;
    this.curFunc = null;
    return `function* ${fn.js}(${params.join(',')}){if(rt.tick())yield;\n${prelude.join('')}${body}\n}`;
  }

  // ---- declarations

  declare(name, info, tok) {
    const old = this.scope.vars.get(name);
    // the definition of what a header announced with extern takes the place of the announcement
    if (old && !(old.ext && this.scope === this.globals)) this.fail(`"${name}" is already declared in this block`, tok);
    if (old && !sameType(old.type, info.type)) {
      this.fail(`"${name}" is declared as "extern ${declText(old.type, name)}" on ${this.link.where(old.tok)}, but defined here as "${declText(info.type, name)}"`, tok);
    }
    this.scope.vars.set(name, info);
  }

  // extern int count;  The variable lives in another file, or further down in this one.
  declareExtern(d, node) {
    let type = d.type;
    for (let i = d.dims.length - 1; i >= 0; i--) type = { arr: type };
    if (this.scope.vars.has(d.name)) return;         // said before, or defined above
    const v = { type, js: '$' + d.name, isConst: node.spec.isConst && !isArr(type) && !isCls(type), isArrayConst: node.spec.isConst, ext: true, tok: d.tok, used: null };
    this.scope.vars.set(d.name, v);
    this.link.externs.push({ gen: this, name: d.name, v });
  }

  defaultValue(type, tok) {
    if (isCls(type)) return this.construct(type.cls, [], tok);
    if (isStruct(type)) return `${this.structOf(type).js}()`;
    if (type === 'String') return '""';
    if (type === 'bool') return 'false';
    return '0';
  }

  construct(cls, argNodes, tok) {
    const spec = CLASSES[cls];
    if (!spec || spec.construct === null) this.fail(`You cannot create a "${cls}" object. Use the built-in one.`, tok);
    this.usedClasses.add(cls);
    const args = argNodes.map((a) => this.expr(a).code);
    return `new K.${cls}(${['rt', ...args].join(',')})`;
  }

  genVarDecl(node, isGlobal) {
    const out = [];
    for (const d of node.decls) {
      const tok = d.tok;
      const base = d.type;
      if (base === 'void') this.fail(`A variable cannot have the type void`, tok);
      if (node.spec.isExtern && !d.init && !d.ctorArgs) { this.declareExtern(d, node); continue; }
      const isStatic = node.spec.isStatic && !isGlobal;
      let js = isGlobal ? this.gname(d.name, d.link === 'int') : '$' + d.name;
      if (isStatic) js = `$$${this.link.uid++}_${d.name}`;
      let type = base, init;

      if (d.dims.length || (isArr(base) && base.fixed)) {
        // array
        for (let i = d.dims.length - 1; i >= 0; i--) type = { arr: type };
        const dims = d.dims.map((e) => (e ? this.expr(e).code : 'null'));
        // a type that is an array already, such as DeviceAddress: its size is one more dimension
        const elem = isArr(base) && base.fixed ? base.arr : base;
        if (elem !== base) dims.push(String(base.fixed));
        if (isCls(elem)) {
          if (d.dims.length !== 1 || !d.dims[0]) this.fail('An array of objects needs one fixed size, for example Servo servos[4];', tok);
          this.usedClasses.add(elem.cls);
          init = `Array.from({length:${dims[0]}},()=>${this.construct(elem.cls, [], tok)})`;
        } else if (isStruct(elem)) {
          const S = this.structOf(elem);
          if (d.dims.length !== 1) this.fail(`An array of structs can have one size only, for example ${S.name} ${d.name}[4];`, tok);
          if (d.init && d.init.kind !== 'InitList') this.fail('An array is initialised with a list in braces', d.init.tok || tok);
          if (!d.init && !d.dims[0]) this.fail(`The array "${d.name}" needs a size, for example ${S.name} ${d.name}[4];`, tok);
          const list = d.init ? `[${d.init.items.map((it) => this.fieldInit(elem, it)).join(',')}]` : '[]';
          init = `((a)=>Array.from({length:${d.dims[0] ? dims[0] : 'a.length'}},(_,i)=>${S.js}(a[i])))(${list})`;
        } else {
          let initCode = 'null';
          if (d.init) {
            if (d.init.kind === 'Str' && (elem === 'char' || elem === 'u8' || elem === 'i8')) initCode = JSON.stringify(d.init.v);
            else if (d.init.kind === 'InitList') initCode = this.initList(d.init, elem, dims.length);
            else this.fail(`An array is initialised with a list in braces, for example int ${d.name}[] = {1, 2, 3};`, d.init.tok || tok);
          } else if (dims.includes('null')) {
            this.fail(`The array "${d.name}" needs a size, for example ${typeLabel(elem)} ${d.name}[10];`, tok);
          }
          init = `rt.mkArr(${JSON.stringify(this.elemKind(elem))},[${dims.join(',')}],${initCode})`;
        }
      } else if (isArr(base) && base.ptr) {
        // pointer used as array reference, e.g. const char* names[] handled above; int* p = arr;
        type = base;
        const e = d.init ? this.expr(d.init) : null;
        init = e ? this.addrOf(d.init, e, base) || e.code : 'null';
      } else if (d.ctorArgs) {
        if (isCls(base)) init = this.construct(base.cls, d.ctorArgs, tok);
        else if (base === 'String' && d.ctorArgs.length === 4) init = `rt.ip4(${d.ctorArgs.map((a) => this.expr(a).code).join(',')})`;       // IPAddress ip(192, 168, 4, 1);
        else if (d.ctorArgs.length === 1) init = this.coerce(this.expr(d.ctorArgs[0]), base);
        else this.fail(`"${typeLabel(base)} ${d.name}(...)" takes exactly one value`, tok);
      } else if (isStruct(base)) {
        const S = this.structOf(base);
        if (d.ctorArgs) this.fail(`A struct has no constructor in this simulator. Write ${S.name} ${d.name} = { ... }; with the values of its fields.`, tok);
        if (!d.init) init = `${S.js}()`;
        else if (d.init.kind === 'InitList') init = `${S.js}(${this.structInit(S, d.init)})`;
        else init = this.coerce(this.expr(d.init), base, d.init.tok || tok);
      } else if (node.spec.struct && (!d.init || (d.init.kind === 'InitList' && !d.init.items.length))) {
        init = `rt.struct(${JSON.stringify(node.spec.struct)})`;                     // esp_now_peer_info_t peer;  or  = {};
      } else if (d.init) {
        if (d.init.kind === 'InitList') this.fail(`"${d.name}" is not an array, so it cannot be initialised with a { } list. Did you mean ${typeLabel(base)} ${d.name}[] = {...}; ?`, d.init.tok);
        if (isCls(base)) {
          // Servo s = Servo();  or copy
          init = this.expr(d.init).code;
        } else {
          const e = this.expr(d.init);
          if (base === 'unknown' && !node.spec.handle) type = e.type === 'void' ? 'unknown' : e.type;   // auto
          init = this.coerce(e, type, d.init.tok || tok);
        }
      } else {
        init = this.defaultValue(base, tok);
      }

      // RTC_DATA_ATTR: the value lives in the part of the chip that stays powered in deep
      // sleep, so after a wake-up it is still there instead of being set up again
      if (node.spec.isRtc && !isCls(type) && (isGlobal || isStatic)) {
        init = `rt.rtc(${JSON.stringify(js)},()=>(${init}))`;
        this.rtcVars.push(js);
      }

      const info = { type, js, isConst: node.spec.isConst && !isArr(type) && !isCls(type), isArrayConst: node.spec.isConst, label: writtenType(node.spec, d.stars, d.dims.length) };
      if (isStatic) {
        // hoisted: initialised once when the program starts
        this.statics.push(`let ${js}=${init};`);
        this.declare(d.name, info, tok);
        if (!isCls(type) && !info.isConst) this.staticVars.push({ name: d.name, js, type, label: info.label, fn: this.curFunc ? this.curFunc.name : '' });
      } else {
        this.declare(d.name, info, tok);
        out.push(`let ${js}=${init};`);
        const shared = isGlobal && d.link === 'ext' ? this.link.vars.get(d.name) : null;
        if (shared && shared.d === d) shared.type = type;
      }
    }
    return (isGlobal && out.length ? `rt.L=${node.line};` : '') + out.join('');
  }

  elemKind(t) {
    if (isCls(t)) return 'obj';
    if (isArr(t) || isStruct(t)) return 'unknown';
    return t;
  }

  initList(list, elem, depth) {
    const parts = list.items.map((it) => {
      if (it.kind === 'InitList') {
        if (depth <= 1) this.fail('Too many nested { } for this array', it.tok);
        return this.initList(it, elem, depth - 1);
      }
      if (depth > 1 && it.kind === 'Str' && (elem === 'char' || elem === 'u8' || elem === 'i8')) return JSON.stringify(it.v);
      return this.coerce(this.expr(it), elem, it.tok);
    });
    return `[${parts.join(',')}]`;
  }

  // ---- statements

  withScope(fn) {
    const saved = this.scope;
    this.scope = new Scope(saved);
    try { return fn(); } finally { this.scope = saved; }
  }

  block(node) {
    // statement used as a loop/if body: always braces, own scope
    if (node.kind === 'Block') return this.withScope(() => `{${node.body.map((s) => this.stmt(s)).join('\n')}}`);
    return this.withScope(() => `{${this.stmt(node)}}`);
  }

  cond(node) {
    // "if (x = 5)" is legal C but nearly always a typo for ==
    let n = node;
    if (n.kind === 'Assign' && n.op === '=') {
      this.warn('This condition uses "=" (assignment). Did you mean "==" (comparison)?', n.tok);
    }
    return this.truth(this.expr(node));
  }

  // `if (client)`: an object of a library that can say whether it is usable.
  truth(e) { return isCls(e.type) && CLASSES[e.type.cls] && CLASSES[e.type.cls].truthy ? `${e.code}.ok()` : e.code; }

  stmt(node) {
    const L = node.kind === 'Empty' || node.kind === 'Block' || node.kind === 'Enum' || node.kind === 'Struct' ? '' : this.at(node.line);
    switch (node.kind) {
      case 'Empty': return '';
      case 'Block': return this.block(node);
      case 'Expr': return L + this.exprStmt(node.expr) + ';';
      case 'VarDecl': return L + this.genVarDecl(node, false);
      case 'Enum': return this.genEnum(node);
      case 'Struct': return this.genStruct(node, false);
      case 'If': {
        let s = `${L}if(${this.cond(node.test)})${this.block(node.then)}`;
        if (node.other) s += `else ${node.other.kind === 'If' ? '{' + this.stmt(node.other) + '}' : this.block(node.other)}`;
        return s;
      }
      case 'While': {
        this.loopDepth++;
        const s = `${L}while(${this.cond(node.test)}){if(rt.tick())yield;${this.block(node.body)}${this.at(node.line)}}`;
        this.loopDepth--;
        return s;
      }
      case 'DoWhile': {
        this.loopDepth++;
        const s = `${L}do{if(rt.tick())yield;${this.block(node.body)}${this.at(node.line)}}while(${this.cond(node.test)});`;
        this.loopDepth--;
        return s;
      }
      case 'For': return this.withScope(() => {
        let init = '';
        if (node.init) init = node.init.kind === 'VarDecl' ? this.genVarDecl(node.init, false) : this.exprStmt(node.init.expr) + ';';
        const test = node.test ? this.cond(node.test) : 'true';
        const update = node.update ? this.exprStmt(node.update) : '';
        this.loopDepth++;
        const body = this.block(node.body);
        this.loopDepth--;
        // init is hoisted in front so declarations with several variables work
        return `{${L}${init}for(;${test};${update}){if(rt.tick())yield;${body}${this.at(node.line)}}}`;
      });
      case 'ForRange': return this.withScope(() => {
        const it = this.expr(node.iter);
        let elemType = node.type;
        if (elemType === 'unknown' && isArr(it.type)) elemType = it.type.arr;
        const js = '$' + node.name;
        this.declare(node.name, { type: elemType, js }, node.tok);
        this.loopDepth++;
        const body = this.block(node.body);
        this.loopDepth--;
        return `${L}for(let ${js} of rt.iter(${it.code})){if(rt.tick())yield;${body}}`;
      });
      case 'Return': {
        if (!this.curFunc) this.fail('return can only be used inside a function', node.tok);
        const ret = this.curFunc.ret;
        if (!node.arg) {
          if (ret !== 'void') this.warn(`${this.curFunc.name}() should return a value of type ${typeLabel(ret)}`, node.tok);
          return L + 'return;';
        }
        if (ret === 'void') this.fail(`${this.curFunc.name}() is declared void, so it cannot return a value. Change its type or remove the value.`, node.tok);
        return `${L}return ${this.coerce(this.expr(node.arg), ret, node.tok)};`;
      }
      case 'Break':
        if (!this.loopDepth && !this.switchDepth) this.fail('break can only be used inside a loop or a switch', node.tok);
        return L + 'break;';
      case 'Continue':
        if (!this.loopDepth) this.fail('continue can only be used inside a loop', node.tok);
        return L + 'continue;';
      case 'Switch': {
        this.switchDepth++;
        const s = this.withScope(() => {
          const parts = node.cases.map((c) => {
            const head = c.test ? `case ${this.expr(c.test).code}:` : 'default:';
            return head + c.body.map((b) => this.stmt(b)).join('\n');
          });
          return `${L}switch(${this.expr(node.disc).code}){${parts.join('\n')}}`;
        });
        this.switchDepth--;
        return s;
      }
      default: this.fail(`Internal: unknown statement ${node.kind}`, node.tok);
    }
    return '';
  }

  // An expression whose value is thrown away. Lets us emit simpler code for i++.
  exprStmt(node) {
    if (node.kind === 'Update') return this.update(node, true).code;
    if (node.kind === 'Comma') return node.exprs.map((e) => this.exprStmt(e)).join(',');
    if (node.kind === 'Binary' && (node.op === '==' )) this.warn('This line compares with "==" but does nothing with the result. Did you mean "=" ?', node.tok);
    if (node.kind === 'Id' && this.fn(node.name) && !this.scope.lookup(node.name)) this.warn(`To call ${node.name} you need parentheses: ${node.name}();`, node.tok);
    return this.expr(node, true).code;
  }

  // ---- expressions: each returns { code, type }

  coerce(e, to, tok) {
    const from = e.type, c = e.code;
    if (isStruct(to)) {
      // a struct is handed on as a copy, as in C
      if (from === 'unknown') return c;
      if (!isStruct(from) || from.struct !== to.struct) this.fail(`A ${to.struct} is expected here, but this is ${isStruct(from) ? 'a ' + from.struct : 'a value of type ' + typeLabel(from)}`, tok);
      return `${c}.$copy()`;
    }
    if (isArr(to) || isCls(to) || to === 'unknown') return c;
    if (isStruct(from)) this.fail(`A whole ${from.struct} cannot be used as a single value. Name one of its fields, for example .${[...this.structOf(from).fields.keys()][0] || 'field'}`, tok);
    if (from === 'void') this.fail('This expression has no value (the function returns void), so it cannot be stored or used', tok);
    if (to === 'String') {
      if (from === 'String' || from === 'unknown') return c;
      if (from === 'char') return `String.fromCharCode(${c})`;
      if (from === 'float') return `rt.fstr(${c})`;
      if (from === 'bool') return `(${c}?"1":"0")`;
      if (isArr(from)) return `rt.str(${c})`;
      return `(""+${c})`;
    }
    if (from === 'String' && to !== 'bool') {
      if (e.isLiteral) this.fail(`Cannot store text in a variable of type ${typeLabel(to)}. Use String, or for one character use single quotes like 'A'.`, tok);
      return `rt.num(${c})`;
    }
    if (isArr(from) || isCls(from)) return c;
    const lit = e.isLiteral && typeof e.value === 'number' ? e.value : null;
    switch (to) {
      case 'float': return from === 'bool' ? `(${c}?1:0)` : c;
      case 'bool': return from === 'bool' ? c : `!!(${c})`;
      case 'i32':
        if (lit !== null && Number.isInteger(lit) && lit >= -2147483648 && lit <= 2147483647) return c;
        if (from === 'bool') return `(${c}?1:0)`;
        if (from === 'i32' || from === 'i16' || from === 'i8' || from === 'u8' || from === 'u16' || from === 'char') return c;
        return `(${c}|0)`;
      case 'u32':
        if (lit !== null && Number.isInteger(lit) && lit >= 0 && lit <= 4294967295) return c;
        if (from === 'u32' || from === 'u8' || from === 'u16' || from === 'char') return c;
        return `(${c}>>>0)`;
      case 'u8': case 'char':
        if (lit !== null && Number.isInteger(lit) && lit >= 0 && lit <= 255) return c;
        if (from === 'u8' || from === 'char') return c;
        return `(${c}&255)`;
      case 'i8':
        if (lit !== null && Number.isInteger(lit) && lit >= -128 && lit <= 127) return c;
        return from === 'i8' ? c : `(${c}<<24>>24)`;
      case 'u16':
        if (lit !== null && Number.isInteger(lit) && lit >= 0 && lit <= 65535) return c;
        return (from === 'u16' || from === 'u8' || from === 'char') ? c : `(${c}&65535)`;
      case 'i16':
        if (lit !== null && Number.isInteger(lit) && lit >= -32768 && lit <= 32767) return c;
        return (from === 'i16' || from === 'i8' || from === 'u8' || from === 'char') ? c : `(${c}<<16>>16)`;
      case 'i64': case 'u64':
        if (isInt(from) && from !== 'bool') return c;
        if (from === 'bool') return `(${c}?1:0)`;
        return `Math.trunc(${c})`;
      default: return c;
    }
  }

  // Converts a value for joining onto a String with +
  toStr(e) {
    if (e.type === 'char') return `String.fromCharCode(${e.code})`;
    if (e.type === 'float') return `rt.fstr(${e.code})`;
    if (e.type === 'bool') return `(${e.code}?"1":"0")`;
    if (isArr(e.type)) return `rt.str(${e.code})`;
    return e.code;
  }

  unknownName(name, tok, what) {
    // known, but not here: declared further down in a .cpp file, or living in another file
    const late = this.funcs.get(name), far = this.link.funcs.get(name), shared = this.link.vars.get(name);
    if (late) {
      this.fail(`${name}() is used here before ${this.unit.file} declares it. Only the .ino file can call a function that is written further down. `
        + `Move ${name}() above this line, or put its prototype there: ${protoText(late)};`, tok);
    }
    if (far) {
      this.fail(`${name}() is defined in ${far.unit.file}, and ${this.unit.file} has not been told about it. `
        + `Declare it above this line: ${protoText(far.sig)};  or #include the header that does.`, tok);
    }
    if (shared && shared.unit !== this.unit) {
      const text = declText(shared.d.dims.length ? { arr: shared.d.type } : shared.d.type, name);
      this.fail(`"${name}" is a variable of ${shared.unit.file}. To use it in ${this.unit.file}, declare it above this line: extern ${text};  or #include the header that does.`, tok);
    }
    const pool = [...this.scope.names(), ...this.funcs.keys(), ...Object.keys(FUNCS), ...Object.keys(CONSTS), ...Object.keys(this.board.consts), ...Object.keys(OBJECTS)];
    // short names get no fuzzy guesses: "x" is not a typo of "F"
    let best = null, bestD = name.length <= 2 ? 0 : name.length <= 4 ? 2 : 3;
    for (const cand of pool) {
      if (cand.toLowerCase() === name.toLowerCase()) { best = cand; break; }
      if (cand.length < 3) continue;
      const d = distance(name, cand);
      if (d < bestD) { bestD = d; best = cand; }
    }
    const hint = best ? ` Did you mean "${best}"?` : '';
    this.fail(`"${name}" was not declared in this scope.${hint}${what === 'call' && !best ? ' Check the spelling, or define the function below.' : ''}`, tok);
  }

  expr(node, discard) {
    switch (node.kind) {
      case 'Num': {
        const code = Number.isFinite(node.v) ? String(node.v) : '0';
        const type = node.isFloat ? 'float' : (node.v > 2147483647 ? (node.v > 4294967295 ? 'i64' : 'u32') : 'i32');
        return { code, type, isLiteral: true, value: node.v };
      }
      case 'Chr': return { code: String(node.v), type: 'char', isLiteral: true, value: node.v };
      case 'Str': return { code: JSON.stringify(node.v), type: 'String', isLiteral: true };
      case 'Bool': return { code: String(node.v), type: 'bool', isLiteral: true };
      case 'Paren': { const e = this.expr(node.expr); return { ...e, code: `(${e.code})`, isLiteral: false }; }
      case 'Lambda': {
        const saved = { fn: this.curFunc, scope: this.scope, loop: this.loopDepth, sw: this.switchDepth };
        this.curFunc = { name: 'function at line ' + locate(node.tok.line).line, ret: 'void' };
        this.scope = new Scope(this.scope);
        this.loopDepth = 0;
        this.switchDepth = 0;
        const body = node.body.body.map((s) => this.stmt(s)).join('\n');
        this.curFunc = saved.fn; this.scope = saved.scope; this.loopDepth = saved.loop; this.switchDepth = saved.sw;
        return { code: `(function*(){if(rt.tick())yield;\n${body}\n})`, type: 'fn' };
      }
      case 'Id': return this.ident(node);
      case 'Comma': {
        const parts = node.exprs.map((e) => this.expr(e));
        return { code: `(${parts.map((p) => p.code).join(',')})`, type: parts[parts.length - 1].type };
      }
      case 'Unary': return this.unary(node);
      case 'Update': return this.update(node, false);
      case 'Binary': return this.binary(node);
      case 'Assign': return this.assign(node, discard);
      case 'Cond': {
        const a = this.expr(node.a), b = this.expr(node.b);
        let type = a.type;
        if (a.type !== b.type) type = (isInt(a.type) || isFloat(a.type)) && (isInt(b.type) || isFloat(b.type)) ? arithType(a.type, b.type) : (a.type === 'String' || b.type === 'String' ? 'String' : 'unknown');
        return { code: `(${this.cond(node.test)}?${a.code}:${b.code})`, type };
      }
      case 'Deref': { const t = this.deref(node); return { code: t.code, type: t.type }; }
      case 'Cast': {
        let e = this.expr(node.arg);
        // a void * holds what was handed over in place of an address: (int) and (char *) take it out again
        if (isArr(e.type) && e.type.arr === 'void' && !isArr(node.type)) e = { code: `rt.unbox(${e.code})`, type: 'unknown' };
        if (node.type === 'void') return { code: `void(${e.code})`, type: 'void' };
        if (node.type === 'float') return { code: e.type === 'String' ? `rt.num(${e.code})` : `(+(${e.code}))`, type: 'float' };
        if (isInt(node.type)) {
          let c = e.type === 'String' ? `rt.num(${e.code})` : e.code;
          // a cast always truncates, even when the static type is unknown
          const forced = { code: c, type: e.type === 'String' ? 'unknown' : (isFloat(e.type) ? 'float' : e.type) };
          return { code: this.coerce(forced, node.type, node.tok), type: node.type };
        }
        if (node.type === 'String') return { code: this.coerce(e, 'String', node.tok), type: 'String' };
        return { code: e.code, type: node.type };
      }
      case 'Sizeof': return this.sizeOf(node);
      case 'Index': return this.index(node);
      case 'Member': {
        // bare member without a call
        // a constant of a library class: AccelStepper::HALF4WIRE
        if (node.obj.kind === 'Id' && !this.scope.lookup(node.obj.name) && CLASSES[node.obj.name] && CLASSES[node.obj.name].consts) {
          const consts = CLASSES[node.obj.name].consts;
          if (!(node.name in consts)) this.fail(`${node.obj.name} has no constant called "${node.name}". It has: ${Object.keys(consts).join(', ')}.`, node.tok);
          this.usedClasses.add(node.obj.name);
          return { code: String(consts[node.name]), type: 'i32', isLiteral: true, value: consts[node.name] };
        }
        // what a library object keeps for the sketch to read: rfid.uid, IrReceiver.decodedIRData
        const fieldsOf = (cls) => (CLASSES[cls] && CLASSES[cls].fields) || null;
        if (node.obj.kind === 'Id' && this.isClassRef(node.obj.name) && !(fieldsOf(OBJECTS[node.obj.name]) && node.name in fieldsOf(OBJECTS[node.obj.name]))) {
          this.fail(`"${node.obj.name}.${node.name}" must be called with parentheses: ${node.obj.name}.${node.name}()`, node.tok);
        }
        const o = this.expr(node.obj);
        if (isCls(o.type) && fieldsOf(o.type.cls)) {
          const fields = fieldsOf(o.type.cls);
          if (node.name in fields) return { code: `${o.code}.${node.name}`, type: fields[node.name] };
          if (!(node.name in (CLASSES[o.type.cls].methods || {}))) this.fail(`${o.type.cls} has nothing called "${node.name}". What it keeps for a sketch to read is: ${Object.keys(fields).join(', ')}.`, node.tok);
        }
        if (isCls(o.type) || o.type === 'String') this.fail(`"${node.name}" is a function. Call it with parentheses: .${node.name}()`, node.tok);
        return { code: `${o.code}.${node.name}`, type: this.fieldType(o.type, node) };
      }
      case 'Call': return this.call(node, discard);
      case 'InitList': this.fail('A { } list can only be used when declaring an array', node.tok);
      // eslint-disable-next-line no-fallthrough
      default: this.fail(`Internal: unknown expression ${node.kind}`, node.tok);
    }
    return null;
  }

  isClassRef(name) { return !this.scope.lookup(name) && name in OBJECTS; }

  // The type of object.field: known for a struct of the sketch, open for one of a library.
  fieldType(objType, node) {
    const S = this.structOf(objType);
    if (!S) return 'unknown';
    if (!S.fields.has(node.name)) this.fail(`${S.name} has no field called "${node.name}". Its fields are: ${[...S.fields.keys()].join(', ') || 'none'}.`, node.tok);
    return S.fields.get(node.name);
  }

  ident(node) {
    const name = node.name;
    const v = this.scope.lookup(name);
    if (v) {
      if (v.ext && !v.used) v.used = node.tok;
      return { code: v.js, type: v.type, lvalue: v };
    }
    const own = this.fn(name);
    if (own) return { code: this.useFn(own, node.tok), type: 'fn' };
    if (PIN_CONSTS.has(name) || name in OBJECTS || name in CONSTS) this.needsArduino(name, node.tok);
    if (PIN_CONSTS.has(name)) {
      // a pin name: its number comes from the board the sketch is for
      const board = this.board;
      if (name in board.consts) return { code: String(board.consts[name]), type: 'i32', isLiteral: true, value: board.consts[name] };
      this.fail(`${name} does not exist on the ${board.name}. ${pinNameHelp(name, board)}`, node.tok);
    }
    if (name in CONSTS) return { code: String(CONSTS[name]), type: 'i32', isLiteral: true, value: CONSTS[name] };
    if (Object.prototype.hasOwnProperty.call(CHIP_CONSTS, name)) { const v = CHIP_CONSTS[name](this.board); return { code: String(v), type: 'i32', isLiteral: true, value: v }; }
    if (name in FLOAT_CONSTS) return { code: String(FLOAT_CONSTS[name]), type: 'float' };
    if (name in OBJECTS) {
      // Serial1 and Serial2 only where the chip has that many serial ports
      const port = /^Serial(\d)$/.exec(name);
      if (port && Number(port[1]) >= this.board.uarts) this.fail(`${name} does not exist on the ${this.board.name}: the ${this.board.chip} has ${this.board.uarts === 2 ? 'two serial ports, Serial and Serial1' : 'no such port'}.`, node.tok);
      return { code: `O.${name}`, type: { cls: OBJECTS[name] } };
    }
    if (name in FUNCS) this.fail(`${name} is a function. Call it with parentheses: ${FUNCS[name].sig}`, node.tok);
    if (/^B[01]{1,8}$/.test(name)) {                 // Arduino binary constants: B00101
      const value = parseInt(name.slice(1), 2);
      return { code: String(value), type: 'i32', isLiteral: true, value };
    }
    if (name === '__DATE__' || name === '__TIME__') {
      // the moment of compiling, as a compiler writes it: "Dec 24 2026" and "18:30:05"
      const d = new Date(), two = (n) => String(n).padStart(2, '0');
      const text = name === '__DATE__'
        ? `${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getMonth()]} ${String(d.getDate()).padStart(2, ' ')} ${d.getFullYear()}`
        : `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
      return { code: JSON.stringify(text), type: 'String', isLiteral: true };
    }
    return this.unknownName(name, node.tok);
  }

  unary(node) {
    const e = this.expr(node.arg);
    switch (node.op) {
      case '!': return { code: `!${this.wrap({ code: this.truth(e) })}`, type: 'bool' };
      case '~': return { code: `~${this.wrap(e)}`, type: 'i32' };
      case '-':
        if (e.isLiteral && typeof e.value === 'number') return { code: `-${e.code}`, type: e.type === 'char' ? 'i32' : e.type, isLiteral: true, value: -e.value };
        return { code: `(-${this.wrap(e)})`, type: e.type === 'bool' || e.type === 'char' ? 'i32' : e.type };
      default: return { code: `(+${this.wrap(e)})`, type: e.type };
    }
  }

  wrap(e) { return /^[\w$.]+$/.test(e.code) || /^\(.*\)$/.test(e.code) && this.balanced(e.code) ? e.code : `(${e.code})`; }

  balanced(code) {
    // true when the outer parentheses enclose the whole expression
    let depth = 0;
    for (let i = 0; i < code.length; i++) {
      if (code[i] === '(') depth++;
      else if (code[i] === ')') { depth--; if (depth === 0 && i < code.length - 1) return false; }
    }
    return true;
  }

  target(node) {
    // Returns { code, type, info } for something assignable.
    let n = node;
    while (n.kind === 'Paren') n = n.expr;
    if (n.kind === 'Id') {
      const v = this.scope.lookup(n.name);
      if (!v) {
        if (n.name in CONSTS || PIN_CONSTS.has(n.name) || n.name in FLOAT_CONSTS) this.fail(`${n.name} is a built-in constant and cannot be changed`, n.tok);
        if (this.fn(n.name) || n.name in FUNCS) this.fail(`${n.name} is a function and cannot be assigned to`, n.tok);
        this.unknownName(n.name, n.tok);
      }
      if (v.ext && !v.used) v.used = n.tok;
      if (v.isConst) this.fail(`"${n.name}" is declared const, so it cannot be changed. Remove const from its declaration if it needs to vary.`, n.tok);
      return { code: v.js, type: v.type, simple: true };
    }
    if (n.kind === 'Index') {
      const o = this.expr(n.obj);
      const i = this.expr(n.index);
      if (o.type === 'String') this.fail('Characters of a String cannot be assigned with [ ]. Use text.setCharAt(index, character).', n.tok);
      if (o.lvalue && o.lvalue.isArrayConst) this.fail(`The array "${n.obj.name}" is declared const, so its elements cannot be changed`, n.tok);
      const type = isArr(o.type) ? o.type.arr : 'unknown';
      return { code: `${o.code}[${i.code}]`, type, simple: false, typed: isArr(o.type) && !isArr(type) && type !== 'String' && type !== 'bool' && !isCls(type) && type !== 'unknown' };
    }
    if (n.kind === 'Member') {
      const o = this.expr(n.obj);
      const type = this.fieldType(o.type, n);
      return { code: `${o.code}.${n.name}`, type, simple: false, typed: false };
    }
    if (n.kind === 'Deref') { const t = this.deref(n); return { code: t.code, type: t.type, simple: false, typed: false }; }
    this.fail('The left side of this assignment is not something that can store a value', n.tok || node.tok);
    return null;
  }

  // *p, to read or to assign to. A pointer here is what stands for the thing it points at:
  // the box around a variable that went over as &variable, an array, a struct.
  deref(node) {
    const e = this.expr(node.arg);
    if (e.type === 'String') return { code: `rt.chr(${e.code},0)`, type: 'char' };
    if (isArr(e.type) && e.type.arr === 'void') this.fail('A void * has to be cast before * can follow it, for example *(int *) pointer', node.tok);
    if (isArr(e.type) || e.type === 'unknown') return { code: `rt.ptr(${e.code}).v`, type: isArr(e.type) ? e.type.arr : 'unknown' };
    this.fail(`* in front of a value follows a pointer, but this is ${isCls(e.type) || isStruct(e.type) ? 'a ' : 'a value of type '}${typeLabel(e.type)}`, node.tok);
    return null;
  }

  update(node, discard) {
    const t = this.target(node.arg);
    const op = node.op;
    const delta = op === '++' ? '+1' : '-1';
    const narrow = t.simple && (t.type === 'u8' || t.type === 'i8' || t.type === 'u16' || t.type === 'i16' || t.type === 'char');
    if (t.type === 'String') this.fail(`${op} cannot be used on a ${typeLabel(t.type)}`, node.tok);
    if (!narrow) {
      return { code: node.prefix ? `${op}${t.code}` : `${t.code}${op}`, type: t.type };
    }
    const wrapv = (c) => this.coerce({ code: c, type: 'unknown' }, t.type);
    const set = `${t.code}=${wrapv(`${t.code}${delta}`)}`;
    if (discard || node.prefix) return { code: discard ? set : `(${set})`, type: t.type };
    const undo = op === '++' ? '-1' : '+1';
    return { code: `(${set},${wrapv(`${t.code}${undo}`)})`, type: t.type };
  }

  binary(node) {
    return this.binOp(node, this.expr(node.left), this.expr(node.right));
  }

  // Unsigned 32-bit arithmetic wraps around, which is what makes "millis() - last" work
  // across the moment the counter starts again at 0.
  wrapU32(code, type) {
    return { code: type === 'u32' ? `(${code}>>>0)` : code, type };
  }

  // The typing rules for one binary operator, on already generated operands.
  binOp(node, a, b) {
    const op = node.op;
    if (a.type === 'void' || b.type === 'void') this.fail('One side of this operator is a function that returns nothing (void)', node.tok);
    const A = this.wrap(a), B = this.wrap(b);
    switch (op) {
      case '+':
        if (a.type === 'String' || b.type === 'String') {
          return { code: `(${this.wrap({ code: this.toStr(a) })}+${this.wrap({ code: this.toStr(b) })})`, type: 'String' };
        }
        return this.wrapU32(`(${A}+${B})`, arithType(a.type, b.type));
      case '-':
        return this.wrapU32(`(${A}-${B})`, arithType(a.type, b.type));
      case '*': {
        const type = arithType(a.type, b.type);
        // the product of two 32-bit numbers has more digits than a JavaScript number keeps
        if (type === 'u32') return { code: `(Math.imul(${A},${B})>>>0)`, type };
        return { code: `(${A}*${B})`, type };
      }
      case '/':
        if (isInt(a.type) && isInt(b.type)) {
          if (b.isLiteral && b.value === 0) this.fail('Division by zero', node.tok);
          return { code: `rt.idiv(${a.code},${b.code})`, type: arithType(a.type, b.type) };
        }
        return { code: `(${A}/${B})`, type: arithType(a.type, b.type) };
      case '%':
        if (isFloat(a.type) || isFloat(b.type)) this.fail('% only works on whole numbers. For floats use fmod(a, b).', node.tok);
        if (isInt(a.type) && isInt(b.type)) return { code: `rt.imod(${a.code},${b.code})`, type: arithType(a.type, b.type) };
        return { code: `(${A}%${B})`, type: 'unknown' };
      case '==': case '!=': case '<': case '>': case '<=': case '>=': {
        let ca = A, cb = B;
        // comparing a char[] buffer with text compares contents here (friendlier than C)
        if (isArr(a.type) && b.type === 'String') ca = `rt.str(${a.code})`;
        if (isArr(b.type) && a.type === 'String') cb = `rt.str(${b.code})`;
        return { code: `(${ca}${op}${cb})`, type: 'bool' };
      }
      case '&&': case '||':
        return { code: `(${this.wrap({ code: this.truth(a) })}${op}${this.wrap({ code: this.truth(b) })})`, type: 'bool' };
      case '&': case '|': case '^':
        if (a.type === 'bool' && b.type === 'bool') return { code: `!!(${A}${op}${B})`, type: 'bool' };
        if (a.type === 'u32' || b.type === 'u32') return { code: `((${A}${op}${B})>>>0)`, type: 'u32' };
        return { code: `(${A}${op}${B})`, type: 'i32' };
      case '<<':
        if (a.type === 'u32') return { code: `((${A}<<${B})>>>0)`, type: 'u32' };
        return { code: `(${A}<<${B})`, type: 'i32' };
      case '>>':
        if (a.type === 'u32') return { code: `(${A}>>>${B})`, type: 'u32' };
        return { code: `(${A}>>${B})`, type: 'i32' };
      default: this.fail(`Unsupported operator ${op}`, node.tok);
    }
    return null;
  }

  assign(node, discard) {
    const op = node.op;
    if (node.right.kind === 'InitList') this.fail('A { } list can only be used when the array is declared, not in a later assignment', node.right.tok);
    const t = this.target(node.left);
    const r = this.expr(node.right);
    if (r.type === 'void') this.fail('The right side is a function that returns nothing (void), so there is no value to store', node.tok);
    if (isArr(t.type) && op !== '=') this.fail('Arithmetic on a whole array is not possible. Loop over its elements.', node.tok);

    if (isStruct(t.type)) {
      // a = b copies every field
      if (op !== '=') this.fail(`"${op}" does not work on a whole struct. Use it on one of its fields.`, node.tok);
      if (r.type !== 'unknown' && (!isStruct(r.type) || r.type.struct !== t.type.struct)) this.fail(`Only another ${t.type.struct} can be assigned to a ${t.type.struct}`, node.tok);
      return { code: `${t.code}.$from(${r.code})`, type: t.type };
    }
    if (op === '=') {
      if (isArr(t.type) && !t.type.ptr && r.type === 'String' && t.simple) {
        return { code: `rt.strcpy(${t.code},${r.code})`, type: t.type };
      }
      return { code: `${discard ? '' : '('}${t.code}=${this.addrOf(node.right, r, t.type) || this.coerce(r, t.type, node.tok)}${discard ? '' : ')'}`, type: t.type };
    }

    const bop = op.slice(0, -1);
    if (t.type === 'String') {
      if (bop !== '+') this.fail(`"${op}" does not work on a String. Only += is available.`, node.tok);
      return { code: `${discard ? '' : '('}${t.code}+=${this.toStr(r)}${discard ? '' : ')'}`, type: 'String' };
    }
    // Typed arrays wrap and truncate by themselves; plain JS compound assignment is right.
    if (t.typed || t.type === 'unknown' || (t.type === 'float' && !(bop === '%'))) {
      if (bop === '/' && isInt(t.type) && isInt(r.type)) {
        // still need the divide-by-zero trap
        return { code: `(${t.code}=rt.idiv(${t.code},${r.code}))`, type: t.type };
      }
      return { code: `${discard ? '' : '('}${t.code}${op}${this.wrap(r)}${discard ? '' : ')'}`, type: t.type };
    }
    if (!t.simple) {
      return { code: `${discard ? '' : '('}${t.code}${op}${this.wrap(r)}${discard ? '' : ')'}`, type: t.type };
    }
    // scalar variable: compute with C typing, then squeeze back into the variable's type
    const fake = { kind: 'Binary', op: bop, tok: node.tok };
    const combined = this.binOp(fake, { code: t.code, type: t.type }, r);
    return { code: `${discard ? '' : '('}${t.code}=${this.coerce({ code: combined.code, type: combined.type === t.type && bop !== '+' && bop !== '-' && bop !== '*' && bop !== '<<' ? combined.type : 'unknown' }, t.type, node.tok)}${discard ? '' : ')'}`, type: t.type };
  }

  index(node) {
    const o = this.expr(node.obj);
    const i = this.expr(node.index);
    if (i.type === 'float') this.warn('An array index should be a whole number, but this one is a float', node.tok);
    if (o.type === 'String') return { code: `rt.chr(${o.code},${i.code})`, type: 'char' };
    if (isArr(o.type)) return { code: `${o.code}[${i.code}]`, type: o.type.arr };
    if (o.type === 'unknown') return { code: `rt.idx(${o.code},${i.code})`, type: 'unknown' };
    this.fail(`[ ] can only be used on an array or a String, but this is a ${typeLabel(o.type)}`, node.tok);
    return null;
  }

  sizeOf(node) {
    if (node.type) {
      const t = node.type;
      if (isStruct(t)) return { code: `${this.structOf(t).js}.size`, type: 'u32' };
      return { code: String(isArr(t) ? 4 : (TYPE_SIZE[t] || 4)), type: 'u32' };
    }
    const e = this.expr(node.arg);
    const leaf = (t) => { while (isArr(t)) t = t.arr; return isStruct(t) ? `${this.structOf(t).js}.size` : TYPE_SIZE[t] || 4; };
    if (isStruct(e.type)) return { code: `${this.structOf(e.type).js}.size`, type: 'u32' };
    if (isArr(e.type) && e.type.ptr && isStruct(e.type.arr)) return { code: '4', type: 'u32' };
    if (isArr(e.type)) return { code: `rt.szof(${e.code},${leaf(e.type)})`, type: 'u32' };
    if (e.type === 'String' && e.isLiteral) return { code: `(${e.code}.length+1)`, type: 'u32' };
    return { code: String(TYPE_SIZE[e.type] || 4), type: 'u32' };
  }

  // An argument that a library function reads or fills in through its address, as in
  // radio.read(&value, sizeof(value)). An array goes over as it is. A single variable goes
  // over as a box that reads and writes it: { v, k } with k the type.
  refArg(node, x) {
    let n = node;
    while (n.kind === 'Paren' || n.kind === 'Cast') n = n.kind === 'Paren' ? n.expr : n.arg;
    if (n !== node) x = this.expr(n);                // (uint8_t *) &value: what counts is the variable
    if (isArr(x.type) || isCls(x.type) || isStruct(x.type)) return x.code;
    const kind = JSON.stringify(typeof x.type === 'string' ? x.type : 'unknown');
    const v = n.kind === 'Id' ? this.scope.lookup(n.name) : null;
    if ((v && !v.isConst) || (n.kind === 'Index' && isArr(this.expr(n.obj).type)) || (n.kind === 'Member' && this.structOf(this.expr(n.obj).type))) {
      const t = this.target(n);
      // &buffer[6]: a library that fills several bytes from there on needs the array as well
      const at = n.kind === 'Index' ? `,get a(){return ${this.expr(n.obj).code}},get i(){return ${this.expr(n.index).code}}` : '';
      return `{get v(){return ${t.code}},set v(_){${t.code}=${this.coerce({ code: '_', type: 'unknown' }, t.type, n.tok)}},k:${kind}${at}}`;
    }
    return `{v:${x.code},k:${kind}}`;
  }

  // &variable where a pointer is wanted: the box around the variable, so that *pointer
  // reads and changes the variable itself. Arrays, structs and objects stand for themselves.
  addrOf(node, x, to) {
    if (!isArr(to) || !to.ptr) return null;
    let n = node;
    while (n.kind === 'Paren' || n.kind === 'Cast') n = n.kind === 'Paren' ? n.expr : n.arg;
    if (!n.addr) return null;
    if (n.kind === 'Index' && n.index.kind === 'Num' && n.index.v === 0 && isArr(this.expr(n.obj).type)) return this.expr(n.obj).code;     // &array[0] is the array
    const e = n === node ? x : this.expr(n);
    if (typeof e.type !== 'string' || e.type === 'String' || e.type === 'fn' || e.type === 'void') return null;
    return this.refArg(node, x);
  }

  // An argument that is a void *, as the parameter of a task: &variable goes over as the
  // variable itself, to be read and changed there; anything else goes over as its value,
  // which is what (void *) 5 means.
  ptrArg(node, x) {
    let n = node;
    while (n.kind === 'Paren' || n.kind === 'Cast') n = n.kind === 'Paren' ? n.expr : n.arg;
    if (n.addr) return this.refArg(node, x);
    return n === node ? x.code : this.expr(n).code;
  }

  // Arguments for print()/println(): chars print as characters, floats get 2 decimals.
  printArgs(node, args) {
    if (!args.length) return '';
    const a = args[0];
    const rest = args.slice(1).map((x) => x.code);
    if (a.type === 'char') return [`String.fromCharCode(${a.code})`, ...rest].join(',');
    if (a.type === 'bool') return [`(${a.code}?1:0)`, ...rest].join(',');
    if (a.type === 'float') return [a.code, rest[0] === undefined ? '2' : rest[0], 'true'].join(',');
    if (isArr(a.type)) return [`rt.str(${a.code})`, ...rest].join(',');
    if (a.type === 'void') this.fail('This function returns nothing (void), so there is nothing to print', node.tok);
    return [a.code, ...rest].join(',');
  }

  call(node, discard) {
    const callee = node.callee;
    const args = () => node.args.map((a) => this.expr(a));

    if (callee.kind === 'Member') return this.methodCall(node, callee, discard);

    if (callee.kind !== 'Id') this.fail('Only named functions can be called', node.tok);
    const name = callee.name;
    const tok = callee.tok;

    // a local variable with the same name wins and is not callable
    const v = this.scope.lookup(name);
    if (v) this.fail(`"${name}" is a variable, not a function, so it cannot be called with ( )`, tok);

    const fn = this.fn(name);
    if (fn) {
      const required = fn.params.filter((p) => !p.def).length;
      if (node.args.length < required || node.args.length > fn.params.length) {
        const want = fn.params.map((p) => `${typeLabel(p.type)}${p.name ? ' ' + p.name : ''}`).join(', ');
        this.fail(`${name}() takes ${fn.params.length === required ? required : required + ' to ' + fn.params.length} argument${fn.params.length === 1 ? '' : 's'} (${want || 'none'}), but this call passes ${node.args.length}`, tok);
      }
      const a = node.args.map((n, i) => { const x = this.expr(n); return this.addrOf(n, x, fn.params[i].type) || this.coerce(x, fn.params[i].type, n.tok || tok); });
      // the default values are filled in where the call is: the function itself may be in
      // another file, which never saw the prototype that holds them
      if (a.length < fn.params.length) {
        const saved = this.scope;
        this.scope = this.globals;
        for (const p of fn.params.slice(a.length)) a.push(this.coerce(this.expr(p.def), p.type, tok));
        this.scope = saved;
      }
      // rt.d is the call depth, which is how the debugger steps over a call
      return { code: `(rt.d++,rt.r=(yield* ${this.useFn(fn, tok)}(${a.join(',')})),rt.d--,rt.r)`, type: fn.ret };
    }

    if (name === 'IPAddress') {
      const a = args();
      if (a.length !== 4 && a.length !== 1) this.fail('An IPAddress is made from four numbers, for example IPAddress(192, 168, 4, 1)', tok);
      return { code: `rt.ip4(${a.map((x) => x.code).join(',')})`, type: 'String' };
    }

    if (name === 'String') {
      const a = args();
      if (!a.length) return { code: '""', type: 'String' };
      if (a.length === 1) return { code: this.coerce(a[0], 'String', tok), type: 'String' };
      return { code: `rt.nstr(${a[0].code},${a[1].code},${a[0].type === 'float'})`, type: 'String' };
    }

    if (name in CLASSES || name in CLASS_ALIASES) {
      const cls = CLASS_ALIASES[name] || name;
      return { code: this.construct(cls, node.args, tok), type: { cls } };
    }

    if (name in FUNCS) {
      const spec = FUNCS[name];
      if (spec.group !== 'Math' && spec.group !== 'Text') this.needsArduino(name + '()', tok);
      const a = args();
      for (const x of a) if (x.type === 'void') this.fail(`An argument of ${name}() is a function that returns nothing (void)`, tok);
      let type = spec.ret;
      if (type === 'num') type = a.some((x) => x.type === 'float') ? 'float' : a.some((x) => x.type === 'unknown') ? 'unknown' : 'i32';
      const codes = a.map((x, i) => (spec.ref && spec.ref.includes(i) ? this.refArg(node.args[i], x) : spec.ptr && spec.ptr.includes(i) ? this.ptrArg(node.args[i], x) : x.code));
      this.checkBuiltinArgs(name, node, a);
      const callCode = `F.${name}(${codes.join(',')})`;
      return { code: spec.gen ? `(yield* ${callCode})` : callCode, type };
    }

    return this.unknownName(name, tok, 'call');
  }

  checkBuiltinArgs(name, node, a) {
    const counts = {
      pinMode: [2, 2], digitalWrite: [2, 2], digitalRead: [1, 1], analogRead: [1, 1], analogWrite: [2, 2],
      delay: [1, 1], delayMicroseconds: [1, 1], millis: [0, 0], micros: [0, 0], map: [5, 5], constrain: [3, 3],
      ledcSetup: [3, 3], ledcAttachPin: [2, 2], ledcAttach: [3, 3], ledcWrite: [2, 2], tone: [2, 3], noTone: [1, 1],
      dacWrite: [2, 2], touchRead: [1, 1], rgbLedWrite: [4, 4], neopixelWrite: [4, 4], attachInterrupt: [3, 3], pulseIn: [2, 3], random: [1, 2], min: [2, 2], max: [2, 2], abs: [1, 1],
    };
    const c = counts[name];
    if (c && (a.length < c[0] || a.length > c[1])) {
      this.fail(`${name}() takes ${c[0] === c[1] ? c[0] : c[0] + ' or ' + c[1]} argument${c[1] === 1 ? '' : 's'}: ${FUNCS[name].sig}. This call passes ${a.length}.`, node.tok);
    }
    if (name === 'attachInterrupt' && a[1] && a[1].type !== 'fn') {
      this.fail('The second argument of attachInterrupt() must be the name of a function, without parentheses', node.args[1].tok || node.tok);
    }
    // the functions that take the name of a function of the sketch, and where
    const fnArg = { xTaskCreate: 0, xTaskCreatePinnedToCore: 0, timerAttachInterrupt: 1, timerAttachInterruptArg: 1, xTimerCreate: 4 };
    if (name in fnArg) {
      const k = fnArg[name], want = { xTaskCreate: 6, xTaskCreatePinnedToCore: 7, xTimerCreate: 5 }[name];
      if (want && a.length !== want) this.fail(`${name}() takes ${want} arguments: ${FUNCS[name].sig}. This call passes ${a.length}.`, node.tok);
      if (a[k] && a[k].type !== 'fn') this.fail(`Argument ${k + 1} of ${name}() must be the name of a function, without parentheses`, node.args[k].tok || node.tok);
    }
    if ((name === 'delay') && a[0] && a[0].isLiteral && a[0].value < 0) this.fail('delay() cannot wait a negative time', node.tok);
  }

  methodCall(node, callee, discard) {
    const method = callee.name;
    const tok = callee.tok;
    let objNode = callee.obj;
    while (objNode.kind === 'Paren') objNode = objNode.expr;

    // Static style: Adafruit_NeoPixel::Color(r, g, b)
    if (objNode.kind === 'Id' && !this.scope.lookup(objNode.name) && (objNode.name in CLASSES)) {
      const spec = CLASSES[objNode.name];
      if (!(method in spec.methods)) this.fail(`${objNode.name} has no function called ${method}()`, tok);
      const a = node.args.map((x) => this.expr(x).code);
      return { code: `K.${objNode.name}.prototype.${method}.call(null,${a.join(',')})`, type: spec.methods[method].ret };
    }

    const o = this.expr(objNode);
    const a = node.args.map((x) => this.expr(x));

    if (o.type === 'String') {
      const spec = STRING_METHODS[method];
      if (!spec) this.fail(`String has no function called ${method}() in this simulator`, tok);
      const textArgs = TEXT_ARGS[method] || [];
      const argCodes = a.map((x, i) => (textArgs.includes(i) ? this.toStr(x) : x.code));
      const callCode = `rt.S.${method}(${[o.code, ...argCodes].join(',')})`;
      if (spec.mut) {
        const t = this.target(objNode);
        return { code: `${discard ? '' : '('}${t.code}=${callCode}${discard ? '' : ')'}`, type: 'void' };
      }
      return { code: callCode, type: spec.ret };
    }

    if (isCls(o.type)) {
      const spec = CLASSES[o.type.cls];
      const m = spec && spec.methods[method];
      if (!m) {
        const names = spec ? Object.keys(spec.methods) : [];
        let best = null, bd = 3;
        for (const cand of names) { const d = cand.toLowerCase() === method.toLowerCase() ? 0 : distance(cand, method); if (d < bd) { bd = d; best = cand; } }
        this.fail(`${spec ? spec.title : o.type.cls} has no function called ${method}() in this simulator.${best ? ` Did you mean ${best}()?` : ''}`, tok);
      }
      const refs = m.ref || [];
      const argCode = m.print ? this.printArgs(node, a)
        : a.map((x, i) => (refs.includes(i) ? this.refArg(node.args[i], x) : isArr(x.type) && x.type.arr === 'char' ? `rt.str(${x.code})` : x.code)).join(',');
      const callCode = `${o.code}.${method}(${argCode})`;
      return { code: m.gen ? `(yield* ${callCode})` : callCode, type: m.ret };
    }

    if (o.type === 'unknown') return { code: `${o.code}.${method}(${a.map((x) => x.code).join(',')})`, type: 'unknown' };
    this.fail(`A ${typeLabel(o.type)} has no functions. Only objects such as Serial, String or a Servo can be used with "."`, tok);
    return null;
  }

}

// Which arguments of a String method are text (so a char such as 'a' becomes "a").
const TEXT_ARGS = {
  indexOf: [0], lastIndexOf: [0], startsWith: [0], endsWith: [0], equals: [0], equalsIgnoreCase: [0],
  compareTo: [0], concat: [0], replace: [0, 1], setCharAt: [1],
};

/* ------------------------------------------------------------------ */
/* Public API                                                         */
/* ------------------------------------------------------------------ */

// What to use instead of a pin name that the board on the bench does not have.
function pinNameHelp(name, board) {
  if (name === 'RGB_BUILTIN') return 'That board has a plain LED and no addressable one: use LED_BUILTIN with digitalWrite().';
  if (/^DAC\d$/.test(name)) return `The ${board.chip} has no digital-to-analog converter.`;
  if (/^T\d+$/.test(name)) return board.touch ? `Its touch pins are ${Object.keys(board.consts).filter((k) => /^T\d+$/.test(k)).join(', ')}.` : `The ${board.chip} has no touch sensor.`;
  if (/^A\d+$/.test(name)) return `Its analog names are ${Object.keys(board.consts).filter((k) => /^A\d+$/.test(k)).join(', ')}.`;
  return 'Use the GPIO number instead.';
}

const KNOWN_HEADERS = new Set([
  'Arduino.h', 'Wire.h', 'SPI.h', 'WiFi.h', 'ESP32Servo.h', 'Servo.h', 'DHT.h', 'DHT_U.h', 'Adafruit_Sensor.h',
  'Adafruit_NeoPixel.h', 'LiquidCrystal_I2C.h', 'Adafruit_GFX.h', 'Adafruit_SSD1306.h', 'pitches.h',
  'Adafruit_ILI9341.h', 'XPT2046_Touchscreen.h', 'Adafruit_MPU6050.h', 'Adafruit_BME280.h', 'PCF8574.h', 'Adafruit_ADS1X15.h', 'RTClib.h',
  'Keypad.h', 'Key.h', 'TM1637Display.h', 'Stepper.h', 'AccelStepper.h', 'OneWire.h', 'DallasTemperature.h', 'SD.h', 'FS.h',
  'EEPROM.h', 'LittleFS.h', 'SPIFFS.h',
  'LedControl.h', 'IRremote.h', 'IRremote.hpp', 'MFRC522.h', 'TinyGPS++.h', 'TinyGPSPlus.h',
  'Preferences.h', 'Ticker.h', 'WebServer.h', 'esp_sleep.h', 'driver/rtc_io.h', 'RF24.h', 'nRF24L01.h', 'printf.h',
  'WiFiUdp.h', 'WiFiUDP.h', 'WiFiClient.h', 'WiFiServer.h', 'WiFiAP.h', 'HTTPClient.h', 'NetworkClient.h', 'NetworkServer.h', 'NetworkUdp.h',
  'esp_now.h', 'esp_wifi.h', 'esp_mac.h',
  'freertos/FreeRTOS.h', 'freertos/task.h', 'freertos/queue.h', 'freertos/semphr.h', 'freertos/timers.h', 'esp_task_wdt.h', 'esp32-hal-timer.h',
  'time.h', 'sys/time.h', 'esp_sntp.h', 'sntp.h', 'lwip/apps/sntp.h', 'NTPClient.h', 'PubSubClient.h',
  'math.h', 'stdio.h', 'stdlib.h', 'string.h', 'stdint.h', 'esp32-hal-ledc.h', 'driver/ledc.h', 'driver/adc.h', 'driver/dac.h',
]);

// Compiles a sketch for one board (an entry of PG.board.BOARDS; the DevKit V1 when left out).
// source: the text of the sketch, or its files as [{ name, code }] with the sketch itself
// first. Returns { js, warnings, includes, usedClasses, lines, files }; a warning is
// { message, line, file, pos } and `lines` holds the places where a breakpoint can sit.
// Throws CompileError, with the line and the name of the file the error is in.
function compile(source, board) {
  const files = typeof source === 'string' ? [{ name: MAIN_FILE, code: source }]
    : source.map((f) => ({ name: String(f.name), code: String(f.code) }));
  if (!files.length) files.push({ name: MAIN_FILE, code: '' });
  const named = (pos) => { const at = locate(pos); return { pos, line: at.line || 1, file: (files[at.file] || files[0]).name }; };
  try {
    const res = build(files, board || PG.board.BOARDS[PG.board.DEFAULT]);
    const seen = new Set();
    res.warnings = res.warnings.map((w) => ({ message: w.message, ...named(w.line) }))
      .filter((w) => !seen.has(w.pos + w.message) && seen.add(w.pos + w.message));
    return res;
  } catch (e) {
    if (e instanceof CompileError && e.file === undefined) Object.assign(e, named(e.line));
    throw e;
  }
}

// <time.h>: its struct tm and struct timeval. A sketch that uses one of the types gets
// it as if it had written the struct itself, so the fields are whole numbers and
// sizeof() is right.
const TIME_STRUCTS = {
  tm: 'struct tm { int tm_sec; int tm_min; int tm_hour; int tm_mday; int tm_mon; int tm_year; int tm_wday; int tm_yday; int tm_isdst; };',
  timeval: 'struct timeval { time_t tv_sec; long tv_usec; };',
};
function usesStruct(tokens, name) {
  const starts = new Set([';', '{', '}', '(', ',']);
  const isWord = (t) => t && t.t === 'id';
  let used = false;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.t !== 'id' || t.v !== name) continue;
    const prev = tokens[i - 1], next = tokens[i + 1], after = tokens[i + 2];
    if (!next) continue;
    if (next.t === 'op' && next.v === '{') return false;                              // the sketch defines its own
    if (isWord(prev) && prev.v === 'struct') { used = true; continue; }              // struct tm timeinfo;
    if (isWord(prev) && !QUALIFIERS.has(prev.v)) return false;                       // TM1637Display tm(2, 3): a variable of that name
    if (isWord(next)) used = true;                                                   // tm timeinfo;
    // tm *now = localtime(&t);  at the start of a statement or of a parameter
    else if (next.t === 'op' && next.v === '*' && isWord(after) && (!prev || (prev.t === 'op' && starts.has(prev.v)) || isWord(prev))) used = true;
  }
  return used;
}

function build(files, board) {
  // The units: the sketch with all its .ino files (the Arduino IDE joins them in
  // alphabetical order behind the first), then every .cpp and .c file as one of its own.
  const byName = (a, b) => (files[a].name < files[b].name ? -1 : 1);
  const all = files.map((f, i) => i);
  const inos = [0, ...all.filter((i) => i > 0 && fileKind(files[i].name) === 'ino').sort(byName)];
  const sources = all.filter((i) => i > 0 && fileKind(files[i].name) === 'source').sort(byName);
  const units = [{ index: 0, file: files[0].name, roots: inos, base: 0, strict: false, isC: false },
    ...sources.map((i, n) => ({ index: n + 1, file: files[i].name, roots: [i], base: i * FILE_STEP, strict: true, isC: /\.c$/i.test(files[i].name) }))];
  const link = new Linker(files, units);
  const read = new Set();           // the files that ended up in a unit

  for (const u of units) {
    // a header that is read twice by one unit and has no guard defines everything twice
    const again = (e) => {
      if (!(e instanceof CompileError) || !u.counts || !/ is defined twice| is already declared| is already the name of a type/.test(e.message)) return e;
      const fi = locate(e.line).file;
      if ((u.counts.get(fi) || 0) > 1) e.message += ` ${files[fi].name} is included more than once by ${u.file} and has nothing that stops the second reading: put #pragma once on its first line.`;
      return e;
    };
    u.run = (fn) => { try { return fn(); } catch (e) { throw again(e); } };
    const { tokens, includes, used, counts, macros } = tokenize(files, u.roots, u.isC);
    u.macros = macros;
    u.includes = includes;
    u.counts = counts;
    for (const fi of used) read.add(fi);
    // any header of the core or of a library brings Arduino.h with it
    u.arduino = includes.some((inc) => KNOWN_HEADERS.has(inc.name) && !C_HEADERS.has(inc.name));
    for (const [name, text] of Object.entries(TIME_STRUCTS)) {
      if (usesStruct(tokens, name)) tokens.unshift(...lexRaw(text, tokens.length ? tokens[0].line : 1).filter((t) => t.t !== 'eof'));
    }
    u.gen = new Gen(u.run(() => new Parser(tokens).parseProgram()), u, link, board);
  }
  for (const u of units) u.run(() => u.gen.collect());
  link.entry();
  for (const u of units) u.run(() => u.gen.emit());
  link.resolve();

  const warnings = link.warnings;
  const includes = [];
  for (const u of units) {
    for (const inc of u.includes) {
      if (!includes.includes(inc.name)) includes.push(inc.name);
      if (!KNOWN_HEADERS.has(inc.name)) {
        warnings.push({ line: inc.line, message: `The library <${inc.name}> is not part of this simulator, so its functions will not be found. See the Reference tab for what is built in.` });
      }
    }
  }
  files.forEach((f, i) => {
    if (i && fileKind(f.name) === 'header' && !read.has(i)) {
      warnings.push({ line: i * FILE_STEP + 1, message: `${f.name} is not part of the program yet: no file includes it. Write #include "${f.name}" where its contents are needed.` });
    }
  });

  // One program. The variables of the .cpp files are set up before those of the sketch,
  // which is the order a sketch that builds on its helper files expects.
  const order = [...units.slice(1), units[0]].map((u) => u.gen);
  const rtc = order.flatMap((g) => g.rtcVars);
  const js = [
    '"use strict";',
    'return function*(rt){',
    'const F=rt.f,O=rt.o,K=rt.cls;',
    ...order.flatMap((g) => [...g.body, ...g.statics]),
    ...order.flatMap((g) => g.funcCode),
    `rt.vars=()=>[${[units[0].gen, ...order.slice(0, -1)].flatMap((g) => g.varRows()).join(',')}];`,
    `rt.consts=()=>[${[units[0].gen, ...order.slice(0, -1)].flatMap((g) => g.constRows()).join(',')}];`,
    `rt.rtcSave=()=>({${rtc.map((v) => `${JSON.stringify(v)}:${v}`).join(',')}});`,
    `return {setup:${link.funcs.get('setup').sig.js},loop:${link.funcs.get('loop').sig.js}};`,
    '};',
  ].join('\n');
  // the #define names of the sketch, for the expressions of the debugger; the sketch itself goes first
  const macros = new Map();
  for (const u of units) for (const [name, toks] of u.macros || []) if (!macros.has(name)) macros.set(name, toks);
  return { js, warnings, includes, usedClasses: [...link.usedClasses], lines: [...link.stmtLines].sort((a, b) => a - b), files: files.map((f) => f.name), macros };
}

// One expression in the language of a sketch, as the debugger takes it for the condition of
// a breakpoint or for its watch list: text -> syntax tree. macros: the #define names of
// the running sketch (Map name -> tokens), replaced as in the sketch. Throws a CompileError.
function parseExpression(text, macros) {
  const raw = lexRaw(String(text), 1);
  const toks = [];
  const put = (tok, depth) => {
    if (tok.t === 'id' && macros && macros.has(tok.v) && depth < 20) for (const m of macros.get(tok.v)) put({ ...m, line: 1, col: tok.col }, depth + 1);
    else toks.push(tok);
  };
  for (const t of raw) put(t, 0);
  if (!toks.length) throw new CompileError('There is nothing to work out here', 1, 1);
  toks.push({ t: 'eof', v: '<end>', what: 'the end of the expression', line: 1, col: String(text).length + 1 });
  const parser = new Parser(toks);
  const tree = parser.parseExpr();
  if (parser.tok.t !== 'eof') parser.fail(`Unexpected ${parser.describe(parser.tok)} after the expression`);
  return tree;
}

PG.compiler = { CompileError, tokenize, compile, parseExpression, locate, fileKind, isLibraryHeader: (name) => KNOWN_HEADERS.has(name), FILE_STEP, MAIN_FILE };
})(globalThis.PG = globalThis.PG || {});

// debug.js
// The expressions of the debugger: the condition of a breakpoint and the entries of the
// watch list. They are written in the language of the sketch and read by the parser of
// compiler.js, but they are not compiled: a small evaluator walks the syntax tree over the
// values the Variables list reads. So an expression can be typed while the sketch runs,
// it can never change a variable, and whatever goes wrong in it is an error of its own
// and not a crash of the sketch.
//
//   parse(text, macros)          text -> { tree } or { error }; also refuses what only reads badly
//   evaluate(tree, env)          -> { v, t }; throws EvalError
//   envOf(rt, locals, fn)        the names an expression can use at one place of a sketch
//   show(result)                 -> { type, value } as the Variables list prints them
//   passes(rt, cond, locals, fn) does the breakpoint with this condition stop now?

(function (PG) {
'use strict';

// kind: 'scope' = a name that does not exist where the sketch stands; 'value' = everything else
class EvalError extends Error {
  constructor(message, kind) { super(message); this.name = 'EvalError'; this.kind = kind || 'value'; }
}

// The types of values, as the compiler names them. The Variables list has them as the
// sketch would write them, the fields of a struct as the compiler does: both are read here.
const KINDS = {
  bool: 'bool', char: 'char', int8_t: 'i8', uint8_t: 'u8', int16_t: 'i16', uint16_t: 'u16', int: 'i32',
  'unsigned long': 'u32', 'long long': 'i64', 'unsigned long long': 'u64', float: 'float', double: 'float', String: 'String',
  i8: 'i8', u8: 'u8', i16: 'i16', u16: 'u16', i32: 'i32', u32: 'u32', i64: 'i64', u64: 'u64',
};
const LABELS = { bool: 'bool', char: 'char', i8: 'int8_t', u8: 'uint8_t', i16: 'int16_t', u16: 'uint16_t', i32: 'int', u32: 'unsigned long', i64: 'long long', u64: 'unsigned long long', float: 'float', String: 'String' };
const INTS = new Set(['bool', 'char', 'i8', 'u8', 'i16', 'u16', 'i32', 'u32', 'i64', 'u64']);

const isList = (v) => v !== null && typeof v === 'object' && 'length' in v;
const isStruct = (v) => v !== null && typeof v === 'object' && !!v.$type;

// What a JavaScript value is when its type was not written down (auto, a handle, a field).
function kindOf(v) {
  if (typeof v === 'boolean') return 'bool';
  if (typeof v === 'number') return Number.isInteger(v) ? (v > 2147483647 ? (v > 4294967295 ? 'i64' : 'u32') : 'i32') : 'float';
  if (typeof v === 'string') return 'String';
  return 'obj';
}

// A value with its type. label: the type as the Variables list has it ("int", "float[]").
function val(v, label) {
  if (v === undefined) throw new EvalError('has no value yet');
  if (isList(v) && typeof v !== 'string') return { v, t: 'list', of: label && label.endsWith('[]') ? label.slice(0, -2) : elemLabel(v) };
  const k = KINDS[label];
  if (k && typeof v !== 'object') return { v: typeof v === 'boolean' && k !== 'bool' ? (v ? 1 : 0) : v, t: k };
  return { v, t: kindOf(v) };
}

function elemLabel(list) {
  if (list instanceof PG.runtime.CStr) return 'char';
  if (list instanceof Uint8Array) return 'uint8_t';
  if (list instanceof Int8Array) return 'int8_t';
  if (list instanceof Uint16Array) return 'uint16_t';
  if (list instanceof Int16Array) return 'int16_t';
  if (list instanceof Uint32Array) return 'unsigned long';
  if (list instanceof Int32Array) return 'int';
  if (list instanceof Float32Array || list instanceof Float64Array) return 'float';
  return 'auto';
}

const num = (x) => (x.t === 'bool' ? (x.v ? 1 : 0) : x.v);
const isNum = (x) => INTS.has(x.t) || x.t === 'float';
const text = (x) => (x.t === 'String' ? x.v : x.t === 'list' ? PG.runtime.cstr(x.v) : x.t === 'char' ? String.fromCharCode(x.v) : x.t === 'bool' ? (x.v ? '1' : '0') : String(x.v));
const truth = (x) => (x.t === 'String' ? x.v.length > 0 : x.t === 'list' ? true : x.t === 'obj' ? x.v !== null : !!x.v);

// the type two numbers have together, as in the compiler: float wins, then the wide and
// the unsigned ones; everything smaller than an int counts as an int
function arith(a, b) {
  if (a.t === 'float' || b.t === 'float') return 'float';
  if (a.t === 'u64' || b.t === 'u64') return 'u64';
  if (a.t === 'i64' || b.t === 'i64') return 'i64';
  if (a.t === 'u32' || b.t === 'u32') return 'u32';
  return 'i32';
}

function needNum(x, op) {
  if (!isNum(x)) throw new EvalError(`${op} needs numbers, and one side is ${x.t === 'String' ? 'a text' : x.t === 'list' ? 'an array' : 'not a number'}`);
  return num(x);
}

// The functions an expression may call: they read and change nothing.
const CALLS = {
  millis: (rt) => ({ v: Math.floor(rt.t / 1000) >>> 0, t: 'u32' }),
  micros: (rt) => ({ v: Math.floor(rt.t) >>> 0, t: 'u32' }),
  digitalRead: (rt, a) => {
    const n = needNum(a[0], 'digitalRead()');
    if (!rt.pins[n]) throw new EvalError(`GPIO${n} is not a pin of this board`);
    return { v: rt.level(n), t: 'i32' };
  },
  abs: (rt, a) => { const x = needNum(a[0], 'abs()'); return { v: Math.abs(x), t: a[0].t === 'float' ? 'float' : 'i32' }; },
  min: (rt, a) => { const x = needNum(a[0], 'min()'), y = needNum(a[1], 'min()'); return { v: Math.min(x, y), t: arith(a[0], a[1]) }; },
  max: (rt, a) => { const x = needNum(a[0], 'max()'), y = needNum(a[1], 'max()'); return { v: Math.max(x, y), t: arith(a[0], a[1]) }; },
  isnan: (rt, a) => ({ v: Number.isNaN(needNum(a[0], 'isnan()')), t: 'bool' }),
  strlen: (rt, a) => ({ v: text(a[0]).length, t: 'i32' }),
  strcmp: (rt, a) => { const x = text(a[0]), y = text(a[1]); return { v: x < y ? -1 : x > y ? 1 : 0, t: 'i32' }; },
};
const ARGS = { millis: 0, micros: 0, digitalRead: 1, abs: 1, min: 2, max: 2, isnan: 1, strlen: 1, strcmp: 2 };
// and the functions of a String that only look at it
const TEXT_CALLS = { length: 0, isEmpty: 0, charAt: 1, indexOf: 1, lastIndexOf: 1, startsWith: 1, endsWith: 1, equals: 1, equalsIgnoreCase: 1, toInt: 0, toFloat: 0, substring: 2 };
const TEXT_RET = { length: 'i32', isEmpty: 'bool', charAt: 'char', indexOf: 'i32', lastIndexOf: 'i32', startsWith: 'bool', endsWith: 'bool', equals: 'bool', equalsIgnoreCase: 'bool', toInt: 'i32', toFloat: 'float', substring: 'String' };

// What is refused before anything runs: an expression of the debugger only reads.
function refuse(node) {
  if (!node || typeof node !== 'object') return null;
  switch (node.kind) {
    case 'Assign':
      return node.op === '=' ? 'A single = would change the variable. To compare two values write ==.' : `${node.op} would change the variable. An expression here only reads values.`;
    case 'Update': return `${node.op} would change the variable. An expression here only reads values.`;
    case 'Lambda': case 'InitList': return 'Only values, names and operators can stand here.';
    case 'Sizeof': return 'sizeof is not available here.';
    case 'Call': {
      const c = node.callee;
      if (c.kind === 'Id') {
        if (!(c.name in CALLS)) return `${c.name}() cannot be called here: a function of the sketch could change what the sketch does. These can: ${Object.keys(CALLS).join('(), ')}().`;
        if (node.args.length !== ARGS[c.name]) return `${c.name}() takes ${ARGS[c.name]} argument${ARGS[c.name] === 1 ? '' : 's'} here.`;
      } else if (c.kind === 'Member') {
        if (!(c.name in TEXT_CALLS)) return `.${c.name}() cannot be called here. Of a String these can: ${Object.keys(TEXT_CALLS).join('(), ')}().`;
        const want = TEXT_CALLS[c.name];
        if (c.name === 'substring' ? node.args.length < 1 || node.args.length > 2 : node.args.length !== want) return `.${c.name}() takes ${c.name === 'substring' ? 'one or two arguments' : want === 1 ? 'one argument' : 'no arguments'}.`;
      } else return 'Only named functions can be called.';
      break;
    }
    default:
  }
  for (const key of Object.keys(node)) {
    if (key === 'tok' || key === 'type') continue;
    const x = node[key];
    if (Array.isArray(x)) { for (const y of x) { const r = refuse(y); if (r) return r; } }
    else if (x && typeof x === 'object' && x.kind) { const r = refuse(x); if (r) return r; }
  }
  return null;
}

// text -> { tree } or { error }. macros: the #define names of the running sketch, if any.
function parse(source, macros) {
  const src = String(source || '').trim();
  if (!src) return { error: 'There is nothing to work out here.' };
  let tree;
  try { tree = PG.compiler.parseExpression(src, macros); } catch (e) {
    let m = e && e.name === 'CompileError' ? e.message : 'This cannot be read as an expression';
    if (/^Unexpected the end of the expression/.test(m)) m = 'The expression is not complete: something is missing at its end';
    return { error: /[.!?]$/.test(m) ? m : m + '.' };
  }
  const no = refuse(tree);
  return no ? { error: no } : { tree };
}

function cast(x, type) {
  if (typeof type !== 'string') return x;
  if (type === 'String') return { v: text(x), t: 'String' };
  if (x.t === 'obj' && PG.runtime.isBox(x.v)) x = val(x.v.v);          // (int) pointer: what was handed over
  if (x.t === 'String') {
    const n = parseFloat(x.v);
    x = { v: Number.isNaN(n) ? 0 : n, t: 'float' };
  }
  if (!isNum(x)) return x;
  const n = num(x);
  switch (type) {
    case 'float': return { v: n, t: 'float' };
    case 'bool': return { v: !!n, t: 'bool' };
    case 'i32': return { v: n | 0, t: 'i32' };
    case 'u32': return { v: n >>> 0, t: 'u32' };
    case 'u8': return { v: n & 255, t: 'u8' };
    case 'char': return { v: n & 255, t: 'char' };
    case 'i8': return { v: n << 24 >> 24, t: 'i8' };
    case 'u16': return { v: n & 65535, t: 'u16' };
    case 'i16': return { v: n << 16 >> 16, t: 'i16' };
    case 'i64': case 'u64': return { v: Math.trunc(n), t: type };
    default: return x;
  }
}

function binary(op, a, b) {
  if (op === '+' && (a.t === 'String' || b.t === 'String')) return { v: text(a) + text(b), t: 'String' };
  if (op === '==' || op === '!=' || op === '<' || op === '>' || op === '<=' || op === '>=') {
    let x, y;
    // text against text, and a char array against text, compare what they say
    if ((a.t === 'String' || a.t === 'list') && (b.t === 'String' || b.t === 'list') && (a.t === 'String' || b.t === 'String')) { x = text(a); y = text(b); }
    else if (isNum(a) && isNum(b)) { x = num(a); y = num(b); }
    else if ((op === '==' || op === '!=') && (a.t === 'obj' || b.t === 'obj') && (a.t === 'obj' || num(a) === 0) && (b.t === 'obj' || num(b) === 0)) {
      // a handle or a pointer against another, or against NULL
      x = a.t === 'obj' ? a.v : null; y = b.t === 'obj' ? b.v : null;
    } else throw new EvalError(`${op} cannot compare ${a.t === 'String' ? 'a text' : a.t === 'list' ? 'an array' : a.t === 'obj' ? 'this value' : 'a number'} with ${b.t === 'String' ? 'a text' : b.t === 'list' ? 'an array' : b.t === 'obj' ? 'this value' : 'a number'}`);
    const r = op === '==' ? x === y : op === '!=' ? x !== y : op === '<' ? x < y : op === '>' ? x > y : op === '<=' ? x <= y : x >= y;
    return { v: r, t: 'bool' };
  }
  const x = needNum(a, op), y = needNum(b, op);
  const t = arith(a, b);
  const int = t !== 'float';
  switch (op) {
    case '+': return { v: t === 'u32' ? (x + y) >>> 0 : x + y, t };
    case '-': return { v: t === 'u32' ? (x - y) >>> 0 : x - y, t };
    case '*': return { v: t === 'u32' ? Math.imul(x, y) >>> 0 : x * y, t };
    case '/':
      if (int && y === 0) throw new EvalError('it divides by zero');
      return { v: int ? Math.trunc(x / y) : x / y, t };
    case '%':
      if (!int) throw new EvalError('% only works on whole numbers');
      if (y === 0) throw new EvalError('it divides by zero');
      return { v: x % y, t };
    case '&': case '|': case '^': {
      if (!int) throw new EvalError(`${op} only works on whole numbers`);
      const r = op === '&' ? x & y : op === '|' ? x | y : x ^ y;
      if (a.t === 'bool' && b.t === 'bool') return { v: !!r, t: 'bool' };
      return t === 'u32' ? { v: r >>> 0, t: 'u32' } : { v: r, t: 'i32' };
    }
    case '<<':
      if (!int) throw new EvalError('<< only works on whole numbers');
      return a.t === 'u32' ? { v: (x << y) >>> 0, t: 'u32' } : { v: x << y, t: 'i32' };
    case '>>':
      if (!int) throw new EvalError('>> only works on whole numbers');
      return a.t === 'u32' ? { v: x >>> y, t: 'u32' } : { v: x >> y, t: 'i32' };
    default: throw new EvalError(`the operator ${op} is not available here`);
  }
}

function field(obj, name) {
  let o = obj;
  if (o.t === 'obj' && PG.runtime.isBox(o.v)) o = val(o.v.v);           // pointer->field
  if (o.t === 'list' && o.v.length && isStruct(o.v[0])) o = val(o.v[0]); // a pointer at the first of an array
  if (!isStruct(o.v)) throw new EvalError(`.${name} is asked of something that is not a struct`);
  const f = o.v.$type.fields.find((x) => x.name === name);
  if (!f) throw new EvalError(`the struct has no field called ${name}. It has: ${o.v.$type.fields.map((x) => x.name).join(', ')}`);
  return val(o.v[name], (LABELS[f.kind] || f.kind || 'auto') + (f.dims ? '[]'.repeat(f.dims.length) : ''));
}

function evaluate(node, env) {
  switch (node.kind) {
    case 'Num': return { v: node.v, t: node.isFloat ? 'float' : kindOf(node.v) };
    case 'Chr': return { v: node.v, t: 'char' };
    case 'Str': return { v: node.v, t: 'String' };
    case 'Bool': return { v: node.v, t: 'bool' };
    case 'Paren': return evaluate(node.expr, env);
    case 'Comma': { let r; for (const e of node.exprs) r = evaluate(e, env); return r; }
    case 'Id': {
      const row = env.find(node.name);
      if (!row) throw new EvalError(`there is no variable called ${node.name} here`, 'scope');
      let v;
      try { v = row[1](); } catch (_) { throw new EvalError(`${node.name} has no value yet`, 'scope'); }
      if (v === undefined) throw new EvalError(`${node.name} has no value yet`, 'scope');
      return val(v, row[2]);
    }
    case 'Unary': {
      const x = evaluate(node.arg, env);
      if (node.op === '!') return { v: !truth(x), t: 'bool' };
      const n = needNum(x, node.op);
      if (node.op === '~') {
        if (x.t === 'float') throw new EvalError('~ only works on whole numbers');
        return { v: ~n, t: 'i32' };
      }
      if (node.op === '-') return x.t === 'u32' ? { v: (-n) >>> 0, t: 'u32' } : { v: -n, t: x.t === 'bool' || x.t === 'char' ? 'i32' : x.t };
      return { v: n, t: x.t === 'bool' ? 'i32' : x.t };
    }
    case 'Binary': {
      if (node.op === '&&') return { v: truth(evaluate(node.left, env)) && truth(evaluate(node.right, env)), t: 'bool' };
      if (node.op === '||') return { v: truth(evaluate(node.left, env)) || truth(evaluate(node.right, env)), t: 'bool' };
      return binary(node.op, evaluate(node.left, env), evaluate(node.right, env));
    }
    case 'Cond': return truth(evaluate(node.test, env)) ? evaluate(node.a, env) : evaluate(node.b, env);
    case 'Cast': return cast(evaluate(node.arg, env), node.type);
    case 'Deref': {
      const x = evaluate(node.arg, env);
      if (x.t === 'obj' && PG.runtime.isBox(x.v)) return val(x.v.v);
      if (x.t === 'list') {
        if (!x.v.length) throw new EvalError('the pointer points at nothing');
        return val(x.v[0], x.of);
      }
      if (isStruct(x.v)) return x;
      throw new EvalError('* is put in front of something that is not a pointer');
    }
    case 'Index': {
      const o = evaluate(node.obj, env);
      const i = needNum(evaluate(node.index, env), '[ ]');
      if (o.t === 'String') return { v: i >= 0 && i < o.v.length ? o.v.charCodeAt(i) : 0, t: 'char' };
      if (o.t !== 'list') throw new EvalError('[ ] is put behind something that is not an array');
      if (!Number.isInteger(i) || i < 0 || i >= o.v.length) throw new EvalError(`the index ${i} is outside the array, which has ${o.v.length} element${o.v.length === 1 ? '' : 's'}`);
      return val(o.v[i], o.of);
    }
    case 'Member': return field(evaluate(node.obj, env), node.name);
    case 'Call': {
      const c = node.callee;
      if (c.kind === 'Id') return CALLS[c.name](env.rt, node.args.map((a) => evaluate(a, env)));
      const o = evaluate(c.obj, env);
      if (o.t !== 'String' && !(o.t === 'list' && o.of === 'char')) throw new EvalError(`.${c.name}() is asked of something that is not a String`);
      const args = node.args.map((a) => { const x = evaluate(a, env); return x.t === 'String' || x.t === 'list' ? text(x) : num(x); });
      const r = env.rt.S[c.name](text(o), ...args);
      return { v: r, t: TEXT_RET[c.name] };
    }
    default: throw new EvalError('this cannot be worked out here');
  }
}

// "count (motor.cpp)" and "n (static in loop)" -> the plain name, and where it belongs
function plain(name) {
  const m = /^(\w+) \((?:static in (\w+))?(?:, )?(.*)\)$/.exec(name);
  return m ? { name: m[1], fn: m[2] || null } : { name, fn: null };
}

// The names of one board's sketch that do not depend on where it stands: its global
// variables and its constants. The functions that read them stay good for the whole run.
function globalsOf(rt) {
  if (rt.dbgNames) return rt.dbgNames;
  const names = new Map();       // name -> [{ row, fn }]
  const add = (rows, isConst) => {
    for (const row of rows) {
      const p = plain(row[0]);
      if (!names.has(p.name)) names.set(p.name, []);
      names.get(p.name).push({ row, fn: p.fn, isConst });
    }
  };
  // a board that has not started its sketch yet has no names: nothing is kept until it has
  if (!rt.vars) return names;
  try { add(rt.vars(), false); } catch (_) { return names; }
  try { if (rt.consts) add(rt.consts(), true); } catch (_) { return names; }
  rt.dbgNames = names;
  return names;
}

// What an expression can name: the local variables at the statement where the sketch
// stands (locals: the rows the compiler hands to rt.brk, or null while it runs), the
// static variables of that function, the globals, the constants of the sketch, and the
// constants of the core and of the board.
function envOf(rt, locals, fn) {
  let rows = null;
  const api = PG.api;
  return {
    rt,
    find(name) {
      if (locals) {
        if (!rows) { try { rows = locals(); } catch (_) { rows = []; } }
        for (let i = rows.length - 1; i >= 0; i--) if (rows[i][0] === name) return rows[i];
      }
      const g = globalsOf(rt).get(name);
      if (g) {
        const own = g.find((x) => x.fn && x.fn === fn) || g.find((x) => !x.fn);
        if (own) return own.row;
      }
      if (Object.prototype.hasOwnProperty.call(api.CONSTS, name)) return [name, () => api.CONSTS[name], 'int'];
      if (Object.prototype.hasOwnProperty.call(api.FLOAT_CONSTS, name)) return [name, () => api.FLOAT_CONSTS[name], 'float'];
      const pins = rt.board && rt.board.consts;
      if (pins && Object.prototype.hasOwnProperty.call(pins, name)) return [name, () => pins[name], 'int'];
      return null;
    },
  };
}

// A result as the Variables list prints it.
function show(r) {
  const D = PG.runtime.describeValue;
  if (r.t === 'list') return { type: (r.of && r.of !== 'auto' ? r.of : '') + '[]', value: D(r.v, (r.of || 'auto') + '[]') };
  if (r.t === 'obj') return { type: isStruct(r.v) ? 'struct' : '', value: PG.runtime.isBox(r.v) ? 'pointer' : D(r.v, 'auto') };
  return { type: LABELS[r.t] || '', value: D(r.v, LABELS[r.t] || 'auto') };
}

// The watch list of a board: [{ text, tree | error }] -> [{ text, type, value, state }]
// state: 'ok', 'scope' (a name that is not there where the sketch stands) or 'error'.
function watch(rt, list, locals, fn) {
  const env = envOf(rt, locals, fn);
  return list.map((w) => {
    if (!w.tree) return { text: w.text, type: '', value: w.error, state: 'error' };
    try {
      const s = show(evaluate(w.tree, env));
      return { text: w.text, type: s.type, value: s.value, state: 'ok' };
    } catch (e) {
      if (e instanceof EvalError && e.kind === 'scope') return { text: w.text, type: '', value: 'not in scope here', state: 'scope' };
      return { text: w.text, type: '', value: e instanceof EvalError ? e.message : 'cannot be worked out', state: 'error' };
    }
  });
}

// Does a breakpoint stop now? cond: { text, tree, error, hits } as sim.placeBreaks() made
// it. A condition that cannot be worked out stops the sketch, and says why: a breakpoint
// that never stops for a reason nobody sees is the worse surprise.
//   -> false, or true, or a text: stop, and this is what went wrong
function passes(rt, cond, locals, fn, place) {
  let note = null;
  if (cond.error) note = cond.error;
  else if (cond.tree) {
    try {
      if (!truth(evaluate(cond.tree, envOf(rt, locals, fn)))) return false;
    } catch (e) {
      note = e instanceof EvalError ? e.message : 'it cannot be worked out';
    }
  }
  if (note) return note;
  if (cond.hits > 1) {
    if (!rt.bpHits) rt.bpHits = new Map();
    const n = (rt.bpHits.get(place) || 0) + 1;
    rt.bpHits.set(place, n);
    if (n < cond.hits) return false;
  }
  return true;
}

PG.debug = { EvalError, parse, evaluate, envOf, show, watch, passes, truth };
})(globalThis.PG = globalThis.PG || {});

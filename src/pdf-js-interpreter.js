/* PDFReader - bounded, allowlisted JavaScript interpreter for PDF AcroForm
 * scripts (owner: David).
 *
 * This module is intentionally self-contained and host-free: it parses a
 * small JavaScript subset with its own tokenizer/parser and evaluates the AST
 * with its own tree-walking interpreter. It never calls eval, Function, or any
 * dynamic code generator, and it exposes no host objects (no window/document/
 * fetch/XHR/DOM/storage) to scripts. Only whitelisted built-ins and the
 * Acrobat-style helper functions below are reachable.
 *
 * It is imported by src/pdf-js-worker.js (a dedicated Web Worker) and can also
 * be imported directly for Node-based unit checks.
 */

export const JS_LIMITS = Object.freeze({
  MAX_SCRIPT_CHARS: 65536,
  MAX_TOTAL_DOC_SCRIPT_CHARS: 262144,
  MAX_DOC_SCRIPTS: 64,
  MAX_STEPS: 100000,
  MAX_CALL_DEPTH: 64,
  MAX_STRING_LENGTH: 100000,
  MAX_ARRAY_LENGTH: 1000,
  MAX_ALERTS_PER_ACTION: 20,
  MAX_AST_NODES: 20000,
  MAX_PARSE_DEPTH: 100,
  WALL_TIMEOUT_MS: 1000,
});

export class JsError extends Error {
  constructor(message, kind) {
    super(message);
    this.name = 'JsError';
    this.kind = kind || 'runtime';
  }
}

const unsupported = (message) => new JsError(message, 'unsupported');
const syntaxError = (message) => new JsError(message, 'syntax');
const limitError = (message) => new JsError(message, 'limit');
const runtimeError = (message) => new JsError(message, 'runtime');

/* ======================================================================== */
/* Tokenizer                                                                */
/* ======================================================================== */

const KEYWORDS = new Set([
  'var', 'let', 'const', 'function', 'return', 'if', 'else', 'for', 'while', 'do',
  'break', 'continue', 'true', 'false', 'null', 'typeof', 'new', 'this', 'in',
  'instanceof', 'delete', 'void', 'switch', 'case', 'default', 'try', 'catch',
  'finally', 'throw', 'with', 'class', 'import', 'export', 'async', 'await',
  'yield', 'debugger', 'enum', 'super', 'extends',
]);

const UNSUPPORTED_KEYWORDS = new Set([
  'switch', 'case', 'default', 'try', 'catch', 'finally', 'with', 'class',
  'import', 'export', 'async', 'await', 'yield', 'debugger', 'enum', 'super',
  'extends', 'in', 'instanceof', 'delete', 'void',
]);

const PUNCT3 = ['>>>', '**=', '<<=', '>>=', '&&=', '||=', '??=', '...'];
const STRICT_EQUALITY = new Set(['===', '!==']);
const PUNCT2 = ['==', '!=', '<=', '>=', '&&', '||', '++', '--', '+=', '-=', '*=', '/=', '%=', '=>', '**', '<<', '>>', '??', '?.', '&=', '|=', '^='];
const SINGLE_PUNCT = new Set('+-*/%<>=!&|?:;,()[]{}.');

function isDigit(ch) {
  return ch >= '0' && ch <= '9';
}
function isIdentStart(ch) {
  return (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || ch === '_' || ch === '$';
}
function isIdentPart(ch) {
  return isIdentStart(ch) || isDigit(ch);
}

function scanString(src, start) {
  const quote = src[start];
  let i = start + 1;
  let out = '';
  while (i < src.length) {
    const ch = src[i];
    if (ch === quote) return { value: out, end: i + 1 };
    if (ch === '\n' || ch === '\r') throw syntaxError('Unterminated string literal.');
    if (ch === '\\') {
      i += 1;
      if (i >= src.length) throw syntaxError('Unterminated string escape.');
      const esc = src[i];
      if (esc === 'n') { out += '\n'; i += 1; }
      else if (esc === 'r') { out += '\r'; i += 1; }
      else if (esc === 't') { out += '\t'; i += 1; }
      else if (esc === 'b') { out += '\b'; i += 1; }
      else if (esc === 'f') { out += '\f'; i += 1; }
      else if (esc === 'v') { out += '\v'; i += 1; }
      else if (esc === '0' && !isDigit(src[i + 1] || '')) { out += '\0'; i += 1; }
      else if (esc === 'x') {
        const hex = src.slice(i + 1, i + 3);
        if (!/^[0-9a-fA-F]{2}$/.test(hex)) throw syntaxError('Invalid hex escape in string.');
        out += String.fromCharCode(parseInt(hex, 16));
        i += 3;
      } else if (esc === 'u') {
        if (src[i + 1] === '{') {
          const close = src.indexOf('}', i + 2);
          if (close < 0) throw syntaxError('Invalid unicode escape in string.');
          const hex = src.slice(i + 2, close);
          if (!/^[0-9a-fA-F]{1,6}$/.test(hex)) throw syntaxError('Invalid unicode escape in string.');
          out += String.fromCodePoint(parseInt(hex, 16));
          i = close + 1;
        } else {
          const hex = src.slice(i + 1, i + 5);
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) throw syntaxError('Invalid unicode escape in string.');
          out += String.fromCharCode(parseInt(hex, 16));
          i += 5;
        }
      } else if (esc === '\n') { i += 1; }
      else if (esc === '\r') { i += src[i + 1] === '\n' ? 2 : 1; }
      else { out += esc; i += 1; }
    } else {
      out += ch;
      i += 1;
    }
  }
  throw syntaxError('Unterminated string literal.');
}

function scanRegex(src, start) {
  let i = start + 1;
  let inClass = false;
  let pattern = '';
  while (i < src.length) {
    const ch = src[i];
    if (ch === '\n' || ch === '\r') throw syntaxError('Unterminated regular expression literal.');
    if (ch === '\\') {
      if (i + 1 >= src.length) throw syntaxError('Unterminated regular expression literal.');
      pattern += ch + src[i + 1];
      i += 2;
      continue;
    }
    if (ch === '[') inClass = true;
    else if (ch === ']') inClass = false;
    else if (ch === '/' && !inClass) {
      const flagsStart = i + 1;
      let j = flagsStart;
      while (j < src.length && /[a-zA-Z]/.test(src[j])) j += 1;
      const flags = src.slice(flagsStart, j);
      if (/[^imsu]/.test(flags)) {
        throw unsupported(`Regular expression flags "${flags}" are not supported.`);
      }
      if (/[a-z].*[a-z]/i.test(flags) && new Set(flags.split('')).size !== flags.length) {
        throw syntaxError('Duplicate regular expression flag.');
      }
      let compiled;
      try {
        compiled = new RegExp(pattern, flags);
      } catch (error) {
        throw syntaxError(`Invalid regular expression literal: ${error.message}`);
      }
      return { value: { source: pattern, flags, regex: compiled }, end: j };
    }
    pattern += ch;
    i += 1;
  }
  throw syntaxError('Unterminated regular expression literal.');
}

function tokenize(src) {
  const tokens = [];
  let i = 0;
  let lastCat = 'start'; // 'start' | 'op' | 'value' (value means division follows, not regex)

  const push = (type, value, start) => {
    tokens.push({ type, value, start });
    if (type === 'ident' || type === 'num' || type === 'str' || type === 'regex') lastCat = 'value';
    else if (type === 'kw' && (value === 'true' || value === 'false' || value === 'null')) lastCat = 'value';
    else if (type === 'punc' && (value === ')' || value === ']' || value === '}' || value === '++' || value === '--')) lastCat = 'value';
    else lastCat = 'op';
  };

  while (i < src.length) {
    const ch = src[i];
    if (ch === '\ufeff' || ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n' || ch === '\v' || ch === '\f' || ch === '\u00a0') {
      i += 1;
      continue;
    }
    if (ch === '/' && src[i + 1] === '/') {
      i += 2;
      while (i < src.length && src[i] !== '\n' && src[i] !== '\r') i += 1;
      continue;
    }
    if (ch === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2);
      if (end < 0) throw syntaxError('Unterminated block comment.');
      i = end + 2;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const res = scanString(src, i);
      push('str', res.value, i);
      i = res.end;
      continue;
    }
    if (ch === '`') throw unsupported('Template literals are not supported.');
    if (ch === '/' && lastCat !== 'value') {
      const res = scanRegex(src, i);
      push('regex', res.value, i);
      i = res.end;
      continue;
    }
    if (isDigit(ch) || (ch === '.' && isDigit(src[i + 1] || ''))) {
      const start = i;
      if (ch === '0' && (src[i + 1] === 'x' || src[i + 1] === 'X')) {
        i += 2;
        const hexStart = i;
        while (i < src.length && /[0-9a-fA-F]/.test(src[i])) i += 1;
        if (i === hexStart) throw syntaxError('Invalid hexadecimal number.');
        const num = parseInt(src.slice(hexStart, i), 16);
        push('num', num, start);
        continue;
      }
      while (i < src.length && isDigit(src[i])) i += 1;
      if (src[i] === '.' && isDigit(src[i + 1] || '')) {
        i += 1;
        while (i < src.length && isDigit(src[i])) i += 1;
      } else if (src[i] === '.' && !isIdentStart(src[i + 1] || '')) {
        i += 1;
      }
      if (src[i] === 'e' || src[i] === 'E') {
        let j = i + 1;
        if (src[j] === '+' || src[j] === '-') j += 1;
        if (!isDigit(src[j] || '')) throw syntaxError('Invalid exponent in number.');
        i = j;
        while (i < src.length && isDigit(src[i])) i += 1;
      }
      const raw = src.slice(start, i);
      const num = Number(raw);
      if (Number.isNaN(num)) throw syntaxError(`Invalid number literal "${raw}".`);
      push('num', num, start);
      continue;
    }
    if (isIdentStart(ch)) {
      const start = i;
      i += 1;
      while (i < src.length && isIdentPart(src[i])) i += 1;
      const word = src.slice(start, i);
      if (KEYWORDS.has(word)) {
        if (UNSUPPORTED_KEYWORDS.has(word)) {
          throw unsupported(`The JavaScript keyword "${word}" is not supported.`);
        }
        push('kw', word, start);
      } else {
        push('ident', word, start);
      }
      continue;
    }
    const rest3 = src.slice(i, i + 3);
    if (STRICT_EQUALITY.has(rest3)) {
      push('punc', rest3, i);
      i += 3;
      continue;
    }
    if (PUNCT3.includes(rest3)) throw unsupported(`The JavaScript operator "${rest3}" is not supported.`);
    const rest2 = src.slice(i, i + 2);
    if (PUNCT2.includes(rest2)) {
      if (rest2 === '=>' || rest2 === '**' || rest2 === '<<' || rest2 === '>>' || rest2 === '??' || rest2 === '?.' || rest2 === '&=' || rest2 === '|=' || rest2 === '^=') {
        throw unsupported(`The JavaScript operator "${rest2}" is not supported.`);
      }
      push('punc', rest2, i);
      i += 2;
      continue;
    }
    if (SINGLE_PUNCT.has(ch)) {
      push('punc', ch, i);
      i += 1;
      continue;
    }
    throw syntaxError(`Unexpected character "${ch}" at position ${i}.`);
  }
  tokens.push({ type: 'eof', value: '', start: src.length });
  return tokens;
}

/* ======================================================================== */
/* Parser                                                                   */
/* ======================================================================== */

class Parser {
  constructor(tokens) {
    this.tokens = tokens;
    this.pos = 0;
    this.depth = 0;
    this.nodes = 0;
  }

  peek(offset = 0) {
    return this.tokens[this.pos + offset] || this.tokens[this.tokens.length - 1];
  }

  next() {
    return this.tokens[this.pos++];
  }

  isPunc(value, offset = 0) {
    const t = this.peek(offset);
    return t.type === 'punc' && t.value === value;
  }

  isKw(value, offset = 0) {
    const t = this.peek(offset);
    return t.type === 'kw' && t.value === value;
  }

  eatPunc(value) {
    if (this.isPunc(value)) {
      this.pos += 1;
      return true;
    }
    return false;
  }

  expectPunc(value) {
    if (!this.eatPunc(value)) {
      const t = this.peek();
      throw syntaxError(`Expected "${value}" but found ${this.describeToken(t)}.`);
    }
  }

  expectIdent() {
    const t = this.peek();
    if (t.type !== 'ident') {
      throw syntaxError(`Expected an identifier but found ${this.describeToken(t)}.`);
    }
    this.pos += 1;
    return t.value;
  }

  describeToken(t) {
    if (t.type === 'eof') return 'end of script';
    return `"${String(t.value)}"`;
  }

  node(node) {
    this.nodes += 1;
    if (this.nodes > JS_LIMITS.MAX_AST_NODES) {
      throw limitError(`Script syntax tree exceeds the ${JS_LIMITS.MAX_AST_NODES}-node limit.`);
    }
    return node;
  }

  enter() {
    this.depth += 1;
    if (this.depth > JS_LIMITS.MAX_PARSE_DEPTH) {
      throw limitError(`Script nesting exceeds the ${JS_LIMITS.MAX_PARSE_DEPTH}-level limit.`);
    }
  }

  leave() {
    this.depth -= 1;
  }

  parseProgram() {
    const body = [];
    while (this.peek().type !== 'eof') {
      body.push(this.parseStatement());
    }
    return this.node({ type: 'Program', body });
  }

  parseStatement() {
    const t = this.peek();
    if (t.type === 'punc' && t.value === ';') {
      this.pos += 1;
      return this.node({ type: 'Empty' });
    }
    if (t.type === 'punc' && t.value === '{') return this.parseBlock();
    if (t.type === 'kw') {
      if (t.value === 'function') return this.parseFunctionDecl();
      if (t.value === 'var' || t.value === 'let' || t.value === 'const') return this.parseVarDecl(true);
      if (t.value === 'if') return this.parseIf();
      if (t.value === 'while') return this.parseWhile();
      if (t.value === 'do') return this.parseDoWhile();
      if (t.value === 'for') return this.parseFor();
      if (t.value === 'return') return this.parseReturn();
      if (t.value === 'break') {
        this.pos += 1;
        this.eatPunc(';');
        return this.node({ type: 'Break' });
      }
      if (t.value === 'continue') {
        this.pos += 1;
        this.eatPunc(';');
        return this.node({ type: 'Continue' });
      }
      if (t.value === 'throw') {
        this.pos += 1;
        const argument = this.parseExpression();
        this.eatPunc(';');
        return this.node({ type: 'Throw', argument });
      }
    }
    const expression = this.parseExpression();
    this.eatPunc(';');
    return this.node({ type: 'ExpressionStatement', expression });
  }

  parseBlock() {
    this.expectPunc('{');
    const body = [];
    while (!this.isPunc('}')) {
      if (this.peek().type === 'eof') throw syntaxError('Expected "}" before end of script.');
      body.push(this.parseStatement());
    }
    this.expectPunc('}');
    return this.node({ type: 'Block', body });
  }

  parseFunctionDecl() {
    this.pos += 1; // function
    const name = this.expectIdent();
    this.expectPunc('(');
    const params = [];
    if (!this.isPunc(')')) {
      for (;;) {
        const p = this.peek();
        if (p.type !== 'ident') {
          throw unsupported('Only simple identifier function parameters are supported.');
        }
        params.push(this.expectIdent());
        if (this.eatPunc(',')) {
          if (this.isPunc(')')) throw syntaxError('Trailing comma in parameter list.');
          continue;
        }
        break;
      }
    }
    this.expectPunc(')');
    const body = this.parseBlock();
    return this.node({ type: 'FunctionDecl', name, params, body: body.body });
  }

  parseVarDecl(withSemicolon) {
    this.pos += 1; // var/let/const
    const decls = [];
    for (;;) {
      const p = this.peek();
      if (p.type !== 'ident') {
        throw unsupported('Destructuring or non-identifier variable declarations are not supported.');
      }
      const name = this.expectIdent();
      let init = null;
      if (this.eatPunc('=')) {
        init = this.parseAssignment();
      }
      decls.push({ name, init });
      if (this.eatPunc(',')) continue;
      break;
    }
    if (withSemicolon) this.eatPunc(';');
    return this.node({ type: 'VarDecl', decls });
  }

  parseIf() {
    this.pos += 1;
    this.expectPunc('(');
    const test = this.parseExpression();
    this.expectPunc(')');
    const consequent = this.parseStatement();
    let alternate = null;
    if (this.isKw('else')) {
      this.pos += 1;
      alternate = this.parseStatement();
    }
    return this.node({ type: 'If', test, consequent, alternate });
  }

  parseWhile() {
    this.pos += 1;
    this.expectPunc('(');
    const test = this.parseExpression();
    this.expectPunc(')');
    const body = this.parseStatement();
    return this.node({ type: 'While', test, body });
  }

  parseDoWhile() {
    this.pos += 1;
    const body = this.parseStatement();
    if (!this.isKw('while')) throw syntaxError('Expected "while" after do body.');
    this.pos += 1;
    this.expectPunc('(');
    const test = this.parseExpression();
    this.expectPunc(')');
    this.eatPunc(';');
    return this.node({ type: 'DoWhile', body, test });
  }

  parseFor() {
    this.pos += 1;
    this.expectPunc('(');
    let init = null;
    if (!this.isPunc(';')) {
      if (this.isKw('var') || this.isKw('let') || this.isKw('const')) {
        init = this.parseVarDecl(false);
      } else {
        init = this.parseExpression();
      }
    }
    if (!this.isPunc(';')) {
      throw unsupported('Unsupported for-loop form (for-in / for-of are not supported).');
    }
    this.expectPunc(';');
    let test = null;
    if (!this.isPunc(';')) test = this.parseExpression();
    this.expectPunc(';');
    let update = null;
    if (!this.isPunc(')')) update = this.parseExpression();
    this.expectPunc(')');
    const body = this.parseStatement();
    return this.node({ type: 'For', init, test, update, body });
  }

  parseReturn() {
    this.pos += 1;
    let argument = null;
    if (!this.isPunc(';') && !this.isPunc('}') && this.peek().type !== 'eof') {
      argument = this.parseExpression();
    }
    this.eatPunc(';');
    return this.node({ type: 'Return', argument });
  }

  parseExpression() {
    return this.parseAssignment();
  }

  parseAssignment() {
    const target = this.parseConditional();
    const t = this.peek();
    if (t.type === 'punc' && (t.value === '=' || t.value === '+=' || t.value === '-=' || t.value === '*=' || t.value === '/=' || t.value === '%=')) {
      if (target.type !== 'Identifier' && target.type !== 'Member') {
        throw syntaxError('Invalid assignment target.');
      }
      this.pos += 1;
      const value = this.parseAssignment();
      return this.node({ type: 'Assign', op: t.value, target, value });
    }
    return target;
  }

  parseConditional() {
    const test = this.parseBinary(0);
    if (this.eatPunc('?')) {
      const consequent = this.parseAssignment();
      this.expectPunc(':');
      const alternate = this.parseAssignment();
      return this.node({ type: 'Conditional', test, consequent, alternate });
    }
    return test;
  }

  static get BINARY_LEVELS() {
    return [
      ['||'],
      ['&&'],
      ['==', '!=', '===', '!=='],
      ['<', '<=', '>', '>='],
      ['+', '-'],
      ['*', '/', '%'],
    ];
  }

  parseBinary(level) {
    const levels = Parser.BINARY_LEVELS;
    if (level >= levels.length) return this.parseUnary();
    let left = this.parseBinary(level + 1);
    for (;;) {
      const t = this.peek();
      if (t.type !== 'punc' || !levels[level].includes(t.value)) break;
      this.pos += 1;
      const right = this.parseBinary(level + 1);
      const op = t.value;
      if (op === '||' || op === '&&') {
        left = this.node({ type: 'Logical', op, left, right });
      } else {
        left = this.node({ type: 'Binary', op, left, right });
      }
    }
    return left;
  }

  parseUnary() {
    const t = this.peek();
    if (t.type === 'punc' && (t.value === '!' || t.value === '-' || t.value === '+')) {
      this.pos += 1;
      const argument = this.parseUnary();
      return this.node({ type: 'Unary', op: t.value, argument });
    }
    if (t.type === 'punc' && (t.value === '++' || t.value === '--')) {
      this.pos += 1;
      const argument = this.parseUnary();
      if (argument.type !== 'Identifier' && argument.type !== 'Member') {
        throw syntaxError('Invalid increment/decrement target.');
      }
      return this.node({ type: 'Update', op: t.value, prefix: true, argument });
    }
    if (t.type === 'kw' && t.value === 'typeof') {
      this.pos += 1;
      const argument = this.parseUnary();
      return this.node({ type: 'Unary', op: 'typeof', argument });
    }
    if (t.type === 'kw' && t.value === 'new') {
      this.pos += 1;
      const callee = this.parsePrimary();
      let args = [];
      if (this.eatPunc('(')) {
        args = this.parseArguments();
        this.expectPunc(')');
      }
      return this.node({ type: 'New', callee, args });
    }
    return this.parsePostfix();
  }

  parsePostfix() {
    const expr = this.parseCallMember();
    const t = this.peek();
    if (t.type === 'punc' && (t.value === '++' || t.value === '--')) {
      if (expr.type !== 'Identifier' && expr.type !== 'Member') {
        throw syntaxError('Invalid increment/decrement target.');
      }
      this.pos += 1;
      return this.node({ type: 'Update', op: t.value, prefix: false, argument: expr });
    }
    return expr;
  }

  parseCallMember() {
    let expr = this.parsePrimary();
    for (;;) {
      if (this.eatPunc('.')) {
        const prop = this.peek();
        if (prop.type !== 'ident' && prop.type !== 'kw') {
          throw syntaxError('Expected a property name after ".".');
        }
        this.pos += 1;
        expr = this.node({ type: 'Member', object: expr, property: prop.value, computed: false });
      } else if (this.eatPunc('[')) {
        const property = this.parseExpression();
        this.expectPunc(']');
        expr = this.node({ type: 'Member', object: expr, property, computed: true });
      } else if (this.eatPunc('(')) {
        const args = this.parseArguments();
        this.expectPunc(')');
        expr = this.node({ type: 'Call', callee: expr, args });
      } else {
        break;
      }
    }
    return expr;
  }

  parseArguments() {
    const args = [];
    if (this.isPunc(')')) return args;
    for (;;) {
      if (this.isPunc('...')) throw unsupported('Spread arguments are not supported.');
      args.push(this.parseAssignment());
      if (this.eatPunc(',')) {
        if (this.isPunc(')')) break;
        continue;
      }
      break;
    }
    // cap argument count
    if (args.length > 1000) throw limitError('Too many arguments in a call.');
    return args;
  }

  parsePrimary() {
    const t = this.peek();
    if (t.type === 'num') {
      this.pos += 1;
      return this.node({ type: 'Literal', value: t.value });
    }
    if (t.type === 'str') {
      this.pos += 1;
      return this.node({ type: 'Literal', value: t.value });
    }
    if (t.type === 'regex') {
      this.pos += 1;
      return this.node({ type: 'RegexLiteral', source: t.value.source, flags: t.value.flags, regex: t.value.regex });
    }
    if (t.type === 'kw' && (t.value === 'true' || t.value === 'false')) {
      this.pos += 1;
      return this.node({ type: 'Literal', value: t.value === 'true' });
    }
    if (t.type === 'kw' && t.value === 'null') {
      this.pos += 1;
      return this.node({ type: 'Literal', value: null });
    }
    if (t.type === 'kw' && t.value === 'this') {
      this.pos += 1;
      return this.node({ type: 'This' });
    }
    if (t.type === 'ident') {
      this.pos += 1;
      return this.node({ type: 'Identifier', name: t.value });
    }
    if (t.type === 'punc' && t.value === '(') {
      this.enter();
      this.pos += 1;
      const expr = this.parseExpression();
      this.expectPunc(')');
      this.leave();
      return expr;
    }
    if (t.type === 'punc' && t.value === '[') {
      this.enter();
      this.pos += 1;
      const elements = [];
      if (!this.isPunc(']')) {
        for (;;) {
          if (this.eatPunc(',')) {
            elements.push(this.node({ type: 'Literal', value: undefined }));
            if (this.isPunc(']')) break;
            continue;
          }
          elements.push(this.parseAssignment());
          if (elements.length > JS_LIMITS.MAX_ARRAY_LENGTH) {
            throw limitError(`Array literal exceeds the ${JS_LIMITS.MAX_ARRAY_LENGTH}-element limit.`);
          }
          if (this.eatPunc(',')) {
            if (this.isPunc(']')) break;
            continue;
          }
          break;
        }
      }
      this.expectPunc(']');
      this.leave();
      return this.node({ type: 'ArrayLiteral', elements });
    }
    if (t.type === 'punc' && t.value === '{') {
      throw unsupported('Object literals are not supported.');
    }
    if (t.type === 'kw' && t.value === 'function') {
      throw unsupported('Function expressions are not supported.');
    }
    throw syntaxError(`Unexpected ${this.describeToken(t)}.`);
  }
}

function parseSource(code) {
  const tokens = tokenize(code);
  const parser = new Parser(tokens);
  return parser.parseProgram();
}

/* ======================================================================== */
/* Interpreter                                                              */
/* ======================================================================== */

class Scope {
  constructor(parent = null) {
    this.parent = parent;
    this.vars = new Map();
    this.funcs = new Map();
  }

  lookup(name) {
    let scope = this;
    while (scope) {
      if (scope.vars.has(name)) return { found: true, value: scope.vars.get(name) };
      if (scope.funcs.has(name)) return { found: true, value: scope.funcs.get(name) };
      scope = scope.parent;
    }
    return { found: false, value: undefined };
  }

  setExisting(name, value) {
    let scope = this;
    while (scope) {
      if (scope.vars.has(name)) {
        scope.vars.set(name, value);
        return true;
      }
      scope = scope.parent;
    }
    return false;
  }
}

class ReturnSignal {
  constructor(value) {
    this.value = value;
  }
}
class ThrowSignal {
  constructor(value) {
    this.value = value;
  }
}
class BreakSignal {}
class ContinueSignal {}

const BLOCKED_PROPS = new Set(['__proto__', 'prototype', 'constructor', 'caller', 'callee', 'arguments']);

function isNative(v) {
  return Boolean(v && typeof v === 'object' && v.__fn);
}
function isFunctionValue(v) {
  return Boolean(v && typeof v === 'object' && v.__fn);
}
function isNamespace(v) {
  return Boolean(v && typeof v === 'object' && typeof v.__ns === 'string');
}
function isDateValue(v) {
  return Boolean(v && typeof v === 'object' && v.__date === true);
}
function isRegexValue(v) {
  return Boolean(v && typeof v === 'object' && v.__regex === true);
}
function isPlainObject(v) {
  return Boolean(v && typeof v === 'object' && !Array.isArray(v) && !v.__fn && !v.__ns && !v.__date && !v.__regex && !v.__doc && !v.__field && !v.__error);
}
function isDocValue(v) {
  return Boolean(v && typeof v === 'object' && v.__doc === true);
}
function isFieldValue(v) {
  return Boolean(v && typeof v === 'object' && v.__field === true);
}
function isErrorValue(v) {
  return Boolean(v && typeof v === 'object' && v.__error === true);
}

function typeName(v) {
  if (v === null) return 'null';
  if (v === undefined) return 'undefined';
  if (Array.isArray(v)) return 'array';
  if (isFunctionValue(v)) return 'function';
  if (isNamespace(v)) return 'namespace';
  if (isDateValue(v)) return 'date';
  if (isRegexValue(v)) return 'regexp';
  return typeof v;
}

function isNumericString(s) {
  const t = s.trim();
  if (t === '') return true;
  return /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(t);
}

function parseNumberLike(v) {
  if (typeof v === 'number') return v;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'string') {
    const t = v.trim();
    if (t === '') return NaN;
    // Accept simple formatted numbers (thousands separators, leading currency).
    const cleaned = t.replace(/^[\s$€£¥]+/, '').replace(/,/g, '');
    const noTrail = cleaned.replace(/[\s$€£¥]+$/, '');
    if (/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(noTrail)) return Number(noTrail);
    return NaN;
  }
  return NaN;
}

function roundTo10(n) {
  if (!Number.isFinite(n)) return n;
  const r = Math.round((n + (n >= 0 ? Number.EPSILON : -Number.EPSILON)) * 1e10) / 1e10;
  return Object.is(r, -0) ? 0 : r;
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

function daysInMonth(year, month) {
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  return [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
}

function validDate(year, month, day) {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return false;
  if (year < 1000 || year > 9999) return false;
  if (month < 1 || month > 12) return false;
  if (day < 1 || day > daysInMonth(year, month)) return false;
  return true;
}

const DATE_TOKENS = ['yyyy', 'yy', 'mmmm', 'mmm', 'mm', 'm', 'dd', 'd'];

function buildDatePattern(fmt) {
  const regexParts = [];
  const tokens = [];
  let i = 0;
  while (i < fmt.length) {
    let matched = null;
    for (const tok of DATE_TOKENS) {
      if (fmt.startsWith(tok, i)) {
        matched = tok;
        break;
      }
    }
    if (matched) {
      tokens.push(matched);
      if (matched === 'yyyy') regexParts.push('(\\d{4})');
      else if (matched === 'yy') regexParts.push('(\\d{2})');
      else if (matched === 'mmmm') regexParts.push(`(${MONTHS_LONG.join('|')})`);
      else if (matched === 'mmm') regexParts.push(`(${MONTHS_SHORT.join('|')})`);
      else if (matched === 'mm') regexParts.push('(\\d{1,2})');
      else if (matched === 'm') regexParts.push('(\\d{1,2})');
      else if (matched === 'dd') regexParts.push('(\\d{1,2})');
      else if (matched === 'd') regexParts.push('(\\d{1,2})');
      i += matched.length;
      continue;
    }
    const ch = fmt[i];
    if (/[A-Za-z]/.test(ch)) {
      throw unsupported(`Date/time format token near "${fmt.slice(i)}" is not supported (only yyyy, yy, mmmm, mmm, mm, m, dd, d are supported).`);
    }
    regexParts.push(ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    i += 1;
  }
  return { regex: new RegExp(`^\\s*${regexParts.join('')}\\s*$`, 'i'), tokens };
}

function parseDateWithFormat(text, fmt) {
  const { regex, tokens } = buildDatePattern(fmt);
  const m = regex.exec(String(text));
  if (!m) return null;
  let year = null;
  let month = null;
  let day = null;
  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i];
    const raw = m[i + 1];
    if (tok === 'yyyy') year = parseInt(raw, 10);
    else if (tok === 'yy') {
      const yy = parseInt(raw, 10);
      year = yy < 70 ? 2000 + yy : 1900 + yy;
    } else if (tok === 'mmmm') month = MONTHS_LONG.findIndex((n) => n.toLowerCase() === raw.toLowerCase()) + 1;
    else if (tok === 'mmm') month = MONTHS_SHORT.findIndex((n) => n.toLowerCase() === raw.toLowerCase()) + 1;
    else if (tok === 'mm' || tok === 'm') month = parseInt(raw, 10);
    else if (tok === 'dd' || tok === 'd') day = parseInt(raw, 10);
  }
  if (year === null || month === null || day === null) return null;
  if (!validDate(year, month, day)) return null;
  return { year, month, day };
}

function formatDateWithFormat(parts, fmt) {
  let out = '';
  let i = 0;
  while (i < fmt.length) {
    let matched = null;
    for (const tok of DATE_TOKENS) {
      if (fmt.startsWith(tok, i)) {
        matched = tok;
        break;
      }
    }
    if (!matched) {
      out += fmt[i];
      i += 1;
      continue;
    }
    if (matched === 'yyyy') out += String(parts.year).padStart(4, '0');
    else if (matched === 'yy') out += pad2(parts.year % 100);
    else if (matched === 'mmmm') out += MONTHS_LONG[parts.month - 1];
    else if (matched === 'mmm') out += MONTHS_SHORT[parts.month - 1];
    else if (matched === 'mm') out += pad2(parts.month);
    else if (matched === 'm') out += String(parts.month);
    else if (matched === 'dd') out += pad2(parts.day);
    else if (matched === 'd') out += String(parts.day);
    i += matched.length;
  }
  return out;
}

const COMMON_DATE_FORMATS = ['mm/dd/yyyy', 'm/d/yyyy', 'yyyy-mm-dd', 'mm/dd/yy', 'yyyy/mm/dd', 'mm-dd-yyyy', 'd-mmm-yyyy', 'mmm d, yyyy', 'mmmm d, yyyy'];

function parseDateFlexible(text) {
  const s = String(text).trim();
  if (!s) return null;
  for (const fmt of COMMON_DATE_FORMATS) {
    try {
      const parts = parseDateWithFormat(s, fmt);
      if (parts) return parts;
    } catch {
      /* try next */
    }
  }
  return null;
}

const AF_DATE_FORMATS = [
  'm/d/yy',
  'm/d/yyyy',
  'mm/dd/yy',
  'mm/dd/yyyy',
  'd-mmm-yy',
  'd-mmm-yyyy',
  'mmm-yy',
  'mmm d, yyyy',
  'mmmm d, yyyy',
  'mmm d, yyyy',
  'mmm d, yyyy',
];

const SEP_STYLES = [
  { group: ',', decimal: '.' },
  { group: '.', decimal: ',' },
  { group: ' ', decimal: ',' },
  { group: "'", decimal: '.' },
];

function addSeparators(fixed, sepStyle) {
  const style = SEP_STYLES[Number.isInteger(sepStyle) && sepStyle >= 0 && sepStyle < SEP_STYLES.length ? sepStyle : 0];
  const [intPart, fracPart] = fixed.split('.');
  let grouped = '';
  for (let i = 0; i < intPart.length; i += 1) {
    const fromEnd = intPart.length - i;
    if (i > 0 && fromEnd % 3 === 0) grouped += style.group;
    grouped += intPart[i];
  }
  return fracPart !== undefined ? `${grouped}${style.decimal}${fracPart}` : grouped;
}

/* ======================================================================== */
/* Script runtime                                                           */
/* ======================================================================== */

export class ScriptRuntime {
  constructor() {
    this.global = new Scope(null);
    this.builtins = new Map();
    this.astCache = new Map();
    this.steps = 0;
    this.callDepth = 0;
    this.messages = [];
    this.errorMessage = null;
    this.currentEvent = null;
    this.currentFields = Object.create(null);
    this.fieldOverrides = Object.create(null);
    this.fieldObjects = new Map();
    this.docObject = { __doc: true };
    this.initBuiltins();
  }

  getFieldObject(name) {
    const key = String(name);
    let obj = this.fieldObjects.get(key);
    if (!obj) {
      obj = { __field: true, name: key };
      this.fieldObjects.set(key, obj);
    }
    return obj;
  }

  fieldObjectValue(fieldObj, prop) {
    const key = String(prop);
    if (key === 'value' || key === 'valueAsString') {
      if (Object.prototype.hasOwnProperty.call(this.fieldOverrides, fieldObj.name)) {
        return this.fieldOverrides[fieldObj.name];
      }
      if (Object.prototype.hasOwnProperty.call(this.currentFields, fieldObj.name)) {
        return this.currentFields[fieldObj.name];
      }
      return '';
    }
    if (key === 'name') return fieldObj.name;
    throw unsupported(`Unsupported field property "${key}".`);
  }

  fieldObjectSet(fieldObj, prop, value) {
    const key = String(prop);
    if (key !== 'value' && key !== 'valueAsString') {
      throw unsupported(`Unsupported field property assignment "${key}".`);
    }
    if (typeof value === 'string') this.checkString(value);
    this.fieldOverrides[fieldObj.name] = value;
  }

  /* ---------- limits ---------- */

  step() {
    this.steps += 1;
    if (this.steps > JS_LIMITS.MAX_STEPS) {
      throw limitError(`Operation limit of ${JS_LIMITS.MAX_STEPS} steps exceeded.`);
    }
  }

  checkString(value) {
    if (typeof value === 'string' && value.length > JS_LIMITS.MAX_STRING_LENGTH) {
      throw limitError(`String length limit of ${JS_LIMITS.MAX_STRING_LENGTH} characters exceeded.`);
    }
    return value;
  }

  /* ---------- parsing / caching ---------- */

  getProgram(code) {
    if (typeof code !== 'string') throw syntaxError('Script is not text.');
    if (code.length > JS_LIMITS.MAX_SCRIPT_CHARS) {
      throw limitError(`Script length ${code.length} exceeds the ${JS_LIMITS.MAX_SCRIPT_CHARS}-character limit.`);
    }
    const cached = this.astCache.get(code);
    if (cached) {
      if (cached.error) throw cached.error;
      return cached.ast;
    }
    try {
      const ast = parseSource(code);
      if (this.astCache.size >= 128) this.astCache.clear();
      this.astCache.set(code, { ast });
      return ast;
    } catch (error) {
      const err = error instanceof JsError ? error : syntaxError(error && error.message ? error.message : 'Syntax error.');
      if (error && error.name === 'RangeError') {
        const le = limitError('Script nesting is too deep.');
        if (this.astCache.size >= 128) this.astCache.clear();
        this.astCache.set(code, { error: le });
        throw le;
      }
      if (this.astCache.size >= 128) this.astCache.clear();
      this.astCache.set(code, { error: err });
      throw err;
    }
  }

  /* ---------- document scripts ---------- */

  loadDocumentScripts(scripts) {
    const warnings = [];
    const docMessages = [];
    const docFieldValues = Object.create(null);
    const list = Array.isArray(scripts) ? scripts : [];
    let count = 0;
    let totalChars = 0;
    for (const script of list) {
      const name = (script && script.name) || 'document script';
      const code = String((script && script.code) ?? '');
      if (count >= JS_LIMITS.MAX_DOC_SCRIPTS) {
        warnings.push(`Document script limit of ${JS_LIMITS.MAX_DOC_SCRIPTS} scripts exceeded; "${name}" and later document scripts were skipped.`);
        break;
      }
      count += 1;
      if (!code.trim()) continue;
      if (code.length > JS_LIMITS.MAX_SCRIPT_CHARS) {
        warnings.push(`Document script "${name}" is ${code.length} characters, above the ${JS_LIMITS.MAX_SCRIPT_CHARS}-character script limit; it was skipped.`);
        continue;
      }
      if (totalChars + code.length > JS_LIMITS.MAX_TOTAL_DOC_SCRIPT_CHARS) {
        warnings.push(`Document JavaScript total size limit of ${JS_LIMITS.MAX_TOTAL_DOC_SCRIPT_CHARS} characters exceeded; "${name}" and later document scripts were skipped.`);
        break;
      }
      totalChars += code.length;

      this.steps = 0;
      this.callDepth = 0;
      this.messages = [];
      this.errorMessage = null;
      this.currentEvent = null;
      this.currentFields = Object.create(null);
      this.fieldOverrides = Object.create(null);
      const beforeVars = new Map(this.global.vars);
      const beforeFuncs = new Map(this.global.funcs);
      try {
        const ast = this.getProgram(code);
        this.hoistFunctions(ast.body, this.global);
        this.execStatements(ast.body, this.global);
        for (const [k, v] of Object.entries(this.fieldOverrides)) docFieldValues[k] = v;
      } catch (error) {
        if (error instanceof ReturnSignal) {
          for (const [k, v] of Object.entries(this.fieldOverrides)) docFieldValues[k] = v;
        } else if (error instanceof ThrowSignal) {
          this.global.vars = beforeVars;
          this.global.funcs = beforeFuncs;
          warnings.push(`Document script "${name}" stopped with an error (${this.describeThrown(error.value)}). Functions or values it defines are unavailable.`);
        } else {
          this.global.vars = beforeVars;
          this.global.funcs = beforeFuncs;
          const kind = error instanceof JsError ? error.kind : 'runtime';
          const msg = error && error.message ? error.message : String(error);
          warnings.push(`Document script "${name}" was not applied (${kind}: ${msg}). Functions or values it defines are unavailable.`);
        }
      }
      for (const m of this.messages) docMessages.push(m);
    }
    this.messages = [];
    this.fieldOverrides = Object.create(null);
    return {
      warnings,
      messages: docMessages.slice(0, JS_LIMITS.MAX_ALERTS_PER_ACTION),
      fieldValues: docFieldValues,
    };
  }

  describeThrown(value) {
    if (isErrorValue(value)) return `${value.name || 'Error'}: ${value.message || ''}`;
    return this.toStr(value);
  }

  /* ---------- action execution ---------- */

  runAction(request) {
    const { kind = 'validate', field = null, code = '', value = '', fieldValues = null } = request || {};
    this.steps = 0;
    this.callDepth = 0;
    this.messages = [];
    this.errorMessage = null;
    this.fieldOverrides = Object.create(null);
    const eventObj = { value, rc: true, willCommit: true };
    if (field) eventObj.target = this.getFieldObject(field);
    this.currentEvent = eventObj;
    this.currentFields = fieldValues && typeof fieldValues === 'object' ? fieldValues : Object.create(null);

    const finishOk = () => ({
      ok: true,
      kind,
      value: eventObj.value,
      rc: eventObj.rc === undefined ? true : Boolean(eventObj.rc),
      messages: this.messages.slice(),
      errorMessage: this.errorMessage || null,
      fieldValues: { ...this.fieldOverrides },
    });

    let outcome;
    try {
      if (typeof code !== 'string') throw syntaxError('Script is not text.');
      if (code.length > JS_LIMITS.MAX_SCRIPT_CHARS) {
        throw limitError(`Script length ${code.length} exceeds the ${JS_LIMITS.MAX_SCRIPT_CHARS}-character limit.`);
      }
      const ast = this.getProgram(code);
      const actionScope = new Scope(this.global);
      actionScope.vars.set('event', eventObj);
      this.hoistFunctions(ast.body, actionScope);
      this.execStatements(ast.body, actionScope);
      outcome = finishOk();
    } catch (error) {
      if (error instanceof ReturnSignal) {
        outcome = finishOk();
      } else if (error instanceof ThrowSignal) {
        outcome = {
          ok: false,
          kind,
          errorKind: 'runtime',
          error: this.describeThrown(error.value),
          threw: true,
          messages: this.messages.slice(),
          value: eventObj.value,
          rc: eventObj.rc === undefined ? true : Boolean(eventObj.rc),
          fieldValues: { ...this.fieldOverrides },
        };
      } else {
        const errKind = error instanceof JsError ? error.kind : 'runtime';
        outcome = {
          ok: false,
          kind,
          errorKind: errKind,
          error: error && error.message ? error.message : String(error),
          messages: [],
          value: eventObj.value,
          rc: eventObj.rc === undefined ? true : Boolean(eventObj.rc),
          fieldValues: { ...this.fieldOverrides },
        };
      }
    } finally {
      this.currentEvent = null;
      this.currentFields = Object.create(null);
    }
    return outcome;
  }

  /* ---------- built-ins ---------- */

  defineNative(name, fn, statics = null, construct = null) {
    const fnValue = { __fn: true, native: true, name, fn, staticProps: statics, construct };
    this.builtins.set(name, fnValue);
    return fnValue;
  }

  initBuiltins() {
    this.builtins.set('undefined', undefined);
    this.builtins.set('NaN', NaN);
    this.builtins.set('Infinity', Infinity);
    this.builtins.set('Math', { __ns: 'Math' });
    this.builtins.set('app', { __ns: 'app' });

    const toStr = (v) => this.toStr(v);
    const toNum = (v) => this.toNum(v);

    this.defineNative('String', (args) => this.checkString(String(args.length ? toStr(args[0]) : '')), {
      fromCharCode: this.nativeValue('String.fromCharCode', (args) => {
        let out = '';
        for (const a of args.slice(0, 256)) out += String.fromCharCode(Number(this.toNum(a)) & 0xffff);
        return this.checkString(out);
      }),
    });
    this.defineNative('Number', (args) => (args.length ? this.toNum(args[0]) : 0), {
      isNaN: this.nativeValue('Number.isNaN', (args) => typeof args[0] === 'number' && Number.isNaN(args[0])),
      isFinite: this.nativeValue('Number.isFinite', (args) => typeof args[0] === 'number' && Number.isFinite(args[0])),
    });
    this.defineNative('Boolean', (args) => this.toBool(args[0]));
    this.defineNative('parseInt', (args) => this.parseIntImpl(args));
    this.defineNative('parseFloat', (args) => this.parseFloatImpl(args));
    this.defineNative('isNaN', (args) => Number.isNaN(this.toNum(args[0])));
    this.defineNative('isFinite', (args) => Number.isFinite(this.toNum(args[0])));
    this.defineNative(
      'Array',
      (args) => this.makeArray(args),
      { isArray: this.nativeValue('Array.isArray', (args) => Array.isArray(args[0])) },
      (args) => this.makeArray(args),
    );
    const errorCtor = (ctorName) => (args) => this.makeError(ctorName, args);
    this.defineNative('Error', errorCtor('Error'), null, errorCtor('Error'));
    this.defineNative('TypeError', errorCtor('TypeError'), null, errorCtor('TypeError'));
    this.defineNative('RangeError', errorCtor('RangeError'), null, errorCtor('RangeError'));
    this.defineNative('ReferenceError', errorCtor('ReferenceError'), null, errorCtor('ReferenceError'));

    const dateNow = this.nativeValue('Date.now', () => Date.now());
    const dateParse = this.nativeValue('Date.parse', (args) => {
      const parts = parseDateFlexible(this.toStr(args[0]));
      return parts ? Date.UTC(parts.year, parts.month - 1, parts.day) : NaN;
    });
    this.defineNative(
      'Date',
      () => unsupported('Calling Date as a function is not supported; use new Date(...).'),
      { now: dateNow, parse: dateParse },
      (args) => this.constructDate(args),
    );

    // Acrobat-style helpers (called with the current event in scope).
    this.defineNative('AFNumber_Keystroke', (args) => this.afNumberKeystroke(args));
    this.defineNative('AFNumber_Format', (args) => this.afNumberFormat(args));
    this.defineNative('AFPercent_Keystroke', (args) => this.afPercentKeystroke(args));
    this.defineNative('AFPercent_Format', (args) => this.afPercentFormat(args));
    this.defineNative('AFDate_Keystroke', (args) => this.afDateKeystroke(args, false));
    this.defineNative('AFDate_KeystrokeEx', (args) => this.afDateKeystrokeEx(args, false));
    this.defineNative('AFDate_Format', (args) => this.afDateFormat(args, false));
    this.defineNative('AFDate_FormatEx', (args) => this.afDateFormat(args, true));
    this.defineNative('AFSpecial_Keystroke', (args) => this.afSpecialKeystroke(args));
    this.defineNative('AFSpecial_Format', (args) => this.afSpecialFormat(args));
    this.defineNative('AFRange_Validate', (args) => this.afRangeValidate(args));
    this.defineNative('AFSimple_Calculate', (args) => this.afSimpleCalculate(args));
    this.defineNative('AFMergeChange', (args) => {
      const a = args[0];
      if (a && typeof a === 'object' && !Array.isArray(a) && 'value' in a) return String(a.value ?? '');
      return String(a ?? '');
    });
    this.defineNative('AFMakeNumber', (args) => parseNumberLike(args[0]));
    this.defineNative('AFMakeArrayFromList', (args) => {
      const s = String(args[1] ?? args[0] ?? '');
      return s.split(',').map((x) => x.trim()).filter(Boolean).slice(0, JS_LIMITS.MAX_ARRAY_LENGTH);
    });
  }

  nativeValue(name, fn) {
    return { __fn: true, native: true, name, fn, staticProps: null, construct: null };
  }

  makeArray(args) {
    if (args.length === 1 && typeof args[0] === 'number') {
      const n = Math.trunc(args[0]);
      if (!Number.isFinite(n) || n < 0) throw runtimeError('Invalid array length.');
      if (n > JS_LIMITS.MAX_ARRAY_LENGTH) throw limitError(`Array length limit of ${JS_LIMITS.MAX_ARRAY_LENGTH} exceeded.`);
      return new Array(n).fill(undefined);
    }
    if (args.length > JS_LIMITS.MAX_ARRAY_LENGTH) throw limitError(`Array length limit of ${JS_LIMITS.MAX_ARRAY_LENGTH} exceeded.`);
    return args.slice();
  }

  makeError(name, args) {
    const message = args.length > 0 && args[0] !== undefined ? this.checkString(this.toStr(args[0])) : '';
    return { __error: true, name, message };
  }

  parseIntImpl(args) {
    const s = this.toStr(args[0]).trim();
    let radix = args.length > 1 && args[1] !== undefined ? Math.trunc(this.toNum(args[1])) : 0;
    let sign = 1;
    let i = 0;
    if (s[0] === '+' || s[0] === '-') {
      if (s[0] === '-') sign = -1;
      i = 1;
    }
    if (radix === 0) {
      radix = 10;
      if (s.slice(i, i + 2).toLowerCase() === '0x') {
        radix = 16;
        i += 2;
      }
    } else if (radix === 16 && s.slice(i, i + 2).toLowerCase() === '0x') {
      i += 2;
    }
    if (radix < 2 || radix > 36) return NaN;
    const digits = '0123456789abcdefghijklmnopqrstuvwxyz';
    let value = 0;
    let consumed = 0;
    while (i < s.length) {
      const d = digits.indexOf(s[i].toLowerCase());
      if (d < 0 || d >= radix) break;
      value = value * radix + d;
      consumed += 1;
      i += 1;
    }
    if (consumed === 0) return NaN;
    return sign * value;
  }

  parseFloatImpl(args) {
    const s = this.toStr(args[0]).trim();
    const m = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?/.exec(s);
    if (!m) return NaN;
    return Number(m[0]);
  }

  /* ---------- conversions ---------- */

  toStr(v) {
    if (typeof v === 'string') return v;
    if (v === undefined) return 'undefined';
    if (v === null) return 'null';
    if (typeof v === 'number') {
      if (Number.isNaN(v)) return 'NaN';
      if (v === Infinity) return 'Infinity';
      if (v === -Infinity) return '-Infinity';
      return String(v);
    }
    if (typeof v === 'boolean') return v ? 'true' : 'false';
    if (Array.isArray(v)) return v.map((x) => (x === null || x === undefined ? '' : this.toStr(x))).join(',');
    if (isRegexValue(v)) return `/${v.source}/${v.flags}`;
    if (isDateValue(v)) return new Date(v.time).toISOString();
    if (isFunctionValue(v)) return `function ${v.name || ''}() { [interpreted] }`;
    return '[object Object]';
  }

  toNum(v) {
    if (typeof v === 'number') return v;
    if (typeof v === 'string') {
      const t = v.trim();
      if (t === '') return 0;
      if (/^0[xX][0-9a-fA-F]+$/.test(t)) return parseInt(t.slice(2), 16);
      return Number(t);
    }
    if (typeof v === 'boolean') return v ? 1 : 0;
    if (v === null) return 0;
    if (v === undefined) return NaN;
    if (Array.isArray(v)) return this.toNum(this.toStr(v));
    return NaN;
  }

  toBool(v) {
    if (typeof v === 'boolean') return v;
    if (typeof v === 'number') return v !== 0 && !Number.isNaN(v);
    if (typeof v === 'string') return v.length > 0;
    if (v === null || v === undefined) return false;
    return true;
  }

  typeOf(v) {
    if (v === undefined) return 'undefined';
    if (v === null) return 'object';
    if (typeof v === 'number' || typeof v === 'string' || typeof v === 'boolean') return typeof v;
    if (isFunctionValue(v)) return 'function';
    return 'object';
  }

  looseEquals(a, b) {
    if (a === b) return true;
    if ((a === null && b === undefined) || (a === undefined && b === null)) return true;
    if (typeof a === 'number' && Number.isNaN(a)) return false;
    if (typeof b === 'number' && Number.isNaN(b)) return false;
    const ta = this.typeOf(a);
    const tb = this.typeOf(b);
    if (ta === 'boolean') return this.looseEquals(this.toNum(a), b);
    if (tb === 'boolean') return this.looseEquals(a, this.toNum(b));
    if (ta === 'number' && tb === 'string') return a === this.toNum(b);
    if (ta === 'string' && tb === 'number') return this.toNum(a) === b;
    if ((ta === 'object' || ta === 'array') && tb !== 'object' && tb !== 'array') {
      return this.looseEquals(this.toStr(a), b);
    }
    if ((tb === 'object' || tb === 'array') && ta !== 'object' && ta !== 'array') {
      return this.looseEquals(a, this.toStr(b));
    }
    return false;
  }

  /* ---------- scopes, hoisting, calls ---------- */

  hoistFunctions(statements, scope) {
    for (const stmt of statements) {
      if (stmt.type === 'FunctionDecl') {
        scope.funcs.set(stmt.name, { __fn: true, name: stmt.name, params: stmt.params, body: stmt.body, env: scope });
      }
    }
  }

  lookupIdentifier(name, scope) {
    const found = scope.lookup(name);
    if (found.found) return found.value;
    if (this.builtins.has(name)) return this.builtins.get(name);
    throw unsupported(`Unsupported or undefined identifier "${name}".`);
  }

  assignIdentifier(name, value, scope) {
    if (scope.setExisting(name, value)) return;
    if (this.builtins.has(name)) throw unsupported(`Cannot overwrite built-in "${name}".`);
    this.global.vars.set(name, value);
  }

  callFunction(fnValue, args) {
    this.callDepth += 1;
    if (this.callDepth > JS_LIMITS.MAX_CALL_DEPTH) {
      this.callDepth -= 1;
      throw limitError(`Call depth limit of ${JS_LIMITS.MAX_CALL_DEPTH} exceeded.`);
    }
    try {
      if (!fnValue || !fnValue.__fn) throw runtimeError(`"${this.toStr(fnValue)}" is not a function.`);
      if (fnValue.native) {
        this.step();
        return fnValue.fn(args, this);
      }
      const scope = new Scope(fnValue.env);
      for (let i = 0; i < fnValue.params.length; i += 1) {
        scope.vars.set(fnValue.params[i], args[i] === undefined ? undefined : args[i]);
      }
      this.hoistFunctions(fnValue.body, scope);
      try {
        this.execStatements(fnValue.body, scope);
      } catch (signal) {
        if (signal instanceof ReturnSignal) return signal.value;
        throw signal;
      }
      return undefined;
    } finally {
      this.callDepth -= 1;
    }
  }

  /* ---------- Acrobat helpers ---------- */

  eventValueString() {
    if (!this.currentEvent) return '';
    return this.toStr(this.currentEvent.value ?? '');
  }

  setEventValue(v) {
    if (this.currentEvent) this.currentEvent.value = v;
  }

  rejectCurrent(message) {
    if (this.currentEvent) this.currentEvent.rc = false;
    if (message && !this.errorMessage) this.errorMessage = message;
  }

  afNumberKeystroke(args) {
    const nDec = args.length > 0 && args[0] !== undefined ? Math.max(0, Math.trunc(this.toNum(args[0]))) : 2;
    const sepStyle = args.length > 1 ? Math.trunc(this.toNum(args[1])) : 0;
    const currency = args.length > 4 && args[4] !== undefined && args[4] !== null ? this.toStr(args[4]) : '';
    let s = this.eventValueString().trim();
    if (s === '') return;
    if (currency) {
      if (s.startsWith(currency)) s = s.slice(currency.length).trim();
      if (s.endsWith(currency)) s = s.slice(0, -currency.length).trim();
    }
    const style = SEP_STYLES[sepStyle >= 0 && sepStyle < SEP_STYLES.length ? sepStyle : 0];
    s = s.split(style.group).join('');
    if (style.decimal !== '.') s = s.split(style.decimal).join('.');
    const pattern =
      nDec === 0
        ? /^[+-]?\d+$/
        : new RegExp(`^[+-]?(?:\\d+(?:\\.\\d{0,${nDec}})?|\\.\\d{1,${nDec}})$`);
    if (!pattern.test(s)) {
      this.rejectCurrent(nDec === 0 ? 'Enter a whole number.' : `Enter a number with at most ${nDec} decimal place${nDec === 1 ? '' : 's'}.`);
    }
  }

  afNumberFormat(args) {
    const nDec = args.length > 0 && args[0] !== undefined ? Math.max(0, Math.min(10, Math.trunc(this.toNum(args[0])))) : 2;
    const sepStyle = args.length > 1 ? Math.trunc(this.toNum(args[1])) : 0;
    const negStyle = args.length > 2 ? Math.trunc(this.toNum(args[2])) : 0;
    const currency = args.length > 4 && args[4] !== undefined && args[4] !== null ? this.toStr(args[4]) : '';
    const prepend = args.length > 5 ? this.toBool(args[5]) : true;
    const raw = this.eventValueString();
    if (raw.trim() === '') return;
    const num = parseNumberLike(raw);
    if (Number.isNaN(num)) return;
    const negative = num < 0;
    const magnitude = Math.abs(num);
    const fixed = magnitude.toFixed(nDec);
    let body = addSeparators(fixed, sepStyle);
    if (currency) body = prepend ? `${currency}${body}` : `${body}${currency}`;
    let out = body;
    if (negative) {
      if (negStyle === 2 || negStyle === 3) out = `(${body})`;
      else out = `-${body}`;
    }
    this.checkString(out);
    this.setEventValue(out);
  }

  afPercentKeystroke(args) {
    const nDec = args.length > 0 && args[0] !== undefined ? Math.max(0, Math.trunc(this.toNum(args[0]))) : 2;
    const sepStyle = args.length > 1 ? Math.trunc(this.toNum(args[1])) : 0;
    const raw = this.eventValueString().trim();
    if (raw === '') return;
    const style = SEP_STYLES[sepStyle >= 0 && sepStyle < SEP_STYLES.length ? sepStyle : 0];
    const dec = style.decimal === '.' ? '\\.' : ',';
    const pattern = nDec === 0 ? /^[+-]?\d+$/ : new RegExp(`^[+-]?\\d*${dec}?\\d{0,${nDec}}$`);
    if (!pattern.test(raw)) {
      this.rejectCurrent(nDec === 0 ? 'Enter a whole percentage.' : `Enter a percentage with at most ${nDec} decimal place${nDec === 1 ? '' : 's'}.`);
    }
  }

  afPercentFormat(args) {
    const nDec = args.length > 0 && args[0] !== undefined ? Math.max(0, Math.min(10, Math.trunc(this.toNum(args[0])))) : 2;
    const sepStyle = args.length > 1 ? Math.trunc(this.toNum(args[1])) : 0;
    const raw = this.eventValueString();
    if (raw.trim() === '') return;
    const num = parseNumberLike(raw);
    if (Number.isNaN(num)) return;
    const negative = num < 0;
    const fixed = (Math.abs(num) * 100).toFixed(nDec);
    let out = `${addSeparators(fixed, sepStyle)}%`;
    if (negative) out = `-${out}`;
    this.checkString(out);
    this.setEventValue(out);
  }

  resolveDateFormatArg(args, allowEx) {
    const a = args[0];
    if (allowEx) {
      if (a === undefined || a === null) throw unsupported('A date format string is required.');
      const fmt = this.toStr(a);
      if (!fmt) throw unsupported('A date format string is required.');
      return fmt;
    }
    const index = Math.trunc(this.toNum(a));
    if (!Number.isFinite(index) || index < 0 || index >= AF_DATE_FORMATS.length) {
      throw unsupported(`AFDate format index ${this.toStr(a)} is not supported (supported indexes 0-${AF_DATE_FORMATS.length - 1}; 9 and 10 use "mmm d, yyyy").`);
    }
    return AF_DATE_FORMATS[index];
  }

  afDateKeystroke(args) {
    const fmt = this.resolveDateFormatArg(args, false);
    const raw = this.eventValueString().trim();
    if (raw === '') return;
    if (!parseDateWithFormat(raw, fmt)) {
      this.rejectCurrent(`Enter a valid date in the format ${fmt}.`);
    }
  }

  afDateKeystrokeEx(args) {
    const fmt = this.resolveDateFormatArg(args, true);
    const raw = this.eventValueString().trim();
    if (raw === '') return;
    if (!parseDateWithFormat(raw, fmt)) {
      this.rejectCurrent(`Enter a valid date in the format ${fmt}.`);
    }
  }

  afDateFormat(args, allowEx) {
    const fmt = this.resolveDateFormatArg(args, allowEx);
    const raw = this.eventValueString();
    if (raw.trim() === '') return;
    let parts = parseDateWithFormat(raw, fmt);
    if (!parts) parts = parseDateFlexible(raw);
    if (!parts) return;
    const out = formatDateWithFormat(parts, fmt);
    this.checkString(out);
    this.setEventValue(out);
  }

  afSpecialKeystroke(args) {
    const n = args.length > 0 ? Math.trunc(this.toNum(args[0])) : 0;
    const raw = this.eventValueString().trim();
    if (raw === '') return;
    if (n === 0) {
      if (!/^\d{5}$/.test(raw)) this.rejectCurrent('Enter a 5-digit ZIP code.');
    } else if (n === 1) {
      if (!/^\d{5}(-\d{4})?$/.test(raw)) this.rejectCurrent('Enter a ZIP code as 12345 or 12345-6789.');
    } else if (n === 2) {
      if (!/^[0-9()+\-.\s]+$/.test(raw) || raw.replace(/\D/g, '').length !== 10) {
        this.rejectCurrent('Enter a 10-digit phone number, for example 212-555-0100.');
      }
    } else if (n === 3) {
      if (!/^\d{3}-?\d{2}-?\d{4}$/.test(raw)) this.rejectCurrent('Enter a 9-digit Social Security number as 123-45-6789.');
    } else {
      throw unsupported(`AFSpecial_Keystroke mode ${n} is not supported (supported modes 0-3).`);
    }
  }

  afSpecialFormat(args) {
    const n = args.length > 0 ? Math.trunc(this.toNum(args[0])) : 0;
    const raw = this.eventValueString().trim();
    if (raw === '') return;
    if (n === 0) {
      if (/^\d{5}$/.test(raw)) this.setEventValue(raw);
    } else if (n === 1) {
      const m = /^(\d{5})(\d{4})?$/.exec(raw);
      if (m) this.setEventValue(m[2] ? `${m[1]}-${m[2]}` : m[1]);
    } else if (n === 2) {
      const digits = raw.replace(/\D/g, '');
      if (digits.length === 10) this.setEventValue(`${digits.slice(0, 3)}-${digits.slice(3, 6)}-${digits.slice(6)}`);
    } else if (n === 3) {
      const digits = raw.replace(/\D/g, '');
      if (digits.length === 9) this.setEventValue(`${digits.slice(0, 3)}-${digits.slice(3, 5)}-${digits.slice(5)}`);
    } else {
      throw unsupported(`AFSpecial_Format mode ${n} is not supported (supported modes 0-3).`);
    }
  }

  afRangeValidate(args) {
    const includeMin = this.toBool(args[0]);
    const min = this.toNum(args[1]);
    const includeMax = this.toBool(args[2]);
    const max = this.toNum(args[3]);
    const raw = this.eventValueString().trim();
    if (raw === '') return;
    const num = parseNumberLike(raw);
    if (Number.isNaN(num)) {
      this.rejectCurrent('Enter a number.');
      return;
    }
    const minOk = Number.isNaN(min) ? true : includeMin ? num >= min : num > min;
    const maxOk = Number.isNaN(max) ? true : includeMax ? num <= max : num < max;
    if (!minOk || !maxOk) {
      const low = includeMin ? `at least ${min}` : `greater than ${min}`;
      const high = includeMax ? `at most ${max}` : `less than ${max}`;
      this.rejectCurrent(`Enter a number ${low} and ${high}.`);
    }
  }

  afSimpleCalculate(args) {
    const fnName = this.toStr(args[0] ?? '').trim().toUpperCase();
    if (!['SUM', 'PRD', 'AVG', 'MIN', 'MAX'].includes(fnName)) {
      throw unsupported(`AFSimple_Calculate function "${fnName}" is not supported.`);
    }
    let names = args[1];
    if (typeof names === 'string') {
      names = names.split(',').map((s) => s.trim()).filter(Boolean);
    } else if (Array.isArray(names)) {
      names = names.map((n) => this.toStr(n).trim()).filter(Boolean);
    } else {
      names = [];
    }
    if (names.length > JS_LIMITS.MAX_ARRAY_LENGTH) {
      throw limitError(`AFSimple_Calculate field list exceeds ${JS_LIMITS.MAX_ARRAY_LENGTH} entries.`);
    }
    const numbers = [];
    for (const name of names) {
      this.step();
      const rawVal = Object.prototype.hasOwnProperty.call(this.currentFields, name) ? this.currentFields[name] : '';
      let n = NaN;
      if (typeof rawVal === 'number') n = rawVal;
      else if (typeof rawVal === 'boolean') n = rawVal ? 1 : 0;
      else if (Array.isArray(rawVal)) n = parseNumberLike(rawVal[0] ?? '');
      else if (typeof rawVal === 'string' && rawVal.trim() !== '') n = parseNumberLike(rawVal);
      if (Number.isNaN(n)) {
        if (fnName === 'SUM' || fnName === 'PRD') numbers.push(0);
      } else {
        numbers.push(n);
      }
    }
    let result = 0;
    if (fnName === 'SUM') {
      result = numbers.reduce((a, b) => a + b, 0);
    } else if (fnName === 'PRD') {
      result = numbers.length === 0 ? 0 : numbers.reduce((a, b) => a * b, 1);
    } else if (numbers.length === 0) {
      result = 0;
    } else if (fnName === 'AVG') {
      result = numbers.reduce((a, b) => a + b, 0) / numbers.length;
    } else if (fnName === 'MIN') {
      result = Math.min(...numbers);
    } else if (fnName === 'MAX') {
      result = Math.max(...numbers);
    }
    const rounded = roundTo10(result);
    this.setEventValue(String(rounded));
  }

  constructDate(args) {
    if (args.length === 0) return { __date: true, time: Date.now() };
    const a = args[0];
    if (typeof a === 'number') return { __date: true, time: a };
    if (typeof a === 'string') {
      const parts = parseDateFlexible(a);
      if (!parts) return { __date: true, time: NaN };
      return { __date: true, time: Date.UTC(parts.year, parts.month - 1, parts.day) };
    }
    throw unsupported('new Date(...) supports only a timestamp number or a date string.');
  }

  checkRegex(re) {
    if (!isRegexValue(re)) throw runtimeError('Expected a regular expression.');
    re.regex.lastIndex = 0;
    return re.regex;
  }

  /* ---------- property & method access ---------- */

  getProperty(obj, key) {
    const prop = String(key);
    if (BLOCKED_PROPS.has(prop)) throw unsupported(`Access to property "${prop}" is not allowed.`);
    if (obj === null || obj === undefined) throw runtimeError(`Cannot read property "${prop}" of ${obj === null ? 'null' : 'undefined'}.`);
    if (typeof obj === 'string') {
      if (prop === 'length') return obj.length;
      if (/^(0|[1-9]\d*)$/.test(prop)) {
        const idx = Number(prop);
        return idx < obj.length ? obj[idx] : undefined;
      }
      throw unsupported(`Unsupported string property "${prop}".`);
    }
    if (Array.isArray(obj)) {
      if (prop === 'length') return obj.length;
      if (/^(0|[1-9]\d*)$/.test(prop)) return obj[Number(prop)];
      throw unsupported(`Unsupported array property "${prop}".`);
    }
    if (isRegexValue(obj)) {
      if (prop === 'source') return obj.source;
      if (prop === 'flags') return obj.flags;
      throw unsupported(`Unsupported regular expression property "${prop}".`);
    }
    if (isDateValue(obj)) {
      throw unsupported(`Unsupported Date property "${prop}".`);
    }
    if (isFieldValue(obj)) {
      return this.fieldObjectValue(obj, prop);
    }
    if (isErrorValue(obj)) {
      if (prop === 'message') return obj.message;
      if (prop === 'name') return obj.name;
      throw unsupported(`Unsupported Error property "${prop}".`);
    }
    if (isDocValue(obj)) {
      if (prop === 'getField') throw unsupported('this.getField must be called as a method.');
      throw unsupported(`Unsupported document property "${prop}".`);
    }
    if (isFunctionValue(obj)) {
      if (obj.staticProps && Object.prototype.hasOwnProperty.call(obj.staticProps, prop)) return obj.staticProps[prop];
      throw unsupported(`Unsupported property "${prop}" on function ${obj.name || ''}.`);
    }
    if (isNamespace(obj)) {
      if (obj.__ns === 'Math') {
        const constants = { PI: Math.PI, E: Math.E, LN2: Math.LN2, LN10: Math.LN10, LOG2E: Math.LOG2E, LOG10E: Math.LOG10E, SQRT2: Math.SQRT2, SQRT1_2: Math.SQRT1_2 };
        if (Object.prototype.hasOwnProperty.call(constants, prop)) return constants[prop];
        throw unsupported(`Unsupported Math property "${prop}".`);
      }
      throw unsupported(`Unsupported ${obj.__ns} property "${prop}".`);
    }
    if (isPlainObject(obj)) {
      if (Object.prototype.hasOwnProperty.call(obj, prop)) return obj[prop];
      return undefined;
    }
    if (typeof obj === 'number' || typeof obj === 'boolean') {
      throw unsupported(`Unsupported property "${prop}" on ${typeof obj}.`);
    }
    throw unsupported(`Unsupported property "${prop}".`);
  }

  setProperty(obj, key, value) {
    const prop = String(key);
    if (BLOCKED_PROPS.has(prop)) throw unsupported(`Access to property "${prop}" is not allowed.`);
    if (Array.isArray(obj)) {
      if (/^(0|[1-9]\d*)$/.test(prop)) {
        const idx = Number(prop);
        if (idx >= JS_LIMITS.MAX_ARRAY_LENGTH) throw limitError(`Array index exceeds the ${JS_LIMITS.MAX_ARRAY_LENGTH}-element limit.`);
        obj[idx] = value;
        return;
      }
      throw unsupported(`Cannot assign array property "${prop}".`);
    }
    if (isFieldValue(obj)) {
      this.fieldObjectSet(obj, prop, value);
      return;
    }
    if (isPlainObject(obj)) {
      obj[prop] = value;
      return;
    }
    throw unsupported(`Cannot assign property "${prop}" on ${typeName(obj)}.`);
  }

  checkArrayLength(arr) {
    if (arr.length > JS_LIMITS.MAX_ARRAY_LENGTH) throw limitError(`Array length limit of ${JS_LIMITS.MAX_ARRAY_LENGTH} exceeded.`);
    return arr;
  }

  callMethod(obj, key, args) {
    const method = String(key);
    if (BLOCKED_PROPS.has(method)) throw unsupported(`Access to method "${method}" is not allowed.`);
    if (obj === null || obj === undefined) throw runtimeError(`Cannot call method "${method}" of ${obj === null ? 'null' : 'undefined'}.`);

    if (isDocValue(obj)) {
      if (method === 'getField') {
        if (args.length === 0 || args[0] === undefined || args[0] === null) throw runtimeError('getField requires a field name.');
        return this.getFieldObject(this.toStr(args[0]));
      }
      throw unsupported(`Unsupported document method "${method}".`);
    }
    if (isErrorValue(obj)) {
      if (method === 'toString') return `${obj.name}: ${obj.message}`;
      throw unsupported(`Unsupported Error method "${method}".`);
    }
    if (isFieldValue(obj)) {
      throw unsupported(`Unsupported field method "${method}".`);
    }

    if (typeof obj === 'string') {
      const s = obj;
      const a0 = args[0];
      const a1 = args[1];
      switch (method) {
        case 'charAt': { const i = Math.trunc(this.toNum(a0)); return i >= 0 && i < s.length ? s[i] : ''; }
        case 'charCodeAt': { const i = Math.trunc(this.toNum(a0)); return i >= 0 && i < s.length ? s.charCodeAt(i) : NaN; }
        case 'indexOf': return s.indexOf(this.toStr(a0), args.length > 1 ? Math.trunc(this.toNum(a1)) : 0);
        case 'lastIndexOf': return s.lastIndexOf(this.toStr(a0), args.length > 1 ? Math.trunc(this.toNum(a1)) : undefined);
        case 'slice': return s.slice(this.toNum(a0), args.length > 1 && a1 !== undefined ? this.toNum(a1) : undefined);
        case 'substring': {
          let start = args.length > 0 ? Math.trunc(this.toNum(a0)) : 0;
          let end = args.length > 1 && a1 !== undefined ? Math.trunc(this.toNum(a1)) : s.length;
          start = Math.max(0, Math.min(s.length, start));
          end = Math.max(0, Math.min(s.length, end));
          if (start > end) [start, end] = [end, start];
          return s.substring(start, end);
        }
        case 'substr': {
          let start = args.length > 0 ? Math.trunc(this.toNum(a0)) : 0;
          if (start < 0) start = Math.max(0, s.length + start);
          const len = args.length > 1 && a1 !== undefined ? Math.max(0, Math.trunc(this.toNum(a1))) : s.length;
          return s.substr(start, len);
        }
        case 'toUpperCase': return s.toUpperCase();
        case 'toLowerCase': return s.toLowerCase();
        case 'trim': return s.trim();
        case 'concat': { let out = s; for (const a of args) out += this.toStr(a); return this.checkString(out); }
        case 'startsWith': return s.startsWith(this.toStr(a0), args.length > 1 ? Math.trunc(this.toNum(a1)) : 0);
        case 'endsWith': return s.endsWith(this.toStr(a0), args.length > 1 && a1 !== undefined ? Math.trunc(this.toNum(a1)) : s.length);
        case 'includes': return s.includes(this.toStr(a0), args.length > 1 ? Math.trunc(this.toNum(a1)) : 0);
        case 'repeat': {
          const n = Math.trunc(this.toNum(a0));
          if (n < 0) throw runtimeError('Invalid repeat count.');
          if (n * s.length > JS_LIMITS.MAX_STRING_LENGTH) throw limitError(`String length limit of ${JS_LIMITS.MAX_STRING_LENGTH} characters exceeded.`);
          return s.repeat(n);
        }
        case 'split': {
          let parts;
          const limit = args.length > 1 && a1 !== undefined ? Math.trunc(this.toNum(a1)) : undefined;
          if (isRegexValue(a0)) parts = s.split(this.checkRegex(a0), limit);
          else if (a0 === undefined) parts = [s];
          else parts = s.split(this.toStr(a0), limit);
          for (const p of parts) this.checkString(p);
          return this.checkArrayLength(parts);
        }
        case 'replace': {
          const replacement = this.toStr(a1);
          let out;
          if (isRegexValue(a0)) out = s.replace(this.checkRegex(a0), replacement);
          else out = s.replace(this.toStr(a0), replacement);
          return this.checkString(out);
        }
        case 'match': {
          let out;
          if (isRegexValue(a0)) out = s.match(this.checkRegex(a0));
          else {
            const needle = this.toStr(a0);
            const idx = s.indexOf(needle);
            out = idx < 0 ? null : [needle];
          }
          if (!out) return null;
          return this.checkArrayLength(Array.from(out, (x) => (x === undefined ? undefined : this.checkString(String(x)))));
        }
        case 'search': {
          if (isRegexValue(a0)) return s.search(this.checkRegex(a0));
          return s.indexOf(this.toStr(a0));
        }
        case 'toString':
        case 'valueOf':
          return s;
        default:
          throw unsupported(`Unsupported string method "${method}".`);
      }
    }

    if (typeof obj === 'number') {
      switch (method) {
        case 'toFixed': {
          const digits = args.length > 0 && args[0] !== undefined ? Math.max(0, Math.min(20, Math.trunc(this.toNum(args[0])))) : 0;
          return this.checkString(obj.toFixed(digits));
        }
        case 'toString': {
          const radix = args.length > 0 && args[0] !== undefined ? Math.trunc(this.toNum(args[0])) : 10;
          if (radix < 2 || radix > 36) throw runtimeError('Invalid radix.');
          return obj.toString(radix);
        }
        case 'valueOf':
          return obj;
        default:
          throw unsupported(`Unsupported number method "${method}".`);
      }
    }

    if (typeof obj === 'boolean') {
      if (method === 'toString') return obj ? 'true' : 'false';
      if (method === 'valueOf') return obj;
      throw unsupported(`Unsupported boolean method "${method}".`);
    }

    if (Array.isArray(obj)) {
      switch (method) {
        case 'join': return this.checkString(obj.map((x) => (x === null || x === undefined ? '' : this.toStr(x))).join(args.length > 0 && args[0] !== undefined ? this.toStr(args[0]) : ','));
        case 'indexOf': return obj.indexOf(args[0]);
        case 'includes': return obj.includes(args[0]);
        case 'slice': return obj.slice(this.toNum(args[0]), args.length > 1 && args[1] !== undefined ? this.toNum(args[1]) : undefined);
        case 'concat': {
          const out = obj.slice();
          for (const a of args) {
            if (Array.isArray(a)) {
              if (out.length + a.length > JS_LIMITS.MAX_ARRAY_LENGTH) throw limitError(`Array length limit of ${JS_LIMITS.MAX_ARRAY_LENGTH} exceeded.`);
              out.push(...a);
            } else {
              if (out.length + 1 > JS_LIMITS.MAX_ARRAY_LENGTH) throw limitError(`Array length limit of ${JS_LIMITS.MAX_ARRAY_LENGTH} exceeded.`);
              out.push(a);
            }
          }
          return out;
        }
        case 'push': {
          for (const a of args) {
            if (obj.length + 1 > JS_LIMITS.MAX_ARRAY_LENGTH) throw limitError(`Array length limit of ${JS_LIMITS.MAX_ARRAY_LENGTH} exceeded.`);
            obj.push(a);
          }
          return obj.length;
        }
        case 'reverse': obj.reverse(); return obj;
        case 'toString': return this.toStr(obj);
        default:
          throw unsupported(`Unsupported array method "${method}".`);
      }
    }

    if (isRegexValue(obj)) {
      if (method === 'test') {
        const str = this.toStr(args[0]);
        this.checkRegex(obj);
        return obj.regex.test(str);
      }
      if (method === 'exec') {
        const str = this.toStr(args[0]);
        this.checkRegex(obj);
        const m = obj.regex.exec(str);
        if (!m) return null;
        return this.checkArrayLength(Array.from(m, (x) => (x === undefined ? undefined : this.checkString(String(x)))));
      }
      if (method === 'toString') return `/${obj.source}/${obj.flags}`;
      throw unsupported(`Unsupported regular expression method "${method}".`);
    }

    if (isDateValue(obj)) {
      const d = new Date(obj.time);
      switch (method) {
        case 'getFullYear': return d.getFullYear();
        case 'getMonth': return d.getMonth();
        case 'getDate': return d.getDate();
        case 'getDay': return d.getDay();
        case 'getHours': return d.getHours();
        case 'getMinutes': return d.getMinutes();
        case 'getSeconds': return d.getSeconds();
        case 'getTime': case 'valueOf': return d.getTime();
        case 'toISOString': return d.toISOString();
        default:
          throw unsupported(`Unsupported Date method "${method}".`);
      }
    }

    if (isFunctionValue(obj)) {
      if (obj.staticProps && Object.prototype.hasOwnProperty.call(obj.staticProps, method)) {
        const target = obj.staticProps[method];
        if (target && target.__fn) return this.callFunction(target, args);
      }
      throw unsupported(`Unsupported function method "${method}".`);
    }

    if (isNamespace(obj)) {
      if (obj.__ns === 'Math') return this.callMath(method, args);
      if (obj.__ns === 'app') {
        if (method === 'alert') {
          let msg;
          if (args[0] && typeof args[0] === 'object' && !Array.isArray(args[0]) && typeof args[0].cMsg === 'string') msg = args[0].cMsg;
          else if (args[0] && typeof args[0] === 'object' && !Array.isArray(args[0]) && typeof args[0].message === 'string') msg = args[0].message;
          else msg = args.length ? this.toStr(args[0]) : '';
          this.checkString(msg);
          if (this.messages.length >= JS_LIMITS.MAX_ALERTS_PER_ACTION) {
            throw limitError(`Alert limit of ${JS_LIMITS.MAX_ALERTS_PER_ACTION} messages per action exceeded.`);
          }
          this.messages.push(msg);
          return undefined;
        }
        throw unsupported(`Unsupported app API "app.${method}".`);
      }
      throw unsupported(`Unsupported method "${method}" on ${obj.__ns}.`);
    }

    throw unsupported(`Unsupported method "${method}" on ${typeName(obj)}.`);
  }

  callMath(method, args) {
    const n = (i) => this.toNum(args[i]);
    switch (method) {
      case 'floor': return Math.floor(n(0));
      case 'ceil': return Math.ceil(n(0));
      case 'round': return Math.round(n(0));
      case 'abs': return Math.abs(n(0));
      case 'trunc': return Math.trunc(n(0));
      case 'sign': return Math.sign(n(0));
      case 'sqrt': return Math.sqrt(n(0));
      case 'pow': return Math.pow(n(0), n(1));
      case 'log': return Math.log(n(0));
      case 'exp': return Math.exp(n(0));
      case 'min': return args.length ? Math.min(...args.slice(0, JS_LIMITS.MAX_ARRAY_LENGTH).map((_, i) => n(i))) : Infinity;
      case 'max': return args.length ? Math.max(...args.slice(0, JS_LIMITS.MAX_ARRAY_LENGTH).map((_, i) => n(i))) : -Infinity;
      default:
        throw unsupported(`Unsupported Math method "Math.${method}".`);
    }
  }

  /* ---------- statements ---------- */

  execStatements(statements, scope) {
    for (const stmt of statements) this.execStatement(stmt, scope);
  }

  execStatement(stmt, scope) {
    this.step();
    switch (stmt.type) {
      case 'Empty':
        return;
      case 'ExpressionStatement':
        this.evalExpr(stmt.expression, scope);
        return;
      case 'VarDecl':
        for (const decl of stmt.decls) {
          const value = decl.init ? this.evalExpr(decl.init, scope) : undefined;
          scope.vars.set(decl.name, value);
        }
        return;
      case 'FunctionDecl':
        scope.funcs.set(stmt.name, { __fn: true, name: stmt.name, params: stmt.params, body: stmt.body, env: scope });
        return;
      case 'Block':
        for (const s of stmt.body) this.execStatement(s, scope);
        return;
      case 'If': {
        if (this.toBool(this.evalExpr(stmt.test, scope))) this.execStatement(stmt.consequent, scope);
        else if (stmt.alternate) this.execStatement(stmt.alternate, scope);
        return;
      }
      case 'While': {
        while (this.toBool(this.evalExpr(stmt.test, scope))) {
          try {
            this.execStatement(stmt.body, scope);
          } catch (signal) {
            if (signal instanceof BreakSignal) break;
            if (signal instanceof ContinueSignal) continue;
            throw signal;
          }
        }
        return;
      }
      case 'DoWhile': {
        do {
          try {
            this.execStatement(stmt.body, scope);
          } catch (signal) {
            if (signal instanceof BreakSignal) break;
            if (signal instanceof ContinueSignal) continue;
            throw signal;
          }
        } while (this.toBool(this.evalExpr(stmt.test, scope)));
        return;
      }
      case 'For': {
        if (stmt.init) {
          if (stmt.init.type === 'VarDecl') this.execStatement(stmt.init, scope);
          else this.evalExpr(stmt.init, scope);
        }
        for (;;) {
          if (stmt.test && !this.toBool(this.evalExpr(stmt.test, scope))) break;
          try {
            this.execStatement(stmt.body, scope);
          } catch (signal) {
            if (signal instanceof BreakSignal) break;
            if (!(signal instanceof ContinueSignal)) throw signal;
          }
          if (stmt.update) this.evalExpr(stmt.update, scope);
        }
        return;
      }
      case 'Return':
        throw new ReturnSignal(stmt.argument ? this.evalExpr(stmt.argument, scope) : undefined);
      case 'Throw':
        throw new ThrowSignal(this.evalExpr(stmt.argument, scope));
      case 'Break':
        throw new BreakSignal();
      case 'Continue':
        throw new ContinueSignal();
      default:
        throw runtimeError(`Unsupported statement type "${stmt.type}".`);
    }
  }

  /* ---------- expressions ---------- */

  evalExpr(expr, scope) {
    this.step();
    switch (expr.type) {
      case 'Literal':
        return expr.value;
      case 'This':
        return this.docObject;
      case 'RegexLiteral':
        return { __regex: true, source: expr.source, flags: expr.flags, regex: expr.regex };
      case 'Identifier':
        return this.lookupIdentifier(expr.name, scope);
      case 'ArrayLiteral':
        return this.checkArrayLength(expr.elements.map((el) => this.evalExpr(el, scope)));
      case 'Unary': {
        if (expr.op === 'typeof') {
          let val;
          try {
            val = this.evalExpr(expr.argument, scope);
          } catch (error) {
            if (error instanceof JsError && error.kind === 'unsupported' && expr.argument.type === 'Identifier') return 'undefined';
            throw error;
          }
          return this.typeOf(val);
        }
        const val = this.evalExpr(expr.argument, scope);
        if (expr.op === '!') return !this.toBool(val);
        if (expr.op === '-') return -this.toNum(val);
        if (expr.op === '+') return this.toNum(val);
        throw runtimeError(`Unsupported unary operator "${expr.op}".`);
      }
      case 'Update': {
        const oldVal = this.toNum(this.evalTarget(expr.argument, scope));
        const newVal = expr.op === '++' ? oldVal + 1 : oldVal - 1;
        this.assignTarget(expr.argument, newVal, scope);
        return expr.prefix ? newVal : oldVal;
      }
      case 'Logical': {
        const left = this.evalExpr(expr.left, scope);
        if (expr.op === '&&') return this.toBool(left) ? this.evalExpr(expr.right, scope) : left;
        return this.toBool(left) ? left : this.evalExpr(expr.right, scope);
      }
      case 'Binary': {
        const left = this.evalExpr(expr.left, scope);
        const right = this.evalExpr(expr.right, scope);
        return this.applyBinary(expr.op, left, right);
      }
      case 'Conditional':
        return this.toBool(this.evalExpr(expr.test, scope))
          ? this.evalExpr(expr.consequent, scope)
          : this.evalExpr(expr.alternate, scope);
      case 'Assign': {
        let value;
        if (expr.op === '=') {
          value = this.evalExpr(expr.value, scope);
        } else {
          const current = this.toNum(this.evalTarget(expr.target, scope));
          const rhs = this.toNum(this.evalExpr(expr.value, scope));
          if (expr.op === '+=') {
            const rawCurrent = this.evalTarget(expr.target, scope);
            const rawRhs = this.evalExpr(expr.value, scope);
            if (typeof rawCurrent === 'string' || typeof rawRhs === 'string') {
              value = this.checkString(this.toStr(rawCurrent) + this.toStr(rawRhs));
            } else {
              value = this.toNum(rawCurrent) + this.toNum(rawRhs);
            }
          } else if (expr.op === '-=') value = current - rhs;
          else if (expr.op === '*=') value = current * rhs;
          else if (expr.op === '/=') value = current / rhs;
          else if (expr.op === '%=') value = current % rhs;
          else throw runtimeError(`Unsupported assignment operator "${expr.op}".`);
        }
        this.assignTarget(expr.target, value, scope);
        return value;
      }
      case 'Member':
        return this.getProperty(this.evalExpr(expr.object, scope), this.memberKey(expr, scope));
      case 'Call': {
        const args = expr.args.map((a) => this.evalExpr(a, scope));
        this.step();
        if (expr.callee.type === 'Member') {
          const obj = this.evalExpr(expr.callee.object, scope);
          const key = this.memberKey(expr.callee, scope);
          return this.callMethod(obj, key, args);
        }
        if (expr.callee.type === 'Identifier') {
          const fn = this.lookupIdentifier(expr.callee.name, scope);
          if (fn === undefined) throw runtimeError(`"${expr.callee.name}" is not a function.`);
          return this.callFunction(fn, args);
        }
        throw unsupported('Only direct function and method calls are supported.');
      }
      case 'New': {
        if (expr.callee.type !== 'Identifier') throw unsupported('Only new Date(...), new Array(...) and new Error(...) are supported.');
        const name = expr.callee.name;
        const args = expr.args.map((a) => this.evalExpr(a, scope));
        this.step();
        if (name === 'Date') return this.constructDate(args);
        if (name === 'Array') return this.makeArray(args);
        if (name === 'Error' || name === 'TypeError' || name === 'RangeError' || name === 'ReferenceError') {
          return this.makeError(name, args);
        }
        throw unsupported(`The constructor "new ${name}(...)" is not supported.`);
      }
      default:
        throw runtimeError(`Unsupported expression type "${expr.type}".`);
    }
  }

  memberKey(member, scope) {
    if (member.computed) return this.toStr(this.evalExpr(member.property, scope));
    return member.property;
  }

  evalTarget(target, scope) {
    if (target.type === 'Identifier') return this.lookupIdentifier(target.name, scope);
    if (target.type === 'Member') return this.getProperty(this.evalExpr(target.object, scope), this.memberKey(target, scope));
    throw runtimeError('Invalid assignment target.');
  }

  assignTarget(target, value, scope) {
    if (target.type === 'Identifier') {
      this.assignIdentifier(target.name, value, scope);
      return;
    }
    if (target.type === 'Member') {
      const obj = this.evalExpr(target.object, scope);
      const key = this.memberKey(target, scope);
      this.setProperty(obj, key, value);
      return;
    }
    throw runtimeError('Invalid assignment target.');
  }

  applyBinary(op, left, right) {
    switch (op) {
      case '+': {
        if (typeof left === 'string' || typeof right === 'string') {
          return this.checkString(this.toStr(left) + this.toStr(right));
        }
        const ln = this.toNum(left);
        const rn = this.toNum(right);
        return ln + rn;
      }
      case '-': return this.toNum(left) - this.toNum(right);
      case '*': return this.toNum(left) * this.toNum(right);
      case '/': return this.toNum(left) / this.toNum(right);
      case '%': return this.toNum(left) % this.toNum(right);
      case '==': return this.looseEquals(left, right);
      case '!=': return !this.looseEquals(left, right);
      case '===': return left === right;
      case '!==': return left !== right;
      case '<':
      case '<=':
      case '>':
      case '>=': {
        if (typeof left === 'string' && typeof right === 'string') {
          if (op === '<') return left < right;
          if (op === '<=') return left <= right;
          if (op === '>') return left > right;
          return left >= right;
        }
        const ln = this.toNum(left);
        const rn = this.toNum(right);
        if (op === '<') return ln < rn;
        if (op === '<=') return ln <= rn;
        if (op === '>') return ln > rn;
        return ln >= rn;
      }
      default:
        throw runtimeError(`Unsupported operator "${op}".`);
    }
  }
}

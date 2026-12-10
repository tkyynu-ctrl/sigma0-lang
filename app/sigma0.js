/* Σ0 JavaScript port — generation-notation layer of an AI-native language.
 *
 * A faithful port of the Python reference implementation
 * (impl/sigma0/{lexer,parser,checker,interp,errors}.py):
 * symbol notation, type/effect checking by unification, Result (✓/✗)
 * propagation with ≫, fuel-bounded execution, and a runtime effect gate.
 * Error messages, positions, display forms and fuel accounting match the
 * Python version; tests/conformance.mjs verifies this against expected
 * outputs generated from the Python implementation.
 *
 * App host extensions (not in the Python reference):
 *   loc()     : () -> Result<Str,Str>        !io.loc   (mock location)
 *   net(url)  : Str -> Result<Str,Str>       !io.net   (mock fetch)
 *   effect tag "io.loc" is accepted in signatures.
 * read/write exist for checker compatibility but return an Err in the
 * browser (no filesystem); the runtime gate still applies first.
 */

let _lang = "en";
export function setLang(lang) { _lang = (lang === "ja") ? "ja" : "en"; }
export function getLang() { return _lang; }

export class SigmaError extends Error {
  constructor(message, line = null, col = null, ja = null) {
    super(message);
    this._en = message;
    this._ja = ja;
    this.line = line;
    this.col = col;
    // Error's constructor installs an own `message` property; replace it
    // with a getter so the diagnostic language can switch.
    Object.defineProperty(this, "message", {
      get() {
        if (_lang === "ja" && this._ja !== null) return this._ja;
        return this._en;
      },
    });
  }
  format(filename = null) {
    let loc = "";
    if (filename) loc += filename + ":";
    if (this.line !== null) loc += `${this.line}:${this.col}: `;
    else if (loc) loc += " ";
    const prefix = _lang === "ja" ? "エラー" : "error";
    return `${prefix}: ${loc}${this.message}`;
  }
}

/* ---------------- lexer ---------------- */

const SYMBOLS = new Set("≔λ▷▽✓✗≫▸∧∨¬≤≥≠→!?:.,(){}[]<> =+-*/%;".replace(/ /g, ""));

function isDigit(c) { return c >= "0" && c <= "9"; }
function isAlpha(c) { return /[\p{L}]/u.test(c); }
function isAlnum(c) { return /[\p{L}\p{N}]/u.test(c); }

export function tokenize(src) {
  const toks = [];
  let i = 0, line = 1, col = 1;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    if (c === " " || c === "\t" || c === "\r") { i++; col++; continue; }
    if (c === "#") {
      while (i < n && src[i] !== "\n") { i++; col++; }
      continue;
    }
    if (c === "\n") {
      toks.push({ kind: "NEWLINE", value: "\n", line, col });
      i++; line++; col = 1;
      continue;
    }
    const startCol = col;
    if (isDigit(c)) {
      let j = i;
      while (j < n && isDigit(src[j])) j++;
      toks.push({ kind: "INT", value: parseInt(src.slice(i, j), 10), line, col: startCol });
      col += j - i; i = j;
      continue;
    }
    if (c === '"') {
      let j = i + 1;
      const out = [];
      while (j < n && src[j] !== '"') {
        if (src[j] === "\\" && j + 1 < n) {
          const esc = src[j + 1];
          out.push({ n: "\n", t: "\t", '"': '"', "\\": "\\" }[esc] ?? esc);
          j += 2;
        } else if (src[j] === "\n") {
          throw new SigmaError("unterminated string", line, startCol, "文字列が閉じていない");
        } else {
          out.push(src[j]);
          j++;
        }
      }
      if (j >= n) throw new SigmaError("unterminated string", line, startCol, "文字列が閉じていない");
      toks.push({ kind: "STR", value: out.join(""), line, col: startCol });
      col += (j + 1) - i; i = j + 1;
      continue;
    }
    if ((c === "_" || isAlpha(c)) && !SYMBOLS.has(c)) {
      let j = i;
      while (j < n && (src[j] === "_" || isAlnum(src[j])) && !SYMBOLS.has(src[j])) j++;
      toks.push({ kind: "IDENT", value: src.slice(i, j), line, col: startCol });
      col += j - i; i = j;
      continue;
    }
    if (SYMBOLS.has(c)) {
      toks.push({ kind: "SYM", value: c, line, col: startCol });
      i++; col++;
      continue;
    }
    throw new SigmaError(`unknown character '${c}'`, line, col, `未知の文字 '${c}'`);
  }
  toks.push({ kind: "EOF", value: null, line, col });
  return toks;
}

/* ---------------- parser ---------------- */

export const EFFECT_TAGS = new Set([
  "pure", "io.out", "io.fs.read", "io.fs.write", "io.net",
  "io.rand", "io.clock", "io.db", "state",
  "io.loc", // app host extension
]);

function node(kind, line, col, fields) {
  return Object.assign({ kind, line, col }, fields);
}
function typeExpr(kind, fields) {
  return Object.assign({
    kind, name: "", args: [], ret: null, fields: [],
    effects: new Set(), line: 0, col: 0, paren: false,
  }, fields);
}

class Parser {
  constructor(src) {
    this.toks = tokenize(src);
    this.pos = 0;
    this.depth = 0;
  }
  peek(ahead = 0) { return this.toks[Math.min(this.pos + ahead, this.toks.length - 1)]; }
  next() {
    const t = this.toks[this.pos];
    if (this.pos < this.toks.length - 1) this.pos++;
    return t;
  }
  atSym(sym) { const t = this.peek(); return t.kind === "SYM" && t.value === sym; }
  eatSym(sym) { if (this.atSym(sym)) { this.next(); return true; } return false; }
  expectSym(sym) {
    const t = this.peek();
    if (!this.eatSym(sym)) {
      const [en, ja] = this.describe(t);
      throw new SigmaError(`expected '${sym}' but found ${en}`, t.line, t.col,
        `「${sym}」が必要だが ${ja} がある`);
    }
    return t;
  }
  skipNewlines() { while (this.peek().kind === "NEWLINE") this.next(); }
  describe(t) {
    if (t.kind === "EOF") return ["end of input", "入力の終わり"];
    if (t.kind === "NEWLINE") return ["a newline", "改行"];
    const r = typeof t.value === "string" ? `'${t.value}'` : String(t.value);
    return [r, r];
  }

  parseProgram() {
    const stmts = [];
    this.skipNewlines();
    while (this.peek().kind !== "EOF") {
      stmts.push(this.parseStmt());
      const t = this.peek();
      if (t.kind === "NEWLINE" || this.atSym(";")) {
        while (this.peek().kind === "NEWLINE" || this.atSym(";")) this.next();
      } else if (t.kind !== "EOF") {
        const [en, ja] = this.describe(t);
        throw new SigmaError(
          `expected a newline at end of statement but found ${en}`,
          t.line, t.col, `文の終わりには改行が必要だが ${ja} がある`);
      }
    }
    return stmts;
  }

  parseStmt() {
    const t = this.peek();
    if (t.kind === "IDENT") {
      const t2 = this.peek(1);
      if (t2.kind === "SYM" && t2.value === "≔") {
        this.next(); this.next(); this.skipNewlines();
        const body = this.parseExpr();
        return node("Def", t.line, t.col,
          { name: t.value, signature: null, effects: null, body });
      }
      if (t2.kind === "SYM" && t2.value === ":") {
        this.next(); this.next();
        const sig = this.parseType(true);
        let effects = new Set();
        if (this.eatSym("!")) effects = this.parseEffects();
        this.expectSym("≔");
        this.skipNewlines();
        const body = this.parseExpr();
        return node("Def", t.line, t.col,
          { name: t.value, signature: sig, effects, body });
      }
    }
    const expr = this.parseExpr();
    return node("ExprStmt", expr.line, expr.col, { expr });
  }

  parseEffects() {
    const effects = new Set();
    for (;;) {
      const t = this.peek();
      if (t.kind !== "IDENT") {
        throw new SigmaError("expected an effect tag", t.line, t.col, "効果タグが必要");
      }
      const parts = [this.next().value];
      while (this.atSym(".")) {
        this.next();
        const p = this.peek();
        if (p.kind !== "IDENT") {
          throw new SigmaError("malformed effect tag", p.line, p.col, "効果タグの形式が不正");
        }
        parts.push(this.next().value);
      }
      const tag = parts.join(".");
      if (!EFFECT_TAGS.has(tag)) {
        throw new SigmaError(`unknown effect tag ${tag}`, t.line, t.col, `未知の効果タグ ${tag}`);
      }
      if (tag !== "pure") effects.add(tag);
      if (!this.eatSym(",")) break;
    }
    return effects;
  }

  parseType(top = false) {
    const t = this.peek();
    if (this.atSym("(")) {
      this.next();
      const params = [this.parseType()];
      while (this.eatSym(",")) params.push(this.parseType());
      this.expectSym(")");
      if (this.eatSym("→")) {
        const ret = this.parseType();
        return typeExpr("fun", {
          args: params, ret, effects: this.typeEffects(),
          line: t.line, col: t.col, paren: true,
        });
      }
      if (params.length === 1) { params[0].paren = true; return params[0]; }
      throw new SigmaError(
        "tuple types are not supported (parentheses are only for function parameter lists)",
        t.line, t.col, "タプル型は未対応（関数の引数リストとしてのみ使用可）");
    }
    const base = this.parseTypeAtom();
    if (top && this.atSym(",")) {
      const params = [base];
      while (this.eatSym(",")) params.push(this.parseTypeAtom());
      this.expectSym("→");
      const ret = this.parseType();
      return this.funType(params, ret, t);
    }
    if (this.eatSym("→")) {
      const ret = this.parseType();
      return this.funType([base], ret, t);
    }
    return base;
  }

  funType(params, ret, t) {
    let effects = this.typeEffects();
    if (ret.kind === "fun" && !ret.paren) {
      params = params.concat(ret.args);
      effects = new Set([...effects, ...ret.effects]);
      ret = ret.ret;
    }
    return typeExpr("fun", { args: params, ret, effects, line: t.line, col: t.col });
  }

  typeEffects() {
    if (this.eatSym("!")) return this.parseEffects();
    return new Set();
  }

  parseTypeAtom() {
    const t = this.peek();
    if (this.atSym("{")) {
      this.next();
      const fields = [];
      if (!this.atSym("}")) {
        for (;;) {
          const nameTok = this.peek();
          if (nameTok.kind !== "IDENT") {
            throw new SigmaError("expected a field name in record type",
              nameTok.line, nameTok.col, "レコード型のフィールド名が必要");
          }
          this.next();
          this.expectSym(":");
          fields.push([nameTok.value, this.parseType()]);
          if (!this.eatSym(",")) break;
        }
      }
      this.expectSym("}");
      return typeExpr("record", { fields, line: t.line, col: t.col });
    }
    if (this.atSym("(")) return this.parseType();
    if (t.kind !== "IDENT") {
      const [en, ja] = this.describe(t);
      throw new SigmaError(`expected a type but found ${en}`, t.line, t.col,
        `型が必要だが ${ja} がある`);
    }
    this.next();
    const name = t.value;
    if (name[0] === name[0].toLowerCase() && name.length === 1 && isAlpha(name[0])) {
      return typeExpr("var", { name, line: t.line, col: t.col });
    }
    const args = [];
    if (this.eatSym("<")) {
      args.push(this.parseType());
      while (this.eatSym(",")) args.push(this.parseType());
      this.expectSym(">");
    }
    return typeExpr("con", { name, args, line: t.line, col: t.col });
  }

  parseExpr() { return this.parsePipe(); }

  parsePipe() {
    let left = this.parseCond();
    while (this.atSym("▸")) {
      const op = this.next();
      this.skipNewlines();
      const right = this.parseCond();
      if (right.kind === "Call") {
        left = node("Call", right.line, right.col,
          { func: right.func, args: [left].concat(right.args) });
      } else {
        left = node("Call", op.line, op.col, { func: right, args: [left] });
      }
    }
    return left;
  }

  parseCond() {
    const cond = this.parseBind();
    if (this.atSym("?")) {
      const op = this.next();
      this.skipNewlines();
      const then = this.parseExpr();
      this.expectSym(":");
      this.skipNewlines();
      const otherwise = this.parseExpr();
      return node("Cond", op.line, op.col, { cond, then, otherwise });
    }
    return cond;
  }

  parseBind() {
    let left = this.parseOr();
    while (this.atSym("≫")) {
      const op = this.next();
      this.skipNewlines();
      const right = this.atSym("λ") ? this.parseLambda() : this.parseOr();
      left = node("BinOp", op.line, op.col, { op: "≫", left, right });
    }
    return left;
  }

  parseOr() {
    let left = this.parseAnd();
    while (this.atSym("∨")) {
      const op = this.next();
      this.skipNewlines();
      left = node("BinOp", op.line, op.col, { op: "∨", left, right: this.parseAnd() });
    }
    return left;
  }

  parseAnd() {
    let left = this.parseCmp();
    while (this.atSym("∧")) {
      const op = this.next();
      this.skipNewlines();
      left = node("BinOp", op.line, op.col, { op: "∧", left, right: this.parseCmp() });
    }
    return left;
  }

  parseCmp() {
    const left = this.parseAdd();
    const t = this.peek();
    if (t.kind === "SYM" && ["<", ">", "=", "≤", "≥", "≠"].includes(t.value)) {
      this.next();
      this.skipNewlines();
      return node("BinOp", t.line, t.col, { op: t.value, left, right: this.parseAdd() });
    }
    return left;
  }

  parseAdd() {
    let left = this.parseMul();
    while (this.peek().kind === "SYM" && ["+", "-"].includes(this.peek().value)) {
      const op = this.next();
      this.skipNewlines();
      left = node("BinOp", op.line, op.col, { op: op.value, left, right: this.parseMul() });
    }
    return left;
  }

  parseMul() {
    let left = this.parseUnary();
    while (this.peek().kind === "SYM" && ["*", "/", "%"].includes(this.peek().value)) {
      const op = this.next();
      this.skipNewlines();
      left = node("BinOp", op.line, op.col, { op: op.value, left, right: this.parseUnary() });
    }
    return left;
  }

  parseUnary() {
    const t = this.peek();
    if (t.kind === "SYM" && ["¬", "-", "✓", "✗"].includes(t.value)) {
      this.next();
      return node("Unary", t.line, t.col, { op: t.value, operand: this.parseUnary() });
    }
    return this.parsePostfix();
  }

  parsePostfix() {
    let expr = this.parseAtom();
    for (;;) {
      if (this.atSym("(")) {
        const op = this.next();
        this.depth++;
        this.skipNewlines();
        const args = [];
        if (!this.atSym(")")) {
          args.push(this.parseExpr());
          while (this.eatSym(",")) {
            this.skipNewlines();
            args.push(this.parseExpr());
          }
        }
        this.skipNewlines();
        this.expectSym(")");
        this.depth--;
        expr = node("Call", op.line, op.col, { func: expr, args });
      } else if (this.atSym(".")) {
        const op = this.next();
        const nameTok = this.peek();
        if (nameTok.kind !== "IDENT") {
          throw new SigmaError("expected a field name", nameTok.line, nameTok.col,
            "フィールド名が必要");
        }
        this.next();
        expr = node("Field", op.line, op.col, { record: expr, name: nameTok.value });
      } else if (this.atSym("[")) {
        const op = this.next();
        this.depth++;
        this.skipNewlines();
        const index = this.parseExpr();
        this.skipNewlines();
        this.expectSym("]");
        this.depth--;
        expr = node("Index", op.line, op.col, { container: expr, index });
      } else break;
    }
    return expr;
  }

  parseLambda() {
    const op = this.expectSym("λ");
    const params = [];
    while (this.peek().kind === "IDENT") params.push(this.next().value);
    this.expectSym(".");
    this.skipNewlines();
    const body = this.parseExpr();
    return node("Lambda", op.line, op.col, { params, body });
  }

  parseAtom() {
    const t = this.peek();
    if (t.kind === "INT") { this.next(); return node("Lit", t.line, t.col, { value: t.value }); }
    if (t.kind === "STR") { this.next(); return node("Lit", t.line, t.col, { value: t.value }); }
    if (t.kind === "IDENT") {
      this.next();
      if (t.value === "true") return node("Lit", t.line, t.col, { value: true });
      if (t.value === "false") return node("Lit", t.line, t.col, { value: false });
      return node("Var", t.line, t.col, { name: t.value });
    }
    if (this.atSym("λ")) return this.parseLambda();
    if (this.atSym("▷")) {
      const op = this.next();
      this.depth++;
      this.skipNewlines();
      const items = [];
      if (!this.atSym("▽")) {
        items.push(this.parseExpr());
        while (this.eatSym(",")) {
          this.skipNewlines();
          items.push(this.parseExpr());
        }
      }
      this.skipNewlines();
      this.expectSym("▽");
      this.depth--;
      return node("ListLit", op.line, op.col, { items });
    }
    if (this.atSym("{")) {
      const op = this.next();
      this.depth++;
      this.skipNewlines();
      if (this.eatSym("}")) {
        this.depth--;
        return node("MapLit", op.line, op.col, { entries: [] });
      }
      if (this.peek().kind === "IDENT" &&
          this.peek(1).kind === "SYM" && this.peek(1).value === ":") {
        const fields = [];
        for (;;) {
          const nameTok = this.next();
          this.expectSym(":");
          this.skipNewlines();
          fields.push([nameTok.value, this.parseExpr()]);
          this.skipNewlines();
          if (!this.eatSym(",")) break;
          this.skipNewlines();
        }
        this.skipNewlines();
        this.expectSym("}");
        this.depth--;
        return node("RecordLit", op.line, op.col, { fields });
      }
      const entries = [];
      for (;;) {
        const key = this.parseExpr();
        this.expectSym(":");
        this.skipNewlines();
        entries.push([key, this.parseExpr()]);
        this.skipNewlines();
        if (!this.eatSym(",")) break;
        this.skipNewlines();
      }
      this.skipNewlines();
      this.expectSym("}");
      this.depth--;
      return node("MapLit", op.line, op.col, { entries });
    }
    if (this.atSym("(")) {
      this.next();
      this.depth++;
      this.skipNewlines();
      const expr = this.parseExpr();
      this.skipNewlines();
      this.expectSym(")");
      this.depth--;
      return expr;
    }
    const [en, ja] = this.describe(t);
    throw new SigmaError(`expected an expression but found ${en}`, t.line, t.col,
      `式が必要だが ${ja} がある`);
  }
}

export function parse(src) { return new Parser(src).parseProgram(); }

/* ---------------- checker ---------------- */

let _tvarCounter = 0;
class TVar { constructor() { this.id = ++_tvarCounter; this.link = null; } }
class TCon { constructor(name, args = []) { this.name = name; this.args = args; } }
class TRecord { constructor(fields = {}) { this.fields = Object.assign({}, fields); } }
class TFun {
  constructor(params, ret, effects = new Set()) {
    this.params = params; this.ret = ret; this.effects = new Set(effects);
  }
}
const INT = () => new TCon("Int");
const STR = () => new TCon("Str");
const BOOL = () => new TCon("Bool");
const UNIT_T = () => new TCon("Unit");

function prune(t) {
  while (t instanceof TVar && t.link !== null) t = t.link;
  return t;
}

export function showType(t) {
  t = prune(t);
  if (t instanceof TVar) return "a";
  if (t instanceof TCon) {
    if (t.args.length) return `${t.name}<${t.args.map(showType).join(", ")}>`;
    return t.name;
  }
  if (t instanceof TRecord) {
    const inner = Object.keys(t.fields).sort()
      .map(k => `${k}: ${showType(t.fields[k])}`).join(", ");
    return "{" + inner + "}";
  }
  if (t instanceof TFun) {
    const params = t.params.map(showType).join(", ");
    const eff = t.effects.size ? " !" + [...t.effects].sort().join(",") : " !pure";
    return `(${params})→${showType(t.ret)}${eff}`;
  }
  return "?";
}

function occurs(v, t) {
  t = prune(t);
  if (t === v) return true;
  if (t instanceof TCon) return t.args.some(a => occurs(v, a));
  if (t instanceof TRecord) return Object.values(t.fields).some(a => occurs(v, a));
  if (t instanceof TFun) {
    return t.params.some(p => occurs(v, p)) || occurs(v, t.ret);
  }
  return false;
}

function unify(a, b, nd, what = "type", whatJa = "型") {
  a = prune(a); b = prune(b);
  if (a === b) return;
  if (a instanceof TVar) {
    if (occurs(a, b)) {
      throw new SigmaError(`cyclic ${what}: ${showType(b)}`, nd.line, nd.col,
        `${whatJa}が循環している: ${showType(b)}`);
    }
    a.link = b;
    return;
  }
  if (b instanceof TVar) { unify(b, a, nd, what, whatJa); return; }
  if (a instanceof TCon && b instanceof TCon && a.name === b.name &&
      a.args.length === b.args.length) {
    a.args.forEach((x, i) => unify(x, b.args[i], nd, what, whatJa));
    return;
  }
  if (a instanceof TRecord && b instanceof TRecord) {
    for (const [name, ft] of Object.entries(b.fields)) {
      if (name in a.fields) {
        unify(a.fields[name], ft, nd, `type of field ${name}`, `フィールド ${name} の型`);
      } else {
        a.fields[name] = ft;
      }
    }
    b.fields = a.fields;
    return;
  }
  if (a instanceof TFun && b instanceof TFun && a.params.length === b.params.length) {
    a.params.forEach((x, i) => unify(x, b.params[i], nd, what, whatJa));
    unify(a.ret, b.ret, nd, what, whatJa);
    const merged = new Set([...a.effects, ...b.effects]);
    a.effects = merged;
    b.effects = merged;
    return;
  }
  throw new SigmaError(
    `type mismatch (${what}): ${showType(a)} vs ${showType(b)}`,
    nd.line, nd.col, `${whatJa}が一致しない: ${showType(a)} と ${showType(b)}`);
}

export const ALIASES = {
  "表示": "show", "範囲": "range", "写す": "map", "選ぶ": "filter",
  "畳む": "fold", "合計": "sum", "文字列": "str", "分割": "split",
  "引く": "get", "置く": "put",
};

function builtinEnv() {
  const k1 = new TVar(), v1 = new TVar();
  const k2 = new TVar(), v2 = new TVar();
  const k3 = new TVar(), v3 = new TVar();
  const aSort = new TVar(), aRev = new TVar(), aApp = new TVar();
  return {
    show: ["normal", new TFun([new TVar()], UNIT_T(), new Set(["io.out"]))],
    range: ["normal", new TFun([INT(), INT()], new TCon("List", [INT()]))],
    sum: ["normal", new TFun([new TCon("List", [INT()])], INT())],
    str: ["normal", new TFun([new TVar()], STR())],
    split: ["normal", new TFun([STR(), STR()], new TCon("List", [STR()]))],
    get: ["normal", new TFun([new TCon("Map", [k1, v1]), k1, v1], v1)],
    put: ["normal", new TFun([new TCon("Map", [k2, v2]), k2, v2],
      new TCon("Map", [k2, v2]))],
    keys: ["normal", new TFun([new TCon("Map", [k3, v3])], new TCon("List", [k3]))],
    read: ["normal", new TFun([STR()], new TCon("Result", [STR(), STR()]),
      new Set(["io.fs.read"]))],
    write: ["normal", new TFun([STR(), STR()],
      new TCon("Result", [UNIT_T(), STR()]), new Set(["io.fs.write"]))],
    chars: ["normal", new TFun([STR()], new TCon("List", [STR()]))],
    join: ["normal", new TFun([new TCon("List", [STR()]), STR()], STR())],
    sort: ["normal", new TFun([new TCon("List", [aSort])], new TCon("List", [aSort]))],
    reverse: ["normal", new TFun([new TCon("List", [aRev])], new TCon("List", [aRev]))],
    append: ["normal", new TFun([new TCon("List", [aApp]), aApp],
      new TCon("List", [aApp]))],
    abs: ["normal", new TFun([INT()], INT())],
    // App host extensions (mock capabilities, gated by io.loc / io.net).
    loc: ["normal", new TFun([], new TCon("Result", [STR(), STR()]),
      new Set(["io.loc"]))],
    net: ["normal", new TFun([STR()], new TCon("Result", [STR(), STR()]),
      new Set(["io.net"]))],
    map: ["map", null],
    filter: ["filter", null],
    fold: ["fold", null],
    len: ["len", null],
    contains: ["contains", null],
  };
}

const KNOWN_TYPES = { Int: 0, Str: 0, Bool: 0, Unit: 0, List: 1, Map: 2, Result: 2 };

function instantiate(t, mapping = new Map()) {
  t = prune(t);
  if (t instanceof TVar) {
    if (!mapping.has(t.id)) mapping.set(t.id, new TVar());
    return mapping.get(t.id);
  }
  if (t instanceof TCon) {
    return new TCon(t.name, t.args.map(a => instantiate(a, mapping)));
  }
  if (t instanceof TRecord) {
    const fields = {};
    for (const [k, v] of Object.entries(t.fields)) fields[k] = instantiate(v, mapping);
    return new TRecord(fields);
  }
  if (t instanceof TFun) {
    return new TFun(t.params.map(p => instantiate(p, mapping)),
      instantiate(t.ret, mapping), t.effects);
  }
  return t;
}

export class Checker {
  constructor() {
    this.builtins = builtinEnv();
    this.env = {};           // name -> type (user definitions)
    this.topEffects = new Set();
    this.allEffects = new Set(); // top-level + every definition body (app extension)
  }

  resolveType(te, tvars) {
    if (te.kind === "var") {
      if (!(te.name in tvars)) tvars[te.name] = new TVar();
      return tvars[te.name];
    }
    if (te.kind === "con") {
      if (!(te.name in KNOWN_TYPES)) {
        throw new SigmaError(`unknown type ${te.name}`, te.line, te.col,
          `未知の型 ${te.name}`);
      }
      if (te.args.length !== KNOWN_TYPES[te.name]) {
        throw new SigmaError(
          `type ${te.name} takes ${KNOWN_TYPES[te.name]} type argument(s)`,
          te.line, te.col, `型 ${te.name} の型引数は ${KNOWN_TYPES[te.name]} 個必要`);
      }
      return new TCon(te.name, te.args.map(a => this.resolveType(a, tvars)));
    }
    if (te.kind === "record") {
      const fields = {};
      for (const [name, ft] of te.fields) fields[name] = this.resolveType(ft, tvars);
      return new TRecord(fields);
    }
    if (te.kind === "fun") {
      return new TFun(te.args.map(p => this.resolveType(p, tvars)),
        this.resolveType(te.ret, tvars), te.effects);
    }
    throw new SigmaError("invalid type expression", te.line, te.col, "不正な型式");
  }

  checkProgram(stmts) {
    const sigTypes = {};
    for (const st of stmts) {
      if (st.kind === "Def") {
        if (st.name in this.env) {
          throw new SigmaError(`duplicate definition ${st.name}`, st.line, st.col,
            `定義 ${st.name} が重複している`);
        }
        if (st.signature !== null) {
          const t = this.resolveType(st.signature, {});
          sigTypes[st.name] = t;
          this.env[st.name] = t;
        } else {
          this.env[st.name] = new TVar();
        }
      }
    }
    for (const st of stmts) {
      if (st.kind === "Def") {
        let [bodyType, effects] = this.checkExpr(st.body, {});
        if (prune(bodyType) instanceof TFun) {
          effects = new Set([...effects, ...prune(bodyType).effects]);
        }
        for (const e of effects) this.allEffects.add(e);
        if (st.name in sigTypes) {
          const declared = new Set(st.effects);
          const sigPruned = prune(sigTypes[st.name]);
          if (sigPruned instanceof TFun) {
            for (const e of sigPruned.effects) declared.add(e);
          }
          unify(sigTypes[st.name], bodyType, st,
            `type of definition ${st.name}`, `定義 ${st.name} の型`);
          const extra = [...effects].filter(e => !declared.has(e)).sort();
          if (extra.length) {
            throw new SigmaError(
              `definition ${st.name} uses undeclared effect(s): ` +
              `${extra.join(", ")} (declared: ` +
              `${[...declared].sort().join(", ") || "pure"})`,
              st.line, st.col,
              `定義 ${st.name} は宣言外の効果を使う: ${extra.join(", ")}` +
              `（宣言: ${[...declared].sort().join(", ") || "pure"}）`);
          }
        } else {
          unify(this.env[st.name], bodyType, st,
            `type of definition ${st.name}`, `定義 ${st.name} の型`);
        }
      } else {
        const [, effects] = this.checkExpr(st.expr, {});
        for (const e of effects) { this.topEffects.add(e); this.allEffects.add(e); }
      }
    }
    return this.topEffects;
  }

  checkExpr(nd, local) {
    switch (nd.kind) {
      case "Lit": {
        if (typeof nd.value === "boolean") return [BOOL(), new Set()];
        if (typeof nd.value === "number") return [INT(), new Set()];
        return [STR(), new Set()];
      }
      case "Var": {
        if (nd.name in local) return [local[nd.name], new Set()];
        if (nd.name in this.env) return [this.env[nd.name], new Set()];
        const name = ALIASES[nd.name] ?? nd.name;
        if (name in this.builtins) {
          const [kind, t] = this.builtins[name];
          if (kind !== "normal") {
            throw new SigmaError(
              `builtin ${nd.name} can only be used as a call`,
              nd.line, nd.col, `組み込み ${nd.name} は呼び出し形式でのみ使える`);
          }
          return [instantiate(t), new Set()];
        }
        throw new SigmaError(`undefined name ${nd.name}`, nd.line, nd.col,
          `未定義の名前 ${nd.name}`);
      }
      case "Lambda": {
        const inner = Object.assign({}, local);
        const params = [];
        for (const name of nd.params) {
          const v = new TVar();
          inner[name] = v;
          params.push(v);
        }
        const [bodyType, effects] = this.checkExpr(nd.body, inner);
        return [new TFun(params, bodyType, effects), new Set()];
      }
      case "Call":
        return this.checkCall(nd, local);
      case "Cond": {
        const [ct, ce] = this.checkExpr(nd.cond, local);
        unify(ct, BOOL(), nd, "type of condition", "条件の型");
        const [tt, te] = this.checkExpr(nd.then, local);
        const [et, ee] = this.checkExpr(nd.otherwise, local);
        unify(tt, et, nd, "type of conditional branches", "条件分岐の型");
        return [tt, new Set([...ce, ...te, ...ee])];
      }
      case "BinOp":
        return this.checkBinop(nd, local);
      case "Unary": {
        const [t, e] = this.checkExpr(nd.operand, local);
        if (nd.op === "¬") {
          unify(t, BOOL(), nd, "operand type of ¬", "¬ の被演算子の型");
          return [BOOL(), e];
        }
        if (nd.op === "-") {
          unify(t, INT(), nd, "operand type of -", "- の被演算子の型");
          return [INT(), e];
        }
        if (nd.op === "✓") return [new TCon("Result", [t, new TVar()]), e];
        if (nd.op === "✗") return [new TCon("Result", [new TVar(), t]), e];
        break;
      }
      case "ListLit": {
        const elem = new TVar();
        const effects = new Set();
        for (const item of nd.items) {
          const [t, e] = this.checkExpr(item, local);
          unify(elem, t, item, "list element type", "リスト要素の型");
          for (const x of e) effects.add(x);
        }
        return [new TCon("List", [elem]), effects];
      }
      case "RecordLit": {
        const fields = {};
        const effects = new Set();
        for (const [name, expr] of nd.fields) {
          if (name in fields) {
            throw new SigmaError(`duplicate field ${name}`, nd.line, nd.col,
              `フィールド ${name} が重複している`);
          }
          const [t, e] = this.checkExpr(expr, local);
          fields[name] = t;
          for (const x of e) effects.add(x);
        }
        return [new TRecord(fields), effects];
      }
      case "MapLit": {
        const kt = new TVar(), vt = new TVar();
        const effects = new Set();
        for (const [keyExpr, valExpr] of nd.entries) {
          const [k, e1] = this.checkExpr(keyExpr, local);
          const [v, e2] = this.checkExpr(valExpr, local);
          unify(kt, k, keyExpr, "map key type", "マップのキー型");
          unify(vt, v, valExpr, "map value type", "マップの値型");
          for (const x of [...e1, ...e2]) effects.add(x);
        }
        return [new TCon("Map", [kt, vt]), effects];
      }
      case "Field": {
        const [t, e] = this.checkExpr(nd.record, local);
        const pt = prune(t);
        if (pt instanceof TVar) {
          const ft = new TVar();
          pt.link = new TRecord({ [nd.name]: ft });
          return [ft, e];
        }
        if (pt instanceof TRecord) {
          if (!(nd.name in pt.fields)) pt.fields[nd.name] = new TVar();
          return [pt.fields[nd.name], e];
        }
        throw new SigmaError(
          `cannot access field ${nd.name} of non-record value ${showType(pt)}`,
          nd.line, nd.col,
          `レコードでない値 ${showType(pt)} のフィールド ${nd.name} は参照できない`);
      }
      case "Index": {
        const [t, e] = this.checkExpr(nd.container, local);
        const [it, ie] = this.checkExpr(nd.index, local);
        unify(it, INT(), nd, "index type", "添字の型");
        const pt = prune(t);
        const effects = new Set([...e, ...ie]);
        if (pt instanceof TVar) {
          const elem = new TVar();
          pt.link = new TCon("List", [elem]);
          return [elem, effects];
        }
        if (pt instanceof TCon && pt.name === "List") return [pt.args[0], effects];
        if (pt instanceof TCon && pt.name === "Str") return [STR(), effects];
        throw new SigmaError(
          `indexing only works on List or Str: ${showType(pt)}`,
          nd.line, nd.col, `添字は List か Str にのみ使える: ${showType(pt)}`);
      }
    }
    throw new SigmaError("unknown syntax node", nd.line, nd.col, "未知の構文ノード");
  }

  checkCall(nd, local) {
    const funcName = nd.func.kind === "Var"
      ? (ALIASES[nd.func.name] ?? nd.func.name) : null;
    if (nd.func.kind === "Var" && !(nd.func.name in local) &&
        !(nd.func.name in this.env) && funcName in this.builtins) {
      const [kind] = this.builtins[funcName];
      if (kind !== "normal") return this.checkBuiltinSpecial(kind, nd, local);
    }
    const [funcType, effects0] = this.checkExpr(nd.func, local);
    const effects = new Set(effects0);
    const argTypes = [];
    for (const arg of nd.args) {
      const [t, e] = this.checkExpr(arg, local);
      argTypes.push(t);
      for (const x of e) effects.add(x);
      const pt = prune(t);
      if (pt instanceof TFun) for (const x of pt.effects) effects.add(x);
    }
    const ft = prune(funcType);
    if (ft instanceof TVar) {
      const ret = new TVar();
      ft.link = new TFun(argTypes, ret, new Set(["unknown"]));
      effects.add("unknown");
      return [ret, effects];
    }
    if (!(ft instanceof TFun)) {
      throw new SigmaError(`${showType(ft)} is not a function`, nd.line, nd.col,
        `${showType(ft)} は関数ではないため呼び出せない`);
    }
    if (ft.params.length !== argTypes.length) {
      throw new SigmaError(
        `wrong number of arguments: expected ${ft.params.length}, got ${argTypes.length}`,
        nd.line, nd.col,
        `引数の数が合わない: ${ft.params.length} 個必要だが ${argTypes.length} 個渡された`);
    }
    ft.params.forEach((param, i) =>
      unify(param, argTypes[i], nd, "argument type", "引数の型"));
    for (const x of ft.effects) effects.add(x);
    return [ft.ret, effects];
  }

  checkBuiltinSpecial(kind, nd, local) {
    const name = nd.func.name;
    const arity = { map: 2, filter: 2, fold: 3, len: 1, contains: 2 }[kind];
    if (nd.args.length !== arity) {
      throw new SigmaError(`${name} takes ${arity} argument(s)`, nd.line, nd.col,
        `${name} の引数は ${arity} 個必要`);
    }
    if (kind === "len") {
      const [t, e] = this.checkExpr(nd.args[0], local);
      const pt = prune(t);
      if (pt instanceof TVar) pt.link = new TCon("List", [new TVar()]);
      else if (!(pt instanceof TCon && (pt.name === "List" || pt.name === "Str"))) {
        throw new SigmaError(`len only works on List or Str: ${showType(pt)}`,
          nd.line, nd.col, `len は List か Str にのみ使える: ${showType(pt)}`);
      }
      return [INT(), e];
    }
    if (kind === "contains") {
      const [t, e] = this.checkExpr(nd.args[0], local);
      const [xt, xe] = this.checkExpr(nd.args[1], local);
      const pt = prune(t);
      if (pt instanceof TVar) pt.link = new TCon("List", [xt]);
      else if (pt instanceof TCon && pt.name === "List") {
        unify(pt.args[0], xt, nd, "element type of contains", "contains の要素の型");
      } else if (pt instanceof TCon && pt.name === "Str") {
        unify(xt, STR(), nd, "substring type of contains", "contains の部分文字列の型");
      } else {
        throw new SigmaError(
          `contains only works on List or Str: ${showType(pt)}`,
          nd.line, nd.col, `contains は List か Str にのみ使える: ${showType(pt)}`);
      }
      return [BOOL(), new Set([...e, ...xe])];
    }
    const [fType, effects0] = this.checkExpr(nd.args[0], local);
    const effects = new Set(effects0);
    let ft = prune(fType);
    if (ft instanceof TVar) {
      const nparams = kind === "fold" ? 2 : 1;
      ft = new TFun(Array.from({ length: nparams }, () => new TVar()),
        new TVar(), new Set(["unknown"]));
      fType.link = ft;
    }
    if (!(ft instanceof TFun)) {
      throw new SigmaError(`first argument of ${name} must be a function`,
        nd.line, nd.col, `${name} の第1引数は関数でなければならない`);
    }
    for (const x of ft.effects) effects.add(x);
    if (kind === "map") {
      if (ft.params.length !== 1) {
        throw new SigmaError("function passed to map must take 1 argument",
          nd.line, nd.col, "map に渡す関数は1引数でなければならない");
      }
      const [xsType, e] = this.checkExpr(nd.args[1], local);
      unify(xsType, new TCon("List", [ft.params[0]]), nd,
        "list type of map", "map のリスト型");
      return [new TCon("List", [ft.ret]), new Set([...effects, ...e])];
    }
    if (kind === "filter") {
      if (ft.params.length !== 1) {
        throw new SigmaError("function passed to filter must take 1 argument",
          nd.line, nd.col, "filter に渡す関数は1引数でなければならない");
      }
      unify(ft.ret, BOOL(), nd, "return type of filter predicate",
        "filter の述語の戻り型");
      const [xsType, e] = this.checkExpr(nd.args[1], local);
      unify(xsType, new TCon("List", [ft.params[0]]), nd,
        "list type of filter", "filter のリスト型");
      return [new TCon("List", [ft.params[0]]), new Set([...effects, ...e])];
    }
    // fold
    if (ft.params.length !== 2) {
      throw new SigmaError("function passed to fold must take 2 arguments",
        nd.line, nd.col, "fold に渡す関数は2引数でなければならない");
    }
    const [initType, e1] = this.checkExpr(nd.args[1], local);
    const [xsType, e2] = this.checkExpr(nd.args[2], local);
    unify(ft.params[0], initType, nd, "initial value type of fold", "fold の初期値の型");
    unify(ft.ret, initType, nd, "return type of fold", "fold の戻り型");
    unify(xsType, new TCon("List", [ft.params[1]]), nd,
      "list type of fold", "fold のリスト型");
    return [initType, new Set([...effects, ...e1, ...e2])];
  }

  checkBinop(nd, local) {
    if (nd.op === "≫") {
      const [lt, le] = this.checkExpr(nd.left, local);
      const [rt, re] = this.checkExpr(nd.right, local);
      const a = new TVar(), err = new TVar(), b = new TVar();
      unify(lt, new TCon("Result", [a, err]), nd,
        "left operand type of ≫", "≫ の左辺の型");
      const rft = prune(rt);
      if (rft instanceof TVar) {
        rft.link = new TFun([a], new TCon("Result", [b, err]), new Set(["unknown"]));
        return [new TCon("Result", [b, err]),
          new Set([...le, ...re, "unknown"])];
      }
      if (!(rft instanceof TFun) || rft.params.length !== 1) {
        throw new SigmaError("right side of ≫ must be a 1-argument function",
          nd.line, nd.col, "≫ の右辺は1引数関数でなければならない");
      }
      unify(rft.params[0], a, nd, "argument type of ≫ function", "≫ の関数の引数型");
      unify(rft.ret, new TCon("Result", [b, err]), nd,
        "return type of ≫ function", "≫ の関数の戻り型");
      return [new TCon("Result", [b, err]),
        new Set([...le, ...re, ...rft.effects])];
    }
    const [lt, le] = this.checkExpr(nd.left, local);
    const [rt, re] = this.checkExpr(nd.right, local);
    const effects = new Set([...le, ...re]);
    if (nd.op === "∧" || nd.op === "∨") {
      unify(lt, BOOL(), nd, `left operand type of ${nd.op}`, `${nd.op} の左辺の型`);
      unify(rt, BOOL(), nd, `right operand type of ${nd.op}`, `${nd.op} の右辺の型`);
      return [BOOL(), effects];
    }
    if (nd.op === "+") {
      unify(lt, rt, nd, "operand types of +", "+ の両辺の型");
      const pt = prune(lt);
      if (pt instanceof TCon && !["Int", "Str", "List"].includes(pt.name)) {
        throw new SigmaError(`+ only works on Int / Str / List: ${showType(pt)}`,
          nd.line, nd.col, `+ は Int / Str / List にのみ使える: ${showType(pt)}`);
      }
      if (pt instanceof TRecord || pt instanceof TFun) {
        throw new SigmaError(`+ cannot be used on ${showType(pt)}`,
          nd.line, nd.col, `+ は ${showType(pt)} には使えない`);
      }
      return [lt, effects];
    }
    if (["-", "*", "/", "%"].includes(nd.op)) {
      unify(lt, INT(), nd, `left operand type of ${nd.op}`, `${nd.op} の左辺の型`);
      unify(rt, INT(), nd, `right operand type of ${nd.op}`, `${nd.op} の右辺の型`);
      return [INT(), effects];
    }
    if (["<", ">", "≤", "≥"].includes(nd.op)) {
      unify(lt, rt, nd, `operand types of ${nd.op}`, `${nd.op} の両辺の型`);
      const pt = prune(lt);
      if (pt instanceof TCon && !["Int", "Str"].includes(pt.name)) {
        throw new SigmaError(`${nd.op} only works on Int / Str: ${showType(pt)}`,
          nd.line, nd.col, `${nd.op} は Int / Str にのみ使える: ${showType(pt)}`);
      }
      return [BOOL(), effects];
    }
    if (nd.op === "=" || nd.op === "≠") {
      unify(lt, rt, nd, `operand types of ${nd.op}`, `${nd.op} の両辺の型`);
      return [BOOL(), effects];
    }
    throw new SigmaError(`unknown operator ${nd.op}`, nd.line, nd.col,
      `未知の演算子 ${nd.op}`);
  }
}

export function check(stmts) {
  return new Checker().checkProgram(stmts);
}

/* ---------------- interpreter ---------------- */

export class Ok { constructor(value) { this.value = value; } }
export class Err { constructor(value) { this.value = value; } }
class Unit {}
export const UNIT = new Unit();
class Closure {
  constructor(params, body, env) { this.params = params; this.body = body; this.env = env; }
}
class Builtin {
  constructor(name, fn, effect = null) { this.name = name; this.fn = fn; this.effect = effect; }
}
export class Record {
  constructor(entries) { this.map = new Map(entries); }
}

function isIdentifierStr(s) {
  return /^[\p{L}_][\p{L}\p{N}_]*$/u.test(s);
}

export function display(value, top = false) {
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") return String(value);
  if (typeof value === "string") return top ? value : `"${value}"`;
  if (value instanceof Unit) return "unit";
  if (value instanceof Ok) return "✓" + display(value.value);
  if (value instanceof Err) return "✗" + display(value.value);
  if (Array.isArray(value)) {
    return "▷" + value.map(v => display(v)).join(", ") + "▽";
  }
  if (value instanceof Record) {
    const keys = [...value.map.keys()];
    if (keys.length && keys.every(k =>
        typeof k === "string" && isIdentifierStr(k) && !/^[0-9]/.test(k))) {
      const inner = keys.map(k => `${k}: ${display(value.map.get(k))}`).join(", ");
      return "{" + inner + "}";
    }
    return displayMap(value.map);
  }
  if (value instanceof Map) return displayMap(value);
  if (value instanceof Closure || value instanceof Builtin) return "<function>";
  return String(value);
}

function displayMap(map) {
  if (map.size === 0) return "{}";
  const keys = [...map.keys()].sort((a, b) => {
    const sa = String(a), sb = String(b);
    return sa < sb ? -1 : sa > sb ? 1 : 0;
  });
  const inner = keys.map(k => `${display(k)}: ${display(map.get(k))}`).join(", ");
  return "{" + inner + "}";
}

export function deepEqual(a, b) {
  if (a === b) return true;
  if (a instanceof Ok && b instanceof Ok) return deepEqual(a.value, b.value);
  if (a instanceof Err && b instanceof Err) return deepEqual(a.value, b.value);
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((v, i) => deepEqual(v, b[i]));
  }
  const am = a instanceof Record ? a.map : a;
  const bm = b instanceof Record ? b.map : b;
  if (am instanceof Map && bm instanceof Map) {
    if (am.size !== bm.size) return false;
    for (const [k, v] of am) {
      let found = false;
      for (const [k2, v2] of bm) {
        if (deepEqual(k, k2)) { found = deepEqual(v, v2); break; }
      }
      if (!found) return false;
    }
    return true;
  }
  return false;
}

export class Interpreter {
  constructor({ allowedEffects = new Set(["io.out"]), fuel = 1_000_000,
                out = null, host = {} } = {}) {
    this.allowed = new Set(allowedEffects);
    this.fuel = fuel;
    this.initialFuel = fuel;
    this.output = [];
    this.out = out; // optional callback(line)
    this.host = host; // { loc: () => string, net: (url) => string } mocks
    this.globals = {};
    this.builtins = this.makeBuiltins();
  }

  gate(effect, nd) {
    if (effect && !this.allowed.has(effect)) {
      throw new SigmaError(
        `effect ${effect} is not allowed (pass --allow ${effect} to permit it)`,
        nd.line, nd.col,
        `効果 ${effect} は許可されていない（--allow ${effect} で許可できる）`);
    }
  }

  makeBuiltins() {
    const show = (args, nd) => {
      this.gate("io.out", nd);
      const line = display(args[0], true);
      this.output.push(line);
      if (this.out) this.out(line);
      return UNIT;
    };
    const range = (args, nd) => {
      const [lo, hi] = args;
      if (hi - lo > 10_000_000) {
        throw new SigmaError("range is too large", nd.line, nd.col, "range が大きすぎる");
      }
      const out = [];
      for (let x = lo; x <= hi; x++) out.push(x); // inclusive at both ends
      return out;
    };
    const map = (args, nd) => args[1].map(x => this.callValue(args[0], [x], nd));
    const filter = (args, nd) =>
      args[1].filter(x => this.callValue(args[0], [x], nd) === true);
    const fold = (args, nd) => {
      let acc = args[1];
      for (const x of args[2]) acc = this.callValue(args[0], [acc, x], nd);
      return acc;
    };
    const read = (args, nd) => {
      this.gate("io.fs.read", nd);
      return new Err("file access is not available in the browser");
    };
    const write = (args, nd) => {
      this.gate("io.fs.write", nd);
      return new Err("file access is not available in the browser");
    };
    const sort = (args, nd) => {
      const xs = [...args[0]];
      const kind = v => typeof v === "number" || typeof v === "boolean"
        ? "num" : typeof v === "string" ? "str" : "other";
      if (xs.length > 1 && xs.some(v => kind(v) !== kind(xs[0]) || kind(v) === "other")) {
        throw new SigmaError("sort elements are not mutually comparable",
          nd.line, nd.col, "sort の要素同士を比較できない");
      }
      xs.sort((a, b) => {
        const x = typeof a === "boolean" ? Number(a) : a;
        const y = typeof b === "boolean" ? Number(b) : b;
        return x < y ? -1 : x > y ? 1 : 0;
      });
      return xs;
    };
    const join = (args, nd) => {
      if (!Array.isArray(args[0]) || args[0].some(v => typeof v !== "string") ||
          typeof args[1] !== "string") {
        throw new SigmaError(
          "join expects a list of strings and a string separator",
          nd.line, nd.col, "join は文字列リストと文字列の区切りが必要");
      }
      return args[0].join(args[1]);
    };
    const split = (args, nd) => {
      if (args[1] === "") {
        throw new SigmaError("empty separator", nd.line, nd.col, "区切り文字が空");
      }
      return args[0].split(args[1]);
    };
    const loc = (args, nd) => {
      this.gate("io.loc", nd);
      const place = this.host.loc ? this.host.loc()
        : "Tokyo Station (35.6812, 139.7671) — mock";
      return new Ok(place);
    };
    const net = (args, nd) => {
      this.gate("io.net", nd);
      const body = this.host.net ? this.host.net(args[0])
        : `mock response for ${args[0]}`;
      return new Ok(body);
    };
    const asMap = v => (v instanceof Record ? v.map : v);
    return {
      show: new Builtin("show", show, "io.out"),
      range: new Builtin("range", range),
      map: new Builtin("map", map),
      filter: new Builtin("filter", filter),
      fold: new Builtin("fold", fold),
      sum: new Builtin("sum", a => a[0].reduce((x, y) => x + y, 0)),
      str: new Builtin("str", a => display(a[0], true)),
      split: new Builtin("split", split),
      get: new Builtin("get", a => {
        const m = asMap(a[0]);
        return m.has(a[1]) ? m.get(a[1]) : a[2];
      }),
      put: new Builtin("put", a => {
        const m = new Map(asMap(a[0]));
        m.set(a[1], a[2]);
        return m;
      }),
      keys: new Builtin("keys", a =>
        [...asMap(a[0]).keys()].sort((x, y) => {
          const sx = String(x), sy = String(y);
          return sx < sy ? -1 : sx > sy ? 1 : 0;
        })),
      len: new Builtin("len", a =>
        typeof a[0] === "string" ? [...a[0]].length : a[0].length),
      chars: new Builtin("chars", a => [...a[0]]),
      join: new Builtin("join", join),
      sort: new Builtin("sort", sort),
      reverse: new Builtin("reverse", a => [...a[0]].reverse()),
      contains: new Builtin("contains", a =>
        typeof a[0] === "string" ? a[0].includes(a[1])
          : a[0].some(v => deepEqual(v, a[1]))),
      append: new Builtin("append", a => [...a[0], a[1]]),
      abs: new Builtin("abs", a => Math.abs(a[0])),
      read: new Builtin("read", read, "io.fs.read"),
      write: new Builtin("write", write, "io.fs.write"),
      loc: new Builtin("loc", loc, "io.loc"),
      net: new Builtin("net", net, "io.net"),
    };
  }

  runProgram(stmts) {
    const results = [];
    for (const st of stmts) {
      if (st.kind === "Def") {
        this.globals[st.name] = this.evalNode(st.body, this.globals);
      } else {
        results.push(this.evalNode(st.expr, this.globals));
      }
    }
    return results;
  }

  callValue(func, args, nd) {
    this.burn(nd);
    if (func instanceof Builtin) return func.fn(args, nd);
    if (func instanceof Closure) {
      if (func.params.length !== args.length) {
        throw new SigmaError(
          `wrong number of arguments: expected ${func.params.length}, got ${args.length}`,
          nd.line, nd.col,
          `引数の数が合わない: ${func.params.length} 個必要だが ${args.length} 個渡された`);
      }
      const env = Object.assign({}, func.env);
      func.params.forEach((p, i) => { env[p] = args[i]; });
      return this.evalNode(func.body, env);
    }
    throw new SigmaError("attempted to call a non-function value",
      nd.line, nd.col, "関数でない値を呼び出そうとした");
  }

  burn(nd) {
    this.fuel -= 1;
    if (this.fuel < 0) {
      throw new SigmaError("fuel exhausted (execution step limit reached)",
        nd.line, nd.col, "実行ステップ上限（fuel）に達した");
    }
  }

  evalNode(nd, env) {
    this.burn(nd);
    switch (nd.kind) {
      case "Lit":
        return nd.value;
      case "Var": {
        if (nd.name in env) return env[nd.name];
        const name = ALIASES[nd.name] ?? nd.name;
        if (name in this.builtins) return this.builtins[name];
        throw new SigmaError(`undefined name ${nd.name}`, nd.line, nd.col,
          `未定義の名前 ${nd.name}`);
      }
      case "Lambda":
        return new Closure(nd.params, nd.body, env);
      case "Call": {
        const func = this.evalNode(nd.func, env);
        const args = nd.args.map(a => this.evalNode(a, env));
        return this.callValue(func, args, nd);
      }
      case "Cond": {
        const branch = this.evalNode(nd.cond, env) === true ? nd.then : nd.otherwise;
        return this.evalNode(branch, env);
      }
      case "BinOp":
        return this.evalBinop(nd, env);
      case "Unary": {
        const v = this.evalNode(nd.operand, env);
        if (nd.op === "¬") return v !== true;
        if (nd.op === "-") return -v;
        if (nd.op === "✓") return new Ok(v);
        if (nd.op === "✗") return new Err(v);
        break;
      }
      case "ListLit":
        return nd.items.map(item => this.evalNode(item, env));
      case "RecordLit":
        return new Record(nd.fields.map(([name, expr]) =>
          [name, this.evalNode(expr, env)]));
      case "MapLit": {
        const m = new Map();
        for (const [k, v] of nd.entries) {
          m.set(this.evalNode(k, env), this.evalNode(v, env));
        }
        return m;
      }
      case "Field": {
        const record = this.evalNode(nd.record, env);
        const m = record instanceof Record ? record.map
          : record instanceof Map ? record : null;
        if (m && m.has(nd.name)) return m.get(nd.name);
        throw new SigmaError(`no such field ${nd.name}`, nd.line, nd.col,
          `フィールド ${nd.name} が無い`);
      }
      case "Index": {
        const container = this.evalNode(nd.container, env);
        const index = this.evalNode(nd.index, env);
        const isStr = typeof container === "string";
        const items = isStr ? [...container] : container;
        if ((!Array.isArray(container) && !isStr) ||
            typeof index !== "number" || !Number.isInteger(index)) {
          throw new SigmaError(
            "indexing expects a list or string and an integer index",
            nd.line, nd.col, "添字はリストか文字列と整数の添字が必要");
        }
        if (!(-items.length <= index && index < items.length)) {
          throw new SigmaError(
            `index out of range: ${index} (length ${items.length})`,
            nd.line, nd.col, `添字が範囲外: ${index}（長さ ${items.length}）`);
        }
        return items[index < 0 ? items.length + index : index];
      }
    }
    throw new SigmaError("unknown syntax node", nd.line, nd.col, "未知の構文ノード");
  }

  evalBinop(nd, env) {
    if (nd.op === "≫") {
      const left = this.evalNode(nd.left, env);
      if (left instanceof Err) return left;
      if (!(left instanceof Ok)) {
        throw new SigmaError("left side of ≫ must be a Result",
          nd.line, nd.col, "≫ の左辺は Result でなければならない");
      }
      const func = this.evalNode(nd.right, env);
      return this.callValue(func, [left.value], nd);
    }
    if (nd.op === "∧") {
      return this.evalNode(nd.left, env) === true &&
        this.evalNode(nd.right, env) === true;
    }
    if (nd.op === "∨") {
      return this.evalNode(nd.left, env) === true ||
        this.evalNode(nd.right, env) === true;
    }
    const left = this.evalNode(nd.left, env);
    const right = this.evalNode(nd.right, env);
    const invalid = () => new SigmaError(
      `invalid operand types for operator ${nd.op}`, nd.line, nd.col,
      `演算子 ${nd.op} の被演算子の型が不正`);
    switch (nd.op) {
      case "+":
        if (typeof left === "number" && typeof right === "number") return left + right;
        if (typeof left === "string" && typeof right === "string") return left + right;
        if (Array.isArray(left) && Array.isArray(right)) return left.concat(right);
        throw invalid();
      case "-": return left - right;
      case "*": return left * right;
      case "/":
        if (right === 0) {
          throw new SigmaError("division by zero", nd.line, nd.col, "0 で割ろうとした");
        }
        return Math.floor(left / right);
      case "%":
        if (right === 0) {
          throw new SigmaError("modulo by zero", nd.line, nd.col, "0 で剰余を取ろうとした");
        }
        return ((left % right) + right) % right;
      case "<": case ">": case "≤": case "≥": {
        const okTypes = (typeof left === "number" && typeof right === "number") ||
          (typeof left === "string" && typeof right === "string");
        if (!okTypes) throw invalid();
        if (nd.op === "<") return left < right;
        if (nd.op === ">") return left > right;
        if (nd.op === "≤") return left <= right;
        return left >= right;
      }
      case "=": return deepEqual(left, right);
      case "≠": return !deepEqual(left, right);
    }
    throw new SigmaError(`unknown operator ${nd.op}`, nd.line, nd.col,
      `未知の演算子 ${nd.op}`);
  }
}

/* ---------------- high-level API ----------------
 * run(src, { allowed, fuel, lang, host, enforcePermissions })
 *   -> { ok, output: [lines], results: [display strings],
 *        topEffects: [...], requiredEffects: [...], blockedEffects: [...],
 *        fuelUsed, fuelLimit, error: {message, line, col} | null }
 *
 * With enforcePermissions (default true), the program is refused before
 * execution when it requires an effect outside `allowed` — the static
 * guardrail. The runtime gate inside the interpreter is the second layer.
 * "unknown" effects (unverifiable higher-order calls) are reported in
 * requiredEffects but do not block; the runtime gate still applies.
 */
/* Parse + type/effect check only; report the effects the program needs. */
export function analyze(src, lang = "en") {
  setLang(lang);
  try {
    const stmts = parse(src);
    const checker = new Checker();
    const topEffects = checker.checkProgram(stmts);
    return {
      ok: true,
      topEffects: [...topEffects].sort(),
      requiredEffects: [...checker.allEffects].sort(),
      error: null,
    };
  } catch (e) {
    if (e instanceof SigmaError) {
      return { ok: false, topEffects: [], requiredEffects: [],
        error: { message: e.message, line: e.line, col: e.col } };
    }
    return { ok: false, topEffects: [], requiredEffects: [],
      error: { message: String(e && e.message || e), line: null, col: null } };
  }
}

export function run(src, options = {}) {
  const {
    allowed = ["io.out"], fuel = 1_000_000, lang = "en",
    host = {}, enforcePermissions = true,
  } = options;
  setLang(lang);
  const allowedSet = new Set(allowed);
  const result = {
    ok: false, output: [], results: [], topEffects: [],
    requiredEffects: [], blockedEffects: [],
    fuelUsed: 0, fuelLimit: fuel, error: null,
  };
  let interp = null;
  try {
    const stmts = parse(src);
    const checker = new Checker();
    const topEffects = checker.checkProgram(stmts);
    result.topEffects = [...topEffects].sort();
    result.requiredEffects = [...checker.allEffects].sort();
    result.blockedEffects = result.requiredEffects
      .filter(e => e !== "unknown" && !allowedSet.has(e));
    if (enforcePermissions && result.blockedEffects.length) {
      const list = result.blockedEffects.join(", ");
      throw new SigmaError(
        `blocked before execution: this program requires effect(s) ${list}, ` +
        `which are not permitted`,
        null, null,
        `実行前にブロック: このプログラムは許可されていない効果 ${list} を必要とする`);
    }
    interp = new Interpreter({ allowedEffects: allowedSet, fuel, host });
    const values = interp.runProgram(stmts);
    result.output = interp.output;
    result.fuelUsed = interp.initialFuel - interp.fuel;
    for (const value of values) {
      if (value instanceof Unit) continue;
      if (Array.isArray(value) && value.every(v => v instanceof Unit)) continue;
      result.results.push(display(value, true));
    }
    result.ok = true;
  } catch (e) {
    if (interp) {
      result.output = interp.output;
      result.fuelUsed = interp.initialFuel - interp.fuel;
    }
    if (e instanceof SigmaError) {
      result.error = { message: e.message, line: e.line, col: e.col };
    } else if (e instanceof RangeError) {
      result.error = {
        message: lang === "ja" ? "再帰が深すぎる（fuel上限で停止）"
          : "recursion too deep (stopped by the fuel limit)",
        line: null, col: null,
      };
    } else {
      result.error = { message: String(e && e.message || e), line: null, col: null };
    }
  }
  return result;
}

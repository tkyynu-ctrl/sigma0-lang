"""Σ0 parser (symbol notation -> AST).

Grammar (v0.1):
  program  := stmt (NEWLINE stmt)*
  stmt     := IDENT (":" type ("!" effects)?)? "≔" expr   # definition (signature optional)
            | expr                                          # expression statement
  expr     := pipe
  pipe     := cond ("▸" cond)*                # value ▸ function
  cond     := bind ("?" expr ":" expr)?       # conditional ? A : B
  bind     := or ("≫" (lambda | or))*         # Result propagation
  or       := and ("∨" and)*
  and      := cmp ("∧" cmp)*
  cmp      := add (("<"|">"|"="|"≤"|"≥"|"≠") add)?
  add      := mul (("+"|"-") mul)*
  mul      := unary (("*"|"/"|"%") unary)*
  unary    := ("¬"|"-"|"✓"|"✗") unary | postfix
  postfix  := atom ( "(" args ")" | "." IDENT | "[" expr "]" )*
  atom     := INT | STR | "true" | "false" | IDENT
            | "λ" IDENT* "." expr
            | "▷" (expr ("," expr)*)? "▽"
            | "{" ... "}"        # record {name: v} / map {"k": v} / empty map {}
            | "(" expr ")"
  type     := "(" type ("," type)* ")" "→" type     # function type (multiple params)
            | typeatom ("→" typeatom)+ "→" type    # curried chain = multiple params
            | typeatom ("," typeatom)+ "→" type    # comma params (signature top level)
            | typeatom "→" type                     # function type (one param)
            | IDENT ("<" type ("," type)* ">")?     # Int / List<T> / Result<T,E> / type variable a
            | "{" IDENT ":" type ("," IDENT ":" type)* "}"  # record type
  effects  := "pure" | IDENT ("." IDENT)* ("," IDENT ("." IDENT)*)*
"""
from dataclasses import dataclass, field

from .errors import SigmaError
from .lexer import tokenize


# ---- AST nodes ----
@dataclass
class Node:
    line: int = 0
    col: int = 0


@dataclass
class Lit(Node):
    value: object = None


@dataclass
class Var(Node):
    name: str = ""


@dataclass
class Lambda(Node):
    params: list = field(default_factory=list)
    body: object = None


@dataclass
class Call(Node):
    func: object = None
    args: list = field(default_factory=list)


@dataclass
class BinOp(Node):
    op: str = ""
    left: object = None
    right: object = None


@dataclass
class Unary(Node):
    op: str = ""
    operand: object = None


@dataclass
class Cond(Node):
    cond: object = None
    then: object = None
    otherwise: object = None


@dataclass
class ListLit(Node):
    items: list = field(default_factory=list)


@dataclass
class RecordLit(Node):
    fields: list = field(default_factory=list)  # [(name, expr)]


@dataclass
class MapLit(Node):
    entries: list = field(default_factory=list)  # [(key_expr, value_expr)]


@dataclass
class Field(Node):
    record: object = None
    name: str = ""


@dataclass
class Index(Node):
    container: object = None
    index: object = None


@dataclass
class Def(Node):
    name: str = ""
    signature: object = None  # TypeExpr or None
    effects: object = None    # frozenset or None (no signature)
    body: object = None


@dataclass
class ExprStmt(Node):
    expr: object = None


# ---- type expressions (for signatures, unresolved) ----
@dataclass
class TypeExpr:
    kind: str  # con / var / fun / record
    name: str = ""
    args: list = field(default_factory=list)     # con: type args / fun: param types
    ret: object = None                           # fun: return type
    fields: list = field(default_factory=list)   # record: [(name, TypeExpr)]
    effects: frozenset = frozenset()             # fun: effects (!pure = empty set)
    line: int = 0
    col: int = 0
    paren: bool = False  # written in parentheses (blocks curried-chain flattening)


EFFECT_TAGS = {
    "pure", "io.out", "io.fs.read", "io.fs.write", "io.net",
    "io.rand", "io.clock", "io.db", "state",
}


class Parser:
    def __init__(self, src):
        self.toks = tokenize(src)
        self.pos = 0
        self.depth = 0  # newlines are ignored inside brackets

    # -- token handling --
    def peek(self, ahead=0):
        i = min(self.pos + ahead, len(self.toks) - 1)
        return self.toks[i]

    def next(self):
        t = self.toks[self.pos]
        if self.pos < len(self.toks) - 1:
            self.pos += 1
        return t

    def at_sym(self, sym):
        t = self.peek()
        return t.kind == "SYM" and t.value == sym

    def eat_sym(self, sym):
        if self.at_sym(sym):
            self.next()
            return True
        return False

    def expect_sym(self, sym):
        t = self.peek()
        if not self.eat_sym(sym):
            en, ja = self._describe(t)
            raise SigmaError(f"expected '{sym}' but found {en}", t.line, t.col,
                             ja=f"「{sym}」が必要だが {ja} がある")
        return t

    def skip_newlines(self):
        while self.peek().kind == "NEWLINE":
            self.next()

    def _describe(self, t):
        """Return (english, japanese) descriptions of a token."""
        if t.kind == "EOF":
            return "end of input", "入力の終わり"
        if t.kind == "NEWLINE":
            return "a newline", "改行"
        return repr(t.value), repr(t.value)

    # -- program --
    def parse_program(self):
        stmts = []
        self.skip_newlines()
        while self.peek().kind != "EOF":
            stmts.append(self.parse_stmt())
            t = self.peek()
            if t.kind == "NEWLINE" or self.at_sym(";"):
                while self.peek().kind == "NEWLINE" or self.at_sym(";"):
                    self.next()
            elif t.kind != "EOF":
                en, ja = self._describe(t)
                raise SigmaError(
                    f"expected a newline at end of statement but found {en}",
                    t.line, t.col,
                    ja=f"文の終わりには改行が必要だが {ja} がある")
        return stmts

    def parse_stmt(self):
        t = self.peek()
        if t.kind == "IDENT":
            t2 = self.peek(1)
            if t2.kind == "SYM" and t2.value == "≔":
                self.next()
                self.next()
                self.skip_newlines()
                body = self.parse_expr()
                return Def(t.line, t.col, t.value, None, None, body)
            if t2.kind == "SYM" and t2.value == ":":
                self.next()
                self.next()
                sig = self.parse_type(top=True)
                effects = frozenset()
                if self.eat_sym("!"):
                    effects = self.parse_effects()
                self.expect_sym("≔")
                self.skip_newlines()
                body = self.parse_expr()
                return Def(t.line, t.col, t.value, sig, effects, body)
        expr = self.parse_expr()
        return ExprStmt(expr.line, expr.col, expr)

    def parse_effects(self):
        effects = set()
        while True:
            t = self.peek()
            if t.kind != "IDENT":
                raise SigmaError("expected an effect tag", t.line, t.col,
                                 ja="効果タグが必要")
            parts = [self.next().value]
            while self.at_sym("."):
                self.next()
                p = self.peek()
                if p.kind != "IDENT":
                    raise SigmaError("malformed effect tag", p.line, p.col,
                                     ja="効果タグの形式が不正")
                parts.append(self.next().value)
            tag = ".".join(parts)
            if tag not in EFFECT_TAGS:
                raise SigmaError(f"unknown effect tag {tag}", t.line, t.col,
                                 ja=f"未知の効果タグ {tag}")
            if tag != "pure":
                effects.add(tag)
            if not self.eat_sym(","):
                break
        return frozenset(effects)

    # -- types --
    def parse_type(self, top=False):
        t = self.peek()
        if self.at_sym("("):
            # (A, B) -> C, or a parenthesized type
            self.next()
            params = [self.parse_type()]
            while self.eat_sym(","):
                params.append(self.parse_type())
            self.expect_sym(")")
            if self.eat_sym("→"):
                ret = self.parse_type()
                return TypeExpr("fun", args=params, ret=ret,
                                effects=self._type_effects(),
                                line=t.line, col=t.col, paren=True)
            if len(params) == 1:
                params[0].paren = True
                return params[0]
            raise SigmaError(
                "tuple types are not supported "
                "(parentheses are only for function parameter lists)",
                t.line, t.col,
                ja="タプル型は未対応（関数の引数リストとしてのみ使用可）")
        base = self.parse_type_atom()
        if top and self.at_sym(","):
            # A, B -> C (comma parameter list, signature top level only;
            # inside <...> a comma separates type arguments instead)
            params = [base]
            while self.eat_sym(","):
                params.append(self.parse_type_atom())
            self.expect_sym("→")
            ret = self.parse_type()
            return self._fun_type(params, ret, t)
        if self.eat_sym("→"):
            ret = self.parse_type()
            return self._fun_type([base], ret, t)
        return base

    def _fun_type(self, params, ret, t):
        # A curried chain A->B->C denotes a multi-parameter function
        # (calls are f(a, b), not f(a)(b)), so flatten unparenthesized
        # function types in return position. (A->B)->C stays higher-order.
        effects = self._type_effects()
        if ret.kind == "fun" and not ret.paren:
            params = params + ret.args
            effects = effects | ret.effects
            ret = ret.ret
        return TypeExpr("fun", args=params, ret=ret, effects=effects,
                        line=t.line, col=t.col)

    def _type_effects(self):
        if self.eat_sym("!"):
            return self.parse_effects()
        return frozenset()

    def parse_type_atom(self):
        t = self.peek()
        if self.at_sym("{"):
            self.next()
            fields = []
            if not self.at_sym("}"):
                while True:
                    name_tok = self.peek()
                    if name_tok.kind != "IDENT":
                        raise SigmaError(
                            "expected a field name in record type",
                            name_tok.line, name_tok.col,
                            ja="レコード型のフィールド名が必要")
                    self.next()
                    self.expect_sym(":")
                    fields.append((name_tok.value, self.parse_type()))
                    if not self.eat_sym(","):
                        break
            self.expect_sym("}")
            return TypeExpr("record", fields=fields, line=t.line, col=t.col)
        if self.at_sym("("):
            return self.parse_type()
        if t.kind != "IDENT":
            en, ja = self._describe(t)
            raise SigmaError(f"expected a type but found {en}", t.line, t.col,
                             ja=f"型が必要だが {ja} がある")
        self.next()
        name = t.value
        if name[0].islower() and len(name) == 1:
            return TypeExpr("var", name=name, line=t.line, col=t.col)
        args = []
        if self.eat_sym("<"):
            args.append(self.parse_type())
            while self.eat_sym(","):
                args.append(self.parse_type())
            self.expect_sym(">")
        return TypeExpr("con", name=name, args=args, line=t.line, col=t.col)

    # -- expressions --
    def parse_expr(self):
        return self.parse_pipe()

    def parse_pipe(self):
        left = self.parse_cond()
        while self.at_sym("▸"):
            op = self.next()
            self.skip_newlines()
            right = self.parse_cond()
            if isinstance(right, Call):
                # value ▸ f(a) is read as f(value, a)
                right = Call(right.line, right.col, right.func, [left] + right.args)
                left = right
            else:
                left = Call(op.line, op.col, right, [left])
        return left

    def parse_cond(self):
        cond = self.parse_bind()
        if self.at_sym("?"):
            op = self.next()
            self.skip_newlines()
            then = self.parse_expr()
            self.expect_sym(":")
            self.skip_newlines()
            otherwise = self.parse_expr()
            return Cond(op.line, op.col, cond, then, otherwise)
        return cond

    def parse_bind(self):
        left = self.parse_or()
        while self.at_sym("≫"):
            op = self.next()
            self.skip_newlines()
            if self.at_sym("λ"):
                right = self.parse_lambda()
            else:
                right = self.parse_or()
            left = BinOp(op.line, op.col, "≫", left, right)
        return left

    def parse_or(self):
        left = self.parse_and()
        while self.at_sym("∨"):
            op = self.next()
            self.skip_newlines()
            left = BinOp(op.line, op.col, "∨", left, self.parse_and())
        return left

    def parse_and(self):
        left = self.parse_cmp()
        while self.at_sym("∧"):
            op = self.next()
            self.skip_newlines()
            left = BinOp(op.line, op.col, "∧", left, self.parse_cmp())
        return left

    def parse_cmp(self):
        left = self.parse_add()
        t = self.peek()
        if t.kind == "SYM" and t.value in ("<", ">", "=", "≤", "≥", "≠"):
            self.next()
            self.skip_newlines()
            return BinOp(t.line, t.col, t.value, left, self.parse_add())
        return left

    def parse_add(self):
        left = self.parse_mul()
        while self.peek().kind == "SYM" and self.peek().value in ("+", "-"):
            op = self.next()
            self.skip_newlines()
            left = BinOp(op.line, op.col, op.value, left, self.parse_mul())
        return left

    def parse_mul(self):
        left = self.parse_unary()
        while self.peek().kind == "SYM" and self.peek().value in ("*", "/", "%"):
            op = self.next()
            self.skip_newlines()
            left = BinOp(op.line, op.col, op.value, left, self.parse_unary())
        return left

    def parse_unary(self):
        t = self.peek()
        if t.kind == "SYM" and t.value in ("¬", "-", "✓", "✗"):
            self.next()
            return Unary(t.line, t.col, t.value, self.parse_unary())
        return self.parse_postfix()

    def parse_postfix(self):
        expr = self.parse_atom()
        while True:
            if self.at_sym("("):
                op = self.next()
                self.depth += 1
                self.skip_newlines()
                args = []
                if not self.at_sym(")"):
                    args.append(self.parse_expr())
                    while self.eat_sym(","):
                        self.skip_newlines()
                        args.append(self.parse_expr())
                self.skip_newlines()
                self.expect_sym(")")
                self.depth -= 1
                expr = Call(op.line, op.col, expr, args)
            elif self.at_sym("."):
                op = self.next()
                name_tok = self.peek()
                if name_tok.kind != "IDENT":
                    raise SigmaError("expected a field name",
                                     name_tok.line, name_tok.col,
                                     ja="フィールド名が必要")
                self.next()
                expr = Field(op.line, op.col, expr, name_tok.value)
            elif self.at_sym("["):
                op = self.next()
                self.depth += 1
                self.skip_newlines()
                index = self.parse_expr()
                self.skip_newlines()
                self.expect_sym("]")
                self.depth -= 1
                expr = Index(op.line, op.col, expr, index)
            else:
                break
        return expr

    def parse_lambda(self):
        op = self.expect_sym("λ")
        params = []
        while self.peek().kind == "IDENT":
            params.append(self.next().value)
        self.expect_sym(".")
        self.skip_newlines()
        body = self.parse_expr()
        return Lambda(op.line, op.col, params, body)

    def parse_atom(self):
        t = self.peek()
        if t.kind == "INT":
            self.next()
            return Lit(t.line, t.col, t.value)
        if t.kind == "STR":
            self.next()
            return Lit(t.line, t.col, t.value)
        if t.kind == "IDENT":
            self.next()
            if t.value == "true":
                return Lit(t.line, t.col, True)
            if t.value == "false":
                return Lit(t.line, t.col, False)
            return Var(t.line, t.col, t.value)
        if self.at_sym("λ"):
            return self.parse_lambda()
        if self.at_sym("▷"):
            op = self.next()
            self.depth += 1
            self.skip_newlines()
            items = []
            if not self.at_sym("▽"):
                items.append(self.parse_expr())
                while self.eat_sym(","):
                    self.skip_newlines()
                    items.append(self.parse_expr())
            self.skip_newlines()
            self.expect_sym("▽")
            self.depth -= 1
            return ListLit(op.line, op.col, items)
        if self.at_sym("{"):
            op = self.next()
            self.depth += 1
            self.skip_newlines()
            if self.eat_sym("}"):
                self.depth -= 1
                return MapLit(op.line, op.col, [])
            # lookahead: record {name: v} or map {"k": v}
            if t.kind == "SYM" and self.peek().kind == "IDENT" \
                    and self.peek(1).kind == "SYM" and self.peek(1).value == ":":
                fields = []
                while True:
                    name_tok = self.next()  # IDENT
                    self.expect_sym(":")
                    self.skip_newlines()
                    fields.append((name_tok.value, self.parse_expr()))
                    self.skip_newlines()
                    if not self.eat_sym(","):
                        break
                    self.skip_newlines()
                self.skip_newlines()
                self.expect_sym("}")
                self.depth -= 1
                return RecordLit(op.line, op.col, fields)
            entries = []
            while True:
                key = self.parse_expr()
                self.expect_sym(":")
                self.skip_newlines()
                entries.append((key, self.parse_expr()))
                self.skip_newlines()
                if not self.eat_sym(","):
                    break
                self.skip_newlines()
            self.skip_newlines()
            self.expect_sym("}")
            self.depth -= 1
            return MapLit(op.line, op.col, entries)
        if self.at_sym("("):
            self.next()
            self.depth += 1
            self.skip_newlines()
            expr = self.parse_expr()
            self.skip_newlines()
            self.expect_sym(")")
            self.depth -= 1
            return expr
        en, ja = self._describe(t)
        raise SigmaError(f"expected an expression but found {en}",
                         t.line, t.col,
                         ja=f"式が必要だが {ja} がある")


def parse(src):
    return Parser(src).parse_program()

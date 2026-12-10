"""Σ0 type and effect checker.

- Types: Int / Str / Bool / Unit / List<T> / Map<K,V> / Result<T,E> /
  records {name: T, ...} / functions (A,B)->C !effects / type variables
  (single lowercase letters).
- Type inference by unification, so definitions without signatures are
  checked too. With a signature, the inferred type must match and the
  body's effects must be a subset of the declared effects (undeclared
  effects are rejected).
- Effects: pure / io.out / io.fs.read / io.fs.write / io.net / io.rand /
  io.clock / io.db / state. The builtins map/filter/fold propagate the
  effects of their function argument exactly. Effects of functions passed
  to user-defined higher-order functions are added conservatively at the
  call site; calls through a function of unknown effect are treated as
  "unknown" and rejected inside a pure declaration.
- Errors carry a position; messages are English by default (--lang ja
  for Japanese).
"""
from .errors import SigmaError
from . import parser as P


# ---- internal type representation ----
class TVar:
    _counter = 0

    def __init__(self):
        TVar._counter += 1
        self.id = TVar._counter
        self.link = None


class TCon:
    def __init__(self, name, args=()):
        self.name = name
        self.args = list(args)


class TRecord:
    def __init__(self, fields=None):
        self.fields = dict(fields or {})


class TFun:
    def __init__(self, params, ret, effects=frozenset()):
        self.params = list(params)
        self.ret = ret
        self.effects = frozenset(effects)


INT = lambda: TCon("Int")
STR = lambda: TCon("Str")
BOOL = lambda: TCon("Bool")
UNIT = lambda: TCon("Unit")


def prune(t):
    while isinstance(t, TVar) and t.link is not None:
        t = t.link
    return t


def show_type(t, seen=None):
    t = prune(t)
    if isinstance(t, TVar):
        return "a"
    if isinstance(t, TCon):
        if t.args:
            return f"{t.name}<{', '.join(show_type(a) for a in t.args)}>"
        return t.name
    if isinstance(t, TRecord):
        inner = ", ".join(f"{k}: {show_type(v)}" for k, v in sorted(t.fields.items()))
        return "{" + inner + "}"
    if isinstance(t, TFun):
        params = ", ".join(show_type(p) for p in t.params)
        eff = " !" + ",".join(sorted(t.effects)) if t.effects else " !pure"
        return f"({params})→{show_type(t.ret)}{eff}"
    return "?"


def occurs(var, t):
    t = prune(t)
    if t is var:
        return True
    if isinstance(t, TCon):
        return any(occurs(var, a) for a in t.args)
    if isinstance(t, TRecord):
        return any(occurs(var, v) for v in t.fields.values())
    if isinstance(t, TFun):
        return any(occurs(var, p) for p in t.params) or occurs(var, t.ret)
    return False


def unify(a, b, node, what="type", what_ja="型"):
    a, b = prune(a), prune(b)
    if a is b:
        return
    if isinstance(a, TVar):
        if occurs(a, b):
            raise SigmaError(f"cyclic {what}: {show_type(b)}",
                             node.line, node.col,
                             ja=f"{what_ja}が循環している: {show_type(b)}")
        a.link = b
        return
    if isinstance(b, TVar):
        unify(b, a, node, what, what_ja)
        return
    if isinstance(a, TCon) and isinstance(b, TCon) and a.name == b.name \
            and len(a.args) == len(b.args):
        for x, y in zip(a.args, b.args):
            unify(x, y, node, what, what_ja)
        return
    if isinstance(a, TRecord) and isinstance(b, TRecord):
        # Simplified row polymorphism: merge fields (extra fields allowed).
        for name, ft in b.fields.items():
            if name in a.fields:
                unify(a.fields[name], ft, node,
                      f"type of field {name}", f"フィールド {name} の型")
            else:
                a.fields[name] = ft
        b.fields = a.fields
        return
    if isinstance(a, TFun) and isinstance(b, TFun) and len(a.params) == len(b.params):
        for x, y in zip(a.params, b.params):
            unify(x, y, node, what, what_ja)
        unify(a.ret, b.ret, node, what, what_ja)
        merged = a.effects | b.effects
        a.effects = merged
        b.effects = merged
        return
    raise SigmaError(
        f"type mismatch ({what}): {show_type(a)} vs {show_type(b)}",
        node.line, node.col,
        ja=f"{what_ja}が一致しない: {show_type(a)} と {show_type(b)}")


# ---- builtins ----
# kind: normal (ordinary type) / map / filter / fold / len (special forms)
# Japanese names from the Phase 1 samples are compatibility aliases
# (the canonical form is ASCII).
ALIASES = {
    "表示": "show", "範囲": "range", "写す": "map", "選ぶ": "filter",
    "畳む": "fold", "合計": "sum", "文字列": "str", "分割": "split",
    "引く": "get", "置く": "put",
}


def builtin_env():
    def kv():
        return TVar(), TVar()
    k1, v1 = kv()
    k2, v2 = kv()
    k3, v3 = kv()
    a_sort, a_rev, a_app = TVar(), TVar(), TVar()
    return {
        "show": ("normal", TFun([TVar()], UNIT(), {"io.out"})),
        "range": ("normal", TFun([INT(), INT()], TCon("List", [INT()]))),
        "sum": ("normal", TFun([TCon("List", [INT()])], INT())),
        "str": ("normal", TFun([TVar()], STR())),
        "split": ("normal", TFun([STR(), STR()], TCon("List", [STR()]))),
        "get": ("normal", TFun([TCon("Map", [k1, v1]), k1, v1], v1)),
        "put": ("normal", TFun([TCon("Map", [k2, v2]), k2, v2],
                               TCon("Map", [k2, v2]))),
        "keys": ("normal", TFun([TCon("Map", [k3, v3])], TCon("List", [k3]))),
        "read": ("normal", TFun([STR()], TCon("Result", [STR(), STR()]),
                                {"io.fs.read"})),
        "write": ("normal", TFun([STR(), STR()],
                                 TCon("Result", [UNIT(), STR()]),
                                 {"io.fs.write"})),
        "chars": ("normal", TFun([STR()], TCon("List", [STR()]))),
        "join": ("normal", TFun([TCon("List", [STR()]), STR()], STR())),
        "sort": ("normal", TFun([TCon("List", [a_sort])],
                                TCon("List", [a_sort]))),
        "reverse": ("normal", TFun([TCon("List", [a_rev])],
                                   TCon("List", [a_rev]))),
        "append": ("normal", TFun([TCon("List", [a_app]), a_app],
                                  TCon("List", [a_app]))),
        "abs": ("normal", TFun([INT()], INT())),
        "map": ("map", None),
        "filter": ("filter", None),
        "fold": ("fold", None),
        "len": ("len", None),
        "contains": ("contains", None),
    }


KNOWN_TYPES = {"Int": 0, "Str": 0, "Bool": 0, "Unit": 0,
               "List": 1, "Map": 2, "Result": 2}


def instantiate(t, mapping=None):
    """Copy a polymorphic builtin type with fresh type variables per use."""
    if mapping is None:
        mapping = {}
    t = prune(t)
    if isinstance(t, TVar):
        if t.id not in mapping:
            mapping[t.id] = TVar()
        return mapping[t.id]
    if isinstance(t, TCon):
        return TCon(t.name, [instantiate(a, mapping) for a in t.args])
    if isinstance(t, TRecord):
        return TRecord({k: instantiate(v, mapping) for k, v in t.fields.items()})
    if isinstance(t, TFun):
        return TFun([instantiate(p, mapping) for p in t.params],
                    instantiate(t.ret, mapping), t.effects)
    return t


class Checker:
    def __init__(self):
        self.builtins = builtin_env()
        self.env = {}          # name -> type (user definitions)
        self.top_effects = set()

    def resolve_type(self, te, tvars):
        if te.kind == "var":
            if te.name not in tvars:
                tvars[te.name] = TVar()
            return tvars[te.name]
        if te.kind == "con":
            if te.name not in KNOWN_TYPES:
                raise SigmaError(f"unknown type {te.name}", te.line, te.col,
                                 ja=f"未知の型 {te.name}")
            if len(te.args) != KNOWN_TYPES[te.name]:
                raise SigmaError(
                    f"type {te.name} takes {KNOWN_TYPES[te.name]} "
                    f"type argument(s)",
                    te.line, te.col,
                    ja=f"型 {te.name} の型引数は {KNOWN_TYPES[te.name]} 個必要")
            return TCon(te.name, [self.resolve_type(a, tvars) for a in te.args])
        if te.kind == "record":
            return TRecord({name: self.resolve_type(ft, tvars)
                            for name, ft in te.fields})
        if te.kind == "fun":
            return TFun([self.resolve_type(p, tvars) for p in te.args],
                        self.resolve_type(te.ret, tvars), te.effects)
        raise SigmaError("invalid type expression", te.line, te.col,
                         ja="不正な型式")

    def check_program(self, stmts):
        # Register all definition names first (mutual recursion).
        sig_types = {}
        for st in stmts:
            if isinstance(st, P.Def):
                if st.name in self.env:
                    raise SigmaError(f"duplicate definition {st.name}", st.line, st.col,
                                     ja=f"定義 {st.name} が重複している")
                if st.signature is not None:
                    t = self.resolve_type(st.signature, {})
                    sig_types[st.name] = t
                    self.env[st.name] = t
                else:
                    self.env[st.name] = TVar()
        for st in stmts:
            if isinstance(st, P.Def):
                body_type, effects = self.check_expr(st.body, {})
                # A lambda body's effects live in its function type; lift them out
                # as the effects of the definition.
                if isinstance(prune(body_type), TFun):
                    effects = effects | set(prune(body_type).effects)
                if st.name in sig_types:
                    # Capture declared effects before unification (which merges them).
                    declared = set(st.effects)
                    sig_pruned = prune(sig_types[st.name])
                    if isinstance(sig_pruned, TFun):
                        declared |= set(sig_pruned.effects)
                    unify(sig_types[st.name], body_type, st,
                          f"type of definition {st.name}",
                          f"定義 {st.name} の型")
                    extra = effects - set(declared)
                    if extra:
                        raise SigmaError(
                            f"definition {st.name} uses undeclared "
                            f"effect(s): {', '.join(sorted(extra))} "
                            f"(declared: "
                            f"{', '.join(sorted(declared)) or 'pure'})",
                            st.line, st.col,
                            ja=f"定義 {st.name} は宣言外の効果を使う: "
                               f"{', '.join(sorted(extra))}"
                               f"（宣言: "
                               f"{', '.join(sorted(declared)) or 'pure'}）")
                else:
                    unify(self.env[st.name], body_type, st,
                          f"type of definition {st.name}",
                          f"定義 {st.name} の型")
            else:
                _, effects = self.check_expr(st.expr, {})
                self.top_effects |= effects
        return self.top_effects

    # Returns (type, effect set).
    def check_expr(self, node, local):
        if isinstance(node, P.Lit):
            if isinstance(node.value, bool):
                return BOOL(), set()
            if isinstance(node.value, int):
                return INT(), set()
            return STR(), set()
        if isinstance(node, P.Var):
            if node.name in local:
                return local[node.name], set()
            if node.name in self.env:
                return self.env[node.name], set()
            name = ALIASES.get(node.name, node.name)
            if name in self.builtins:
                kind, t = self.builtins[name]
                if kind != "normal":
                    raise SigmaError(
                        f"builtin {node.name} can only be used as a call",
                        node.line, node.col,
                        ja=f"組み込み {node.name} は呼び出し形式でのみ使える")
                return instantiate(t), set()
            raise SigmaError(f"undefined name {node.name}", node.line, node.col,
                             ja=f"未定義の名前 {node.name}")
        if isinstance(node, P.Lambda):
            inner = dict(local)
            params = []
            for name in node.params:
                v = TVar()
                inner[name] = v
                params.append(v)
            body_type, effects = self.check_expr(node.body, inner)
            return TFun(params, body_type, frozenset(effects)), set()
        if isinstance(node, P.Call):
            return self.check_call(node, local)
        if isinstance(node, P.Cond):
            ct, ce = self.check_expr(node.cond, local)
            unify(ct, BOOL(), node, "type of condition", "条件の型")
            tt, te = self.check_expr(node.then, local)
            et, ee = self.check_expr(node.otherwise, local)
            unify(tt, et, node, "type of conditional branches", "条件分岐の型")
            return tt, ce | te | ee
        if isinstance(node, P.BinOp):
            return self.check_binop(node, local)
        if isinstance(node, P.Unary):
            t, e = self.check_expr(node.operand, local)
            if node.op == "¬":
                unify(t, BOOL(), node, "operand type of ¬", "¬ の被演算子の型")
                return BOOL(), e
            if node.op == "-":
                unify(t, INT(), node, "operand type of -", "- の被演算子の型")
                return INT(), e
            if node.op == "✓":
                return TCon("Result", [t, TVar()]), e
            if node.op == "✗":
                return TCon("Result", [TVar(), t]), e
        if isinstance(node, P.ListLit):
            elem = TVar()
            effects = set()
            for item in node.items:
                t, e = self.check_expr(item, local)
                unify(elem, t, item, "list element type", "リスト要素の型")
                effects |= e
            return TCon("List", [elem]), effects
        if isinstance(node, P.RecordLit):
            fields = {}
            effects = set()
            for name, expr in node.fields:
                if name in fields:
                    raise SigmaError(f"duplicate field {name}",
                                     node.line, node.col,
                                     ja=f"フィールド {name} が重複している")
                t, e = self.check_expr(expr, local)
                fields[name] = t
                effects |= e
            return TRecord(fields), effects
        if isinstance(node, P.MapLit):
            kt, vt = TVar(), TVar()
            effects = set()
            for key_expr, val_expr in node.entries:
                k, e1 = self.check_expr(key_expr, local)
                v, e2 = self.check_expr(val_expr, local)
                unify(kt, k, key_expr, "map key type", "マップのキー型")
                unify(vt, v, val_expr, "map value type", "マップの値型")
                effects |= e1 | e2
            return TCon("Map", [kt, vt]), effects
        if isinstance(node, P.Field):
            t, e = self.check_expr(node.record, local)
            t = prune(t)
            if isinstance(t, TVar):
                ft = TVar()
                t.link = TRecord({node.name: ft})
                return ft, e
            if isinstance(t, TRecord):
                if node.name not in t.fields:
                    t.fields[node.name] = TVar()
                return t.fields[node.name], e
            raise SigmaError(
                f"cannot access field {node.name} of non-record "
                f"value {show_type(t)}",
                node.line, node.col,
                ja=f"レコードでない値 {show_type(t)} のフィールド "
                   f"{node.name} は参照できない")
        if isinstance(node, P.Index):
            t, e = self.check_expr(node.container, local)
            it, ie = self.check_expr(node.index, local)
            unify(it, INT(), node, "index type", "添字の型")
            pt = prune(t)
            if isinstance(pt, TVar):
                elem = TVar()
                pt.link = TCon("List", [elem])
                return elem, e | ie
            if isinstance(pt, TCon) and pt.name == "List":
                return pt.args[0], e | ie
            if isinstance(pt, TCon) and pt.name == "Str":
                return STR(), e | ie
            raise SigmaError(
                f"indexing only works on List or Str: {show_type(pt)}",
                node.line, node.col,
                ja=f"添字は List か Str にのみ使える: {show_type(pt)}")
        raise SigmaError("unknown syntax node", node.line, node.col,
                         ja="未知の構文ノード")

    def check_call(self, node, local):
        # Builtin special forms (only when not shadowed).
        func_name = ALIASES.get(node.func.name, node.func.name) \
            if isinstance(node.func, P.Var) else None
        if isinstance(node.func, P.Var) and node.func.name not in local \
                and node.func.name not in self.env \
                and func_name in self.builtins:
            kind, _ = self.builtins[func_name]
            if kind != "normal":
                return self.check_builtin_special(kind, node, local)
        func_type, effects = self.check_expr(node.func, local)
        arg_types = []
        for arg in node.args:
            t, e = self.check_expr(arg, local)
            arg_types.append(t)
            effects |= e
            # Effects of a passed function are added conservatively here.
            pt = prune(t)
            if isinstance(pt, TFun):
                effects |= set(pt.effects)
        ft = prune(func_type)
        if isinstance(ft, TVar):
            ret = TVar()
            ft.link = TFun(arg_types, ret, {"unknown"})
            return ret, effects | {"unknown"}
        if not isinstance(ft, TFun):
            raise SigmaError(f"{show_type(ft)} is not a function",
                             node.line, node.col,
                             ja=f"{show_type(ft)} は関数ではないため呼び出せない")
        if len(ft.params) != len(arg_types):
            raise SigmaError(
                f"wrong number of arguments: expected {len(ft.params)}, "
                f"got {len(arg_types)}", node.line, node.col,
                ja=f"引数の数が合わない: {len(ft.params)} 個必要だが "
                   f"{len(arg_types)} 個渡された")
        for param, arg in zip(ft.params, arg_types):
            unify(param, arg, node, "argument type", "引数の型")
        return ft.ret, effects | set(ft.effects)

    def check_builtin_special(self, kind, node, local):
        name = node.func.name
        arity = {"map": 2, "filter": 2, "fold": 3, "len": 1,
                 "contains": 2}[kind]
        if len(node.args) != arity:
            raise SigmaError(f"{name} takes {arity} argument(s)",
                             node.line, node.col,
                             ja=f"{name} の引数は {arity} 個必要")
        if kind == "len":
            t, e = self.check_expr(node.args[0], local)
            pt = prune(t)
            if isinstance(pt, TVar):
                pt.link = TCon("List", [TVar()])
            elif not (isinstance(pt, TCon) and pt.name in ("List", "Str")):
                raise SigmaError(
                    f"len only works on List or Str: {show_type(pt)}",
                    node.line, node.col,
                    ja=f"len は List か Str にのみ使える: {show_type(pt)}")
            return INT(), e
        if kind == "contains":
            t, e = self.check_expr(node.args[0], local)
            xt, xe = self.check_expr(node.args[1], local)
            pt = prune(t)
            if isinstance(pt, TVar):
                pt.link = TCon("List", [xt])
            elif isinstance(pt, TCon) and pt.name == "List":
                unify(pt.args[0], xt, node, "element type of contains",
                      "contains の要素の型")
            elif isinstance(pt, TCon) and pt.name == "Str":
                unify(xt, STR(), node, "substring type of contains",
                      "contains の部分文字列の型")
            else:
                raise SigmaError(
                    f"contains only works on List or Str: {show_type(pt)}",
                    node.line, node.col,
                    ja=f"contains は List か Str にのみ使える: {show_type(pt)}")
            return BOOL(), e | xe
        f_type, effects = self.check_expr(node.args[0], local)
        ft = prune(f_type)
        if isinstance(ft, TVar):
            # Parameter types are fixed by later unification.
            nparams = 2 if kind == "fold" else 1
            ft = TFun([TVar() for _ in range(nparams)], TVar(), {"unknown"})
            f_type.link = ft
        if not isinstance(ft, TFun):
            raise SigmaError(
                f"first argument of {name} must be a function",
                node.line, node.col,
                ja=f"{name} の第1引数は関数でなければならない")
        effects |= set(ft.effects)
        if kind == "map":
            if len(ft.params) != 1:
                raise SigmaError(
                    "function passed to map must take 1 argument",
                    node.line, node.col,
                    ja="map に渡す関数は1引数でなければならない")
            xs_type, e = self.check_expr(node.args[1], local)
            unify(xs_type, TCon("List", [ft.params[0]]), node, "list type of map", "map のリスト型")
            return TCon("List", [ft.ret]), effects | e
        if kind == "filter":
            if len(ft.params) != 1:
                raise SigmaError(
                    "function passed to filter must take 1 argument",
                    node.line, node.col,
                    ja="filter に渡す関数は1引数でなければならない")
            unify(ft.ret, BOOL(), node, "return type of filter predicate", "filter の述語の戻り型")
            xs_type, e = self.check_expr(node.args[1], local)
            unify(xs_type, TCon("List", [ft.params[0]]), node, "list type of filter", "filter のリスト型")
            return TCon("List", [ft.params[0]]), effects | e
        # fold
        if len(ft.params) != 2:
            raise SigmaError(
                "function passed to fold must take 2 arguments",
                node.line, node.col,
                ja="fold に渡す関数は2引数でなければならない")
        init_type, e1 = self.check_expr(node.args[1], local)
        xs_type, e2 = self.check_expr(node.args[2], local)
        unify(ft.params[0], init_type, node, "initial value type of fold", "fold の初期値の型")
        unify(ft.ret, init_type, node, "return type of fold", "fold の戻り型")
        unify(xs_type, TCon("List", [ft.params[1]]), node, "list type of fold", "fold のリスト型")
        return init_type, effects | e1 | e2

    def check_binop(self, node, local):
        if node.op == "≫":
            lt, le = self.check_expr(node.left, local)
            rt, re = self.check_expr(node.right, local)
            a, err, b = TVar(), TVar(), TVar()
            unify(lt, TCon("Result", [a, err]), node, "left operand type of ≫", "≫ の左辺の型")
            rft = prune(rt)
            if isinstance(rft, TVar):
                rft.link = TFun([a], TCon("Result", [b, err]), {"unknown"})
                return TCon("Result", [b, err]), le | re | {"unknown"}
            if not isinstance(rft, TFun) or len(rft.params) != 1:
                raise SigmaError(
                    "right side of ≫ must be a 1-argument function",
                    node.line, node.col,
                    ja="≫ の右辺は1引数関数でなければならない")
            unify(rft.params[0], a, node, "argument type of ≫ function", "≫ の関数の引数型")
            unify(rft.ret, TCon("Result", [b, err]), node, "return type of ≫ function", "≫ の関数の戻り型")
            return TCon("Result", [b, err]), le | re | set(rft.effects)
        lt, le = self.check_expr(node.left, local)
        rt, re = self.check_expr(node.right, local)
        effects = le | re
        if node.op in ("∧", "∨"):
            unify(lt, BOOL(), node, f"left operand type of {node.op}", f"{node.op} の左辺の型")
            unify(rt, BOOL(), node, f"right operand type of {node.op}", f"{node.op} の右辺の型")
            return BOOL(), effects
        if node.op in ("+",):
            unify(lt, rt, node, "operand types of +", "+ の両辺の型")
            pt = prune(lt)
            if isinstance(pt, TCon) and pt.name not in ("Int", "Str", "List"):
                raise SigmaError(
                    f"+ only works on Int / Str / List: {show_type(pt)}",
                    node.line, node.col,
                    ja=f"+ は Int / Str / List にのみ使える: {show_type(pt)}")
            if isinstance(pt, (TRecord, TFun)):
                raise SigmaError(f"+ cannot be used on {show_type(pt)}",
                                 node.line, node.col,
                                 ja=f"+ は {show_type(pt)} には使えない")
            return lt, effects
        if node.op in ("-", "*", "/", "%"):
            unify(lt, INT(), node, f"left operand type of {node.op}", f"{node.op} の左辺の型")
            unify(rt, INT(), node, f"right operand type of {node.op}", f"{node.op} の右辺の型")
            return INT(), effects
        if node.op in ("<", ">", "≤", "≥"):
            unify(lt, rt, node, f"operand types of {node.op}",
                  f"{node.op} の両辺の型")
            pt = prune(lt)
            if isinstance(pt, TCon) and pt.name not in ("Int", "Str"):
                raise SigmaError(
                    f"{node.op} only works on Int / Str: {show_type(pt)}",
                    node.line, node.col,
                    ja=f"{node.op} は Int / Str にのみ使える: {show_type(pt)}")
            return BOOL(), effects
        if node.op in ("=", "≠"):
            unify(lt, rt, node, f"operand types of {node.op}",
                  f"{node.op} の両辺の型")
            return BOOL(), effects
        raise SigmaError(f"unknown operator {node.op}", node.line, node.col,
                         ja=f"未知の演算子 {node.op}")


def check(stmts):
    """Check a program; return the set of top-level effects.

    Raises SigmaError on any type or effect violation.
    """
    return Checker().check_program(stmts)

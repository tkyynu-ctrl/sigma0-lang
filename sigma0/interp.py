"""Σ0 interpreter.

- Result values (✓ ok / ✗ error) with ≫ propagation (short-circuit).
- Bounded execution: there is no loop syntax; iteration is
  range/fold/map/filter plus structural recursion, and a fuel limit on
  execution steps stops runaway recursion.
- Runtime effect gate: builtins whose effect (capability) is not
  allowed are refused at run time too. Only io.out is allowed by default.
- Values are treated as immutable (put returns a new map).
"""
import sys

from .errors import SigmaError
from . import parser as P


class Ok:
    def __init__(self, value):
        self.value = value

    def __eq__(self, other):
        return isinstance(other, Ok) and self.value == other.value

    def __repr__(self):
        return f"Ok({self.value!r})"


class Err:
    def __init__(self, value):
        self.value = value

    def __eq__(self, other):
        return isinstance(other, Err) and self.value == other.value

    def __repr__(self):
        return f"Err({self.value!r})"


class Unit:
    _instance = None

    def __new__(cls):
        if cls._instance is None:
            cls._instance = super().__new__(cls)
        return cls._instance

    def __repr__(self):
        return "unit"


UNIT = Unit()


class Closure:
    def __init__(self, params, body, env):
        self.params = params
        self.body = body
        self.env = env


class Builtin:
    def __init__(self, name, fn, effect=None):
        self.name = name
        self.fn = fn
        self.effect = effect


def display(value, top=False):
    """Deterministic display form. Maps sorted by key, records in
    definition order."""
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, int):
        return str(value)
    if isinstance(value, str):
        return value if top else f'"{value}"'
    if isinstance(value, Unit):
        return "unit"
    if isinstance(value, Ok):
        return "✓" + display(value.value)
    if isinstance(value, Err):
        return "✗" + display(value.value)
    if isinstance(value, list):
        return "▷" + ", ".join(display(v) for v in value) + "▽"
    if isinstance(value, dict):
        if not value:
            return "{}"
        if all(isinstance(k, str) and k.isidentifier() and not k[0].isdigit()
               for k in value) and getattr(value, "_record", False):
            inner = ", ".join(f"{k}: {display(v)}" for k, v in value.items())
            return "{" + inner + "}"
        inner = ", ".join(f"{display(k)}: {display(value[k])}"
                          for k in sorted(value, key=lambda x: str(x)))
        return "{" + inner + "}"
    if isinstance(value, (Closure, Builtin)):
        return "<function>"
    return str(value)


class Record(dict):
    """Record value (a dict tagged so display differs from maps)."""
    _record = True


class Interpreter:
    def __init__(self, allowed_effects=frozenset({"io.out"}), fuel=1_000_000,
                 out=None):
        self.allowed = set(allowed_effects)
        self.fuel = fuel
        self.out = out if out is not None else sys.stdout
        self.globals = {}
        self.builtins = self._make_builtins()

    # -- builtins --
    def _gate(self, effect, node):
        if effect and effect not in self.allowed:
            raise SigmaError(
                f"effect {effect} is not allowed "
                f"(pass --allow {effect} to permit it)",
                node.line, node.col,
                ja=f"効果 {effect} は許可されていない"
                   f"（--allow {effect} で許可できる）")

    def _make_builtins(self):
        def show(args, node):
            self._gate("io.out", node)
            print(display(args[0], top=True), file=self.out)
            return UNIT

        def range_(args, node):
            lo, hi = args
            if hi - lo > 10_000_000:
                raise SigmaError("range is too large", node.line, node.col,
                                 ja="range が大きすぎる")
            return list(range(lo, hi + 1))  # inclusive at both ends

        def map_(args, node):
            f, xs = args
            return [self.call_value(f, [x], node) for x in xs]

        def filter_(args, node):
            f, xs = args
            return [x for x in xs if self.call_value(f, [x], node) is True]

        def fold_(args, node):
            f, acc, xs = args
            for x in xs:
                acc = self.call_value(f, [acc, x], node)
            return acc

        def read_(args, node):
            self._gate("io.fs.read", node)
            try:
                with open(args[0], encoding="utf-8") as fh:
                    return Ok(fh.read())
            except OSError as e:
                return Err(str(e))

        def write_(args, node):
            self._gate("io.fs.write", node)
            try:
                with open(args[0], "w", encoding="utf-8") as fh:
                    fh.write(args[1])
                return Ok(UNIT)
            except OSError as e:
                return Err(str(e))

        def sort_(args, node):
            try:
                return sorted(args[0])
            except TypeError:
                raise SigmaError(
                    "sort elements are not mutually comparable",
                    node.line, node.col,
                    ja="sort の要素同士を比較できない")

        def join_(args, node):
            try:
                return args[1].join(args[0])
            except TypeError:
                raise SigmaError(
                    "join expects a list of strings and a string separator",
                    node.line, node.col,
                    ja="join は文字列リストと文字列の区切りが必要")

        return {
            "show": Builtin("show", show, "io.out"),
            "range": Builtin("range", range_),
            "map": Builtin("map", map_),
            "filter": Builtin("filter", filter_),
            "fold": Builtin("fold", fold_),
            "sum": Builtin("sum", lambda a, n: sum(a[0])),
            "str": Builtin("str", lambda a, n: display(a[0], top=True)),
            "split": Builtin("split", lambda a, n: a[0].split(a[1])),
            "get": Builtin("get", lambda a, n: a[0].get(a[1], a[2])),
            "put": Builtin("put", lambda a, n: {**a[0], a[1]: a[2]}),
            "keys": Builtin("keys", lambda a, n: sorted(a[0], key=lambda x: str(x))),
            "len": Builtin("len", lambda a, n: len(a[0])),
            "chars": Builtin("chars", lambda a, n: list(a[0])),
            "join": Builtin("join", join_),
            "sort": Builtin("sort", sort_),
            "reverse": Builtin("reverse", lambda a, n: list(reversed(a[0]))),
            "contains": Builtin("contains", lambda a, n: a[1] in a[0]),
            "append": Builtin("append", lambda a, n: list(a[0]) + [a[1]]),
            "abs": Builtin("abs", lambda a, n: abs(a[0])),
            "read": Builtin("read", read_, "io.fs.read"),
            "write": Builtin("write", write_, "io.fs.write"),
        }

    # -- execution --
    def run_program(self, stmts):
        """Return expression-statement values in order (printing is the
        caller's decision)."""
        results = []
        for st in stmts:
            if isinstance(st, P.Def):
                # Closures see globals, so recursion and mutual recursion work.
                self.globals[st.name] = self.eval(st.body, self.globals)
            else:
                results.append(self.eval(st.expr, self.globals))
        return results

    def call_value(self, func, args, node):
        self._burn(node)
        if isinstance(func, Builtin):
            return func.fn(args, node)
        if isinstance(func, Closure):
            if len(func.params) != len(args):
                raise SigmaError(
                    f"wrong number of arguments: "
                    f"expected {len(func.params)}, got {len(args)}",
                    node.line, node.col,
                    ja=f"引数の数が合わない: {len(func.params)} 個必要だが "
                       f"{len(args)} 個渡された")
            env = dict(func.env)
            env.update(zip(func.params, args))
            return self.eval(func.body, env)
        raise SigmaError("attempted to call a non-function value",
                         node.line, node.col,
                         ja="関数でない値を呼び出そうとした")

    def _burn(self, node):
        self.fuel -= 1
        if self.fuel < 0:
            raise SigmaError("fuel exhausted (execution step limit reached)",
                             node.line, node.col,
                             ja="実行ステップ上限（fuel）に達した")

    def eval(self, node, env):
        self._burn(node)
        if isinstance(node, P.Lit):
            return node.value
        if isinstance(node, P.Var):
            if node.name in env:
                return env[node.name]
            from .checker import ALIASES
            name = ALIASES.get(node.name, node.name)
            if name in self.builtins:
                return self.builtins[name]
            raise SigmaError(f"undefined name {node.name}", node.line, node.col,
                             ja=f"未定義の名前 {node.name}")
        if isinstance(node, P.Lambda):
            return Closure(node.params, node.body, env)
        if isinstance(node, P.Call):
            func = self.eval(node.func, env)
            args = [self.eval(a, env) for a in node.args]
            return self.call_value(func, args, node)
        if isinstance(node, P.Cond):
            branch = node.then if self.eval(node.cond, env) is True else node.otherwise
            return self.eval(branch, env)
        if isinstance(node, P.BinOp):
            return self.eval_binop(node, env)
        if isinstance(node, P.Unary):
            v = self.eval(node.operand, env)
            if node.op == "¬":
                return v is not True
            if node.op == "-":
                return -v
            if node.op == "✓":
                return Ok(v)
            if node.op == "✗":
                return Err(v)
        if isinstance(node, P.ListLit):
            return [self.eval(item, env) for item in node.items]
        if isinstance(node, P.RecordLit):
            return Record((name, self.eval(expr, env)) for name, expr in node.fields)
        if isinstance(node, P.MapLit):
            return {self.eval(k, env): self.eval(v, env) for k, v in node.entries}
        if isinstance(node, P.Field):
            record = self.eval(node.record, env)
            if isinstance(record, dict) and node.name in record:
                return record[node.name]
            raise SigmaError(f"no such field {node.name}", node.line, node.col,
                             ja=f"フィールド {node.name} が無い")
        if isinstance(node, P.Index):
            container = self.eval(node.container, env)
            index = self.eval(node.index, env)
            if not isinstance(container, (list, str)) \
                    or not isinstance(index, int) \
                    or isinstance(index, bool):
                raise SigmaError(
                    "indexing expects a list or string and an integer index",
                    node.line, node.col,
                    ja="添字はリストか文字列と整数の添字が必要")
            # Negative indices count from the end (Python-style).
            if not -len(container) <= index < len(container):
                raise SigmaError(
                    f"index out of range: {index} "
                    f"(length {len(container)})",
                    node.line, node.col,
                    ja=f"添字が範囲外: {index}（長さ {len(container)}）")
            return container[index]
        raise SigmaError("unknown syntax node", node.line, node.col,
                         ja="未知の構文ノード")

    def eval_binop(self, node, env):
        if node.op == "≫":
            left = self.eval(node.left, env)
            if isinstance(left, Err):
                return left  # propagate the error; right side is not evaluated
            if not isinstance(left, Ok):
                raise SigmaError("left side of ≫ must be a Result",
                                 node.line, node.col,
                                 ja="≫ の左辺は Result でなければならない")
            func = self.eval(node.right, env)
            return self.call_value(func, [left.value], node)
        if node.op == "∧":
            return self.eval(node.left, env) is True and \
                self.eval(node.right, env) is True
        if node.op == "∨":
            return self.eval(node.left, env) is True or \
                self.eval(node.right, env) is True
        left = self.eval(node.left, env)
        right = self.eval(node.right, env)
        try:
            if node.op == "+":
                return left + right
            if node.op == "-":
                return left - right
            if node.op == "*":
                return left * right
            if node.op == "/":
                if right == 0:
                    raise SigmaError("division by zero", node.line, node.col,
                                     ja="0 で割ろうとした")
                return left // right
            if node.op == "%":
                if right == 0:
                    raise SigmaError("modulo by zero", node.line, node.col,
                                     ja="0 で剰余を取ろうとした")
                return left % right
            if node.op == "<":
                return left < right
            if node.op == ">":
                return left > right
            if node.op == "≤":
                return left <= right
            if node.op == "≥":
                return left >= right
            if node.op == "=":
                return left == right
            if node.op == "≠":
                return left != right
        except TypeError:
            raise SigmaError(
                f"invalid operand types for operator {node.op}",
                node.line, node.col,
                ja=f"演算子 {node.op} の被演算子の型が不正")
        raise SigmaError(f"unknown operator {node.op}", node.line, node.col,
                         ja=f"未知の演算子 {node.op}")

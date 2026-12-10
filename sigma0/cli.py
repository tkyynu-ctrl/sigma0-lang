"""Σ0 CLI: `sigma0 run|check file.s0 [--allow effect,...] [--fuel N] [--lang en|ja]`

Diagnostics are in English by default; --lang ja switches error and
status messages to Japanese.
"""
import argparse
import sys

from .checker import check
from .errors import SigmaError, set_lang
from .interp import Interpreter, Unit, display
from .parser import parse

MESSAGES = {
    "en": {
        "cannot_read": "error: cannot read {file}: {err}",
        "check_ok": "check OK: types and effects are consistent "
                    "(top-level effects: {shown})",
        "recursion": "error: {file}: recursion too deep",
    },
    "ja": {
        "cannot_read": "エラー: {file} を読めない: {err}",
        "check_ok": "検査OK: 型・効果に問題なし（トップレベル効果: {shown}）",
        "recursion": "エラー: {file}: 再帰が深すぎる",
    },
}


def _load(path):
    with open(path, encoding="utf-8") as fh:
        return fh.read()


def main(argv=None):
    ap = argparse.ArgumentParser(
        prog="sigma0",
        description="Σ0 reference implementation v0.1 (experimental)")
    ap.add_argument("--lang", choices=("en", "ja"), default="en",
                    help="diagnostic language (default: en)")
    sub = ap.add_subparsers(dest="cmd", required=True)
    for name in ("run", "check"):
        p = sub.add_parser(name)
        p.add_argument("file")
        p.add_argument("--allow", default="io.out",
                       help="allowed effects, comma-separated "
                            "(default: io.out)")
        p.add_argument("--fuel", type=int, default=1_000_000,
                       help="execution step limit (default: 1000000)")
        p.add_argument("--lang", dest="lang_sub", choices=("en", "ja"),
                       default=None,
                       help="diagnostic language (default: en)")
    args = ap.parse_args(argv)
    lang = args.lang_sub or args.lang
    set_lang(lang)
    msg = MESSAGES[lang]

    try:
        src = _load(args.file)
    except OSError as e:
        print(msg["cannot_read"].format(file=args.file, err=e),
              file=sys.stderr)
        return 1
    try:
        stmts = parse(src)
        effects = check(stmts)
        if args.cmd == "check":
            shown = ", ".join(sorted(effects)) if effects else "pure"
            print(msg["check_ok"].format(shown=shown))
            return 0
        allowed = {e.strip() for e in args.allow.split(",") if e.strip()}
        interp = Interpreter(allowed_effects=allowed, fuel=args.fuel)
        sys.setrecursionlimit(100_000)
        for value in interp.run_program(stmts):
            # Unit values and lists of Unit are not printed.
            if isinstance(value, Unit):
                continue
            if isinstance(value, list) and all(isinstance(v, Unit) for v in value):
                continue
            print(display(value, top=True))
        return 0
    except SigmaError as e:
        print(e.format(args.file), file=sys.stderr)
        return 1
    except RecursionError:
        print(msg["recursion"].format(file=args.file), file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())

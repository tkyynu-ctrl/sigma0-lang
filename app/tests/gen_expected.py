"""Generate expected.json from the Python reference implementation.

Run from the app/ directory (expects the reference implementation at
../../impl relative to this file, i.e. programming-language/impl):

    python3 tests/gen_expected.py

The committed expected.json lets tests/conformance.mjs verify the JS port
without Python. Re-run this whenever cases.json or the reference
implementation changes.
"""
import io
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
IMPL = os.path.normpath(os.path.join(HERE, "..", "..", "impl"))
sys.path.insert(0, IMPL)

from sigma0 import Interpreter, SigmaError, check, display, parse, set_lang  # noqa: E402
from sigma0.interp import Unit  # noqa: E402


sys.setrecursionlimit(100_000)  # same as the CLI; fuel is the real bound


def run_case(case):
    if "file" in case:
        with open(os.path.join(HERE, case["file"]), encoding="utf-8") as fh:
            src = fh.read()
    else:
        src = case["src"]
    allowed = set(case.get("allow", ["io.out"]))
    fuel = case.get("fuel", 1_000_000)
    set_lang("en")
    out = io.StringIO()
    result = {"name": case["name"], "ok": False, "output": [], "results": [],
              "topEffects": [], "fuelUsed": 0, "error": None}
    interp = None
    try:
        stmts = parse(src)
        effects = check(stmts)
        result["topEffects"] = sorted(effects)
        interp = Interpreter(allowed_effects=allowed, fuel=fuel, out=out)
        values = interp.run_program(stmts)
        for value in values:
            if isinstance(value, Unit):
                continue
            if isinstance(value, list) and all(
                    isinstance(v, Unit) for v in value):
                continue
            result["results"].append(display(value, top=True))
        result["ok"] = True
    except SigmaError as e:
        result["error"] = {"message": e._en, "line": e.line, "col": e.col}
    result["output"] = out.getvalue().splitlines()
    if interp is not None:
        result["fuelUsed"] = interp.initial_fuel - interp.fuel \
            if hasattr(interp, "initial_fuel") else fuel - interp.fuel
    return result


def main():
    with open(os.path.join(HERE, "cases.json"), encoding="utf-8") as fh:
        cases = json.load(fh)
    expected = [run_case(c) for c in cases]
    path = os.path.join(HERE, "expected.json")
    with open(path, "w", encoding="utf-8") as fh:
        json.dump(expected, fh, ensure_ascii=False, indent=1)
        fh.write("\n")
    print(f"wrote {path}: {len(expected)} cases")


if __name__ == "__main__":
    main()

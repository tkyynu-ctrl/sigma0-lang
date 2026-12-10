"""Σ0 v0.1 test suite. Run: python3 -m unittest discover -s tests -v"""
import io
import os
import subprocess
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from sigma0 import Err, Interpreter, Ok, SigmaError, check, parse

EXAMPLES = os.path.join(os.path.dirname(__file__), "..", "examples")
PHASE1 = os.path.join(os.path.dirname(__file__), "..", "..",
                      "phase1", "samples", "sigma0")


def run_src(src, allowed=frozenset({"io.out"}), fuel=1_000_000):
    stmts = parse(src)
    effects = check(stmts)
    out = io.StringIO()
    interp = Interpreter(allowed_effects=allowed, fuel=fuel, out=out)
    values = interp.run_program(stmts)
    return values, out.getvalue(), effects


def run_file(path):
    with open(path, encoding="utf-8") as fh:
        return run_src(fh.read())


class TestExamples(unittest.TestCase):
    def test_fib(self):
        _, out, effects = run_file(os.path.join(EXAMPLES, "fib.s0"))
        self.assertEqual(out, '✓55\n✗"neg"\n')
        self.assertEqual(effects, {"io.out"})

    def test_fizzbuzz(self):
        _, out, _ = run_file(os.path.join(EXAMPLES, "fizzbuzz.s0"))
        self.assertEqual(out.splitlines(),
                         ["1", "2", "Fizz", "4", "Buzz", "Fizz", "7", "8",
                          "Fizz", "Buzz", "11", "Fizz", "13", "14", "FizzBuzz"])

    def test_list(self):
        _, out, _ = run_file(os.path.join(EXAMPLES, "list.s0"))
        self.assertEqual(out, "220\n")

    def test_record(self):
        _, out, _ = run_file(os.path.join(EXAMPLES, "record.s0"))
        self.assertEqual(out, '✓{name: "Taro", age: 25}\n✗"age"\n')

    def test_wordfreq(self):
        _, out, _ = run_file(os.path.join(EXAMPLES, "wordfreq.s0"))
        self.assertEqual(out, '{"cat": 2, "mat": 1, "on": 1, "sat": 1, "the": 3}\n')

    def test_phase1_originals_run(self):
        # Phase 1 samples with Japanese identifiers run via compatibility aliases.
        expected = {
            "fib.s0": "✓55\n",
            "list.s0": "220\n",
            "wordfreq.s0": '{"cat": 2, "mat": 1, "on": 1, "sat": 1, "the": 3}\n',
        }
        for name, want in expected.items():
            _, out, _ = run_file(os.path.join(PHASE1, name))
            self.assertEqual(out, want, name)


class TestSemantics(unittest.TestCase):
    def test_result_propagation_short_circuits(self):
        values, out, _ = run_src(
            'f ≔ λn. ✗"boom" ≫ λa. ✓show(a)\nshow(f(1))')
        self.assertEqual(out, '✗"boom"\n')

    def test_result_ok_chain(self):
        values, _, _ = run_src("✓3 ≫ λa. ✓(a*2)")
        self.assertEqual(values, [Ok(6)])

    def test_pipe_and_partial(self):
        values, _, _ = run_src("add ≔ λa b. a+b\n3 ▸ add(4)")
        self.assertEqual(values, [7])

    def test_mutual_recursion(self):
        values, _, _ = run_src(
            "even ≔ λn. n=0 ? true : odd(n-1)\n"
            "odd ≔ λn. n=0 ? false : even(n-1)\n"
            "even(10)")
        self.assertEqual(values, [True])

    def test_immutable_put(self):
        values, _, _ = run_src(
            'd ≔ {"a": 1}\ne ≔ put(d, "b", 2)\nget(d, "b", 0)')
        self.assertEqual(values, [0])

    def test_string_concat_and_logic(self):
        values, _, _ = run_src('"a"+"b" = "ab" ∧ ¬false')
        self.assertEqual(values, [True])

    def test_fuel_limit(self):
        with self.assertRaises(SigmaError):
            run_src("loop ≔ λn. loop(n+1)\nloop(0)", fuel=1000)


class TestChecker(unittest.TestCase):
    def assert_rejected(self, src, fragment):
        with self.assertRaises(SigmaError) as cm:
            check(parse(src))
        self.assertIn(fragment, cm.exception.message)
        self.assertIsNotNone(cm.exception.line)

    def test_type_error_arithmetic(self):
        self.assert_rejected('x ≔ 1 + "a"', "type mismatch")

    def test_type_error_condition(self):
        self.assert_rejected("x ≔ 1 ? 2 : 3", "type of condition")

    def test_type_error_signature(self):
        self.assert_rejected('f : Int→Str !pure ≔ λn. n', "type mismatch")

    def test_type_error_arity(self):
        self.assert_rejected("f ≔ λa. a\nf(1, 2)", "wrong number of arguments")

    def test_undefined_name(self):
        self.assert_rejected("show(nope)", "undefined name")

    def test_effect_violation_pure_show(self):
        self.assert_rejected(
            "f : Int→Unit !pure ≔ λn. show(n)\nf(1)", "undeclared effect")

    def test_effect_violation_pure_read(self):
        self.assert_rejected(
            'f : Str→Result<Str,Str> !pure ≔ λp. read(p)', "io.fs.read")

    def test_effect_declared_ok(self):
        effects = check(parse(
            'f : Str→Result<Str,Str> !io.fs.read ≔ λp. read(p)\n'
            'show(f("x"))'))
        self.assertIn("io.fs.read", effects)

    def test_effect_propagates_through_map(self):
        # map(show, ...) carries io.out and is rejected inside !pure.
        self.assert_rejected(
            "f : Int→Int !pure ≔ λn. len(map(show, range(1, n)))",
            "undeclared effect")

    def test_unknown_effect_rejected_in_pure(self):
        self.assert_rejected(
            "apply ≔ λf x. f(x)\n"
            "g : Int→Int !pure ≔ λn. apply(λm. m+1, n)",
            "undeclared effect")


class TestRuntimeGate(unittest.TestCase):
    def test_read_denied_by_default(self):
        with self.assertRaises(SigmaError) as cm:
            run_src('show(read("/etc/hostname"))')
        self.assertIn("is not allowed", cm.exception.message)

    def test_read_allowed(self):
        with tempfile.NamedTemporaryFile(
                "w", suffix=".txt", delete=False, encoding="utf-8") as fh:
            fh.write("hello")
            path = fh.name
        try:
            values, _, _ = run_src(
                f'read("{path}")',
                allowed=frozenset({"io.out", "io.fs.read"}))
            self.assertEqual(values, [Ok("hello")])
        finally:
            os.unlink(path)

    def test_show_denied_without_io_out(self):
        with self.assertRaises(SigmaError):
            run_src("show(1)", allowed=frozenset())


class TestCLI(unittest.TestCase):
    def cli(self, *args):
        return subprocess.run(
            [sys.executable, "-m", "sigma0", *args],
            cwd=os.path.join(os.path.dirname(__file__), ".."),
            capture_output=True, text=True)

    def test_cli_check_and_run(self):
        fib = os.path.join(EXAMPLES, "fib.s0")
        r = self.cli("check", fib)
        self.assertEqual(r.returncode, 0)
        self.assertIn("check OK", r.stdout)
        r = self.cli("run", fib)
        self.assertEqual(r.returncode, 0)
        self.assertEqual(r.stdout, '✓55\n✗"neg"\n')

    def test_cli_error_exit_code(self):
        with tempfile.NamedTemporaryFile(
                "w", suffix=".s0", delete=False, encoding="utf-8") as fh:
            fh.write('x ≔ 1 + "a"\n')
            path = fh.name
        try:
            r = self.cli("check", path)
            self.assertEqual(r.returncode, 1)
            self.assertIn("error", r.stderr)
        finally:
            os.unlink(path)


class TestJapaneseDiagnostics(unittest.TestCase):
    def cli(self, *args):
        return subprocess.run(
            [sys.executable, "-m", "sigma0", *args],
            cwd=os.path.join(os.path.dirname(__file__), ".."),
            capture_output=True, text=True)

    def test_cli_lang_ja_check(self):
        fib = os.path.join(EXAMPLES, "fib.s0")
        r = self.cli("check", fib, "--lang", "ja")
        self.assertEqual(r.returncode, 0)
        self.assertIn("check OK", r.stdout)

    def test_cli_lang_ja_error(self):
        with tempfile.NamedTemporaryFile(
                "w", suffix=".s0", delete=False, encoding="utf-8") as fh:
            fh.write('x ≔ 1 + "a"\n')
            path = fh.name
        try:
            r = self.cli("check", path, "--lang", "ja")
            self.assertEqual(r.returncode, 1)
            self.assertIn("error", r.stderr)
            self.assertIn("一致しない", r.stderr)
        finally:
            os.unlink(path)


class TestJapaneseDiagnostics(unittest.TestCase):
    def cli(self, *args):
        return subprocess.run(
            [sys.executable, "-m", "sigma0", *args],
            cwd=os.path.join(os.path.dirname(__file__), ".."),
            capture_output=True, text=True)

    def test_cli_lang_ja_check(self):
        fib = os.path.join(EXAMPLES, "fib.s0")
        r = self.cli("check", fib, "--lang", "ja")
        self.assertEqual(r.returncode, 0)
        self.assertIn("検査OK", r.stdout)

    def test_cli_lang_ja_error(self):
        with tempfile.NamedTemporaryFile(
                "w", suffix=".s0", delete=False, encoding="utf-8") as fh:
            fh.write('x ≔ 1 + "a"\n')
            path = fh.name
        try:
            r = self.cli("check", path, "--lang", "ja")
            self.assertEqual(r.returncode, 1)
            self.assertIn("エラー", r.stderr)
            self.assertIn("一致しない", r.stderr)
        finally:
            os.unlink(path)


class TestStdlibExpansion(unittest.TestCase):
    """Indexing, chars/join/sort/reverse/contains/append/abs, len on
    strings, and curried/comma multi-parameter signatures (spec/impl
    alignment)."""

    def test_index_list_and_string(self):
        values, _, _ = run_src("xs ≔ ▷10, 20, 30▽\nxs[1]")
        self.assertEqual(values, [20])
        values, _, _ = run_src('"abc"[1]')
        self.assertEqual(values, ["b"])

    def test_index_negative_and_nested(self):
        values, _, _ = run_src("xs ≔ ▷10, 20, 30▽\nxs[-1]")
        self.assertEqual(values, [30])
        values, _, _ = run_src("grid ≔ ▷▷1, 2▽, ▷3, 4▽▽\ngrid[1][0]")
        self.assertEqual(values, [3])
        values, _, _ = run_src("range(1, 5)[2]")
        self.assertEqual(values, [3])

    def test_index_out_of_range_is_runtime_error(self):
        with self.assertRaises(SigmaError) as cm:
            run_src("xs ≔ ▷1▽\nxs[5]")
        self.assertIn("index out of range", cm.exception.message)
        with self.assertRaises(SigmaError):
            run_src("xs ≔ ▷1▽\nxs[0-2]")

    def test_index_type_errors(self):
        with self.assertRaises(SigmaError):
            check(parse("x ≔ 5[0]"))
        with self.assertRaises(SigmaError):
            check(parse('xs ≔ ▷1▽\nxs["a"]'))

    def test_chars_join_roundtrip(self):
        values, _, _ = run_src('chars("abc")')
        self.assertEqual(values, [["a", "b", "c"]])
        values, _, _ = run_src('join(▷"a", "b"▽, "-")')
        self.assertEqual(values, ["a-b"])
        values, _, _ = run_src(
            'rev : Str→Str !pure ≔ λs. join(reverse(chars(s)), "")\n'
            'rev("abc")')
        self.assertEqual(values, ["cba"])

    def test_sort_reverse_append_abs(self):
        values, _, _ = run_src("sort(▷3, 1, 2▽)")
        self.assertEqual(values, [[1, 2, 3]])
        values, _, _ = run_src('sort(▷"b", "a"▽)')
        self.assertEqual(values, [["a", "b"]])
        values, _, _ = run_src("reverse(▷1, 2, 3▽)")
        self.assertEqual(values, [[3, 2, 1]])
        values, _, _ = run_src("abs(0-5) + abs(5)")
        self.assertEqual(values, [10])

    def test_append_is_immutable(self):
        values, _, _ = run_src(
            "xs ≔ ▷1, 2▽\nys ≔ append(xs, 3)\nlen(xs) + len(ys)")
        self.assertEqual(values, [5])

    def test_contains_list_and_string(self):
        values, _, _ = run_src("contains(▷1, 2▽, 2)")
        self.assertEqual(values, [True])
        values, _, _ = run_src('contains("abc", "b")')
        self.assertEqual(values, [True])
        values, _, _ = run_src('contains("abc", "z")')
        self.assertEqual(values, [False])
        with self.assertRaises(SigmaError):
            check(parse("contains(5, 1)"))

    def test_len_on_string(self):
        values, _, _ = run_src('len("hello")')
        self.assertEqual(values, [5])

    def test_new_builtins_type_errors(self):
        for src in ('chars(5)', 'abs("a")', 'join(▷1, 2▽, "-")',
                    'append(▷1▽, "a")', 'reverse("abc")'):
            with self.assertRaises(SigmaError, msg=src):
                check(parse(src))

    def test_curried_signature(self):
        values, _, _ = run_src(
            "add : Int→Int→Int !pure ≔ λa b. a+b\nadd(2, 3)")
        self.assertEqual(values, [5])

    def test_comma_signature(self):
        values, _, _ = run_src(
            "add : Int, Int → Int !pure ≔ λa b. a+b\nadd(2, 3)")
        self.assertEqual(values, [5])

    def test_tuple_signature_still_works(self):
        values, _, _ = run_src(
            "add : (Int,Int)→Int !pure ≔ λa b. a+b\nadd(2, 3)")
        self.assertEqual(values, [5])

    def test_curried_signature_mismatch_rejected(self):
        with self.assertRaises(SigmaError):
            check(parse('f : Int→Str→Int !pure ≔ λa b. a+b'))

    def test_higher_order_signature_not_flattened(self):
        sig = parse("apply : (Int→Int)→Int ≔ λf. f(3)")[0].signature
        self.assertEqual(len(sig.args), 1)
        self.assertEqual(sig.args[0].kind, "fun")


if __name__ == "__main__":
    unittest.main()

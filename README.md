# Σ0 (sigma0) — Experimental v0.1

[日本語 README](README.ja.md)

Σ0 is an experimental programming language designed to be **written by AI
agents, not by humans**, with static effect rejection, fuel-bounded
execution, and deterministic semantics as its core: a guardrail core for
AI-generated code. This repository contains the reference implementation
of its *generation notation* layer: a symbol-based syntax, a
type-and-effect checker, and a fuel-bounded interpreter. Pure Python,
no dependencies.

> **Status: experimental.** The name Σ0 is provisional. On token
> efficiency Σ0 currently **loses to Python** in our own pre-registered
> main benchmark (total cost 1.54× Python; see "Benchmark Status"
> below). What v0.1 demonstrates today is effect rejection,
> fuel-bounded execution, and exception-free `Result` propagation —
> and a benchmark methodology that reports its own failures.

## Design in one paragraph

The project separates three layers:

1. **Human words** — people state intent in natural language.
2. **Structured specification** — intent is pinned down as a contract
   (pre/postconditions, examples, prohibitions, permitted effects);
   this is what humans review and approve.
3. **Machine layers** — an AI generates code in Σ0 notation; a checker
   verifies types and effects; execution targets a CPU-optimal form
   (portable IR plus per-target optimization), under capability limits.

This repository implements the Σ0 notation, its checker, and an
interpreter. The structured-spec layer and the CPU-optimal IR are on
the roadmap (v0.2+), not in this release.

Design priorities, in order: unambiguity, explicitness (types, effects,
contracts), code-as-data, token efficiency measured as *total* cost
(generation + verification + repair), and language neutrality through
fixed formal semantics.

## Install

Requires Python 3.10+. One command:

```sh
pip install git+https://github.com/tkyynu-ctrl/sigma0-lang.git
```

Or from a clone:

```sh
pip install .
```

## Five-minute quickstart

```sh
sigma0 run examples/fib.s0
# ✓55
# ✗"neg"

sigma0 check examples/fib.s0
# check OK: types and effects are consistent (top-level effects: io.out)
```

`fib.s0` is two lines — note the type/effect signature, `Result`
values (`✓`/`✗`), and error propagation with `≫` instead of exceptions:

```
fib : Int→Result<Int,Str> !pure ≔ λn. n<0 ? ✗"neg" : n<2 ? ✓n : fib(n-1) ≫ λa. fib(n-2) ≫ λb. ✓(a+b)
show(fib(10))
show(fib(-1))
```

### Three things to try

**1. Effect rejection.** A function declared `!pure` that tries to print
is refused by the checker, before it runs:

```sh
sigma0 check examples/effect_rejection.s0
# error: examples/effect_rejection.s0:5:1: definition greet uses undeclared effect(s): io.out (declared: pure)
```

Effects are also gated at run time: `read` (effect `io.fs.read`) is
refused unless you pass `--allow io.fs.read`. Only `io.out` is allowed
by default.

**2. Fuel-bounded execution.** There is no loop syntax; iteration is
`range`/`map`/`filter`/`fold` plus structural recursion, and a fuel
limit stops runaway programs:

```sh
sigma0 run examples/fuel_limit.s0 --fuel 10000
# error: examples/fuel_limit.s0:4:33: fuel exhausted (execution step limit reached)
```

**3. Result propagation.** On `✗`, the right side of `≫` is not
evaluated; the error flows through as a value:

```sh
sigma0 run examples/result_propagation.s0
# ✓"age is 25"
# ✗"negative"
```

More samples: `examples/fizzbuzz.s0`, `list.s0`, `record.s0`,
`wordfreq.s0`.

Diagnostics are in English by default; `--lang ja` switches them to
Japanese:

```sh
sigma0 check examples/effect_rejection.s0 --lang ja
# エラー: examples/effect_rejection.s0:5:1: 定義 greet は宣言外の効果を使う: io.out（宣言: pure）
```

## Notation summary

ASCII identifiers are the canonical form. (Non-ASCII identifiers and
Japanese builtin names such as `表示` for `show` are accepted as
compatibility aliases.)

| Notation | Meaning |
|---|---|
| `name ≔ expr` | definition |
| `name : Type !effects ≔ expr` | definition with type/effect signature |
| `λx y. expr` | function (parameters separated by spaces) |
| `f(a, b)` | call |
| `cond ? A : B` | conditional |
| `▷1, 2, 3▽` | list |
| `xs[i]` / `s[i]` | indexing (0-based; negative counts from the end) |
| `{name: "Taro", age: 25}` / `u.name` | record and field access |
| `{"k": 1}` / `{}` | map / empty map |
| `✓v` / `✗"reason"` | Result ok / error (there are no exceptions) |
| `expr ≫ λa. cont` | Result propagation (short-circuits on `✗`) |
| `value ▸ f` / `value ▸ f(a)` | pipe (the latter means `f(value, a)`) |
| `< > = ≤ ≥ ≠`, `∧ ∨ ¬`, `+ - * / %` | comparison, logic, arithmetic (`/` is integer division) |
| `true` / `false`, `# comment` | booleans, comments |

Statements are newline-separated; newlines are allowed inside brackets.

### Types and effects

Types: `Int` / `Str` / `Bool` / `Unit` / `List<T>` / `Map<K,V>` /
`Result<T,E>` / record types `{name: Str, age: Int}` / function types
`Int→Str`, `(Int,Int)→Int` / type variables (single lowercase letters).
Multi-parameter signatures may also be written as a curried chain
`Int→Int→Int` or a comma list `Int, Int → Int`; all three denote the
same two-parameter function (calls are always `f(a, b)`). A
parenthesized `(Int→Int)→Int` stays a higher-order function type.

Effect tags: `pure` / `io.out` / `io.fs.read` / `io.fs.write` /
`io.net` / `io.rand` / `io.clock` / `io.db` / `state`.

- Type inference (unification) means definitions without signatures are
  still checked. With a signature, the inferred type must match, and
  the body's effects must be a subset of the declared effects.
  Omitting the effect annotation means `pure`.
- `map`/`filter`/`fold` propagate the effects of their function
  argument exactly. Effects of functions passed to user-defined
  higher-order functions are added conservatively at the call site,
  and a call through a function of unknown effect is rejected inside
  a `pure` declaration.
- Record types use a simplified row polymorphism (field merging);
  extra fields are tolerated.
- `+` works on Int/Str/List. Division by zero is a runtime error
  (whether it should become a `Result` is undecided).
- Indexing `xs[i]` works on lists and strings (a string index yields
  a one-character string). Out-of-range indexing is a runtime error
  with position, like division by zero — it does not return a
  `Result`, so spec-conforming generated code keeps its direct-value
  shape. Whether it should become a `Result` is undecided.

### Builtins

`show(x)` (`io.out`), `range(a, b)` (inclusive at both ends),
`map(f, xs)`, `filter(p, xs)`, `fold(f, init, xs)`, `sum(xs)`,
`str(x)`, `split(s, sep)`, `chars(s)` (list of one-character strings),
`join(xs, sep)`, `get(d, k, default)`, `put(d, k, v)`
(immutable; returns a copy), `keys(d)`, `len(xs)` (list or string),
`sort(xs)` (ascending), `reverse(xs)`, `contains(xs, x)` (list
membership or substring test), `append(xs, x)` (immutable; returns a
new list), `abs(n)`, `read(path)`
(`io.fs.read`, returns `Result<Str,Str>`), `write(path, s)`
(`io.fs.write`, returns `Result<Unit,Str>`).

Display is deterministic: `✓55`, `✗"neg"`, `▷1, 2▽`,
`{name: "Taro", age: 25}`, `{"cat": 2, "the": 3}` (maps sorted by key).
Top-level expression values are printed, except `Unit` and lists of
`Unit`.

## Measured results — and their limits

We publish the numbers with their weak points. Failure criteria were
fixed before measuring: total cost (generation + verification + repair)
above 1.15× Python with no accuracy/safety advantage, Pass@1 more than
15 points lower, or average repair rounds 2× or more, would each count
as failure.

**Phase 1 — static token cost** (5 equivalent programs, tiktoken
`cl100k_base` / `o200k_base`):

| Notation | Tokens (cl100k / o200k) |
|---|---|
| Python | 327 / 328 |
| Σ0, Japanese identifiers | 327 / 282 |
| Σ0, ASCII identifiers | 237 / 238 (−27% vs Python) |
| JSON-tag form | 1234 / 1231 (3.8×; abandoned) |
| S-expressions | 341 / 341 |

Σ0 is 55% shorter than Python in characters, but on `cl100k_base` that
density did **not** convert into fewer tokens with Japanese
identifiers; the drag was the identifiers, not the symbols. ASCII
identifiers are the canonical form for this reason.

**Phase 2 pilot — generation accuracy** (14 tasks, independent
generators per notation, automatic grading):

- Pass@1: Σ0 14/14, Python 14/14; repair rounds: 0 for both. The tasks
  were easy enough that a ceiling effect is likely — the difficulty
  range where the notations diverge is unmeasured.
- Code-only tokens: Σ0 −7–8% vs Python (smaller than the −27% of the
  hand-written Phase 1 samples; generated code uses more whitespace).
- **Total cost at pilot scale: 1.60–1.66× Python**, which breaches the
  1.15× failure line. The cause is the fixed cost of teaching the
  notation (a ~555-token spec prompt): amortized over ~30 tasks in one
  context the ratio drops below 1.15×, and parity needs roughly
  150–200 tasks. For one-off generation, Σ0 currently loses on total
  cost. A model trained on Σ0 would not pay the spec cost at all, but
  that is a hypothesis, not a measurement.
- Small sample (14 tasks × 1 generation), generator/tokenizer mismatch
  (Claude-family generators, OpenAI tiktoken counts), and verification
  cost not yet included.

## Benchmark Status (Phase 2 — Honest Results)

The main measurement has landed, and **it meets our pre-registered
failure criterion**. 42 tasks (20 medium, 22 hard; 224 tests) × 4 arms,
672 generations plus repairs, independent generators per notation,
automatic grading. Arms: A Σ0 with the full spec prompt, B Python,
C Σ0 with a medium-compressed spec, D Σ0 with a strongly compressed
spec.

| Metric | A Σ0 full | B Python | C Σ0 medium | D Σ0 strong |
|---|---:|---:|---:|---:|
| Pass@1 | 90.0% | 100% | 92.9% | 95.2% |
| Mean repair rounds | 0.10 | 0.00 | 0.07 | 0.05 |
| Mean code tokens (cl100k) | 163 | 100 | 159 | 171 |
| Total cost vs Python (batch of 30, primary scenario) | **1.54×** | 1.00× | 1.43× | 1.45× |

- The failure line fixed in advance was total cost above **1.15×**
  Python with no accuracy or safety advantage. The primary scenario
  measured **1.54×** (95% CI 1.33–1.81), and Pass@1 was 10 points
  *below* Python. There is no break-even batch size: the per-task
  variable cost itself is higher than Python's, so amortizing the spec
  prompt never closes the gap. Even with a hypothetical Σ0-trained
  model paying no spec cost, the ratio would be 1.47×.
- The pilot's code-only advantage (−7–8%) **reversed to +63%** at
  higher difficulty (163 vs 100 tokens). That reversal is the main
  finding of this measurement.
- The one mitigating fact: every Σ0 failure (36 across arms) passed
  after exactly one repair round, and final pass rate was 100% in all
  arms. 19 of arm A's 21 failures share a single cause — the spec's
  `✗"reason"` wording steered generators to string error reasons where
  tasks required integers. That is a spec-wording defect, and fixable,
  but it does not change the token result.
- Full numbers, amortization scenarios, and limitations:
  [benchmarks/phase2_main_results.md](benchmarks/phase2_main_results.md).

**Next step, decided in advance:** one re-measurement (Phase 2.5) after
spec-wording fixes and a small set of additional builtins, judged
against continuation criteria fixed now — total token ratio ≤ 1.20×
Python in the batch-of-30 scenario, Pass@1 within 5 points of Python
with final pass rate ≥ 95%, and ≥ 20% code-token reduction on the
tasks the new builtins target. If those are not met, the project
pivots from a general-purpose language to a verifier / guardrail DSL.
Until Phase 2.5 lands, treat any token-efficiency claim for Σ0 as
disproven — including ours.

## Roadmap

- **v0.2: CPU-optimal form.** Compile Σ0 AST to a portable IR
  (WebAssembly-like) with per-target backends and deterministic builds
  (same input → same hash). The current interpreter is a reference,
  not the performance story.
- **Structured-spec layer:** natural-language intent → contract,
  examples, prohibitions, permitted effects; humans approve the spec
  and verification evidence, not the generated code.
- **Proof-carrying code** at the notation→IR boundary, and a
  **provenance map** (spec clause ↔ Σ0 node ↔ IR instruction) so
  failures trace back to intent.
- **Phase 2.5 re-measurement** as described above, judged against the
  pre-registered continuation criteria; pivot to a verifier /
  guardrail DSL if they are not met.
- **Name:** Σ0 is a working title (candidates include Vora, Zelix);
  trademark/registry checks are still pending.

Out of scope for now: concurrency, FFI, pattern-match exhaustiveness.

## Repository layout

```
sigma0/
  lexer.py     tokenizer
  parser.py    parser (AST)
  checker.py   type & effect checking (inference + signature match)
  interp.py    interpreter (Result propagation, fuel, effect gate)
  cli.py       run / check
examples/      fib, fizzbuzz, list, record, wordfreq,
               effect_rejection, fuel_limit, result_propagation
tests/         unittest suite
```

Run the tests with `python3 -m unittest discover -s tests -v`.

## License

Apache-2.0. See [LICENSE](LICENSE).

# Phase 2 Main Benchmark — Results Summary

Run date: 2026-12-11. Design fixed in advance (pre-registered):
42 tasks (20 medium, 22 hard; 224 tests) × 4 arms, 672 generations
plus 36 repair generations. Generators were independent agents per
notation, shown only the task and the notation spec — no solutions, no
other notation. Grading was fully automatic, 30 s timeout per task,
up to 3 repair rounds.

Arms: **A** Σ0 with full spec prompt (555 tok), **B** Python,
**C** Σ0 with medium-compressed spec (432 tok), **D** Σ0 with
strongly compressed spec (339 tok). Token counts: tiktoken
`cl100k_base` unless noted.

## Conclusion

**The pre-registered failure criterion is met.** In the primary
scenario (same-context batch of 30 tasks), total cost is **1.54×**
Python (95% CI 1.33–1.81), clearly above the 1.15× failure line, with
no accuracy advantage. There is no break-even point: the per-task
variable cost itself exceeds Python's, so amortization never closes
the gap.

The pilot's code-only advantage (−7–8% on 14 easy tasks) **reversed
to +63%** (mean 163 vs 100 tokens) at higher difficulty. That reversal
is the main finding of this measurement.

## Headline metrics

| Metric | A Σ0 full | B Python | C Σ0 medium | D Σ0 strong |
|---|---:|---:|---:|---:|
| n | 210 | 210 | 126 | 126 |
| Pass@1 | 90.0% | 100% | 92.9% | 95.2% |
| Repair rounds (mean) | 0.10 | 0.00 | 0.07 | 0.05 |
| Final pass rate after repairs | 100% | 100% | 100% | 100% |
| Mean code tokens (cl100k / o200k) | 163 / 162 | 100 / 100 | 159 / 158 | 171 / 171 |
| Mean variable cost tokens (cl100k / o200k) | 330 / 308 | 225 / 204 | 309 / 287 | 316 / 295 |
| Timeouts | 0 | 0 | 0 | 0 |

- A vs B Pass@1 difference: **−10.0 points** (task-level bootstrap
  95% CI −19.5 to −2.4).
- Every Σ0 failure passed after exactly one repair round
  (A: 21/21, C: 9/9, D: 6/6).
- Python hit the ceiling at 210/210; its accuracy headroom is
  unmeasured even at this difficulty.

## Total cost by amortization scenario (vs Python)

Total cost = F + N×V, where F is the fixed spec+instruction cost and
V the per-task variable cost. S1 (batch of 30) is the pre-registered
primary scenario. S3 assumes a Σ0-trained model paying no spec cost
(instructions only) — a hypothesis, not a measurement.

| Arm | S0 single | S1 batch 30 (primary) | S2 batch 150 | S3 trained | Break-even |
|---|---:|---:|---:|---:|---|
| A (cl100k) | 3.04 | **1.54** | 1.48 | 1.47 | none |
| A (o200k) | 2.96 | 1.58 | 1.52 | 1.51 | none |
| C (cl100k) | 2.57 | 1.43 | 1.38 | 1.37 | none |
| D (cl100k) | 2.30 | 1.45 | 1.42 | 1.41 | none |

## Against the pre-registered criteria

| Criterion | Result | Verdict |
|---|---|---|
| Pass@1 ≥ 15 points below Python | −10.0 pt (CI −19.5 to −2.4) | Not met on point estimate; CI includes −15 |
| Mean repair rounds ≥ 2.0× | A 0.10 vs B 0.00 (ratio undefined) | Formally met; absolute level is small and every failure recovered in one repair |
| Total cost > 1.15× with no accuracy/safety advantage | 1.54× at S1, accuracy lower | **Met (failure)** |

Excluding the four stdlib-gap tasks (m13, m18, m25, m26) does not
change the conclusion (A Pass@1 91.6% vs B 100%; variable cost
319 vs 231 tokens).

## Why the code got longer

1. **Thin standard library.** Numeric parsing, character-code
   conversion, and regex-like processing must be hand-written as
   recursion in Σ0, multiplying helper definitions (mean 3.45
   definitions per solution vs 1.21 `def`s in Python).
2. **Result-reason type mismatch.** 19 of arm A's 21 failures are one
   cause: the spec's `✗"reason"` wording steered generators to string
   reasons where tasks required an integer (failure position).
   Category Pass@1 for A: result 60.0%, everything else 83–100%.
   A spec sentence — "the reason is an arbitrary value; follow the
   type the task specifies" — should remove most of these.
3. **Compressed specs were more accurate** (C 92.9%, D 95.2% > A
   90.0%), but code did not get shorter (D is longest at 171 tokens),
   and D introduced syntax errors (5) from dropped notation notes.
4. The expanded builtins (indexing, `chars`/`join`/`sort`/`reverse`/
   `contains`/`append`/`abs`) were already in the spec shown to
   generators and were used; they are not remaining headroom.

## Limitations

- Isolation was 7-task chunks, not one context per task; in-chunk spec
  learning favors Σ0. First-task-only subset: A 83.3% (n=30) vs B 100%.
- Repair generators saw spec + task + error + previous code; token
  accounting counts error + previous code only.
- Two grading-harness bugs were found and fixed, then everything was
  re-graded (Python recursion self-reference; reference-implementation
  lagging the spec, since fixed).
- Generators were Claude-family agents; token counts are OpenAI
  tiktoken. Temperature uncontrolled.
- Verification cost (type/effect checking) is not included; including
  it would widen Σ0's deficit.
- 42 tasks are not representative of production code; I/O, concurrency,
  and large-scale composition are unmeasured.

## Next step

One re-measurement (Phase 2.5) after spec-wording fixes and a small
set of additional builtins, judged against continuation criteria fixed
in advance: total token ratio ≤ 1.20× in the batch-of-30 scenario,
Pass@1 within 5 points of Python with final pass rate ≥ 95%, and
≥ 20% code-token reduction on tasks the new builtins target. If not
met, the project pivots from a general-purpose language to a verifier
/ guardrail DSL.

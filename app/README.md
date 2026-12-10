# Σ0 Guardrail Demo (PWA)

A mobile-first, fully offline web app for **Σ0**, an experimental
programming language designed to be written by AI agents, not humans.
The full Σ0 checker and interpreter run on-device in JavaScript —
no server, no CDN, no build step.

The centerpiece is the **permission guardrail**: every Σ0 program
declares its effects (`pure`, `io.out`, `io.loc`, `io.net`, …), the
checker knows exactly which effects a program needs *before* it runs,
and the app refuses to execute anything beyond the permissions you
toggle on. A runtime gate inside the interpreter refuses them again.
Execution is fuel-bounded, so runaway code stops instead of hanging
your phone. Location (`io.loc`) and network (`io.net`) are mocks;
the gate around them is real.

## What's inside

| File | Purpose |
|---|---|
| `index.html` / `style.css` / `app.js` | Mobile-first UI (EN/日本語), demo programs, permission toggles, editor with symbol palette, fuel meter |
| `sigma0.js` | Σ0 lexer, parser, type/effect checker and interpreter — a faithful JS port of the Python reference implementation, plus mock host builtins `loc()` / `net(url)` |
| `manifest.webmanifest`, `sw.js`, `icons/` | PWA installability and offline app shell |
| `tests/` | Conformance tests: JS port vs. expected outputs generated from the Python reference |

Demo programs (logic written in Σ0, editable in the app): permission
guardrail, word frequency, split the bill, FizzBuzz, Fibonacci with
Result propagation, undeclared-effect rejection, fuel limit.

## Run locally

Any static file server works (service workers need http(s) or localhost):

```sh
cd app
python3 -m http.server 8000
# open http://localhost:8000/
```

Opening `index.html` via `file://` mostly works too, except the
service worker (offline/install) will not register.

## Publish on GitHub Pages

The app is plain static files with relative paths, so it works both as
a project site (`https://<user>.github.io/<repo>/`) and from a
subdirectory such as `app/`.

Option A — publish this directory from the existing repository:

1. Commit `app/` to the repository (e.g. `tkyynu-ctrl/sigma0-lang`).
2. On GitHub: **Settings → Pages → Build and deployment →
   Source: Deploy from a branch**, branch `main`, folder `/ (root)`
   (or `/docs` if you move the app there).
3. The app is then served at
   `https://tkyynu-ctrl.github.io/sigma0-lang/app/`.

Option B — dedicated repository: copy the contents of `app/` to the
root of a new repo (e.g. `sigma0-app`), enable Pages on `main` /
`/ (root)`, and it serves at
`https://tkyynu-ctrl.github.io/sigma0-app/`.

Notes:

- HTTPS (which Pages provides) is required for service workers and
  the install prompt.
- After changing any shell file, bump `CACHE_VERSION` in `sw.js` so
  installed clients pick up the update.
- On iOS Safari there is no install prompt; users add it via
  **Share → Add to Home Screen** (icons and meta tags are included).

## Tests

```sh
node tests/conformance.mjs   # 55 checks: Python parity + guardrail
```

`tests/cases.json` holds 48 programs (the 8 reference examples plus
semantics and error cases); `tests/expected.json` was generated from
the Python reference implementation by `tests/gen_expected.py`
(re-run it if the reference changes — it expects the reference at
`../../impl` relative to `tests/`). The JS port must match output,
expression results, top-level effects, error message/position, and
exact fuel consumption. Seven additional checks cover the permission
guardrail (`io.loc`/`io.net` blocked, partially permitted, permitted,
runtime-gate second layer, Japanese diagnostics).

## Known divergences from the Python reference

- `loc()` / `net(url)` and the `io.loc` effect tag are app host
  extensions; the Python checker rejects them.
- `read` / `write` return `✗"file access is not available in the
  browser"` after the effect gate (no filesystem in the browser).
- Integers are JS numbers (exact up to 2^53); string length/indexing
  count Unicode code points.
- Very deep recursion may hit the JS stack before a huge fuel budget
  is exhausted; this is reported as a fuel/recursion-limit error.

## License

Apache-2.0, same as Σ0 itself.

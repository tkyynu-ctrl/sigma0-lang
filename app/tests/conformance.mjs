/* Conformance tests: JS port vs expected outputs generated from the
 * Python reference implementation (tests/gen_expected.py).
 *
 *   node tests/conformance.mjs
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { run } from "../sigma0.js";

const here = dirname(fileURLToPath(import.meta.url));
const cases = JSON.parse(readFileSync(join(here, "cases.json"), "utf8"));
const expected = JSON.parse(readFileSync(join(here, "expected.json"), "utf8"));
const byName = new Map(expected.map(e => [e.name, e]));

let passed = 0;
const failures = [];

function eq(a, b) { return JSON.stringify(a) === JSON.stringify(b); }

for (const c of cases) {
  const src = c.file ? readFileSync(join(here, c.file), "utf8") : c.src;
  const exp = byName.get(c.name);
  if (!exp) { failures.push(`${c.name}: missing expected entry`); continue; }
  // enforcePermissions:false mirrors the Python CLI (runtime gate only).
  const r = run(src, {
    allowed: c.allow ?? ["io.out"],
    fuel: c.fuel ?? 1_000_000,
    enforcePermissions: false,
  });
  const diffs = [];
  if (r.ok !== exp.ok) diffs.push(`ok ${r.ok} != ${exp.ok}`);
  if (!eq(r.output, exp.output)) {
    diffs.push(`output ${JSON.stringify(r.output)} != ${JSON.stringify(exp.output)}`);
  }
  if (!eq(r.results, exp.results)) {
    diffs.push(`results ${JSON.stringify(r.results)} != ${JSON.stringify(exp.results)}`);
  }
  if (!eq(r.topEffects, exp.topEffects)) {
    diffs.push(`topEffects ${JSON.stringify(r.topEffects)} != ${JSON.stringify(exp.topEffects)}`);
  }
  if (r.fuelUsed !== exp.fuelUsed) {
    diffs.push(`fuelUsed ${r.fuelUsed} != ${exp.fuelUsed}`);
  }
  if (!eq(r.error, exp.error)) {
    diffs.push(`error ${JSON.stringify(r.error)} != ${JSON.stringify(exp.error)}`);
  }
  if (diffs.length) failures.push(`${c.name}: ${diffs.join("; ")}`);
  else passed++;
}

/* ---- JS-only guardrail tests (host extensions loc/net) ---- */
function assert(name, cond, detail = "") {
  if (cond) passed++;
  else failures.push(`${name}: ${detail}`);
}

const permSrc = [
  "main : Result<Str,Str> !io.loc,io.net ≔",
  "  loc() ≫ λplace. net(\"https://example.com/near?at=\" + place)",
  "show(main)",
].join("\n");

let r = run(permSrc, { allowed: ["io.out"] });
assert("guardrail-blocks-loc-net",
  !r.ok && eq(r.blockedEffects, ["io.loc", "io.net"]) && r.output.length === 0,
  JSON.stringify(r));

r = run(permSrc, { allowed: ["io.out", "io.loc"] });
assert("guardrail-blocks-net-only",
  !r.ok && eq(r.blockedEffects, ["io.net"]), JSON.stringify(r.blockedEffects));

r = run(permSrc, { allowed: ["io.out", "io.loc", "io.net"] });
assert("guardrail-allows-when-permitted",
  r.ok && r.output.length === 1 && r.output[0].includes("mock response"),
  JSON.stringify(r));

r = run(permSrc, { allowed: ["io.out"], enforcePermissions: false });
assert("runtime-gate-second-layer",
  !r.ok && r.error.message.includes("effect io.loc is not allowed"),
  JSON.stringify(r.error));

r = run("show(1)", { allowed: [] });
assert("guardrail-blocks-io-out",
  !r.ok && eq(r.blockedEffects, ["io.out"]), JSON.stringify(r.blockedEffects));

r = run("greet : Str→Unit !pure ≔ λname. show(name)\ngreet(\"world\")",
  { allowed: ["io.out"] });
assert("checker-rejects-undeclared",
  !r.ok && r.error.message.includes("undeclared effect"),
  JSON.stringify(r.error));

r = run("show(1 / 0)", { lang: "ja" });
assert("japanese-error", !r.ok && r.error.message === "0 で割ろうとした",
  JSON.stringify(r.error));

console.log(`conformance: ${passed} passed, ${failures.length} failed`);
for (const f of failures) console.log("FAIL " + f);
process.exit(failures.length ? 1 : 0);

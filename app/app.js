import { run, analyze } from "./sigma0.js";

/* ---------------- i18n ---------------- */
const STRINGS = {
  en: {
    title: "Σ0 Guardrail Demo",
    subtitle: "An AI-native language: effects are declared, checked, and gated.",
    online: "online",
    offline: "offline — fully functional",
    install: "Install",
    demos: "Demo programs",
    permissions: "Permissions (effect capabilities)",
    permissionsHint:
      "A program may only use effects you permit here. The checker knows every " +
      "effect a program needs before it runs — unpermitted programs are " +
      "refused up front, and the runtime gate refuses them again.",
    editor: "Σ0 code",
    fuelLimit: "Fuel limit",
    check: "Check",
    run: "Run",
    output: "Output",
    outputPlaceholder: "Press Run — output appears here.",
    about: "About Σ0",
    aboutBody:
      "Σ0 is an experimental programming language designed to be written by AI " +
      "agents, not humans. Every function declares its effects " +
      "(pure, io.out, io.loc, io.net, …); the checker rejects undeclared " +
      "effects before execution, execution is fuel-bounded so runaway code " +
      "stops, and errors are Result values (✓/✗) instead of exceptions. " +
      "This app runs the full checker and interpreter on your device and " +
      "works offline. Location and network are mocks — the permission gate " +
      "around them is real.",
    repoLink: "Source, spec and benchmarks on GitHub",
    footer: "Σ0 experimental v0.1 · Apache-2.0 · Works offline after first load",
    checkOk: "Check OK — types and effects are consistent.",
    runOk: "Ran successfully.",
    blocked: "Blocked by permission guardrail — nothing executed.",
    error: "Error",
    required: "requires",
    permitted: "permitted",
    missing: "not permitted",
    pure: "pure (no effects)",
    fuelUsed: (used, limit) => `Fuel used: ${used.toLocaleString()} / ${limit.toLocaleString()} steps`,
    unknownWarn: "Note: some effects could not be verified statically (unknown); the runtime gate still applies.",
    permDesc: {
      "io.out": "Print output (show)",
      "io.loc": "Read location — mock",
      "io.net": "Network fetch — mock",
    },
  },
  ja: {
    title: "Σ0 ガードレール・デモ",
    subtitle: "AIネイティブ言語：効果は宣言され、検査され、ゲートで守られる。",
    online: "オンライン",
    offline: "オフライン — 全機能動作中",
    install: "インストール",
    demos: "デモプログラム",
    permissions: "権限（効果ケイパビリティ）",
    permissionsHint:
      "プログラムは、ここで許可した効果しか使えません。チェッカは実行前に" +
      "必要な効果をすべて把握し、許可されていないプログラムは実行前に拒否されます。" +
      "実行時ゲートも二重に拒否します。",
    editor: "Σ0 コード",
    fuelLimit: "Fuel上限",
    check: "検査",
    run: "実行",
    output: "出力",
    outputPlaceholder: "「実行」を押すとここに出力されます。",
    about: "Σ0について",
    aboutBody:
      "Σ0は、人間ではなくAIエージェントが書くために設計された実験的" +
      "プログラミング言語です。すべての関数は効果（pure、io.out、io.loc、" +
      "io.net など）を宣言し、チェッカは宣言外の効果を実行前に拒否します。" +
      "実行はfuelで有界化され暴走コードは止まり、エラーは例外ではなく" +
      "Result値（✓/✗）です。このアプリはチェッカとインタプリタ全体を" +
      "端末上で動かし、オフラインでも動作します。位置情報とネットワークは" +
      "モックですが、その周りの権限ゲートは本物です。",
    repoLink: "GitHubでソース・仕様・ベンチマークを見る",
    footer: "Σ0 experimental v0.1 · Apache-2.0 · 初回読み込み後はオフライン動作",
    checkOk: "検査OK — 型・効果に問題なし。",
    runOk: "正常に実行されました。",
    blocked: "権限ガードレールによりブロック — 何も実行されていません。",
    error: "エラー",
    required: "必要",
    permitted: "許可済み",
    missing: "未許可",
    pure: "pure（効果なし）",
    fuelUsed: (used, limit) => `Fuel消費: ${used.toLocaleString()} / ${limit.toLocaleString()} ステップ`,
    unknownWarn: "注: 静的に検証できない効果（unknown）があります。実行時ゲートは適用されます。",
    permDesc: {
      "io.out": "出力表示（show）",
      "io.loc": "位置情報の取得 — モック",
      "io.net": "ネットワーク取得 — モック",
    },
  },
};

/* ---------------- demos (logic written in Σ0) ---------------- */
const DEMOS = [
  {
    id: "permission",
    title: { en: "Permission guardrail", ja: "権限ガードレール" },
    desc: {
      en: "This program needs io.loc and io.net. With the toggles off it is refused before execution. Turn them on one by one and run again.",
      ja: "このプログラムは io.loc と io.net を必要とします。トグルがオフだと実行前に拒否されます。1つずつオンにして再実行してみてください。",
    },
    fuel: 100000,
    code: [
      "# Declared effects: this program needs location + network.",
      "main : Result<Str,Str> !io.loc,io.net ≔",
      "  loc() ≫ λplace. net(\"https://example.com/near?at=\" + place)",
      "show(main)",
    ].join("\n"),
  },
  {
    id: "wordfreq",
    title: { en: "Word frequency", ja: "単語頻度カウンタ" },
    desc: {
      en: "Pure logic: count words with fold + an immutable map. Edit the text and re-run.",
      ja: "純粋なロジック：foldと不変マップで単語を数えます。テキストを編集して再実行できます。",
    },
    fuel: 100000,
    code: [
      "freq : Str→Map<Str,Int> !pure ≔",
      "  λtext. fold(λd w. put(d, w, get(d, w, 0) + 1), {}, split(text, \" \"))",
      "show(freq(\"the cat sat on the mat the cat\"))",
    ].join("\n"),
  },
  {
    id: "splitbill",
    title: { en: "Split the bill", ja: "割り勘計算" },
    desc: {
      en: "Errors are values: splitting among 0 people returns ✗ instead of crashing. Try split(0).",
      ja: "エラーは値です：0人で割るとクラッシュせず ✗ が返ります。split(0) を試してみてください。",
    },
    fuel: 100000,
    code: [
      "items ≔ ▷1200, 3400, 5600, 2300▽",
      "total ≔ sum(items)",
      "split : Int→Result<Int,Str> !pure ≔",
      "  λn. n ≤ 0 ? ✗\"no people\" : ✓(total / n)",
      "show(\"total \" + str(total))",
      "show(split(3))",
      "show(\"remainder \" + str(total - total / 3 * 3))",
    ].join("\n"),
  },
  {
    id: "fizzbuzz",
    title: { en: "FizzBuzz", ja: "FizzBuzz" },
    desc: {
      en: "No loop syntax: range + map. The effect of show propagates through map and is checked.",
      ja: "ループ構文なし：range + map。showの効果はmapを通して伝播し、検査されます。",
    },
    fuel: 100000,
    code: [
      "fb : Int→Str !pure ≔",
      "  λn. n % 15 = 0 ? \"FizzBuzz\" : n % 3 = 0 ? \"Fizz\" : n % 5 = 0 ? \"Buzz\" : str(n)",
      "map(show, map(fb, range(1, 15)))",
    ].join("\n"),
  },
  {
    id: "fib",
    title: { en: "Fibonacci + Result", ja: "フィボナッチ + Result" },
    desc: {
      en: "Recursion with Result propagation (≫): on ✗ the rest is skipped, no exceptions.",
      ja: "Result伝播（≫）付き再帰：✗ のとき残りはスキップされ、例外は起きません。",
    },
    fuel: 100000,
    code: [
      "fib : Int→Result<Int,Str> !pure ≔",
      "  λn. n < 0 ? ✗\"neg\" : n < 2 ? ✓n : fib(n - 1) ≫ λa. fib(n - 2) ≫ λb. ✓(a + b)",
      "show(fib(10))",
      "show(fib(-1))",
    ].join("\n"),
  },
  {
    id: "rejection",
    title: { en: "Undeclared effect", ja: "宣言外の効果" },
    desc: {
      en: "greet claims to be !pure but calls show (io.out). The checker refuses it before it ever runs — even with io.out permitted.",
      ja: "greetは !pure と宣言しながら show（io.out）を呼びます。io.outが許可されていても、チェッカが実行前に拒否します。",
    },
    fuel: 100000,
    code: [
      "greet : Str→Unit !pure ≔ λname. show(name)",
      "greet(\"world\")",
    ].join("\n"),
  },
  {
    id: "fuel",
    title: { en: "Fuel limit", ja: "Fuel上限" },
    desc: {
      en: "Infinite recursion, stopped by the fuel budget instead of hanging your phone. Watch the fuel meter.",
      ja: "無限再帰を、スマホを固まらせる代わりにfuel予算で止めます。fuelメーターを見てください。",
    },
    fuel: 10000,
    code: [
      "loop : Int→Int !pure ≔ λn. loop(n + 1)",
      "show(loop(0))",
    ].join("\n"),
  },
];

const PERMISSIONS = [
  { tag: "io.out", defaultOn: true },
  { tag: "io.loc", defaultOn: false },
  { tag: "io.net", defaultOn: false },
];

const SYMBOLS = ["≔", "λ", "▷", "▽", "✓", "✗", "≫", "▸", "∧", "∨", "¬",
  "≤", "≥", "≠", "→", "?", ":", "!pure", "!io.out"];

/* ---------------- state ---------------- */
const store = {
  get(key, fallback) {
    try {
      const v = localStorage.getItem("sigma0-app:" + key);
      return v === null ? fallback : JSON.parse(v);
    } catch { return fallback; }
  },
  set(key, value) {
    try { localStorage.setItem("sigma0-app:" + key, JSON.stringify(value)); }
    catch { /* private mode etc. */ }
  },
};

let lang = store.get("lang",
  (navigator.language || "en").startsWith("ja") ? "ja" : "en");
let currentDemo = store.get("demo", "permission");
const permState = store.get("perms",
  Object.fromEntries(PERMISSIONS.map(p => [p.tag, p.defaultOn])));

const $ = id => document.getElementById(id);
const t = () => STRINGS[lang];

function allowedEffects() {
  return PERMISSIONS.filter(p => permState[p.tag]).map(p => p.tag);
}

/* ---------------- rendering ---------------- */
function renderI18n() {
  document.documentElement.lang = lang;
  document.querySelectorAll("[data-i18n]").forEach(el => {
    const key = el.getAttribute("data-i18n");
    if (typeof t()[key] === "string") el.textContent = t()[key];
  });
  $("lang-toggle").textContent = lang === "en" ? "日本語" : "English";
  $("output").dataset.placeholder = t().outputPlaceholder;
  renderNetStatus();
  renderDemos();
  renderPerms();
}

function renderNetStatus() {
  const el = $("net-status");
  const online = navigator.onLine;
  el.textContent = online ? t().online : t().offline;
  el.classList.toggle("offline", !online);
}

function renderDemos() {
  const list = $("demo-list");
  list.innerHTML = "";
  for (const demo of DEMOS) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "demo-chip";
    btn.textContent = demo.title[lang];
    btn.setAttribute("role", "option");
    btn.setAttribute("aria-selected", String(demo.id === currentDemo));
    btn.addEventListener("click", () => selectDemo(demo.id, true));
    list.appendChild(btn);
  }
  const demo = DEMOS.find(d => d.id === currentDemo) || DEMOS[0];
  $("demo-desc").textContent = demo.desc[lang];
}

function renderPerms() {
  const list = $("perm-list");
  list.innerHTML = "";
  for (const perm of PERMISSIONS) {
    const row = document.createElement("div");
    row.className = "perm-row";
    const info = document.createElement("div");
    info.className = "perm-info";
    const tag = document.createElement("div");
    tag.className = "perm-tag";
    tag.textContent = "!" + perm.tag;
    const desc = document.createElement("div");
    desc.className = "perm-desc";
    desc.textContent = t().permDesc[perm.tag];
    info.append(tag, desc);

    const label = document.createElement("label");
    label.className = "switch";
    const input = document.createElement("input");
    input.type = "checkbox";
    input.checked = !!permState[perm.tag];
    input.setAttribute("aria-label", perm.tag);
    input.addEventListener("change", () => {
      permState[perm.tag] = input.checked;
      store.set("perms", permState);
    });
    const track = document.createElement("span");
    track.className = "track";
    label.append(input, track);
    row.append(info, label);
    list.appendChild(row);
  }
}

function renderPalette() {
  const palette = $("symbol-palette");
  palette.innerHTML = "";
  for (const sym of SYMBOLS) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "symbol-btn";
    btn.textContent = sym;
    btn.addEventListener("click", () => insertAtCursor(sym));
    palette.appendChild(btn);
  }
}

function insertAtCursor(text) {
  const ta = $("code");
  const start = ta.selectionStart ?? ta.value.length;
  const end = ta.selectionEnd ?? ta.value.length;
  ta.value = ta.value.slice(0, start) + text + ta.value.slice(end);
  const pos = start + text.length;
  ta.focus();
  ta.setSelectionRange(pos, pos);
  store.set("code", ta.value);
}

function selectDemo(id, loadCode) {
  currentDemo = id;
  store.set("demo", id);
  const demo = DEMOS.find(d => d.id === id) || DEMOS[0];
  if (loadCode) {
    $("code").value = demo.code;
    $("fuel-input").value = demo.fuel;
    store.set("code", demo.code);
    store.set("fuel", demo.fuel);
  }
  renderDemos();
  clearResult();
}

function clearResult() {
  $("status").innerHTML = "";
  $("output").textContent = "";
  $("fuel-bar").style.width = "0%";
  $("fuel-bar").classList.remove("hot");
  $("fuel-text").textContent = "";
}

function effectChips(effects, missing = []) {
  if (!effects.length) return `<code>${t().pure}</code>`;
  return effects.map(e =>
    `<code>${missing.includes(e) ? "✗ " : ""}!${e}</code>`).join(" ");
}

function showStatus(kind, headline, required, missing) {
  const parts = [`<span class="${kind}">${headline}</span>`];
  if (required) {
    parts.push(`<div class="meta">${t().required}: ${effectChips(required, missing)}</div>`);
  }
  if (missing && missing.length) {
    parts.push(`<div class="meta">${t().missing}: ${effectChips(missing)}</div>`);
  }
  if (required && required.includes("unknown")) {
    parts.push(`<div class="meta">${t().unknownWarn}</div>`);
  }
  $("status").innerHTML = parts.join("");
}

function highlightErrorLine(line) {
  if (!line) return;
  const ta = $("code");
  const lines = ta.value.split("\n");
  let start = 0;
  for (let i = 0; i < line - 1 && i < lines.length; i++) {
    start += lines[i].length + 1;
  }
  const end = start + (lines[line - 1] || "").length;
  ta.focus();
  ta.setSelectionRange(start, end);
}

function doCheck() {
  const src = $("code").value;
  const r = analyze(src, lang);
  $("output").textContent = "";
  if (r.ok) {
    const missing = r.requiredEffects.filter(
      e => e !== "unknown" && !allowedEffects().includes(e));
    showStatus(missing.length ? "blocked" : "ok",
      missing.length ? t().blocked : t().checkOk,
      r.requiredEffects, missing);
  } else {
    showStatus("err",
      `${t().error}${r.error.line ? ` (${r.error.line}:${r.error.col})` : ""}: ${r.error.message}`);
    highlightErrorLine(r.error.line);
  }
}

function doRun() {
  const src = $("code").value;
  const fuel = Math.max(100, parseInt($("fuel-input").value, 10) || 100000);
  $("fuel-input").value = fuel;
  store.set("fuel", fuel);
  const r = run(src, { allowed: allowedEffects(), fuel, lang });

  const lines = [...r.output, ...r.results];
  $("output").textContent = lines.join("\n");

  const pct = Math.min(100, (r.fuelUsed / r.fuelLimit) * 100);
  $("fuel-bar").style.width = pct + "%";
  $("fuel-bar").classList.toggle("hot", pct > 90);
  $("fuel-text").textContent = t().fuelUsed(r.fuelUsed, r.fuelLimit);

  if (r.ok) {
    showStatus("ok", t().runOk, r.requiredEffects, []);
  } else if (r.blockedEffects.length) {
    showStatus("blocked", t().blocked, r.requiredEffects, r.blockedEffects);
  } else {
    showStatus("err",
      `${t().error}${r.error.line ? ` (${r.error.line}:${r.error.col})` : ""}: ${r.error.message}`,
      r.requiredEffects.length ? r.requiredEffects : null, []);
    highlightErrorLine(r.error.line);
  }
}

/* ---------------- wiring ---------------- */
function init() {
  renderPalette();
  renderI18n();

  const savedCode = store.get("code", null);
  const demo = DEMOS.find(d => d.id === currentDemo) || DEMOS[0];
  $("code").value = savedCode ?? demo.code;
  $("fuel-input").value = store.get("fuel", demo.fuel);

  $("code").addEventListener("input", e => store.set("code", e.target.value));
  $("run-btn").addEventListener("click", doRun);
  $("check-btn").addEventListener("click", doCheck);
  $("lang-toggle").addEventListener("click", () => {
    lang = lang === "en" ? "ja" : "en";
    store.set("lang", lang);
    renderI18n();
  });
  window.addEventListener("online", renderNetStatus);
  window.addEventListener("offline", renderNetStatus);

  let installPrompt = null;
  window.addEventListener("beforeinstallprompt", e => {
    e.preventDefault();
    installPrompt = e;
    $("install-btn").hidden = false;
  });
  $("install-btn").addEventListener("click", async () => {
    if (!installPrompt) return;
    installPrompt.prompt();
    await installPrompt.userChoice;
    installPrompt = null;
    $("install-btn").hidden = true;
  });

  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("sw.js").catch(() => { /* file:// etc. */ });
  }
}

init();

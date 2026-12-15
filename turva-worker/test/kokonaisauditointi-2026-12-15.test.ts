import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import worker from "../src/worker.ts";
import { stripTypes } from "../test-support/strip-types.ts";

// Regression tests for the three verified findings of the whole-codebase outside audit of 2026-12-15 (Tek-1012, site 3.301.0).
// H1: the hosted parity check refused no css-what parent combinator (<) and no column combinator (||), and css-select runs a
// chain of "<" and ">" in exponential time on a page with many items. L14: the css-select aliases :selected and :checked expand
// into :has(), which the hosted check refuses by name. H2: a followed redirect Location was masked from the raw header text, so a
// zero-width character between the two slashes hid the user information from the mask and the report showed it. Characters
// outside printable ASCII are built with String.fromCharCode, so this file stays ASCII.

// ---------------------------------------------------------------- H1 and L14

const limiter = { async limit() { return { success: true }; } };
function parityPost(selector: string) {
  const init = { method: "POST", headers: { accept: "application/json", "content-type": "application/json", "cf-connecting-ip": "203.0.113.9" }, body: JSON.stringify({ url: "https://turva.dev/guides/llms-txt", selector }) };
  return worker.fetch(new Request("https://turva.dev/markdown-parity-check", init), { PARITY_LIMITER: limiter });
}
// A refused selector is answered before either page is fetched, so the report's sources carry no status and no bytes. The test
// reads that and never a limit in milliseconds (mds/gotchas.md 2026-12-15 (jatko 2)). A selector that passes the guard leaves
// both fetched pages in sources, whether it then matches something or not (a 422 "matched nothing" is not a guard refusal).
async function passesGuard(selector: string) {
  const res = await parityPost(selector);
  const report = JSON.parse(await res.text());
  assert.notDeepEqual(report.sources, UNFETCHED, selector);
  assert.equal(report.sources.html.status, 200, selector);
  assert.ok(!/combinator|pseudo-class|not valid/.test(report.summary.error || ""), selector + " -> " + report.summary.error);
}
const UNFETCHED = { html: { kind: "url", bytes: 0 }, markdown: { kind: "url", bytes: 0 } };
const PARENT_SENTENCE = "The CSS selector uses the parent combinator (<) or the column combinator (||), which this hosted version does not run.";
const ALIAS_SENTENCE = "The CSS selector uses the :selected or :checked pseudo-class, which css-select expands into :has() and this hosted version does not run.";

async function refused(selector: string, sentence: string) {
  const res = await parityPost(selector);
  assert.equal(res.status, 422, selector);
  const report = JSON.parse(await res.text());
  assert.equal(report.summary.result, "error", selector);
  assert.equal(report.summary.error, sentence, selector);
  assert.equal(report.summary.errorValue, selector, selector);
  assert.deepEqual(report.sources, UNFETCHED, selector + " must be refused before any page is fetched");
}

test("H1: the parent combinator < is refused at the top level, inside :not() and :is(), and in a comma list, before any fetch", async () => {
  const blowup = "z < * > * < * > * < * > * < * > *";
  for (const sel of [
    blowup,
    "article < main",
    "p<main",
    "main:not(p < main)",
    "main:is(p < main)",
    "main:is(a, p < main)",
    "main, p < main",
    "p < main, main"
  ]) await refused(sel, PARENT_SENTENCE);
});

test("H1: the column combinator || is refused at the top level, inside :not() and :is(), and in a comma list, before any fetch", async () => {
  for (const sel of [
    "col || td",
    "col||td",
    "main:not(col || td)",
    "main:is(col || td)",
    "main, col || td",
    "col || td, main"
  ]) await refused(sel, PARENT_SENTENCE);
});

test("H1 control: a normal selector still passes the guard and runs on both fetched pages", async () => {
  for (const sel of ["main > article p", "main", "main p, article p", "main:not(.zz) > h1", "main li + li"]) await passesGuard(sel);
});

test("L14: :selected and :checked, the css-select aliases that expand into :has(), are refused by name, before any fetch", async () => {
  for (const sel of [
    ":selected",
    "option:selected",
    ":checked",
    "input:checked",
    "INPUT:CHECKED",
    ":Selected",
    "main:not(:checked)",
    "main:is(option:selected, p)",
    "main, input:checked"
  ]) await refused(sel, ALIAS_SENTENCE);
});

test("L14 control: aliases that do not expand into :has() or deeper nesting are not refused", async () => {
  for (const sel of ["a:any-link", "input:disabled", "p:empty", "h1:header"]) await passesGuard(sel);
});

test("the selectors that were refused before are still refused with their own sentences", async () => {
  const cases: Array<[string, RegExp]> = [
    ["* ~ * ~ *", /more than 1 general-sibling combinator \(~\)/],
    ["main:has(h1)", /uses the :has\(\) pseudo-class/],
    ["li:nth-child(2)", /:nth-child\(\), :nth-last-child\(\)/],
    [":is(:not(a))", /functional pseudo-class inside the argument of another one/]
  ];
  for (const [sel, re] of cases) {
    const res = await parityPost(sel);
    assert.equal(res.status, 422, sel);
    assert.match(JSON.parse(await res.text()).summary.error, re, sel);
  }
});

// ---------------------------------------------------------------- H2

interface Internals {
  maskLocation(href: string, base?: string, written?: string): string;
  fetchLlmsTxt(host: string, path?: string, accept?: string, sign?: unknown): Promise<Record<string, unknown>>;
}
function loadInternals(): Internals {
  let src = stripTypes(readFileSync(new URL("../src/worker.ts", import.meta.url), "utf8"));
  const imp = /^import \{[^}]*\} from "markdown-parity-check";(\r?)$/m;
  const cssImp = /^import \{[^}]*\} from "css-what";(\r?)$/m;
  const exp = /\nexport \{[^}]*\};?\s*$/;
  assert.ok(imp.test(src) && cssImp.test(src) && exp.test(src), "worker.ts has its two imports and its export list");
  src = src.replace(imp, "$1").replace(cssImp, "$1").replace(exp, "\n");
  return new Function('"use strict";\n' + src + "\nreturn { maskLocation, fetchLlmsTxt };")();
}
const w = loadInternals();
const bytes = (s: string): string => String.fromCharCode(...Buffer.from(s, "utf8"));
const LLMS = "# T\n\n> s\n\n## Docs\n\n- [G](https://example.com/g)\n";

// The Location header reaches the code as bytes, so the invisible character is passed as its UTF-8 bytes.
async function followed(location: string): Promise<Record<string, unknown>> {
  const saved = globalThis.fetch;
  globalThis.fetch = (async (u: unknown) => {
    const url = String(u);
    if (url === "https://example.com/llms.txt") return new Response(null, { status: 302, headers: { location: bytes(location) } });
    return new Response(LLMS, { status: 200, headers: { "content-type": "text/plain; charset=utf-8" } });
  }) as typeof fetch;
  try { return await w.fetchLlmsTxt("example.com"); } finally { globalThis.fetch = saved; }
}

test("H2: a followed redirect with U+200B, U+200E or U+034F between the two slashes shows no user information in the report", async () => {
  for (const code of [0x200b, 0x200e, 0x034f]) {
    const ch = String.fromCharCode(code);
    const r = await followed("/" + ch + "/user:CANARY@example.com/x");
    // finalUrl is the raw address the fetch used; the report shows shownFinalUrl and redirectedFrom, which are the masked readings.
    const shown = JSON.stringify({ from: r.redirectedFrom, to: r.shownFinalUrl });
    assert.ok(!shown.includes("CANARY"), code.toString(16) + " -> " + shown);
    assert.ok(!shown.includes("user:"), code.toString(16) + " -> " + shown);
    assert.equal(r.status, 200, code.toString(16) + " the redirect is followed");
    assert.equal(r.shownFinalUrl, "https://example.com/***", code.toString(16));
  }
});

test("H2 control: a plain followed redirect and the Tek-898 path case keep their readings", async () => {
  const ok = await followed("/llms-copy.txt");
  assert.equal(ok.status, 200);
  assert.equal(ok.finalUrl, "https://example.com/llms-copy.txt");
  // A slash before the first @ makes the text a path, so it is shown as a path and is not masked (agent-memory/project-do-not-fix.md, Tek-898).
  assert.equal(w.maskLocation("CORP/erik:CANARY/sub@example.com", "https://example.com/"), "https://example.com/CORP/erik:CANARY/sub@example.com");
  const path = await followed("CORP/erik:secret/sub@example.com");
  assert.equal(path.status, 200);
  assert.equal(path.finalUrl, "https://example.com/CORP/erik:secret/sub@example.com");
  // No shownFinalUrl means the address is shown as it is: the chain was not marked as hidden.
  assert.equal(path.shownFinalUrl, undefined);
});

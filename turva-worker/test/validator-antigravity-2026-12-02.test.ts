import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import worker from "../src/worker.ts";
import { validatorEnv } from "../test-support/validator-env.ts";
import { stripTypes } from "../test-support/strip-types.ts";

// Tests for the hosted validator, the Antigravity security audit of 2026-12-02 (Tek-944): K1 (the Base URL line in
// linear time), K2 (the no-html scan in linear time), K3a and D1 (a Link header target that begins with an invisible
// character written as UTF-8 bytes), E4 (the content-type detail is cut) and E3 (an A2A error echoes a cleaned, cut
// identifier). The package turva-llms-txt-validator 0.9.4 carries the same cases in test/antigravity-2026-12-02.test.ts.
// baseUrlValue, hasHtmlMarkup and validateLlmsTxt are not exported, so they are run from the type-stripped source, the way
// test/fuzz-2026-11-22.test.ts does. Characters outside printable ASCII are built with String.fromCharCode, so this file
// stays ASCII.

const env = validatorEnv();
const head = "# T\n\n> s\n\n## Docs\n\n- [G](https://example.com/g)\n";
const ZWSP = String.fromCharCode(0x200b);
const IDEOGRAPHIC_SPACE = String.fromCharCode(0x3000);
const WORD_JOINER = String.fromCharCode(0x2060);
const RLO = String.fromCharCode(0x202e);
const RLI = String.fromCharCode(0x2067);
const BEL = String.fromCharCode(7);
const ESC = String.fromCharCode(27);
const EMOJI = String.fromCharCode(0xd83d, 0xde00);

interface Check { id: string; status: string; detail: string }
interface Internals {
  baseUrlValue(line: string): string | null;
  hasHtmlMarkup(text: string): boolean;
  validateLlmsTxt(f: Record<string, unknown>): Check[];
}

function loadInternals(): Internals {
  let src = stripTypes(readFileSync(new URL("../src/worker.ts", import.meta.url), "utf8"));
  const imp = /^import \{[^}]*\} from "markdown-parity-check";(\r?)$/m;
  const cssImp = /^import \{[^}]*\} from "css-what";(\r?)$/m;
  const exp = /\nexport \{[^}]*\};?\s*$/;
  assert.ok(imp.test(src) && cssImp.test(src) && exp.test(src), "worker.ts has its two imports and its export list");
  src = src.replace(imp, "$1").replace(cssImp, "$1").replace(exp, "\n");
  return new Function('"use strict";\n' + src + "\nreturn { baseUrlValue, hasHtmlMarkup, validateLlmsTxt };")();
}
const internals = loadInternals();

// The two forms the linear code replaced, kept here as the reference of the differential cases below.
const OLD_BASE = /^ {0,3}Base URL:[ \t]*(.*?)[ \t]*$/;
// The attribute separator is white space or a slash since 2026-12-05 (F5 of the second Antigravity run), and any run of the two
// since the independent check of 2026-12-06: the reference takes the same.
// Updated for CommonMark 0.31.2 sections 6.5 and 6.6 (Tek-976): an inline HTML comment must close ("<!-->", "<!--->" or
// "<!--...-->"), and a valid email autolink (such as "<br/xhref@click>") is an autolink and not a tag. The no-html check
// reads both at the level of the document, so the differential cases below go through validateLlmsTxt.
const OLD_HTML = /<[a-zA-Z][a-zA-Z0-9-]*(?:[\s\/]+[^\s"'<>\/=\p{L}\p{N}_]*[\p{L}\p{N}_][^\s"'<>\/=]*(?:\s*=\s*(?:"[^"]*"|'[^']*'|(?!["'])[^\s<>]+))?)*\s*\/?>|<\/[a-zA-Z][a-zA-Z0-9-]*\s*>|<!-->|<!--->|<!--[\s\S]*?-->/u;
const K2_EMAIL_AUTOLINK = /<[a-zA-Z0-9.!#$%&'*+\/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*>/g;
const noHtmlWarns = (s: string): boolean => internals.validateLlmsTxt(file(head + "\n" + s + "\n")).find((c: { id: string }) => c.id === "no-html")!.status === "warn";

// Growth check, inline as in test/llms-validator-round3.test.ts, because this repo's runner treats
// every file under test/ as a test file. A ratio and not a limit in milliseconds: a fixed limit
// failed on the slower CI runners (2026-12-02, Tek-944), and the ratio of the fastest runs of two
// inputs, the second eight times the first, tells a linear scan (about 8x) from a quadratic one
// (about 64x) on any machine. The limit is sizes ** 1.5, about 22.6 for 8x.
async function timeIt(work: (input: string) => unknown, input: string, reps: number): Promise<number> {
  const started = performance.now();
  for (let i = 0; i < reps; i++) {
    const out = work(input);
    if (out instanceof Promise) await out;
  }
  return performance.now() - started;
}

async function assertLinear(label: string, work: (input: string) => unknown, small: string, large: string): Promise<void> {
  const sizes = large.length / small.length;
  const limit = sizes ** 1.5;
  await timeIt(work, large, 1);
  await timeIt(work, small, 1);
  let reps = 1;
  while (reps < 4096 && (await timeIt(work, small, reps)) < 1) reps *= 2;
  const begun = performance.now();
  let minSmall = Infinity;
  let minLarge = Infinity;
  let rounds = 0;
  let ratio = Infinity;
  for (;;) {
    minSmall = Math.min(minSmall, await timeIt(work, small, reps));
    minLarge = Math.min(minLarge, await timeIt(work, large, reps));
    rounds++;
    ratio = minLarge / minSmall;
    if (rounds >= 9 && ratio < limit) break;
    if (rounds >= 60 || (rounds >= 9 && performance.now() - begun > 4000)) break;
  }
  assert.ok(ratio < limit, label + ": " + sizes.toFixed(1) + "x the input took " + ratio.toFixed(1) + "x as long after " + rounds + " rounds, limit " + limit.toFixed(1));
}
const file = (text: string) => ({ status: 200, contentType: "text/plain", text, bytes: Buffer.byteLength(text), truncated: false, finalUrl: "https://example.com/llms.txt", linkHeader: "" });
const one = (checks: Check[], id: string): Check => checks.find((c) => c.id === id)!;

// One validation through the route, with the network stubbed. The Link header of the home page is given as bytes, the
// way fetch hands it out: one code unit per byte.
async function validate(llms: string, opts: { link?: string; accept?: string; contentType?: string } = {}): Promise<{ checks: Check[]; body: string }> {
  const orig = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const u = new URL(typeof input === "string" ? input : (input as Request).url);
    if (u.pathname === "/llms.txt") return new Response(llms, { status: 200, headers: { "content-type": opts.contentType ?? "text/plain; charset=utf-8" } });
    if (u.pathname === "/") {
      const headers: Record<string, string> = { "content-type": "text/html" };
      if (opts.link !== undefined) headers.link = opts.link;
      return new Response("<!doctype html><html><head></head><body></body></html>", { status: 200, headers });
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
  try {
    const res = await worker.fetch(new Request("https://turva.dev/llms-txt-validator?url=example.com", { headers: { accept: opts.accept ?? "application/json" } }), env, {} as ExecutionContext);
    const body = await res.text();
    const checks = (opts.accept ?? "application/json") === "application/json" ? (JSON.parse(body) as { checks: Check[] }).checks : [];
    return { checks, body };
  } finally {
    globalThis.fetch = orig;
  }
}
const bytes = (s: string): string => String.fromCharCode(...Buffer.from(s, "utf8"));

// ---------------------------------------------------------------- K1

test("K1: the Base URL line reads like the regex it replaced", () => {
  const lines = ["Base URL: https://example.com/docs", "   Base URL:\t https://example.com/  \t", "Base URL:", "Base URL:   ", "    Base URL: x", "Base URL: a\rb", "Base URL: a" + String.fromCharCode(0x2028), " Base URL:\t\t", "base url: x", "Base URL: " + ZWSP + " x " + ZWSP, "Base URL:x y\tz\t "];
  for (const l of lines) {
    const m = OLD_BASE.exec(l);
    assert.equal(internals.baseUrlValue(l), m ? m[1] : null, JSON.stringify(l));
  }
});

test("K1: the Base URL value reaches the links check as before", async () => {
  const mk = (line: string) => "# T\n> s\n" + line + "\n## Docs\n- [G](/g)\n";
  const valid = await validate(mk("Base URL: https://example.com/docs"));
  assert.equal(one(valid.checks, "links").status, "pass");
  assert.match(one(valid.checks, "links").detail, /resolve against the Base URL line/);
  const tabbed = await validate(mk("   Base URL:\t https://example.com/  \t"));
  assert.match(one(tabbed.checks, "links").detail, /resolve against the Base URL line/);
  const bad = await validate(mk("Base URL: not a url"));
  assert.equal(one(bad.checks, "links").status, "warn");
  assert.match(one(bad.checks, "links").detail, /Base URL line at line 3 is not an absolute/);
  const none = await validate(mk("    Base URL: https://example.com/"));
  assert.match(one(none.checks, "links").detail, /A Base URL line keeps them working/, "four spaces make an indented code line, not a Base URL line");
});

test("K1: a long run of spaces and tabs in a Base URL line takes linear time", async () => {
  const shapes: Array<(run: string) => string> = [(r) => "Base URL: a" + r + "x", (r) => "Base URL:" + r, (r) => "   Base URL:" + r + "x" + r];
  for (const shape of shapes) {
    await assertLinear("Base URL line", (line) => internals.baseUrlValue(line), shape(" \t".repeat(16 * 1024)), shape(" \t".repeat(128 * 1024)));
  }
  const whole = (n: number) => "# T\n> s\nBase URL: a" + " \t".repeat(n) + "x\n## Docs\n- [G](/g)\n";
  await assertLinear("whole validation", (text) => internals.validateLlmsTxt(file(text)), whole(16 * 1024), whole(128 * 1024));
});

// ---------------------------------------------------------------- K2

test("K2: the no-html scan gives the verdicts of the regex it replaced, on a generated corpus", () => {
  const toks = ["<a", "<b", "<", ">", "/>", "/", "=", "\"", "'", " ", "\n", "\t", "href", "x", "y=", "<a ", "<a href=\"", "<a href='", "<br/", "</a>", "</a", "</", "<!--", "&nbsp;", "_", "@click", "1", "-", "+", "`", "a", "x=y/", "x=>", "a=\"<a b='"];
  let seed = 20261202;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  let cases = 0;
  // The corpus of the package (turva-llms-txt-validator, test/antigravity-2026-12-02.test.ts): each case starts with "x" and
  // holds no line break, backtick or tab, so the regex reference and the document reading meet on one paragraph line.
  const pkgToks = ["<a", "<b", "<", ">", "/>", "/", "=", "\"", "'", " ", "href", "x", "y=", "<a ", "<a href=\"", "<a href='", "<br/", "</a>", "</a", "</", "<!--", "_", "@click", "1", "-", "+", "a", "x=y/", "x=>", "a=\"<a b='"];
  for (let i = 0; i < 3000; i++) {
    let s = "x";
    const len = 1 + Math.floor(rnd() * 20);
    for (let k = 0; k < len; k++) s += pkgToks[Math.floor(rnd() * pkgToks.length)];
    cases++;
    assert.equal(noHtmlWarns(s), OLD_HTML.test(s.replace(K2_EMAIL_AUTOLINK, " ")), JSON.stringify(s));
  }
  assert.equal(cases, 3000);
  for (const s of ["<div>x</div>", "<a href=\"/x\">x</a>", "<br/>", "<img src=x alt='y'>", "text <!-- c --> text", "<a @click=go>", "<a data-x=\"<a b='\" c=x>", "a <b + c > d", "<div class=\"x\"", "<a href=\"x\"", "1 < 2 and 3 > 2", "<a b=\"<a c='\" d=e'"]) {
    assert.equal(noHtmlWarns(s), OLD_HTML.test(s), JSON.stringify(s));
  }
});

test("K2: the no-html check keeps its verdicts through the route", async () => {
  for (const s of ["<div>x</div>", "<a data-x=\"<a b='\" c=x>", "text <!-- c --> text"]) assert.equal(one((await validate(head + "\n" + s + "\n")).checks, "no-html").status, "warn", s);
  for (const s of ["a <b + c > d", "<div class=\"x\"", "<a b=\"<a c='\" d=e'"]) assert.equal(one((await validate(head + "\n" + s + "\n")).checks, "no-html").status, "pass", s);
});

test("K2: a text of many tag starts with quoted values takes linear time", async () => {
  const chunk = " a=\"<a b='\" c=x'";
  const text = "# T\n\n<a" + chunk.repeat(Math.floor((256 * 1024 - 7) / chunk.length));
  assert.ok(text.length > 255 * 1024);
  assert.equal(internals.hasHtmlMarkup(text), false);
  const doc = (n: number) => "# T\n\n<a" + chunk.repeat(n);
  const n = Math.floor((256 * 1024 - 7) / chunk.length);
  await assertLinear("no-html scan", (t) => internals.hasHtmlMarkup(t), doc(Math.floor(n / 8)), doc(n));
  await assertLinear("whole validation", (t) => internals.validateLlmsTxt(file(t)), doc(Math.floor(n / 8)), doc(n));
});

// ---------------------------------------------------------------- K3a and D1

test("K3a: a Link target that begins with an invisible character written as UTF-8 bytes is masked in JSON and HTML", async () => {
  for (const prefix of [ZWSP, IDEOGRAPHIC_SPACE, WORD_JOINER]) {
    for (const rel of ['rel="describedby"', 'rel="alternate"; type="text/markdown"']) {
      const link = bytes("<" + prefix + "//CANARY-user:CANARY-secret@example.com/llms.txt>; " + rel);
      const j = await validate(head, { link });
      assert.ok(!j.body.includes("CANARY"), "JSON output for " + prefix.charCodeAt(0).toString(16) + " " + rel);
      const id = rel.includes("describedby") ? "v2-describedby" : "v2-markdown-alternate";
      assert.equal(one(j.checks, id).status, "pass", "the relation is still read: " + one(j.checks, id).detail);
      const h = await validate(head, { link, accept: "text/html" });
      assert.ok(!h.body.includes("CANARY"), "HTML output for " + prefix.charCodeAt(0).toString(16) + " " + rel);
    }
  }
});

test("D1: an invisible-only or bare-fragment Link target, written as UTF-8 bytes, points nowhere", async () => {
  for (const target of [ZWSP, IDEOGRAPHIC_SPACE, WORD_JOINER + ZWSP, "#", ZWSP + "#top", IDEOGRAPHIC_SPACE + "#"]) {
    for (const rel of ['rel="describedby"', 'rel="alternate"; type="text/markdown"']) {
      const r = await validate(head, { link: bytes("<" + target + ">; " + rel) });
      const id = rel.includes("describedby") ? "v2-describedby" : "v2-markdown-alternate";
      assert.equal(one(r.checks, id).status, "info", target.charCodeAt(0).toString(16) + " " + rel + ": " + one(r.checks, id).detail);
    }
  }
  const real = await validate(head, { link: bytes('</llms.txt>; rel="describedby"') });
  assert.equal(one(real.checks, "v2-describedby").status, "pass", "a real target still passes");
});

// ---------------------------------------------------------------- E4

test("E4: a long content-type is cut in the detail", async () => {
  const r = await validate(head, { contentType: "text/" + "x".repeat(500) });
  const c = one(r.checks, "content-type");
  assert.equal(c.status, "warn");
  assert.ok(!/x{121}/.test(c.detail), "the detail holds at most 120 characters of the type: " + c.detail.length);
  assert.ok(c.detail.startsWith("content-type is text/xxx"));
});

// ---------------------------------------------------------------- E3

const send = (skillId: string) => worker.fetch(new Request("https://turva.dev/v1/message:send", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ message: { role: "user", parts: [], messageId: "e3", metadata: { skillId } } })
}), env, {} as ExecutionContext);

test("E3: an unknown skillId is echoed without bidi and control characters, cut to 128 code points", async () => {
  const r = await send("a".repeat(127) + EMOJI + "b".repeat(50));
  assert.equal(r.status, 400);
  const j = await r.json() as { error: { data: { skillId: string } } };
  assert.equal(j.error.data.skillId, "a".repeat(127) + EMOJI, "the cut keeps the surrogate pair whole");
  const dirty = await send("x" + RLO + "y" + RLI + "z" + BEL + ESC + "[2J");
  const d = await dirty.json() as { error: { data: { skillId: string } } };
  assert.equal(d.error.data.skillId, "xyz[2J");
});

test("E3: a task id in the path is echoed without bidi and control characters, cut to 128 code points", async () => {
  const id = "a".repeat(127) + EMOJI + "b".repeat(50);
  const r = await worker.fetch(new Request("https://turva.dev/v1/tasks/" + encodeURIComponent(id)), env, {} as ExecutionContext);
  assert.equal(r.status, 404);
  const j = await r.json() as { error: { data: { taskId: string } } };
  assert.equal(j.error.data.taskId, "a".repeat(127) + EMOJI);
  const dirty = await worker.fetch(new Request("https://turva.dev/v1/tasks/" + encodeURIComponent("t" + RLO + "u" + BEL + "v")), env, {} as ExecutionContext);
  const d = await dirty.json() as { error: { data: { taskId: string } } };
  assert.equal(d.error.data.taskId, "tuv");
  const plain = await worker.fetch(new Request("https://turva.dev/v1/tasks/abc-123"), env, {} as ExecutionContext);
  assert.deepEqual((await plain.json() as { error: { data: unknown } }).error.data, { taskId: "abc-123" });
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypes } from "../test-support/strip-types.ts";

// Regression tests for the hosted validator, the second Antigravity security audit of 2026-12-05 (fix plan K2 and the decisions
// of batch 1): V1 to V7 of the verified findings, the Link header trim (E4), and the four no-html and invisible-text decisions
// (F3, F5, F6, E5). Every address from the checked site goes through shownTarget() before it reaches a detail: invisible, control,
// bidi and noncharacter characters out, then the mask, then the cut to 120. The package turva-llms-txt-validator carries the same
// cases in test/antigravity-2026-12-05.test.ts. The functions are not exported, so they are run from the type-stripped source, the
// way test/validator-antigravity-2026-12-02.test.ts does. Characters outside printable ASCII are built with String.fromCharCode,
// so this file stays ASCII.

interface Check { id: string; status: string; detail: string }
interface Internals {
  maskLocation(href: string, base?: string, written?: string): string;
  shownTarget(raw: string, base?: string, written?: string): string;
  validateLlmsTxt(f: Record<string, unknown>): Check[];
  validateV2Discovery(found: Record<string, unknown> | null): Check[];
  findLinkRelations(html: string, linkHeader: string, readCut?: boolean, homeUrls?: string[]): { describedby: string | null; markdown: string | null };
  fetchLlmsTxt(host: string, path?: string, accept?: string, sign?: unknown): Promise<{ redirect?: boolean; location?: string }>;
  validatorEcho(typed: string, shown: string): string;
  a2aEchoId(s: string): string;
}

function loadInternals(): Internals {
  let src = stripTypes(readFileSync(new URL("../src/worker.ts", import.meta.url), "utf8"));
  const imp = /^import \{[^}]*\} from "markdown-parity-check";(\r?)$/m;
  const cssImp = /^import \{[^}]*\} from "css-what";(\r?)$/m;
  const exp = /\nexport \{[^}]*\};?\s*$/;
  assert.ok(imp.test(src) && cssImp.test(src) && exp.test(src), "worker.ts has its two imports and its export list");
  src = src.replace(imp, "$1").replace(cssImp, "$1").replace(exp, "\n");
  return new Function('"use strict";\n' + src + "\nreturn { maskLocation, shownTarget, validateLlmsTxt, validateV2Discovery, findLinkRelations, fetchLlmsTxt, validatorEcho, a2aEchoId };")();
}
const w = loadInternals();

const head = "# T\n\n> s\n\n## Docs\n\n- [G](https://example.com/g)\n";
const ZWSP = String.fromCharCode(0x200b);
const FFFE = String.fromCharCode(0xfffe);
const FFFF = String.fromCharCode(0xffff);
const FDD0 = String.fromCharCode(0xfdd0);
const FFFC = String.fromCharCode(0xfffc);
const SUPP_NONCHAR = String.fromCodePoint(0x1fffe);
const TAG_START = String.fromCodePoint(0xe0001);
const LRM = String.fromCharCode(0x200e);
const checks = (text: string): Check[] => w.validateLlmsTxt({ status: 200, contentType: "text/plain", text, bytes: Buffer.byteLength(text), truncated: false });
const check = (cs: Check[], id: string): Check => cs.find((c) => c.id === id)!;
const bytes = (s: string): string => String.fromCharCode(...Buffer.from(s, "utf8"));

async function withFetch<T>(handler: (url: string) => Response, work: () => Promise<T>): Promise<T> {
  const saved = globalThis.fetch;
  globalThis.fetch = (async (u: unknown) => handler(String(u))) as typeof fetch;
  try { return await work(); } finally { globalThis.fetch = saved; }
}

// ---------------------------------------------------------------- V1

test("V1: a // or invalid-scheme target with a ? or # before the @ no longer shows the start of the password", () => {
  for (const t of [
    "//user:CANARY/pass?x@example.com",
    "//user:CANARY/pass#x@example.com",
    "my_app://user:CANARY/pass?x@example.com",
    "1app://user:CANARY/pass#x@example.com",
    "ht tps://user:CANARY/pass?x@example.com"
  ]) {
    assert.ok(!w.maskLocation(t).includes("CANARY"), "maskLocation " + JSON.stringify(t) + " -> " + w.maskLocation(t));
  }
  assert.equal(w.maskLocation("//user:CANARY/pass?x@example.com"), "//***");
  assert.equal(w.maskLocation("my_app://user:CANARY/pass?x@example.com"), "//***");
  // Controls: a valid scheme keeps its answer, and a plain address keeps its host and path.
  assert.equal(w.maskLocation("https://user:CANARY/pass?x@example.com"), "https://***");
  assert.equal(w.maskLocation("https://example.com/a?b=1#f"), "https://example.com/a?b=***");
});

// ---------------------------------------------------------------- F3 of the Worker run (schemeless path with a colon)

// Not changed on purpose (Tek-898, Tek-956): a slash before the first @ makes the text a path, as every URL parser reads it.
// Masking "CORP/erik:x/sub@host" would also mask real paths such as "img/photo:1@2x.png", and the text is the checked site's
// own Location value shown to the same caller.
test("Worker F3: a schemeless path with a slash before its first @ stays a path, the documented rule of Tek-898", () => {
  const base = "https://example.com/";
  assert.equal(w.maskLocation("CORP/erik:CANARY/sub@example.com", base), "https://example.com/CORP/erik:CANARY/sub@example.com");
  assert.equal(w.maskLocation("img/photo:1@2x.png", base), "https://example.com/img/photo:1@2x.png");
  assert.equal(w.maskLocation("docs/@name", base), "https://example.com/docs/@name");
  assert.equal(w.maskLocation("path@2x.png", base), "https://example.com/path@2x.png");
  assert.equal(w.maskLocation("/user:x@example.com", base), "https://example.com/user:x@example.com");
  assert.equal(w.maskLocation("a/b@c.png", base), "https://example.com/a/b@c.png");
});

// ---------------------------------------------------------------- V2

test("V2: a link target is cleaned before it is masked and cut, so an invisible character hides neither a password nor a path", () => {
  const cases: Array<[string, string]> = [
    ['<head><link rel="describedby" href="/&#x200b;/user:CANARY@example.com/llms.txt"></head>', "describedby"],
    ['<head><link rel="describedby" href="/&#x2060;/user:CANARY@example.com/llms.txt"></head>', "describedby"],
    ['<head><link rel="alternate" type="text/markdown" href="/&#x202e;/user:CANARY@example.com/a.md"></head>', "markdown"]
  ];
  for (const [html, rel] of cases) {
    const found = w.findLinkRelations(html, "", false, ["https://example.com/"]);
    const out = w.validateV2Discovery(found);
    const detail = check(out, rel === "describedby" ? "v2-describedby" : "v2-markdown-alternate").detail;
    assert.ok(!detail.includes("CANARY"), detail);
    assert.ok(detail.includes("//***@example.com"), detail);
  }
  // 111 zero-width characters used to fill the 120 characters of the cut and hide the path behind them.
  const padded = w.validateV2Discovery({ describedby: "/llms.txt" + ZWSP.repeat(111) + "/completely-different-path", markdown: null });
  assert.ok(check(padded, "v2-describedby").detail.includes("/llms.txt/completely-different-path"), check(padded, "v2-describedby").detail);
  // Control: a plain relative target is shown as before.
  assert.equal(check(w.validateV2Discovery({ describedby: "/llms.txt", markdown: null }), "v2-describedby").detail, 'rel="describedby" to /llms.txt');
});

// ---------------------------------------------------------------- V4

test("V4: a refused protocol-relative redirect with a trailing edge byte names the host that was asked for", async () => {
  for (const edge of ["", "\u00c2\u00a0", "\u00e2\u0080\u008b", "\u00ff"]) {
    const r = await withFetch(() => new Response(null, { status: 302, headers: { location: "//evil.example/x@trusted.example" + edge } }), () => w.fetchLlmsTxt("example.com"));
    assert.ok(r.redirect, "a redirect");
    const location = r.location as string;
    assert.ok(location.startsWith("https://evil.example/"), JSON.stringify(edge) + " -> " + location);
    assert.ok(!location.startsWith("//***"), location);
  }
});

// ---------------------------------------------------------------- V5

test("V5: an accepted redirect names both addresses cut to 120 characters", () => {
  const long = (c: string) => "https://example.com/" + c.repeat(20000);
  const detail = check(w.validateLlmsTxt({ status: 200, contentType: "text/plain", text: head, bytes: head.length, truncated: false, redirectedFrom: long("a"), finalUrl: long("b") }), "http-status").detail;
  assert.ok(detail.length < 400, "detail length " + detail.length);
  assert.ok(detail.startsWith("HTTP 200, followed a redirect from https://example.com/aaa"), detail);
  assert.ok(detail.includes(" to https://example.com/bbb"), detail);
  assert.equal(check(w.validateLlmsTxt({ status: 200, contentType: "text/plain", text: head, bytes: head.length, truncated: false, redirectedFrom: "https://example.com/", finalUrl: "https://example.com/llms.txt" }), "http-status").detail, "HTTP 200, followed a redirect from https://example.com/ to https://example.com/llms.txt");
});

// ---------------------------------------------------------------- V6

test("V6: noncharacters and U+FFFC are no part of an address that is shown", () => {
  for (const lead of [FFFE, FFFF, FDD0, FFFC, SUPP_NONCHAR]) {
    const t = lead + "//user:CANARY@example.com/llms.txt";
    const at = lead.codePointAt(0)!.toString(16);
    assert.ok(!w.maskLocation(t, "https://example.com/").includes("CANARY"), "maskLocation " + at);
    assert.ok(!w.maskLocation(t).includes("CANARY"), "maskLocation without a base " + at);
    assert.ok(!w.shownTarget(t).includes("CANARY"), "shownTarget " + at);
    // A target made of them alone points nowhere.
    assert.equal(w.findLinkRelations("", '<' + lead + '>; rel="describedby"', false, ["https://example.com/"]).describedby, null, "pointsNowhere " + at);
  }
  // The final address of a followed redirect is cut to 120 as well.
  const f = check(w.validateLlmsTxt({ status: 200, contentType: "text/plain", text: head, bytes: head.length, truncated: false, redirectedFrom: "https://example.com/a", finalUrl: "https://example.com/" + "b".repeat(5000) }), "http-status").detail;
  assert.ok(f.length < 300, "detail length " + f.length);
});

// ---------------------------------------------------------------- V7

test("V7: the address the form echoes and an A2A identifier come back without invisible characters", () => {
  const typed = "exa" + ZWSP + LRM + TAG_START + "mple.com";
  assert.equal(w.validatorEcho(typed, typed), "example.com");
  assert.equal(w.validatorEcho("example.com", "example.com"), "example.com", "control");
  // The noncharacters and U+FFFC go too, as in every address from a checked site (independent check, 2026-12-06).
  const nonchars = "exa" + String.fromCharCode(0xFDD0) + "mp" + String.fromCharCode(0xFFFC) + "le.com";
  assert.equal(w.validatorEcho(nonchars, nonchars), "example.com");
  assert.equal(w.a2aEchoId("t" + ZWSP + "a" + LRM + "s" + TAG_START + "k"), "task");
  assert.equal(w.a2aEchoId("plain-id"), "plain-id", "control");
});

// ---------------------------------------------------------------- E4

test("E4: a Link target ending in the byte A0 of a UTF-8 character keeps that byte", () => {
  assert.equal(w.findLinkRelations("", bytes('</caf\u00e0>; rel="describedby"')).describedby, "/caf\u00e0", "C3 A0");
  assert.equal(w.findLinkRelations("", bytes('</caf\u00e9>; rel="describedby"')).describedby, "/caf\u00e9", "C3 A9 as before");
  assert.equal(w.findLinkRelations("", '< /llms.txt\t>; rel="describedby"').describedby, "/llms.txt", "space and tab are still trimmed");
});

// ---------------------------------------------------------------- F3

test("F3: an angle-bracket destination is blanked only after link text, so a tag in it is found", () => {
  for (const line of [
    "](<img src=x onerror=alert(1)>)",
    "](<script>(alert(1))//](</script>)",
    '](<iframe src="https://evil.example">(',
    "](<!-- hidden HTML comment -->)",
    "\\[a](<img src=x>)",
    // The "[" is closed before the "](" (independent check, 2026-12-06).
    "[a] ](<img src=x onerror=alert(1)>)",
    "[a]](<img src=x>)"
  ]) {
    assert.equal(check(checks(head + "\n" + line + "\n"), "no-html").status, "warn", line);
  }
  // Controls: a real link with an angle-bracket destination is no tag.
  for (const line of ["[Guide](<api>)", "[Guide](<guide (1).md>)", '[Guide](<api> "title")', "[a [b] c](<api>)", "[a] and [Guide](<api>)"]) {
    assert.equal(check(checks(head + "\n" + line + "\n"), "no-html").status, "pass", line);
  }
  assert.equal(check(checks(head + "\n<img src=x onerror=alert(1)>\n"), "no-html").status, "warn");
});

// ---------------------------------------------------------------- F5

test("F5: a slash separates a tag name from its first attribute", () => {
  for (const line of ["<img/src=x onerror=alert(1)>", "<img/src=x>", "<a/href=x>y", "<img / src=x>", "<img/ src=x onerror=alert(1)>"]) {
    assert.equal(check(checks(head + "\n" + line + "\n"), "no-html").status, "warn", line);
  }
  for (const line of ["see https://example.com/a/b for details", "1<2/3 is text", "a <b/c and no end"]) {
    assert.equal(check(checks(head + "\n" + line + "\n"), "no-html").status, "pass", line);
  }
  assert.equal(check(checks(head + "\n<br/>\n"), "no-html").status, "warn", "a self-closing tag warned before");
});

// ---------------------------------------------------------------- F6

test("F6: a link destination with a character reference for tab or line feed inside its scheme is read as a scheme", () => {
  for (const dest of ["java&#10;script:alert(1)", "java&#9;script:alert(1)", "java&#13;script:alert(1)", "\tjavascript:alert(1)"]) {
    const c = check(checks(head + "\n- [x](" + dest + ")\n"), "links");
    assert.equal(c.status, "warn", dest + " -> " + c.detail);
    assert.match(c.detail, /\b1 that is not a valid http or https URL\./, dest);
  }
  // Controls: a relative destination keeps its reading.
  const rel = check(checks(head + "\n- [x](docs/a.md)\n- [y](/docs/b&#10;c.md)\n"), "links");
  assert.equal(rel.status, "pass", rel.detail);
});

// ---------------------------------------------------------------- E5

test("E5: a title, a summary or a link name made only of invisible characters is empty", () => {
  const inv = ZWSP + LRM + TAG_START;
  assert.equal(check(checks("# T\n\n> s\n\n## Docs\n\n- [" + inv + "](https://example.com/g)\n"), "links").status, "warn");
  assert.notEqual(check(checks("# " + inv + "\n\n> s\n\n## Docs\n\n- [G](https://example.com/g)\n"), "h1-title").status, "pass");
  assert.notEqual(check(checks("# T\n\n> " + inv + "\n\n## Docs\n\n- [G](https://example.com/g)\n"), "summary").status, "pass");
  // Control: ordinary text still counts.
  assert.equal(check(checks(head), "links").status, "pass");
});

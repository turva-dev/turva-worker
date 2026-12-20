import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import worker from "../src/worker.ts";
import { stripTypes } from "../test-support/strip-types.ts";
import { validatorEnv } from "../test-support/validator-env.ts";

// Regression tests for the hosted validator, LTV-1 and LTV-2 of the Antigravity run of 2026-12-20. LTV-1: a combining mark, an
// enclosing mark or a lone surrogate at the start of an address that the checked site supplies (a Location, a Link header
// target, a link element) kept "//user:pw@host" behind it from being read as an authority, so the check's detail showed the
// password. LTV-2: maskLocation() with three arguments removed a gap between two slashes from href but not from the written
// form. The package turva-llms-txt-validator carries the same cases in test/antigravity-2026-12-20.test.ts. The functions are
// not exported, so they are run from the type-stripped source, the way test/validator-antigravity-2026-12-05.test.ts does, and
// the followed redirect also goes through GET /llms-txt-validator with a mocked global fetch. CANARY is a made-up value, no
// real secret. Characters outside printable ASCII are built with String.fromCharCode, so this file stays ASCII.

interface Check { id: string; status: string; detail: string }
interface Internals {
  maskLocation(href: string, base?: string, written?: string): string;
  validateV2Discovery(found: Record<string, unknown> | null): Check[];
  findLinkRelations(html: string, linkHeader: string, readCut?: boolean, homeUrls?: string[]): { describedby: string | null; markdown: string | null };
  fetchLlmsTxt(host: string, path?: string, accept?: string, sign?: unknown): Promise<{ redirect?: boolean; reason?: string; location?: string }>;
}

function loadInternals(): Internals {
  let src = stripTypes(readFileSync(new URL("../src/worker.ts", import.meta.url), "utf8"));
  const imp = /^import \{[^}]*\} from "markdown-parity-check";(\r?)$/m;
  const cssImp = /^import \{[^}]*\} from "css-what";(\r?)$/m;
  const exp = /\nexport \{[^}]*\};?\s*$/;
  assert.ok(imp.test(src) && cssImp.test(src) && exp.test(src), "worker.ts has its two imports and its export list");
  src = src.replace(imp, "$1").replace(cssImp, "$1").replace(exp, "\n");
  return new Function('"use strict";\n' + src + "\nreturn { maskLocation, validateV2Discovery, findLinkRelations, fetchLlmsTxt };")();
}
const w = loadInternals();

const CANARY = "CANARYPWD7f3a";
const PAGE = "# Example\n\n> Summary\n\n## Docs\n\n- [A](https://example.com/a): one\n";
const HOME = "<!doctype html><html><head></head><body></body></html>";
const MARK = String.fromCharCode(0x301);
const ENCLOSING = String.fromCharCode(0x20dd);
const SPACING = String.fromCharCode(0x903);
const LONE = String.fromCharCode(0xd800);
const bytes = (s: string): string => String.fromCharCode(...Buffer.from(s, "utf8"));
const detailOf = (cs: Check[], id: string): string => cs.find((c) => c.id === id)!.detail;

interface Lead { name: string; ch: string }
// A header cannot carry a lone surrogate, so the Location cases use the first two only.
const HEADER_LEADS: Lead[] = [{ name: "U+0301", ch: MARK }, { name: "U+20DD", ch: ENCLOSING }];
const ALL_LEADS: Lead[] = [...HEADER_LEADS, { name: "lone surrogate", ch: LONE }];

// The first requests for /llms.txt answer with the given Locations in turn; every other request gets the page or the home page.
function redirectFetch(locations: string[]) {
  const queue = [...locations];
  return async (input: string | URL | Request) => {
    const u = new URL(typeof input === "string" ? input : (input as Request).url);
    if (u.pathname === "/") return new Response(HOME, { status: 200, headers: { "content-type": "text/html" } });
    const loc = queue.shift();
    if (loc !== undefined) return new Response(null, { status: 302, headers: { location: loc } });
    return new Response(PAGE, { status: 200, headers: { "content-type": "text/plain; charset=utf-8" } });
  };
}

async function withRedirects<T>(locations: string[], work: () => Promise<T>): Promise<T> {
  const saved = globalThis.fetch;
  globalThis.fetch = redirectFetch(locations) as typeof fetch;
  try { return await work(); } finally { globalThis.fetch = saved; }
}

async function route(locations: string[]): Promise<{ text: string; detail: string }> {
  const res = await withRedirects(locations, () => worker.fetch(new Request("https://turva.dev/llms-txt-validator?url=example.com", { headers: { accept: "application/json" } }), validatorEnv(), {}));
  const text = await res.text();
  const check = (JSON.parse(text) as { checks: Check[] }).checks.find((c) => c.id === "http-status")!;
  return { text, detail: check.detail };
}

test("LTV-1: a 302 Location that starts with a combining or enclosing mark masks like the same Location without it", async () => {
  // The control is a Location that reads as user information with no mark in front of it: it is followed and shown as /***.
  const control = await route(["user_name:" + CANARY + "@example.com"]);
  assert.equal(control.detail, "HTTP 200, followed a redirect from https://example.com/llms.txt to https://example.com/***");
  for (const { name, ch } of HEADER_LEADS) {
    // A header value reaches the validator as one code unit per byte, so the character is passed as its UTF-8 bytes.
    const r = await route([bytes(ch) + "//user:" + CANARY + "@example.com/x"]);
    assert.ok(!r.text.includes(CANARY), name + ": " + r.detail);
    assert.equal(r.detail, control.detail, name);
  }
});

test("LTV-1: a refused 302 Location that starts with a mark shows no password", async () => {
  for (const { name, ch } of HEADER_LEADS) {
    const r = await withRedirects(["a", "b", "c", "d", bytes(ch) + "//user:" + CANARY + "@example.com/x"], () => w.fetchLlmsTxt("example.com"));
    assert.equal(r.redirect, true, name);
    assert.equal(r.reason, "too-many", name);
    assert.ok(!r.location!.includes(CANARY), name + ": " + r.location);
    assert.ok(!r.location!.includes(ch), name + ": " + r.location);
  }
});

test("LTV-1: a Link header target and a link element that start with a mark mask like the same target without it", () => {
  const controlLink = w.findLinkRelations("", "<//user:" + CANARY + '@example.com/x>; rel="describedby"', false, ["https://example.com/"]);
  const controlHtml = w.findLinkRelations('<head><link rel="describedby" href="//user:' + CANARY + '@example.com/x"></head>', "", false, ["https://example.com/"]);
  const controlLinkDetail = detailOf(w.validateV2Discovery(controlLink), "v2-describedby");
  const controlHtmlDetail = detailOf(w.validateV2Discovery(controlHtml), "v2-describedby");
  assert.ok(!controlLinkDetail.includes(CANARY), controlLinkDetail);
  assert.ok(!controlHtmlDetail.includes(CANARY), controlHtmlDetail);
  for (const { name, ch } of ALL_LEADS) {
    const direct = detailOf(w.validateV2Discovery({ describedby: ch + "//user:" + CANARY + "@example.com/x", markdown: null }), "v2-describedby");
    assert.ok(!direct.includes(CANARY), name + " direct: " + direct);
    assert.equal(direct, controlLinkDetail, name + " direct");
    const viaHeader = detailOf(w.validateV2Discovery(w.findLinkRelations("", "<" + ch + "//user:" + CANARY + '@example.com/x>; rel="describedby"', false, ["https://example.com/"])), "v2-describedby");
    assert.ok(!viaHeader.includes(CANARY), name + " Link header: " + viaHeader);
    assert.equal(viaHeader, controlLinkDetail, name + " Link header");
  }
  for (const { name, ch } of HEADER_LEADS) {
    const entity = "&#x" + ch.charCodeAt(0).toString(16) + ";";
    const viaHtml = detailOf(w.validateV2Discovery(w.findLinkRelations('<head><link rel="describedby" href="' + entity + "//user:" + CANARY + '@example.com/x"></head>', "", false, ["https://example.com/"])), "v2-describedby");
    assert.ok(!viaHtml.includes(CANARY), name + " link element: " + viaHtml);
    assert.equal(viaHtml, controlHtmlDetail, name + " link element");
  }
});

test("LTV-1: a mark after a letter and a spacing mark at the start are not touched", () => {
  const inside = detailOf(w.validateV2Discovery({ describedby: "/caf" + MARK + "/docs", markdown: null }), "v2-describedby");
  assert.equal(inside, 'rel="describedby" to /caf' + MARK + "/docs");
  // U+0903 is a spacing mark: it is part of the path as a letter is, as the documentation of the masking says.
  const spacing = detailOf(w.validateV2Discovery({ describedby: SPACING + "//user:" + CANARY + "@example.com/x", markdown: null }), "v2-describedby");
  assert.ok(spacing.includes(SPACING), spacing);
});

test("LTV-1: maskLocation itself keeps the start of its input, so a typed address is not cleaned by this change", () => {
  // maskLocation() and isUrlEdge() are unchanged: only the addresses of the checked site are cleaned at their start, in shownTarget().
  for (const { name, ch } of ALL_LEADS) {
    assert.ok(w.maskLocation(ch + "//user:" + CANARY + "@host.example/p").includes(CANARY), name);
  }
});

test("LTV-2: maskLocation with the written form removes a gap between two slashes from it as from href", () => {
  const base = "https://host.example";
  const gaps = [MARK, ENCLOSING, LONE, String.fromCharCode(0xfffd), String.fromCharCode(0x200b), String.fromCharCode(0x2800), String.fromCharCode(0x200a)];
  // The parser percent-encodes the gap in href, so href alone no longer shows it. The written form decides, as it does for
  // the same text with the gap already removed.
  const controlWritten = "//user:" + CANARY + "@host.example/p";
  const control = w.maskLocation(controlWritten, base);
  assert.ok(!control.includes(CANARY), control);
  for (const ch of gaps) {
    const written = "/" + ch + "/user:" + CANARY + "@host.example/p";
    const shown = w.maskLocation(new URL(written, base).href, base, written);
    const name = "U+" + ch.charCodeAt(0).toString(16);
    assert.ok(!shown.includes(CANARY), name + ": " + shown);
    assert.equal(shown, control, name);
  }
  // A written form with no gap is masked as before.
  assert.equal(w.maskLocation("https://host.example/a/b", base, "/a/b"), "https://host.example/a/b");
});

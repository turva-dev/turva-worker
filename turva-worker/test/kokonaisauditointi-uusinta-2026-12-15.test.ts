import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import worker, { renderInline } from "../src/worker.ts";
import { stripTypes } from "../test-support/strip-types.ts";
import { validatorEnv } from "../test-support/validator-env.ts";

// Regression tests for the verified findings of the rerun of the outside audit of 2026-12-15 (Tek-1015, site 3.304.0).
// U2: the hosted parity check refuses :lang() and more than 6 descendant combinators. U7: the JSON errorValue hides a selector
// with an at sign. U8: bidi controls leave a link target before the same-origin test. U9: the WebMCP search_content keeps the
// query string of a result path and skips targets get_page cannot read. U10: the two buttons of a next step keep a gap. U14: the
// Limits of the parity page. M4: the scanner group name. U4 and U5 mirror llms-txt-validator 0.10.14 (test/kokonaisauditointi-
// uusinta-2026-12-15.test.ts there). Characters outside printable ASCII are built with String.fromCharCode, so this file stays ASCII.

const limiter = { async limit() { return { success: true }; } };
const env = { ...validatorEnv(), PARITY_LIMITER: limiter };
const call = (path: string, init: RequestInit = {}): Promise<Response> => worker.fetch(new Request("https://turva.dev" + path, init), env as never, {} as never);
const cp = (n: number): string => String.fromCharCode(n);
const BS = cp(92);
const bytes = (s: string): string => String.fromCharCode(...Buffer.from(s, "utf8"));

// ---------------------------------------------------------------- U2

function parityPost(selector: string) {
  const init = { method: "POST", headers: { accept: "application/json", "content-type": "application/json", "cf-connecting-ip": "203.0.113.9" }, body: JSON.stringify({ url: "https://turva.dev/guides/llms-txt", selector }) };
  return worker.fetch(new Request("https://turva.dev/markdown-parity-check", init), env as never, {} as never);
}
// The HTML form answer: a form-encoded post from a browser.
function parityForm(selector: string) {
  const body = new URLSearchParams({ url: "https://turva.dev/guides/llms-txt", selector }).toString();
  const init = { method: "POST", headers: { accept: "text/html", "content-type": "application/x-www-form-urlencoded", "cf-connecting-ip": "203.0.113.9" }, body };
  return worker.fetch(new Request("https://turva.dev/markdown-parity-check", init), env as never, {} as never);
}
const UNFETCHED = { html: { kind: "url", bytes: 0 }, markdown: { kind: "url", bytes: 0 } };
const LANG_SENTENCE = "The CSS selector uses the :lang() pseudo-class, which this hosted version does not run.";
const DESCENDANT_SENTENCE = "The CSS selector has more than 6 descendant combinators in one comma-separated part. A descendant combinator is a space between two selectors. This hosted version runs at most 6 in each part. Use fewer.";

async function refused(selector: string, sentence: string) {
  const res = await parityPost(selector);
  assert.equal(res.status, 422, selector);
  const report = JSON.parse(await res.text());
  assert.equal(report.summary.result, "error", selector);
  assert.equal(report.summary.error, sentence, selector);
  assert.equal(report.summary.errorValue, selector, selector);
  assert.deepEqual(report.sources, UNFETCHED, selector + " must be refused before any page is fetched");
}
// A selector that passes the guard leaves both fetched pages in sources, whether it then matches something or not.
async function passesGuard(selector: string) {
  const res = await parityPost(selector);
  const report = JSON.parse(await res.text());
  assert.notDeepEqual(report.sources, UNFETCHED, selector);
  assert.equal(report.sources.html.status, 200, selector);
  assert.ok(!/combinator|pseudo-class|not valid/.test(report.summary.error || ""), selector + " -> " + report.summary.error);
}

test("U2: :lang() is refused at the top level, inside :not(), :is() and :where(), and in a comma list, before any fetch", async () => {
  for (const sel of [
    "*:lang(x) * * ~ * * *",
    ":lang(fi)",
    "main:lang(en)",
    "main, p:lang(fi)",
    "p:lang(fi), main"
  ]) await refused(sel, LANG_SENTENCE);
  // Inside the argument of :not(), :is() or :where() the nesting limit answers first, with its own sentence; the selector is refused either way.
  for (const sel of ["main:not(:lang(fi))", "main:is(p:lang(fi), a)", "main:where(:lang(fi))"]) {
    const res = await parityPost(sel);
    assert.equal(res.status, 422, sel);
    assert.deepEqual(JSON.parse(await res.text()).sources, UNFETCHED, sel);
  }
});

test("U2: more than 6 descendant combinators in one comma-separated part are refused, nested arguments included, before any fetch", async () => {
  await refused("z" + " *".repeat(7), DESCENDANT_SENTENCE);
  await refused("a b c d e f g h", DESCENDANT_SENTENCE);
  await refused(":is(a b c d e f g h)", DESCENDANT_SENTENCE);
  await refused("a b c d e:is(f g h i)", DESCENDANT_SENTENCE);
  await refused("main:not(a b c d e f g h)", DESCENDANT_SENTENCE);
  await refused("main, a b c d e f g h", DESCENDANT_SENTENCE);
});

test("U2 control: ordinary root selectors, up to 6 descendant combinators and a lang attribute still pass the guard", async () => {
  for (const sel of ["main article p", "body main section div p a", "#content .post", "article", "main", "z" + " *".repeat(6), "a[lang=fi]", "main > article p", "main li + li", "main article p, main section p, main div p, main li p", "a b c, d e f, g h i, j k l"]) await passesGuard(sel);
});

// ---------------------------------------------------------------- U7

test("U7: a selector with an at sign is hidden in the JSON errorValue, and the form field keeps the typed selector", async () => {
  for (const sel of ["CANARY_SECRET@example.com", "user:CANARY_SECRET@127.0.0.1", "z < * CANARY_SECRET@example.com", "div.CANARY_SECRET@x"]) {
    const res = await parityPost(sel);
    const text = await res.text();
    assert.ok(!text.includes("CANARY_SECRET"), sel + " -> " + text.slice(0, 300));
    assert.match(JSON.parse(text).summary.errorValue, /^\*\*\*@/, sel);
    const html = await (await parityForm(sel)).text();
    assert.ok(html.includes('id="mpc-selector"') && html.includes("CANARY_SECRET"), sel + ": the typed selector stays in the form field, so a resubmit keeps it");
  }
});

test("U7 control: a selector without an at sign shows as typed", async () => {
  const res = await parityPost("main:has(h1)");
  assert.equal(JSON.parse(await res.text()).summary.errorValue, "main:has(h1)");
});

// ---------------------------------------------------------------- U8

test("U8: a bidi control before the same-origin test no longer turns a path into an off-origin address", () => {
  for (const code of [0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069]) {
    const c = cp(code);
    for (const href of ["/" + c + "/evil.example", "/" + c + BS + "evil.example", c + "//evil.example"]) {
      const out = renderInline("[click](" + href + ")");
      assert.ok(!out.includes("href="), code.toString(16) + " " + JSON.stringify(href) + " -> " + out);
      assert.equal(out, "click", code.toString(16) + " " + JSON.stringify(href));
    }
  }
});

test("U8: a bold pair or a code mark in a link target stays out of the href attribute", () => {
  assert.equal(renderInline("[click](https://example.com/**a**)"), '<a href="https://example.com/&#42;&#42;a&#42;&#42;">click</a>');
  const code = renderInline("[a](https://example.com/`foo`)");
  assert.ok(!code.includes("<code>") && !code.includes("href="), code);
  assert.equal(code, "a");
});

test("U8 controls: ordinary links, a bold label and a code label render as before", () => {
  assert.equal(renderInline("[x](/services)"), '<a href="/services">x</a>');
  assert.equal(renderInline("[**b**](/services)"), '<a href="/services"><strong>b</strong></a>');
  assert.equal(renderInline("[a `b`](/services)"), '<a href="/services">a <code>b</code></a>');
  assert.equal(renderInline("[m](mailto:info@turva.dev)"), '<a href="mailto:info@turva.dev">m</a>');
  assert.equal(renderInline("[x](https://example.com/a?b=1&c=2)"), '<a href="https://example.com/a?b=1&amp;c=2">x</a>');
});

// ---------------------------------------------------------------- U9

interface WebMcpTool { name: string; execute(a: unknown): Promise<any> }
async function webMcp(fetchImpl: (path: string, opts: { headers: Record<string, string> }) => Promise<Response>): Promise<Record<string, WebMcpTool>> {
  const page = await (await call("/")).text();
  const start = page.indexOf("<script>" + String.fromCharCode(10) + "(function(){");
  assert.notEqual(start, -1, "the home page carries the WebMCP script");
  const body = page.slice(start + "<script>".length, page.indexOf("</script>", start));
  let tools: WebMcpTool[] = [];
  const nav = { modelContext: { provideContext: (c: { tools: WebMcpTool[] }) => { tools = c.tools; } } };
  new Function("navigator", "document", "location", "fetch", body)(nav, undefined, undefined, fetchImpl);
  return Object.fromEntries(tools.map((t) => [t.name, t]));
}
const ownFetch = (path: string, opts: { headers: Record<string, string> }) => call(path, { headers: opts.headers });
const syntheticFetch = (llms: string) => async () => new Response(llms, { status: 200, headers: { "content-type": "text/plain; charset=utf-8" } });
const NL = cp(10);

test("U9: every search_content result for every title of the real llms.txt is a path get_page accepts", async () => {
  const llms = await (await call("/llms.txt")).text();
  const titles = llms.split(NL).filter((l) => l.startsWith("- [")).map((l) => l.slice(3, l.indexOf("]")));
  assert.ok(titles.length > 90, "titles " + titles.length);
  const tools = await webMcp(ownFetch);
  const seen = new Map<string, { title: string; url: string; path: string }>();
  for (const title of titles) {
    const res = await tools.search_content.execute({ query: title.toLowerCase(), limit: 50 });
    assert.ok(!res.error, title + " -> " + res.error);
    for (const r of res.results) seen.set(r.path, r);
  }
  assert.ok(seen.size >= 90, "distinct results " + seen.size);
  const bad: string[] = [];
  for (const r of seen.values()) {
    const page = await tools.get_page.execute({ path: r.path });
    if (page.error || !page.markdown) bad.push(r.path + " -> " + page.error);
  }
  assert.deepEqual(bad, []);
  assert.ok(seen.has("/.well-known/search?q=agent-readiness"), "the Site search row keeps its query string");
});

test("U9: a missing parenthesis, a .txt file and an address on another origin give no result, and /auth.md keeps its name", async () => {
  const llms = [
    "# turva.dev", "", "## Docs",
    "- [Foo] no paren (x)",
    "- [Fooa]no paren)",
    "- [Full text](https://turva.dev/llms-full.txt): all of it",
    "- [Evil page](https://evil.example/services.md): not ours",
    "- [Relative evil](//evil.example/x): not ours",
    "- [Auth file](https://turva.dev/auth.md): registration",
    "- [Alpha guide](https://turva.dev/guides/alpha.md): a guide (with a note)",
    "- [Home page](https://turva.dev/index.md): the front page",
    "- [Site search](https://turva.dev/.well-known/search?q=a%20b#top): search"
  ].join(NL);
  const tools = await webMcp(syntheticFetch(llms));
  const find = async (q: string) => (await tools.search_content.execute({ query: q })).results;
  assert.deepEqual(await find("foo"), []);
  assert.deepEqual(await find("full text"), []);
  assert.deepEqual(await find("evil"), []);
  assert.deepEqual(await find("auth file"), [{ title: "Auth file", url: "https://turva.dev/auth.md", markdownUrl: "https://turva.dev/auth.md", path: "/auth.md" }]);
  assert.deepEqual(await find("alpha"), [{ title: "Alpha guide", url: "https://turva.dev/guides/alpha", markdownUrl: "https://turva.dev/guides/alpha.md", path: "/guides/alpha" }]);
  assert.equal((await find("home page"))[0].path, "/");
  assert.equal((await find("site search"))[0].path, "/.well-known/search?q=a%20b");
});

// ---------------------------------------------------------------- U10

test("U10: the paragraph of a next step is a wrapping flex row with a 14 px gap at every width", async () => {
  for (const path of ["/guides/llms-txt", "/blog/html-and-markdown-can-disagree"]) {
    const html = await (await call(path)).text();
    assert.ok(html.includes(".next p{margin:0 0 .8rem;display:flex;flex-wrap:wrap;align-items:center;gap:14px;}"), path);
    assert.ok(!html.includes(".next .btn-ghost+.btn-ghost"), path);
  }
});

// ---------------------------------------------------------------- U14

test("U14: the Limits of the parity page name every selector the hosted version refuses", async () => {
  const md = await (await call("/markdown-parity-check.md")).text();
  const line = md.split(NL).find((l) => l.startsWith("- A CSS selector of up to 300 characters."));
  assert.ok(line, "the selector limit line");
  for (const part of ["more than one ~", "over 6 descendant combinators per comma-separated part", "nested functional pseudo-classes", "the combinators < and ||", ":has()", ":lang()", ":selected, :checked", ":nth-child(), :nth-last-child(), :nth-of-type(), :nth-last-of-type()"]) {
    assert.ok(line!.includes(part), part + " -> " + line);
  }
});

// ---------------------------------------------------------------- M4

// Tek-1038: the home page lost its scan card and its category rows, so the group name is read where the categories
// are still listed with their scores, the README table, and the home page must not bring the old name back.
test("M4: the scanner group reads API / Auth / MCP in the README table, as the scanner's page names it", async () => {
  const home = await (await call("/")).text();
  assert.ok(!home.includes("Skill Discovery</span>"));
  const readme = readFileSync(new URL("../../README.md", import.meta.url), "utf8");
  assert.ok(readme.includes("| API / Auth / MCP | 100/100 |"));
  const facts = JSON.parse(readFileSync(new URL("../../tools/facts.json", import.meta.url), "utf8"));
  const labels = JSON.stringify(facts.agentReadiness.isitagentready.categories.map((c: { label: string }) => c.label));
  assert.ok(labels.includes('"API / Auth / MCP"'), labels);
});

// ---------------------------------------------------------------- U4 and U5 (mirror of llms-txt-validator 0.10.14)

interface Internals {
  maskLocation(href: string, base?: string, written?: string): string;
  shownTarget(raw: string, base?: string, written?: string): string;
  findLinkRelations(html: string, linkHeader: string, readCut?: boolean, homeUrls?: string[]): unknown;
  validateV2Discovery(found: unknown): unknown;
  fetchLlmsTxt(host: string, path?: string, accept?: string, sign?: unknown): Promise<Record<string, unknown>>;
}
function loadInternals(): Internals {
  let src = stripTypes(readFileSync(new URL("../src/worker.ts", import.meta.url), "utf8"));
  const imp = /^import \{[^}]*\} from "markdown-parity-check";(\r?)$/m;
  const cssImp = /^import \{[^}]*\} from "css-what";(\r?)$/m;
  const exp = /\nexport \{[^}]*\};?\s*$/;
  assert.ok(imp.test(src) && cssImp.test(src) && exp.test(src), "worker.ts has its two imports and its export list");
  src = src.replace(imp, "$1").replace(cssImp, "$1").replace(exp, NL);
  return new Function('"use strict";' + NL + src + NL + "return { maskLocation, shownTarget, findLinkRelations, validateV2Discovery, fetchLlmsTxt };")();
}
const w = loadInternals();
const CANARY = "CANARYU456";
const PAGE = "# Title" + NL + NL + "> Summary." + NL + NL + "## Docs" + NL + NL + "- [A](https://example.com/a): one" + NL;
const HOME = "<!doctype html><html><head></head><body></body></html>";
const GAP_CHARS: Array<[string, number]> = [["U+2800", 0x2800], ["U+200A", 0x200a], ["U+FFFD", 0xfffd], ["U+00A0", 0xa0], ["U+3000", 0x3000], ["U+200B", 0x200b]];

// The first requests for /llms.txt answer with the given Locations in turn; every other request gets the page or the home page.
function mockFetch(locations: string[]) {
  const queue = [...locations];
  return async (input: string | URL | Request) => {
    const u = new URL(typeof input === "string" ? input : (input as Request).url);
    if (u.pathname === "/") return new Response(HOME, { status: 200, headers: { "content-type": "text/html" } });
    const loc = queue.shift();
    if (loc !== undefined) return new Response(null, { status: 302, headers: { location: loc } });
    return new Response(PAGE, { status: 200, headers: { "content-type": "text/plain; charset=utf-8" } });
  };
}
async function withRedirects<T>(locations: string[], fn: () => Promise<T>): Promise<T> {
  const orig = globalThis.fetch;
  globalThis.fetch = mockFetch(locations) as typeof fetch;
  try { return await fn(); } finally { globalThis.fetch = orig; }
}
async function route(locations: string[]): Promise<{ checks: Array<{ id: string; detail: string }> }> {
  return withRedirects(locations, async () => {
    const res = await worker.fetch(new Request("https://turva.dev/llms-txt-validator?url=example.com", { headers: { accept: "application/json" } }), validatorEnv(), {});
    return JSON.parse(await res.text());
  });
}

test("U4: a Braille blank, a hair space, U+FFFD or a no-break space between the slashes of a followed Location hides nothing", async () => {
  for (const [name, c] of GAP_CHARS) {
    const loc = "/" + bytes(cp(c)) + "/user:" + CANARY + "@example.com/x";
    const json = await route([loc]);
    const detail = json.checks.find((k) => k.id === "http-status")!.detail;
    assert.equal(detail, "HTTP 200, followed a redirect from https://example.com/llms.txt to https://example.com/***", name + " -> " + detail);
    const f = await withRedirects([loc], () => w.fetchLlmsTxt("example.com"));
    assert.equal(f.shownFinalUrl, "https://example.com/***", name);
  }
});

test("U4: the same characters between the slashes of a Link header target are not shown", () => {
  for (const [name, c] of GAP_CHARS) {
    for (const rel of ['rel="describedby"', 'rel="alternate"; type="text/markdown"']) {
      for (const wire of [(s: string) => s, bytes]) {
        const found = w.findLinkRelations("", wire("</" + cp(c) + "/user:" + CANARY + "@example.com/llms.txt>; " + rel), false, ["https://example.com/"]);
        const out = JSON.stringify(w.validateV2Discovery(found));
        assert.ok(!out.includes(CANARY), name + " " + rel + " " + out);
      }
    }
  }
});

test("U4: U+2800 is removed from a shown address before it is masked, and an address with a plain path is unchanged", () => {
  assert.ok(!w.shownTarget(cp(0x2800) + "//user:" + CANARY + "@example.com/x").includes(CANARY));
  assert.ok(!w.shownTarget("/" + cp(0x2800) + "/user:" + CANARY + "@example.com/x").includes(CANARY));
  assert.equal(w.shownTarget("https://example.com/llms.txt"), "https://example.com/llms.txt");
});

test("U4 controls: a gap character inside a name, and an ordinary redirect, show as before", async () => {
  const gap = await route(["/docs" + bytes(cp(0x200a)) + "/llms.txt"]);
  assert.match(gap.checks.find((k) => k.id === "http-status")!.detail, /^HTTP 200, followed a redirect from https:\/\/example\.com\/llms\.txt to https:\/\/example\.com\/docs/);
  const plain = await route(["/docs/llms.txt"]);
  assert.equal(plain.checks.find((k) => k.id === "http-status")!.detail, "HTTP 200, followed a redirect from https://example.com/llms.txt to https://example.com/docs/llms.txt");
});

test("U5: an ambiguous target shows its scheme only when the scheme is a well-known one", () => {
  const base = "https://example.com/llms.txt";
  for (const t of ["user_x:/pw@h", "1x:/pw@h", "CANARY:/pw@h", "CANARY:" + BS + "pw@h", "my_app:/user:pw@h", "user:" + BS + "pw@h"]) {
    assert.equal(w.maskLocation(t, base), "//***", t);
  }
  // Controls: the known schemes keep their answer, the one-slash form of the scheme included, and so does a word with two slashes.
  assert.equal(w.maskLocation("https:/u:p@h", base), "https://***");
  assert.equal(w.maskLocation("HTTP:/u:p@h", base), "HTTP://***");
  assert.equal(w.maskLocation("ftp:" + BS + "u:p@h", base), "ftp://***");
  assert.equal(w.maskLocation("my_app://SECRETuser:SECRETpw@host/p"), "my_app://***@host/p");
});

test("U5: a refused redirect to a word-and-colon target does not name the word", async () => {
  const json = await route(["CANARYU:" + BS + "pw@example.com"]);
  assert.ok(!JSON.stringify(json).includes("CANARYU"), JSON.stringify(json));
});

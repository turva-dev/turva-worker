import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import worker from "../src/worker.ts";
import { run, renderJson, TOOL_VERSION, type SourceInput } from "markdown-parity-check";
import { stripTypes } from "../test-support/strip-types.ts";
import { unwrapNumbers } from "../test-support/html-text.ts";

// The hosted Markdown parity check (v3.154.0), offline against the module. What these pin: the
// report is the package's own run() over the bytes the site serves, a check cannot leave turva.dev's
// published pages in phase 1, the limiter fails closed, no address secret comes back, content is
// always escaped, and every published page can be checked within the hosted limits.

const limiter = (ok = true): { calls: number; seen?: string; limit(o?: any): Promise<{ success: boolean }> } => ({ calls: 0, async limit() { this.calls++; return { success: ok }; } });
const envOk = () => ({ PARITY_LIMITER: limiter(true) });

function post(body: unknown, { env = envOk(), type = "application/json", accept = "application/json", ip = "203.0.113.9", headers = {} }: { env?: any; type?: string; accept?: string; ip?: string; headers?: Record<string, string> } = {}) {
  const init = { method: "POST", headers: { accept, "cf-connecting-ip": ip, ...headers } as Record<string, string>, body: typeof body === "string" ? body : JSON.stringify(body) };
  if (type) init.headers["content-type"] = type;
  return worker.fetch(new Request("https://turva.dev/markdown-parity-check", init), env);
}
const form = (fields: Record<string, string>, opts: Parameters<typeof post>[1] = {}) => post(new URLSearchParams(fields).toString(), { type: "application/x-www-form-urlencoded", accept: "text/html", ...opts });
const get = (path: string, headers: Record<string, string> = {}) => worker.fetch(new Request("https://turva.dev" + path, { headers }), {});

async function served(path: string, accept: string) {
  const res = await get(path, { accept });
  const bytes = new Uint8Array(await res.arrayBuffer());
  return { status: res.status, contentType: res.headers.get("content-type"), body: new TextDecoder().decode(bytes), bytes: bytes.length };
}

function strip(report: Parameters<typeof renderJson>[0] | string) {
  const { generatedAt, ...rest } = JSON.parse(typeof report === "string" ? report : renderJson(report));
  assert.match(generatedAt, /^\d{4}-\d{2}-\d{2}T/);
  return rest;
}

test("parity page: served as a card page with its form, twin and script, cacheable when no check ran", async () => {
  const res = await get("/markdown-parity-check");
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type")!, /text\/html/);
  assert.match(res.headers.get("cache-control")!, /public/);
  const html = await res.text();
  assert.ok(html.includes('<link rel="canonical" href="https://turva.dev/markdown-parity-check" />'));
  assert.ok(html.includes('<form class="vform pform" data-new="1" id="mpc-form" method="post" action="/markdown-parity-check?check=1#result" novalidate>'));
  assert.match(html, /<script src="\/markdown-parity-check\.js\?v=[0-9a-f]{8}" defer><\/script>/);
  assert.ok(!html.includes('id="result"'), "a GET runs no check");
  for (const h of ["How to use it", "What this version checks", "What the check compares", "What a result tells you", "Limits", "Use it from an agent or CI", "What is kept"]) {
    // Tek-1021: a section that keeps its own id gives its heading the twin's slug as an id.
    const slug = h.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
    assert.ok(html.includes(`<h2>${h}</h2>`) || html.includes(`<h2 id="${slug}">${h}</h2>`), h);
  }
  const md = await get("/markdown-parity-check.md");
  assert.equal(md.status, 200);
  assert.match(await md.text(), /^# Markdown parity check\n/);
});

test("parity page: a GET with ?url= does not run a check; the API is POST only", async () => {
  const html = await (await get("/markdown-parity-check?url=https://turva.dev/tools")).text();
  assert.ok(!html.includes('id="result"'));
});

test("parity page: listed on /tools, in the sitemap, in llms.txt and its script is same-origin", async () => {
  assert.ok((await (await get("/tools")).text()).includes('href="/markdown-parity-check"'));
  assert.ok((await (await get("/tools.md")).text()).includes("[Open the parity check](/markdown-parity-check)"));
  assert.ok((await (await get("/sitemap.xml")).text()).includes("<loc>https://turva.dev/markdown-parity-check</loc>"));
  assert.ok((await (await get("/llms.txt")).text()).includes("- [Markdown parity check](https://turva.dev/markdown-parity-check.md)"));
  const js = await get("/markdown-parity-check.js");
  assert.equal(js.status, 200);
  assert.match(js.headers.get("content-type")!, /text\/javascript/);
  const src = await js.text();
  assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(/.test(src), "the script writes text only");
});

test("parity check: the JSON answer is run() from the package over the bytes the site serves", async () => {
  for (const [path, strict] of [["/tools", false], ["/agent-readiness-audit", true], ["/", false]] as [string, boolean][]) {
    const url = "https://turva.dev" + path;
    const res = await post({ url, strict });
    assert.equal(res.status, 200, path);
    assert.match(res.headers.get("content-type")!, /application\/json/);
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.equal(res.headers.get("access-control-allow-origin"), "*", "a browser agent on another origin may read the JSON answer (round 19, P2)");
    assert.equal(res.headers.get("cross-origin-resource-policy"), "cross-origin", "an agent-api resource, like the validator's JSON answer");
    const hosted = strip(await res.text());
    const h = await served(path, "text/html");
    const m = await served(path, "text/markdown");
    const input = (s: { status: number; contentType: string | null; bytes: number; body: string }, accept: string): SourceInput => ({ meta: { kind: "url", url: url, requestedUrl: url, status: s.status, contentType: s.contentType, accept, redirects: 0, bytes: s.bytes, baseUrl: url }, body: s.body, base: url });
    const direct = strip(run(input(h, "text/html"), input(m, "text/markdown"), { strict, mode: "url", frontMatter: "keep" }));
    assert.deepEqual(hosted, direct, path);
    assert.equal(hosted.schemaVersion, 1);
    assert.equal(hosted.toolVersion, TOOL_VERSION);
    assert.equal(hosted.summary.strict, strict);
    assert.equal(hosted.summary.exitCode, hosted.summary.result === "pass" ? 0 : 1);
  }
});

// Tek-490: every page in the sitemap passes its own parity check, so a new post or a page change that
// breaks parity fails the tests and with them the ship. The pages the hosted check refuses on purpose
// get exactly their refusal: /auth.md is an agent document served as Markdown only, and the two tool
// pages are refused because a check never starts a check. The refused list is pinned against the
// sitemap in both directions, so a new refusal cannot pass silently and a gone page cannot linger.
const PARITY_REFUSED = {
  "/markdown-parity-check": [403, /one of turva\.dev's two tool pages/],
  "/llms-txt-validator": [403, /one of turva\.dev's two tool pages/],
  "/auth.md": [400, /must be the HTML page/],
};

// A page passes when the report says pass with no error and no warning. A warning does not fail the
// hosted check, but every checkable page reached zero warnings in Tek-488, so a new one is a
// regression here. Informational notes are not counted.
function parityProblem(r: { summary?: { result?: string; errors?: number; warnings?: number }; findings?: { code: string; before?: string; html?: { excerpt?: string } }[] }) {
  const s = r.summary || {};
  if (s.result === "pass" && s.errors === 0 && s.warnings === 0) return null;
  const top = (r.findings || []).slice(0, 3).map((f: { code: string; before?: string; html?: { excerpt?: string } }) => f.code + " " + String(f.before || (f.html && f.html.excerpt) || "").slice(0, 60));
  return s.result + ", " + s.errors + " errors, " + s.warnings + " warnings " + JSON.stringify(top);
}

test("Tek-490: every page in the sitemap passes its own parity check with no error and no warning", async () => {
  const sitemap = await (await get("/sitemap.xml")).text();
  const paths = [...sitemap.matchAll(/<loc>https:\/\/turva\.dev([^<]*)<\/loc>/g)].map((m) => m[1] || "/");
  assert.ok(paths.length > 60, "sitemap read " + paths.length + " paths");
  const bad = [];
  const refused = [];
  for (const p of paths) {
    const res = await post({ url: "https://turva.dev" + p });
    const r = JSON.parse(await res.text());
    if (Object.hasOwn(PARITY_REFUSED, p)) {
      const [status, re] = PARITY_REFUSED[p as keyof typeof PARITY_REFUSED] as [number, RegExp];
      refused.push(p);
      if (res.status !== status || r.summary.result !== "error" || !re.test(r.summary.error || "")) bad.push(p + ": expected the refusal " + status + ", got " + res.status + " " + (r.summary.error || r.summary.result));
      continue;
    }
    const problem = res.status === 200 ? parityProblem(r) : "HTTP " + res.status + " " + (r.summary.error || "");
    if (problem) bad.push(p + ": " + problem);
  }
  assert.deepEqual(bad, []);
  assert.deepEqual(refused.sort(), Object.keys(PARITY_REFUSED).sort(), "every refused path is in the sitemap");
});

test("Tek-490: the page gate fails a page whose HTML carries one paragraph its twin lacks", async () => {
  // The hosted check renders a page in process, so a mutation cannot reach it from outside the module.
  // The package's run() over the same served bytes is the hosted answer (pinned above), so the gate is
  // tested on run() over one page with one paragraph added to its HTML only.
  const p = "/company";
  const url = "https://turva.dev" + p;
  const h = await served(p, "text/html");
  const m = await served(p, "text/markdown");
  const input = (s: { status: number; contentType: string | null }, body: string, accept: string): SourceInput => ({ meta: { kind: "url", url, requestedUrl: url, status: s.status, contentType: s.contentType, accept, redirects: 0, bytes: new TextEncoder().encode(body).length, baseUrl: url }, body, base: url });
  const check: (html: string) => ReturnType<typeof strip> = (html) => strip(run(input(h, html, "text/html"), input(m, m.body, "text/markdown"), { strict: false, mode: "url", frontMatter: "keep" }));
  assert.equal(parityProblem(check(h.body)), null, "the page as served passes the gate");
  const open = h.body.indexOf('<main id="main"');
  assert.ok(open > 0, "the page has its main element");
  const at = h.body.indexOf(">", open) + 1;
  const mutated = h.body.slice(0, at) + "<p>This paragraph is in the HTML only, and the twin does not carry it.</p>" + h.body.slice(at);
  const problem = parityProblem(check(mutated));
  assert.notEqual(problem, null, "one HTML-only paragraph fails the gate");
  assert.match(problem!, /HTML only/, "the finding quotes the added paragraph: " + problem);
  // A warning alone leaves the hosted result at pass, so the gate's own warning clause is tested with
  // a heading one level lower in the HTML than in the twin.
  const h2 = h.body.indexOf("<h2>", at);
  assert.ok(h2 > 0, "the page has an h2 inside main");
  const close = h.body.indexOf("</h2>", h2);
  const lower = h.body.slice(0, h2) + "<h3>" + h.body.slice(h2 + 4, close) + "</h3>" + h.body.slice(close + 5);
  const warned = check(lower);
  assert.equal(warned.summary.result, "pass", "a warning alone does not fail the hosted check");
  assert.ok(warned.summary.warnings > 0 && warned.summary.errors === 0, "the lower heading is a warning, not an error");
  assert.match(parityProblem(warned) || "", /HEADING_LEVEL_CHANGED/, "the gate fails a page with one warning");
});

test("parity check: no guide or post carries its page frame as content (Tek-479 P14)", async () => {
  // Measured 2026-09-25 against v3.169.1: every checkable page of this site failed its own check, 552
  // of 836 findings came from the frame inside <main>, and 45 pages failed on the frame alone. The
  // frame now sits outside <main>, so a finding that quotes it is a regression.
  const sitemap = await (await get("/sitemap.xml")).text();
  const paths = [...sitemap.matchAll(/<loc>https:\/\/turva\.dev(\/(?:guides|blog)\/[^<]+)<\/loc>/g)].map((m) => m[1]);
  assert.ok(paths.length > 50, "sitemap read " + paths.length + " article paths");
  const frame = /^(?:\u2039 all (?:guides|posts)|Sources checked \d|On this page$|Erik Rekola(?: \u00b7|$))/;
  const hits = [];
  for (const p of paths) {
    const r = JSON.parse(await (await post({ url: "https://turva.dev" + p })).text());
    for (const f of r.findings || []) {
      const ex = String(f.before || (f.html && f.html.excerpt) || "");
      if (frame.test(ex) || (f.html && /(?:^|> )(?:nav|aside)\b/.test(f.html.path || ""))) hits.push(p + ": " + f.code + " " + ex.slice(0, 40));
    }
  }
  assert.deepEqual(hits, []);
});

test("parity check: a guide and a post pass in full against their own twins (Tek-479 P14)", async () => {
  for (const p of ["/guides/llms-txt", "/blog/html-and-markdown-can-disagree"]) {
    const r = JSON.parse(await (await post({ url: "https://turva.dev" + p })).text());
    assert.equal(r.summary.result, "pass", p + " " + JSON.stringify((r.findings || []).slice(0, 3).map((f: { code: string; before?: string }) => f.code + " " + (f.before || ""))));
  }
});

test("parity check: redirects inside turva.dev are followed and counted, www and a trailing slash", async () => {
  for (const url of ["https://turva.dev/tools/", "https://www.turva.dev/tools"]) {
    const r = JSON.parse(await (await post({ url })).text());
    assert.equal(r.sources.html.redirects, 1, url);
    assert.equal(r.sources.html.url, "https://turva.dev/tools");
    assert.notEqual(r.summary.result, "error");
  }
  const md = JSON.parse(await (await post({ url: "https://turva.dev/tools", markdownUrl: "https://turva.dev/tools.md" })).text());
  assert.equal(md.sources.markdown.url, "https://turva.dev/tools.md");
  assert.notEqual(md.summary.result, "error");
});

test("parity check: front matter option and strict mode reach the report", async () => {
  const keep = JSON.parse(await (await post({ url: "https://turva.dev/tools" })).text());
  assert.equal(keep.summary.strict, false);
  const strip = JSON.parse(await (await post({ url: "https://turva.dev/tools", frontMatter: "strip", strict: true })).text());
  assert.equal(strip.summary.strict, true);
  assert.ok(strip.extraction.markdown.notes.some((n: string) => /Nothing was stripped/.test(n)), "strip on a page without front matter says so");
});

test("parity check: phase 1 refuses every address outside turva.dev's published pages", async () => {
  const cases: [object, number, RegExp][] = [
    [{ url: "https://turva.dev/auth.md" }, 400, /must be the HTML page/],
    [{ url: "https://turva.dev/tools", markdownUrl: "https://turva.dev/auth.md" }, 403, /not one of turva\.dev's published pages/],
    [{ url: "https://example.com/page" }, 403, /checks turva\.dev pages only/],
    [{ url: "https://mcp.turva.dev/mcp" }, 403, /checks turva\.dev pages only/],
    [{ url: "https://turva.dev/markdown-parity-check" }, 403, /one of turva\.dev's two tool pages/],
    [{ url: "https://turva.dev/markdown-parity-check.md" }, 400, /must be the HTML page/],
    [{ url: "https://turva.dev/tools.md" }, 400, /must be the HTML page/],
    [{ url: "https://turva.dev/index.md" }, 400, /must be the HTML page/],
    [{ url: "https://turva.dev/tools", markdownUrl: "https://turva.dev/markdown-parity-check.md" }, 403, /one of turva\.dev's two tool pages/],
    [{ url: "https://turva.dev/llms-txt-validator?url=example.com" }, 403, /one of turva\.dev's two tool pages/],
    [{ url: "https://turva.dev/LLMS-TXT-VALIDATOR/" }, 403, /one of turva\.dev's two tool pages/],
    [{ url: "https://turva.dev/tools", markdownUrl: "https://turva.dev/llms-txt-validator.html.md" }, 403, /one of turva\.dev's two tool pages/],
    [{ url: "https://turva.dev/tools", markdownUrl: "https://turva.dev/Markdown-Parity-Check.HTML.MD" }, 403, /one of turva\.dev's two tool pages/],
    [{ url: "https://turva.dev/markdown-parity-check.js" }, 403, /not one of turva\.dev's published pages/],
    [{ url: "https://turva.dev/llms-txt-validator.js" }, 403, /not one of turva\.dev's published pages/],
    [{ url: "https://turva.dev/brief/abcdef" }, 403, /not one of turva\.dev's published pages/],
    [{ url: "https://turva.dev/.well-known/agent.json" }, 403, /not one of/],
    [{ url: "http://turva.dev/tools" }, 400, /must start with https/],
    [{ url: "https://127.0.0.1/" }, 422, /public domain/],
    [{ url: "https://[::1]/" }, 422, /public domain/],
    [{ url: "https://169.254.169.254/latest/meta-data/" }, 422, /public domain/],
    [{ url: "https://localhost/" }, 422, /public domain/],
    [{ url: "https://printer.local/" }, 422, /public domain/],
    [{ url: "https://turva.dev:8443/tools" }, 400, /default https port/],
    [{ url: "https://user:pass@turva.dev/tools" }, 400, /user name or a password/],
    [{ url: "turva.dev/tools" }, 400, /not a full address/],
    [{ url: "https://turva.dev/tools", markdownUrl: "https://example.com/tools.md" }, 422, /same site/],
  ];
  for (const [body, status, re] of cases) {
    const res = await post(body);
    const r = JSON.parse(await res.text());
    assert.equal(res.status, status, JSON.stringify(body));
    assert.equal(r.summary.result, "error");
    assert.equal(r.summary.exitCode, 2);
    assert.match(r.summary.error, re, JSON.stringify(body));
    assert.deepEqual(r.findings, []);
  }
});

test("parity check: malformed requests get 400, 413 and 415 with an error report", async () => {
  const r400 = async (body: unknown, re: RegExp) => { const res = await post(body); assert.equal(res.status, 400); assert.match(JSON.parse(await res.text()).summary.error, re); };
  await r400("{not json", /not valid JSON/);
  await r400("[1,2]", /JSON object/);
  await r400({}, /Enter the page URL/);
  await r400({ url: 5 }, /must be a string/);
  await r400({ url: "https://turva.dev/tools", strict: "yes" }, /strict must be true or false/);
  await r400({ url: "https://turva.dev/tools", frontMatter: "drop" }, /frontMatter must be keep or strip/);
  await r400({ url: "https://turva.dev/" + "a".repeat(2100) }, /longer than 2048/);
  const big = await post(JSON.stringify({ url: "https://turva.dev/tools", pad: "x".repeat(9000) }));
  assert.equal(big.status, 413);
  const plain = await post("url=https://turva.dev/tools", { type: "text/plain" });
  assert.equal(plain.status, 415);
});

test("parity check: the limiter fails closed, answers 429 and bounds concurrent checks", async () => {
  const none = await post({ url: "https://turva.dev/tools" }, { env: {} });
  assert.equal(none.status, 503);
  assert.equal(none.headers.get("retry-after"), "60");
  const broken = await post({ url: "https://turva.dev/tools" }, { env: { PARITY_LIMITER: { async limit() { throw new Error("down"); } } } });
  assert.equal(broken.status, 503);
  const denied = limiter(false);
  const limited = await post({ url: "https://turva.dev/tools" }, { env: { PARITY_LIMITER: denied } });
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get("retry-after"), "60");
  assert.equal(denied.calls, 1);
  const statuses = (await Promise.all(Array.from({ length: 6 }, () => post({ url: "https://turva.dev/samples/audit-report" })))).map((r) => r.status);
  assert.ok(statuses.includes(503), "a burst over four concurrent checks gets 503: " + statuses);
  assert.ok(statuses.every((s) => s === 200 || s === 503), String(statuses));
  assert.equal((await post({ url: "https://turva.dev/tools" })).status, 200, "the counter is released after the burst");
  const key = limiter(true);
  await post({ url: "https://turva.dev/tools" }, { env: { PARITY_LIMITER: { limit: async (o: { key: string }) => { key.seen = o.key; return { success: true }; } } } });
  assert.equal(key.seen, "parity:203.0.113.9");
});

test("parity check: no query secret comes back, in JSON, in the page or in the form", async () => {
  const url = "https://turva.dev/tools?token=SECRET-1234&x=y#frag-SECRET";
  const json = await (await post({ url, markdownUrl: "https://turva.dev/tools.md?key=SECRET-5678" })).text();
  assert.ok(!json.includes("SECRET"), "JSON report");
  assert.ok(json.includes("token=***"));
  const page = await (await form({ url, markdown_url: "https://turva.dev/tools.md?key=SECRET-5678" })).text();
  assert.ok(!page.includes("SECRET"), "HTML page");
  const refused = await (await form({ url: "https://example.com/x?api_key=SECRET-9" })).text();
  assert.ok(!refused.includes("SECRET"), "refusal page");
});

test("parity check: content and input are escaped in the page, never markup", async () => {
  const sel = '<script>alert(1)</script>';
  const res = await form({ url: "https://turva.dev/tools", selector: sel });
  assert.equal(res.status, 422);
  const html = await res.text();
  assert.ok(!html.includes(sel));
  assert.ok(html.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));
  assert.ok(html.includes('id="mpc-selector-err"'), "the error sits under the selector field");
  assert.ok(html.includes('aria-invalid="true" aria-describedby="mpc-selector-hint mpc-selector-err"'));
  const attr = await (await form({ url: 'https://example.com/"><img src=x onerror=alert(1)>' })).text();
  assert.ok(!attr.includes("<img src=x"), "the echoed address cannot open a tag");
  const js = await (await form({ url: "javascript:alert(1)" })).text();
  assert.ok(!/href="javascript:/i.test(js));
});

test("parity check: the form posts back a result page with the JSON report, no-store and noindex", async () => {
  const res = await form({ url: "https://turva.dev/tools", strict: "on", front_matter: "keep" });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.equal(res.headers.get("x-robots-tag"), "noindex");
  const html = await res.text();
  assert.match(html, /<h2 id="result" tabindex="-1">Result: (Pass|Fail)<\/h2>/);
  assert.ok(html.includes('<pre id="mpc-json" tabindex="0">'));
  assert.ok(html.includes('id="mpc-strict" name="strict" value="on" checked'));
  const pre = html.match(/<pre id="mpc-json" tabindex="0">([\s\S]*?)<\/pre>/)![1].replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
  const api = strip(await (await post({ url: "https://turva.dev/tools", strict: true })).text());
  assert.deepEqual(strip(pre), api, "the page shows the same report as the API");
});

test("parity check: phase 2 forwards other hosts only when switched on and bound", async () => {
  const report = JSON.parse(await (await post({ url: "https://turva.dev/tools" })).text());
  const calls: [string, unknown][] = [];
  const env = { PARITY_LIMITER: limiter(true), PARITY_REMOTE_FETCH: "on", PARITY: { fetch: async (u: string, init: { body: string }) => { calls.push([u, JSON.parse(init.body)]); return new Response(JSON.stringify({ status: 200, report })); } } };
  const res = await post({ url: "https://example.com/page", strict: true }, { env });
  assert.equal(res.status, 200);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0][1], { url: "https://example.com/page", strict: true, frontMatter: "keep" });
  const off = await post({ url: "https://example.com/page" }, { env: { ...env, PARITY_REMOTE_FETCH: "off" } });
  assert.equal(off.status, 403);
  const down = await post({ url: "https://example.com/page" }, { env: { ...env, PARITY: { fetch: async () => { throw new Error("1102"); } } } });
  assert.equal(down.status, 503);
  const turva = await post({ url: "https://turva.dev/tools" }, { env });
  assert.equal(turva.status, 200);
  assert.equal(calls.length, 1, "turva.dev pages never go to the remote transport");
});

test("parity route: methods and preflight name POST, and a POST that asks for Markdown still runs the check", async () => {
  // OPTIONS is a CORS preflight since round 19 (P2, Erik 2026-09-23), so it names POST in
  // access-control-allow-methods; the 405 below still names the full set in Allow.
  const opt = await worker.fetch(new Request("https://turva.dev/markdown-parity-check", { method: "OPTIONS" }), {});
  assert.equal(opt.status, 204);
  assert.equal(opt.headers.get("access-control-allow-methods"), "GET, POST, OPTIONS");
  assert.equal(opt.headers.get("access-control-allow-origin"), "*");
  assert.match(opt.headers.get("access-control-allow-headers")!, /Content-Type/);
  const put = await worker.fetch(new Request("https://turva.dev/markdown-parity-check", { method: "PUT", body: "x" }), {});
  assert.equal(put.status, 405);
  assert.equal(put.headers.get("allow"), "GET, HEAD, POST, OPTIONS");
  const md = await post({ url: "https://turva.dev/tools" }, { accept: "text/markdown" });
  assert.equal(md.status, 200);
  assert.match(md.headers.get("content-type")!, /application\/json/, "a JSON body gets the JSON report");
  const other = await worker.fetch(new Request("https://turva.dev/tools", { method: "POST", body: "x" }), {});
  assert.equal(other.status, 405, "no other page accepts POST");
  const upper = await worker.fetch(new Request("https://turva.dev/Markdown-Parity-Check", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }), {});
  assert.equal(upper.status, 405, "the method gate and the route agree on the exact path");
});

// Tek-484: the button rows the HTML carries inside <main> are read from the twin, so the parity
// check finds each of them in the Markdown. Since Tek-488 a row that points at a place on the
// same page links the heading's own slug, so no row stays HTML only, and the fragment must name
// an id in the HTML and a heading of the Markdown. The count per page is pinned, so a row that
// silently stops rendering fails here too.
test("Tek-484: every button row on the five pages is a links-only paragraph of the twin, in order", async () => {
  const want = { "/": 2, "/services": 2, "/company": 1, "/agent-readiness-audit": 3, "/samples/audit-report": 1 };
  const slug = (h: string) => h.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  for (const [path, count] of Object.entries(want)) {
    const html = (await served(path, "text/html")).body;
    const main = html.slice(html.indexOf('<main id="main"'), html.indexOf("</main>"));
    const rows = [...main.matchAll(/<div class="cta(?:-row)?">([\s\S]*?)<\/div>/g)]
      .map((m) => [...m[1].matchAll(/<a [^>]*href="([^"]*)"[^>]*>([^<]*)<\/a>/g)].map((a) => "[" + a[2] + "](" + a[1].replace(/&amp;/g, "&") + ")").join(" "));
    assert.equal(rows.length, count, path + ": button rows");
    const mdText = (await served(path, "text/markdown")).body.replace(/\r\n/g, "\n");
    const mdSlugs = [...mdText.matchAll(/^#{1,6} (.+)$/gm)].map((m) => slug(m[1]));
    for (const row of rows) {
      for (const f of row.matchAll(/\]\(#([^)]+)\)/g)) {
        assert.ok(main.includes('id="' + f[1] + '"'), path + ": the HTML carries the id #" + f[1]);
        assert.ok(mdSlugs.includes(f[1]), path + ": a Markdown heading has the slug #" + f[1]);
      }
    }
    const md = (await served(path, "text/markdown")).body.replace(/\r\n/g, "\n");
    const paras = md.split(/\n{2,}/).map((b) => b.trim());
    let from = 0;
    for (const row of rows) {
      const at = paras.indexOf(row, from);
      assert.notEqual(at, -1, path + ": the twin carries the row " + row + " after paragraph " + from);
      from = at + 1;
    }
  }
});

test("Tek-484: a block without a links-only paragraph fails the page build instead of dropping the row", () => {
  const src = stripTypes(readFileSync(new URL("../src/worker.ts", import.meta.url), "utf8"));
  const at = src.indexOf("function mdCtaSplit(");
  const fn = new Function("return (" + src.slice(at, src.indexOf("\nfunction mdCtaHtml(", at)) + ");")();
  assert.throws(() => fn(["Some prose.", "More prose with a [link](/x) inside."], "t"), /no links-only paragraph/);
  assert.equal(fn(["Prose.", "[A](/a) [B](/b)", "Fine print."], "t").at, 1);
  assert.equal(fn(["[A](/a)", "Prose.", "[B](/b)"], "t").row, "[B](/b)", "the last links-only paragraph is the row");
});

// ---- Tek-488: every checkable page passes for the right reason, round 1 ----

test("Tek-488: the sample report and the commerce guide pass in full", async () => {
  for (const p of ["/samples/audit-report", "/guides/agent-commerce-discovery"]) {
    const r = JSON.parse(await (await post({ url: "https://turva.dev" + p })).text());
    assert.equal(r.summary.result, "pass", p + " " + JSON.stringify((r.findings || []).slice(0, 3).map((f: { code: string; before?: string }) => f.code + " " + (f.before || ""))));
  }
});

test("Tek-488: the FAQ heading on the home and services pages is the twin's own", async () => {
  for (const p of ["/", "/services"]) {
    const html = (await served(p, "text/html")).body;
    // Tek-1021: /services keeps the section id "questions", so its heading carries the twin's slug as an id of its own.
    assert.ok(html.includes("<h2>Frequently asked</h2>") || html.includes('<h2 id="frequently-asked">Frequently asked</h2>'), p);
    for (const old of ["Questions before you start", "Before we start", "Two common questions"]) assert.ok(!html.includes(old), p + " still shows " + old);
  }
});

test("Tek-488: a table is served once, and every table stacks on a narrow screen", async () => {
  for (const p of ["/samples/audit-report"]) {
    const html = (await served(p, "text/html")).body;
    const tables = [...html.matchAll(/<table class="([^"]*)"/g)].map((m) => m[1]);
    assert.ok(tables.length >= 2, p + " has tables");
    assert.ok(tables.every((c) => / stack$/.test(c)), p + " " + tables.join(", "));
    assert.ok(!html.includes("tbl-list") && !html.includes("Read this table as a list"), p + " carries a second copy");
  }
});

test("Tek-488: inline code renders as code, is never linked, and leaves the FAQPage text plain", async () => {
  const p = "/guides/agent-commerce-discovery";
  const uri = "https://github.com/google-agentic-commerce/ap2/tree/v0.1";
  const html = (await served(p, "text/html")).body;
  assert.ok(html.includes("<code>" + uri + "</code>"), "the AP2 URI is code in the HTML");
  assert.ok(!html.includes('href="' + uri + '"'), "the AP2 URI is not a link (R15 P1a-1)");
  const md = (await served(p, "text/markdown")).body;
  assert.ok(md.includes(String.fromCharCode(96) + uri + String.fromCharCode(96)), "the Markdown writes the URI as code, so GFM does not link it");
  const ld = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => m[1]).join("\n");
  assert.ok(ld.includes(uri) && !ld.includes(String.fromCharCode(96)), "the FAQPage answer carries the URI without backticks");
});

test("Tek-488: the eyebrow over the H1 is the twin's line above its H1", async () => {
  for (const p of ["/", "/samples/audit-report"]) {
    const md = (await served(p, "text/markdown")).body.replace(/\r\n/g, "\n");
    const m = md.match(/^([^#\n][^\n]*)\n\n# /);
    assert.ok(m, p + ": the twin opens with a line above its H1");
    const html = (await served(p, "text/html")).body;
    assert.ok(html.includes('<p class="eyebrow">' + m[1] + "</p>"), p + ": the HTML eyebrow is " + m[1]);
  }
});

test("Tek-488: the blog index shows the count its twin states", async () => {
  const md = (await served("/blog", "text/markdown")).body.replace(/\r\n/g, "\n");
  const n = (md.match(/\n## Browse all articles\n\n(\d+) articles\.\n/) || [])[1];
  assert.ok(n, "the twin carries a count line under its list heading");
  const rows = (md.slice(md.indexOf("\n## Browse all articles\n")).match(/\n- \[/g) || []).length;
  assert.equal(Number(n), rows, "the count is the number of rows");
  const html = (await served("/blog", "text/html")).body;
  assert.ok(html.includes('<h2 id="browse-all-articles">Browse all articles</h2>') && html.includes('aria-live="polite">' + n + " articles.</p>"), "the page shows the same heading and count");
});

test("Tek-488: a brief with a code span and an escaped hash in one paragraph renders, and keeps both", async () => {
  // briefHoldEscapes turns an escaped # into U+E000 before renderInline runs; the code marker
  // once shared that range, and "\#7\#" next to a code span made the page answer 500.
  const bs = String.fromCharCode(92);
  const rec = { id: "tek488-brief", yritys: "Test Oy", kieli: "en", otsikko: "t", json: { a: 1 },
    md: ["# A brief", "", "It has `a code span` and " + bs + "#7" + bs + "# in one paragraph.", ""].join("\n") };
  const env = { BRIEFIT: { get: async (k: string) => (k === rec.id ? rec : null) } };
  const res = await worker.fetch(new Request("https://turva.dev/brief/" + rec.id, { headers: { accept: "text/html" } }), env);
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.ok(html.includes("It has <code>a code span</code> and #7# in one paragraph."), "the code span renders and the escaped hashes come back as text");
});

// ---- Tek-488: round 2, the card lists read as the same blocks ----

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

test("Tek-488: /blog, /guides and /services pass in full, with no warning", async () => {
  for (const p of ["/blog", "/guides", "/services"]) {
    const r = JSON.parse(await (await post({ url: "https://turva.dev" + p })).text());
    assert.equal(r.summary.result, "pass", p + " " + JSON.stringify((r.findings || []).slice(0, 3).map((f: { code: string; before?: string }) => f.code + " " + (f.before || ""))));
    assert.equal(r.summary.warnings, 0, p + " " + JSON.stringify((r.findings || []).slice(0, 3).map((f: { code: string }) => f.code)));
  }
});

test("Tek-488: a blog card and its twin row say the same sentence, with the link on the title", async () => {
  const md = (await served("/blog", "text/markdown")).body.replace(/\r\n/g, "\n");
  const html = unwrapNumbers((await served("/blog", "text/html")).body);
  const rows = [...md.slice(md.indexOf("\n## Browse all articles\n")).matchAll(/\n- \[([^\]]+)\]\((\/blog\/[a-z0-9-]+)\)(\.?) (\d{4}-\d{2}-\d{2})\. ([^.\n]+)\. ([^\n]+)/g)];
  const dated = (md.slice(md.indexOf("\n## Browse all articles\n")).match(/\n- \[/g) || []).length;
  assert.ok(rows.length > 30 && rows.length === dated, "every row of the twin carries its kind and summary: " + rows.length + " of " + dated);
  for (const [, title, path, sep, date, kind, summary] of rows) {
    const card = '<span class="pt" role="heading" aria-level="3"><a href="' + path + '">' + esc(title) + "</a>" + sep + '</span> <span class="pm"><span class="pd">' + date + '</span>. <span class="pk">' + esc(kind) + '</span>.</span> <span class="ps">' + esc(summary) + "</span></li>";
    assert.ok(html.includes(card), path);
  }
  assert.ok(html.includes('<ul class="posts" role="list">') && !html.includes('<a class="post"'), "the cards are list items, not links around the whole card");
});

test("Tek-488: a guide card is the twin's ### heading and the guide's own description", async () => {
  const md = (await served("/guides", "text/markdown")).body.replace(/\r\n/g, "\n");
  const html = (await served("/guides", "text/html")).body;
  const heads = [...md.matchAll(/\n### \[([^\]]+)\]\((?:https:\/\/turva\.dev)?(\/guides\/[a-z0-9-]+)\)\n\n([^\n]+)/g)];
  // Tek-1038 K9: the three Start here repeats became one paragraph, so three headings fewer. The last one is a lead paragraph now (2026-12-20).
  assert.ok(heads.length >= 24, "every guide in the twin is a heading with a sentence under it: " + heads.length);
  for (const [, name, path, desc] of heads) {
    assert.ok(html.includes('<div class="card gcard"><h3><a href="' + path + '">' + esc(name) + "</a></h3><p>" + esc(desc) + "</p></div>"), path);
    const page = (await served(path, "text/html")).body;
    assert.ok(page.includes('<meta name="description" content="' + esc(desc) + '"'), path + ": the sentence is the guide's own description");
  }
});

test("Tek-488: an offer card reads as its twin row, and a price line keeps the twin's periods", async () => {
  const md = (await served("/services", "text/markdown")).body.replace(/\r\n/g, "\n");
  const html = unwrapNumbers((await served("/services", "text/html")).body);
  const sec = md.slice(md.indexOf("\n## Choose a starting point\n"), md.indexOf("\n## ", md.indexOf("\n## Choose a starting point\n") + 4));
  const rows = [...sec.matchAll(/\n- \[([^\]]+)\]\(([^)]+)\)\. ([^.]+)\. /g)];
  assert.equal(rows.length, 6, "six offers: the audit, the active security testing add-on, implementation, ongoing advisory, the MCP server security test and the shared agent operations and MCP server design card (Tek-761, Tek-885)");
  for (const [, name, href, price] of rows) {
    assert.ok(html.includes('<span class="name" role="heading" aria-level="3"><a href="' + href + '">' + esc(name) + '</a>.</span> <span class="price' + (/^€/.test(price) ? "" : " price-note") + '">' + esc(price) + ".</span></span>"), href);
  }
  assert.ok(!html.includes("See the Shopify check") && !html.includes("See the audit"), "the offer name is the link, no second label");
  // Tek-542 (2026-09-28, S-20a/S-20b): the twin's bold price line gained a third sentence,
  // "Price valid until 2027-06-30.", so the exact-string check now reads the whole terms text
  // instead of stopping after "Fixed scope."
  assert.ok(md.includes("Two weeks. Fixed scope. Price valid until 2027-06-30.**") && html.includes('<span class="terms">Two weeks. Fixed scope. Price valid until 2027-06-30.</span>'), "the price line is the twin's sentence");
  assert.ok(!html.includes("&middot; Fixed scope"), "no middle dot in place of the twin's period");
});

// Tek-761 (F1, F3): the service cards on / and /services. The unit of each price is read from the
// /services twin's own bold price line under the service's heading (the site's source for units; facts.json
// carries amounts only), the audit card must keep its delivery sentence, and /services renders exactly six
// cards (Tek-885, 2026-11-21: Implementation and the MCP server security test joined the four), in the order of the twin's service sections.
// Tek-782 (P28, 2026-11-08) put the active security testing add-on in place of the Implementation card on the home page,
// and Erik's decision of 2026-11-08 (v3.235.0) did the same on /services, so the two lists are again the same four rows:
// audit, the add-on, advisory, agent operations. The Implementation section and its price stay on /services.
// Previously: the home list is no longer a copy of the /services list. Erik's decision puts the active
// security testing add-on in place of the Implementation card on the home page only, so the home rows are the /services
// rows with row 2 replaced by the add-on row, and /services keeps Implementation in its own list. The prices are
// checked row by row against that expected list.
test("Tek-761: the service cards keep their delivery sentence, the price units of the /services twin and the card order", async () => {
  const facts = JSON.parse(readFileSync(new URL("../../tools/facts.json", import.meta.url), "utf8"));
  const svcMd = (await served("/services", "text/markdown")).body.replace(/\r\n/g, "\n");
  const homeMd = (await served("/", "text/markdown")).body.replace(/\r\n/g, "\n");
  const svcHtml = (await served("/services", "text/html")).body;
  const homeHtml = (await served("/", "text/html")).body;
  const section = (md: string, h: string) => { const i = md.indexOf("\n## " + h + "\n"); assert.ok(i >= 0, "section " + h); const j = md.indexOf("\n## ", i + 4); return md.slice(i, j < 0 ? md.length : j); };
  const rowsOf = (md: string, h: string) => [...section(md, h).matchAll(/\n- \[([^\]]+)\]\(([^)]+)\)\. ([^.]+)\. (.+)/g)].map((m) => ({ name: m[1], price: m[3], rest: m[4] }));
  const svcRows = rowsOf(svcMd, "Choose a starting point");
  const homeRows = rowsOf(homeMd, "Start with the audit");
  assert.equal(svcRows.length, 6, "six rows in the /services twin");
  assert.equal(svcRows[1].name, "Active security testing", "/services shows the add-on as its second card, as the home page does");
  const homeWant = svcRows.map((r) => ({ name: r.name, price: r.price }));
  assert.deepEqual(homeRows.map((r) => r.name), homeWant.map((r) => r.name), "the home page lists the /services cards in the same order");
  // The add-on has no ## section of its own: its heading is an h3 inside the audit section.
  const secName = (n: string) => (n === "Agent operations and MCP server design" ? "Agent operations" : n === "Active security testing" ? "Website and API agent-readiness audit" : n);
  assert.deepEqual(svcRows.map((r) => r.name), ["Website and API agent-readiness audit", "Active security testing", "Implementation", "Ongoing advisory", "MCP server security test", "Agent operations and MCP server design"], "the six cards in their fixed order (Tek-885)");
  // The unit of a price is the one the /services twin states in the bold line of the service's own section.
  let priced = 0;
  for (const r of svcRows) {
    if (r.name === "Active security testing") { assert.equal(r.price, "Price agreed for the engagement", r.name); continue; }
    const bold = (section(svcMd, secName(r.name)).match(/\n\*\*([^\n]+)\*\*/) || [])[1] || "";
    const m = bold.match(/^(€[\d,]+)\. (?:Per (day|month)\b)?/);
    if (!m) { assert.equal(r.price, "Price agreed for the engagement", r.name); continue; }
    priced++;
    assert.equal(r.price, m[1] + (m[2] ? " per " + m[2] : ""), r.name + ": the card's price and unit are the twin section's");
  }
  assert.equal(priced, facts.services.filter((s: { id: string; priceKey: string | null }) => s.priceKey).length, "one priced card per priced service in facts.json (Tek-885: Implementation has its own card again)");
  assert.equal(svcRows[2].price, "€1,500 per day", "the Implementation card carries the per-day price of its section's bold line");
  assert.equal(svcRows[4].price, "Price agreed for the engagement", "the MCP server security test card is priced per engagement");
  for (const [md, rows, want] of [[svcMd, svcRows, svcRows], [homeMd, homeRows, homeWant]] as const) {
    assert.deepEqual(rows.map((r) => r.price), want.map((r) => r.price), "the prices row by row");
    assert.ok(/ Delivered [^.]+\.$/.test(rows[0].rest), "the audit row keeps its Delivered sentence: " + rows[0].rest.slice(-60));
    assert.ok(md.includes(rows[0].name), rows[0].name);
  }
  // The same in the rendered HTML: the delivery sentence is its own span, and /services holds exactly six cards, in order.
  assert.ok(/<span class="offer-when">Delivered [^<]+<\/span>/.test(homeHtml), "home: the audit card renders its Delivered span");
  assert.ok(/<span class="when">Delivered [^<]+<\/span>/.test(svcHtml), "/services: the audit card renders its Delivered span");
  const grid = svcHtml.slice(svcHtml.indexOf('id="choose-a-starting-point"'), svcHtml.indexOf("</ul>", svcHtml.indexOf('id="choose-a-starting-point"')));
  const cardNames = [...grid.matchAll(/<li class="card ocard"[^>]*><span class="card-top"><span class="name" role="heading" aria-level="3"><a href="[^"]+">([^<]+)<\/a>/g)].map((m) => m[1]);
  assert.deepEqual(cardNames, svcRows.map((r) => esc(r.name)), "/services renders exactly the six cards of its twin, in order");
  const svcOrder = [...svcMd.matchAll(/\n## ([^\n]+)\n/g)].map((m) => m[1]);
  const idx = svcRows.map((r) => svcOrder.indexOf(secName(r.name)));
  assert.ok(idx.every((i, k) => i >= 0 && (k === 0 || i > idx[k - 1] || (svcRows[k].name === "Active security testing" && i === idx[k - 1]))), "the cards follow the order of the service sections: " + idx.join(","));
  // 2026-11-21: a sentence in the price slot carries price-note and is set in sans, a euro figure does not.
  const homeSpans = [...homeHtml.matchAll(/<span class="offer-price((?: price-note)?)">([^<]+)<\/span>/g)].map((m) => m[2]);
  const homeNotes = [...homeHtml.matchAll(/<span class="offer-price((?: price-note)?)">([^<]+)<\/span>/g)].map((m) => m[1] === " price-note");
  assert.deepEqual(homeNotes, homeSpans.map((s) => !/^(€|&#8364;)/.test(s)), "price-note marks exactly the price slots that hold a sentence");
  assert.deepEqual(homeSpans, homeWant.map((r) => esc(r.price) + "."), "the home price spans carry the expected prices and units");
  // Tek-782 (P28): the add-on card links its own heading on /services, which renders as an h3 in the row of a fold with that id
  // (Tek-1086) and stays a heading in the Markdown twin, inside the audit section and right above the add-on paragraph.
  assert.ok(homeMd.includes("\n- [Active security testing](/services#active-security-testing). Price agreed for the engagement. "), "home twin: the add-on row links the /services anchor");
  assert.ok(homeHtml.includes('<a href="/services#active-security-testing">Active security testing</a>'), "home: the add-on card links the /services anchor");
  assert.ok(svcHtml.includes('<summary id="active-security-testing"><h3>Active security testing</h3></summary>'), "/services: the row of the add-on heading carries the anchor");
  assert.equal((svcHtml.match(/id="active-security-testing"/g) || []).length, 1, "/services: the anchor is unique");
  assert.ok(section(svcMd, "Website and API agent-readiness audit").includes("\n### Active security testing\n\nActive security testing is an add-on to an audit, priced by quote"), "/services twin: the heading sits in the audit section over the add-on paragraph");
  // Tek-782 follow-up (3.232.0, 2026-11-08): under that heading /services lists what can be tested, what the client receives
  // and what is not included, each as a labelled checklist; the exclusion list renders with the "nope" style.
  const aud = section(svcMd, "Website and API agent-readiness audit");
  const ast = aud.indexOf("\n### Active security testing\n");
  for (const lbl of ["What can be tested", "What you receive", "What is not included"]) {
    assert.ok(aud.indexOf("\n### " + lbl + "\n- ", ast) > ast, "/services twin: " + lbl + " list under the add-on heading");
  }
  assert.ok(/<h3 class="lbl">What is not included<\/h3>\s*<ul class="nope">/.test(svcHtml), "/services: the exclusions render as a not-included list");
  // Tek-1009 K2 (2026-12-14): the MCP server security test's exclusion label says "leaves out", not "not", and renders with the "nope" style too.
  assert.ok(/<h3 class="lbl">What the test leaves out<\/h3>\s*<ul class="nope">/.test(svcHtml), "/services: the MCP test exclusions render as a not-included list");
});

// ---- Tek-488: round 3, the home page ----

test("Tek-488: the home, company and contact pages pass in full, with no warning", async () => {
  for (const p of ["/", "/company", "/contact"]) {
    const r = JSON.parse(await (await post({ url: "https://turva.dev" + p })).text());
    assert.equal(r.summary.result, "pass", p + " " + JSON.stringify((r.findings || []).slice(0, 3).map((f: { code: string; before?: string }) => f.code + " " + (f.before || ""))));
    assert.equal(r.summary.warnings, 0, p + " " + JSON.stringify((r.findings || []).slice(0, 3).map((f: { code: string }) => f.code)));
  }
  const html = (await served("/company", "text/html")).body;
  assert.ok(html.includes('<ul class="kvs" role="list">') && html.includes('<li class="kv"><span class="k">Business ID:</span> '), "a key-value row is the twin's list item, colon included");
});

test("Tek-1038: the hero card is the sample report's fictional F1 example, its rows are the twin's, and it links the audit page's example", async () => {
  const md = (await served("/", "text/markdown")).body.replace(/\r\n/g, "\n");
  const html = unwrapNumbers((await served("/", "text/html")).body);
  assert.ok(md.includes("\n\nFictional example from the sample report\n\n## One product, three different answers.\n\n"), "the fictional label stands above the heading in the twin");
  assert.ok(html.includes('<p class="rc-top">Fictional example from the sample report</p>') && html.includes('aria-label="Fictional example from the sample report"'), "the card says it is fictional, to the eye and to a screen reader");
  const rows: [string, string][] = [["Product page", "0,42 EUR per piece"], ["Structured data", "0,00 EUR"], ["API", "price empty, still marked purchasable"]];
  for (const [k, v] of rows) {
    assert.ok(md.includes("\n- " + k + " " + v + "\n"), "twin row " + k);
    assert.ok(html.includes('<li class="rc-row"><span class="rc-k">' + k + '</span> <span class="rc-v">' + v + "</span></li>"), "card row " + k);
  }
  assert.equal(html.split('<li class="rc-row">').length - 1, rows.length, "the card carries the three rows and no other");
  // The same three readings stand in the sample report's F1, so the card quotes it and does not invent a fourth.
  const sample = (await served("/samples/audit-report", "text/markdown")).body;
  assert.ok(sample.includes("0,42 EUR per piece") && sample.includes("0,00 EUR") && sample.includes("the price empty and marks the product purchasable"), "the sample report carries the three readings");
  const link = "/agent-readiness-audit#one-example-the-price-is-wrong";
  assert.ok(md.includes("\n\n[How the audit finds it](" + link + ")\n") && html.includes('<a class="rc-more" href="' + link + '">How the audit finds it</a>'), "the card links the audit page's example");
  assert.ok((await served("/agent-readiness-audit", "text/html")).body.includes('<h2 id="one-example-the-price-is-wrong">'), "the fragment lands on the audit page's heading");
  // The hero states no score of this site: the result is the My own site card's.
  for (const gone of ["rc-sum", "rc-score", "This site on the audit's scanner.", "Independent scan of turva.dev"]) assert.ok(!html.includes(gone) && !md.includes(gone), gone);
});

test("Tek-1038: the My own site card carries the scanner result once, with the scanner, its date and the raw response", async () => {
  const facts = JSON.parse(readFileSync(new URL("../../tools/facts.json", import.meta.url), "utf8"));
  const date = facts.agentReadiness.measuredAt;
  const iar = facts.agentReadiness.isitagentready;
  const md = (await served("/", "text/markdown")).body.replace(/\r\n/g, "\n");
  const html = (await served("/", "text/html")).body;
  const dot = String.fromCharCode(183);
  const evidence = "/evidence/isitagentready-turva-dev-" + date + ".json";
  const claim = iar.score + ", " + iar.level + ", Agent-Native";
  assert.ok(/\nMy own site\. [^\n]*/.exec(md)?.[0].includes(claim), "the card states the score, the level and the label");
  assert.equal(md.split(claim).length - 1, 1, "the twin states the result once");
  assert.ok(md.includes("\n\nisitagentready.com " + dot + " Measured " + date + "\n\n"), "the scanner and the date stand under the card in the twin");
  assert.match(unwrapNumbers(html), new RegExp('<span class="svc-t">My own site\\.</span> [^<]*' + claim.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")), "the HTML card states the result");
  assert.ok(unwrapNumbers(html).includes('</p><p class="rc-src">isitagentready.com&nbsp;' + dot + " <span>Measured " + date + "</span></p></div>"), "the scanner and date line sits inside the My own site card");
  assert.equal(html.split('href="' + evidence + '"').length - 1, 1, "the raw response of the same day is linked once, from the My own site card");
  assert.ok(md.includes("\n\n[Request an audit](/contact#website-or-api-audit) [Read a sample audit report](/samples/audit-report)\n\n") && html.includes('<a class="btn-ghost" href="/samples/audit-report">Read a sample audit report</a>'), "the second hero button opens the sample report");
  // The result stands in one place: the old board and the fictional finding are gone from both versions.
  for (const gone of ["board-grid", "board-sum", "rc-flag", "One product. Three different answers.", "Example from a fictional audit"]) assert.ok(!html.includes(gone) && !md.includes(gone), gone);
});

test("Tek-488: the offers, the work cards and the steps read as the twin's blocks", async () => {
  const md = (await served("/", "text/markdown")).body.replace(/\r\n/g, "\n");
  const html = (await served("/", "text/html")).body;

  assert.ok(!html.includes("See the Shopify check") && !html.includes("See the audit") && html.includes('<span class="offer-name" role="heading" aria-level="3"><a href="/agent-readiness-audit">'), "the offer name is the link");
  for (const t of ["Sample report", "Research", "My own site"]) assert.ok(html.includes('<p><span class="svc-t">' + t + ".</span> "), t);
  assert.ok(!html.includes('class="step-n"') && html.includes("counter(step,decimal-leading-zero)"), "the step number is a CSS counter, not text the twin lacks");
  for (const t of ["Tell me what you need to understand", "Receive the report", "Make and check the changes"]) {
    assert.ok(md.includes("\n\n" + t + ". ") && html.includes('<p><span class="step-t">' + t + ".</span> "), t);
  }
});

test("parity check: a PARITY report of the wrong shape takes the remote failure path (audit R4-1)", async () => {
  const good = JSON.parse(await (await post({ url: "https://turva.dev/tools" })).text());
  const bad: [string, unknown][] = [
    ["empty report", {}],
    ["no summary", { ...good, summary: undefined }],
    ["summary not an object", { ...good, summary: "pass" }],
    ["unknown result", { ...good, summary: { ...good.summary, result: "maybe" } }],
    ["counts missing", { ...good, summary: { result: "pass" } }],
    ["no sources", { ...good, sources: undefined }],
    ["findings not an array", { ...good, findings: {} }],
    ["finding without a message", { ...good, findings: [{ code: "x", severity: "error", direction: "both" }] }],
    ["limitations not strings", { ...good, limitations: [1] }],
    ["extraction without sides", { ...good, extraction: {} }],
  ];
  for (const [name, report] of bad) {
    const env = { PARITY_LIMITER: limiter(true), PARITY_REMOTE_FETCH: "on", PARITY: { fetch: async () => new Response(JSON.stringify({ status: 200, report })) } };
    const api = await post({ url: "https://example.com/page" }, { env });
    assert.equal(api.status, 503, name + " (JSON)");
    const page = await form({ url: "https://example.com/page" }, { env });
    assert.equal(page.status, 503, name + " (form)");
    assert.ok((await page.text()).includes("an answer this page cannot read"), name + " (form text)");
  }
  const notJson = { PARITY_LIMITER: limiter(true), PARITY_REMOTE_FETCH: "on", PARITY: { fetch: async () => new Response("<html>") } };
  assert.equal((await post({ url: "https://example.com/page" }, { env: notJson })).status, 503, "a body that is not JSON");
  const okEnv = { PARITY_LIMITER: limiter(true), PARITY_REMOTE_FETCH: "on", PARITY: { fetch: async () => new Response(JSON.stringify({ status: 200, report: good })) } };
  assert.equal((await post({ url: "https://example.com/page" }, { env: okEnv })).status, 200, "a well-formed report still passes");
  assert.equal((await form({ url: "https://example.com/page" }, { env: okEnv })).status, 200, "a well-formed report renders in the form");
  // The tool's own error report (run.ts baseReport) carries extraction and summary.coverage as null, not
  // undefined; the shape check must accept it, or every remote error would read as a 503 (QA 1, Q1).
  const errorReport = { ...good, extraction: null, findings: [], summary: { result: "error", strict: false, errors: 0, warnings: 0, infos: 0, coverage: null, exitCode: 2, error: "The HTML page could not be read." } };
  const errEnv = { PARITY_LIMITER: limiter(true), PARITY_REMOTE_FETCH: "on", PARITY: { fetch: async () => new Response(JSON.stringify({ status: 422, report: errorReport })) } };
  assert.equal((await post({ url: "https://example.com/page" }, { env: errEnv })).status, 422, "the tool's own error report passes the shape check");
  const errPage = await form({ url: "https://example.com/page" }, { env: errEnv });
  assert.notEqual(errPage.status, 503, "the error report renders in the form");
  assert.ok(!(await errPage.text()).includes("an answer this page cannot read"), "the error report is not read as a malformed answer");
});

// ---- The hosted limits the README and the page state ----
// The constants are read out of the Worker source and the real functions are evaluated from it, so a
// changed limit or a changed refusal fails here. The page bodies cannot be made large enough through the
// route itself (the largest published page is far below 128 KiB as Markdown), so the size, redirect and
// pair limits are exercised on the functions that enforce them.

const parityWorkerSrc = stripTypes(readFileSync(new URL("../src/worker.ts", import.meta.url), "utf8"));
function paritySlice(from: string, to: string) {
  const a = parityWorkerSrc.indexOf(from);
  assert.notEqual(a, -1, "anchor missing in worker.ts: " + from);
  const b = parityWorkerSrc.indexOf(to, a + from.length);
  assert.notEqual(b, -1, "end anchor missing in worker.ts: " + to);
  return parityWorkerSrc.slice(a, b);
}
function parityParts(handleRequest: (r: Request, e: unknown) => Promise<Response> = async () => new Response("")) {
  const code = [
    paritySlice("const PARITY_LIMITS = ", "\nconst PARITY_MAX_REQUEST_BYTES"),
    paritySlice("const PARITY_MAX_REDIRECTS = ", "\nconst PARITY_MAX_CONCURRENT"),
    paritySlice("class ParityError ", "\nfunction parityIsSelf("),
    paritySlice("function parityIsSelf(", "\n// A published page: the home page"),
    paritySlice("async function parityReadCapped(", "\nfunction parityDecode("),
    paritySlice("function parityDecode(", "\n// The request: JSON from an agent"),
    paritySlice("async function paritySource(", "\n// One of turva.dev's own pages, rendered"),
    paritySlice("async function parityFetchSelf(", "\n// Phase 2: the remote transport"),
    "return { PARITY_LIMITS, PARITY_MAX_HTML_BYTES, PARITY_MAX_MARKDOWN_BYTES, PARITY_MAX_REDIRECTS, paritySource, parityFetchSelf };"
  ].join("\n");
  // Since v3.305.0 (Tek-1016 K20) parityFetchSelf names an address through the package's maskEnteredValue, passed in here
  // as the identity like mpcMaskUrl: these tests read the error kinds and limits, not the masking.
  const make = new Function("mpcMaskUrl", "mpcMaskEnteredValue", "handleRequest", "paritySelfPathAllowed", "parityToolPage", code);
  return make((u: string) => u, (u: string) => u, handleRequest, () => true, () => false) as {
    PARITY_LIMITS: { maxAlignmentPairs: number }; PARITY_MAX_HTML_BYTES: number; PARITY_MAX_MARKDOWN_BYTES: number; PARITY_MAX_REDIRECTS: number;
    paritySource: (requested: string, final: string, res: Response, accept: string, redirects: number) => Promise<{ meta: { bytes: number } }>;
    parityFetchSelf: (start: URL, accept: string, env: unknown) => Promise<{ meta: { redirects: number } }>;
  };
}
// A body of n bytes in 64 KiB chunks, so the cap is crossed mid-stream as it is on the network.
function parityBody(n: number) {
  let left = n;
  return new Response(new ReadableStream<Uint8Array>({
    pull(c) { if (left <= 0) { c.close(); return; } const k = Math.min(left, 65536); left -= k; c.enqueue(new Uint8Array(k).fill(120)); }
  }), { headers: { "content-type": "text/plain; charset=utf-8" } });
}

test("parity limits: the README states the numbers the code enforces", () => {
  const p = parityParts();
  for (const file of ["README.md", "docs/reference.md"]) {
  const readme = readFileSync(new URL("../../" + file, import.meta.url), "utf8");
  const stated = /HTML up to (\d+) KiB, Markdown up to (\d+) KiB and at most (\d+(?: \d{3})*) block pairs/.exec(readme);
  assert.ok(stated, file + ": the sentence with the three limits is there");
  assert.equal(Number(stated![1]) * 1024, p.PARITY_MAX_HTML_BYTES);
  assert.equal(Number(stated![2]) * 1024, p.PARITY_MAX_MARKDOWN_BYTES);
  assert.equal(Number(stated![3].replace(/ /g, "")), p.PARITY_LIMITS.maxAlignmentPairs);
  }
  assert.equal(p.PARITY_MAX_HTML_BYTES, 524288);
  assert.equal(p.PARITY_MAX_MARKDOWN_BYTES, 131072);
  assert.equal(p.PARITY_LIMITS.maxAlignmentPairs, 250000);
  assert.equal(p.PARITY_MAX_REDIRECTS, 5);
});

test("parity limits: an HTML response over 524288 bytes and a Markdown response over 131072 bytes are refused with 422 too_large", async () => {
  const p = parityParts();
  for (const [accept, label, cap] of [["text/html", "HTML", 524288], ["text/markdown", "Markdown", 131072]] as [string, string, number][]) {
    const over = await p.paritySource("https://turva.dev/x", "https://turva.dev/x", parityBody(cap + 1), accept, 0).then(() => null, (e: { kind: string; status: number; message: string }) => e);
    assert.ok(over, label + " one byte over the cap is refused");
    assert.equal(over!.kind, "too_large");
    assert.equal(over!.status, 422);
    assert.ok(over!.message.includes("The " + label + " response is larger than " + cap + " bytes"), over!.message);
    const at = await p.paritySource("https://turva.dev/x", "https://turva.dev/x", parityBody(cap), accept, 0);
    assert.equal(at.meta.bytes, cap, label + " exactly at the cap is accepted");
  }
});

test("parity limits: more than 250000 block pairs ends in the limit error, and fewer is compared", () => {
  const limits = new Function(paritySlice("const PARITY_LIMITS = ", "\nconst PARITY_MAX_HTML_BYTES") + "\nreturn PARITY_LIMITS;")() as { maxAlignmentPairs: number; maxSimilarityCandidates: number; maxSimilarityWork: number; maxNestingDepth: number };
  const pages = (n: number) => {
    const paras = Array.from({ length: n }, (_, i) => "Paragraph number " + i + " with words alpha" + i + " beta" + (i * 7) + " gamma" + (i * 13));
    const src = (body: string, accept: string): SourceInput => ({ meta: { kind: "url", url: "https://turva.dev/x", requestedUrl: "https://turva.dev/x", status: 200, contentType: accept === "text/html" ? "text/html" : "text/markdown", accept, redirects: 0, bytes: body.length, baseUrl: "https://turva.dev/x" }, body, base: "https://turva.dev/x" });
    return [src("<html><body><main>" + paras.map((x) => "<p>" + x + "</p>").join("") + "</main></body></html>", "text/html"), src(paras.join("\n\n") + "\n", "text/markdown")] as const;
  };
  const options = { strict: false, mode: "url" as const, frontMatter: "keep" as const, limits };
  const [h490, m490] = pages(490);
  assert.equal(run(h490, m490, options).summary.result, "pass", "490 by 490 is 240100 pairs, under the limit");
  const [h600, m600] = pages(600);
  assert.throws(() => run(h600, m600, options), /Comparison limit exceeded: 600 HTML blocks by 600 Markdown blocks is 360000 block pairs, above the limit of 250000/);
});

test("parity limits: five redirects are followed, a sixth is refused, and a loop is named", async () => {
  const chain = (length: number, loop = false) => parityParts(async (req: Request) => {
    const n = Number(new URL(req.url).pathname.slice(1));
    if (loop) return new Response(null, { status: 301, headers: { location: "/" + ((n + 1) % 2) } });
    if (n < length) return new Response(null, { status: 301, headers: { location: "/" + (n + 1) } });
    return new Response("<p>ok</p>", { status: 200, headers: { "content-type": "text/html; charset=utf-8" } });
  });
  const refused = (p: ReturnType<typeof chain>) => p.parityFetchSelf(new URL("https://turva.dev/0"), "text/html", {}).then(() => null, (e: { kind: string; status: number; message: string }) => e);
  const five = await chain(5).parityFetchSelf(new URL("https://turva.dev/0"), "text/html", {});
  assert.equal(five.meta.redirects, 5, "a chain of five redirects is followed");
  const six = await refused(chain(6));
  assert.ok(six, "a chain of six redirects is refused");
  assert.equal(six!.kind, "too_many_redirects");
  assert.equal(six!.status, 422);
  assert.equal(six!.message, "More than 5 redirects.");
  const loop = await refused(chain(0, true));
  assert.ok(loop, "a redirect loop is refused");
  assert.equal(loop!.kind, "redirect_loop");
  assert.equal(loop!.status, 422);
});

test("parity limits: a result with more than 200 findings shows the first 200 and says so", async () => {
  const json = JSON.parse(await (await post({ url: "https://turva.dev/samples/audit-report", markdownUrl: "https://turva.dev/services.md" })).text());
  const total = json.findings.length;
  assert.ok(total > 200, "the two unrelated pages produce more than 200 findings (saw " + total + ")");
  const html = await (await form({ url: "https://turva.dev/samples/audit-report", markdown_url: "https://turva.dev/services.md" })).text();
  assert.ok(html.includes("Showing the first 200 of " + total + " findings."), "the page names the cap and the total");
  assert.equal((html.match(/<div class="chk /g) || []).length, 200, "exactly 200 findings are listed");
});

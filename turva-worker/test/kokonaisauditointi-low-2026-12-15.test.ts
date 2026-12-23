import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import worker, { renderInline } from "../src/worker.ts";
import { validatorEnv } from "../test-support/validator-env.ts";

// Regression tests for the remaining low findings of the whole-codebase outside audit of 2026-12-15 (site 3.302.0, "Korjaa loput"):
// M1 (ghost button underline and gap), M4 (dated scanner label), M7.1 and M7.2 (trailing-slash Allow and preflight lists), L7 (print),
// L8 (WebMCP search_content path and closing parenthesis), L10 (validator JSON-LD), L12 (services skill, 404 comma, brief page),
// L15 part 2 (404 markdown CORS) and part 3a (nested link in a link label).

const env = { ...validatorEnv(), PARITY_LIMITER: { limit: async () => ({ success: true }) } };
const call = (path: string, init: RequestInit = {}): Promise<Response> =>
  worker.fetch(new Request("https://turva.dev" + path, init), env as never, {} as never);
const src = readFileSync(new URL("../src/worker.ts", import.meta.url), "utf8");

// ---------------------------------------------------------------- M1

test("M1: guide and blog pages take the underline off the ghost and primary buttons at rest and give two stacked next-step buttons a gap", async () => {
  for (const path of ["/guides/llms-txt", "/blog/html-and-markdown-can-disagree"]) {
    const html = await (await call(path)).text();
    assert.ok(html.includes(".btn,.btn-ghost,.next .btn-ghost,.pagefoot .btn-ghost{text-decoration:none;}"), path);
    // Since 3.304.0 (Tek-1015, U10) the two buttons wrap with a 14 px gap at every width, not only below 560 px.
    assert.ok(html.includes(".next p{margin:0 0 .8rem;display:flex;flex-wrap:wrap;align-items:center;gap:14px;}"), path);
    assert.ok(!html.includes(".next .btn-ghost+.btn-ghost{margin-top:14px;}"), path);
  }
});

// ---------------------------------------------------------------- M4

test("M4: the code hosts post dates the scanner label, in the twin and in the FAQPage JSON-LD", async () => {
  const md = await (await call("/blog/agent-readiness-code-hosts.md")).text();
  assert.ok(md.includes("labels API / Auth / MCP as of 2026-12-15"));
  assert.doesNotMatch(md, /web page now labels API \/ Auth \/ MCP/);
  const html = await (await call("/blog/agent-readiness-code-hosts")).text();
  const ld = html.split('<script type="application/ld+json">').map((s) => s.split("</script>")[0]).find((s) => s.includes('"FAQPage"'));
  assert.ok(ld, "FAQPage JSON-LD");
  assert.ok(ld!.includes("labels API / Auth / MCP as of 2026-12-15"));
  assert.doesNotMatch(ld!, /now labels/);
});

// ---------------------------------------------------------------- M7

test("M7.1: DELETE on the trailing-slash A2A send path answers 405 with the POST-only Allow list of the path without the slash", async () => {
  const plain = await call("/v1/message:send", { method: "DELETE" });
  const slash = await call("/v1/message:send/", { method: "DELETE" });
  assert.equal(plain.status, 405);
  assert.equal(slash.status, 405);
  assert.equal(plain.headers.get("allow"), "POST, OPTIONS");
  assert.equal(slash.headers.get("allow"), "POST, OPTIONS");
});

test("M7.2: the ACP preflight for complete and cancel names POST with and without a trailing slash", async () => {
  for (const tail of ["/complete", "/cancel", "/complete/", "/cancel/"]) {
    const res = await call("/api/acp/checkout_sessions/cs_test" + tail, { method: "OPTIONS", headers: { origin: "https://example.com", "access-control-request-method": "POST" } });
    assert.equal(res.status, 204, tail);
    assert.equal(res.headers.get("access-control-allow-methods"), "POST, OPTIONS", tail);
  }
  const session = await call("/api/acp/checkout_sessions/cs_test/", { method: "OPTIONS" });
  assert.equal(session.headers.get("access-control-allow-methods"), "GET, OPTIONS");
});

// ---------------------------------------------------------------- L7

test("L7: print gives borders a visible colour and hides the page foot, the forms, the copy buttons and the blog filter", async () => {
  const html = await (await call("/guides/llms-txt")).text();
  assert.ok(html.includes("border-color:#999!important"));
  // Tek-1022 W1 added the blog's clear button and a closed JSON report row to the hidden elements; Tek-1023 N1 and N2 added
  // the JSON status line, the report's show row and the fold marker. The notice's line about the form went with the form, and the
  // advice to open the JSON report before printing is for the screen.
  assert.ok(html.includes(".turva-nav,.tv-foot,.skip,.crumb,.pagefoot,.vform,.pform,.copy-btn,.bfilter,.bclear,details.popts:not([open]),#mpc-kept,#mpc-more,#mpc-json-status,.popts>summary,details.fold>summary::before{display:none!important;}"));
});

// ---------------------------------------------------------------- L8

async function webMcpTool(name: string, llmsTxt: string): Promise<{ description: string; execute: (a: unknown) => Promise<any> }> {
  const page = await (await call("/")).text();
  const start = page.indexOf("<script>\n(function(){\n try {\n var NL");
  assert.notEqual(start, -1, "the home page carries the WebMCP script");
  const body = page.slice(start + "<script>".length, page.indexOf("</script>", start));
  assert.doesNotMatch(body, /lastIndexOf\('\)'\)/, "the link target is read up to its first closing parenthesis");
  let tools: Array<{ name: string; description: string; execute: (a: unknown) => Promise<any> }> = [];
  const nav = { modelContext: { provideContext: (c: { tools: typeof tools }) => { tools = c.tools; } } };
  const fakeFetch = async () => new Response(llmsTxt, { status: 200, headers: { "content-type": "text/plain; charset=utf-8" } });
  new Function("navigator", "document", "location", "fetch", body)(nav, undefined, undefined, fakeFetch);
  const tool = tools.find((t) => t.name === name);
  assert.ok(tool, "tool " + name + " is registered");
  return tool!;
}

test("L8: search_content carries a path that get_page accepts, and a description with a later parenthesis does not change the target", async () => {
  const llms = [
    "# turva.dev", "", "## Guides",
    "- [Alpha guide](https://turva.dev/guides/alpha.md): Covers a topic (and a side note).",
    "- [Home page](https://turva.dev/index.md): The front page (start here).",
    "- [Site search](https://turva.dev/search): Search the site."
  ].join("\n");
  const search = await webMcpTool("search_content", llms);
  const alpha = (await search.execute({ query: "alpha" })).results[0];
  assert.deepEqual(alpha, { title: "Alpha guide", url: "https://turva.dev/guides/alpha", markdownUrl: "https://turva.dev/guides/alpha.md", path: "/guides/alpha" });
  const home = (await search.execute({ query: "home" })).results[0];
  assert.equal(home.path, "/");
  const found = (await search.execute({ query: "site search" })).results[0];
  assert.equal(found.path, "/search");
  const getPage = await webMcpTool("get_page", llms);
  for (const r of [alpha, home, found]) {
    const out = await getPage.execute({ path: r.path });
    assert.ok(!out.error || !/path must be/.test(out.error), r.path + " -> " + out.error);
  }
});

// ---------------------------------------------------------------- L10

test("L10: the validator JSON-LD describes the eight structural checks and the two v2 discovery checks", async () => {
  const html = await (await call("/llms-txt-validator")).text();
  assert.ok(html.includes("runs eight structural checks (HTTP status, content type, H1 title, blockquote summary, H2 link sections, links, size and no HTML) and two v2 discovery checks"));
  assert.doesNotMatch(html, /checks the structure: H1 title, blockquote summary, H2 link sections\./);
});

// ---------------------------------------------------------------- L12

test("L12a: the services skill carries the advisory response time and the no-limit terms of the services page", async () => {
  const skill = await (await call("/.well-known/agent-skills/services/SKILL.md")).text();
  const line = skill.split("\n").find((l) => l.startsWith("- **Advisory.**"));
  assert.ok(line);
  assert.ok(line!.includes("A first answer to questions within three working hours between 09:00 and 17:00 Finnish time on business days."));
  assert.ok(line!.includes("Reviews and questions have no monthly limit."));
});

test("L12b: the HTML 404 sentence has no serial comma, as the Markdown one", async () => {
  const html = await (await call("/nonexistent-zz1")).text();
  assert.ok(html.includes('<a href="/guides">guides</a> or the <a href="/blog">blog</a>.'));
  assert.doesNotMatch(html, /guides<\/a>, or the/);
  const md = await (await call("/nonexistent-zz1", { headers: { accept: "text/markdown" } })).text();
  assert.doesNotMatch(md, /guides, or the blog/);
});

test("L12c: the brief page template has the SVG favicon of the other templates and no empty company slot in its description", () => {
  const at = src.indexOf("function briefHtmlPage(");
  assert.ok(at > 0);
  const region = src.slice(at, src.indexOf("\nfunction ", at + 20));
  assert.ok(region.includes('<link rel="icon" type="image/svg+xml"'));
  assert.ok(region.includes('"Agent readiness brief" + (rec.yritys ? ", " + rec.yritys : "")'));
  assert.ok(region.includes('"Agent-readiness-briiffi" + (rec.yritys ? ", " + rec.yritys : "")'));
});

// ---------------------------------------------------------------- L15

test("L15 part 2: the Markdown 404 carries the CORS grant of the other Markdown answers", async () => {
  const res = await call("/nonexistent-zz1", { headers: { accept: "text/markdown" } });
  assert.equal(res.status, 404);
  assert.equal(res.headers.get("access-control-allow-origin"), "*");
  const twin = await call("/nonexistent-zz1.md");
  assert.equal(twin.status, 404);
  assert.equal(twin.headers.get("access-control-allow-origin"), "*");
});

test("L15 part 3a: a link label that holds an angle-bracket autolink does not produce a nested anchor", () => {
  const out = renderInline("[visit <https://turva.dev>](https://turva.dev)");
  assert.equal((out.match(/<a /g) || []).length, 1, out);
  assert.doesNotMatch(out, /<a [^>]*>[^<]*<a /);
  assert.ok(out.includes('<a href="https://turva.dev">https://turva.dev</a>'));
  // Controls: a plain label link and a lone autolink render as before.
  assert.equal(renderInline("[services](/services)"), '<a href="/services">services</a>');
  assert.equal(renderInline("<https://turva.dev/guides>"), '<a href="https://turva.dev/guides">https://turva.dev/guides</a>');
});

// ---------------------------------------------------------------- M2

test("M2: the x402 manifest, the advisory 402 challenge and openapi name the service Ongoing advisory, as the pages do", async () => {
  const manifest = await (await call("/.well-known/x402")).text();
  const challengeRes = await call("/api/agent/advisory");
  assert.equal(challengeRes.status, 402);
  const challenge = await challengeRes.text();
  const postRes = await call("/api/agent/advisory", { method: "POST", body: "{}" });
  assert.equal(postRes.status, 402);
  const postChallenge = await postRes.text();
  const openapi = await (await call("/openapi.json")).text();
  const spec = JSON.parse(openapi);
  const advisoryOps = JSON.stringify(spec.paths["/api/agent/advisory"]);
  const manifestEntry = JSON.stringify(
    (JSON.parse(manifest).accepts as Array<{ resource: string }>).find((a) => a.resource === "https://turva.dev/api/agent/advisory"),
  );
  for (const [name, text] of [
    ["x402 manifest entry", manifestEntry],
    ["GET 402 challenge", challenge],
    ["POST 402 challenge", postChallenge],
    ["openapi advisory operations", advisoryOps],
  ] as const) {
    assert.ok(text.includes("Ongoing advisory"), name);
    assert.doesNotMatch(text, /(Continuous|Monthly) advisory/i, name);
  }
  // No other part of the manifest or the openapi document uses the old names either.
  assert.doesNotMatch(manifest, /(Continuous|Monthly) advisory/i);
  assert.doesNotMatch(openapi, /(Continuous|Monthly) advisory/i);
  // The ACP catalogue, which is not served as one document, is read from the source.
  const acp = src.slice(src.indexOf("const ACP_SERVICES"), src.indexOf("function buildAcpCheckoutSession"));
  assert.ok(acp.includes('name: "Ongoing advisory"'));
  assert.doesNotMatch(acp, /(Continuous|Monthly) advisory/i);
});

// ---------------------------------------------------------------- Erik's decisions of 2026-12-15 (site 3.303.0)

test("M5: ai.txt, the api-catalog and the /api/v1 index name poppy.json and the site search, and the Link headers carry poppy", async () => {
  const ai = await (await call("/.well-known/ai.txt")).text();
  assert.match(ai, /^Poppy: https:\/\/turva\.dev\/\.well-known\/poppy\.json$/m);
  assert.match(ai, /^Search: https:\/\/turva\.dev\/\.well-known\/search\?q=agent-readiness$/m);
  const catalog = JSON.parse(await (await call("/.well-known/api-catalog")).text());
  const hrefs = Object.values(catalog.linkset[0]).flatMap((v) => (Array.isArray(v) ? (v as { href?: string }[]).map((l) => l.href) : []));
  assert.ok(hrefs.includes("https://turva.dev/.well-known/poppy.json"));
  assert.ok(hrefs.includes("https://turva.dev/.well-known/search?q=agent-readiness"));
  const index = JSON.parse(await (await call("/api/v1")).text());
  assert.equal(index.endpoints.poppy, "https://turva.dev/.well-known/poppy.json");
  assert.equal(index.endpoints.search, "https://turva.dev/.well-known/search?q=agent-readiness");
  // Every address the three files now name answers (the search one with its query, so with 200).
  for (const u of ["/.well-known/poppy.json", "/.well-known/search?q=agent-readiness"]) assert.equal((await call(u)).status, 200, u);
  const link = (await call("/openapi.json")).headers.get("link") || "";
  assert.ok(link.includes('</.well-known/poppy.json>; rel="poppy"; type="application/json"'), link);
  // The signed surfaces and the signature key directory are left out on purpose (Tek-910 point 4).
  for (const text of [ai, JSON.stringify(catalog), JSON.stringify(index), link]) assert.ok(!text.includes("http-message-signatures-directory"));
  const llms = await (await call("/llms.txt")).text();
  assert.ok(!llms.includes("poppy.json"));
});

test("L11: security.txt prefers English and Finnish and keeps its other lines", async () => {
  const text = await (await call("/.well-known/security.txt")).text();
  assert.match(text, /^Preferred-Languages: en, fi$/m);
  assert.match(text, /^Contact: mailto:/m);
  assert.match(text, /^Expires: 2027-05-28T00:00:00\.000Z$/m);
  assert.match(text, /^Encryption: https:\/\/turva\.dev\/pgp-key\.asc$/m);
  assert.doesNotMatch(text, /pgp-key-v6/);
});

test("L15 part 1: an Accept tie of JSON and Markdown on the validator with a url parameter answers JSON, and without one still answers Markdown", async () => {
  const tie = { accept: "application/json, text/markdown" };
  const withUrl = await call("/llms-txt-validator?url=localhost", { headers: tie });
  assert.match(withUrl.headers.get("content-type") || "", /^application\/json/);
  assert.equal(withUrl.headers.get("access-control-allow-origin"), "*");
  assert.equal(typeof JSON.parse(await withUrl.text()), "object");
  const reversed = await call("/llms-txt-validator?url=localhost", { headers: { accept: "text/markdown, application/json" } });
  assert.match(reversed.headers.get("content-type") || "", /^application\/json/);
  // A higher q-value for Markdown still wins, and a request without the parameter keeps its answer.
  const md = await call("/llms-txt-validator?url=localhost", { headers: { accept: "application/json;q=0.5, text/markdown" } });
  assert.match(md.headers.get("content-type") || "", /^text\/markdown/);
  const bare = await call("/llms-txt-validator", { headers: tie });
  assert.match(bare.headers.get("content-type") || "", /^text\/markdown/);
  const empty = await call("/llms-txt-validator?url=", { headers: tie });
  assert.match(empty.headers.get("content-type") || "", /^text\/markdown/);
  // The home page breaks the same tie the same way.
  const home = await call("/", { headers: tie });
  assert.match(home.headers.get("content-type") || "", /^application\/json/);
});

test("L15 part 3b: a rejected link target leaves its label escaped once, and no markup gets through", () => {
  assert.equal(renderInline("[<a&b>](ftp://x)"), "&lt;a&amp;b&gt;");
  assert.equal(renderInline("[a &amp; b](ftp://x)"), "a &amp;amp; b");
  assert.equal(renderInline("[a & b](ftp://x)"), "a &amp; b");
  const script = renderInline("[<script>alert(1)</script>](javascript:x)");
  assert.equal(script, "&lt;script&gt;alert(1)&lt;/script&gt;");
  assert.ok(!/<script/i.test(script));
  const attr = renderInline('["onmouseover="x](ftp://x)');
  assert.ok(!attr.includes('"'), attr);
  assert.ok(!/<[a-z]/i.test(renderInline("[<img src=x onerror=alert(1)>](//evil.example)")));
  // Controls: an accepted link keeps its label and href as before.
  assert.equal(renderInline("[a & b](https://turva.dev/x?a=1&b=2)"), '<a href="https://turva.dev/x?a=1&amp;b=2">a &amp; b</a>');
});

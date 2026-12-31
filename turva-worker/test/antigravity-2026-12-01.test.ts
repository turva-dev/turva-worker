import { test } from "node:test";
import assert from "node:assert/strict";

import worker, { markdownToHtml } from "../src/worker.ts";
import { validatorEnv } from "../test-support/validator-env.ts";

// Corrections after the outside site audit of 2026-12-01 (K1 to K11 and P2). Offline, against the
// module itself, like routes.test.ts. Each test anchors to the condition the correction states and not
// to one sentence, so a reworded line that keeps the condition passes and a line that drops it fails.
const env = validatorEnv();
const get = (path: string, headers: Record<string, string> = {}) =>
  worker.fetch(new Request("https://turva.dev" + path, { headers }), env);
const text = async (path: string, headers: Record<string, string> = {}) => (await get(path, headers)).text();
const squash = (s: string) => s.replace(/\s+/g, " ");
// The bodies of the bare <script> elements of a page, read with index scans. A regular expression over the tags is
// what CodeQL js/bad-tag-filter reads as an HTML filter (code scanning alert 28), and the Worker writes these elements
// itself as exactly <script> and </script>, so the scan reads that form and nothing looser.
const inlineScripts = (html: string): string[] => {
  const out: string[] = [];
  for (let at = html.indexOf("<script>"); at >= 0; ) {
    const start = at + "<script>".length;
    const end = html.indexOf("</script>", start);
    if (end < 0) break;
    out.push(html.slice(start, end));
    at = html.indexOf("<script>", end + "</script>".length);
  }
  return out;
};

// K1: the reply-time promise in the machine-readable answers names the two channels it holds for and
// says that LinkedIn has no set reply time, like llms.txt and the HTML contact sections do.
const engagementHoldsLimit = (engagement: string): boolean =>
  /by email or Signal/.test(engagement) && /LinkedIn has no set reply time/.test(engagement);

test("K1: the predicate rejects the pre-fix engagement text and accepts the fixed one", () => {
  assert.equal(engagementHoldsLimit("Async only. No calls, no calendar links. Reply within one business day. Fixed scope written before payment."), false);
  assert.equal(engagementHoldsLimit("Async only. No calls, no calendar links. First reply within one business day by email or Signal. LinkedIn has no set reply time. Fixed scope written before payment."), true);
});

test("K1: GET / as JSON and the A2A skills that read the same field carry the channel limit", async () => {
  const home = await (await get("/", { Accept: "application/json" })).json() as { engagement: string };
  assert.ok(engagementHoldsLimit(home.engagement), "GET / JSON engagement: " + home.engagement);
  const send = (skillId: string) => worker.fetch(new Request("https://turva.dev/v1/message:send", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ message: { role: "user", parts: [], messageId: "k1", metadata: { skillId } } })
  }), env, {} as ExecutionContext);
  for (const id of ["contact-info", "services"]) {
    const body = await (await send(id)).json() as { message: { parts: { data: { engagement: string } }[] } };
    assert.ok(engagementHoldsLimit(body.message.parts[0]!.data.engagement), id + " engagement");
  }
});

// K3: every statement of the six-year retention names its start, as /legal does.
test("K3: /auth.md, /services and /legal state the six years from the end of the financial year's year", async () => {
  const start = "from the end of the year in which the financial year ended";
  for (const path of ["/auth.md", "/services", "/legal"]) {
    const body = squash(await text(path, path === "/auth.md" ? {} : { Accept: "text/markdown" }));
    const hits = [...body.matchAll(/six years/g)];
    assert.ok(hits.length >= 1, path + " names the retention period");
    for (const h of hits) assert.ok(body.slice(h.index!, h.index! + 120).includes(start), path + ": every 'six years' carries its start: " + body.slice(h.index!, h.index! + 120));
  }
});

// K4: the inline script reopens a fold when a contents link is clicked again with the hash unchanged, and the
// CSP hash covers the script as served.
test("K4: the inline script handles a click on a same-page link, and the CSP hash covers it", async () => {
  for (const path of ["/", "/legal", "/services"]) {
    const res = await get(path);
    const html = await res.text();
    const scripts = inlineScripts(html);
    const script = scripts.find((s) => s.includes("openTarget"));
    assert.ok(script, path + " carries the fold script");
    assert.match(script!, /addEventListener\('click'/, path + ": a click handler, not only hashchange");
    // Tek-1009 K18 (2026-12-14): the handler reads every link with a fragment and keeps those that point at this page.
    assert.ok(script!.includes("a[href*=\"#\"]") && script!.includes("details.fold"), path + ": the handler follows in-page links to a fold");
    // WebCrypto, not createHash: CodeQL's crypto model reads createHash over served bytes as a password hash (code
    // scanning alert 27; mds/gotchas.md 2026-10-03 (jatko 1)).
    const hash = Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(script!))).toString("base64");
    const csp = res.headers.get("content-security-policy") || "";
    assert.ok(csp.includes("'sha256-" + hash + "'"), path + ": the CSP script-src carries the served script's hash " + hash);
  }
});

// K5: the skip link leads to main, which takes the focus without a ring. Until 3.319.6 main had tabindex="-1" for that all the time, and then a
// press on plain text gave it the focus too, after which the next Tab in Chromium began again at the top of the page. The page script gives
// main the attribute only when the visitor goes there, as with the skip link (round 39 K1, the tests at the end of
// antigravity-mwg-2026-12-14.test.ts).
test("K5: no main element is served with a tabindex, and the focus ring is off for it", async () => {
  for (const path of ["/", "/services", "/contact", "/legal", "/company", "/blog", "/guides", "/guides/llms-txt", "/blog/four-more-outside-reads-of-my-tla-plus-models", "/tools", "/llms-txt-validator", "/markdown-parity-check", "/badge", "/samples/audit-report", "/agent-readiness-audit", "/no-such-page-k5"]) {
    const html = await text(path);
    const mains = html.match(/<main\b[^>]*>/g) || [];
    assert.ok(mains.length >= 1, path + " has a main");
    for (const m of mains) assert.match(m, /^<main id="main"(?: class="has-next")?>$/, path + ": " + m);
    assert.ok(html.includes("main:focus{outline:none}"), path + " removes the outline of a focused main");
  }
});

// K6: a rejected address marks the field invalid and reads as an address error; every ?url= answer is noindex.
test("K6: the validator marks a port or a non-public address invalid, with the address wording", async () => {
  for (const addr of ["example.com:8080", "localhost"]) {
    const res = await get("/llms-txt-validator?url=" + encodeURIComponent(addr));
    const html = await res.text();
    assert.match(html, /<input[^>]*id="vurl"[^>]*aria-invalid="true"/, addr + ": aria-invalid on the field");
    assert.match(html, /<p class="verr" id="vurl-err">That (?:does not look like|address names a port)/, addr + ": the address's own message, with no generic prefix");
    assert.equal(res.headers.get("x-robots-tag"), "noindex", addr + ": noindex on the HTML answer");
    const json = await get("/llms-txt-validator?url=" + encodeURIComponent(addr), { Accept: "application/json" });
    assert.equal(json.headers.get("x-robots-tag"), "noindex", addr + ": noindex on the JSON answer");
  }
  const bare = await get("/llms-txt-validator");
  assert.equal(bare.headers.get("x-robots-tag"), null, "the form page without ?url= stays indexable");
});

// K7: a table scroll box is named, and only a named box is a region. Code blocks keep their bare tabindex.
test("K7: div.tbl takes its name from the heading above it, else from its first column header", () => {
  const withHeading = markdownToHtml("## Findings\n\n| Check | Result |\n| --- | --- |\n| a | b |\n");
  assert.match(withHeading, /<div class="tbl" tabindex="0" role="region" aria-label="Findings">/);
  const noHeading = markdownToHtml("| Check | Result |\n| --- | --- |\n| a | b |\n");
  assert.match(noHeading, /<div class="tbl" tabindex="0" role="region" aria-label="Check">/);
  const empty = markdownToHtml("|  |  |\n| --- | --- |\n| a | b |\n");
  assert.match(empty, /<div class="tbl" tabindex="0">/, "no name, no role");
  assert.ok(!/role="region"/.test(empty), "no region without a name");
  assert.match(markdownToHtml("    code\n"), /<pre><code>/, "code blocks are not touched");
});

test("K7: every div.tbl on the served pages is a named region", async () => {
  let seen = 0;
  for (const path of ["/services", "/samples/audit-report", "/legal", "/guides/choosing-an-agent-readiness-audit", "/agent-readiness-audit"]) {
    const html = await text(path);
    for (const m of html.matchAll(/<div class="tbl"[^>]*>/g)) {
      seen++;
      assert.match(m[0], /role="region" aria-label="[^"]+"/, path + ": " + m[0]);
    }
    for (const m of html.matchAll(/<pre\b[^>]*>/g)) assert.ok(!/role=/.test(m[0]), path + ": a pre carries no role: " + m[0]);
  }
  assert.ok(seen >= 3, "the served pages hold tables (" + seen + ")");
});

// K8: the guide links the sample report's F1. 2026-12-12 (K7): it links the heading slug the Markdown twin has, because the short anchor
// #f1 exists only in the HTML (an alias span) and a reader of the twin could not follow it; the alias stays for old inbound links.
test("K8: the json-ld guide links /samples/audit-report#f1", async () => {
  const html = await text("/guides/json-ld-structured-data");
  assert.ok(html.includes('href="/samples/audit-report#f1-product-prices-and-availability-disagree-across-the-page-structured-data-and-api"'), "F1 heading slug");
  assert.ok(!html.includes("#f1-every-product-publishes"), "the long slug is gone from the guide");
  assert.ok((await text("/samples/audit-report")).includes('id="f1"'), "the short F1 alias still resolves on the sample");
});

// K9: llms.txt lists contact.md once.
test("K9: llms.txt names contact.md exactly once, in the Services block where the site order puts it", async () => {
  const body = await text("/llms.txt");
  assert.equal(body.split("(https://turva.dev/contact.md)").length - 1, 1);
  assert.ok(body.includes("- [Contact](https://turva.dev/contact.md)"));
  assert.ok(!body.includes("[Contact page]"), "the Contact section carries values, not a second link");
});

// K10: the two pages that are edited get a monthly frequency; the feed date follows the newest edit (the feed
// itself is measured in routes.test.ts, "K24 W2-2").
test("K10: /legal and /auth.md are monthly in the sitemap", async () => {
  const xml = await text("/sitemap.xml");
  for (const path of ["/legal", "/auth.md"]) {
    const m = xml.match(new RegExp("<loc>https://turva\\.dev" + path.replace(".", "\\.") + "</loc><lastmod>[^<]*</lastmod><changefreq>([a-z]+)</changefreq>"));
    assert.ok(m, path + " is in the sitemap");
    assert.equal(m![1], "monthly", path);
  }
});

// K11: the publisher node of a guide carries the same sameAs list as the business node of the home page. Until 3.322.4 the
// hosted validator also said isBasedOn its npm package, but the package follows the hosted validator and not the other way round (Tek-1120).
const ldBlocks = (html: string): any[] =>
  [...html.matchAll(/<script type="application\/ld\+json">\s*([\s\S]*?)\s*<\/script>/g)].map((m) => JSON.parse(m[1]!));

test("K11: guide publisher.sameAs equals the home business sameAs; the validator JSON-LD has no isBasedOn", async () => {
  const home = ldBlocks(await text("/")).flatMap((b) => (Array.isArray(b["@graph"]) ? b["@graph"] : [b]));
  const business = home.find((n: any) => n["@id"] === "https://turva.dev/#business");
  assert.ok(business && Array.isArray(business.sameAs) && business.sameAs.length >= 3, "home business sameAs");
  for (const path of ["/guides/llms-txt", "/blog/four-more-outside-reads-of-my-tla-plus-models"]) {
    const page = ldBlocks(await text(path)).find((b: any) => b.publisher);
    assert.ok(page, path + " has a publisher node");
    assert.deepEqual(page.publisher.sameAs, business.sameAs, path);
  }
  const app = ldBlocks(await text("/llms-txt-validator")).find((b: any) => b["@type"] === "WebApplication");
  assert.ok(app, "the validator page describes the application");
  assert.ok(!("isBasedOn" in app), "the hosted validator is the original");
});

// P2: the default border of the outline controls is rgba(255,255,255,0.38), 3.56:1 on the page background.
test("P2: no outline control keeps the 0.24 default border", async () => {
  const controls = /(?:\.btn-ghost|\.nv-mobile summary|\.bkind|\.bclear|\.copy-btn)\{[^}]*\}/g;
  let seen = 0;
  for (const path of ["/", "/services", "/blog", "/guides/llms-txt", "/llms-txt-validator", "/markdown-parity-check"]) {
    const html = await text(path);
    for (const rule of html.match(controls) || []) {
      seen++;
      assert.ok(!rule.includes("rgba(255,255,255,0.24)"), path + ": " + rule.slice(0, 120));
    }
  }
  assert.ok(seen >= 6, "the controls were read (" + seen + ")");
});

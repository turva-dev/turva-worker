import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import worker from "../src/worker.ts";
import { redactReport } from "markdown-parity-check";
import { visit } from "../test-support/browser.ts";

// Tek-1022: fixes from the second Antigravity re-read of 2026-12-17 (findings W1 to W5, site 3.308.1 to 3.308.2). Offline,
// against the module itself. Where a fix changes a stylesheet, the test reads the CSS the page serves and the markup it
// serves, not the source text alone (mds/gotchas.md 2026-12-17 (jatko 1)).
const SRC = readFileSync(new URL("../src/worker.ts", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const limiter = () => ({ async limit() { return { success: true }; } });
const get = (path: string, accept = "text/html", env: object = {}) => worker.fetch(new Request("https://turva.dev" + path, { headers: { accept } }), env as never, {} as never);
const html = async (p: string, env: object = {}) => (await get(p, "text/html", env)).text();
const cssOf = (page: string) => (page.match(/<style>([\s\S]*?)<\/style>/) || ["", ""])[1]!;
// Removes every match of a pattern until none is left, so a removal cannot join two halves into a new match (Tek-1035, CodeQL
// alerts 35 and 36). The end tags are matched in any case and with attributes or spaces before ">".
const removeAll = (s: string, re: RegExp) => { for (let prev = ""; prev !== s;) { prev = s; s = s.replace(re, ""); } return s; };
const bodyOf = (page: string) => removeAll(removeAll(page, /<style\b[^>]*>[\s\S]*?<\/style\b[^>]*>/gi), /<script\b[^>]*>[\s\S]*?<\/script\b[^>]*>/gi);
// The rules of a stylesheet that are written as selector{body}, one per line start or after a closing brace.
function rulesOf(css: string): { sel: string; body: string }[] {
  const out: { sel: string; body: string }[] = [];
  for (const m of css.matchAll(/(?<=^|[}\n])([^{}@\n][^{}]*)\{([^{}]*)\}/g)) out.push({ sel: m[1]!.trim(), body: m[2]! });
  return out;
}
// The inside of the first `@media print{...}` block, by brace matching.
function printBlock(css: string): string {
  const at = css.indexOf("@media print{");
  assert.ok(at >= 0, "the page serves a print stylesheet");
  let depth = 0;
  for (let i = at + "@media print".length; i < css.length; i++) {
    if (css[i] === "{") depth++;
    else if (css[i] === "}" && --depth === 0) return css.slice(at + "@media print{".length, i);
  }
  throw new Error("unclosed print block");
}
// Every style element of a page, in order, so a template that adds a sheet of its own (the brief's BRIEF_CSS) is read too.
const cssAll = (page: string) => [...page.matchAll(/<style>([\s\S]*?)<\/style>/g)].map((m) => m[1]!).join("\n");
// A served brief page, the fifth HTML template, rendered from a stub BRIEFIT record (Tek-1024 Q4).
const BRIEF_PATH = "/brief/testbrief-mengto-q4";
const briefEnv = { BRIEFIT: { get: async (k: string) => (k === "testbrief-mengto-q4" ? { json: { a: 1 }, otsikko: "t", kieli: "en", md: "# Brief\n\nHello.\n\n```\ncode\n```" } : null) } };
const envFor = (p: string) => (p === BRIEF_PATH ? briefEnv : {});
const CARD_MARK = ".cta{display:flex;flex-wrap:wrap;gap:14px;margin:1.4rem 0 .6rem;}";
async function sitemapPaths() {
  const sm = await (await get("/sitemap.xml")).text();
  return [...sm.matchAll(/<loc>https:\/\/turva\.dev([^<]*)<\/loc>/g)].map((m) => m[1] || "/");
}

// What the remote comparison service answers for each kind of finished or failed check. parityReportShape accepts every one.
const fetchedSource = (u: string) => ({ kind: "url", url: u, status: 200, contentType: "text/html", bytes: 1200, redirects: 0 });
function remoteReport(kind: "pass" | "fail-delivery" | "error-after-html") {
  const base = {
    schemaVersion: 1, toolVersion: "0.2.67", mode: "url",
    sources: { html: fetchedSource("https://example.com/page"), markdown: fetchedSource("https://example.com/page") },
    limitations: ["Limit sentence one."],
  };
  if (kind === "pass") {
    return { ...base, extraction: { html: { strategy: "main", confidence: "high", blockCount: 3, notes: [] }, markdown: { blockCount: 3, notes: [] } },
      summary: { result: "pass", strict: false, errors: 0, warnings: 0, infos: 0, coverage: { htmlMatched: 3, htmlBlocks: 3, markdownMatched: 3, markdownBlocks: 3 }, exitCode: 0 }, findings: [] };
  }
  if (kind === "fail-delivery") {
    return { ...base, extraction: null,
      summary: { result: "fail", strict: false, errors: 1, warnings: 0, infos: 0, coverage: null, exitCode: 1 },
      findings: [{ code: "DELIVERY_MARKDOWN_IS_HTML", severity: "error", direction: "markdown_only", message: "The Markdown request returned HTML." }] };
  }
  return { ...base, extraction: null,
    summary: { result: "error", error: "The Markdown request failed: network error.", strict: false, errors: 0, warnings: 0, infos: 0, coverage: null, exitCode: 2 }, findings: [] };
}
const remoteEnv = (answer: () => Promise<Response>) => ({ PARITY_LIMITER: limiter(), PARITY_REMOTE_FETCH: "on", PARITY: { fetch: answer } });
const post = (fields: Record<string, string>, accept: string, env: object) => worker.fetch(new Request("https://turva.dev/markdown-parity-check", {
  method: "POST",
  headers: { accept, "content-type": "application/x-www-form-urlencoded", "cf-connecting-ip": "203.0.113.9" },
  body: new URLSearchParams(fields).toString()
}), env as never, {} as never);
const EXAMPLE = { url: "https://example.com/page" };

// ---- W1: print stylesheet ----
test("Tek-1022 W1: an opened JSON report prints in full, a closed one and the blog's clear button stay off paper", async () => {
  const result = await (await post({ url: "https://turva.dev/tools" }, "text/html", { PARITY_LIMITER: limiter() })).text();
  const css = cssOf(result);
  // The screen rule that bounds the report is on the page, so the print rule has something to override.
  assert.ok(rulesOf(css).some((r) => r.sel === ".answer pre" && /max-height:28rem/.test(r.body)), "the report's screen height limit");
  const print = printBlock(css);
  const pre = rulesOf(print).find((r) => r.sel === "pre");
  assert.ok(pre, "print rule for pre");
  assert.match(pre!.body, /overflow:visible!important/);
  assert.match(pre!.body, /max-height:none!important/, "the height limit is lifted on paper too");
  const hidden = rulesOf(print).find((r) => /display:none!important/.test(r.body) && r.sel.includes(".turva-nav"));
  assert.ok(hidden, "print hide rule");
  const sels = hidden!.sel.split(",");
  assert.ok(sels.includes("details.popts:not([open])"), "a closed JSON report row is not printed");
  assert.ok(sels.includes(".bclear"), "the clear button is not printed");
  // Both elements exist in the markup the rules are written for.
  assert.ok(result.includes('<details class="popts"><summary>Show the JSON report</summary>'), "the closed JSON report row");
  const blog = await html("/blog");
  assert.ok(blog.includes('class="bclear"'), "the blog page carries the clear button");
  assert.ok(printBlock(cssOf(blog)).includes(".bclear"), "the blog page's print stylesheet hides it");
  // The same print block is served on every page.
  assert.ok(printBlock(cssOf(await html("/"))).includes("details.popts:not([open])"));
});

// ---- W2: the home page offers section ----
test("Tek-1022 W2: the home offers section is styled as .sec.offers, so .sec no longer overrides its padding and rule", async () => {
  const home = await html("/");
  assert.equal((home.match(/<section class="sec offers"/g) || []).length, 1, "one offers section, with both classes");
  const css = cssOf(home);
  const hits = rulesOf(css).filter((r) => r.sel.split(",").some((s) => s === ".offers" || s === ".sec.offers"));
  assert.deepEqual(hits.map((r) => r.sel), [".sec.offers"], "one rule for the section, at the specificity that beats .sec");
  assert.match(hits[0]!.body, /padding:2\.2rem clamp\(24px,5vw,72px\) 2rem;border-top:0;/);
  assert.ok(!/(^|\n)\.offers\{/.test(css), "no bare .offers rule is left behind .sec");
  assert.ok(!/(^|[}\n])\.sec\.offers\{padding-left/.test(css), "the side-padding rule it made redundant is gone");
});

// ---- W3: dead and redundant CSS ----
test("Tek-1022 W3: every card page and the home page keep what the removed rules did", async () => {
  const paths = await sitemapPaths();
  let cards = 0;
  for (const p of paths) {
    const page = await html(p);
    const css = cssOf(page);
    if (!css.includes(CARD_MARK)) continue;
    cards++;
    const body = bodyOf(page);
    // The rules that went are dead on every page that carried them.
    assert.ok(!/class="[^"]*\beyebrow\b/.test(body), p + ": a card page renders no eyebrow, so it needs no .eyebrow rule");
    assert.ok(!/class="hint"/.test(body), p + ": no .hint paragraph");
    assert.ok(!/<(?:a|span) class="v"[^>]*>/.test(body.replace(/<li class="kv">[\s\S]*?<\/li>/g, "")), p + ": .v only inside a .kv row");
    for (const gone of [".eyebrow{", ".sigqr-txt .hint", "\na.v,", ".vform input:focus-visible,.popts>summary", ".faq p{font-size:1rem;line-height:1.6;}", "\na:focus-visible,button:focus-visible,summary"]) {
      assert.ok(!css.includes(gone), p + ": still serves " + JSON.stringify(gone));
    }
    // The rules that cover them are served once each.
    const count = (s: string) => css.split(s).length - 1;
    assert.equal(count("\na:focus-visible,button:focus-visible{outline:2px solid #5DF18F;outline-offset:2px;}"), 1, p + ": the footer sheet's anchor and button outline");
    assert.equal(count("\nsummary:focus-visible,input:focus-visible{outline:2px solid #5DF18F;outline-offset:2px;}"), 1, p + ": the summary and input outline");
    assert.equal(count("pre:focus-visible{outline:2px solid #5DF18F;outline-offset:2px;}"), 1, p + ": the pre outline");
    assert.equal(count("\n.faq p{color:#C9D1CE;margin:0 0 .2rem;font-size:1rem;}"), 1, p + ": the FAQ answer rule");
    assert.ok(css.includes("\n.sec p{color:#C9D1CE;font-size:1.0625rem;line-height:1.6;"), p + ": a .sec paragraph keeps line-height 1.6");
    // Tek-1023: the colour and the underline are one rule since the two-line split was merged.
    assert.ok(css.includes("\n.kv a.v{color:#5DF18F;text-decoration:underline;"), p + ": the link colour of a .kv row");
    // Every FAQ block on a card page is the first thing in a .sec section, where .sec p already gives its answers line-height 1.6.
    const faqs = (page.match(/<div class="faq">/g) || []).length;
    const inSec = (page.match(/<section class="sec"[^>]*><h2[^>]*>[^<]*<\/h2><div class="faq">/g) || []).length;
    assert.equal(inSec, faqs, p + ": every FAQ block is the first thing in its .sec section");
    // No other rule sets an outline on a summary, an input or a pre, so the generic rules decide as the removed ones did.
    const outlineSel = rulesOf(css).filter((r) => /outline/.test(r.body) && !/outline:none/.test(r.body) && /(?:^|[\s>,])(?:summary|input|pre)(?::|$)/.test(r.sel)).map((r) => r.sel);
    // The navigation's own mobile summary rule is for an element the removed .popts rule never matched.
    assert.deepEqual(outlineSel.filter((s) => !/^(?:\.sec details\.fold>summary:focus-visible|\.turva-nav \.nv-mobile summary:focus-visible|summary:focus-visible,input:focus-visible|pre:focus-visible)$/.test(s)), [], p + ": no more specific outline rule for summary, input or pre");
  }
  assert.ok(cards >= 11, "card pages found: " + cards);
  const home = await html("/");
  assert.ok(!/<strong[\s>]/.test(bodyOf(home)), "the home page renders no <strong>");
  assert.ok(!/(^|\n)strong\{/.test(cssOf(home)), "so it carries no strong rule");
  assert.ok(/\n\.eyebrow\{/.test(cssOf(home)) && home.includes('<p class="eyebrow">'), "the home page keeps its own eyebrow rule, which it uses");
});

test("Tek-1022 W3: the contact page's Signal text is one plain paragraph", async () => {
  const contact = await html("/contact");
  const txt = contact.match(/<div class="sigqr-txt">([\s\S]*?)<\/div>/);
  assert.ok(txt, "the Signal text block");
  assert.equal((txt![1]!.match(/<p[ >]/g) || []).length, 1, "the twin has one sentence beside the QR line");
  assert.ok(!txt![1]!.includes("class="), "and it carries no class");
  assert.ok(!SRC.includes("The two sentences are the two"), "the stale comment is corrected");
  assert.ok(!SRC.includes('class="hint"'), "the source no longer builds a hint class");
});

// ---- W4: validator and parity answers ----
test("Tek-1022 W4.1: the validator's JSON answer is noindex wherever the HTML answer is", async () => {
  const limited = { VALIDATOR_LIMITER: limiter(), VALIDATOR_HOST_LIMITER: limiter() };
  // example.com is asked without limiters, so the check answers 503 before any fetch leaves the test.
  const cases: [string, object][] = [["", {}], ["?url=", {}], ["?url=%20", {}], ["?url=%20%20", {}], ["?url=example.com", {}], ["?url=not_a_domain", limited]];
  for (const [q, env] of cases) {
    const h = await get("/llms-txt-validator" + q, "text/html", env);
    await h.arrayBuffer();
    const j = await get("/llms-txt-validator" + q, "application/json", env);
    await j.arrayBuffer();
    assert.equal(j.headers.get("x-robots-tag"), h.headers.get("x-robots-tag"), "x-robots-tag of " + JSON.stringify(q));
  }
  const blank = await get("/llms-txt-validator?url=%20", "application/json");
  assert.equal(blank.status, 400);
  assert.equal(blank.headers.get("cache-control"), "no-store");
  assert.equal(blank.headers.get("x-robots-tag"), "noindex", "a blank address is not indexed");
  const bare = await get("/llms-txt-validator", "application/json");
  assert.equal(bare.headers.get("x-robots-tag"), null, "the plain request is unchanged, as the plain page is");
});

test("Tek-1022 W4.2: the OpenAPI text gives the validator's Retry-After", async () => {
  const spec = JSON.parse(await (await get("/openapi.json", "application/json")).text());
  const d = spec.paths["/llms-txt-validator"].get.responses["503"].description as string;
  assert.ok(d.endsWith("Retry-After is 60 seconds"), d);
  const down = await get("/llms-txt-validator?url=example.com", "application/json");
  assert.equal(down.status, 503);
  assert.equal(down.headers.get("retry-after"), "60", "and the answer sends it");
});

test("Tek-1022 W4.3: a failed remote check asks for a retry after 60 seconds, in the page and in the JSON", async () => {
  const failures: [string, () => Promise<Response>][] = [
    ["the service throws", async () => { throw new Error("down"); }],
    ["the service answers 500", async () => new Response("no", { status: 500 })],
    ["the service sends an unreadable report", async () => new Response(JSON.stringify({ status: 200, report: { summary: { result: "pass" } } }))],
  ];
  for (const [label, answer] of failures) {
    for (const accept of ["text/html", "application/json"]) {
      const res = await post(EXAMPLE, accept, remoteEnv(answer));
      assert.equal(res.status, 503, label + " " + accept);
      assert.equal(res.headers.get("retry-after"), "60", label + " " + accept + ": Retry-After");
      await res.arrayBuffer();
    }
  }
  // Answers that are not a 503 keep no Retry-After: the disabled remote transport, a field error, a finished remote check.
  const off = await post(EXAMPLE, "text/html", { PARITY_LIMITER: limiter() });
  assert.equal(off.status, 403);
  assert.equal(off.headers.get("retry-after"), null);
  await off.arrayBuffer();
  const field = await post({ url: "" }, "application/json", remoteEnv(async () => new Response("")));
  assert.ok(field.status >= 400 && field.status < 500, "a field error is a 4xx: " + field.status);
  assert.equal(field.headers.get("retry-after"), null);
  await field.arrayBuffer();
  const done = await post(EXAMPLE, "text/html", remoteEnv(async () => new Response(JSON.stringify({ status: 200, report: remoteReport("pass") }))));
  assert.equal(done.status, 200);
  assert.equal(done.headers.get("retry-after"), null);
  await done.arrayBuffer();
  // The busy answer keeps its own 10 seconds (Tek-1009 K14).
  assert.match(SRC, /parityActive >= PARITY_MAX_CONCURRENT\) return answer\(503, [^\n]*, 10\);/);
});

test("Tek-1022 W4.4: an error after the HTML page was fetched shows no limits and no JSON report, a finished check does", async () => {
  const run = async (kind: "pass" | "fail-delivery" | "error-after-html", status: number) => {
    const res = await post(EXAMPLE, "text/html", remoteEnv(async () => new Response(JSON.stringify({ status, report: remoteReport(kind) }))));
    assert.equal(res.status, status);
    return res.text();
  };
  const err = await run("error-after-html", 502);
  assert.ok(err.includes("The Markdown request failed: network error."), "the error is shown");
  assert.ok(err.includes("HTML: https://example.com/page, HTTP 200"), "the HTML source line shows that the page was fetched");
  assert.ok(!err.includes("<h3>Limits of this result</h3>"), "no limits for a comparison that never ran");
  assert.ok(!err.includes("<h3>JSON report</h3>"), "no JSON report for it either");
  // A completed check keeps both: one that compared, and one that stopped at the Markdown delivery (its report has no
  // extraction either, so the absence of an extraction is not the condition).
  const pass = await run("pass", 200);
  assert.ok(pass.includes("<h3>Limits of this result</h3>") && pass.includes("<h3>JSON report</h3>"), "a finished comparison");
  const failed = await run("fail-delivery", 200);
  assert.ok(failed.includes("Nothing was compared: the Markdown delivery failed."), "the delivery failure is reported as a result");
  assert.ok(failed.includes("<h3>Limits of this result</h3>") && failed.includes("<h3>JSON report</h3>"), "a delivery failure keeps its limits and report");
  assert.ok(err.includes('id="tool-notice"') && !err.includes('id="result"'), "the error is the notice under the heading, not a result");
  assert.ok(failed.includes('id="result"') && !failed.includes('id="tool-notice"'), "and the delivery failure is a result, not a notice");
  // The JSON answer to the same error still carries the whole report.
  const json = await post(EXAMPLE, "application/json", remoteEnv(async () => new Response(JSON.stringify({ status: 502, report: remoteReport("error-after-html") }))));
  assert.equal((JSON.parse(await json.text()) as { summary: { result: string } }).summary.result, "error");
});

// ---- W5: comments, the legal contents list, the audit page ----
test("Tek-1022 W5: the corrected comments say what the code does", async () => {
  // Found by its version, because every release adds a line above it (Tek-1023 added the 3.308.3 line).
  const header = SRC.split("\n").find((l) => l.startsWith("// turva.dev worker v3.308.0 "))!;
  assert.ok(header, "the 3.308.0 header line is in the source");
  assert.ok(!header.includes("link the terms they summarise"), "it no longer claims the tools page links terms");
  assert.ok(header.includes("the services page links the cancellation and privacy terms it summarises"));
  const services = await (await get("/services", "text/markdown")).text();
  assert.ok(services.includes("/legal#cancellation-and-refunds") && services.includes("/legal#privacy"), "what the line now says is true");
  assert.ok(SRC.includes("FAQ_CSS only in its own stylesheet (serveHomeHtml)"), "the FAQ_CSS comment names the home page");
  assert.ok((await html("/")).includes(".faq .q{"), "and the home page does include it");
  const test1020 = readFileSync(new URL("./antigravity-mengto-2026-12-17.test.ts", import.meta.url), "utf8");
  assert.ok(!test1020.includes("a call-to-action section heading"), "the heading assertion message names mdOpenSec");
  assert.ok(!test1020.includes("F10.2b and the VAT anchor were dropped: their targets are not twin"), "the F10.2b comment no longer contradicts the U5 assertion");
});

test("Tek-1022 W5: the legal contents list reads a heading with attributes, and its output is the same as with a plain heading", async () => {
  const re = SRC.match(/const top = html\.match\((\/\^<section class="sec" id="\(\[\^"\]\+\)">[^\n]*?\/)\);/);
  assert.ok(re, "the contents regex is in the source");
  assert.ok(re![1]!.includes("<h2[^>]*>"), "it accepts attributes on the h2");
  const loose = /^<section class="sec" id="([^"]+)"><h2[^>]*>([^]*?)<\/h2>/;
  const strict = /^<section class="sec" id="([^"]+)"><h2>([^]*?)<\/h2>/;
  const legal = await html("/legal");
  const parts = legal.split(/(?=<section class="sec" id=")/).slice(1);
  const tops = parts.filter((s) => strict.test(s));
  assert.equal(tops.length, 7, "the seven legal sections all carry a plain h2 (sections found: " + parts.length + ")");
  for (const s of tops) assert.deepEqual(loose.exec(s)!.slice(1), strict.exec(s)!.slice(1), "same id and text");
  assert.ok(legal.includes('<nav class="toc" aria-labelledby="toc-h"><p id="toc-h">On this page</p><ul class="toc-g"><li><a href="#operator">Operator</a></li>'), "the list starts as before");
  // The new form also reads what the old one refused.
  const withId = '<section class="sec" id="a"><h2 id="b">Title</h2>';
  assert.equal(strict.exec(withId), null);
  assert.deepEqual(loose.exec(withId)!.slice(1), ["a", "Title"]);
});

test("Tek-1022 W5: the audit page names the add-on price once, inside the section its anchor opens", async () => {
  const body = bodyOf(await html("/agent-readiness-audit"));
  assert.equal((body.match(/€499/g) || []).length, 1, "one mention, so there is no earlier mention to link from");
  const at = body.indexOf('id="if-you-want-help-with-the-fixes"');
  assert.ok(at > 0 && body.indexOf("€499") > at, "and it is inside the section the anchor opens, so a link would point at itself");
});

// ---- Tek-1023: third re-read, N1 to N3 ----
test("Tek-1023 N1: a closed JSON report leaves no heading on paper, and the buttons, their status line and the show row stay off it", async () => {
  const result = await (await post({ url: "https://turva.dev/tools" }, "text/html", { PARITY_LIMITER: limiter() })).text();
  const print = rulesOf(printBlock(cssOf(result)));
  const hidden = print.find((r) => /display:none!important/.test(r.body) && r.sel.includes(".turva-nav"))!;
  const sels = hidden.sel.split(",");
  for (const s of ["#mpc-json-status", ".popts>summary", "details.popts:not([open])"]) assert.ok(sels.includes(s), "print hides " + s);
  // The :has selectors sit in a rule of their own, so a browser without :has drops only that rule and not the main hide list.
  assert.ok(!hidden.sel.includes(":has("), "the main hide list carries no :has selector");
  const hasRule = print.find((r) => r.sel.includes(".answer h3:has("));
  assert.ok(hasRule && /display:none!important/.test(hasRule.body), "the orphan heading rule");
  const hasSels = hasRule!.sel.split(",");
  // Tek-1039: after an edit the stale note #mpc-stale-json stands before the button row, so a second selector covers that chain.
  // The caption "This JSON report is for the result above" goes with its heading in both chains. It stood before the heading from
  // site 3.309.2 (Tek-1040) to 3.315.0, under the list of another heading; since 3.316.0 it follows its own.
  assert.deepEqual(hasSels, [".answer p.fine:has(>.copy-btn)", ".answer h3:has(+#mpc-json-for+p.fine+#mpc-json-status+details.popts:not([open]))", ".answer h3:has(+#mpc-json-for+#mpc-stale-json+p.fine+#mpc-json-status+details.popts:not([open]))", "#mpc-json-for:has(+p.fine+#mpc-json-status+details.popts:not([open]))", "#mpc-json-for:has(+#mpc-stale-json+p.fine+#mpc-json-status+details.popts:not([open]))"]);
  // The adjacent chain the heading rule reads is the order the markup has, with no element in between.
  assert.match(result, /<h3>JSON report<\/h3>\s*<p class="fine" id="mpc-json-for">[^<]+<\/p>\s*<p class="fine"><button type="button" class="copy-btn" id="mpc-copy" hidden>Copy JSON<\/button><button type="button" class="copy-btn" id="mpc-save" hidden>Save JSON<\/button><\/p>\s*<p class="fine" id="mpc-json-status" aria-live="polite" aria-atomic="true"><\/p>\s*<details class="popts"><summary>/);
  // The other headings of the result are not followed by that chain, so Findings and Limits still print.
  assert.equal((result.match(/<h3>[^<]*<\/h3>\s*<p class="fine"/g) || []).length, 1, "only the JSON report heading is followed by a caption and the button row");
});

test("Tek-1023 N2: generated markers print black, the fold markers are not printed, and no pseudo-element gets a white background", async () => {
  // Tek-1024 Q4: the brief page is the fifth template, so it is read as well.
  for (const p of ["/", "/services", "/guides/agent-readiness-audit", "/markdown-parity-check", "/this-page-does-not-exist-404", BRIEF_PATH]) {
    const res = await get(p, "text/html", envFor(p));
    if (p === BRIEF_PATH) assert.equal(res.status, 200, "the stub brief renders");
    const print = rulesOf(printBlock(cssAll(await res.text())));
    const pseudo = print.find((r) => r.sel === "*::before,*::after");
    assert.ok(pseudo, p + ": a print rule for pseudo-elements");
    assert.equal(pseudo!.body, "color:#000!important;", p + ": colour only, so the stretched card links keep a transparent overlay");
    // Without the .sec prefix: !important hides it anyway, and a source-anchored test reads the first ".sec details.fold>summary::before{" as the screen rule.
    assert.ok(print.some((r) => r.sel.split(",").includes("details.fold>summary::before") && /display:none!important/.test(r.body)), p + ": the fold marker is not printed");
    assert.equal(print.filter((r) => /::(?:before|after)/.test(r.sel) && /background/.test(r.body)).length, 0, p + ": no pseudo-element background in print");
  }
});

test("Tek-1023 N3: the duplicate pre width, focus, margin and selector rules are gone and what covers them stays", async () => {
  // Tek-1024 Q4: main pre{max-width:100%;} lived in BRIEF_CSS, which only a brief page serves, so the brief page is read too.
  const pages = ["/", "/services", "/guides/agent-readiness-audit", "/markdown-parity-check", "/llms-txt-validator", "/blog", "/contact", BRIEF_PATH];
  for (const p of pages) {
    const css = cssAll(await html(p, envFor(p)));
    if (p === BRIEF_PATH) assert.ok(css.includes("main h1{margin-bottom:1.2rem;max-width:none;}"), "the brief page carries BRIEF_CSS");
    for (const gone of ["article pre{max-width:100%;}", ".sec pre{max-width:100%;}", "main pre{max-width:100%;}", ".btn:focus-visible,.btn-ghost:focus-visible,", "margin-left:10px;", ".aview-cmd,.sec .aview-cmd", ".result-sum,.sec .result-sum", "\n.bcount,.sec .bcount", "\n.kv a.v{color:#5DF18F;}\n"]) {
      assert.ok(!css.includes(gone), p + ": still serves " + JSON.stringify(gone));
    }
    assert.match(css, /(^|[}\n])pre\{[^}]*max-width:100%\}/, p + ": the footer sheet's pre rule keeps the width limit");
  }
  const home = cssOf(await html("/"));
  assert.ok(home.includes(".hero a:focus-visible{outline:2px solid #5DF18F;outline-offset:3px;}"), "the hero focus rule stays");
  // The parity form's .fine lines sit outside .sec, so the high-contrast list keeps the bare .fine beside .sec .fine
  // (a first draft of Tek-1023 took it for a duplicate; the independent check caught the colour change).
  assert.ok(cssOf(await html("/markdown-parity-check")).includes(".sec .fine,.fine,.price-line .terms,"), "bare .fine stays in the contrast list");
  const homeBody = bodyOf(await html("/"));
  // Every .btn and .btn-ghost on the home page sits in the hero, so the hero rule covers them all.
  const heroAt = homeBody.indexOf('<section class="hero">');
  const heroEnd = homeBody.indexOf("</section>", heroAt);
  const btns = [...homeBody.matchAll(/class="btn(?:-ghost)?"/g)].map((m) => m.index!);
  assert.ok(btns.length > 0 && btns.every((i) => i > heroAt && i < heroEnd), "home buttons are all inside the hero");
  // Every copy button is in the result section or the parity form, whose rules set its whole margin.
  const parity = bodyOf(await (await post({ url: "https://turva.dev/tools" }, "text/html", { PARITY_LIMITER: limiter() })).text());
  const resultAt = parity.indexOf('<section class="sec answer" aria-labelledby="result"');
  const formAt = parity.indexOf('<form class="vform pform"');
  const formEnd = parity.indexOf("</form>", formAt);
  // Until 3.318.8 the search named markup that no page had, so the check below held for every button.
  assert.ok(resultAt > 0 && formAt > 0 && formEnd > formAt, "the page has the form and a result");
  for (const m of parity.matchAll(/class="copy-btn"/g)) assert.ok((m.index! > formAt && m.index! < formEnd) || m.index! > resultAt, "copy button at " + m.index + " is in the form or the result");
});

// ---- Tek-1024: fourth re-read, Q1 to Q4 (Q4 is the brief page in the two tests above) ----
test("Tek-1024 Q1: the home score card stacks by the text size and its score and date wrap inside it", async () => {
  const css = cssOf(await html("/"));
  // An em breakpoint follows the browser's text size, so at 200 % text the hero stacks up to 1400 px instead of keeping two columns.
  assert.ok(css.includes("@media (max-width:43.75em){.hero-grid{grid-template-columns:minmax(0,1fr);"), "the hero stacks at 43.75em");
  assert.ok(!/max-width:700px\)\{\.hero-grid/.test(css), "no px breakpoint for the hero is left");
  const rule = (sel: string) => rulesOf(css).find((r) => r.sel === sel)?.body || "";
  // Tek-1038: the score left the hero card with the scan result, so its scaling rule left the stylesheet too. It was the only one that asked for
  // the width of the card, so the card is no size container either (round 39 K8).
  assert.ok(rule(".rcard") && !css.includes("container-type"), "no size container that no rule asks about");
  assert.equal(rule(".rc-score"), "", "no score rule is left");
  assert.match(rule(".rc-row"), /flex-wrap:wrap;/, "a row wraps its value under its label");
  assert.ok(!css.includes(".rc-src span{white-space:nowrap;}"), "the measured date may wrap");
  assert.match(await html("/"), /<p class="rc-src">[^<]*&nbsp;· <span>Measured <span class="nb">[\d-]+<\/span><\/span><\/p>/, "the date is still its own span");
});

test("Tek-1024 Q2: paper drops shadows, frames buttons, draws one underline per link and keeps headings and cards whole", async () => {
  for (const p of ["/", "/samples/audit-report", "/contact"]) {
    const print = rulesOf(printBlock(cssOf(await html(p))));
    const has = (sel: string, body: string) => print.some((r) => r.sel === sel && r.body.includes(body));
    assert.ok(print.some((r) => r.sel === "*" && r.body.includes("box-shadow:none!important;")), p + ": no shadow on paper");
    assert.ok(has("details.popts[open]", "border:0!important;padding:0!important;"), p + ": an open JSON fold draws no second frame");
    assert.ok(has(".btn,.cta-btn", "border:1px solid #999!important;"), p + ": filled buttons get a frame");
    assert.ok(has(".btn,.btn-ghost,.cta-btn", "text-decoration:none!important;"), p + ": a framed button is not also underlined");
    assert.ok(has(".rc-more,.mail-link", "border-bottom:0!important;"), p + ": the border underline gives way to the text underline");
    assert.ok(has("h1,h2,h3,.faq .q", "break-after:avoid;"), p + ": a heading stays with what follows");
    assert.ok(has(".offer,.ocard,.card,.post,.step,.svc,.chk,tr", "break-inside:avoid;"), p + ": cards and rows are not split");
    // The tall score card is left out on purpose, and the stacked tables hide their thead by design, so print does not set it.
    assert.ok(!print.some((r) => r.sel.split(",").includes(".rcard") && /break-inside/.test(r.body)), p + ": the score card may break");
    assert.ok(!print.some((r) => /(^|,)thead$/.test(r.sel)), p + ": print does not touch thead");
  }
});

test("Tek-1024 Q3: printing opens the shut folds and closes the same folds again afterwards", async () => {
  const page = await html("/services");
  const at = page.indexOf("// A fold opens when a link points at its heading");
  assert.ok(at > 0, "the fold script is served");
  const start = page.lastIndexOf("(function(){", at);
  const end = page.indexOf("})();", at) + "})();".length;
  const folds = [{ open: false }, { open: true }, { open: false }];
  const on: Record<string, () => void> = {};
  const ctx = {
    window: { location: { hash: "", pathname: "/services" }, addEventListener: (t: string, f: () => void) => { on[t] = f; } },
    document: { readyState: "complete", getElementById: () => null, addEventListener: () => {}, querySelectorAll: (s: string) => (s === "details.fold" ? folds : []) },
  };
  vm.runInNewContext(page.slice(start, end), ctx);
  assert.ok(on.beforeprint && on.afterprint, "both print events are listened to");
  on.beforeprint!();
  assert.deepEqual(folds.map((f) => f.open), [true, true, true], "every fold prints open");
  on.afterprint!();
  assert.deepEqual(folds.map((f) => f.open), [false, true, false], "the folds printing opened shut again, the reader's open fold stays");
  on.afterprint!();
  assert.deepEqual(folds.map((f) => f.open), [false, true, false], "a second afterprint changes nothing");
});

// ---- Tek-1025: fifth re-read, R1 to R5 (R5 is SECURITY.md and facts.json, read by verify.mts and turva-mcp's claims test) ----
test("Tek-1025 R1: at normal text size the score card keeps its date whole and its scores on the label's line", async () => {
  const css = cssOf(await html("/"));
  const rule = (sel: string) => rulesOf(css).find((r) => r.sel === sel)?.body || "";
  // The date span moves to the next line as one piece instead of breaking at its hyphens; max-width lets it wrap inside
  // itself only when it is wider than the card, so the 200 % text fix of Tek-1024 Q1 still holds.
  assert.equal(rule(".rc-src span"), "display:inline-block;max-width:100%;", "the date is one inline block");
  assert.match(rule(".rc-src"), /overflow-wrap:anywhere;/, "the host name may still break");
  // The label takes the free space and the value wraps under it only below about 8em of label; a wrapped value sits 2 px
  // under its label, closer than the 8 px to the row's rule.
  assert.match(rule(".rc-row"), /flex-wrap:wrap;/, "the Tek-1024 wrap stays");
  assert.match(rule(".rc-row"), /gap:2px 12px;/, "row gap 2 px, column gap 12 px");
  assert.match(rule(".rc-row .rc-k"), /^flex:1 1 8em;/, "the label grows and keeps an 8em basis");
});

test("Tek-1025 R2: a focus outline is not printed", async () => {
  // Tek-1027 S4: every HTML template, as in Tek-1023 N2: the home page, the card pages, a guide, the tool page, the 404 and a brief.
  for (const p of ["/", "/contact", "/services", "/guides/agent-readiness-audit", "/markdown-parity-check", "/this-page-does-not-exist-404", BRIEF_PATH]) {
    const res = await get(p, "text/html", envFor(p));
    if (p === BRIEF_PATH) assert.equal(res.status, 200, "the stub brief renders");
    const print = rulesOf(printBlock(cssAll(await res.text())));
    assert.ok(print.some((r) => r.sel === "*" && r.body.includes("outline:none!important;")), p + ": no outline on paper");
  }
  // The screen focus ring is untouched outside print.
  const css = cssOf(await html("/"));
  assert.ok(rulesOf(css.replace(printBlock(css), "")).some((r) => r.sel.split(",").includes("a:focus-visible") && /outline:/.test(r.body)), "the screen focus ring stays");
});

test("Tek-1025 R3: the key-value lists and the home grids follow the text size", async () => {
  for (const p of ["/contact", "/company"]) {
    const css = cssOf(await html(p));
    assert.ok(css.includes("@media (max-width:26.25em){.kvs,.sec .kvs{grid-template-columns:minmax(0,1fr);"), p + ": the list stacks at 26.25em");
    assert.ok(css.includes("@media (pointer:coarse) and (max-width:26.25em){.kv a.v{margin-bottom:0;}}"), p + ": the touch rule uses the same breakpoint");
    assert.ok(!css.includes("max-width:420px"), p + ": no 420px breakpoint is left");
  }
  const home = cssOf(await html("/"));
  assert.ok(home.includes(".steps{counter-reset:step;display:grid;grid-template-columns:repeat(auto-fit,minmax(min(11rem,100%),1fr));"), "the step grid's column minimum is 11rem");
  assert.ok(home.includes(".svcgrid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(16rem,100%),1fr));"), "the service grid's column minimum is 16rem");
});

test("Tek-1025 R4: a field error, a finished comparison and any other error each have one place, and an edit clears the field error", async () => {
  const field = await (await post({ url: "http://turva.dev/tools" }, "text/html", { PARITY_LIMITER: limiter() })).text();
  assert.ok(!field.includes('id="result"'), "a field error page has no result section to repeat the field's error");
  assert.ok(/id="mpc-url"[^>]*aria-invalid="true"[^>]*autofocus/.test(field), "the field that names the error takes focus on load");
  const done = await (await post(EXAMPLE, "text/html", remoteEnv(async () => new Response(JSON.stringify({ status: 200, report: remoteReport("pass") }))))).text();
  assert.ok(done.includes('<section class="sec answer" aria-labelledby="result"><h2 id="result" tabindex="-1">Result: Pass</h2>'), "a finished comparison is the result section");
  const other = await (await post(EXAMPLE, "text/html", remoteEnv(async () => new Response(JSON.stringify({ status: 200, report: remoteReport("error-after-html") }))))).text();
  assert.ok(other.includes('id="tool-notice"') && !other.includes('id="result"'), "an error that is not a field's is the notice under the heading");
  const p = await visit("/markdown-parity-check", { init: { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "url=http%3A%2F%2Fturva.dev%2Ftools" } });
  assert.equal(p.$("#mpc-url")!.getAttribute("aria-invalid"), "true");
  p.type("x");
  assert.equal(p.$("#mpc-url")!.getAttribute("aria-invalid"), null, "the field error goes");
  assert.equal(p.text("#mpc-url-err"), null);
});

// ---- Tek-1027: sixth re-read, S1 to S4 (S4's gate part is verify.mts's SECURITY.md self-tests) ----
test("Tek-1027 S1: a score card label keeps its words whole and still cannot widen the card", async () => {
  const css = cssOf(await html("/"));
  const body = rulesOf(css).find((r) => r.sel === ".rc-row .rc-k")?.body || "";
  // min-width:0 let the label shrink below its longest word, so DISCOVERABILITY broke inside the word. The flex item's
  // automatic minimum keeps the word whole, and max-width caps that minimum at the row, so a word wider than the card
  // still wraps instead of overflowing.
  assert.match(body, /^flex:1 1 8em;max-width:100%;/, "the label keeps the 8em basis and caps its width at the row");
  assert.ok(!/min-width:0/.test(body), "the label's automatic minimum is not switched off");
});

test("Tek-1027 S2: the stacked tables follow the text size", async () => {
  for (const p of ["/samples/audit-report", "/guides/agent-readiness-audit"]) {
    const css = cssOf(await html(p));
    assert.ok(css.includes("@media (max-width:40em){table.stack{display:block;"), p + ": the tables stack below 40em");
    assert.ok(!/max-width:640px\)\{table\.stack/.test(css), p + ": no 640px breakpoint for the tables is left");
  }
});

test("Tek-1027 S3: only an inline field error stands next to a field, and another field's edit leaves it", async () => {
  // A refused front matter value has no inline error on the form, so the notice is the page's one error message.
  const fm = await (await post({ url: "https://turva.dev/tools", front_matter: "bogus" }, "text/html", { PARITY_LIMITER: limiter() })).text();
  assert.equal(fm.match(/class="verr" id="mpc-[a-zA-Z]+-err"/g), null, "the form writes no inline error for front matter");
  assert.ok(fm.includes('id="tool-notice"') && !fm.includes('id="result"'), "the front matter error is the notice under the heading");
  // A finished comparison that names a field is not a field error: its Limits and JSON report stay.
  const named = await (await post(EXAMPLE, "text/html", remoteEnv(async () => new Response(JSON.stringify({ status: 200, report: remoteReport("pass"), field: "url" }))))).text();
  assert.ok(named.includes('aria-labelledby="result"><h2 id="result" tabindex="-1">Result: Pass</h2>'), "a passing result that names a field is a result");
  assert.ok(named.includes("<h3>Limits of this result</h3>"), "and keeps its Limits");
  // The page script: an edit of another field leaves a field's error, an edit of that field clears it.
  const js = await (await get("/markdown-parity-check.js")).text();
  for (const [mark, edited, clears] of [["url", "mpc-selector", false], ["url", "mpc-markdownUrl", false], ["url", "mpc-url", true], ["selector", "mpc-url", false], ["selector", "mpc-selector", true], ["markdownUrl", "mpc-markdownUrl", true], ["selector", "mpc-markdownUrl", false], ["markdownUrl", "mpc-url", false], ["markdownUrl", "mpc-selector", false]] as const) {
    const el = (attrs: Record<string, string> = {}): any => ({
      hidden: false, textContent: "", value: "", attrs: { ...attrs }, on: {} as Record<string, () => void>,
      addEventListener(t: string, fn: () => void) { this.on[t] = fn; },
      removeAttribute(n: string) { delete this.attrs[n]; },
      setAttribute(n: string, v: string) { this.attrs[n] = v; },
      getAttribute(n: string) { return this.attrs[n] ?? null; }
    });
    const errored = "mpc-" + mark;
    const els: Record<string, any> = { "mpc-form": el(), "mpc-status": Object.assign(el(), { style: {} }), "mpc-submit": el() };
    for (const f of ["mpc-url", "mpc-markdownUrl", "mpc-selector"]) {
      els[f] = el(f === errored ? { "aria-invalid": "true", "aria-describedby": f + "-hint " + f + "-err" } : { "aria-describedby": f + "-hint" });
      els[f + "-err"] = el();
    }
    const win = { on: {} as Record<string, () => void>, addEventListener(t: string, fn: () => void) { this.on[t] = fn; } };
    new Function("document", "window", "navigator", "setTimeout", "clearTimeout", js)({ getElementById: (id: string) => els[id] || null }, win, {}, () => 0, () => {});
    els[edited].on.input();
    assert.equal(els[errored].getAttribute("aria-invalid"), clears ? null : "true", `error in ${mark}, edit ${edited}: the error ${clears ? "goes" : "stays"}`);
    assert.equal(els[errored + "-err"].hidden, clears, `error in ${mark}, edit ${edited}: its text ${clears ? "goes" : "stays"}`);
  }
});

// ---- Tek-1028: seventh re-read, T1 to T4 and F5 (T1's gate part is verify.mts's miniflare self-tests) ----
test("Tek-1027 S2 (T1 note): every template that serves the table stylesheet stacks below 40em", async () => {
  // CARDPAGE_CSS carries TBL_CSS too, and the brief template adds its own sheet, so both are read beside the guides.
  for (const p of ["/legal", BRIEF_PATH]) {
    const css = cssAll(await html(p, envFor(p)));
    assert.ok(css.includes("@media (max-width:40em){table.stack{display:block;"), p + ": the tables stack below 40em");
    assert.ok(!/max-width:640px\)\{table\.stack/.test(css), p + ": no 640px breakpoint for the tables is left");
  }
});

test("Tek-1028 T2: a link inside a table cell keeps its words whole on screen, and the print sheet still breaks it", async () => {
  // overflow-wrap:anywhere shrinks a link's min-content width to one character, so an auto table split SecurityWeek
  // inside the word even with room to spare. html,body already carry break-word, which wraps a long address that would
  // overflow without shrinking the column.
  const guide = cssOf(await html("/blog/microsofts-flagged-cves"));
  assert.equal(rulesOf(guide).find((r) => r.sel === "article a")?.body, "color:#5DF18F;text-decoration:none;", "the article link rule keeps colour and decoration only");
  assert.match(guide, /html,body\{[^}]*overflow-wrap:break-word;/, "the page still wraps a long address");
  const brief = cssAll(await html(BRIEF_PATH, briefEnv));
  assert.ok(!brief.replace(printBlock(brief), "").includes("main a{overflow-wrap:anywhere;}"), "the brief sheet no longer breaks its links anywhere on screen");
  // On paper a long bare address in a wide brief table would run off the sheet, so the print rule keeps td links breakable.
  assert.ok(printBlock(guide).includes("main td code,main td a,main th code{overflow-wrap:anywhere;}"), "the print sheet still breaks a cell's link");
});

test("Tek-1028 T3: the contents list follows the text size", async () => {
  for (const p of ["/guides/x402-agent-payments", "/legal"]) {
    const css = cssAll(await html(p));
    assert.ok(css.includes("@media (max-width:62.5em){.toc ul.toc-g,.toc ul.toc-g ul{grid-template-columns:repeat(2,minmax(0,1fr));}}"), p + ": the grouped list narrows at 62.5em");
    assert.ok(css.includes("@media (max-width:35em){.toc ul{columns:1;}"), p + ": the list goes to one column at 35em");
    assert.ok(!/max-width:(1000|560)px\)\{\.toc/.test(css), p + ": no pixel breakpoint for the list is left");
  }
});

test("Tek-1028 F5: the check rows of both tools stack below 35em", async () => {
  for (const p of ["/llms-txt-validator", "/markdown-parity-check"]) {
    const css = cssOf(await html(p));
    assert.ok(css.includes("@media (max-width:35em){.chk{grid-template-columns:minmax(0,1fr);}.chk .d{grid-column:1;}}"), p + ": the status, label and detail stack in one column");
  }
});

test("Tek-1028 T4: a refused comparison without a message neither prints one nor marks a field", async () => {
  const BIDI = String.fromCharCode(0x202e);
  const refused = (error: string | undefined) => {
    const r: any = remoteReport("error-after-html");
    r.summary = { ...r.summary, error };
    if (error === undefined) delete r.summary.error;
    return remoteEnv(async () => new Response(JSON.stringify({ status: 200, report: r, field: "url" })));
  };
  for (const error of [undefined, "", BIDI, "   "]) {
    const page = await (await post(EXAMPLE, "text/html", refused(error))).text();
    const label = JSON.stringify(error ?? "undefined");
    assert.ok(!page.includes(">undefined<"), label + ": no literal undefined");
    assert.ok(!page.includes('id="mpc-url-err"'), label + ": no inline error without text");
    assert.equal(noticeWhy(page), "The comparison could not be completed.", label + ": the notice says the comparison could not be completed");
  }
  // A message with text still goes next to its field, and the page has no notice.
  const page = await (await post(EXAMPLE, "text/html", refused(" The Markdown request failed. "))).text();
  assert.ok(page.includes('<p class="verr" id="mpc-url-err">The Markdown request failed.</p>'), "the field's inline error, trimmed");
  assert.ok(!page.includes('id="result"') && !hasNotice(page), "a field error page has no result section and no notice");
});

test("a notice prints a message with a dollar pattern as it is, and the example button takes the notice away when it is about the address", async () => {
  const r: any = remoteReport("error-after-html");
  r.summary = { ...r.summary, error: "No answer from https://example.com/a$&b/$$/c." };
  const env = remoteEnv(async () => new Response(JSON.stringify({ status: 200, report: r })));
  assert.equal(noticeWhy(await (await post(EXAMPLE, "text/html", env)).text()), "No answer from https://example.com/a$&amp;b/$$/c.");
  const p = await visit("/markdown-parity-check", { env, init: { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "url=https%3A%2F%2Fexample.com%2Fpage" } });
  p.fill("#mpc-url", "https://example.com/other");
  assert.equal(p.text("#tool-notice-why"), "No answer from https://example.com/a$&b/$$/c.", "the reason stays while the visitor edits");
  p.click("#mpc-example");
  assert.equal(p.text("#tool-notice-why"), null, "the example is another address");
  assert.equal(p.active, "mpc-submit");
});

test("a finding prints each text once, names the version when the excerpts do not show the difference, and says when nothing here shows it", async () => {
  const at = (excerpt: string) => ({ line: 3, blockIndex: 1, excerpt });
  const base = { severity: "error", direction: "both", message: "Example." };
  const findings = [
    { ...base, code: "BLOCK_ADDED", direction: "markdown_only", markdown: at("Only here"), after: "Only here" },
    { ...base, code: "BLOCK_MISSING", direction: "html_only", html: at("Only there"), before: "Only there" },
    { ...base, code: "TEXT_CHANGED", html: at("One wording"), markdown: at("Another wording"), before: "One wording", after: "Another wording" },
    { ...base, code: "NUMBER_CHANGED", html: at("Up to targets"), markdown: at("Up to 20 targets"), before: "", after: "20" },
    { ...base, code: "LINK_MISSING", direction: "html_only", html: at("Ask"), before: "https://example.com/target" },
    { ...base, code: "LINK_ADDED", direction: "markdown_only", markdown: at("Ask"), after: "https://example.com/added" },
    { ...base, code: "TABLE_CELL_CHANGED", html: at("Row"), markdown: at("Row"), before: "A long cell that was cut…", after: "Short" },
    { ...base, code: "TEXT_CHANGED", html: at("A paragraph that differs late…"), markdown: at("A paragraph that differs late…"), before: "A paragraph that differs late…", after: "A paragraph that differs late…" },
    { ...base, code: "LINK_TARGET_CHANGED", html: at("Ask"), markdown: at("Ask"), before: "https://example.com/p?t=***", after: "https://example.com/p?t=***" },
    { ...base, code: "CODE_WHITESPACE_CHANGED", html: at("a = 1;"), markdown: at("a = 1;"), message: "Code block differs only in whitespace or indentation." }
  ];
  const r: any = { ...remoteReport("pass"), findings };
  r.summary = { ...r.summary, result: "fail", errors: findings.length, exitCode: 1 };
  const p = await visit("/markdown-parity-check", { env: remoteEnv(async () => new Response(JSON.stringify({ status: 200, report: r }))), init: { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "url=https%3A%2F%2Fexample.com%2Fpage" } });
  const rows = p.$$(".answer .chk").map((row) => row.textContent);
  assert.equal(rows.length, findings.length);
  for (const text of ["Only here", "Only there", "One wording", "Another wording"]) assert.equal(rows.join("\n").split(text).length - 1, 1, text);
  const unseen = "The difference is in a part that is not shown here.";
  assert.deepEqual(rows.map((t) => (/(?:In the HTML: |The difference is ).*$/s.exec(t) || [""])[0].trim()), [
    "", "", "", "In the HTML: none. In the Markdown: 20.", "In the HTML: https://example.com/target. In the Markdown: none.",
    "In the HTML: none. In the Markdown: https://example.com/added.", "In the HTML: A long cell that was cut… In the Markdown: Short.",
    unseen, "In the HTML: https://example.com/p?t=***. In the Markdown: https://example.com/p?t=***. " + unseen, ""
  ]);
});

test("a date and a size in the JSON report stay plain text, and the same sentence in the result keeps them on one line", async () => {
  const r = { ...remoteReport("pass"), limitations: ["Read 2026-12-22, at most 256 KB."] };
  const page = await (await post(EXAMPLE, "text/html", remoteEnv(async () => new Response(JSON.stringify({ status: 200, report: r }))))).text();
  assert.ok(page.includes('<li>Read <span class="nb">2026-12-22</span>, at most <span class="nb">256 KB</span>.</li>'));
  const json = /<pre id="mpc-json"[^>]*>([^<]*)<\/pre>/.exec(page);
  assert.ok(json && json[1].includes("Read 2026-12-22, at most 256 KB."), "no element inside the report");
});

// ---- Tek-1029: eighth re-read, V1 (one redaction for the form and the notice) and V2 (remote status) ----
// The text of the first <p ... id="ID"> and of the notice under the heading, as the page prints them.
const inlineErr = (page: string, id: string) => (page.match(new RegExp('<p class="verr" id="' + id + '">([^<]*)</p>')) || [])[1];
const noticeWhy = (page: string) => inlineErr(page, "tool-notice-why");
// noticeWhy is undefined also for a notice whose text holds an element, such as a date kept on one line, so "no notice" reads this.
const hasNotice = (page: string) => page.includes('id="tool-notice"');

test("Tek-1029 V1: a credential in a refused self path is masked in the inline error as in the result and the JSON", async () => {
  // Tek-1029: the form used to print the raw report while the result printed the redacted one.
  const url = "https://turva.dev/nope/https://alice:DummySecret123@example.invalid/p";
  const res = await post({ url }, "text/html", { PARITY_LIMITER: limiter() });
  assert.equal(res.status, 403);
  const page = await res.text();
  const inline = inlineErr(page, "mpc-url-err");
  assert.ok(inline && inline.length > 0, "the form writes the inline error");
  assert.ok(!inline!.includes("DummySecret123"), "the inline error does not hold the password: " + inline);
  // The address field echoes what was typed; the masking rule for a typed address reads a real userinfo part and not
  // one inside a path, so the echo is left out here as before Tek-1038, when this line read the result section only.
  assert.ok(!page.replace(/ value="[^"]*"/g, "").includes("DummySecret123"), "the page does not hold the password outside the typed address");
  assert.ok(!hasNotice(page), "the field's error is not repeated in a notice");
  const json = await post({ url }, "application/json", { PARITY_LIMITER: limiter() });
  assert.equal(json.status, 403);
  assert.ok(!(await json.text()).includes("DummySecret123"), "the JSON error does not hold the password");
});

test("Tek-1029 V1: a remote error message with a credential and a query value is redacted once, in both places", async () => {
  const r: any = remoteReport("error-after-html");
  r.summary = { ...r.summary, error: "The page could not be read: https://alice:DummySecret99@internal.example/path?example_param=DummyVal42" };
  const page = await (await post(EXAMPLE, "text/html", remoteEnv(async () => new Response(JSON.stringify({ status: 422, report: r, field: "url" }))))).text();
  const inline = inlineErr(page, "mpc-url-err");
  assert.ok(inline && inline.length > 0, "the form writes the inline error");
  assert.ok(!hasNotice(page), "the field's error is not repeated in a notice");
  assert.ok(!inline!.includes("DummySecret99") && !inline!.includes("DummyVal42"), "the inline error holds neither value: " + inline);
  assert.ok(!page.includes("DummySecret99") && !page.includes("DummyVal42"), "the page holds neither value");
});

test("Tek-1029 V1: a message made only of invisible and control characters is no message, in the form and the result alike", async () => {
  const invisible = String.fromCharCode(0x200b, 0x2800, 0x200f, 0x1b);
  const r: any = remoteReport("error-after-html");
  r.summary = { ...r.summary, error: invisible };
  const page = await (await post(EXAMPLE, "text/html", remoteEnv(async () => new Response(JSON.stringify({ status: 422, report: r, field: "url" }))))).text();
  assert.ok(!page.includes('id="mpc-url-err"'), "no inline error");
  assert.equal(noticeWhy(page), "The comparison could not be completed.", "the notice says the comparison could not be completed");
});

test("Tek-1029 V2: a remote status other than 200 or 400 to 599 is a 503 that can be retried, never a 500 or a 200", async () => {
  for (const status of [-1, 0, 100, 199, 204, 205, 301, 302, 304, 307, 600, 200.5, "200", null] as unknown[]) {
    for (const accept of ["text/html", "application/json"]) {
      const res = await post(EXAMPLE, accept, remoteEnv(async () => new Response(JSON.stringify({ status, report: remoteReport("pass") }))));
      assert.equal(res.status, 503, `status ${status}, ${accept}`);
      assert.ok(res.headers.get("retry-after"), `status ${status}, ${accept}: retry-after is set`);
      // Tek-1034 X4: the answer names the refusal itself, not only the absence of a string the stub never sends.
      assert.ok((await res.text()).includes("The comparison service sent an answer this page cannot read."), `status ${status}, ${accept}: the refusal text`);
    }
  }
  const control = await post(EXAMPLE, "application/json", remoteEnv(async () => new Response(JSON.stringify({ status: 422, report: remoteReport("fail-delivery") }))));
  assert.equal(control.status, 422, "a 422 answer still answers 422");
  // The two ends of the accepted error range pass through as they are, and the values next to them do not.
  for (const status of [400, 599]) {
    const edge = await post(EXAMPLE, "application/json", remoteEnv(async () => new Response(JSON.stringify({ status, report: remoteReport("fail-delivery") }))));
    assert.equal(edge.status, status, "a " + status + " answer still answers " + status);
  }
  for (const status of [399, 600]) {
    const outside = await post(EXAMPLE, "application/json", remoteEnv(async () => new Response(JSON.stringify({ status, report: remoteReport("fail-delivery") }))));
    assert.equal(outside.status, 503, "a " + status + " answer is refused as 503");
  }
});

// ---- Tek-1034: ninth re-read, X1 (form rows shrink), X2 (clear button padding), X3 (form echo), X4 (one redaction, proven) ----
test("Tek-1034 X1: the parity form's paragraphs, options box and errors may shrink below their content width", async () => {
  const page = await (await post({ url: "https://turva.dev/tools" }, "text/html", { PARITY_LIMITER: limiter() })).text();
  const rule = rulesOf(cssOf(page)).find((r) => r.sel === ".pform>p,.pform>details,.pform>.verr");
  assert.ok(rule, "the rule for the form's direct children");
  assert.match(rule!.body, /(^|;)min-width:0;/, "min-width:0 lets a flex item wrap a long error inside the page");
});

test("Tek-1034 X2: the blog's clear button has vertical padding and an open line height, so a wrapped label clears its border", async () => {
  const rules = rulesOf(cssOf(await html("/blog"))).filter((r) => r.sel === ".bclear");
  const screen = rules.find((r) => /padding:/.test(r.body));
  assert.ok(screen, "the screen rule of .bclear");
  assert.match(screen!.body, /padding:10px 16px;/, "vertical padding");
  assert.match(screen!.body, /\.875rem\/1\.25 /, "line height 1.25");
  assert.match(screen!.body, /min-height:44px;/, "the touch target height stays");
});

test("Tek-1034 X3: the form's text fields do not echo control, format or invisible characters", async () => {
  // Tek-1035 Y4: NUL and the characters cleanSiteText removes beyond Cc and Cf are in the case too.
  const bad = String.fromCharCode(0x07, 0x00, 0x1b, 0x7f, 0x9b, 0x200f, 0x200e, 0x61c) + String.fromCodePoint(0x2800, 0x34f, 0x2028, 0xfdd0, 0xfffc, 0xe0001);
  const removed = new RegExp("[\\p{Cc}\\p{Cf}\\p{Default_Ignorable_Code_Point}\\p{Zl}\\p{Zp}\\p{Noncharacter_Code_Point}]", "u");
  const alsoRemoved = new Set([0xfffc, 0x2800]);
  const cases: Record<string, string>[] = [
    { url: "not-a-url" + bad },
    { url: "https://turva.dev/tools", markdown_url: "not-a-url" + bad },
    { url: "https://turva.dev/tools", selector: "main" + bad },
  ];
  for (const fields of cases) {
    const page = await (await post(fields, "text/html", { PARITY_LIMITER: limiter() })).text();
    const values = [...page.matchAll(/<input[^>]*\sid="mpc-(?:url|markdownUrl|selector)"[^>]*\svalue="([^"]*)"/g)].map((m) => m[1]!);
    assert.equal(values.length, 3, "three text fields: " + JSON.stringify(fields));
    for (const v of values) {
      assert.ok(!/[\p{Cc}\p{Cf}]/u.test(v), "no control or format character in " + JSON.stringify(v));
      assert.ok(!removed.test(v) && ![...v].some((c) => alsoRemoved.has(c.codePointAt(0)!)), "nothing cleanSiteText removes in " + JSON.stringify(v));
    }
    assert.ok(values.some((v) => v === "not-a-url" || v === "main"), "the typed text itself comes back: " + JSON.stringify(values));
  }
});

test("Tek-1034 X4: a message that a second redaction would change is printed redacted exactly once, for each text field", async () => {
  const msg = "http://e/(s:" + "\\".repeat(2) + "name@?a=b";
  for (const field of ["url", "markdownUrl", "selector"]) {
    const r: any = remoteReport("error-after-html");
    r.summary = { ...r.summary, error: msg };
    const once = (redactReport(structuredClone(r)) as any).summary.error as string;
    const twice = (redactReport(redactReport(structuredClone(r))) as any).summary.error as string;
    assert.notEqual(once, twice, "the case tells one redaction from two");
    const page = await (await post(EXAMPLE, "text/html", remoteEnv(async () => new Response(JSON.stringify({ status: 422, report: r, field }))))).text();
    assert.equal(inlineErr(page, `mpc-${field}-err`), once.trim(), field + ": the inline error is redacted once");
    // Tek-1038 K18: a field error page has no result section, so the inline error is the one place the message stands.
    assert.ok(!hasNotice(page), field + ": no notice repeats it");
  }
});

// Tek-1035: fixes from the tenth Antigravity re-read of 2026-12-18 (findings Y1 to Y4, site 3.308.9 to 3.308.10).
const allCssOf = (page: string) => [...page.matchAll(/<style>([\s\S]*?)<\/style>/g)].map((m) => m[1]!).join("\n");
const unHtml = (s: string) => s.replace(/&(amp|lt|gt|quot|#39);/g, (_, e: string) => ({ amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'" } as Record<string, string>)[e]!);

test("Tek-1035 Y1: the home page's contact row wraps as a flex row with space below it and no indent on the address", async () => {
  const css = allCssOf(await html("/"));
  const row = rulesOf(css).find((r) => r.sel === ".cta-row");
  assert.ok(row, "the home page's .cta-row rule");
  assert.match(row!.body, /display:flex;/, "a flex row");
  assert.match(row!.body, /flex-wrap:wrap;/, "the address wraps under the button");
  assert.match(row!.body, /gap:\.5rem 14px;/, "space between the button and the address, across and down");
  assert.match(row!.body, /margin:1\.25rem 0 1\.3rem;/, "space below the row, before the paragraph that follows");
  const mail = rulesOf(css).find((r) => r.sel === ".mail-link");
  assert.ok(mail, "the .mail-link rule");
  assert.ok(!/margin-left/.test(mail!.body), "the address has no margin of its own that would indent it on a wrapped line");
  assert.ok(!css.includes(".mail-link{margin-left:0;margin-top:.5rem;}"), "the narrow-screen patch is gone with the margin it undid");
});

test("Tek-1035 Y2: a tab or line break in the selector comes back as a space, so the echoed selector still matches", async () => {
  for (const code of [9, 10, 12, 13]) {
    const page = await (await post({ url: "https://turva.dev/tools", selector: "main" + String.fromCharCode(code) + "section" }, "text/html", { PARITY_LIMITER: limiter() })).text();
    const v = (page.match(/<input[^>]*\sid="mpc-selector"[^>]*\svalue="([^"]*)"/) || [])[1];
    assert.equal(v, "main section", "character " + code + " becomes a space");
  }
});

test("Tek-1035 Y3: a filtered blog list names its filter in a line that only print shows", async () => {
  const page = await html("/blog");
  assert.ok(page.includes('<p class="bprint" id="bprint" hidden></p>'), "the page serves the empty, hidden line");
  const css = allCssOf(page);
  assert.ok(rulesOf(css).some((r) => r.sel === ".bprint" && /display:none;/.test(r.body)), "the line is not shown on screen");
  assert.ok(rulesOf(printBlock(css)).some((r) => r.sel === ".sec .bprint:not([hidden])" && r.body === "display:block;"), "print shows the line when the script filled it");
  const js = await (await get("/blog-filter.js", "*/*")).text();
  const mk = (search: string) => ({ hidden: false, getAttribute: (n: string) => (n === "data-search" ? search : "Research") });
  const posts = [mk("agent readiness"), mk("tla models")];
  const el = (): any => ({ hidden: true, textContent: "", value: "", addEventListener(this: any, t: string, fn: () => void) { this[t] = fn; }, querySelectorAll: () => [], focus() {} });
  const els: Record<string, any> = { bfilter: el(), bsearch: el(), bcount: el(), bempty: el(), bclear: el(), bprint: el() };
  const doc = { getElementById: (id: string) => els[id], querySelectorAll: () => posts };
  new Function("document", "setTimeout", "clearTimeout", js)(doc, (fn: () => void) => { fn(); return 0; }, () => {});
  const search = (q: string) => { els.bsearch.value = q; els.bsearch.input(); };
  search(" Agent ");
  assert.equal(els.bprint.textContent, 'Filtered by search "Agent": 1 of 2 articles.');
  assert.equal(els.bprint.hidden, false);
  assert.equal(els.bcount.textContent, "1 article.", "the count on screen is unchanged");
  search("zebra");
  assert.equal(els.bprint.textContent, 'Filtered by search "zebra": 0 of 2 articles.', "an empty result still names its filter");
  search("");
  assert.equal(els.bprint.textContent, "");
  assert.equal(els.bprint.hidden, true, "an unfiltered list prints no filter line");
});

test("Tek-1035 Y4: the JSON report of a finished remote check is redacted exactly once", async () => {
  const msg = "http://e/(s:" + "\\".repeat(2) + "name@?a=b";
  for (const kind of ["pass", "fail-delivery"] as const) {
    const r: any = remoteReport(kind);
    r.limitations = [msg];
    const once = (redactReport(structuredClone(r)) as any).limitations[0] as string;
    const twice = (redactReport(redactReport(structuredClone(r))) as any).limitations[0] as string;
    assert.notEqual(once, twice, "the case tells one redaction from two");
    const status = kind === "pass" ? 200 : 422;
    const page = await (await post(EXAMPLE, "text/html", remoteEnv(async () => new Response(JSON.stringify({ status, report: r }))))).text();
    const pre = page.match(/<pre id="mpc-json" tabindex="0">([\s\S]*?)<\/pre>/);
    assert.ok(pre, kind + ": the page embeds the JSON report");
    const json = JSON.parse(unHtml(pre![1]!));
    assert.equal(json.limitations[0], once, kind + ": the embedded report is redacted once");
  }
});

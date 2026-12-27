// Regression tests for the second Antigravity security-audit round of 2026-12-05 (Cloudflare's security-audit skill),
// verified 2026-12-06, batch 1 of the fix plan: the hosted parity check, the brief renderer, the www redirect and the
// hosted validator's masking. Each case comes from a verifier's reproduction script.
import { test } from "node:test";
import assert from "node:assert/strict";
import worker, { renderInline } from "../src/worker.ts";

// ---- K1 (W1, turva-worker/F4): the selector limits are counted on the tree css-select runs ----

const limiter = { async limit() { return { success: true }; } };
function parityPost(selector: string, path = "/blog") {
  const init = { method: "POST", headers: { accept: "application/json", "content-type": "application/json", "cf-connecting-ip": "203.0.113.9" }, body: JSON.stringify({ url: "https://turva.dev" + path, selector }) };
  return worker.fetch(new Request("https://turva.dev/markdown-parity-check", init), { PARITY_LIMITER: limiter });
}
const SIBLING_REFUSAL = "The CSS selector has more than 1 general-sibling combinator (~). This hosted version runs at most 1. Use fewer.";
const NEST_REFUSAL = "The CSS selector puts a functional pseudo-class inside the argument of another one, which this hosted version does not run.";
const rep = (s: string, n: number) => new Array(n).fill(s).join("");

test("K1: a quote after a second = or a [ inside a comment no longer hides ~ combinators from the selector limit", async () => {
  // The verifier's readings on /blog in Node.js 26 before the fix: k=4 43 ms, k=8 70 787 ms, k=16 over 90 s.
  const refused = [
    "[a=b='],zzz" + rep("~li", 4),
    "[a=b='],zzz" + rep("~li", 8),
    "/*[*/zzz" + rep("~li", 4),
    "/*[*/zzz" + rep("~li", 8),
    '[a=b="],zzz' + rep("~li", 4),
    "[a=b='],zzz~li~li",
    "/*[*/a ~ b ~ c",
  ];
  for (const sel of refused) {
    const started = performance.now();
    const res = await parityPost(sel);
    const ms = performance.now() - started;
    assert.equal(res.status, 422, sel);
    const report = JSON.parse(await res.text());
    assert.equal(report.summary.error, SIBLING_REFUSAL, sel);
    assert.equal(report.summary.errorValue, sel);
    // A refusal is read before any page is fetched; the slack is for a slow CI runner, far below the seconds the run took.
    assert.ok(ms < 2000, sel + " took " + ms.toFixed(0) + " ms");
  }
});

test("K1: the same quote trick no longer hides a nested functional pseudo-class", async () => {
  for (const sel of ["[a=b='],:is(:not(a))", "[a=b='],*:not(:is(a))"]) {
    const res = await parityPost(sel);
    assert.equal(res.status, 422, sel);
    assert.equal(JSON.parse(await res.text()).summary.error, NEST_REFUSAL, sel);
  }
});

test("K1: a selector css-what cannot parse is refused as not valid before any page is fetched, the value apart", async () => {
  for (const sel of ["div[", "a)", ":is(a", "a,,b"]) {
    const res = await parityPost(sel);
    assert.equal(res.status, 422, sel);
    const report = JSON.parse(await res.text());
    assert.equal(report.summary.error, "The CSS selector is not valid.", sel);
    assert.equal(report.summary.errorValue, sel);
  }
});

test("K1: selectors the limits allowed before are still allowed, also those with ~ inside an attribute", async () => {
  const refusals = /^The CSS selector (has more than|uses the :has|uses an :nth-|puts a functional|is not valid)/;
  const accepted = ["main", "main h1 ~ p", "[a~=b]", "[a~=b][c~=d]", '[title="a ~ b ~ c"]', "[title='a ~ b ~ c']", "[a=it's] ~ p", ":is(main, article) h1 ~ p", "*:not(.x) ~ *"];
  for (const sel of accepted) {
    const res = await parityPost(sel, "/guides/llms-txt");
    const report = JSON.parse(await res.text());
    if (res.status === 200) continue;
    assert.doesNotMatch(String(report.summary.error), refusals, sel);
  }
});

// ---- K3 (W2, turva-worker/F5): an autolink inside another link adds no attribute to the <a> ----

test("K3: nested angle-bracket autolinks and a link inside an autolink put no attribute on any <a>", () => {
  const inputs = [
    // The verifier's input (f5.mjs): before the fix htmlparser2 read style, onfocus and autofocus on the <a>.
    "<mailto:a <https://b style=position:fixed;inset:0;z-index:99 onfocus=x autofocus c>>",
    "<mailto:a<https://b/style=position:fixed>>",
    "<mailto:[a](https://x/style=position:fixed;inset:0)>",
    "<https://a/[b](https://x/onfocus=x)>",
    "<https://a <https://b style=x>>",
    "<https://a/" + String.fromCharCode(0xE0F1) + "0" + String.fromCharCode(0xE0F1) + ">",
  ];
  for (const md of inputs) {
    const html = renderInline(md);
    // Every start tag of a link has exactly one attribute, href, and its value holds no quote and no angle bracket.
    for (const tag of html.match(/<a\b[^>]*>/g) || []) assert.match(tag, /^<a href="[^"<]*">$/, md + " -> " + html);
    assert.equal((html.match(/<a\b/g) || []).length, (html.match(/<\/a>/g) || []).length, md + " -> " + html);
  }
});

test("K3: a held angle-bracket link never lands inside an href built later (independent check, 2026-12-06)", () => {
  // The first fix held each finished autolink behind U+E0F1, and the bare-URL, www and [label](href) rules took the marker
  // into their href, so the held <a> was put back inside an attribute: 44 injections in a sweep of 200 000 inputs.
  const inputs = [
    "https://a<https://b/onclick=alert(1)>",
    "[x](https://q<https://b/onclick=alert(1)>)",
    "see www.example.com/a<https://b/x>",
    "[x](/a<https://b/x>)",
    "https://a<mailto:b@c.example>",
  ];
  for (const md of inputs) {
    const html = renderInline(md);
    for (const tag of html.match(/<a\b[^>]*>/g) || []) assert.match(tag, /^<a href="[^"<]*">$/, md + " -> " + html);
    assert.equal((html.match(/<a\b/g) || []).length, (html.match(/<\/a>/g) || []).length, md + " -> " + html);
  }
  assert.equal(renderInline("https://a<https://b/x>"), '<a href="https://a">https://a</a><a href="https://b/x">https://b/x</a>');
  assert.equal(renderInline("see www.example.com/a<https://b/x>"), 'see <a href="https://www.example.com/a">www.example.com/a</a><a href="https://b/x">https://b/x</a>');
  // Second check round: the https angle rule took a held mailto link's marker into its own href, so a literal U+E0F1
  // and the hold index stayed in the output. The angle rule now ends at the marker too, and no marker reaches the page.
  const held = renderInline("<https://a.b=]<mailto:b>a.b>");
  assert.ok(!held.includes(String.fromCharCode(0xE0F1)), held);
  assert.equal(held, '&lt;https://a.b=]<a href="mailto:b">b</a>a.b&gt;');
});

test("K3: ordinary angle-bracket autolinks render as before", () => {
  assert.equal(renderInline("<https://turva.dev/guides>"), '<a href="https://turva.dev/guides">https://turva.dev/guides</a>');
  assert.equal(renderInline("<mailto:info@turva.dev>"), '<a href="mailto:info@turva.dev">info@turva.dev</a>');
  assert.equal(renderInline("Write to <mailto:info@turva.dev> or see <https://turva.dev/contact>."), 'Write to <a href="mailto:info@turva.dev">info@turva.dev</a> or see <a href="https://turva.dev/contact">https://turva.dev/contact</a>.');
  assert.equal(renderInline("<https://example.com/a?b=1&c=2>"), '<a href="https://example.com/a?b=1&amp;c=2">https://example.com/a?b=1&amp;c=2</a>');
});

// ---- K4 (W3, worker E3): the www hop for a brief address is never cached or indexed, whatever the slashes ----

test("K4: www hops to a brief address carry no-store and noindex with one or more leading slashes and in any case", async () => {
  for (const p of ["/brief/abcdefgh12", "//brief/abcdefgh12", "///brief/abcdefgh12", "//BRIEF/abcdefgh12", "/BRIEF/abcdefgh12"]) {
    const res = await worker.fetch(new Request("https://www.turva.dev" + p), {});
    assert.ok(res.status === 301 || res.status === 308, p + " " + res.status);
    assert.equal(res.headers.get("cache-control"), "private, no-store", p);
    assert.equal(res.headers.get("x-robots-tag"), "noindex, nofollow", p);
  }
  const other = await worker.fetch(new Request("https://www.turva.dev/guides"), {});
  assert.notEqual(other.headers.get("x-robots-tag"), "noindex, nofollow");
});

// ---- K5 (worker E6): the ARD guide says rel="ard" is in every page head, so the 404 page and a brief carry it too ----

test("K5: the 404 page and a brief page carry the rel=ard link in the head, as the ARD guide says every page does", async () => {
  const ard = '<link rel="ard" href="https://turva.dev/.well-known/ard.json" type="application/ai-catalog+json" />';
  const missing = await worker.fetch(new Request("https://turva.dev/no-such-page-k5"), {});
  assert.equal(missing.status, 404);
  const missingHtml = await missing.text();
  assert.ok(missingHtml.indexOf(ard) > 0 && missingHtml.indexOf(ard) < missingHtml.indexOf("</head>"), "404 head");
  const id = "testbrief-k5";
  const rec = { md: "# Brief\n\nHello.", json: { a: 1 }, kieli: "en", otsikko: "t" };
  const brief = await worker.fetch(new Request("https://turva.dev/brief/" + id), { BRIEFIT: { get: async (k: string) => (k === id ? rec : null) } });
  assert.equal(brief.status, 200);
  const briefHtml = await brief.text();
  assert.ok(briefHtml.indexOf(ard) > 0 && briefHtml.indexOf(ard) < briefHtml.indexOf("</head>"), "brief head");
});

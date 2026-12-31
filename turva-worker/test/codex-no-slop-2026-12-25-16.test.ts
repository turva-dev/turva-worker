import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "../src/worker.ts";
import { OPEN, visit, type El } from "../test-support/browser.ts";
import { PARITY, PLAIN } from "../test-support/parity-form.ts";
import { readFileSync } from "node:fs";
import { stripTypes } from "../test-support/strip-types.ts";

// Codex round 16 (P01) and the Antigravity run of 2026-12-25 (AF1, AF2 and AF4 to AF9), both on 3.316.9, with the cases that further trials
// found beside them. What a browser does with the focus and the window was measured in Chromium, Firefox and WebKit against the Worker in
// workerd. Every test here fails on 3.317.0.

const GUIDE = "/guides/llms-txt";
const CONTENTS = "nav.toc a";
const SECRET = "CANARY99";
const char = (code: number) => String.fromCharCode(code);
const BACK = char(92);
const HIDDEN = char(0x200b);
const top = (e: El) => e.getBoundingClientRect().top;
const inside = (e: El) => { const r = e.getBoundingClientRect(); return r.bottom > 0 && r.top < 800; };

async function get(path: string, accept = "text/html", init: RequestInit = {}): Promise<Response> {
  const request = new Request("https://turva.dev" + path, { ...init, headers: { accept, ...(init.headers as Record<string, string>) } });
  return (worker as any).fetch(request, OPEN, { waitUntil() {}, passThroughOnException() {} });
}
const page = async (path: string) => (await get(path)).text();
const twin = async (path: string) => (await get(path, "text/markdown")).text();

/** An answer of the parity check in both forms: the JSON and the page, the page without its scripts and styles. */
async function check(entry: { url: string; markdownUrl?: string }) {
  const { url, markdownUrl } = entry;
  const json = await get(PARITY, "application/json", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(entry) });
  const form = new URLSearchParams(markdownUrl === undefined ? { url } : { url, markdown_url: markdownUrl }).toString();
  const html = await get(PARITY, "text/html", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: form });
  const text = (await html.text()).replace(/<(script|style)[\s\S]*?<\/\1>/g, " ");
  const field = new RegExp(`id="mpc-${markdownUrl === undefined ? "url" : "markdownUrl"}"[^>]* value="([^"]*)"`).exec(text)![1];
  return { status: html.status, report: JSON.parse(await json.text()), text, field, error: /<p class="verr"[^>]*>([^<]*)</.exec(text)?.[1] };
}

test("P01: what has the focus comes into the window when the browser has held the window at the place until the page script came", async () => {
  // WebKit holds the window at the place in the address until the page has been read to its end. Tab moves the focus, and the window stays.
  type Page = Awaited<ReturnType<typeof visit>>;
  const held = async (path: string, go: (q: Page) => El, options: Parameters<typeof visit>[1] = {}) => {
    let next = null as El | null;
    const p = await visit(path, { ...options, parsed: (q) => { next = go(q); } });
    return { p, next: next! };
  };
  const LAST = "nav.toc li:last-child a";
  for (const [name, path, link, options] of [
    ["a link has led to the place", GUIDE, CONTENTS, {}],
    ["the place has free space above it", GUIDE, CONTENTS, { margins: { "main h2": 16 } }],
    ["the page ends before the place reaches the top", GUIDE, LAST, { height: 1600 }],
    ["the page was opened at the place", GUIDE + "#file-structure", "", {}]
  ] as [string, string, string, Parameters<typeof visit>[1]][]) {
    const { p, next } = await held(path, (q) => {
      if (link) q.click(link); else q.scroll(q.location.hash);
      if (link === LAST) assert.ok(top(q.$(q.location.hash)!) > 100, `${name}: the place is at ${top(q.$(q.location.hash)!)}`);
      const above = q.$("details.nv-mobile > summary")!;
      above.focus();
      assert.ok(!inside(above), name + ": the menu button is above the window");
      return above;
    }, options);
    assert.ok(p.focused === next, name + ": the focus stays");
    assert.ok(inside(next), `${name}: the element with the focus is at ${top(next)}`);
    assert.ok(p.$(p.location.hash), name + ": the place has its id again");
  }
  // A reader who has scrolled on from the place is left there, wherever the focus is.
  for (const way of [480, -300, 60]) {
    let before = NaN;
    const { p } = await held(GUIDE, (q) => {
      q.click(CONTENTS);
      const above = q.$("details.nv-mobile > summary")!;
      above.focus();
      q.scroll(q.location.hash, way);
      before = top(q.$(q.location.hash)!);
      return above;
    });
    assert.equal(top(p.$(p.location.hash)!), before, `${way} px from the place`);
  }
  // Nothing moves for a focus that is in the window already, or for one that has gone on before the script is done.
  const start = (q: Page) => { q.click(CONTENTS); return q.$$("main a[href]").find((a) => top(a) > 100 && top(a) < 700)!; };
  const near = await held(GUIDE, (q) => { const link = start(q); link.focus(); return link; });
  assert.ok(near.p.focused === near.next && top(near.p.$(near.p.location.hash)!) === 0, "a link in the window has the focus");
  const gone = await held(GUIDE, (q) => { const link = start(q); q.$("details.nv-mobile > summary")!.focus(); return link; }, { placed: (q) => { q.$$("main a[href]").find((a) => top(a) > 100 && top(a) < 700)!.focus(); } });
  assert.ok(gone.p.focused === gone.next && top(gone.p.$(gone.p.location.hash)!) === 0, "the focus has gone on to a link in the window");
});

test("AF1: a link to the heading of a fold gives the focus to the button of the fold", async () => {
  for (const [path, links] of [["/legal", CONTENTS], ["/services", 'main a[href^="/services#"]']]) {
    const first = await visit(path);
    const all = first.$$(links).map((a) => a.getAttribute("href")!).filter((href) => first.$("#" + href.split("#")[1])?.closest("summary"));
    assert.ok(all.length > 0, `${path}: ${all.length} links to a fold`);
    for (const href of new Set(all)) {
      const p = await visit(path);
      p.click(`a[href="${href}"]`);
      p.tick(100);
      const heading = p.$("#" + href.split("#")[1])!;
      assert.ok(p.focused === heading.closest("summary"), `${path}${href}: the focus is on ${p.focused.tagName}`);
      assert.equal(heading.hasAttribute("tabindex"), false, `${href}: the heading is no stop of its own`);
    }
  }
});

test("AF2: an answer of the parity check names a typed address with an at sign as the form does", async () => {
  const at = `user:${SECRET}@other.example`;
  const typed: [string, number][] = [
    [`https://turva.dev${BACK}${at}`, 403],
    [`https://turva.dev/tools ${at}`, 403],
    [`https://turva.dev/tools${char(0xa0)}${at}`, 403],
    [`https:/turva.dev/${at}`, 403],
    [`https://turva.dev/tools;${HIDDEN}${at}/x`, 403],
    [`https://turva.dev/llms-txt-validator?foo ${at}`, 403],
    [`https://turva.dev/llms-txt-validator?foo ${SECRET}@other.example`, 403],
    [`https://turva.dev/tools?foo ${at}`, 200],
    [`https://www.turva.dev/TOOLS?foo ${at}`, 200],
    [`https://turva.dev?${at}`, 200]
  ];
  for (const [value, status] of typed) for (const entry of [{ url: value }, { url: PLAIN.url, markdownUrl: value }]) {
    const name = JSON.stringify(entry);
    const a = await check(entry);
    assert.equal(a.status, status, name);
    assert.ok(!a.field.includes(SECRET), name + ": the field hides it");
    assert.ok(!a.text.includes(SECRET), `${name}: the page shows ${/.{0,60}CANARY99.{0,20}/.exec(a.text)?.[0]}`);
    assert.ok(!JSON.stringify(a.report).includes(SECRET), name + ": the JSON answer");
  }
  // The page that was checked is still named, and the check gives the same result as for the address without the rest.
  const odd = (await check({ url: `https://turva.dev/tools?foo ${at}` })).report, plain = (await check({ url: PLAIN.url })).report;
  assert.match(odd.sources.html.url, /^https:\/\/turva\.dev\/tools\?\*\*\*/);
  assert.match(odd.sources.markdown.requestedUrl, /^https:\/\/turva\.dev\/tools\?\*\*\*/);
  assert.deepEqual([odd.summary, odd.findings, odd.extraction], [plain.summary, plain.findings, plain.extraction]);
  // A tool page is named by its own path, and not by the host after the at sign.
  assert.match((await check({ url: `https://turva.dev/llms-txt-validator?foo ${at}` })).error!, /^https:\/\/turva\.dev\/llms-txt-validator\?\*\*\*\S* is one of turva\.dev\S*s two tool pages\./);
  // Without the characters that do not show, the name of an address that is no page can be the name of one that is.
  for (const typed of ["https://turva.dev/blog\u00ad#a@b", "https://turva.dev/blog\u200b?ref=a@b.fi"]) {
    const a = await check({ url: typed });
    assert.match(a.report.summary.error, /^https:\/\/turva\.dev\/blog\S*, typed with characters that do not show, is not one of turva\.dev's published pages/, JSON.stringify(typed));
    assert.ok(a.text.includes(", typed with characters that do not show, is not one of turva.dev"), JSON.stringify(typed));
  }
  // A link to a place on its own page leads to the address that was typed. When the two queries differ, the finding names the page.
  for (const [url, markdownUrl, before, after] of [
    ["https://turva.dev/blog", `https://turva.dev/blog?foo ${at}`, "https://turva.dev/blog", "https://turva.dev/blog?***=***"],
    [`https://turva.dev/blog?m=${SECRET}@y`, "https://turva.dev/blog?n=z@w", "https://turva.dev/blog?***=***", "https://turva.dev/blog?***=***"]
  ]) {
    const a = await check({ url, markdownUrl });
    const links = a.report.findings.filter((f: { code: string }) => f.code === "LINK_TARGET_CHANGED");
    assert.ok(links.length > 0, markdownUrl);
    for (const f of links) assert.deepEqual([f.before, f.after], [before, after], markdownUrl);
    assert.ok(!a.text.includes(SECRET) && !JSON.stringify(a.report).includes(SECRET), markdownUrl);
    assert.ok(a.text.includes(`In the HTML: ${before}. In the Markdown: ${after}.`), markdownUrl);
  }
  // Only a target that names no page gets the address of its page. No two pages of the site give a changed link with a target written out,
  // so the rule itself is run here.
  const source = stripTypes(readFileSync(new URL("../src/worker.ts", import.meta.url), "utf8"));
  const from = source.indexOf("for (const f of report.findings) {"), to = source.indexOf("return { status: 200, report, field: null };", from);
  assert.ok(from > 0 && to > from, "the rule is found");
  const named = (masked: [boolean, boolean]) => {
    const finding = (code: string, before: string, after: string) => ({ code, before, after });
    const report = { findings: [finding("LINK_TARGET_CHANGED", "", ""), finding("LINK_TARGET_CHANGED", "a", "b"), finding("LINK_MISSING", "", "")] };
    new Function("report", "html", "markdown", "mpcMaskUrl", source.slice(from, to))(report, { baseMasked: masked[0], meta: { url: "H" } }, { baseMasked: masked[1], meta: { url: "M" } }, (u: string) => u);
    return report.findings.map((f) => f.before + "|" + f.after);
  };
  assert.deepEqual(named([true, true]), ["H|M", "a|b", "|"]);
  assert.deepEqual(named([true, false]), ["H|", "a|b", "|"]);
  assert.deepEqual(named([false, true]), ["|M", "a|b", "|"]);
  // An address without an at sign is named as before.
  assert.match((await check({ url: "https://turva.dev/nope?token=x" })).error!, /^https:\/\/turva\.dev\/nope\?token=\*\*\* is not one of/);
  assert.equal((await check({ url: "https://turva.dev/tools?token=x" })).report.sources.html.url, "https://turva.dev/tools?token=***");
});

test("AF4: the parity form speaks of what it left out only when the field has something in it, or when nothing else was sent", async () => {
  const left = "The form has left them out, so check the field";
  for (const [entry, shown, says] of [
    [{ url: "#foo" + HIDDEN }, "", false],
    [{ url: PLAIN.url, markdownUrl: "#foo" + HIDDEN }, "", false],
    [{ url: "foo" + HIDDEN }, "foo", true],
    [{ url: PLAIN.url, markdownUrl: "foo" + HIDDEN }, "foo", true],
    [{ url: HIDDEN + HIDDEN }, "", true]
  ] as [{ url: string; markdownUrl?: string }, string, boolean][]) {
    const a = await check(entry);
    assert.deepEqual([a.status, a.field, a.error!.includes(left)], [400, shown, says], JSON.stringify(entry));
  }
  // A selector is no address: "#nope" stands in its field as it was typed, so the sentence stands too.
  const body = new URLSearchParams({ url: PLAIN.url, selector: "#nope" + HIDDEN }).toString();
  const html = await (await get(PARITY, "text/html", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body })).text();
  assert.match(html, /id="mpc-selector"[^>]* value="#nope"/);
  assert.ok(new RegExp(`id="mpc-selector-err">[^<]*${left}`).test(html), "a selector keeps the sentence");
});

test("AF5: a guide that says what a page of this site costs in tokens gives the figures, their day and their source", async () => {
  const guides = [...(await twin("/sitemap.xml")).matchAll(/<loc>https:\/\/turva\.dev(\/guides\/[^<]+)<\/loc>/g)].map((m) => m[1]);
  assert.ok(guides.length >= 24, `${guides.length} guides`);
  let figures = 0;
  for (const path of guides) {
    const text = await twin(path);
    for (const paragraph of text.split("\n\n")) {
      assert.doesNotMatch(paragraph, /\ba fraction of the (HTML|tokens)\b/, `${path}: ${paragraph.slice(0, 120)}`);
      if (paragraph.includes("1 723 tokens")) { figures++; assert.match(paragraph, /measured 1 723 tokens as markdown and 10 320 as HTML on 4 July 2026[.,]/i, path); }
    }
    // An answer of a guide's questions holds no link, so the source stands with the first figures.
    const first = text.split("\n\n").find((p) => p.includes("1 723 tokens"));
    if (first) assert.ok(first.includes("](/blog/cheaper-pages-revisited) measured"), path);
  }
  assert.equal(figures, 5, `${figures} paragraphs with the figures`);
  // The guide on ARD says whose the June check was, and names the same companies as the post that reported it.
  const ard = (await twin("/guides/agentic-resource-discovery")).split("\n\n").find((p) => p.includes("June 2026 check"))!;
  assert.match(ard, /A June 2026 check by turva\.dev, described in \[[^\]]+\]\(\/blog\/publishing-an-ai-catalog\), found no discoverable ai-catalog\.json at the public well-known paths of the launch partners the \[announcement\]\([^)]+\) thanks\. On 31 October 2026/);
});

test("AF6: the description of a post says no more than the post", async () => {
  const described = async (path: string) => /<meta name="description" content="([^"]*)"/.exec(await page(path))![1];
  const health = "/blog/finnish-health-sites-and-ai-training", shop = "/blog/what-shopify-changed-for-agent-shopping", browser = "/blog/browser-my-agent-and-i-run";
  // Two of the 33 sites gave no reading, so the levels are of the 31 that did.
  assert.match(await twin(health), /\n- 31 sites gave a reading\./);
  assert.match(await described(health), /^Of 33 Finnish health service sites, 31 gave a reading\. The two above Level 1/);
  // One tool stayed at the old address.
  assert.match(await twin(shop), /One tool stayed where it was/);
  assert.match(await described(shop), /^Shopify moved its catalog and cart tools for agents to /);
  // Forgetful Browsing and passkeys were never the agent's.
  assert.match(await twin(browser), /\bI also use Forgetful Browsing, and I sign in with a passkey/);
  assert.match(await described(browser), /both ran Brave with the V8 optimizer off by default, and why I add Forgetful Browsing and passkeys/);
});

test("the post on the two Cloudflare features sends its reader to the section that shows how to check an ETag", async () => {
  const text = await twin("/blog/why-i-built-two-cloudflare-agent-features-myself");
  assert.match(text, /Check your ETag before and after\. The end of the section on what I built says how\./);
  const built = text.split("\n## ").find((s) => s.startsWith("What I built"))!;
  assert.match(built.trim().split("\n\n").at(-1)!, /^To check your own site, request an HTML page, copy its ETag/);
});

test("AF7: an address in brackets names a port only when it has one", async () => {
  // Some of the addresses below are read as example.com. The stub answers them, so the run sends no request.
  const real = globalThis.fetch;
  globalThis.fetch = (async () => new Response("", { status: 404 })) as typeof fetch;
  try {
    const says = async (typed: string) => /That address names a port\./.test(await page("/llms-txt-validator?url=" + encodeURIComponent(typed)));
    for (const typed of ["[foo]:", "[]:", "[]:80", "https://[foo]:", "ftp://[::1]:", "[not a host]:80", "[a b]:", "[" + "a".repeat(300) + "]:80", "[foo]:bar:baz", "user@[foo]:", "[::1]:\\8080", "example.com\\a.b:80", "\\\\example.com\\a:80", "https://\\example.com", "/example.com:8443"]) {
      assert.equal(await says(typed), false, typed.slice(0, 40));
    }
    for (const typed of ["[::1]:8080", "https://[::1]:8080", "[::1]:abc", "https://[2001:db8::1]:8443/docs", "https://[::1]:8443\\", "[::1]:8443\\docs", "example.com:8443\\docs"]) assert.equal(await says(typed), true, typed);
    // The URL parser reads a backslash before the host as a slash too.
    for (const typed of ["https://\\example.com:8443", "\\\\example.com:8443", "\\example.com:8443", "//example.com:8443", "//localhost:abc"]) assert.equal(await says(typed), true, typed);
  } finally { globalThis.fetch = real; }
});

test("AF8: a box that puts its text in the middle does so with every row of it", async () => {
  // A text that wraps in a flex box fills the box, so justify-content no longer places it and text-align does.
  const seen = new Set<string>();
  for (const path of ["/", "/services", "/agent-readiness-audit", "/tools", "/blog", "/guides", GUIDE, PARITY, "/llms-txt-validator", "/badge", "/contact", "/legal"]) {
    for (const [, selector, body] of (await page(path)).matchAll(/(?:^|[{}\n])([^{}@\n]+)\{([^{}]*display:(?:inline-)?flex[^{}]*)\}/g)) {
      if (!/justify-content:center/.test(body) || !/padding:/.test(body)) continue;
      seen.add(selector.trim());
      assert.match(body, /(^|;)text-align:center(;|$)/, `${path}: ${selector.trim()}`);
    }
  }
  assert.ok(seen.has(".cta-btn") && seen.has(".btn,.btn-ghost"), [...seen].join(" | "));
});

test("AF9: a filter of the blog keeps the link that a step back returns to", async () => {
  const LINK = 'main a[href$="#browse-all-articles"]';
  const filters: [string, (p: Awaited<ReturnType<typeof visit>>) => void][] = [
    ["a kind", (p) => p.click('.bkind[data-kind="Research"]')],
    ["a search", (p) => p.fill("#bsearch", "tla")],
    ["both", (p) => { p.click('.bkind[data-kind="Research"]'); p.fill("#bsearch", "tla"); }]
  ];
  for (const [name, filter] of filters) {
    const p = await visit("/blog");
    p.click(LINK);
    p.tick(100);
    p.back();
    p.tick(100);
    assert.ok(p.focused === p.$(LINK), name + ": the first step back");
    filter(p);
    p.tick(1000);
    p.forward();
    p.tick(100);
    assert.ok(p.focused !== p.$(LINK), name + ": the step forward");
    p.back();
    p.tick(100);
    assert.ok(p.focused === p.$(LINK), `${name}: the focus is on ${p.focused.tagName}`);
  }
});

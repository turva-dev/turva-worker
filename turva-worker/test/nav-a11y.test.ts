import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "../src/worker.ts";
import { validatorEnv } from "../test-support/validator-env.ts";
import { readFileSync } from "node:fs";

// Tek-560 (W12 F3 and F2). The mobile menu closes on Escape and on focus leaving it through
// a served script, because the CSP allows one hashed inline script and nothing else inline.
// Offline, against the module itself, like routes.test.ts.
const env = validatorEnv();
const get = (path: string, headers: Record<string, string> = {}) =>
  worker.fetch(new Request("https://turva.dev" + path, { headers }), env);
// Strip tags until nothing changes, so a tag split around an inner one cannot survive a single pass (CodeQL js/incomplete-multi-character-sanitization).
const stripTags = (html: string) => {
  let prev: string;
  do {
    prev = html;
    html = html.replace(/<[^>]+>/g, "");
  } while (html !== prev);
  return html;
};

// Source check for the blog-only scoping: every line of serveGuideHtml that writes the tabindex replacement
// also carries the pathname.startsWith("/blog/") condition, and there is at least one such line.
function guideTabindexIsBlogOnly(src: string): boolean {
  const start = src.indexOf("function serveGuideHtml(");
  if (start < 0) return false;
  const next = src.indexOf("\nfunction ", start + 10);
  const body = src.slice(start, next < 0 ? undefined : next);
  const writers = body.split("\n").filter((l) => l.includes("<pre tabindex=\"0\"><code>"));
  return writers.length >= 1 && writers.every((l) => /if \(pathname\.startsWith\("\/blog\/"\)\)/.test(l) && l.includes(".replace(/<pre><code>/g,"));
}

// Since 3.316.0 the address carries a hash of the script's text (scriptTag); codex-no-slop-2026-12-22-11.test.ts pins the hash.
const scriptTags = (html: string, name: string) => (html.match(new RegExp('<script src="/' + name + '\\.js\\?v=[0-9a-f]{8}" defer></script>', "g")) || []).length;
const count = (s: string, needle: string) => s.split(needle).length - 1;

test("/nav.js serves 200 as text/javascript with no template residue", async () => {
  const r = await get("/nav.js");
  assert.equal(r.status, 200);
  assert.match(r.headers.get("content-type") || "", /^text\/javascript/);
  const js = await r.text();
  assert.ok(js.includes("details.nv-mobile"), "targets the mobile menu");
  assert.ok(js.includes("Escape") && js.includes("focusout"), "handles Escape and focusout");
  assert.ok(!/\$\{|`/.test(js), "no substitution or backtick in the served bytes");
  new Function(js); // parses as a plain script
});

// Sitemap pages that render no nav on purpose. None today: every HTML page in the sitemap carries it, so a page
// that loses its nav fails the test below instead of being absorbed by a tolerance. Name a page here with the reason.
const NAV_EXEMPT = new Set<string>();

test("every sitemap HTML page includes the nav script exactly once, except the pages named in NAV_EXEMPT", async () => {
  const xml = await (await get("/sitemap.xml")).text();
  const paths = [...xml.matchAll(/<loc>https:\/\/turva\.dev([^<]*)<\/loc>/g)].map((m) => m[1] || "/");
  assert.ok(paths.length > 10, "sitemap lists pages (saw " + paths.length + ")");
  let withNav = 0;
  const withoutNav: string[] = [];
  for (const p of paths) {
    const r = await get(p, { Accept: "text/html" });
    if (!/text\/html/.test(r.headers.get("content-type") || "")) continue;
    const html = await r.text();
    if (!html.includes('class="turva-nav"')) { withoutNav.push(p); continue; }
    withNav++;
    assert.equal(scriptTags(html, "nav"), 1, p + " carries the nav script once");
    assert.equal(count(html, 'class="nv-mobile"'), 1, p + " has one mobile menu");
  }
  assert.deepEqual(withoutNav.filter((p) => !NAV_EXEMPT.has(p)), [], "HTML sitemap pages that render no nav");
  assert.ok(withNav > 10, "the sitemap pages render the nav (saw " + withNav + " of " + paths.length + ")");
});

test("the blog index carries both scripts, and the 404 page carries the nav script once", async () => {
  const blog = await (await get("/blog", { Accept: "text/html" })).text();
  assert.equal(scriptTags(blog, "nav"), 1);
  assert.equal(scriptTags(blog, "blog-filter"), 1);
  const nf = await get("/no-such-page-tek-560", { Accept: "text/html" });
  assert.equal(nf.status, 404);
  assert.equal(scriptTags(await nf.text(), "nav"), 1);
});

test("the nav script is not listed in the sitemap", async () => {
  const xml = await (await get("/sitemap.xml")).text();
  assert.ok(!xml.includes("nav.js"));
});

test("the example pre blocks on the two tool pages, the blog posts and /badge carry tabindex, guides keep plain pre", async () => {
  // The parity page's request example is one block since WL-07: its headers and its JSON body are separated by a blank line.
  const want = { "/llms-txt-validator": 2, "/markdown-parity-check": 2 };
  for (const [p, n] of Object.entries(want)) {
    const html = await (await get(p, { Accept: "text/html" })).text();
    assert.equal(count(html, '<pre tabindex="0"><code>'), n, p + " tabindex pre count");
    assert.equal(count(html, "<pre><code>"), 0, p + " has no plain pre left");
  }
  const guide = await (await get("/guides/llms-txt", { Accept: "text/html" })).text();
  assert.ok(!guide.includes("<pre tabindex"), "guide code blocks are unchanged");
  // No guide renders a code block today (0 of 24 sitemap guides), so the rendered check above holds
  // vacuously. The scoping is carried by the source: the tabindex replacement in serveGuideHtml, which
  // serves blog posts and guides, must sit behind the /blog/ condition.
  assert.ok(guideTabindexIsBlogOnly(workerSrc), "serveGuideHtml adds tabindex to pre only behind pathname.startsWith(\"/blog/\")");
  // K4 (mobile read 2026-10-30): Playwright's WebKit build did not focus a sideways-scrolling pre without tabindex, so the six
  // pages whose pre scrolls on a phone carry tabindex too. Only the render changes; the Markdown twin does not.
  for (const p of ["/badge", "/blog/html-and-markdown-can-disagree", "/blog/microsofts-own-cve-count", "/blog/measuring-the-ai-patch-surge", "/blog/enforcing-the-rate-limit-i-advertised", "/blog/free-llms-txt-validator"]) {
    const html = await (await get(p, { Accept: "text/html" })).text();
    assert.ok(count(html, '<pre tabindex="0"><code>') >= 1, p + " has a focusable pre");
    assert.equal(count(html, "<pre><code>"), 0, p + " has no plain pre left");
    const md = await (await get(p, { Accept: "text/markdown" })).text();
    assert.ok(!md.includes("tabindex"), p + " twin is unchanged");
  }
  const page = await (await get("/markdown-parity-check", { Accept: "text/html" })).text();
  assert.ok(page.includes("pre:focus-visible{outline:2px solid #5DF18F;outline-offset:2px;}"));
});

// Mobile read 2026-10-30 (K1, K2, K3, K8, K11). The CSS cases read worker.ts as text because a
// node:test run has no layout engine; the measured side of each case is in the batch notes.
const workerSrc = readFileSync(new URL("../src/worker.ts", import.meta.url), "utf8");

test("K1 and K2: the 900px nav rule lets the row wrap and declares no horizontal padding", () => {
  const m = /@media \(max-width:900px\)\{\.turva-nav\{([^}]*)\}/.exec(workerSrc);
  assert.ok(m, "the 900px .turva-nav rule exists");
  const body = m[1];
  assert.ok(!/flex-wrap:\s*nowrap/.test(body), "nowrap pushes the Menu button off screen at 200% text");
  assert.ok(/flex-wrap:\s*wrap/.test(body), "the row may wrap");
  // FOOTER_CSS sets the real 24px gutter later in the cascade, so any horizontal value here is dead.
  assert.ok(!/padding(-left|-right|-inline)?:\s*[^;]*clamp/.test(body), "no dead clamp padding");
  assert.ok(!/padding-(left|right|inline)/.test(body), "no horizontal longhand");
  assert.ok(!/(^|;)\s*padding:\s*\S+\s+\S+/.test(body), "no two-value padding shorthand");
  assert.ok(/padding-block:\s*10px/.test(body), "the vertical 10px stays");
  // When the row wraps, justify-content:space-between would put the lone Menu item at the left edge (Tek-355: logo left, Menu right).
  const media = workerSrc.slice(workerSrc.indexOf("@media (max-width:900px){.turva-nav{"));
  const nm = /\.turva-nav \.nv-mobile\{([^}]*)\}/.exec(media);
  assert.ok(nm && /margin-left:\s*auto/.test(nm[1]), "the 900px .nv-mobile rule carries margin-left:auto: " + (nm && nm[1]));
});

test("K3: .rc-src may break the scanner host name", () => {
  const m = /\.rc-src\{([^}]*)\}/.exec(workerSrc);
  assert.ok(m, ".rc-src rule exists");
  assert.ok(/overflow-wrap:\s*anywhere|min-width:\s*0/.test(m[1]), ".rc-src carries overflow-wrap:anywhere or min-width:0");
});

test("K8: .kvs, .posts and .bempty are written in the .sec-qualified form that beats .sec ul and .sec p", () => {
  for (const sel of [".kvs", ".posts", ".bempty"]) {
    assert.ok(workerSrc.includes("\n" + sel + ",.sec " + sel + "{"), sel + " is declared as `" + sel + ",.sec " + sel + "`");
    assert.ok(!workerSrc.includes("\n" + sel + "{"), sel + " has no bare rule left that .sec would outrank");
  }
  // The single-column rule must carry the same specificity as the base grid rule, or the base
  // `.sec .kvs` wins and the key-value list keeps two columns on a phone. Tek-1025 R3: the breakpoint is 26.25em,
  // 420 px at the default text size, so at 200 % text the list stacks up to 840 px instead of squeezing its values.
  const m = /@media \(max-width:26\.25em\)\{([^@]*?)\}\.kv \.v\{/.exec(workerSrc);
  assert.ok(m, "the 26.25em .kvs media rule exists");
  assert.ok(m[1].startsWith(".kvs,.sec .kvs{grid-template-columns:minmax(0,1fr)"), "the 26.25em rule is `.kvs,.sec .kvs{...}`: " + m[1]);
  assert.ok(!workerSrc.includes("max-width:420px)"), "no 420px breakpoint is left");
  // No other rule may adjust these three selectors in a media query.
  for (const sel of [".kvs", ".posts", ".bempty"]) {
    const inMedia = workerSrc.match(new RegExp("@media[^{\\n]*\\{[^\\n]*" + sel.replace(".", "\\.") + "[{, ]", "g")) || [];
    if (sel === ".kvs") assert.equal(inMedia.length, 1, ".kvs is adjusted in exactly one media query");
    else assert.equal(inMedia.length, 0, sel + " is not adjusted in any media query");
  }
});

test("K11: the Signal QR image and the badge preview image load lazily", async () => {
  const contact = await (await get("/contact", { Accept: "text/html" })).text();
  const qr = /<img src="\/signal-qr\.png"[^>]*>/.exec(contact);
  assert.ok(qr, "the rendered /contact page has the QR image");
  assert.ok(/loading="lazy"/.test(qr[0]) && /decoding="async"/.test(qr[0]), qr[0]);
  assert.ok(/width="147" height="147"/.test(qr[0]), "width and height stay so the layout does not shift");
  const badge = await (await get("/badge", { Accept: "text/html" })).text();
  const tags = badge.match(/<img src="\/badge\.svg"[^>]*>/g) || [];
  assert.equal(tags.length, 1, "the rendered /badge page has one preview image");
  assert.ok(/loading="lazy"/.test(tags[0]) && /decoding="async"/.test(tags[0]), tags[0]);
  assert.ok(/width="216" height="36"/.test(tags[0]), "width and height stay");
});

// K5 (mobile read 2026-10-30): the plus and minus signs are decoration, so every content declaration of the
// Menu summary carries the alternative empty text and the accessible name stays "Menu" in both states.
// The plain declaration before it is the fallback for a browser that rejects the slash syntax.
test("K5: both Menu summary content declarations carry the empty alternative text", () => {
  const decls = workerSrc.match(/summary::after\{content:[^;}]*;[^}]*\}/g) || [];
  assert.equal(decls.length, 2, "closed and open state, one copy of the nav CSS");
  assert.ok(/summary::after\{content:"\+";content:"\+" \/ "";/.test(decls[0]), decls[0]);
  assert.ok(/summary::after\{content:"\\\\2212";content:"\\\\2212" \/ "";\}/.test(decls[1]), decls[1]);
});

// N1 (195 px follow-up to the mobile read 2026-10-30): at 195 px (a 390 px phone at 200% browser zoom) the page column is
// 147 px wide. A grid track minimum above that pushed the home page 84 px sideways (.steps 175 px, .svcgrid 255 px), and
// the 216 px badge preview image did the same on /badge. Every auto-fit track minimum is capped at the column
// width with min(<length>,100%), and a lone image inside a paragraph may not be wider than its column. Tek-1025 R3: the two
// minimums are 11rem and 16rem since 3.308.5 (176 px and 256 px at the default text size), so they follow the text size.
test("N1: no auto-fit grid track minimum exceeds the column and a lone page image is capped at 100%", async () => {
  const home = await (await get("/", { Accept: "text/html" })).text();
  for (const len of ["11rem", "16rem"]) {
    assert.ok(home.includes("repeat(auto-fit,minmax(min(" + len + ",100%),1fr))"), "the home grid with a " + len + " minimum is capped");
    assert.ok(!home.includes("minmax(" + len + ",1fr)"), "no uncapped " + len + " track minimum on the home page");
  }
  assert.ok(!/minmax\((?:min\()?(?:175|255)px/.test(home), "the old pixel minimums are gone");
  assert.deepEqual(workerSrc.match(/auto-fit,minmax\(\d+px/g) || [], [], "no auto-fit track minimum anywhere in the source is a bare pixel length");
  const badge = await (await get("/badge", { Accept: "text/html" })).text();
  assert.equal(count(badge, "main p>img{max-width:100%;height:auto;}"), 1, "the shared page CSS caps a lone image once");
  assert.ok(/<p><img src="\/badge\.svg"[^>]*width="216" height="36"/.test(badge), "the badge preview is a lone image in a paragraph and keeps its drawn size");
});

// Accessibility batch 2026-11-05. Three fixes, each asserted on rendered output through the
// worker's fetch: the current page in the shared nav is not shown by colour alone (WCAG 1.4.1),
// the stacked tables keep their table structure for assistive technology, and the llms.txt
// validator ties its error to the input.
test("A11Y 1.4.1: every a[aria-current] nav rule that sets a colour also underlines, desktop and mobile", async () => {
  for (const p of ["/", "/services", "/guides", "/guides/llms-txt", "/blog", "/blog/tla-plus-in-numbers", "/tools", "/contact"]) {
    const html = await (await get(p, { Accept: "text/html" })).text();
    assert.match(html, /<a href="[^"]*" aria-current="(page|true)"/, p + " marks a current page in the nav");
    const rules = [...html.matchAll(/a\[aria-current\]\{([^}]*)\}/g)].map((m) => m[1]);
    assert.ok(rules.length >= 2, p + " carries the desktop and the mobile current-page rule, got " + rules.length);
    for (const r of rules) {
      assert.ok(/text-decoration:underline;/.test(r), p + " rule without an underline: " + r);
      assert.ok(/text-decoration-thickness:2px;/.test(r) && /text-underline-offset:6px;/.test(r), p + " underline is not shaped: " + r);
    }
  }
});

// Tek-1009 K4a (2026-12-14): a table whose first header cell is empty (today only the Web Bot Auth post's) renders that
// corner as an empty cell and its first column as row headers, so every data cell has a header and no th is empty.
// The text is unchanged; the sample report's tables keep a named corner and the form the next test reads.
test("A11Y tables: an empty corner renders as a cell and the first column as row headers (Tek-1009 K4a)", async () => {
  const html = await (await get("/blog/web-bot-auth-the-cloudflare-way", { Accept: "text/html" })).text();
  const t = (html.match(/<table [^>]*>[\s\S]*?<\/table>/) || [""])[0];
  assert.ok(t.includes('<thead role="rowgroup"><tr role="row"><td data-label="" role="cell"></td><th role="columnheader" scope="col">'), "the corner is an empty cell before the column headers");
  assert.ok(!/<th[^>]*>\s*<\/th>/.test(t), "no empty th");
  const body = (t.match(/<tbody role="rowgroup">([\s\S]*?)<\/tbody>/) || ["", ""])[1];
  const rows = body.split("</tr>").filter(Boolean);
  assert.equal(rows.length, 3, "three rows");
  for (const r of rows) assert.match(r, /^<tr role="row"><th scope="row" role="rowheader">[^]+?<\/th><td data-label="protocol-01, 29 October 2026" role="cell">/, "each row opens with its row header");
  assert.deepEqual(rows.map((r) => stripTags((r.match(/<th scope="row" role="rowheader">([\s\S]*?)<\/th>/) || ["", ""])[1]).trim()), ["Signature-Agent value", "Covered component", "What the value points to"], "the row headers are the first column's text");
});

test("A11Y tables: a rendered table keeps explicit ARIA roles, scope and data-label, and the text is unchanged", async () => {
  const p = "/samples/audit-report";
  const html = await (await get(p, { Accept: "text/html" })).text();
  const md = await (await get(p, { Accept: "text/markdown" })).text();
  const tables = [...html.matchAll(/<table [^>]*>[\s\S]*?<\/table>/g)].map((m) => m[0]);
  assert.ok(tables.length >= 2, p + " has tables");
  for (const t of tables) {
    assert.match(t, /^<table class="cols-\d+ stack" role="table"><thead role="rowgroup"><tr role="row">/, "table skeleton carries roles");
    assert.ok(/<\/thead><tbody role="rowgroup">/.test(t), "tbody is a rowgroup");
    assert.equal((t.match(/<tr[ >]/g) || []).length, (t.match(/<tr role="row">/g) || []).length, "every tr is a row");
    assert.equal((t.match(/<th[ >]/g) || []).length, (t.match(/<th role="columnheader" scope="col">/g) || []).length, "every th is a column header with scope");
    assert.equal((t.match(/<td[ >]/g) || []).length, (t.match(/<td data-label="[^"]*" role="cell">/g) || []).length, "every td is a cell and keeps its data-label");
  }
  // Text unchanged: the first table's header cells equal the first Markdown table's header row,
  // and the number of rows matches the Markdown table's lines (header and separator included).
  const mdLines = md.split("\n");
  const first = mdLines.findIndex((l) => l.trim().startsWith("|"));
  assert.ok(first >= 0, "the markdown twin has a table");
  let end = first;
  while (end < mdLines.length && mdLines[end].trim().startsWith("|")) end++;
  const mdHead = mdLines[first].trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());
  const ths = [...tables[0].matchAll(/<th role="columnheader" scope="col">([\s\S]*?)<\/th>/g)].map((m) => stripTags(m[1]).trim());
  assert.deepEqual(ths, mdHead.map((c) => c.replace(/`/g, "")), "header text equals the Markdown header row");
  assert.equal((tables[0].match(/<tr /g) || []).length, end - first - 1, "row count equals the Markdown table's rows");
});

test("A11Y validator: an invalid value ties the error to the input; no error, no attributes", async () => {
  const input = (html: string) => (html.match(/<input [^>]*id="vurl"[^>]*>/) || [""])[0];
  const bad = await (await get("/llms-txt-validator?url=not%20a%20domain", { Accept: "text/html" })).text();
  assert.match(input(bad), /aria-invalid="true"/, "invalid value is flagged");
  assert.match(input(bad), /aria-describedby="vurl-err vurl-log"/, "the input points at the error, then at the log sentence");
  assert.match(bad, /<p class="verr" id="vurl-err">/, "the error paragraph has the id the input points at");
  assert.match(input(bad), /aria-label="Domain or website address to check"/, "the existing aria-label stays");
  const empty = await (await get("/llms-txt-validator", { Accept: "text/html" })).text();
  assert.ok(input(empty).length > 0, "the input is found");
  assert.ok(!/aria-invalid|vurl-err/.test(input(empty)) && input(empty).includes('aria-describedby="vurl-log"'), "no error, no aria-invalid and only the log sentence in aria-describedby");
  assert.ok(!empty.includes("vurl-err"), "no error paragraph id on a page without an error");
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u === "https://example.com/llms.txt") return new Response("# Example\n\n> Summary.\n\n## Docs\n\n- [Guide](https://example.com/guide)\n", { status: 200, headers: { "content-type": "text/plain; charset=utf-8" } });
    if (u === "https://example.com/") return new Response("", { status: 404, headers: { "content-type": "text/html" } });
    throw new Error("unexpected fetch to " + u);
  };
  try {
    const ok = await (await get("/llms-txt-validator?url=example.com", { Accept: "text/html" })).text();
    assert.ok(!ok.includes('class="verr"'), "the valid result renders without an error paragraph");
    assert.ok(input(ok).length > 0 && !/aria-invalid|vurl-err/.test(input(ok)), "a valid result leaves the input without error attributes");
  } finally {
    globalThis.fetch = realFetch;
  }
});

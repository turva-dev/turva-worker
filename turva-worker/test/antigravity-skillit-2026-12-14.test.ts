import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import worker from "../src/worker.ts";

// Fixes from the seven Antigravity skill runs over turva-worker (2026-12-14, Tek-1009, site 3.295.0). Offline, against
// the module itself. K1, K2, K3 and K4a sit next to the tests they extend (routes.test.ts, markdown-parity.test.ts,
// antigravity-mwg-2026-12-14.test.ts and nav-a11y.test.ts); the rest are here. Source checks read src/worker.ts as text
// and anchor to the condition each fix states.
const SRC = readFileSync(new URL("../src/worker.ts", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const get = (path: string, init: RequestInit = {}, env: object = {}) => worker.fetch(new Request("https://turva.dev" + path, init), env);
const html = async (p: string) => (await get(p, { headers: { accept: "text/html" } })).text();
const md = async (p: string) => (await get(p, { headers: { accept: "text/markdown" } })).text();
function sectionOf(text: string, heading: string) {
  const i = text.indexOf("\n## " + heading + "\n");
  if (i < 0) return "";
  const j = text.indexOf("\n## ", i + 1);
  return text.slice(i, j < 0 ? undefined : j);
}

// K6 (R1/n8, R5/n19): "the legal page" links to the legal section it means in the body text of the two sales pages.
// The two /services FAQ answers keep the words without a link, because a FAQ answer is published raw as FAQPage
// JSON-LD and the house rule keeps links out of it (skill julkaisu, section 1, point 8).
test("K6: every 'the legal page' in the body of /services and /agent-readiness-audit is a link, the FAQ answers keep the words", async () => {
  const link = /\[the legal page\]\((?:https:\/\/turva\.dev)?\/legal#ai-tools-in-security-work\)/g;
  for (const p of ["/services", "/agent-readiness-audit"]) {
    const t = await md(p);
    const faq = sectionOf(t, "Frequently asked");
    const body = faq ? t.replace(faq, "") : t;
    assert.equal((body.replace(link, "").match(/the legal page/g) || []).length, 0, p + ": a bare 'the legal page' in the body");
    assert.ok((body.match(link) || []).length >= 1, p + ": the body links the AI tools section of /legal");
    if (faq) assert.ok(!faq.includes("[the legal page]("), p + ": the FAQ answers keep the words without a link");
  }
  const s = await html("/services");
  assert.ok(s.includes('<a href="/legal#ai-tools-in-security-work">the legal page</a>'), "/services renders the link");
  const a = await html("/agent-readiness-audit");
  assert.ok(a.includes('<a href="/legal#ai-tools-in-security-work">the legal page</a>'), "/agent-readiness-audit renders the link");
  const legal = await html("/legal");
  assert.ok(legal.includes('id="ai-tools-in-security-work"'), "the anchor exists on /legal");
  const ld = (s.match(/"@type": ?"FAQPage"[^]*?<\/script>/) || [""])[0];
  assert.ok(ld.length > 0 && !ld.includes("]("), "the /services FAQPage JSON-LD carries no Markdown link");
});

// K9 (R7/n12): the Frequently asked card of a guide or post carries the id its twin heading has, so the contents list
// and a #frequently-asked link reach it. The home page and /services build their FAQ elsewhere and are not touched.
test("K9: the guide FAQ heading has the twin's id and the contents list links it", async () => {
  const h = await html("/guides/agent-readiness-audit");
  assert.equal(h.split('<h2 id="frequently-asked">Frequently asked</h2>').length - 1, 1, "one FAQ heading with its id");
  assert.equal(h.split('id="frequently-asked"').length - 1, 1, "the id is unique on the page");
  assert.ok(h.includes('href="#frequently-asked"'), "the contents list links the FAQ");
});

// K10 (R4/n18, R7/n11): a page that is not itself a menu item marks the item it belongs under with aria-current="true",
// as posts and guides already do; the page's own item keeps aria-current="page". Each nav renders its list twice
// (the wide list and the Menu), so each mark occurs twice.
test("K10: the audit page and the sample report mark Services, the two tool pages mark Tools", async () => {
  // Tek-1011 K3 (2026-12-15): /badge is a page under /tools too.
  const cases: [string, string][] = [["/agent-readiness-audit", "/services"], ["/samples/audit-report", "/services"], ["/llms-txt-validator", "/tools"], ["/markdown-parity-check", "/tools"], ["/badge", "/tools"]];
  for (const [p, parent] of cases) {
    const h = await html(p);
    const label = parent.slice(1);
    assert.equal(h.split(`<a href="${parent}" aria-current="true">${label}</a>`).length - 1, 2, p + " marks " + parent + " in both lists");
    assert.equal((h.match(/aria-current="page"/g) || []).length, 0, p + " is not a menu item, so nothing is the page");
    assert.equal((h.match(/aria-current=/g) || []).length, 2, p + " marks one item");
  }
  const s = await html("/services");
  assert.equal(s.split('<a href="/services" aria-current="page">services</a>').length - 1, 2, "/services stays the page");
  const t = await html("/tools");
  assert.equal(t.split('<a href="/tools" aria-current="page">tools</a>').length - 1, 2, "/tools stays the page");
});

// The parity check's limiter and form post, as markdown-parity.test.ts sends them.
const limiter = () => ({ async limit() { return { success: true }; } });
const formPost = (fields: Record<string, string>, env: object = { PARITY_LIMITER: limiter() }) =>
  get("/markdown-parity-check", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", accept: "text/html" }, body: new URLSearchParams(fields).toString() }, env);

// K12 (R7/n2): a refused address is blamed on the field it came from. Before the fix the tool_page and not_published
// errors always marked the page URL field, also when the address was the separate Markdown URL.
test("K12: a refused Markdown URL marks the Markdown URL field, a refused page URL the page URL field", async () => {
  const cases: [Record<string, string>, string][] = [
    [{ url: "https://turva.dev/tools", markdown_url: "https://turva.dev/auth.md" }, "markdownUrl"],
    [{ url: "https://turva.dev/tools", markdown_url: "https://turva.dev/markdown-parity-check.md" }, "markdownUrl"],
    [{ url: "https://turva.dev/brief/abcdef" }, "url"],
    [{ url: "https://turva.dev/markdown-parity-check" }, "url"],
  ];
  for (const [fields, field] of cases) {
    const res = await formPost(fields);
    assert.equal(res.status, 403, JSON.stringify(fields));
    const h = await res.text();
    const other = field === "url" ? "markdownUrl" : "url";
    assert.ok(h.includes(`id="mpc-${field}-err"`), JSON.stringify(fields) + " shows the error under " + field);
    assert.ok(!h.includes(`id="mpc-${other}-err"`), JSON.stringify(fields) + " does not blame " + other);
    assert.match(h, new RegExp(`id="mpc-${field}"[^>]*aria-invalid="true"`), field + " is marked invalid");
  }
});

// K13 (R7/n4): an address of spaces only is the same typed-address error as an unreadable one on the HTML page,
// with the same status the page gives that error (200, the page itself); the JSON answer is unchanged (400).
test("K13: a whitespace-only address shows the address error on the validator page, the JSON answer is unchanged", async () => {
  const res = await get("/llms-txt-validator?url=%20%20", { headers: { accept: "text/html" } });
  const h = await res.text();
  assert.equal(res.status, 200, "the HTML page answers as it does for an unreadable address");
  assert.ok(h.includes('id="vurl-err">That does not look like a public domain name. Enter a domain like example.com.'), "the address error is shown");
  assert.match(h, /id="vurl"[^>]*aria-invalid="true"[^>]*aria-describedby="vurl-err vurl-log"/, "the field is marked invalid");
  assert.equal(res.headers.get("x-robots-tag"), "noindex", "the error page is not indexed");
  const bad = await get("/llms-txt-validator?url=not_a_domain", { headers: { accept: "text/html" } });
  assert.equal(bad.status, 200, "the unreadable-address page keeps its status");
  const j = await get("/llms-txt-validator?url=%20%20", { headers: { accept: "application/json" } });
  assert.equal(j.status, 400);
  assert.equal(JSON.parse(await j.text()).error, "add ?url=example.com", "the JSON answer is unchanged");
  const empty = await get("/llms-txt-validator?url=", { headers: { accept: "text/html" } });
  assert.ok(!(await empty.text()).includes('id="vurl-err"'), "an empty address is the plain page, as before");
});

// K14 (R7/n6): a 503 busy answer keeps what was typed in the form. Four checks are held in flight with a remote stub
// that does not answer until it is released, so the fifth meets the busy path.
test("K14: the busy answer of the parity check keeps the typed values", async () => {
  const releases: (() => void)[] = [];
  const report = { summary: { result: "pass" } };
  const env = { PARITY_LIMITER: limiter(), PARITY_REMOTE_FETCH: "on", PARITY: { fetch: () => new Promise<Response>((r) => releases.push(() => r(new Response(JSON.stringify({ status: 200, report }))))) } };
  const held = [1, 2, 3, 4].map(() => get("/markdown-parity-check", { method: "POST", headers: { "content-type": "application/json", accept: "application/json" }, body: JSON.stringify({ url: "https://example.com/page" }) }, env));
  for (let i = 0; i < 50 && releases.length < 4; i++) await new Promise((r) => setTimeout(r, 5));
  assert.equal(releases.length, 4, "four checks hold the four slots");
  try {
    const res = await formPost({ url: "https://turva.dev/tools", selector: "main", strict: "on" }, env);
    assert.equal(res.status, 503);
    const h = await res.text();
    assert.ok(h.includes("The service is busy with other checks."), "the busy message");
    assert.match(h, /id="mpc-url"[^>]*value="https:\/\/turva\.dev\/tools"/, "the page URL stays in the field");
    assert.match(h, /id="mpc-selector"[^>]*value="main"/, "the selector stays in the field");
    assert.match(h, /id="mpc-strict"[^>]*checked/, "strict stays checked");
  } finally {
    for (const r of releases) r();
    await Promise.allSettled(held);
  }
});

// K17 (R4/n9, R7/n22): the result section of both tool pages can take focus after the form lands on #result,
// with no role and no script; K17b's rule for .answer>h2:focus removes the outline the way main:focus does. Since 3.318.8 the
// id and the tabindex are on the result's heading, and the section is named by it (Tek-1094).
test("K17: the result section of both tool pages takes focus", async () => {
  const v = await html("/llms-txt-validator?url=not_a_domain");
  // Codex no-slop A20 (2026-12-20): a refused address is answered next to the field, which takes focus, and has no result section.
  assert.ok(!v.includes('id="result"'), "a refused address has no result section");
  assert.match(v, /id="vurl"[^>]*aria-invalid="true"[^>]*autofocus/, "the field takes focus on load");
  assert.ok(v.includes('<p class="verr" id="vurl-err">'), "the reason is on the page next to the field");
  const own = await html("/llms-txt-validator?url=turva.dev");
  assert.ok(own.includes('<section class="sec answer" aria-labelledby="result"><h2 id="result" tabindex="-1">Result: '), "the validator's result");
  const p = await (await formPost({ url: "https://turva.dev/tools" })).text();
  assert.ok(p.includes('<section class="sec answer" aria-labelledby="result"><h2 id="result" tabindex="-1">'), "the parity result");
  assert.ok(!/(?:<section class="sec answer"|id="result")[^>]*role=/.test(v + own + p), "no role on the result");
});

// K15 (R7/n8): the blog search splits its query on any white space, so a pasted tab or no-break space separates words.
// The harness is the one sol-s2-headers.test.ts runs the filter with.
test("K15: the blog filter treats a tab and a no-break space as word breaks", async () => {
  const js = await (await get("/blog-filter.js")).text();
  const mk = (search: string) => ({ hidden: false, getAttribute: (n: string) => (n === "data-search" ? search : "Research") });
  const posts = [mk("cloudflare switches removed the etag"), mk("cloudflare runs the scanner"), mk("tla+ models")];
  const el = (): any => ({ hidden: true, textContent: "", value: "", addEventListener(this: any, t: string, fn: () => void) { this[t] = fn; }, querySelectorAll: () => [], focus() {} });
  const els: Record<string, any> = { bfilter: el(), bsearch: el(), bcount: el(), bempty: el(), bclear: el() };
  const doc = { getElementById: (id: string) => els[id], querySelectorAll: () => posts };
  new Function("document", "setTimeout", "clearTimeout", js)(doc, (fn: () => void) => { fn(); return 0; }, () => {});
  const search = (q: string) => { els.bsearch.value = q; els.bsearch.input(); return posts.map((p) => !p.hidden); };
  assert.deepEqual(search("etag\u00a0cloudflare"), [true, false, false], "a no-break space separates the words");
  assert.deepEqual(search("etag\tcloudflare"), [true, false, false], "a tab separates the words");
  assert.deepEqual(search(" \u00a0tla+ \t models\u00a0"), [false, false, true], "white space at the ends is not a word");
});

// The served WebMCP script, run with stubs that keep its click listener and its tools.
async function webmcp(pathname: string) {
  const page = await html("/");
  // Plain string splits on the served page's own exact tags; no regex tag filter (CodeQL js/bad-tag-filter).
  const script = page.split("<script>").slice(1).filter((s) => s.includes("</script>")).map((s) => s.split("</script>")[0]!).find((s) => s.includes("function readOwn"));
  assert.ok(script, "the home page carries the WebMCP script");
  let tools: Array<{ name: string; annotations?: { readOnlyHint?: boolean } }> = [];
  let click: (ev: object) => void = () => {};
  const fold = { open: false };
  const target = { closest: (sel: string) => (sel === "details.fold" ? fold : null) };
  const ctx = {
    navigator: { modelContext: { provideContext: (o: { tools: typeof tools }) => { tools = o.tools; } } },
    document: { readyState: "complete", addEventListener(t: string, fn: (ev: object) => void) { if (t === "click") click = fn; }, getElementById: (id: string) => (id === "active-security-testing" ? target : null), querySelectorAll() { return []; } },
    window: { location: { hash: "", pathname }, addEventListener() {} },
    location: {}, fetch: async () => new Response(""), AbortSignal: { timeout: () => ({}) }, TextEncoder, URL, console
  };
  new Function("navigator", "document", "window", "location", "fetch", "AbortSignal", script!)(ctx.navigator, ctx.document, ctx.window, ctx.location, ctx.fetch, ctx.AbortSignal);
  const clickLink = (href: string) => { fold.open = false; click({ target: { closest: (sel: string) => (/^a\[href/.test(sel) ? { getAttribute: () => href } : null) } }); return fold.open; };
  return { tools, clickLink };
}

// K18 (R1/n5, R6/n27): clicking a link to a fold on the same page reopens a fold the reader closed, also when the link
// carries this page's path (/services#... on /services). A link to another page is left to the browser.
test("K18: a same-page link with its path reopens the fold, a link to another page does not", async () => {
  const w = await webmcp("/services");
  assert.equal(w.clickLink("#active-security-testing"), true, "a bare fragment");
  assert.equal(w.clickLink("/services#active-security-testing"), true, "this page's path and the fragment");
  assert.equal(w.clickLink("/legal#active-security-testing"), false, "another page's path");
  assert.equal(w.clickLink("/services"), false, "no fragment");
});

// Wave 3, CSS. Each rule is read from the served page that uses it.
const rules = (h: string, sel: string) => [...h.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) => m[1]!.split(",").map((s) => s.trim()).includes(sel)).map((m) => m[2]!);

// K4b (R3/n1): in the stacked card layout below 40em (640 px at the default text size) a row header is a block like the
// cells, so the row's name heads its card.
test("K4b: the stacked table lays out a row header as a block line", async () => {
  const h = await html("/blog/web-bot-auth-the-cloudflare-way");
  const r = rules(h, "table.stack th[scope=row]");
  assert.ok(r.length === 1 && /display:block/.test(r[0]!) && /border:0/.test(r[0]!) && /text-align:left/.test(r[0]!), "a block rule for the row header inside the 40em query: " + r.join(" | "));
  // Tek-1027 S2: the stacked layout's breakpoint is 40em, 640 px at the default text size.
  assert.ok(/@media \(max-width:40em\)\{[^]*table\.stack th\[scope=row\]\{/.test(h), "the rule sits in the stacked layout");
});

// K17b: the result heading that K17 made focusable shows no ring of its own, as main does. Since 3.316.9 the rule hangs on the class,
// because /nav.js can take the id off for a moment.
test("K17b: the focused result section has no outline on both tool pages", async () => {
  for (const p of ["/llms-txt-validator", "/markdown-parity-check"]) assert.ok(rules(await html(p), ".answer>h2:focus").some((r) => /outline:none/.test(r)), p);
});

// K19 (R4/n1, C2 N2): the two tool inputs' placeholders keep full opacity, as the blog search's does, also under prefers-contrast:more.
test("K19: the #vurl and #mpc-url placeholders carry opacity:1 in both rules", async () => {
  for (const p of ["/llms-txt-validator", "/markdown-parity-check"]) {
    const h = await html(p);
    for (const sel of ["#vurl::placeholder", "#mpc-url::placeholder"]) {
      const r = rules(h, sel);
      assert.ok(r.length >= 2, p + " " + sel + " has its base and its contrast rule");
      for (const x of r) assert.match(x, /opacity:1/, p + " " + sel + ": " + x);
    }
  }
});

// K20 (R7/n1): the More options summary draws its own +/- sign next to its words, the way the folds do since Tek-1006 P1.
test("K20: .popts>summary has a sign next to its text with an empty alternative text", async () => {
  const h = await html("/markdown-parity-check");
  assert.ok(rules(h, ".popts>summary::-webkit-details-marker").some((r) => /display:none/.test(r)), "the WebKit marker is hidden");
  const b = rules(h, ".popts>summary::before").join(";");
  assert.ok(b.includes('content:"+";content:"+" / "";') && /order:1/.test(b) && /flex:none/.test(b), "the closed sign after the words: " + b);
  assert.ok(rules(h, ".popts[open]>summary::before").some((r) => r.includes('content:"\\2212";content:"\\2212" / "";')), "the open sign");
  const s = rules(h, ".popts>summary").join(";");
  assert.match(s, /gap:\.5rem/, "a gap between the words and the sign");
  assert.ok(!/justify-content:space-between/.test(s), "the sign is not pushed to the far edge");
});

// K21 (R4/n4): a linked value in a key-value list is underlined, since its colour alone is 1.32:1 against the plain values (Tek-503).
test("K21: .kv a.v is underlined", async () => {
  const h = await html("/company");
  const r = rules(h, ".kv a.v").join(";");
  assert.match(r, /text-decoration:underline/, r);
});

// K22 (R7/n20): the date line's time elements do not break inside a date.
test("K22: .pagehead time keeps a date on one line", async () => {
  const h = await html("/guides/agent-readiness-audit");
  assert.ok(rules(h, ".pagehead time").some((r) => /white-space:nowrap/.test(r)), "the rule is served");
  assert.match(h, /<p class="date">[^<]*(?:<a [^>]*>[^<]*<\/a>)?[^<]*<time datetime="\d{4}-\d{2}-\d{2}">/, "the date line carries a time element");
});

// K18 (R6/n1, C2 N1): the five WebMCP tools that only read declare readOnlyHint; open_page navigates and does not.
test("K18: five WebMCP tools carry readOnlyHint, open_page does not", async () => {
  const { tools } = await webmcp("/");
  const ro = tools.filter((t) => t.annotations && t.annotations.readOnlyHint === true).map((t) => t.name).sort();
  assert.deepEqual(ro, ["get_company", "get_contact", "get_page", "get_services", "search_content"]);
  const open = tools.find((t) => t.name === "open_page");
  assert.ok(open && !open.annotations, "open_page has no annotation");
});

// K5 and K8 (R5/n2, R5/n8): guide prose writes a count without a thousands comma, a large one with a space, and a
// date as day, month and year. Prices keep their own form and are not read here.
test("K5, K8: the two guides write 1000, 10 000 and 31 August 2026", async () => {
  const seo = await md("/guides/seo-vs-agent-readiness");
  assert.ok(seo.includes("1000-row") && !seo.includes("1,000-row"), "1000-row");
  assert.ok(seo.includes("31 August 2026") && !seo.includes("August 31, 2026"), "the date reads day, month, year");
  const com = await md("/guides/agentic-commerce-readiness");
  assert.ok(com.includes("1000 characters") && com.includes("10 000 characters"), "1000 and 10 000");
  assert.ok(!/\d,000 characters/.test(com), "no thousands comma left in the character limits");
});

// K7 (R5/n6): the link to the auth.md post says what it leads to.
test("K7: the agent authentication guide links the auth.md post with descriptive text", async () => {
  const t = await md("/guides/agent-authentication");
  assert.ok(!/linked below/.test(t), "no 'linked below'");
  const m = t.match(/\[([^\]]+)\]\(\/blog\/two-auth-md-dialects\)/);
  assert.ok(m && /auth\.md/.test(m[1]), "the link text names the post's subject: " + (m ? m[1] : "no link"));
});

// K11 (R7/n23): the parity page's twin tells a reader to open the page, which the HTML page already is, so the
// HTML item says to use the field above, as the validator page does. The twin keeps its line.
test("K11: the parity page HTML points at the field above, the twin keeps the address", async () => {
  const h = await html("/markdown-parity-check");
  assert.ok(!h.includes("In a browser: open"), "the HTML page does not tell its reader to open itself");
  // Codex no-slop A17 (2026-12-20): the form is hidden in print, so the item no longer says where the field is.
  assert.match(h, /In a browser: enter the page address and press Check parity\./, "the HTML item names the action");
  assert.ok(!h.includes("in the field above"), "and no place");
  const t = await md("/markdown-parity-check");
  assert.ok(t.includes("In a browser: open https://turva.dev/markdown-parity-check"), "the twin keeps the address");
});

// K24 (P2, R6/n9, R4/n11): /tools names the source and package of every developer surface, and no two links on
// the list share the bare text GitHub.
test("K24: /tools For developers has three items with their package and source links", async () => {
  const sec = sectionOf(await md("/tools"), "For developers");
  const items = sec.split("\n").filter((l) => l.startsWith("- "));
  assert.equal(items.length, 3, "three developer items");
  for (const u of ["https://www.npmjs.com/package/turva-llms-txt-validator", "https://github.com/turva-dev/llms-txt-validator", "https://www.npmjs.com/package/markdown-parity-check", "https://github.com/turva-dev/markdown-parity-check", "https://github.com/turva-dev/turva-mcp"]) {
    assert.ok(sec.includes("](" + u + ")"), "links " + u);
  }
  assert.ok(!sec.includes("[GitHub]("), "no link whose whole text is GitHub");
});

// K25 (P3, R6/n2): the Web Bot Auth post links the four sources it names. The claims are unchanged (do-not-fix).
test("K25: the Web Bot Auth post links its four named sources", async () => {
  const t = await md("/blog/web-bot-auth-the-cloudflare-way");
  for (const u of ["https://datatracker.ietf.org/doc/html/draft-ietf-webbotauth-httpsig-protocol-01", "https://developers.cloudflare.com/bots/reference/bot-verification/web-bot-auth/", "https://datatracker.ietf.org/doc/html/draft-meunier-http-message-signatures-directory-03", "https://www.rfc-editor.org/rfc/rfc9421.html#appendix-B.2.6"]) {
    assert.ok(t.includes("](" + u + ")"), "links " + u);
  }
  // The dated correction note that closes the section is not an answer and keeps its own link.
  const answers = sectionOf(t, "Frequently asked").split("\n").filter((l) => l.trim() !== "" && !l.startsWith("Corrected "));
  assert.ok(answers.length >= 6 && !answers.some((l) => l.includes("](")), "the FAQ answers stay without links");
});

// K28 (P4, R1/n14): the audit sentence on both tool pages names the recorded AI answers, as /tools does.
test("K28: both tool pages' audit sentence names the recorded AI answers", async () => {
  for (const p of ["/llms-txt-validator", "/markdown-parity-check"]) {
    const t = await md(p);
    const s = t.split("\n").find((l) => l.startsWith("The [website and API audit](/agent-readiness-audit) measures")) || "";
    assert.match(s, /recorded AI answers/, p + ": " + s);
  }
});

// P5 (Erik 2026-12-14): ongoing advisory answers questions on a business day the same day and has no monthly limit
// on questions or change reviews; the cap of four reviews, its expiry and the over-baseline day rate are gone.
test("P5: the advisory terms carry no review cap and answer questions the same business day", async () => {
  const t = await md("/services");
  const sec = sectionOf(t, "Ongoing advisory");
  assert.ok(sec.length > 0, "the section exists");
  for (const gone of ["up to four", "unused reviews expire", "sets how many reviews"]) assert.ok(!sec.includes(gone), "gone: " + gone);
  assert.match(sec, /no monthly limit/, "no monthly limit is stated");
  // Tek-1010 replaced the same-business-day wording with three working hours; that test is below.
  assert.ok(!sec.includes("same business day"), "the same-business-day wording is gone (Tek-1010)");
  assert.match(sec, /A higher score or an AI mention is not guaranteed\./, "the no-guarantee sentence stays");
  const h = await html("/services");
  assert.ok(!/four reviews/.test(h), "the structured data carries no cap either");
  assert.match(h, /"description":"Monthly retainer[^"]*no monthly limit/, "the advisory JSON-LD states the missing limit");
});

// Tek-1010 (Erik 2026-12-14): advisory questions are answered within three working hours, 09:00 to 17:00
// Finnish time on business days; the clock resumes at 09:00 on the next business day, and a question that
// needs a measurement gets a first answer within those hours with the date of the full answer.
test("Tek-1010: the advisory answer time is three working hours with the clock rule and the long-question rule", async () => {
  const sec = sectionOf(await md("/services"), "Ongoing advisory");
  assert.match(sec, /answers to your questions by email or a shared document within three working hours, with no monthly limit on questions\./);
  assert.match(sec, /The three hours run from 09:00 to 17:00 Finnish time on business days, so a question sent at 16:00 is answered by 11:00 on the next business day\./);
  assert.match(sec, /gets a first answer within those three hours, with the date of the full answer\./);
  const h = await html("/services");
  assert.match(h, /"description":"Monthly retainer[^"]*a first answer to questions within three working hours between 09:00 and 17:00 Finnish time on business days/);
  assert.ok(!/same-business-day|same business day/i.test(h), "no surface of /services keeps the old wording");
});

import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "../src/worker.ts";

// Site 3.311.3 (Tek-1049, 2026-12-21): the six verified fixes of the sixth Codex UI run: F01, E05, A30, C03, F02 and F03.

const get = (path: string, init: RequestInit = {}, env: object = {}) => worker.fetch(new Request("https://turva.dev" + path, init), env);

type Stub = any;
const el = (attrs: Record<string, string> = {}, extra: object = {}): Stub => ({
  hidden: false, textContent: "", value: "", id: "", className: "", attrs: { ...attrs }, on: {} as Record<string, (e?: unknown) => void>,
  addEventListener(this: Stub, t: string, fn: (e?: unknown) => void) { this.on[t] = fn; },
  removeAttribute(this: Stub, n: string) { delete this.attrs[n]; },
  setAttribute(this: Stub, n: string, v: string) { this.attrs[n] = v; },
  getAttribute(this: Stub, n: string) { return this.attrs[n] ?? null; },
  focus(this: Stub, opts?: unknown) { this.focused = (this.focused || 0) + 1; this.focusOpts = opts; },
  ...extra
});

test("F01: a history step back re-reads ?q= and ?kind= and returns the list, the field and the buttons to what the address names", async () => {
  const js = await (await get("/blog-filter.js")).text();
  const mk = (kind: string, search: string) => ({ hidden: false, getAttribute: (n: string) => (n === "data-search" ? search : kind), getBoundingClientRect: () => ({ top: 400, bottom: 460 }) });
  const posts = [mk("Research", "cloudflare etag"), mk("Build notes", "tla models")];
  const kinds = ["", "Research", "Build notes"].map((k) => el({ "data-kind": k }));
  const e = (): Stub => el({}, { hidden: true, querySelectorAll: () => [] });
  const els: Record<string, Stub> = { bfilter: el({}, { hidden: true, querySelectorAll: () => kinds }), bsearch: e(), bcount: e(), bempty: e(), bclear: e(), bprint: e() };
  const loc = { search: "", pathname: "/blog", hash: "" };
  const written: string[] = [];
  const hist = { replaceState(_a: unknown, _b: string, u: string) { written.push(u); loc.search = u.includes("?") ? u.slice(u.indexOf("?")) : ""; } };
  const win: Stub = { on: {} as Record<string, (e?: any) => void>, addEventListener(t: string, fn: (e?: any) => void) { this.on[t] = fn; } };
  new Function("document", "location", "history", "window", "setTimeout", "clearTimeout", js)(
    { getElementById: (id: string) => els[id], querySelectorAll: () => posts }, loc, hist, win, (fn: () => void) => { fn(); return 1; }, () => {});
  assert.equal(typeof win.on.popstate, "function", "a popstate listener is registered");
  // The visitor filters by kind and by search; the entry the page stands on is rewritten.
  kinds[1].on.click();
  els.bsearch.value = "etag";
  els.bsearch.on.input();
  assert.equal(loc.search, "?kind=Research&q=etag");
  assert.deepEqual(posts.map((p) => p.hidden), [false, true]);
  // A step back lands on an entry whose address names no filter.
  loc.search = "";
  win.on.popstate({});
  assert.deepEqual(posts.map((p) => p.hidden), [false, false], "every article is listed again");
  assert.equal(els.bsearch.value, "", "the field is emptied");
  assert.equal(kinds[0].getAttribute("aria-pressed"), "true", "the All button is pressed");
  assert.equal(kinds[1].getAttribute("aria-pressed"), "false");
  assert.equal(els.bcount.textContent, "2 articles.");
  // A step to an entry that names a filter sets it.
  loc.search = "?q=tla&kind=Build+notes";
  win.on.popstate({});
  assert.equal(els.bsearch.value, "tla");
  assert.equal(kinds[2].getAttribute("aria-pressed"), "true");
  assert.deepEqual(posts.map((p) => p.hidden), [true, false]);
  // The address already matches what the page shows, so the step writes nothing and cannot start a loop.
  const before = written.length;
  win.on.popstate({});
  assert.equal(written.length, before, "remember() is a no-op on a matching address");
  // An unknown kind resets to the default.
  loc.search = "?kind=Nope";
  win.on.popstate({});
  assert.equal(kinds[0].getAttribute("aria-pressed"), "true");
  assert.deepEqual(posts.map((p) => p.hidden), [false, false]);
});

// Site 3.311.4 (Codex round 7, E05 and G01): the earlier E05 test here answered for any selector that held the text nav.toc, so it
// passed while the script matched none of the 26 contents links of the sample report (a plain list, not nav.toc) and none of the
// /services#x links of the service cards. These tests build their links from the HTML the Worker really serves and match them with
// the selector the served nav.js really holds, so a selector or a same-document test that misses the real structure fails them.
type Page = { url: string; html: string; links: Stub[]; headings: Record<string, Stub> };

const regionsOf = (html: string, open: RegExp, close: string): [number, number][] => {
  const out: [number, number][] = [];
  const re = new RegExp(open.source, "g");
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    const end = html.indexOf(close, m.index);
    if (end < 0) break;
    out.push([m.index, end]);
  }
  return out;
};
const within = (regions: [number, number][], at: number) => regions.some(([a, b]) => at > a && at < b);

// Understands exactly the selector shapes the script uses: "<scope> a[href^='#']" and "<scope> a[href*='#']" with the scopes
// main, main table and nav.toc. Anything else throws, so a new selector shape cannot pass by accident.
function matches(sel: string, l: Stub): boolean {
  return sel.split(",").some((part) => {
    const m = /^\s*(.*?)\s*a\[href([\^*])='#'\]\s*$/.exec(part);
    if (!m) throw new Error("the stub does not know the selector part: " + part);
    const hrefOk = m[2] === "^" ? l.raw.startsWith("#") : l.raw.includes("#");
    let scopeOk: boolean;
    if (m[1] === "main") scopeOk = l.inMain;
    else if (m[1] === "main table") scopeOk = l.inMain && l.inTable;
    else if (m[1] === "nav.toc") scopeOk = l.inToc;
    else throw new Error("the stub does not know the scope: " + m[1]);
    return hrefOk && scopeOk;
  });
}

async function loadPage(path: string): Promise<Page> {
  const url = "https://turva.dev" + path;
  const html = await (await get(path)).text();
  const main = regionsOf(html, /<main\b/, "</main>");
  const tables = regionsOf(html, /<table\b/, "</table>");
  const toc = regionsOf(html, /<nav\b[^>]*class="[^"]*\btoc\b[^"]*"/, "</nav>");
  const links: Stub[] = [];
  const re = /<a\b([^>]*)>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    const h = /\bhref="([^"]*)"/.exec(m[1]);
    if (!h) continue;
    const raw = h[1].replace(/&amp;/g, "&");
    const abs = new URL(raw, url);
    const link: Stub = el({ href: raw }, {
      raw, href: abs.href, hash: abs.hash, at: m.index,
      inMain: within(main, m.index), inTable: within(tables, m.index), inToc: within(toc, m.index),
      getBoundingClientRect: () => ({ top: 100, bottom: 120 }),
      scrollIntoView(this: Stub, o?: unknown) { this.scrolled = o; }
    });
    link.closest = (sel: string) => (matches(sel, link) ? link : null);
    links.push(link);
  }
  const headings: Record<string, Stub> = {};
  const hre = /<h([1-6])\b[^>]*\bid="([^"]+)"/g;
  while ((m = hre.exec(html))) {
    if (!within(main, m.index)) continue;
    const hd: Stub = el({}, { tagName: "H" + m[1], closest: (s: string) => (s === "main" ? {} : null) });
    headings[m[2]] = hd;
  }
  return { url, html, links, headings };
}

// One browser tab on the page: history entries with their state, the location, a frame queue and the served nav.js running on it.
async function session(page: Page, startHash = "") {
  const loc: Stub = { href: page.url + startHash, hash: startHash };
  const entries: { state: unknown; hash: string }[] = [{ state: null, hash: startHash }];
  let idx = 0;
  let frames: (() => void)[] = [];
  const doc: Stub = {
    on: {} as Record<string, (e?: any) => void>, hasFocus: () => true, querySelector: () => null, documentElement: { clientHeight: 800 },
    getElementById: (id: string) => page.headings[id] || null,
    addEventListener(t: string, fn: (e?: any) => void) { this.on[t] = fn; },
    querySelectorAll: (sel: string) => page.links.filter((l) => matches(sel, l))
  };
  const win: Stub = { on: {} as Record<string, (e?: any) => void>, innerHeight: 800, addEventListener(t: string, fn: (e?: any) => void) { this.on[t] = fn; } };
  const hist: Stub = { replaceState(s: unknown) { entries[idx].state = s; } };
  Object.defineProperty(hist, "state", { get: () => entries[idx].state });
  const js = await (await get("/nav.js")).text();
  new Function("document", "window", "history", "location", "requestAnimationFrame", js)(doc, win, hist, loc, (fn: () => void) => { frames.push(fn); });
  const settle = () => { for (let i = 0; i < 2; i++) { const run = frames; frames = []; run.forEach((f) => f()); } };
  const click = (link: Stub, extra: object = {}) => {
    doc.on.click({ target: link, button: 0, ...extra });
    // What the browser does with a plain click on a link of this page: a new entry whose fragment is the link's.
    const plain = Object.keys(extra).length === 0 && link.hash.length >= 2 && link.href.split("#")[0] === page.url;
    if (!plain) return;
    entries.length = idx + 1;
    entries.push({ state: null, hash: link.hash });
    idx++;
    loc.hash = link.hash;
    loc.href = page.url + link.hash;
  };
  const back = () => {
    idx--;
    loc.hash = entries[idx].hash;
    loc.href = page.url + loc.hash;
    win.on.popstate({ state: entries[idx].state });
  };
  return { doc, win, hist, loc, js, click, back, settle, frames: () => frames.length, entries: () => entries, state: () => entries[idx].state };
}

// Picks the LAST in-page match of a target. Since 3.311.5 the sample report links F1 and F9 in four tables (the fix order,
// two evidence tables and the follow-up column of the error table), so for an in-table filter this is the link of the last
// table, not the one of the fix-order table. Contents links (not in a table) are unique per target.
const lastLink = (page: Page, raw: string, test: (l: Stub) => boolean = () => true) => {
  const all = page.links.filter((l) => l.raw === raw && test(l));
  assert.ok(all.length > 0, "the page has a link " + raw);
  return all[all.length - 1];
};
const contentsLinks = (page: Page) => {
  const from = page.html.indexOf('<h2 id="contents">');
  assert.ok(from > 0, "the sample report has its Contents heading");
  const to = page.html.indexOf("</ul>", from);
  return page.links.filter((l) => l.at > from && l.at < to);
};

test("E05: every one of the 26 contents links of the real sample report is stored on a click, and links of other pages are not", async () => {
  const page = await loadPage("/samples/audit-report");
  const toc = contentsLinks(page);
  assert.equal(toc.length, 26, "the contents list has 26 links");
  assert.ok(toc.every((l) => l.inMain && !l.inToc && !l.inTable), "they sit in a plain list in main, not in nav.toc and not in a table");
  for (const l of toc) {
    const t = await session(page);
    t.click(l);
    const stored = (t.entries()[0].state as any)?.tblLink;
    assert.ok(stored && stored.href === l.hash, "the contents link " + l.raw + " is stored by its fragment");
  }
  const t = await session(page);
  const tableLinks = page.links.filter((l) => l.inTable && l.raw.startsWith("#") && l.hash.length >= 2);
  assert.ok(tableLinks.length >= 20, "the F references of the tables are there");
  for (const l of tableLinks) { const u = await session(page); u.click(l); assert.ok((u.entries()[0].state as any)?.tblLink, "table link " + l.raw); }
  // The skip link sits before main and the footer's address belongs to another site: neither is matched.
  const skip = page.links.find((l) => l.raw === "#main")!;
  const outside = page.links.find((l) => !l.inMain && l.raw.includes("#") && l.raw !== "#main")!;
  for (const l of [skip, outside]) { const u = await session(page); u.click(l); assert.equal(u.entries()[0].state, null, l.raw + " is not stored"); }
  assert.equal(t.doc.querySelectorAll("main a[href*='#'], nav.toc a[href*='#']").includes(skip), false);
});

test("G01: the service cards of /services, whose links read /services#x, are stored, and a link to another page is not", async () => {
  const page = await loadPage("/services");
  const cards = page.links.filter((l) => l.raw.startsWith("/services#") && l.inMain);
  assert.ok(cards.length >= 9, "five card links and the in-text links are on the page: " + cards.length);
  for (const l of cards) {
    const t = await session(page);
    t.click(l);
    const stored = (t.entries()[0].state as any)?.tblLink;
    assert.ok(stored && stored.href === l.hash, l.raw + " is stored");
  }
  const other = page.links.filter((l) => l.raw.startsWith("/legal#") && l.inMain);
  assert.ok(other.length >= 3, "the page links into /legal fragments");
  for (const l of other) { const t = await session(page); t.click(l); assert.equal(t.entries()[0].state, null, l.raw + " leads to another page and is left alone"); }
  // The two cards that share a fragment are told apart by their place among the links with it.
  const same = page.links.filter((l) => l.raw === "/services#active-security-testing" && l.inMain);
  assert.ok(same.length >= 4, "one fragment, several links");
  const t = await session(page);
  t.click(same[2]);
  assert.deepEqual((t.entries()[0].state as any).tblLink, { href: "#active-security-testing", at: 2 });
});

test("E05 and G01: a chain of three links on the sample report restores focus at every back step, after two frames and without scrolling", async () => {
  const page = await loadPage("/samples/audit-report");
  const toc = lastLink(page, "#fixes-owners-and-estimated-effort", (l) => !l.inTable);
  const f1 = lastLink(page, "#f1-product-prices-and-availability-disagree-across-the-page-structured-data-and-api", (l) => l.inTable);
  const f9 = lastLink(page, "#f9-correct-the-published-address", (l) => l.inTable);
  const t = await session(page);
  t.click(toc);
  t.click(f1);
  t.click(f9);
  t.back();
  assert.equal(f9.focused, undefined, "WebKit can hold its own starting point for one frame, so nothing is focused yet");
  t.settle();
  assert.equal(f9.focused, 1, "first back: the last finding link");
  assert.deepEqual(f9.focusOpts, { preventScroll: true });
  t.back();
  t.settle();
  assert.equal(f1.focused, 1, "second back: the F1 link");
  t.back();
  t.settle();
  assert.equal(toc.focused, 1, "third back: the contents link");
  assert.deepEqual(toc.focusOpts, { preventScroll: true });
  assert.equal(f9.focused, 1);
  assert.equal(f1.focused, 1);
  assert.equal(toc.scrolled, undefined, "a link on the screen is not scrolled");
});

test("G01: the same chain on /services returns to the card that was used", async () => {
  const page = await loadPage("/services");
  const first = page.links.find((l) => l.raw === "/services#implementation" && l.inMain)!;
  const second = page.links.find((l) => l.raw === "/services#ongoing-advisory" && l.inMain)!;
  const t = await session(page);
  t.click(first);
  t.click(second);
  t.back();
  t.settle();
  assert.equal(second.focused, 1);
  t.back();
  t.settle();
  assert.equal(first.focused, 1);
  assert.deepEqual(first.focusOpts, { preventScroll: true });
});

test("E05: a link that is partly off the screen is scrolled to the middle after the focus, and a link on the screen is not", async () => {
  const page = await loadPage("/samples/audit-report");
  const l = lastLink(page, "#f2-offer-markdown-alongside-html", (x) => x.inTable);
  l.getBoundingClientRect = () => ({ top: -40, bottom: -10 });
  const t = await session(page);
  t.click(l);
  t.back();
  t.settle();
  assert.equal(l.focused, 1);
  assert.deepEqual(l.focusOpts, { preventScroll: true });
  assert.deepEqual(l.scrolled, { block: "center" });
});

test("E05: a link to another page, a bare #, a modified click and a click outside main store nothing", async () => {
  const page = await loadPage("/samples/audit-report");
  const real = page.links.find((l) => l.raw === "#scope-limits")!;
  const bare: Stub = el({ href: "#" }, { raw: "#", href: page.url + "#", hash: "", inMain: true, inTable: false, inToc: false, closest: (_s: string) => bare });
  const foreign: Stub = el({ href: "/agent-readiness-audit#x" }, { raw: "/agent-readiness-audit#x", href: "https://turva.dev/agent-readiness-audit#x", hash: "#x", inMain: true, inTable: false, inToc: false, closest: (_s: string) => foreign });
  const t = await session(page);
  t.click(foreign);
  t.click(bare);
  assert.equal(t.entries()[0].state, null, "a link of another document and a bare # leave the entry alone");
  t.click(real, { ctrlKey: true });
  t.click(real, { metaKey: true });
  t.click(real, { shiftKey: true });
  t.click(real, { altKey: true });
  t.click(real, { button: 1 });
  t.click(real, { defaultPrevented: true });
  assert.equal(t.entries()[0].state, null, "modified, middle-button and prevented clicks store nothing");
  t.click(real);
  assert.deepEqual((t.entries()[0].state as any).tblLink, { href: "#scope-limits", at: 0 });
});

test("E05: an entry that kept no link gives focus to its fragment heading inside main, and to nothing else", async () => {
  const page = await loadPage("/samples/audit-report");
  const id = "f9-correct-the-published-address";
  assert.ok(page.headings[id], "the F9 heading is in main");
  const t = await session(page, "#" + id);
  t.win.on.popstate({ state: null });
  assert.equal(page.headings[id].focused, undefined, "after one frame nothing yet");
  t.settle();
  assert.equal(page.headings[id].focused, 1);
  assert.deepEqual(page.headings[id].focusOpts, { preventScroll: true });
  assert.equal(page.headings[id].attrs.tabindex, "-1");
  // A fragment that names something other than a heading in main moves nothing.
  const div: Stub = el({}, { tagName: "DIV", closest: () => ({}) });
  const outside: Stub = el({}, { tagName: "H2", closest: () => null });
  t.doc.getElementById = (x: string) => (x === "box" ? div : x === "out" ? outside : null);
  for (const h of ["#box", "#out", "#missing", "", "#%E0%A4%A"]) {
    t.loc.hash = h;
    t.win.on.popstate({ state: null });
    t.settle();
  }
  assert.equal(div.focused, undefined);
  assert.equal(outside.focused, undefined);
});

test("A30: the rate-limit post closes with its own next step and a post outside the map keeps the shared one", async () => {
  const own = await (await get("/blog/enforcing-the-rate-limit-i-advertised")).text();
  const aside = /<aside class="next">([\s\S]*?)<\/aside>/.exec(own);
  assert.ok(aside, "the post has a next step");
  assert.ok(aside![1].includes("My audit reads what your site publishes for automated clients. It does not read your code."));
  assert.ok(!aside![1].includes("Need this checked on your own site?"));
  assert.ok(aside![1].includes('href="/agent-readiness-audit"') && aside![1].includes('href="/samples/audit-report"'), "both links stay");
  const openHack = await (await get("/blog/what-a-source-scanner-skipped-in-my-repos")).text();
  assert.equal(/<aside class="next">([\s\S]*?)<\/aside>/.exec(openHack)![1], aside![1], "the same ending as the OpenHack post");
  const other = await (await get("/blog/html-and-markdown-can-disagree")).text();
  assert.ok(/<aside class="next">([\s\S]*?)<\/aside>/.exec(other)![1].includes("Need this checked on your own site?"));
});

test("C03: the acceptance section of the sample report says the example is invented, on the page and in the twin", async () => {
  for (const path of ["/samples/audit-report", "/samples/audit-report.md"]) {
    const text = (await (await get(path)).text()).replace(/\s+/g, " ");
    assert.ok(text.includes("In this invented example, when turva.dev does the fixes, the acceptance tests of F1 to F7 and F9 are run on the day it declares the work done"), path);
    assert.ok(!text.includes("When turva.dev does the fixes, the acceptance tests of F1 to F7"), path);
  }
});

test("F02: the tools page shows the MCP address as code and keeps the server card link", async () => {
  const html = await (await get("/tools")).text();
  assert.ok(html.includes("<code>https://mcp.turva.dev/mcp</code>"), "the address is inline code");
  assert.ok(!html.includes('<a href="https://mcp.turva.dev/mcp"'), "no link to the endpoint");
  assert.ok(html.includes('<a href="/.well-known/mcp/server-card.json">https://turva.dev/.well-known/mcp/server-card.json</a>'), "the server card link stays");
  const twin = await (await get("/tools.md")).text();
  assert.ok(twin.includes("The read-only MCP endpoint is `https://mcp.turva.dev/mcp`. It uses Streamable HTTP"), "the twin carries the same code span");
});

test("F03: the MCP server acceptance check allows the writes the written scope names", async () => {
  for (const path of ["/services", "/services.md"]) {
    const text = (await (await get(path)).text()).replace(/\s+/g, " ");
    assert.ok(text.includes("confirm that the interface exposes only the operations in the written scope and compare the server card with the running endpoint"), path);
    assert.ok(!text.includes("exposes no write capability"), path);
  }
});

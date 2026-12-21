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
  const mk = (kind: string, search: string) => ({ hidden: false, getAttribute: (n: string) => (n === "data-search" ? search : kind) });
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

test("E05: a chain of contents link, fix order link and two finding links restores focus at every one of three back steps", async () => {
  const toc = el({ href: "#fix-order" }), fix = el({ href: "#f1" }), f1 = el({ href: "#f9" });
  const tocLinks = [toc], tableLinks = [fix, f1];
  const inToc = (sel: string) => sel.includes("nav.toc a[href^='#']");
  const doc: Stub = {
    on: {} as Record<string, (e?: any) => void>, hasFocus: () => true, querySelector: () => null,
    addEventListener(t: string, fn: (e?: any) => void) { this.on[t] = fn; },
    querySelectorAll: (sel: string) => (inToc(sel) ? [...tocLinks, ...tableLinks] : tableLinks)
  };
  const win: Stub = { on: {} as Record<string, (e?: any) => void>, addEventListener(t: string, fn: (e?: any) => void) { this.on[t] = fn; } };
  const entries: { state: unknown }[] = [{ state: null }];
  let idx = 0;
  const hist: Stub = { replaceState(s: unknown) { entries[idx].state = s; } };
  Object.defineProperty(hist, "state", { get: () => entries[idx].state });
  new Function("document", "window", "history", await (await get("/nav.js")).text())(doc, win, hist);
  const clickOn = (link: Stub) => {
    const closest = (sel: string) => (tocLinks.includes(link) ? (inToc(sel) ? link : null) : link);
    doc.on.click({ target: { closest }, button: 0 });
    entries.length = idx + 1;
    entries.push({ state: null });
    idx++;
  };
  const back = () => { idx--; win.on.popstate({ state: entries[idx].state }); };
  clickOn(toc);
  clickOn(fix);
  clickOn(f1);
  back();
  assert.equal(f1.focused, 1, "first back: the last finding link");
  back();
  assert.equal(fix.focused, 1, "second back: the fix order link");
  back();
  assert.equal(toc.focused, 1, "third back: the contents link");
  assert.deepEqual(toc.focusOpts, { preventScroll: true });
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

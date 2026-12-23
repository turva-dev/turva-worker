import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import worker from "../src/worker.ts";

// Site 3.311.2 (Tek-1048, 2026-12-21): the six verified fixes of the fifth Codex UI run: E03, E04, E05, A30, C03 and A18.

const get = (path: string, init: RequestInit = {}, env: object = {}) => worker.fetch(new Request("https://turva.dev" + path, init), env);
const limiter = () => ({ async limit() { return { success: true }; } });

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

test("E03: a capped parity result with the JSON report embedded tells a printing reader to open the report first", async () => {
  const res = await worker.fetch(new Request("https://turva.dev/markdown-parity-check", {
    method: "POST",
    headers: { accept: "text/html", "content-type": "application/x-www-form-urlencoded", "cf-connecting-ip": "203.0.113.9" },
    body: new URLSearchParams({ url: "https://turva.dev/samples/audit-report", markdown_url: "https://turva.dev/services.md" }).toString()
  }), { PARITY_LIMITER: limiter() });
  const html = await res.text();
  assert.ok(/Showing the first 200 of \d+ findings\./.test(html), "the result is capped");
  assert.ok(html.includes('id="mpc-json"'), "the JSON report is embedded");
  assert.ok(html.includes('findings. <span id="mpc-more">The JSON report below lists all of them. Open it before printing to include them.</span></p>'), "the embedded form carries the printing sentence, which the print rule leaves out by its id");
  const src = readFileSync(new URL("../src/worker.ts", import.meta.url), "utf8");
  assert.ok(src.includes('"The JSON report lists all of them. Request it with Accept: application/json."'), "the non-embedded form is unchanged");
});

test("E04: the example link keeps its words together beside the button", async () => {
  const page = await (await get("/markdown-parity-check")).text();
  assert.ok(page.includes(".pform #mpc-example+a{display:inline-block;}"), "the rule exists");
  assert.match(page, /id="mpc-example"[^>]*>Fill in an example and reset options<\/button> <a href="\/blog\/html-and-markdown-can-disagree">What the example found on 11 September 2026<\/a>/, "the rule reaches that one link: the next element sibling of the button");
  assert.equal(page.split("#mpc-example+a").length - 1, 1, "the selector appears once");
});

function navRun(links: Stub[], withHistory = true) {
  const doc: Stub = { on: {} as Record<string, (e?: any) => void>, querySelector: () => null, querySelectorAll: () => links, addEventListener(t: string, fn: (e?: any) => void) { this.on[t] = fn; }, hasFocus: () => true };
  const win: Stub = { on: {} as Record<string, (e?: any) => void>, addEventListener(t: string, fn: (e?: any) => void) { this.on[t] = fn; } };
  const hist: Stub = { state: null, calls: [] as unknown[][], replaceState(s: unknown, t: string) { this.calls.push([s, t]); this.state = s; } };
  // Site 3.311.4: the script resolves each link against the page's own address, so the stub carries a location.
  const loc = { href: "https://turva.dev/samples/audit-report", hash: "" };
  return { doc, win, hist, run: async () => { const js = await (await get("/nav.js")).text(); new Function("document", "window", "history", "location", js)(doc, win, withHistory ? hist : undefined, loc); } };
}

test("E05: a click on a table fragment link stores its identity and popstate returns focus to it without scrolling", async () => {
  const at = (hash: string) => ({ href: "https://turva.dev/samples/audit-report" + hash, hash });
  const a0 = el({ href: "#f1" }, at("#f1")), a1 = el({ href: "#f2" }, at("#f2")), a2 = el({ href: "#f1" }, at("#f1"));
  const t = navRun([a0, a1, a2]);
  await t.run();
  assert.equal(typeof t.doc.on.click, "function", "a click listener is registered");
  assert.equal(typeof t.win.on.popstate, "function", "a popstate listener is registered");
  // A click elsewhere on the page stores nothing.
  t.doc.on.click({ target: { closest: () => null }, button: 0 });
  assert.equal(t.hist.calls.length, 0);
  // A modified click stores nothing.
  t.doc.on.click({ target: { closest: () => a2 }, button: 0, ctrlKey: true });
  assert.equal(t.hist.calls.length, 0);
  // The second link with the same href is identified by its href and its place among its equals.
  t.doc.on.click({ target: { closest: () => a2 }, button: 0 });
  assert.equal(t.hist.calls.length, 1);
  assert.deepEqual(t.hist.calls[0][0], { tblLink: { href: "#f1", at: 1 } });
  assert.equal(t.hist.calls[0][1], "");
  assert.equal(t.hist.calls[0].length, 2, "no address is passed, so the URL is untouched");
  t.win.on.popstate({ state: { tblLink: { href: "#f1", at: 1 } } });
  assert.equal(a2.focused, 1, "focus returns to the link that was used");
  assert.deepEqual(a2.focusOpts, { preventScroll: true });
  assert.equal(a0.focused, undefined, "and not to the first link with the same href");
  t.win.on.popstate({ state: null });
  t.win.on.popstate({ state: { other: 1 } });
  assert.equal(a2.focused, 1, "an entry without the stored identity moves nothing");
});

test("E05: the block stays out of the way of a document or window without the needed parts", async () => {
  const bare = { querySelector: () => null, addEventListener() {}, hasFocus: () => true };
  new Function("document", "window", "history", await (await get("/nav.js")).text())(bare, { addEventListener() {} }, undefined);
  const t = navRun([], false);
  await t.run();
  assert.equal(t.doc.on.click, undefined, "without history.replaceState no listener is added");
  const js = await (await get("/nav.js")).text();
  assert.ok(!js.includes("`") && !js.includes("${"), "no template residue in the served script");
});

test("A30: the OpenHack post closes with its own next step and the other posts keep the shared one", async () => {
  const own = await (await get("/blog/what-a-source-scanner-skipped-in-my-repos")).text();
  const aside = /<aside class="next">([\s\S]*?)<\/aside>/.exec(own);
  assert.ok(aside, "the post has a next step");
  assert.ok(aside![1].includes("My audit reads what your site publishes for automated clients. It does not read your code."));
  assert.ok(!aside![1].includes("Need this checked on your own site?"));
  assert.ok(aside![1].includes('href="/agent-readiness-audit"') && aside![1].includes('href="/samples/audit-report"'), "both links stay");
  const other = await (await get("/blog/html-and-markdown-can-disagree")).text();
  const otherAside = /<aside class="next">([\s\S]*?)<\/aside>/.exec(other);
  assert.ok(otherAside && otherAside[1].includes("Need this checked on your own site?"), "another post keeps the shared next step");
  assert.ok(!otherAside![1].includes("My audit reads what your site publishes"));
});

test("C03: the sample report says its measurements are those of an invented example, on the page and in the twin", async () => {
  for (const path of ["/samples/audit-report", "/samples/audit-report.md"]) {
    const text = await (await get(path)).text();
    assert.ok(text.includes("What this invented example measured, in this order."), path);
    assert.ok(!text.includes("What was measured, in this order."), path);
  }
});

test("A18: the field is described by the log sentence on every page, after the error when there is one", async () => {
  const plain = await (await get("/llms-txt-validator")).text();
  assert.ok(plain.includes('<p class="fine" id="vurl-log">The address you enter is part of the request URL'), "the log sentence has the id");
  const inputOf = (html: string) => html.match(/<input[^>]*id="vurl"[^>]*>/)![0];
  assert.ok(inputOf(plain).includes('aria-describedby="vurl-log"') && !inputOf(plain).includes("vurl-err"));
  const bad = await (await get("/llms-txt-validator?url=not_a_domain")).text();
  assert.ok(inputOf(bad).includes('aria-describedby="vurl-err vurl-log"'), "the error id comes first, then the log sentence");
  assert.equal(bad.split('id="vurl-log"').length - 1, 1, "the id is on the page once");
});

test("A18: editing the address drops the error id from aria-describedby and keeps the log sentence", async () => {
  const js = await (await get("/llms-txt-validator.js")).text();
  const err = el({}, { textContent: "That does not look like a public domain name." });
  const result = el();
  result.contains = (n: unknown) => n === err;
  const submit = el({}, { textContent: "Check llms.txt" });
  const form = el({}, { querySelector: () => submit });
  const input = el({ "aria-invalid": "true", "aria-describedby": "vurl-err vurl-log" }, { form });
  const els: Record<string, Stub> = { vurl: input, "vurl-err": err, result };
  const win = { on: {} as Record<string, () => void>, addEventListener(t: string, fn: () => void) { this.on[t] = fn; } };
  new Function("document", "window", "setTimeout", "clearTimeout", js)({ getElementById: (id: string) => els[id] || null }, win, () => 1, () => {});
  input.on.input();
  assert.equal(input.getAttribute("aria-describedby"), "vurl-log");
  assert.equal(input.getAttribute("aria-invalid"), null);
  assert.equal(err.textContent, "");
});

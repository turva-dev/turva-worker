import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "../src/worker.ts";

// Site 3.311.6 (Codex round 9, Tek-1052): I01 a press after an edit asks again about what is still missing and names every missing
// field, I02 the blocked press opens a closed More options and the load refocus keeps the focus on the first owed field, I03 the
// OpenAPI description of how the parity POST picks its answer is true for wildcard ranges, I04 history steps to a card or a section
// fragment give focus to the heading inside it.

const get = (path: string, init: RequestInit = {}, env: object = {}) => worker.fetch(new Request("https://turva.dev" + path, init), env);

type Stub = any;
function parityTab(opts: { refused: boolean; store?: Record<string, string>; values?: Record<string, string>; js?: (s: string) => string }) {
  const store: Record<string, string> = { ...(opts.store || {}) };
  const sessionStorage = {
    getItem: (k: string) => (k in store ? store[k] : null),
    setItem: (k: string, v: string) => { store[k] = v; },
    removeItem: (k: string) => { delete store[k]; }
  };
  const focusLog: string[] = [];
  const els: Record<string, Stub> = {};
  const parent: Stub = { insertBefore(n: Stub) { els[n.id] = n; } };
  const el = (id: string, attrs: Record<string, string> = {}, extra: object = {}): Stub => {
    const e: Stub = {
      id, hidden: false, textContent: "", value: "", className: "", attrs: { ...attrs }, on: {} as Record<string, (ev?: unknown) => void>,
      parentNode: parent, nextSibling: null,
      addEventListener(t: string, fn: (ev?: unknown) => void) { this.on[t] = fn; },
      removeAttribute(n: string) { delete this.attrs[n]; },
      setAttribute(n: string, v: string) { this.attrs[n] = v; },
      getAttribute(n: string) { return this.attrs[n] ?? null; },
      focus() { focusLog.push(this.id); },
      ...extra
    };
    if (id) els[id] = e;
    return e;
  };
  const v = opts.values || {};
  const details = el("popts", {}, { open: false });
  const form = el("mpc-form", opts.refused ? { "data-refused": "1" } : {}, { querySelector: (s: string) => (s === "details.popts" ? details : null) });
  el("mpc-status"); el("mpc-submit", {}, { textContent: "Check parity" });
  el("mpc-url", {}, { value: v.url || "" }); el("mpc-markdownUrl", {}, { value: v.md || "" }); el("mpc-selector", {}, { value: v.sel || "" });
  el("mpc-strict", {}, { checked: false }); el("mpc-fm-keep", {}, { checked: true }); el("mpc-fm-strip", {}, { checked: false });
  el("mpc-example", { "data-url": "https://turva.dev/samples/audit-report" }, { hidden: true });
  const body: Stub = { id: "" };
  const root: Stub = { id: "" };
  const doc: Stub = { getElementById: (id: string) => els[id] || null, createElement: () => el(""), activeElement: body, body, documentElement: root, readyState: "loading" };
  const win: Stub = { on: {} as Record<string, (e?: any) => void>, sessionStorage, addEventListener(t: string, fn: (e?: any) => void) { this.on[t] = fn; } };
  let prevented = 0;
  const submit = () => form.on.submit({ preventDefault() { prevented++; } });
  const run = async () => {
    const js = await (await get("/markdown-parity-check.js")).text();
    const source = opts.js ? opts.js(js) : js;
    new Function("document", "window", "navigator", "setTimeout", "clearTimeout", source)(doc, win, {}, () => 1, () => {});
  };
  return { els, win, doc, body, root, store, details, form, focusLog, run, submit, prevented: () => prevented, el };
}

const OWED_MD = "The Markdown URL was not kept. Enter it again, or press Check parity again to use the page address.";
const OWED_SEL = "The CSS selector was not kept. Enter it again, or press Check parity again to use the default content area.";
const OWED_BOTH = "The Markdown URL and the CSS selector were not kept. Enter them again, or press Check parity again to use the page address and the default content area.";
const recent = (extra: object) => JSON.stringify({ t: Date.now() - 60000, u: "https://turva.dev/tools", s: false, f: false, ...extra });
const BOTH = { "mpc-last": recent({ dm: 1, dx: 1 }) };

// ---------------------------------------------------------------------------------------------------------------------------
// I01
test("I01: press, fill one owed field, press: the second press is blocked again and names the field that is still missing", async () => {
  const t = parityTab({ refused: true, store: BOTH });
  await t.run();
  t.focusLog.length = 0;
  t.submit();
  assert.equal(t.prevented(), 1);
  assert.equal(t.els["mpc-status"].textContent, OWED_BOTH, "the first press names both fields");
  t.els["mpc-markdownUrl"].value = "https://turva.dev/tools.md";
  t.els["mpc-markdownUrl"].on.input();
  t.submit();
  assert.equal(t.prevented(), 2, "the edit cancelled the acknowledgement, so the selector is asked about again");
  assert.equal(t.els["mpc-status"].textContent, OWED_SEL);
  assert.equal(t.els["mpc-submit"].getAttribute("aria-disabled"), null, "the button is not locked");
  assert.equal(t.focusLog[t.focusLog.length - 1], "mpc-selector");
  t.submit();
  assert.equal(t.prevented(), 2, "a press with no edit in between is the choice of the default");
  assert.equal(t.els["mpc-submit"].getAttribute("aria-disabled"), "true");
  const rec = JSON.parse(t.store["mpc-last"]);
  assert.equal(rec.dx, undefined, "the chosen default is not owed again");
  assert.equal(rec.m, "https://turva.dev/tools.md");
});

test("I01: the reverse order, the selector first, asks about the Markdown URL", async () => {
  const t = parityTab({ refused: true, store: BOTH });
  await t.run();
  t.submit();
  t.els["mpc-selector"].value = "main";
  t.els["mpc-selector"].on.input();
  t.focusLog.length = 0;
  t.submit();
  assert.equal(t.prevented(), 2);
  assert.equal(t.els["mpc-status"].textContent, OWED_MD);
  assert.deepEqual(t.focusLog, ["mpc-markdownUrl"]);
  t.submit();
  assert.equal(t.prevented(), 2, "the next press without an edit goes through");
  assert.equal(t.els["mpc-submit"].getAttribute("aria-disabled"), "true");
});

test("I01: two presses without an edit still submit, and filling both fields after a block needs no second question", async () => {
  const two = parityTab({ refused: true, store: BOTH });
  await two.run();
  two.submit();
  two.submit();
  assert.equal(two.prevented(), 1);
  assert.equal(two.els["mpc-submit"].getAttribute("aria-disabled"), "true");
  const both = parityTab({ refused: true, store: BOTH });
  await both.run();
  both.submit();
  both.els["mpc-markdownUrl"].value = "https://turva.dev/tools.md";
  both.els["mpc-markdownUrl"].on.input();
  both.els["mpc-selector"].value = "main";
  both.els["mpc-selector"].on.input();
  both.submit();
  assert.equal(both.prevented(), 1, "nothing is owed any more");
  assert.equal(both.els["mpc-submit"].getAttribute("aria-disabled"), "true");
});

test("I01: an edit in a field that is not owed does not reset the question, and a single owed field keeps its own sentence", async () => {
  const t = parityTab({ refused: true, store: { "mpc-last": recent({ dx: 1 }) } });
  await t.run();
  t.submit();
  assert.equal(t.els["mpc-status"].textContent, OWED_SEL, "one owed field: the sentence is unchanged");
  t.els["mpc-url"].on.input();
  t.submit();
  assert.equal(t.prevented(), 1, "the address field is not owed, so the second press goes through");
  assert.equal(t.els["mpc-submit"].getAttribute("aria-disabled"), "true");
  const md = parityTab({ refused: true, store: { "mpc-last": recent({ dm: 1 }) } });
  await md.run();
  md.submit();
  assert.equal(md.els["mpc-status"].textContent, OWED_MD);
});

test("I01: without a flag nothing changes, and the stored entry never holds a dropped value", async () => {
  const t = parityTab({ refused: true, store: { "mpc-last": recent({}) } });
  await t.run();
  t.submit();
  assert.equal(t.prevented(), 0);
  const dropped = parityTab({ refused: false, values: { url: "https://turva.dev/tools", md: "https://turva.dev/company.md#example", sel: 'h1:not([title="@"])' } });
  await dropped.run();
  dropped.submit();
  const text = dropped.store["mpc-last"];
  for (const secret of ["company.md", "example", "title"]) assert.ok(!text.includes(secret), "the entry does not carry " + secret);
});

// ---------------------------------------------------------------------------------------------------------------------------
// I02
test("I02: a blocked press opens More options when the visitor closed it again, before it moves focus", async () => {
  const t = parityTab({ refused: true, store: { "mpc-last": recent({ dm: 1 }) } });
  await t.run();
  assert.equal(t.details.open, true, "the restore opened it");
  t.details.open = false;
  t.focusLog.length = 0;
  t.submit();
  assert.equal(t.prevented(), 1);
  assert.equal(t.details.open, true, "the blocked press opened it again");
  assert.deepEqual(t.focusLog, ["mpc-markdownUrl"]);
});

test("I02: the refocus after load acts only while the focus is on nothing, on the page body or on #result", async () => {
  const t = parityTab({ refused: true, store: { "mpc-last": recent({ dm: 1 }) } });
  await t.run();
  assert.equal(typeof t.win.on.load, "function", "a load listener is registered when a field is owed");
  const result = t.el("result");
  for (const [name, where] of [["#result", result], ["body", t.body], ["documentElement", t.root], ["nothing", null]] as Array<[string, Stub]>) {
    t.doc.activeElement = where;
    t.focusLog.length = 0;
    t.win.on.load();
    assert.deepEqual(t.focusLog, ["mpc-markdownUrl"], "focus returns to the owed field when it sits on " + name);
  }
  // The visitor moved on to another field: the refocus leaves the place they chose.
  t.doc.activeElement = t.els["mpc-url"];
  t.focusLog.length = 0;
  t.win.on.load();
  assert.deepEqual(t.focusLog, [], "no focus is stolen from the address field");
  // Nothing is owed any more: nothing to return to.
  t.els["mpc-markdownUrl"].value = "https://turva.dev/tools.md";
  t.els["mpc-markdownUrl"].on.input();
  t.doc.activeElement = result;
  t.win.on.load();
  assert.deepEqual(t.focusLog, [], "no owed field, no refocus");
  // Without a flag no listener is added.
  const plain = parityTab({ refused: true, store: { "mpc-last": recent({}) } });
  await plain.run();
  assert.equal(plain.win.on.load, undefined);
});

// ---------------------------------------------------------------------------------------------------------------------------
// I03
const SENTENCE = "A JSON report comes back when the request's Content-Type starts with application/json, or when Accept gives JSON a weight above zero and either that weight is higher than HTML's or no range matches HTML. The most specific range sets each weight, wildcards included. Every other request, including one with a tie or no Accept, gets the HTML page.";

test("I03: all nine descriptions of the parity POST say how the answer form is picked, in one sentence that matches the code", async () => {
  const spec = JSON.parse(await (await get("/openapi.json")).text());
  const responses = spec.paths["/markdown-parity-check"].post.responses;
  for (const code of ["200", "400", "403", "413", "415", "422", "429", "500", "503"]) {
    const d: string = responses[code].description;
    assert.ok(d.includes(SENTENCE), code + " carries the sentence");
    assert.ok(!d.includes("or a JSON body") && !d.includes("The answer is a JSON report when"), code + " lost the old wording");
  }
  assert.ok(responses["429"].description.includes("the site-wide limiter answers with plain text"));
  assert.ok(responses["500"].description.includes("the site-wide handler answers with plain text"));
  // The sentence is true: a wildcard that refuses HTML gets JSON without naming application/json, a bare JSON range under HTML does not.
  const env = { PARITY_LIMITER: { async limit() { return { success: true }; } } };
  const ask = (accept: string) => worker.fetch(new Request("https://turva.dev/markdown-parity-check", {
    method: "POST", headers: { "cf-connecting-ip": "203.0.113.7", "content-type": "application/x-www-form-urlencoded", accept }, body: "url="
  }), env);
  assert.ok(((await ask("text/markdown, */*;q=0.5, text/html;q=0")).headers.get("content-type") || "").startsWith("application/json"));
  assert.ok(((await ask("application/json;q=0.5, text/html")).headers.get("content-type") || "").startsWith("text/html"));
  // Codex round 10 J03: a weight of zero refuses JSON, also where no range matches HTML and where it overrides a family range.
  assert.ok(((await ask("application/json;q=0")).headers.get("content-type") || "").startsWith("text/html"));
  assert.ok(((await ask("application/json;q=0.1")).headers.get("content-type") || "").startsWith("application/json"));
  assert.ok(((await ask("application/json;q=0, application/*;q=1")).headers.get("content-type") || "").startsWith("text/html"));
  const jsonBody = await worker.fetch(new Request("https://turva.dev/markdown-parity-check", {
    method: "POST", headers: { "cf-connecting-ip": "203.0.113.7", "content-type": "application/json", accept: "text/html" }, body: "{}"
  }), env);
  assert.ok((jsonBody.headers.get("content-type") || "").startsWith("application/json"), "a JSON Content-Type gets JSON whatever Accept says");
});

// ---------------------------------------------------------------------------------------------------------------------------
// I04
async function popstateTab(hash: string, byId: Record<string, Stub>) {
  const loc: Stub = { href: "https://turva.dev/services" + hash, hash };
  let frames: (() => void)[] = [];
  const doc: Stub = {
    on: {} as Record<string, (e?: any) => void>, hasFocus: () => true, querySelector: () => null, documentElement: { clientHeight: 800 },
    getElementById: (id: string) => byId[id] || null,
    addEventListener(this: Stub, t: string, fn: (e?: any) => void) { this.on[t] = fn; },
    querySelectorAll: () => []
  };
  const win: Stub = { on: {} as Record<string, (e?: any) => void>, innerHeight: 800, addEventListener(this: Stub, t: string, fn: (e?: any) => void) { this.on[t] = fn; } };
  const hist: Stub = { replaceState() {} };
  Object.defineProperty(hist, "state", { get: () => null });
  const js = await (await get("/nav.js")).text();
  new Function("document", "window", "history", "location", "requestAnimationFrame", js)(doc, win, hist, loc, (fn: () => void) => { frames.push(fn); });
  const settle = () => { for (let i = 0; i < 2; i++) { const run = frames; frames = []; run.forEach((f) => f()); } };
  return { win, loc, settle };
}
const node = (tagName: string, extra: object = {}): Stub => ({
  tagName, attrs: {} as Record<string, string>, focused: 0, focusOpts: undefined as unknown,
  closest: (s: string) => (s === "main" ? {} : null),
  setAttribute(this: Stub, n: string, v: string) { this.attrs[n] = v; },
  focus(this: Stub, o?: unknown) { this.focused++; this.focusOpts = o; },
  ...extra
});

test("I04: the served /services page puts its ids on containers, so a step back to one needs the heading inside it", async () => {
  const html = await (await get("/services")).text();
  assert.ok(/<(div|section)\b[^>]*\bid="[^"]+"[^>]*>\s*<h2>/.test(html), "a card or section id sits on a container above its h2");
});

test("I04: an entry that kept no link and a fragment on a card or section container focuses the first heading inside it", async () => {
  const h2 = node("H2");
  const card = node("DIV", { querySelector: (s: string) => (s === "h1,h2,h3,h4,h5,h6" ? h2 : null) });
  const t = await popstateTab("#card", { card });
  t.win.on.popstate({ state: null });
  t.settle();
  assert.equal(h2.focused, 1);
  assert.deepEqual(h2.focusOpts, { preventScroll: true });
  assert.equal(h2.attrs.tabindex, "-1");
  assert.equal(card.focused, 0, "the container itself is not focused");
  // A heading target still takes the focus itself and is not searched for a child.
  const own = node("H3", { querySelector: () => { throw new Error("a heading target is not searched"); } });
  const t2 = await popstateTab("#own", { own });
  t2.win.on.popstate({ state: null });
  t2.settle();
  assert.equal(own.focused, 1);
});

test("I04: a container without a heading, or whose heading is outside main, still moves nothing", async () => {
  const none = node("DIV", { querySelector: () => null });
  const outside = node("H2", { closest: () => null });
  const holder = node("SECTION", { querySelector: () => outside });
  const noQuery = node("DIV");
  const t = await popstateTab("", { none, holder, noQuery });
  for (const h of ["#none", "#holder", "#noQuery", "#missing"]) {
    t.loc.hash = h;
    t.win.on.popstate({ state: null });
    t.settle();
  }
  assert.equal(none.focused, 0);
  assert.equal(outside.focused, 0);
  assert.equal(noQuery.focused, 0);
});

// ---------------------------------------------------------------------------------------------------------------------------
test("the served parity script stays ES5 with no backtick, no template placeholder and the new helper", async () => {
  const js = await (await get("/markdown-parity-check.js")).text();
  assert.ok(!js.includes("`") && !js.includes("${"));
  assert.ok(js.includes("function owedNote()") && js.includes("if (hit || !owed.length) owedAsked = false;"));
  assert.ok(!/=>|\blet\b|\bconst\b/.test(js), "no arrow function and no let or const");
});

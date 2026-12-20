import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "../src/worker.ts";

// Tek-1038 follow-up (2026-12-20): the eight verified UI fixes A16, A17, A20, A22, B02, B03, B04 and B07 of the Codex round.

const get = (path: string, init: RequestInit = {}, env: object = {}) => worker.fetch(new Request("https://turva.dev" + path, init), env);

type Stub = any;
const el = (attrs: Record<string, string> = {}, extra: object = {}): Stub => ({
  hidden: false, textContent: "", value: "", id: "", className: "", attrs: { ...attrs }, on: {} as Record<string, (e?: unknown) => void>,
  addEventListener(this: Stub, t: string, fn: (e?: unknown) => void) { this.on[t] = fn; },
  removeAttribute(this: Stub, n: string) { delete this.attrs[n]; },
  setAttribute(this: Stub, n: string, v: string) { this.attrs[n] = v; },
  getAttribute(this: Stub, n: string) { return this.attrs[n] ?? null; },
  focus(this: Stub) { this.focused = true; },
  ...extra
});
const winStub = (): Stub => ({ on: {} as Record<string, () => void>, addEventListener(this: Stub, t: string, fn: () => void) { this.on[t] = fn; } });

test("B04: the blog search field stops at 100 characters and the address keeps at most 100", async () => {
  const page = await (await get("/blog")).text();
  assert.match(page, /<input id="bsearch" type="search"[^>]* maxlength="100"/);
  const js = await (await get("/blog-filter.js")).text();
  const e = (): Stub => el({}, { hidden: true, querySelectorAll: () => [] });
  const els: Record<string, Stub> = { bfilter: el({}, { hidden: true, querySelectorAll: () => [] }), bsearch: e(), bcount: e(), bempty: e(), bclear: e(), bprint: e() };
  const loc = { search: "", pathname: "/blog", hash: "" };
  const written: string[] = [];
  const hist = { replaceState(_a: unknown, _b: string, u: string) { written.push(u); } };
  new Function("document", "location", "history", "window", "setTimeout", "clearTimeout", js)(
    { getElementById: (id: string) => els[id], querySelectorAll: () => [] }, loc, hist, { addEventListener() {} }, (fn: () => void) => { fn(); return 1; }, () => {});
  els.bsearch.value = "a".repeat(150);
  els.bsearch.on.input();
  assert.equal(written[written.length - 1], "/blog?q=" + "a".repeat(100));
});

test("Tek-1040 B04: a shared address with a search or a kind and no fragment scrolls to the list heading", async () => {
  const js = await (await get("/blog-filter.js")).text();
  let last: Stub = null;
  const run = (search: string, hash: string) => {
    let scrolled = 0;
    const e = (): Stub => el({}, { hidden: true, querySelectorAll: () => [] });
    const heading = el({}, { scrollIntoView() { scrolled++; } });
    last = heading;
    const els: Record<string, Stub> = { bfilter: el({}, { hidden: true, querySelectorAll: () => [] }), bsearch: e(), bcount: e(), bempty: e(), bclear: e(), bprint: e(), "browse-all-articles": heading };
    const loc = { search, pathname: "/blog", hash };
    new Function("document", "location", "history", "window", "setTimeout", "clearTimeout", js)(
      { getElementById: (id: string) => els[id], querySelectorAll: () => [] }, loc, { replaceState() {} }, { addEventListener() {} }, (fn: () => void) => { fn(); return 1; }, () => {});
    return scrolled;
  };
  assert.equal(run("?q=cloudflare", ""), 1, "a search opens at the heading");
  assert.equal(last.attrs.tabindex, "-1", "the heading can take focus, so Tab continues from the list");
  assert.equal(last.focused, true, "the heading is focused after the scroll");
  assert.equal(run("", ""), 0, "a plain /blog stays at the top");
  assert.equal(run("?q=cloudflare", "#all-posts"), 0, "an address with a fragment keeps the fragment's own target");
});

test("Tek-1040 C08 and A17: a refused address prints its reason outside the form, and a result names itself above the JSON buttons", async () => {
  const bad = await (await get("/llms-txt-validator?url=not_a_domain")).text();
  assert.match(bad, /<\/form>\s*<p class="bprint">[^<]+<\/p>/, "the validator repeats the reason outside the form for print");
  const css = bad.slice(bad.indexOf("@media print"));
  assert.ok(css.includes('.vform:has([aria-invalid="true"])+.bprint:not([hidden]){display:block;}'), "print shows it only while the field is marked invalid");
  const ok = await (await get("/llms-txt-validator")).text();
  assert.ok(!/<\/form>\s*<p class="bprint">/.test(ok), "no print line without an error");
  // A17: the rendered parity check result carries the caption directly before the JSON heading, and print hides it with the heading.
  const result = await (await worker.fetch(new Request("https://turva.dev/markdown-parity-check", { method: "POST", headers: { accept: "text/html", "content-type": "application/x-www-form-urlencoded", "cf-connecting-ip": "203.0.113.9" }, body: "url=" + encodeURIComponent("https://turva.dev/tools") }), { PARITY_LIMITER: { async limit() { return { success: true }; } } } as never, {} as never)).text();
  assert.match(result, /<p class="fine" id="mpc-json-for">This JSON report is for the result above: [^<]+<\/p>\s*<h3>JSON report<\/h3>/, "the caption sits immediately before the JSON heading");
  assert.ok(result.includes("#mpc-json-for:has(+h3+p.fine+#mpc-json-status+details.popts:not([open]))"), "print hides the caption with the closed JSON report");
});

test("B02: the open mobile list overlays the page only once the script has marked the menu", async () => {
  const page = await (await get("/")).text();
  assert.ok(page.includes(".turva-nav .nv-mobile.nv-js .nv-list{position:absolute;left:0;right:0;top:100%;"), "the overlay needs the script's class");
  const base = /\.turva-nav \.nv-mobile \.nv-list\{([^}]*)\}/.exec(page);
  assert.ok(base && !base[1].includes("position:absolute"), "the base list rule is in the page flow");
  assert.ok(page.includes(".turva-nav .nv-mobile:not(.nv-js)[open]{flex:1 0 100%;}"), "an open menu without the script takes its own row");
  const js = await (await get("/nav.js")).text();
  const added: string[] = [];
  const d = el({}, { classList: { add: (c: string) => added.push(c) }, querySelector: () => null, contains: () => false });
  new Function("document", "window", js)({ querySelector: () => d, addEventListener() {}, hasFocus: () => true }, { addEventListener() {} });
  assert.deepEqual(added, ["nv-js"]);
});

test("B07: only a card that holds a link answers a hover", async () => {
  const css = await (await get("/guides/agent-readiness-audit")).text();
  assert.ok(css.includes(".scard:has(a):hover{border-color:rgba(93,241,143,0.35);}"));
  assert.ok(!css.includes(".scard:hover{"));
});

test("A22: the example button says that it resets the options", async () => {
  const page = await (await get("/markdown-parity-check")).text();
  assert.match(page, /<button[^>]*id="mpc-example"[^>]*>Fill in an example and reset options<\/button>/);
});

test("A20: a refused address focuses the field with its reason beside it, and a service error keeps the result section", async () => {
  const bad = await (await get("/llms-txt-validator?url=not_a_domain")).text();
  assert.ok(!bad.includes('id="result"'));
  assert.match(bad, /<input [^>]*id="vurl"[^>]*aria-describedby="vurl-err" autofocus required>\s*<p class="verr" id="vurl-err">/);
});

function validatorRun() {
  const heading = el();
  const parent: Stub = { inserted: [] as Stub[], insertBefore(n: Stub) { this.inserted.push(n); } };
  heading.parentNode = parent;
  heading.nextSibling = null;
  const result = el({}, { querySelector: (s: string) => (s === "h2" ? heading : null), contains: () => false });
  const submit = el({}, { textContent: "Check llms.txt" });
  const form = el({}, { querySelector: () => submit });
  const input = el({}, { form, value: "example.com" });
  const els: Record<string, Stub> = { vurl: input, result, "vurl-status": el() };
  const created: Stub[] = [];
  const doc = { getElementById: (id: string) => els[id] || created.find((n) => n.id === id) || null, createElement: () => { const n = el(); created.push(n); return n; } };
  const win = winStub();
  const timers: Array<() => void> = [];
  return { input, form, submit, els, created, win, timers, fn: (js: string) => new Function("document", "window", "setTimeout", "clearTimeout", js)(doc, win, (f: () => void) => { timers.push(f); return timers.length; }, () => {}) };
}

test("A16: editing the address marks the finished result as the earlier check, and restoring the address clears the mark", async () => {
  const js = await (await get("/llms-txt-validator.js")).text();
  const t = validatorRun();
  t.fn(js);
  t.input.on.input();
  assert.equal(t.created.length, 0, "the address is still the checked one");
  t.input.value = "example.org";
  t.input.on.input();
  assert.equal(t.created.length, 1);
  assert.equal(t.created[0].textContent, "Result for the address you checked, before your edits.");
  assert.equal(t.created[0].hidden, false);
  t.input.value = "example.com";
  t.input.on.input();
  assert.equal(t.created[0].hidden, true, "the mark goes when the address is the checked one again");
  t.input.value = "example.net";
  t.input.on.input();
  assert.equal(t.created.length, 1, "the note is added once");
  assert.equal(t.created[0].hidden, false);
});

test("B03: the validator frees the button on pagehide, and after the timer says it could not confirm the finish", async () => {
  const js = await (await get("/llms-txt-validator.js")).text();
  const t = validatorRun();
  t.fn(js);
  assert.ok(t.win.on.pagehide, "pagehide is handled");
  t.form.on.submit({ preventDefault() {} });
  assert.equal(t.submit.getAttribute("aria-disabled"), "true");
  const second = { prevented: false, preventDefault() { this.prevented = true; } };
  t.form.on.submit(second);
  assert.equal(second.prevented, true, "the double submit guard stays");
  t.win.on.pagehide();
  assert.equal(t.submit.getAttribute("aria-disabled"), null);
  t.form.on.submit({ preventDefault() {} });
  t.timers[t.timers.length - 1]();
  assert.equal(t.submit.textContent, "Check llms.txt");
  assert.equal(t.els["vurl-status"].textContent, "The page could not confirm that the check finished. Press Check llms.txt to run it again.");
  t.input.on.input();
  assert.equal(t.els["vurl-status"].textContent, "", "an edit clears the message");
});

function parityRun(opts: { summary?: boolean; strict?: boolean } = {}) {
  const heading = el();
  const hp: Stub = { inserted: [] as Stub[], insertBefore(n: Stub) { this.inserted.push(n); } };
  heading.parentNode = hp;
  heading.nextSibling = null;
  const result = el({}, { querySelector: (s: string) => (s === ".result-sum" ? (opts.summary === false ? null : el()) : null) });
  const rowParent: Stub = { inserted: [] as Stub[], insertBefore(n: Stub) { this.inserted.push(n); } };
  const row: Stub = { parentNode: rowParent };
  const copy = el({}, { hidden: true, parentNode: row });
  const els: Record<string, Stub> = {
    "mpc-form": el(), "mpc-status": el(), "mpc-submit": el({}, { textContent: "Check parity" }),
    "mpc-url": el({}, { value: "https://turva.dev/tools" }), "mpc-markdownUrl": el(), "mpc-selector": el(),
    "mpc-strict": el({}, { checked: !!opts.strict }), "mpc-fm-keep": el({}, { checked: true }), "mpc-fm-strip": el({}, { checked: false }),
    "mpc-json": el({}, { textContent: "{}" }), "mpc-json-status": el(), "mpc-copy": copy,
    result, "result-h": heading
  };
  const created: Stub[] = [];
  const doc = { getElementById: (id: string) => els[id] || created.find((n) => n.id === id) || null, createElement: () => { const n = el(); created.push(n); return n; } };
  const win = winStub();
  const timers: Array<() => void> = [];
  return { els, created, win, timers, rowParent, fn: (js: string) => new Function("document", "window", "navigator", "setTimeout", "clearTimeout", js)(doc, win, {}, (f: () => void) => { timers.push(f); return timers.length; }, () => {}) };
}

test("A17: the stale note names the target and Strict, goes when the inputs match again, and sits by the JSON buttons", async () => {
  const js = await (await get("/markdown-parity-check.js")).text();
  const t = parityRun({ strict: true });
  t.fn(js);
  t.els["mpc-url"].on.input();
  assert.equal(t.created.length, 0, "the inputs are the submitted ones");
  t.els["mpc-url"].value = "https://turva.dev/guides";
  t.els["mpc-url"].on.input();
  assert.equal(t.created.length, 2, "one note under the heading and one by the JSON buttons");
  assert.equal(t.created[0].id, "mpc-stale");
  assert.equal(t.created[0].textContent, "Result for /tools, Strict on, before your edits.");
  assert.equal(t.created[1].id, "mpc-stale-json");
  assert.equal(t.created[1].textContent, "The JSON report is for /tools, Strict on, before your edits.");
  assert.ok(!/above/.test(t.created[0].textContent + t.created[1].textContent), "no place word that print cannot honour");
  assert.equal(t.rowParent.inserted.length, 1);
  t.els["mpc-url"].value = "https://turva.dev/tools";
  t.els["mpc-strict"].checked = false;
  t.els["mpc-strict"].on.change();
  assert.equal(t.created[0].hidden, false, "Strict differs from the submitted state");
  t.els["mpc-strict"].checked = true;
  t.els["mpc-strict"].on.change();
  assert.equal(t.created[0].hidden, true, "the notes go when the inputs are the submitted ones again");
  assert.equal(t.created[1].hidden, true);
  t.els["mpc-selector"].value = "main";
  t.els["mpc-selector"].on.input();
  assert.equal(t.created.length, 2, "the notes are reused");
  assert.equal(t.created[0].hidden, false);
});

test("A17: a refused request that carries no comparison gets no note, and the JSON-button note is hidden in print", async () => {
  const js = await (await get("/markdown-parity-check.js")).text();
  const t = parityRun({ summary: false });
  t.fn(js);
  t.els["mpc-url"].value = "https://turva.dev/guides";
  t.els["mpc-url"].on.input();
  assert.equal(t.created.length, 0);
  const page = await (await get("/markdown-parity-check")).text();
  assert.ok(page.includes("#mpc-stale-json{display:none!important;}"));
});

test("B03: the parity check frees the button on pagehide and after the timer says it could not confirm the finish", async () => {
  const js = await (await get("/markdown-parity-check.js")).text();
  const t = parityRun();
  t.fn(js);
  assert.ok(t.win.on.pagehide, "pagehide is handled");
  const form = t.els["mpc-form"];
  form.on.submit({ preventDefault() {} });
  assert.equal(t.els["mpc-submit"].getAttribute("aria-disabled"), "true");
  const second = { prevented: false, preventDefault() { this.prevented = true; } };
  form.on.submit(second);
  assert.equal(second.prevented, true, "the double submit guard stays");
  t.win.on.pagehide();
  assert.equal(t.els["mpc-submit"].getAttribute("aria-disabled"), null);
  form.on.submit({ preventDefault() {} });
  t.timers[t.timers.length - 1]();
  assert.equal(t.els["mpc-submit"].textContent, "Check parity");
  assert.equal(t.els["mpc-status"].textContent, "The page could not confirm that the check finished. Press Check parity to run it again.");
});

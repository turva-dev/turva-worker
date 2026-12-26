import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "../src/worker.ts";
import { LIMITED, visit } from "../test-support/browser.ts";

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
  // A17: the rendered parity check result carries the caption directly after the JSON heading, and print hides it with the heading.
  const result = await (await worker.fetch(new Request("https://turva.dev/markdown-parity-check", { method: "POST", headers: { accept: "text/html", "content-type": "application/x-www-form-urlencoded", "cf-connecting-ip": "203.0.113.9" }, body: "url=" + encodeURIComponent("https://turva.dev/tools") }), { PARITY_LIMITER: { async limit() { return { success: true }; } } } as never, {} as never)).text();
  assert.match(result, /<h3>JSON report<\/h3>\s*<p class="fine" id="mpc-json-for">This JSON report is for the result above: [^<]+<\/p>/, "the caption sits immediately after the JSON heading");
  assert.ok(result.includes("#mpc-json-for:has(+p.fine+#mpc-json-status+details.popts:not([open]))"), "print hides the caption with the closed JSON report");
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
  // Tek-1043 AA1: the reason follows the button, and the field is tied to it by aria-describedby.
  assert.match(bad, /<input [^>]*id="vurl"[^>]*aria-describedby="vurl-err vurl-log" autofocus required>\s*<button type="submit">Check llms.txt<\/button>\s*<p class="verr" id="vurl-err">/);
});

function validatorRun() {
  const heading = el();
  // The result section around the heading.
  const section = el({}, { inserted: [] as Stub[], insertBefore(this: Stub, n: Stub) { this.inserted.push(n); }, contains: () => false });
  heading.parentNode = section;
  heading.nextSibling = null;
  const submit = el({}, { textContent: "Check llms.txt" });
  const form = el({}, { querySelector: () => submit });
  const input = el({}, { form, value: "example.com", defaultValue: "example.com" });
  const els: Record<string, Stub> = { vurl: input, result: heading, "vurl-status": el() };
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

function parityRun(opts: { strict?: boolean } = {}) {
  const heading = el();
  // The result section around the heading.
  const section = el({}, { inserted: [] as Stub[], insertBefore(this: Stub, n: Stub) { this.inserted.push(n); } });
  heading.parentNode = section;
  heading.nextSibling = null;
  const rowParent: Stub = { inserted: [] as Stub[], insertBefore(n: Stub) { this.inserted.push(n); } };
  const row: Stub = { parentNode: rowParent };
  const copy = el({}, { hidden: true, parentNode: row });
  const els: Record<string, Stub> = {
    "mpc-form": el(), "mpc-status": el({}, { style: {} }), "mpc-submit": el({}, { textContent: "Check parity" }),
    "mpc-url": el({}, { value: "https://turva.dev/tools", defaultValue: "https://turva.dev/tools" }), "mpc-markdownUrl": el(), "mpc-selector": el(),
    "mpc-strict": el({}, { checked: !!opts.strict, defaultChecked: !!opts.strict }), "mpc-fm-keep": el({}, { checked: true }), "mpc-fm-strip": el({}, { checked: false }),
    "mpc-json": el({}, { textContent: "{}" }), "mpc-json-status": el(), "mpc-copy": copy,
    result: heading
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
  const refused = await visit("/markdown-parity-check#result", { env: LIMITED, init: { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "url=https%3A%2F%2Fturva.dev%2Ftools" } });
  assert.equal(refused.status, 429);
  refused.fill("#mpc-url", "https://turva.dev/guides");
  assert.equal(refused.$("#mpc-stale"), null);
  assert.equal(refused.$("#mpc-stale-json"), null);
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

// Tek-1042 (Codex round 5, site 3.309.5): Z12 and Z13, the blog search address and the shared-address focus.
// Tek-1043: kinds names the .bkind buttons the page would carry, so a kind in the address can be recognised.
const blogRun = (search: string, kinds: string[] = []) => {
  const buttons = kinds.map((k) => el({ "data-kind": k }));
  const e = (): Stub => el({}, { hidden: true, querySelectorAll: () => [] });
  const heading = el({}, { scrollIntoView(this: Stub) { this.scrolled = (this.scrolled || 0) + 1; } });
  const els: Record<string, Stub> = { bfilter: el({}, { hidden: true, querySelectorAll: () => buttons }), bsearch: e(), bcount: e(), bempty: e(), bclear: e(), bprint: e(), "browse-all-articles": heading };
  const loc = { search, pathname: "/blog", hash: "" };
  const written: string[] = [];
  return { els, heading, written, loc, run: (js: string) => new Function("document", "location", "history", "window", "setTimeout", "clearTimeout", js)(
    { getElementById: (id: string) => els[id], querySelectorAll: () => [] }, loc, { replaceState(_a: unknown, _b: string, u: string) { written.push(u); } }, { addEventListener() {} }, (fn: () => void) => { fn(); return 1; }, () => {}) };
};
const loneHigh = (s: string) => { const c = s.charCodeAt(s.length - 1); return c >= 0xD800 && c <= 0xDBFF; };

test("Tek-1042 Z12: a search cut at 100 units never ends in half of a surrogate pair, in the address or in the field", async () => {
  const js = await (await get("/blog-filter.js")).text();
  const emoji = String.fromCodePoint(0x1F600);
  const typed = "a".repeat(99) + emoji;
  const t = blogRun("");
  t.run(js);
  t.els.bsearch.value = typed;
  t.els.bsearch.on.input();
  const addr = t.written[t.written.length - 1]!;
  const q = new URLSearchParams(addr.split("?")[1]).get("q")!;
  assert.ok(!loneHigh(q), "the replaced address carries no lone high surrogate");
  assert.equal(q.length, 99);
  const u = blogRun("?q=" + encodeURIComponent(typed));
  u.run(js);
  assert.ok(!loneHigh(u.els.bsearch.value), "the field read back from the address carries no lone high surrogate");
  assert.equal(u.els.bsearch.value.length, 99);
});

test("Tek-1042 Z13: an address whose search is only spaces does not filter, scroll or focus", async () => {
  const js = await (await get("/blog-filter.js")).text();
  const t = blogRun("?q=%20%20%20");
  t.run(js);
  assert.equal(t.heading.scrolled || 0, 0, "no scroll to the list heading");
  assert.ok(!t.heading.focused, "no focus on the list heading");
  assert.equal(t.els.bsearch.value, "", "the field stays empty");
});

// Tek-1043 W5 (AA3 and AA5): an invisible search is an empty one, a cut never leaves a lone surrogate, and the print line obeys the same cap.
test("Tek-1043 AA3: an address whose search is blank or invisible is cleaned off the address and does not scroll or focus", async () => {
  const js = await (await get("/blog-filter.js")).text();
  for (const raw of ["%20%20%20", "%C2%A0", "%09", "%0B", "%E2%80%8B", "%E2%A0%80"]) {
    const t = blogRun("?q=" + raw);
    t.run(js);
    assert.equal(t.written[t.written.length - 1], "/blog", raw + ": the address is written without the search");
    assert.equal(t.heading.scrolled || 0, 0, raw + ": no scroll");
    assert.ok(!t.heading.focused, raw + ": no focus");
    assert.equal(t.els.bsearch.value, "", raw + ": the field stays empty");
  }
  const k = blogRun("?q=%20&kind=Research", ["Research"]);
  k.run(js);
  assert.equal(k.written[k.written.length - 1], "/blog?kind=Research", "the kind stays and the blank search goes");
  assert.equal(k.heading.scrolled, 1, "a kind still opens at the list heading");
  assert.equal(k.heading.focused, true);
});

test("Tek-1043 AA5: a cut or an odd search leaves no lone surrogate and no trailing joiner, and the print line stays at 100", async () => {
  const js = await (await get("/blog-filter.js")).text();
  const family = String.fromCodePoint(0x1F468, 0x200D, 0x1F469, 0x200D, 0x1F467);
  const t = blogRun("");
  t.run(js);
  t.els.bsearch.value = "a".repeat(94) + family + String.fromCharCode(0xD83D);
  t.els.bsearch.on.input();
  const q = new URLSearchParams(t.written[t.written.length - 1]!.split("?")[1]).get("q")!;
  assert.ok(!/\p{Cs}/u.test(q), "no lone surrogate in the address");
  assert.ok(!q.endsWith(String.fromCharCode(0x200D)), "no joiner at the end");
  for (const lone of [0xD83D, 0xDE00]) {
    const u = blogRun("");
    u.run(js);
    u.els.bsearch.value = String.fromCharCode(lone);
    u.els.bsearch.on.input();
    assert.ok(!u.written.some((w) => w.includes("q=")), "a lone surrogate writes no search");
  }
  const w = blogRun("");
  w.run(js);
  w.els.bsearch.value = "a".repeat(150);
  w.els.bsearch.on.input();
  assert.ok(!/a{101}/.test(w.els.bprint.textContent), "the print line names at most 100 characters of the search");
  assert.ok(w.els.bprint.textContent.includes("a".repeat(100)));
});

// Tek-1042 W1 (Z3): the dead .pill rule and its two mentions are gone.
const styleOf = (page: string) => [...page.matchAll(/<style>([\s\S]*?)<\/style>/g)].map((m) => m[1]!).join("\n");

test("Tek-1042 Z3: no stylesheet names .pill, and the forced-colors block still frames the validator button", async () => {
  for (const path of ["/", "/llms-txt-validator", "/markdown-parity-check", "/blog"]) {
    assert.ok(!/\.pill\b/.test(styleOf(await (await get(path)).text())), path + ": no rule names .pill");
  }
  const css = styleOf(await (await get("/")).text());
  const block = css.match(/@media \(forced-colors:active\)\{[^\n]*\.vform button[^\n]*/);
  assert.ok(block, "a forced-colors block names .vform button");
  assert.match(block![0], /\.vform button\{border:1px solid ButtonText;\}/);
  assert.ok(!/\.skip/.test(block![0]), "the skip link is not touched");
});

// Tek-1042 W2 (Z5): the scanner line of the My own site card is not flattened by .svc p.
test("Tek-1042 Z5: the scanner line in the My own site card keeps a top margin and its own size against .svc p", async () => {
  const page = await (await get("/")).text();
  const css = styleOf(page);
  const m = css.match(/\.svc p\.rc-src\{([^}]*)\}/);
  assert.ok(m, "a rule with the selector .svc p.rc-src");
  assert.match(m![1]!, /margin:\.6rem 0 0;/);
  assert.match(m![1]!, /font-size:\.8rem;/);
  assert.ok(css.indexOf(".svc p.rc-src{") > css.indexOf(".svc p{"), "the rule follows .svc p");
  const card = page.slice(page.lastIndexOf('class="svc', page.indexOf('<p class="rc-src">')), page.indexOf('<p class="rc-src">'));
  assert.ok(card.includes('class="svc'), "the line sits inside a .svc card");
});

// Tek-1043 W1 (AA1): the DOM order is the visual order, label, log note, field, button, then the reason; only narrow screens move the button.
test("Tek-1043 AA1: the validator form is label, note, field, button, reason in the DOM, with no order rule above 560 px", async () => {
  const page = await (await get("/llms-txt-validator")).text();
  const css = styleOf(page);
  const wide = (text: string) => text.replace(/@media \(max-width:560px\)\{(?:[^{}]*\{[^{}]*\})*\}/g, "");
  const ordered = (text: string) => [...wide(text).matchAll(/([^{}]*)\{([^{}]*)\}/g)].filter((m) => /\.[vp]form|#vurl|#mpc-/.test(m[1]) && /(^|;)order:/.test(m[2])).map((m) => m[1]);
  assert.notEqual(wide(css), css, "the narrow rules are found");
  assert.deepEqual(ordered(css), [], "no rule moves a part of the form on a wide screen");
  assert.ok(css.includes("@media (max-width:560px){.vform:not(.pform)>button{order:1;}}"), "narrow screens keep the reason under the field");
  const l = page.indexOf('<label for="vurl">');
  const n = page.indexOf('<p class="fine" id="vurl-log">', l);
  const i = page.indexOf('<input type="text" id="vurl"', l);
  const b = page.indexOf('<button type="submit">Check llms.txt', l);
  assert.ok(l > 0 && l < n && n < i && i < b, "label, note, input, button");
  const bad = await (await get("/llms-txt-validator?url=not_a_domain")).text();
  const bb = bad.indexOf('<button type="submit">Check llms.txt');
  const be = bad.indexOf('id="vurl-err"', bad.indexOf('<label for="vurl">'));
  assert.ok(bb > 0 && be > bb, "the reason comes after the button");
  const parity = styleOf(await (await get("/markdown-parity-check")).text());
  assert.ok(!/\.vform:not\(\.pform\)>label\{order/.test(parity));
  assert.deepEqual(ordered(parity), []);
});

// Tek-1042 W4 (Z6): the URL error comes before the long hint.
test("Tek-1042 Z6: on a refused parity address the inline error stands before the hint paragraph", async () => {
  const page = await (await worker.fetch(new Request("https://turva.dev/markdown-parity-check", {
    method: "POST",
    headers: { accept: "text/html", "content-type": "application/x-www-form-urlencoded", "cf-connecting-ip": "203.0.113.9" },
    body: new URLSearchParams({ url: "not-a-url" }).toString()
  }), { PARITY_LIMITER: { async limit() { return { success: true }; } } })).text();
  const e = page.indexOf('id="mpc-url-err"');
  const h = page.indexOf('id="mpc-url-hint"');
  assert.ok(e > 0 && h > 0, "both elements are on the page");
  assert.ok(e < h, "the error comes first");
});

// Tek-1043 W3 (AA4), W4 (AA6) and W2 (AA2): the sibling fields, the print line and the selector echo.
const postParity = async (fields: Record<string, string>) => (await worker.fetch(new Request("https://turva.dev/markdown-parity-check", {
  method: "POST",
  headers: { accept: "text/html", "content-type": "application/x-www-form-urlencoded", "cf-connecting-ip": "203.0.113.9" },
  body: new URLSearchParams(fields).toString()
}), { PARITY_LIMITER: { async limit() { return { success: true }; } } })).text();

test("Tek-1043 AA4: the Markdown URL and selector errors also stand before their hints", async () => {
  const m = await postParity({ url: "https://turva.dev/tools", markdown_url: "not_a_url" });
  assert.ok(m.includes('id="mpc-markdownUrl-err"'), "the Markdown URL error is shown");
  assert.ok(m.indexOf('id="mpc-markdownUrl-err"') < m.indexOf('id="mpc-markdownUrl-hint"'), "before its hint");
  assert.ok(m.includes('aria-describedby="mpc-markdownUrl-hint mpc-markdownUrl-err"'), "the field still names the hint first");
  const s = await postParity({ url: "https://turva.dev/tools", selector: "main[" });
  assert.ok(s.includes('id="mpc-selector-err"'), "the selector error is shown");
  assert.ok(s.indexOf('id="mpc-selector-err"') < s.indexOf('id="mpc-selector-hint"'), "before its hint");
});

test("Tek-1043 AA6: the print line follows a refused field only, not a refused front matter value", async () => {
  const f = await postParity({ url: "https://turva.dev/tools", front_matter: "bogus" });
  assert.ok(f.includes("frontMatter must be keep or strip."), "the refusal is shown");
  assert.ok(!f.includes('class="bprint"'), "no print line for a field the form has no marked input for");
  const u = await postParity({ url: "not-a-url" });
  assert.ok(u.includes('class="bprint"'), "a refused address keeps its print line");
});

test("Tek-1043 AA2: a vertical tab in the selector is not turned into a space, because the selector parser does not read it as one", async () => {
  const page = await postParity({ url: "not-a-url", selector: "main" + String.fromCharCode(11) + "section" });
  const m = /id="mpc-selector"[^>]*value="([^"]*)"/.exec(page);
  assert.ok(m, "the selector field is echoed");
  assert.equal(m![1], "mainsection", "the echo is the form the error report gives");
  assert.ok(!page.includes('value="main section"'));
});

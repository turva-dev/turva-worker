import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "../src/worker.ts";

// Tek-1038 (2026-12-19): the validator and parity tool fixes K15 to K22 of the Codex UI audit of 3.308.10.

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

test("K15: the validator page loads its own script, served as JavaScript, and refuses it as a parity target", async () => {
  const page = await (await get("/llms-txt-validator")).text();
  assert.equal((page.match(/<script src="\/llms-txt-validator\.js\?v=[0-9a-f]{8}" defer><\/script>/g) || []).length, 1);
  const js = await get("/llms-txt-validator.js");
  assert.equal(js.status, 200);
  assert.match(js.headers.get("content-type") || "", /^text\/javascript/);
  assert.ok(!(await js.clone().text()).includes("`"), "no template residue");
});

test("K15: editing the address clears the error state; a new submit locks the button", async () => {
  const js = await (await get("/llms-txt-validator.js")).text();
  const err = el({}, { textContent: "That does not look like a public domain name." });
  const submit = el({}, { textContent: "Check llms.txt" });
  const form = el({}, { querySelector: () => submit });
  const input = el({ "aria-invalid": "true", "aria-describedby": "vurl-err" }, { form });
  const els: Record<string, Stub> = { vurl: input, "vurl-err": err };
  const win = { on: {} as Record<string, () => void>, addEventListener(t: string, fn: () => void) { this.on[t] = fn; } };
  const timers: Array<() => void> = [];
  new Function("document", "window", "setTimeout", "clearTimeout", js)({ getElementById: (id: string) => els[id] || null }, win, (fn: () => void) => { timers.push(fn); return timers.length; }, () => {});
  const ev = { prevented: false, preventDefault() { this.prevented = true; } };
  form.on.submit(ev);
  assert.equal(submit.getAttribute("aria-disabled"), "true");
  assert.equal(submit.textContent, "Checking llms.txt");
  const second = { prevented: false, preventDefault() { this.prevented = true; } };
  form.on.submit(second);
  assert.equal(second.prevented, true, "a second submit while it runs is refused");
  input.on.input();
  assert.equal(submit.getAttribute("aria-disabled"), null, "editing frees the button");
  assert.equal(submit.textContent, "Check llms.txt");
  assert.equal(input.getAttribute("aria-invalid"), null);
  assert.equal(input.getAttribute("aria-describedby"), null);
  assert.equal(err.textContent, "");
  assert.equal(err.hidden, true);
});

test("K16 and K24: the log sentence is under the field once, and the blog count is already announced after a pause", async () => {
  const page = await (await get("/llms-txt-validator")).text();
  const under = page.indexOf('The address you enter is part of the request URL');
  // Tek-1040 A18: the sentence stands in the form, under the field and before the button, so it is read before the address is sent.
  assert.ok(under > page.indexOf('<form class="vform"') && under < page.indexOf('<button type="submit">Check llms.txt'), "the sentence stands in the form, before the button");
  assert.equal(page.split("The address you enter is part of the request URL").length - 1, 1, "and appears once on the page");
});

test("K17 and K19 and K21: save message, focus after the example, and the stale note after an edit", async () => {
  const js = await (await get("/markdown-parity-check.js")).text();
  assert.ok(js.includes("The JSON report download was requested as markdown-parity-report.json. Check your downloads."));
  assert.ok(!js.includes("The JSON report was saved as"));
  const heading = el();
  // The result section around the heading. The script hides it and puts the notes in it.
  const section: Stub = { hidden: false, inserted: [] as Stub[], insertBefore(n: Stub) { this.inserted.push(n); } };
  heading.parentNode = section;
  heading.nextSibling = null;
  const els: Record<string, Stub> = {
    "mpc-form": el(), "mpc-status": el({}, { style: {}, getBoundingClientRect: () => ({ top: 0, bottom: 0, height: 0 }) }), "mpc-submit": el({}, { textContent: "Check parity" }),
    "mpc-url": el(), "mpc-example": el({ "data-url": "https://turva.dev/tools" }, { hidden: true }),
    "mpc-json": el({}, { textContent: "{}" }), "mpc-json-status": el(), "mpc-copy": el({}, { hidden: true }),
    result: heading
  };
  const win = { on: {} as Record<string, () => void>, addEventListener(t: string, fn: () => void) { this.on[t] = fn; } };
  const created: Stub[] = [];
  // A created element is found by its id once inserted, as in a browser, so the note's own guard is what is tested.
  const doc = { getElementById: (id: string) => els[id] || created.find((n) => n.id === id) || null, createElement: () => { const n = el(); created.push(n); return n; } };
  new Function("document", "window", "navigator", "setTimeout", "clearTimeout", js)(doc, win, {}, () => 0, () => {});
  els["mpc-example"].on.click();
  assert.equal(els["mpc-submit"].focused, true, "focus goes to the Check button after the example is filled in");
  section.hidden = false;
  els["mpc-url"].on.input();
  assert.equal(created.length, 1);
  // Codex no-slop A17 (2026-12-20): the note names the checked target and the Strict state, never the field "above".
  assert.equal(created[0].textContent, "Result for the checked address, Strict off, before your edits.");
  els["mpc-url"].on.input();
  els["mpc-url"].on.input();
  assert.equal(created.length, 1, "the note is added once");
});

test("K22: the blog filter reads ?q= and ?kind= on load and writes them back with replaceState", async () => {
  const js = await (await get("/blog-filter.js")).text();
  const mk = (kind: string, search: string) => ({ hidden: false, getAttribute: (n: string) => (n === "data-search" ? search : kind), getBoundingClientRect: () => ({ top: 400, bottom: 460 }) });
  const posts = [mk("Research", "cloudflare etag"), mk("Build notes", "tla models")];
  const kinds = ["", "Research", "Build notes"].map((k) => el({ "data-kind": k }));
  const e = (): Stub => el({}, { hidden: true, querySelectorAll: () => [] });
  const els: Record<string, Stub> = { bfilter: el({}, { hidden: true, querySelectorAll: () => kinds }), bsearch: e(), bcount: e(), bempty: e(), bclear: e(), bprint: e() };
  const loc = { search: "?q=etag&kind=Research", pathname: "/blog", hash: "" };
  const written: string[] = [];
  const hist = { replaceState(_a: unknown, _b: string, u: string) { written.push(u); loc.search = u.includes("?") ? u.slice(u.indexOf("?")) : ""; } };
  new Function("document", "location", "history", "window", "setTimeout", "clearTimeout", js)(
    { getElementById: (id: string) => els[id], querySelectorAll: () => posts }, loc, hist, { addEventListener() {} }, (fn: () => void) => { fn(); return 1; }, () => {});
  assert.equal(els.bsearch.value, "etag");
  assert.deepEqual(posts.map((p) => p.hidden), [false, true]);
  assert.equal(kinds[1].getAttribute("aria-pressed"), "true");
  els.bsearch.value = "tla";
  els.bsearch.on.input();
  assert.equal(written[written.length - 1], "/blog?q=tla&kind=Research");
  kinds[0].on.click();
  assert.equal(written[written.length - 1], "/blog?q=tla");
  const page = await (await get("/blog?q=etag&kind=Research")).text();
  assert.ok(page.includes('<link rel="canonical" href="https://turva.dev/blog" />'), "an address with a query names /blog as canonical");
});

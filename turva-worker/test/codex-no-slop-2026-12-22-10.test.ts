import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "../src/worker.ts";

// Codex round 10 J01: the parity script is deferred, so a visitor can click a field and type before it runs. The script must
// not move the focus away from that field, or the rest of the typing lands in an owed field and clears its "not kept" warning.
// The fake page below behaves like a browser where that matters: focus() moves document.activeElement and fires the form's
// focusin listeners, the fragment jump to #result takes the focus before load, and typing goes to the active element.

const get = (path: string, init: RequestInit = {}, env: object = {}) => worker.fetch(new Request("https://turva.dev" + path, init), env);

type Stub = any;
async function page(store: Record<string, string>) {
  const els: Record<string, Stub> = {};
  const listeners: ((e: { target: Stub }) => void)[] = [];
  const body: Stub = { id: "" };
  const root: Stub = { id: "" };
  const doc: Stub = { getElementById: (id: string) => els[id] || null, activeElement: body, body, documentElement: root, readyState: "loading" };
  const inForm = new Set<Stub>();
  const parent: Stub = { insertBefore(n: Stub) { els[n.id] = n; } };
  const el = (id: string, extra: object = {}, inside = true): Stub => {
    const e: Stub = {
      id, hidden: false, textContent: "", value: "", className: "", attrs: {} as Record<string, string>,
      on: {} as Record<string, (ev?: unknown) => void>, scrolled: [] as unknown[], parentNode: parent, nextSibling: null,
      addEventListener(t: string, fn: (ev?: unknown) => void) { this.on[t] = fn; },
      removeAttribute(n: string) { delete this.attrs[n]; },
      setAttribute(n: string, v: string) { this.attrs[n] = v; },
      getAttribute(n: string) { return this.attrs[n] ?? null; },
      scrollIntoView(o: unknown) { this.scrolled.push(o); },
      focus() {
        if (doc.activeElement === this) return;
        doc.activeElement = this;
        if (inForm.has(this)) listeners.forEach((fn) => fn({ target: this }));
      },
      ...extra
    };
    if (id) els[id] = e;
    if (inside) inForm.add(e);
    return e;
  };
  doc.createElement = () => el("", {}, false);
  const details = el("popts", { open: false });
  const form = el("mpc-form", {
    contains: (n: Stub) => n === form || inForm.has(n),
    querySelector: (s: string) => (s === "details.popts" ? details : null),
    addEventListener(this: Stub, t: string, fn: (ev?: any) => void) { if (t === "focusin") listeners.push(fn); else this.on[t] = fn; }
  }, false);
  form.attrs["data-refused"] = "1";
  el("mpc-status", {}, false); el("mpc-submit", { textContent: "Check parity" });
  el("mpc-url"); el("mpc-markdownUrl"); el("mpc-selector");
  el("mpc-strict", { checked: false }); el("mpc-fm-keep", { checked: true }); el("mpc-fm-strip", { checked: false });
  el("mpc-example", { hidden: true });
  const result = el("result", {}, false);
  const win: Stub = {
    on: {} as Record<string, () => void>,
    sessionStorage: {
      getItem: (k: string) => (k in store ? store[k] : null),
      setItem: (k: string, v: string) => { store[k] = v; },
      removeItem: (k: string) => { delete store[k]; }
    },
    addEventListener(t: string, fn: () => void) { this.on[t] = fn; }
  };
  const js = await (await get("/markdown-parity-check.js")).text();
  let prevented = 0;
  return {
    els, doc, win,
    run: () => { new Function("document", "window", "navigator", "setTimeout", "clearTimeout", js)(doc, win, {}, () => 1, () => {}); },
    // The browser's own jump to the fragment, which runs after the deferred script.
    jump: () => { result.focus(); },
    load: () => { doc.readyState = "complete"; if (win.on.load) win.on.load(); },
    type: (text: string) => {
      const target = doc.activeElement;
      if (!inForm.has(target)) return;
      target.value += text;
      if (target.on.input) target.on.input();
    },
    submit: () => { form.on.submit({ preventDefault() { prevented++; } }); return prevented; }
  };
}

const entry = (extra: object) => ({ "mpc-last": JSON.stringify({ t: Date.now() - 60000, s: false, f: false, ...extra }) });
const OWED_SEL = "The CSS selector was not kept. Enter it again, or press Check parity again to use the default content area.";

// What the script keeps for each address: a plain one is stored, one with a query is only flagged.
const ADDRESSES = [
  { name: "a plain address", rest: "tools", stored: { u: "https://turva.dev/tools", dx: 1 } },
  { name: "an address with a query", rest: "tools?sample=1", stored: { du: 1, dx: 1 } }
];

test("J01: the 429 and the 503 refusal of the parity POST both mark the form for the restore", async () => {
  const post = (env: object) => get("/markdown-parity-check", {
    method: "POST", headers: { "cf-connecting-ip": "203.0.113.7", "content-type": "application/x-www-form-urlencoded", accept: "text/html" }, body: "url="
  }, env);
  const limited = await post({ PARITY_LIMITER: { async limit() { return { success: false }; } } });
  const down = await post({});
  assert.equal(limited.status, 429);
  assert.equal(down.status, 503);
  for (const res of [limited, down]) assert.ok((await res.text()).includes('data-refused="1" id="mpc-form"'));
});

for (const a of ADDRESSES) {
  test("J01: " + a.name + " typed in Page URL before the script stays whole and the first submit is blocked", async () => {
    const t = await page(entry(a.stored));
    t.els["mpc-url"].focus();
    t.type("https://turva.dev/");
    t.run();
    assert.equal(t.doc.activeElement.id, "mpc-url", "the script leaves the focus where the visitor put it");
    t.type(a.rest.slice(0, 2));
    t.jump();
    t.load();
    assert.equal(t.doc.activeElement.id, "mpc-url", "the focus comes back to the visitor's field after the jump");
    t.type(a.rest.slice(2));
    assert.equal(t.els["mpc-url"].value, "https://turva.dev/" + a.rest);
    assert.equal(t.els["mpc-selector"].value, "");
    assert.equal(t.els["mpc-selector"].getAttribute("aria-invalid"), "true", "the selector is still owed");
    assert.equal(t.submit(), 1, "the first press is blocked");
    assert.equal(t.els["mpc-status"].textContent, OWED_SEL);
  });

  test("J01: " + a.name + " in a field chosen between the script and load stays whole and the first submit is blocked", async () => {
    const t = await page(entry(a.stored));
    t.run();
    t.els["mpc-url"].value = "";
    t.els["mpc-url"].focus();
    t.type("https://turva.dev/");
    t.jump();
    t.load();
    assert.equal(t.doc.activeElement.id, "mpc-url");
    t.type(a.rest);
    assert.equal(t.els["mpc-url"].value, "https://turva.dev/" + a.rest);
    assert.equal(t.els["mpc-selector"].value, "");
    assert.equal(t.submit(), 1);
    assert.equal(t.els["mpc-status"].textContent, OWED_SEL);
  });
}

test("J01: the visitor's field gets the focus back also when the typing has filled the only owed field", async () => {
  const t = await page(entry({ u: "https://turva.dev/tools", dx: 1 }));
  t.els["mpc-selector"].focus();
  t.type("ma");
  t.run();
  t.type("i");
  t.jump();
  t.load();
  t.type("n");
  assert.equal(t.els["mpc-selector"].value, "main");
  assert.equal(t.els["mpc-url"].value, "https://turva.dev/tools");
});

test("J01: a chosen field gets the focus back when nothing is owed", async () => {
  const t = await page(entry({ u: "https://turva.dev/tools" }));
  t.els["mpc-url"].focus();
  t.run();
  t.jump();
  t.load();
  assert.equal(t.doc.activeElement.id, "mpc-url");
});

test("J01: with no choice made the focus goes to the first owed field, before and after the jump", async () => {
  const t = await page(entry({ u: "https://turva.dev/tools", dm: 1, dx: 1 }));
  t.run();
  assert.equal(t.doc.activeElement.id, "mpc-markdownUrl");
  t.jump();
  t.load();
  assert.equal(t.doc.activeElement.id, "mpc-markdownUrl");
  assert.deepEqual(t.els["mpc-markdownUrl"].scrolled, [{ block: "nearest" }], "the owed field is brought into view whole");
});

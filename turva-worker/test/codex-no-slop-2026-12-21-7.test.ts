import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "../src/worker.ts";

// Site 3.311.4 (Codex round 7, 2026-12-21): G02 the parity form keeps what was typed across a refusal, G03 the sample report's F2 line,
// G04 the parity check answers JSON when Accept refuses HTML, G05 the ARD manifest label. G01 and E05 are in codex-no-slop-2026-12-21-6.test.ts.

const get = (path: string, init: RequestInit = {}, env: object = {}) => worker.fetch(new Request("https://turva.dev" + path, init), env);
const limiter = (success = true) => ({ async limit() { return { success }; } });

type Stub = any;
const el = (attrs: Record<string, string> = {}, extra: object = {}): Stub => ({
  hidden: false, textContent: "", value: "", id: "", className: "", style: {}, attrs: { ...attrs }, on: {} as Record<string, (e?: unknown) => void>,
  addEventListener(this: Stub, t: string, fn: (e?: unknown) => void) { this.on[t] = fn; },
  removeAttribute(this: Stub, n: string) { delete this.attrs[n]; },
  setAttribute(this: Stub, n: string, v: string) { this.attrs[n] = v; },
  getAttribute(this: Stub, n: string) { return this.attrs[n] ?? null; },
  focus() {},
  ...extra
});

const post = (body: URLSearchParams | string, headers: Record<string, string>, env: object) => worker.fetch(new Request("https://turva.dev/markdown-parity-check", {
  method: "POST", headers: { "cf-connecting-ip": "203.0.113.7", ...headers }, body: typeof body === "string" ? body : body.toString()
}), env);
const FORM = { "content-type": "application/x-www-form-urlencoded" };

test("G02: a post that the limiter refuses carries data-refused on its empty form, and no other answer does", async () => {
  const body = new URLSearchParams({ url: "https://turva.dev/samples/audit-report" });
  const refused = await post(body, { ...FORM, accept: "text/html" }, { PARITY_LIMITER: limiter(false) });
  assert.equal(refused.status, 429);
  const html = await refused.text();
  assert.ok(html.includes('<form class="vform pform" data-refused="1" id="mpc-form" method="post" action="/markdown-parity-check?check=1#result" novalidate>'), "the 429 form is marked");
  assert.ok(html.includes('id="mpc-url" name="url"') && !html.includes('value="https://turva.dev/samples/audit-report"'), "and it is empty");
  const noLimiter = await post(body, { ...FORM, accept: "text/html" }, {});
  assert.equal(noLimiter.status, 503);
  assert.ok((await noLimiter.text()).includes('data-refused="1"'), "a limiter that is not configured is a refusal too");
  const ok = await post(body, { ...FORM, accept: "text/html" }, { PARITY_LIMITER: limiter(true) });
  assert.equal(ok.status, 200);
  assert.ok(!(await ok.text()).includes("data-refused"), "a finished check is not marked");
  const bad = await post(new URLSearchParams({ url: "https://turva.dev/samples/audit-report", selector: "[" }), { ...FORM, accept: "text/html" }, { PARITY_LIMITER: limiter(true) });
  assert.equal(bad.status, 422);
  const badHtml = await bad.text();
  assert.ok(!badHtml.includes("data-refused"), "an answer that gives the typed values back is not marked");
  assert.ok(badHtml.includes('value="['), "the selector comes back");
  const page = await (await get("/markdown-parity-check")).text();
  assert.ok(!page.includes("data-refused"), "the plain page is not marked");
});

function parityTab(opts: { refused: boolean; store?: Record<string, string>; values?: Record<string, string>; strict?: boolean; strip?: boolean }) {
  const store: Record<string, string> = { ...(opts.store || {}) };
  const removed: string[] = [];
  const sessionStorage = {
    getItem: (k: string) => (k in store ? store[k] : null),
    setItem: (k: string, v: string) => { store[k] = v; },
    removeItem: (k: string) => { removed.push(k); delete store[k]; }
  };
  const v = opts.values || {};
  const details: Stub = el({}, { open: false });
  const form = el(opts.refused ? { "data-refused": "1" } : {}, { querySelector: (s: string) => (s === "details.popts" ? details : null) });
  const els: Record<string, Stub> = {
    "mpc-form": form, "mpc-status": el(), "mpc-kept": el(), "mpc-submit": el({}, { textContent: "Check parity" }),
    "mpc-url": el({}, { value: v.url || "" }), "mpc-markdownUrl": el({}, { value: v.md || "" }), "mpc-selector": el({}, { value: v.sel || "" }),
    "mpc-strict": el({}, { checked: !!opts.strict }), "mpc-fm-keep": el({}, { checked: !opts.strip }), "mpc-fm-strip": el({}, { checked: !!opts.strip }),
    "mpc-example": el({}, { hidden: true })
  };
  const doc = { getElementById: (id: string) => els[id] || null };
  const win: Stub = { on: {} as Record<string, (e?: any) => void>, sessionStorage, addEventListener(t: string, fn: (e?: any) => void) { this.on[t] = fn; } };
  const run = async () => new Function("document", "window", "navigator", "setTimeout", "clearTimeout", await (await get("/markdown-parity-check.js")).text())(doc, win, {}, () => 1, () => {});
  return { els, win, store, removed, details, form, run };
}

test("G02: a submit keeps the options and the plain entries in sessionStorage with a time stamp, and leaves out every field the server masks", async () => {
  const t = parityTab({ refused: false, values: { url: "https://turva.dev/tools", md: "https://turva.dev/tools.md", sel: "main > article" }, strict: true, strip: true });
  await t.run();
  const before = Date.now();
  t.form.on.submit({ preventDefault() {} });
  const rec = JSON.parse(t.store["mpc-last"]);
  assert.ok(typeof rec.t === "number" && rec.t >= before - 5 && rec.t <= Date.now() + 5, "time stamp");
  assert.deepEqual({ u: rec.u, m: rec.m, x: rec.x, s: rec.s, f: rec.f }, { u: "https://turva.dev/tools", m: "https://turva.dev/tools.md", x: "main > article", s: true, f: true });
  // Secrets: the server masks user information, query values, fragments and an at sign in a selector, so those fields are not stored at all.
  const secrets: Array<[string, string, string]> = [
    ["user information", "https://user:hunter2@turva.dev/tools", "hunter2"],
    ["user name only", "https://hunter2@turva.dev/tools", "hunter2"],
    ["query value", "https://turva.dev/tools?token=hunter2", "hunter2"],
    ["empty query", "https://turva.dev/tools?", "?"],
    ["fragment", "https://turva.dev/tools#hunter2", "hunter2"],
    ["white space and an at sign", "https://turva.dev/p hunter2@other.example/q", "hunter2"]
  ];
  for (const [what, address, secret] of secrets) {
    const u = parityTab({ refused: false, values: { url: address, md: address, sel: "a[href='mailto:hunter2@x']" } });
    await u.run();
    u.form.on.submit({ preventDefault() {} });
    const text = u.store["mpc-last"];
    assert.ok(text && !text.includes(secret), what + ": the value is not stored");
    const r = JSON.parse(text);
    assert.equal(r.u, undefined, what + ": no address");
    assert.equal(r.m, undefined, what + ": no Markdown address");
    assert.equal(r.x, undefined, "a selector with an at sign is not stored");
  }
  // A page without a usable storage still submits.
  const blocked = parityTab({ refused: false, values: { url: "https://turva.dev/tools" } });
  blocked.win.sessionStorage = { setItem() { throw new Error("blocked"); }, getItem() { throw new Error("blocked"); }, removeItem() { throw new Error("blocked"); } };
  await blocked.run();
  blocked.form.on.submit({ preventDefault() {} });
  assert.equal(blocked.els["mpc-submit"].getAttribute("aria-disabled"), "true", "the check still starts");
});

test("G02: a refused page under ten minutes old gets the entries back, opens More options, says so and does not submit", async () => {
  const rec = { t: Date.now() - 60000, u: "https://turva.dev/tools", m: "https://turva.dev/tools.md", x: "main", s: true, f: true };
  const t = parityTab({ refused: true, store: { "mpc-last": JSON.stringify(rec) } });
  await t.run();
  assert.equal(t.els["mpc-url"].value, "https://turva.dev/tools");
  assert.equal(t.els["mpc-markdownUrl"].value, "https://turva.dev/tools.md");
  assert.equal(t.els["mpc-selector"].value, "main");
  assert.equal(t.els["mpc-strict"].checked, true);
  assert.equal(t.els["mpc-fm-strip"].checked, true);
  assert.equal(t.els["mpc-fm-keep"].checked, false);
  assert.equal(t.details.open, true, "More options opens because an option was set");
  assert.equal(t.els["mpc-kept"].textContent, "Your entries are back in the form below.");
  assert.equal(t.els["mpc-submit"].getAttribute("aria-disabled"), null, "no automatic retry");
  assert.ok("mpc-last" in t.store, "the entry stays until the visitor submits or a normal page loads");
  // The sentence stays over a pageshow; an edit makes it invisible, so that its room stays (3.316.7).
  t.win.on.pageshow();
  assert.deepEqual([t.els["mpc-kept"].textContent, t.els["mpc-kept"].style.visibility], ["Your entries are back in the form below.", undefined]);
  t.els["mpc-url"].on.input();
  assert.equal(t.els["mpc-kept"].style.visibility, "hidden");
  // Only the address was typed: the options stay closed.
  const plain = parityTab({ refused: true, store: { "mpc-last": JSON.stringify({ t: Date.now(), u: "https://turva.dev/tools", s: false, f: false }) } });
  await plain.run();
  assert.equal(plain.els["mpc-url"].value, "https://turva.dev/tools");
  assert.equal(plain.details.open, false);
});

test("G02: an entry older than ten minutes, a normal page and a damaged entry restore nothing and clear the storage", async () => {
  const entry = (age: number) => JSON.stringify({ t: Date.now() - age, u: "https://turva.dev/tools", x: "main", s: true });
  const old = parityTab({ refused: true, store: { "mpc-last": entry(11 * 60000) } });
  await old.run();
  assert.equal(old.els["mpc-url"].value, "");
  assert.equal(old.els["mpc-status"].textContent, "");
  assert.ok(old.removed.includes("mpc-last") && !("mpc-last" in old.store), "the old entry is removed");
  const normal = parityTab({ refused: false, store: { "mpc-last": entry(1000) } });
  await normal.run();
  assert.equal(normal.els["mpc-url"].value, "");
  assert.ok(!("mpc-last" in normal.store), "a page that is not a refusal clears the entry");
  const damaged = parityTab({ refused: true, store: { "mpc-last": "{not json" } });
  await damaged.run();
  assert.equal(damaged.els["mpc-url"].value, "");
  assert.ok(!("mpc-last" in damaged.store), "a damaged entry is removed");
  const future = parityTab({ refused: true, store: { "mpc-last": entry(-5 * 60000) } });
  await future.run();
  assert.equal(future.els["mpc-url"].value, "", "a time stamp in the future is not trusted");
  // The page keeps what the server gave back: a field that already holds a value is not overwritten.
  const full = parityTab({ refused: true, values: { url: "https://turva.dev/guides" }, store: { "mpc-last": entry(1000) } });
  await full.run();
  assert.equal(full.els["mpc-url"].value, "https://turva.dev/guides");
});

test("G02: the served script uses sessionStorage only, holds no network call, and carries no template residue", async () => {
  const js = await (await get("/markdown-parity-check.js")).text();
  assert.ok(js.includes("sessionStorage") && !js.includes("localStorage") && !js.includes("fetch(") && !js.includes("XMLHttpRequest") && !js.includes("document.cookie"));
  assert.ok(js.includes("Your entries are back in the form below."));
  assert.ok(!js.includes("`") && !js.includes("${"), "no template residue in the served script");
});

test("G03: the F2 line of the sample report points to the open-source CLI with --selector and not to the hosted check that refuses other sites", async () => {
  for (const path of ["/samples/audit-report", "/samples/audit-report.md"]) {
    const text = (await (await get(path)).text()).replace(/\s+/g, " ");
    assert.ok(text.includes("markdown-parity-check CLI"), path);
    assert.ok(text.includes("run with --selector set to the product content, reports no missing or changed block in that content."), path);
    assert.ok(!text.includes("run with a selector for the product content"), path);
  }
  const html = await (await get("/samples/audit-report")).text();
  assert.ok(html.includes('The open-source <a href="https://github.com/turva-dev/markdown-parity-check">markdown-parity-check CLI</a>, run with --selector set to the product content'), "the link goes to the repository");
  const twin = await (await get("/samples/audit-report.md")).text();
  assert.ok(!twin.includes("](/markdown-parity-check)"), "the twin has no link to the hosted page in the F2 line");
});

test("G04: a form post whose Accept refuses HTML gets JSON at 200, 403 and 422, and a browser, a bare post and a JSON body keep their forms", async () => {
  const env = { PARITY_LIMITER: limiter(true) };
  const refusesHtml = "text/markdown, application/json;q=0.9, text/html;q=0";
  const cases: Array<[number, URLSearchParams]> = [
    [200, new URLSearchParams({ url: "https://turva.dev/samples/audit-report" })],
    [403, new URLSearchParams({ url: "https://turva.dev/nopage-zzz" })],
    [422, new URLSearchParams({ url: "https://turva.dev/samples/audit-report", selector: "[" })]
  ];
  for (const [status, body] of cases) {
    const res = await post(body, { ...FORM, accept: refusesHtml }, env);
    assert.equal(res.status, status);
    assert.ok((res.headers.get("content-type") || "").startsWith("application/json"), status + ": JSON, got " + res.headers.get("content-type"));
    JSON.parse(await res.text());
    const only = await post(body, { ...FORM, accept: "application/json" }, env);
    assert.equal(only.status, status);
    assert.ok((only.headers.get("content-type") || "").startsWith("application/json"), status + ": plain JSON accept");
    const browser = await post(body, { ...FORM, accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8" }, env);
    assert.equal(browser.status, status);
    assert.ok((browser.headers.get("content-type") || "").startsWith("text/html"), status + ": a browser keeps the page");
    const bare = await post(body, FORM, env);
    assert.ok((bare.headers.get("content-type") || "").startsWith("text/html"), status + ": no Accept keeps the page");
  }
  const jsonBody = await post(JSON.stringify({ url: "https://turva.dev/samples/audit-report" }), { "content-type": "application/json", accept: "text/html" }, env);
  assert.ok((jsonBody.headers.get("content-type") || "").startsWith("application/json"), "a JSON body keeps JSON");
  const refusedJson = await post(new URLSearchParams({ url: "https://turva.dev/tools" }), { ...FORM, accept: refusesHtml }, { PARITY_LIMITER: limiter(false) });
  assert.equal(refusedJson.status, 429);
  assert.ok((refusedJson.headers.get("content-type") || "").startsWith("application/json"), "the refusal answers JSON too");
  // The other routes keep weighing markdown against JSON.
  const home = await get("/", { headers: { accept: "text/markdown, application/json;q=0.9, text/html;q=0" } });
  assert.ok((home.headers.get("content-type") || "").startsWith("text/markdown"), "the home page still prefers the markdown it serves");
});

test("G05: the ARD manifest label carries no version on llms.txt, the API catalog and OpenAPI", async () => {
  const llms = await (await get("/llms.txt")).text();
  assert.ok(llms.includes("- [ARD manifest](https://turva.dev/.well-known/ard.json)"));
  assert.ok(!llms.includes("ARD manifest (v0.91)"));
  const catalog = await (await get("/.well-known/api-catalog")).text();
  assert.ok(catalog.includes('"title":"ARD manifest"') || catalog.includes('"title": "ARD manifest"'));
  assert.ok(!catalog.includes("v0.91"));
  const spec = JSON.parse(await (await get("/openapi.json")).text());
  assert.equal(spec.paths["/.well-known/ard.json"].get.summary, "ARD manifest");
  const ard = JSON.parse(await (await get("/.well-known/ard.json")).text());
  assert.equal(ard.specVersion, "1.0", "the manifest itself still says what it is");
});

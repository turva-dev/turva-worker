import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "../src/worker.ts";
import { unwrapNumbers } from "../test-support/html-text.ts";

// Site 3.311.5 (Codex round 8, 2026-12-21): H01 the retry note asks again for a Markdown URL or selector that was left out of the
// stored entry, H02 the parity POST reads wildcard Accept ranges and the OpenAPI entry lists the HTML answers, H03 the invented date,
// H04 the focus ring of the blog heading, D03 the F1 and F9 links of the last table of the sample report.

const get = (path: string, init: RequestInit = {}, env: object = {}) => worker.fetch(new Request("https://turva.dev" + path, init), env);
const limiter = (success = true) => ({ async limit() { return { success }; } });
const post = (body: URLSearchParams | string, headers: Record<string, string>, env: object) => worker.fetch(new Request("https://turva.dev/markdown-parity-check", {
  method: "POST", headers: { "cf-connecting-ip": "203.0.113.7", ...headers }, body: typeof body === "string" ? body : body.toString()
}), env);
const FORM = { "content-type": "application/x-www-form-urlencoded" };
const isJson = (res: Response) => (res.headers.get("content-type") || "").startsWith("application/json");
const isHtml = (res: Response) => (res.headers.get("content-type") || "").startsWith("text/html");

// ---------------------------------------------------------------------------------------------------------------------------
// H01: a stub of the form page, a little richer than the one of the round 7 tests: a field has a parent that takes inserted nodes,
// the document can create elements, and focus calls are logged in order.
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
      id, hidden: false, textContent: "", value: "", className: "", style: {}, attrs: { ...attrs }, on: {} as Record<string, (ev?: unknown) => void>,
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
  el("mpc-status", {}, { style: {}, getBoundingClientRect: () => ({ top: 0, bottom: 0, height: 0 }) }); el("mpc-kept"); el("mpc-submit", {}, { textContent: "Check parity" });
  el("mpc-url", {}, { value: v.url || "" }); el("mpc-markdownUrl", {}, { value: v.md || "" }); el("mpc-selector", {}, { value: v.sel || "" });
  el("mpc-strict", {}, { checked: false }); el("mpc-fm-keep", {}, { checked: true }); el("mpc-fm-strip", {}, { checked: false });
  el("mpc-example", { "data-url": "https://turva.dev/samples/audit-report" }, { hidden: true });
  const doc = { getElementById: (id: string) => els[id] || null, createElement: () => el("") };
  const win: Stub = { on: {} as Record<string, (e?: any) => void>, sessionStorage, addEventListener(t: string, fn: (e?: any) => void) { this.on[t] = fn; } };
  let prevented = 0;
  const submit = () => form.on.submit({ preventDefault() { prevented++; } });
  const run = async () => {
    const js = await (await get("/markdown-parity-check.js")).text();
    const source = opts.js ? opts.js(js) : js;
    new Function("document", "window", "navigator", "setTimeout", "clearTimeout", source)(doc, win, {}, () => 1, () => {});
  };
  return { els, win, store, details, form, focusLog, run, submit, prevented: () => prevented };
}

const OWED_MD = "The Markdown URL was not kept. Enter it again, or press Check parity again to use the page address.";
const OWED_SEL = "The CSS selector was not kept. Enter it again, or press Check parity again to use the default content area.";
const recent = (extra: object) => JSON.stringify({ t: Date.now() - 60000, u: "https://turva.dev/tools", s: false, f: false, ...extra });

test("H01: a Markdown URL or selector that is left out of the entry leaves only a flag, never the dropped value", async () => {
  const t = parityTab({ refused: false, values: { url: "https://turva.dev/tools", md: "https://turva.dev/company.md#example", sel: 'h1:not([title="@"])' } });
  await t.run();
  t.submit();
  const text = t.store["mpc-last"];
  const rec = JSON.parse(text);
  assert.equal(rec.m, undefined);
  assert.equal(rec.x, undefined);
  assert.equal(rec.dm, 1);
  assert.equal(rec.dx, 1);
  assert.equal(rec.u, "https://turva.dev/tools");
  for (const secret of ["company.md", "example", "title", "@"]) assert.ok(!text.includes(secret), "the entry does not carry " + secret);
  // Plain values are stored and flag nothing, and an empty or blank field flags nothing.
  const plain = parityTab({ refused: false, values: { url: "https://turva.dev/tools", md: "https://turva.dev/tools.md", sel: "main > article" } });
  await plain.run();
  plain.submit();
  const p = JSON.parse(plain.store["mpc-last"]);
  assert.deepEqual({ m: p.m, x: p.x, dm: p.dm, dx: p.dx }, { m: "https://turva.dev/tools.md", x: "main > article", dm: undefined, dx: undefined });
  for (const blank of ["", "   "]) {
    const b = parityTab({ refused: false, values: { url: "https://turva.dev/tools", md: blank, sel: blank } });
    await b.run();
    b.submit();
    const r = JSON.parse(b.store["mpc-last"]);
    assert.equal(r.dm, undefined, "blank Markdown URL: no flag");
    assert.equal(r.dx, undefined, "blank selector: no flag");
  }
});

test("H01: the retry opens More options, marks the owed field and says what is missing", async () => {
  const t = parityTab({ refused: true, store: { "mpc-last": recent({ dm: 1, dx: 1 }) } });
  await t.run();
  assert.equal(t.els["mpc-url"].value, "https://turva.dev/tools");
  assert.equal(t.els["mpc-markdownUrl"].value, "");
  assert.equal(t.els["mpc-selector"].value, "");
  assert.equal(t.details.open, true, "More options opens although no option was set");
  assert.equal(t.els["mpc-kept"].textContent, "The Markdown URL and the CSS selector were not kept. Their fields say what to do.");
  assert.equal(t.els["mpc-markdownUrl"].getAttribute("aria-invalid"), "true");
  assert.equal(t.els["mpc-selector"].getAttribute("aria-invalid"), "true");
  assert.equal(t.els["mpc-markdownUrl-err"].textContent, OWED_MD);
  assert.equal(t.els["mpc-selector-err"].textContent, OWED_SEL);
  assert.equal(t.els["mpc-markdownUrl-err"].className, "verr");
  assert.ok(t.els["mpc-markdownUrl"].getAttribute("aria-describedby")!.includes("mpc-markdownUrl-err"));
  assert.deepEqual(t.focusLog, [], "the script moves no focus while the page loads (Codex round 11 K01)");
  // Only the selector was dropped: the Markdown URL field is not marked and the note names the selector.
  const dx = parityTab({ refused: true, store: { "mpc-last": recent({ dx: 1 }) } });
  await dx.run();
  assert.equal(dx.details.open, true);
  assert.equal(dx.els["mpc-markdownUrl-err"], undefined);
  assert.equal(dx.els["mpc-markdownUrl"].getAttribute("aria-invalid"), null);
  assert.equal(dx.els["mpc-kept"].textContent, "The CSS selector was not kept. Its field says what to do.");
  // Only the Markdown URL: same, for that field.
  const dm = parityTab({ refused: true, store: { "mpc-last": recent({ dm: 1 }) } });
  await dm.run();
  assert.equal(dm.els["mpc-kept"].textContent, "The Markdown URL was not kept. Its field says what to do.");
  // A flag does not override a value that the page already holds.
  const held = parityTab({ refused: true, values: { md: "https://turva.dev/tools.md" }, store: { "mpc-last": recent({ dm: 1 }) } });
  await held.run();
  assert.equal(held.els["mpc-markdownUrl-err"], undefined);
  assert.equal(held.els["mpc-kept"].textContent, "Your other entries are back in the form below.");
});

test("H01: without a flag the retry says that the entries are back: options closed, no marked field, no focus move", async () => {
  const t = parityTab({ refused: true, store: { "mpc-last": recent({}) } });
  await t.run();
  assert.equal(t.els["mpc-kept"].textContent, "Your entries are back in the form below.");
  assert.equal(t.details.open, false);
  assert.equal(t.els["mpc-markdownUrl"].getAttribute("aria-invalid"), null);
  assert.deepEqual(t.focusLog, []);
  t.submit();
  assert.equal(t.prevented(), 0, "the first press submits");
  assert.equal(t.els["mpc-submit"].getAttribute("aria-disabled"), "true");
});

test("H01: the first press is blocked with the note, a second press without typing is the choice of the default", async () => {
  const t = parityTab({ refused: true, store: { "mpc-last": recent({ dm: 1 }) } });
  await t.run();
  const stored = t.store["mpc-last"];
  t.focusLog.length = 0;
  t.submit();
  assert.equal(t.prevented(), 1, "blocked");
  assert.equal(t.els["mpc-submit"].getAttribute("aria-disabled"), null, "the button is not locked");
  assert.equal(t.els["mpc-status"].textContent, OWED_MD);
  assert.deepEqual(t.focusLog, ["mpc-markdownUrl"]);
  assert.equal(t.store["mpc-last"], stored, "a blocked press stores nothing new");
  t.submit();
  assert.equal(t.prevented(), 1, "the second press goes through");
  assert.equal(t.els["mpc-submit"].getAttribute("aria-disabled"), "true");
  assert.equal(JSON.parse(t.store["mpc-last"]).dm, undefined, "an empty field that the visitor chose to leave empty is not owed again");
});

test("H01: typing in the owed field clears its mark and frees the press, and the other owed field still asks", async () => {
  const t = parityTab({ refused: true, store: { "mpc-last": recent({ dm: 1, dx: 1 }) } });
  await t.run();
  t.els["mpc-markdownUrl"].value = "https://turva.dev/tools.md";
  t.els["mpc-markdownUrl"].on.input();
  assert.equal(t.els["mpc-markdownUrl"].getAttribute("aria-invalid"), null);
  assert.equal(t.els["mpc-markdownUrl-err"].textContent, "");
  assert.equal(t.els["mpc-markdownUrl-err"].hidden, true);
  assert.equal(t.els["mpc-selector"].getAttribute("aria-invalid"), "true", "the selector is still owed");
  t.submit();
  assert.equal(t.prevented(), 1, "the selector still blocks the first press");
  t.els["mpc-selector"].value = "main";
  t.els["mpc-selector"].on.input();
  t.submit();
  assert.equal(t.prevented(), 1, "nothing is owed any more, so the press goes through");
  assert.equal(t.els["mpc-submit"].getAttribute("aria-disabled"), "true");
  // Typing in a field that is not owed does not release the others.
  const u = parityTab({ refused: true, store: { "mpc-last": recent({ dx: 1 }) } });
  await u.run();
  u.els["mpc-url"].on.input();
  u.submit();
  assert.equal(u.prevented(), 1);
});

test("H01: the example button resets the owed state", async () => {
  const t = parityTab({ refused: true, store: { "mpc-last": recent({ dm: 1, dx: 1 }) } });
  await t.run();
  t.els["mpc-example"].on.click();
  assert.equal(t.els["mpc-markdownUrl"].getAttribute("aria-invalid"), null);
  assert.equal(t.els["mpc-selector"].getAttribute("aria-invalid"), null);
  t.submit();
  assert.equal(t.prevented(), 0, "the example runs on the first press");
  assert.equal(t.els["mpc-submit"].getAttribute("aria-disabled"), "true");
});

test("H01: mutation check, the tests above fail when the flag or the block is taken out", async () => {
  const flagLine = 'else if (inputValue("mpc-markdownUrl").trim()) rec.dm = 1;';
  const blockLine = "if (owed.length && (noUrl || !owedAsked)) {";
  const js = await (await get("/markdown-parity-check.js")).text();
  assert.ok(js.includes(flagLine) && js.includes(blockLine), "the anchors of the mutations exist in the served script");
  const noFlag = parityTab({ refused: false, values: { url: "https://turva.dev/tools", md: "https://turva.dev/company.md#example" }, js: (s) => s.replace(flagLine, "") });
  await noFlag.run();
  noFlag.submit();
  assert.equal(JSON.parse(noFlag.store["mpc-last"]).dm, undefined, "without the else-if line the flag is gone, so the first H01 test would fail");
  const noBlock = parityTab({ refused: true, store: { "mpc-last": recent({ dm: 1 }) }, js: (s) => s.replace(blockLine, "if (false) {") });
  await noBlock.run();
  noBlock.submit();
  assert.equal(noBlock.prevented(), 0, "without the block the first press submits, so the block test would fail");
});

// Tek-1058 (2026-12-22): a Page URL that is left out of the entry had no flag, so the retry said that the entries were back while
// the Page URL field was empty.
test("Tek-1058: a Page URL that is left out leaves only a flag, and a plain or blank one leaves none", async () => {
  const t = parityTab({ refused: false, values: { url: "https://turva.dev/blog?q=x" } });
  await t.run();
  t.submit();
  const text = t.store["mpc-last"];
  const rec = JSON.parse(text);
  assert.equal(rec.u, undefined);
  assert.equal(rec.du, 1);
  for (const dropped of ["turva.dev", "blog", "q=x"]) assert.ok(!text.includes(dropped), "the entry does not carry " + dropped);
  for (const url of ["https://turva.dev/blog", "", "   "]) {
    const p = parityTab({ refused: false, values: { url } });
    await p.run();
    p.submit();
    assert.equal(JSON.parse(p.store["mpc-last"]).du, undefined, JSON.stringify(url) + ": no flag");
  }
});

test("Tek-1058: the retry says that the Page URL was not kept, alone or with the other dropped fields", async () => {
  const cases: [object, string][] = [
    [{ du: 1 }, "The Page URL was not kept. Enter it again before you retry."],
    [{ du: 1, dm: 1 }, "The Page URL and the Markdown URL were not kept. Enter the Page URL again before you retry."],
    [{ du: 1, dx: 1 }, "The Page URL and the CSS selector were not kept. Enter the Page URL again before you retry."],
    [{ du: 1, dm: 1, dx: 1 }, "The Page URL, the Markdown URL and the CSS selector were not kept. Enter the Page URL again before you retry."]
  ];
  for (const [flags, note] of cases) {
    const t = parityTab({ refused: true, store: { "mpc-last": recent({ u: undefined, ...flags }) } });
    await t.run();
    assert.equal(t.els["mpc-url"].value, "");
    assert.equal(t.els["mpc-kept"].textContent, note);
    // The pageshow of the load does not clear the note.
    t.win.on.pageshow();
    assert.equal(t.els["mpc-kept"].textContent, note);
  }
  // A Page URL that the page already holds is not reported as lost, and not as one that came back.
  const held = parityTab({ refused: true, values: { url: "https://turva.dev/blog" }, store: { "mpc-last": recent({ u: undefined, du: 1 }) } });
  await held.run();
  assert.equal(held.els["mpc-kept"].textContent, "");
});

test("H01: the served script stays ES5 with no backtick and no template placeholder", async () => {
  const js = await (await get("/markdown-parity-check.js")).text();
  assert.ok(!js.includes("`") && !js.includes("${"));
  assert.ok(js.includes("rec.dm = 1") && js.includes("rec.dx = 1"));
  assert.ok(!/=>|\blet\b|\bconst\b/.test(js), "no arrow function and no let or const");
});

// ---------------------------------------------------------------------------------------------------------------------------
// H02
const jsonCases: Array<[string, boolean]> = [
  ["text/markdown, */*;q=0.5, text/html;q=0", true],
  ["text/markdown, application/*;q=0.9, text/html;q=0", true],
  ["text/markdown, application/json;q=0.9, text/html;q=0", true],
  ["application/json", true],
  ["text/*;q=0, */*", true],
  ["application/json;q=0, */*", false],
  ["text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8", false],
  ["*/*", false],
  ["text/html", false],
  ["application/json, text/html", false],
  ["application/*, text/html", false],
  ["text/html;q=0", false]
];

test("H02: the parity POST reads wildcard ranges, so a refused HTML never gets the page, and the tie and the browser stay HTML (400, 413)", async () => {
  const env = { PARITY_LIMITER: limiter(true) };
  for (const [accept, json] of jsonCases) {
    const res = await post(new URLSearchParams({ url: "" }), { ...FORM, accept }, env);
    assert.equal(res.status, 400, accept);
    assert.equal(isJson(res), json, "400 with Accept: " + accept + " is " + res.headers.get("content-type"));
    assert.equal(isHtml(res), !json, "400 with Accept: " + accept);
  }
  const big = "url=" + "a".repeat(9000);
  const wild = await post(big, { ...FORM, accept: "text/markdown, */*;q=0.5, text/html;q=0" }, env);
  assert.equal(wild.status, 413);
  assert.ok(isJson(wild), "413 as JSON");
  const browser = await post(big, { ...FORM, accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8" }, env);
  assert.equal(browser.status, 413);
  assert.ok(isHtml(browser), "413 as a page for a browser");
});

test("H02: the same wildcard rule holds in the result branches (200, 403, 422)", async () => {
  const env = { PARITY_LIMITER: limiter(true) };
  const wildcard = "text/markdown, */*;q=0.5, text/html;q=0";
  const cases: Array<[number, URLSearchParams]> = [
    [200, new URLSearchParams({ url: "https://turva.dev/samples/audit-report" })],
    [403, new URLSearchParams({ url: "https://turva.dev/nopage-zzz" })],
    [422, new URLSearchParams({ url: "https://turva.dev/samples/audit-report", selector: "[" })]
  ];
  for (const [status, body] of cases) {
    const res = await post(body, { ...FORM, accept: wildcard }, env);
    assert.equal(res.status, status);
    assert.ok(isJson(res), status + ": JSON for a wildcard that refuses HTML");
    JSON.parse(await res.text());
    const browser = await post(body, { ...FORM, accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8" }, env);
    assert.equal(browser.status, status);
    assert.ok(isHtml(browser), status + ": a browser keeps the page");
  }
});

test("H02: the rate-limit branches answer JSON for a wildcard that refuses HTML and the page for a browser", async () => {
  const wildcard = "text/markdown, */*;q=0.5, text/html;q=0";
  const browserAccept = "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8";
  const body = new URLSearchParams({ url: "https://turva.dev/tools" });
  const refused = await post(body, { ...FORM, accept: wildcard }, { PARITY_LIMITER: limiter(false) });
  assert.equal(refused.status, 429);
  assert.ok(isJson(refused));
  assert.equal(refused.headers.get("retry-after"), "60");
  const page = await post(body, { ...FORM, accept: browserAccept }, { PARITY_LIMITER: limiter(false) });
  assert.equal(page.status, 429);
  assert.ok(isHtml(page));
  const unavailable = await post(body, { ...FORM, accept: wildcard }, {});
  assert.equal(unavailable.status, 503);
  assert.ok(isJson(unavailable));
  // The site-wide limiter answers plain text, and its CORS header follows the same reading of Accept.
  const siteWild = await post(body, { ...FORM, accept: wildcard }, { RATE_LIMITER: limiter(false), PARITY_LIMITER: limiter(true) });
  assert.equal(siteWild.status, 429);
  assert.equal(siteWild.headers.get("access-control-allow-origin"), "*");
  const siteBrowser = await post(body, { ...FORM, accept: browserAccept }, { RATE_LIMITER: limiter(false), PARITY_LIMITER: limiter(true) });
  assert.equal(siteBrowser.status, 429);
  assert.equal(siteBrowser.headers.get("access-control-allow-origin"), null);
});

test("H02: other routes keep weighing markdown against JSON, and a wildcard does not turn the home page into markdown", async () => {
  const home = await get("/", { headers: { accept: "text/markdown, application/json;q=0.9, text/html;q=0" } });
  assert.ok((home.headers.get("content-type") || "").startsWith("text/markdown"));
  const any = await get("/", { headers: { accept: "*/*" } });
  assert.ok(isHtml(any), "*/* keeps the page");
});

test("H02: OpenAPI lists the HTML answer next to the JSON one on every response of the parity POST", async () => {
  const spec = JSON.parse(await (await get("/openapi.json")).text());
  const responses = spec.paths["/markdown-parity-check"].post.responses;
  for (const code of ["200", "400", "403", "413", "415", "422", "429"]) {
    const content = responses[code].content;
    assert.ok(content["application/json"], code + " keeps JSON");
    assert.deepEqual(content["text/html"], { schema: { type: "string" } }, code + " lists HTML");
  }
  // Round 9 (I03) replaced the wording of these descriptions; the new sentence is pinned in codex-no-slop-2026-12-21-9.test.ts.
  assert.ok(responses["200"].description.includes("A JSON report comes back when the request's Content-Type starts with application/json"), "the 200 description says when each form is sent");
});

// ---------------------------------------------------------------------------------------------------------------------------
// H03, D03
test("H03: the sample report names its delivery date as invented in the same sentence, in the page and in the Markdown twin", async () => {
  const sentence = "The report is complete on the day it is delivered, which in this invented example is 2026-09-08.";
  const html = unwrapNumbers(await (await get("/samples/audit-report")).text());
  assert.ok(html.includes(sentence));
  const twin = await (await get("/samples/audit-report.md")).text();
  assert.ok(twin.includes(sentence));
  assert.ok(!html.includes("delivered, 2026-09-08") && !twin.includes("delivered, 2026-09-08"));
});

test("D03: F1 and F9 in the follow-up column of the error table are links to their sections, in the page and in the twin", async () => {
  const html = await (await get("/samples/audit-report")).text();
  const from = html.indexOf("Follow-up", html.indexOf("Source cited"));
  assert.ok(from > 0, "the error table has a Follow-up column");
  const to = html.indexOf("</table>", from);
  const table = html.slice(from, to);
  assert.ok(table.includes('<a href="#f1-product-prices-and-availability-disagree-across-the-page-structured-data-and-api">F1</a>'), "F1 links");
  assert.ok(table.includes('<a href="#f9-correct-the-published-address">F9</a>'), "F9 links");
  const twin = await (await get("/samples/audit-report.md")).text();
  assert.ok(twin.includes("| [F1](#f1-product-prices-and-availability-disagree-across-the-page-structured-data-and-api) |"));
  assert.ok(twin.includes("| [F9](#f9-correct-the-published-address) |"));
  assert.ok(!/\| F1 \| The implementer/.test(twin) && !/\| F9 \| The implementer/.test(twin), "no bare F1 or F9 cell is left in that table");
});

// ---------------------------------------------------------------------------------------------------------------------------
// H04
test("H04: the blog heading that takes script focus keeps a visible ring for keyboard users and hides it only for pointer focus", async () => {
  const html = await (await get("/blog")).text();
  assert.ok(html.includes("#browse-all-articles:focus:not(:focus-visible){outline:none;}"));
  assert.ok(html.includes("#browse-all-articles:focus-visible{outline:2px solid #5DF18F;outline-offset:3px;}"));
  assert.ok(!html.includes("#browse-all-articles:focus{outline:none;}"), "the plain :focus rule that removed the ring is gone");
});

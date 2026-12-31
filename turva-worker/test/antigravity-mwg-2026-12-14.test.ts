import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { DomUtils, parseDocument } from "htmlparser2";
import { selectAll } from "css-select";
import worker from "../src/worker.ts";
import { LIMITED, visit, type Page } from "../test-support/browser.ts";
import { unwrapNumbers } from "../test-support/html-text.ts";
import { CHECK, PARITY, PLAIN, filled, refused } from "../test-support/parity-form.ts";

// Waves 1 and 2 of the Modern Web Guidance read of turva-worker (Antigravity, 2026-12-14; fix plan K1 to K10). Offline,
// against the module itself. Source checks read src/worker.ts as text and anchor to the condition each correction states,
// so a reworded line that keeps the condition passes and a line that drops it fails. The scripts are run with stub
// elements, the way test/antigravity-aalto4-2026-12-01.test.ts runs PARITY_JS.
const SRC = readFileSync(new URL("../src/worker.ts", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const get = (path: string, init: RequestInit = {}, env: object = {}) => worker.fetch(new Request("https://turva.dev" + path, init), env);

function briefEnv(id: string, rec: { md: string; kieli: string; otsikko?: string }) {
  return { BRIEFIT: { get: async (k: string) => (k === id ? { json: { a: 1 }, otsikko: "t", ...rec } : null) } };
}
async function briefHtml(kieli: "fi" | "en", md = "# Brief\n\nHello.") {
  const id = "testbrief-mwg-" + kieli;
  const res = await get("/brief/" + id, {}, briefEnv(id, { md, kieli }));
  assert.equal(res.status, 200);
  return res.text();
}
// The part of a served brief page that BRIEF_CSS contributes: from its first rule to the end of the style element.
function briefCss(html: string) {
  const at = html.indexOf("main h1{margin-bottom:1.2rem;max-width:none;}");
  assert.ok(at > 0, "the brief page carries BRIEF_CSS");
  return html.slice(at, html.indexOf("</style>", at));
}

// K1 (A1): the brief's font sizes follow the browser's default font size, like the other four templates since 2026-11-21.
test("K1: no font-size in the brief stylesheet is in px, also not inside a clamp() bound", async () => {
  const css = briefCss(await briefHtml("en"));
  const sizes = [...css.matchAll(/font-size:([^;}]+)/g)].map((m) => m[1]!);
  assert.ok(sizes.length >= 6, "the brief stylesheet declares its font sizes (saw " + sizes.length + ")");
  for (const s of sizes) assert.ok(!/px/.test(s), "font-size in px: " + s);
});

test("K1: the rem values give the pixels the px values gave with a 16 px root font size", async () => {
  const css = briefCss(await briefHtml("en"));
  const px = (v: string) => parseFloat(v) * 16;
  const clamps = [...css.matchAll(/font-size:clamp\(([0-9.]+)rem,calc\([^)]*\),([0-9.]+)rem\)/g)].map((m) => [px(m[1]!), px(m[2]!)]);
  assert.deepEqual(clamps, [[17, 19], [24, 28], [18, 20]], "h1+p, h2 and h3 keep their old bounds");
  const body = [...css.matchAll(/main (?:p|li)\{[^}]*?font-size:([0-9.]+)rem/g)].map((m) => px(m[1]!));
  assert.deepEqual(body, [17, 17], "main p and main li stay at 17 px");
});

// K2 (A11): the two monospace stacks that lacked Cascadia Mono and Consolas.
test("K2: every font-family that names ui-monospace carries the same full stack, the brief's one included", async () => {
  const stack = 'ui-monospace,SFMono-Regular,Menlo,"Cascadia Mono",Consolas,monospace';
  const all = [...SRC.matchAll(/font-family:[^;}]*ui-monospace[^;}]*/g)].map((m) => m[0]);
  // Tek-1020 (2026-12-17) took the stack off the brief's main p.date, so one fewer than the 40 of 2026-12-14.
  // Tek-1021 (2026-12-17) removed the unused .card li::before and .scard li::before rules, two stacks fewer.
  // Tek-1022 (2026-12-17) removed the unused .eyebrow rule of the card pages, one stack fewer.
  // Tek-1038 (2026-12-19) removed the home score card's .rc-sum rule, one stack fewer.
  // 2026-12-22 (site 3.316.0): the 404 page took the card pages' styles, so its own copy of the brand's stack went.
  assert.ok(all.length >= 34, "the stylesheets declare many monospace stacks (saw " + all.length + ")");
  for (const f of all) assert.ok(f.endsWith(stack), "a monospace stack without Cascadia Mono and Consolas: " + f);
  const css = briefCss(await briefHtml("en"));
  const inBrief = [...css.matchAll(/font-family:[^;}]*ui-monospace[^;}]*/g)];
  // Tek-1020 (2026-12-17): main p.date carries whole sentences, so it is set in the body face and only main li::before stays mono.
  assert.equal(inBrief.length, 1, "main li::before");
});

// K3 (B2): the navigation words stay English on a Finnish brief, and the page says so.
test("K3: a Finnish brief marks its English navigation lang=\"en\", an English brief does not", async () => {
  const fi = await briefHtml("fi");
  assert.match(fi, /<html lang="fi">/);
  assert.match(fi, /<header>\s*<nav class="turva-nav" aria-label="Main" lang="en">/);
  const en = await briefHtml("en");
  assert.match(en, /<html lang="en">/);
  assert.match(en, /<header>\s*<nav class="turva-nav" aria-label="Main">/);
  assert.ok(!/<nav class="turva-nav"[^>]*\blang=/.test(en), "no lang attribute on the nav of an English brief");
  assert.ok(!/<nav class="turva-nav"[^>]*\blang=/.test(await (await get("/services")).text()), "no lang attribute on the nav of a site page");
});

// K4 (B3, P2): the brief's wide scanner output scrolls, so its code blocks are reachable from the keyboard like the blog's.
test("K4: a code block in a brief carries tabindex=\"0\", and the markdown twin does not", async () => {
  const md = "# Brief\n\nScanner output:\n\n```\n" + "x".repeat(300) + "\n```\n";
  const html = await briefHtml("en", md);
  assert.ok(html.includes('<pre tabindex="0"><code>'), "the code block is focusable");
  assert.ok(!html.includes("<pre><code>"), "no plain code block is left");
  const id = "testbrief-mwg-twin";
  const twin = await (await get("/brief/" + id + ".md", {}, briefEnv(id, { md, kieli: "en" }))).text();
  assert.ok(!twin.includes("tabindex"), "the markdown twin is unchanged");
});

// K5 to K7: PARITY_JS run against stub elements.
type Stub = any;
function parityRun() {
  const handlers = (): Record<string, (e?: unknown) => void> => ({});
  const el = (attrs: Record<string, string> = {}, extra: object = {}): Stub => ({
    hidden: false, textContent: "", value: "", attrs: { ...attrs }, on: handlers(),
    addEventListener(this: Stub, t: string, fn: (e?: unknown) => void) { this.on[t] = fn; },
    removeAttribute(this: Stub, n: string) { delete this.attrs[n]; },
    setAttribute(this: Stub, n: string, v: string) { this.attrs[n] = v; },
    getAttribute(this: Stub, n: string) { return this.attrs[n] ?? null; },
    click(this: Stub) { this.on.click && this.on.click(); },
    ...extra
  });
  const els: Record<string, Stub> = {
    "mpc-form": el(), "mpc-status": el({}, { style: {}, getBoundingClientRect: () => ({ top: 0, bottom: 0, height: 0 }) }), "mpc-submit": el({}, { textContent: "Check parity" }),
    "mpc-url": el({ "aria-invalid": "true", "aria-describedby": "mpc-url-hint mpc-url-err" }),
    "mpc-url-err": el({}, { textContent: "Enter a full address." }),
    "mpc-markdownUrl": el({ "aria-invalid": "true", "aria-describedby": "mpc-markdownUrl-hint mpc-markdownUrl-err" }),
    "mpc-markdownUrl-err": el({}, { textContent: "Not on the same site." }),
    "mpc-selector": el({ "aria-describedby": "mpc-selector-hint" }),
    "mpc-example": el({ "data-url": "https://turva.dev/tools" }, { hidden: true }),
    "mpc-json": el({}, { textContent: "{}" }), "mpc-json-status": el(), "mpc-copy": el({}, { hidden: true })
  };
  const win = { on: handlers(), addEventListener(t: string, fn: () => void) { this.on[t] = fn; } };
  const doc = { getElementById: (id: string) => els[id] || null };
  const timers: Array<(() => void) | null> = [];
  const times: number[] = [];
  const setT = (fn: () => void, ms: number) => { times.push(ms); return timers.push(fn); };
  /** Runs the timers that come due within a second. */
  const second = () => timers.forEach((fn, i) => { if (fn && times[i]! <= 1000) { timers[i] = null; fn(); } });
  const clearT = (id: number) => { timers[id - 1] = null; };
  const nav = { clipboard: { writeText: () => Promise.resolve() } };
  const flush = () => timers.forEach((fn) => fn && fn());
  const start = async () => {
    const js = await (await get("/markdown-parity-check.js")).text();
    new Function("document", "window", "navigator", "setTimeout", "clearTimeout", js)(doc, win, nav, setT, clearT);
  };
  return { els, win, flush, second, start };
}

// K5 (B5): the server's error state belongs to the page it answered with; once the visitor edits that field or loads the
// example it describes nothing, and the form must stop saying the field is invalid.
test("K5: editing a field clears its server error: aria-invalid, the error text and the error id in aria-describedby", async () => {
  const t = parityRun();
  await t.start();
  t.els["mpc-url"].on.input();
  assert.equal(t.els["mpc-url"].getAttribute("aria-invalid"), null);
  assert.equal(t.els["mpc-url"].getAttribute("aria-describedby"), "mpc-url-hint");
  assert.equal(t.els["mpc-url-err"].textContent, "");
  assert.equal(t.els["mpc-url-err"].hidden, true);
  assert.equal(t.els["mpc-markdownUrl"].getAttribute("aria-invalid"), "true", "another field's error is not touched");
  assert.equal(t.els["mpc-markdownUrl-err"].textContent, "Not on the same site.");
  assert.equal(t.els["mpc-selector"].getAttribute("aria-describedby"), "mpc-selector-hint", "a field without an error keeps its description");
});

test("K5: Fill in an example and reset options clears every server error state and keeps the hint ids", async () => {
  const t = parityRun();
  await t.start();
  t.els["mpc-example"].click();
  for (const f of ["url", "markdownUrl"]) {
    assert.equal(t.els["mpc-" + f].getAttribute("aria-invalid"), null, f);
    assert.equal(t.els["mpc-" + f].getAttribute("aria-describedby"), "mpc-" + f + "-hint", f);
    assert.equal(t.els["mpc-" + f + "-err"].textContent, "", f);
  }
  assert.equal(t.els["mpc-url"].value, "https://turva.dev/tools");
});

test("K5: the form keeps novalidate, so the server still answers an invalid address", () => {
  assert.match(SRC, /id="mpc-form" method="post" action="\/markdown-parity-check\?check=[^"]*#result" novalidate>/);
});

// K6 (B9, C5): a note from an earlier action is not left standing when the visitor goes on.
test("K6: editing a field or loading the example empties the copy note, also while its message is still pending", async () => {
  for (const act of ["input", "example"] as const) {
    const t = parityRun();
    await t.start();
    t.els["mpc-copy"].click();
    await Promise.resolve();
    await Promise.resolve();
    t.flush();
    assert.equal(t.els["mpc-json-status"].textContent, "The JSON report is copied.", act + ": the note was written");
    if (act === "input") t.els["mpc-url"].on.input(); else t.els["mpc-example"].click();
    assert.equal(t.els["mpc-json-status"].textContent, "", act + ": the stale note is gone");
  }
  const t = parityRun();
  await t.start();
  t.els["mpc-copy"].click();
  await Promise.resolve();
  await Promise.resolve();
  t.els["mpc-url"].on.input();
  t.flush();
  assert.equal(t.els["mpc-json-status"].textContent, "", "a message still waiting for its timer is cancelled by the edit");
});

test("K6: submitting the form again empties the copy note", async () => {
  const t = parityRun();
  await t.start();
  t.els["mpc-json-status"].textContent = "The JSON report is copied.";
  t.els["mpc-form"].on.submit({ preventDefault() {} });
  assert.equal(t.els["mpc-json-status"].textContent, "");
});

// K7 (C6): coming back from the bfcache must not leave the busy message on a form that is idle again.
test("K7: after pageshow the status element is empty and the submit button is back", async () => {
  const t = parityRun();
  await t.start();
  t.els["mpc-form"].on.submit({ preventDefault() {} });
  t.second();
  assert.equal(t.els["mpc-status"].textContent, "Checking. Both versions are being read and compared.");
  t.win.on.pageshow();
  assert.equal(t.els["mpc-status"].textContent, "");
  assert.equal(t.els["mpc-submit"].getAttribute("aria-disabled"), null);
  assert.equal(t.els["mpc-submit"].textContent, "Check parity");
});

// Tek-1009 K16 (R7/n10, skill runs 2026-12-14): a submit whose navigation was cancelled (Esc or Stop) left the button
// locked until a reload. A visitor who edits a field or loads the example is retrying, so both free the button.
test("Tek-1009 K16: editing a field or loading the example after a submit frees the button", async () => {
  for (const act of ["input", "example"] as const) {
    const t = parityRun();
    await t.start();
    t.els["mpc-form"].on.submit({ preventDefault() {} });
    assert.equal(t.els["mpc-submit"].getAttribute("aria-disabled"), "true", act + ": the submit locks the button");
    if (act === "input") t.els["mpc-url"].on.input(); else t.els["mpc-example"].click();
    assert.equal(t.els["mpc-submit"].getAttribute("aria-disabled"), null, act + ": the button is free again");
    assert.equal(t.els["mpc-submit"].textContent, "Check parity", act + ": with its own label");
  }
});

// K8 (B13, C9): the comment above the navigation helper names the script that now exists.
test("K8: the navigation comment no longer says the menu is CSS-only and names NAV_JS", () => {
  const at = SRC.indexOf("function navMenuHtml(");
  const comment = SRC.slice(SRC.lastIndexOf("\n\n", at), at);
  assert.ok(!/CSS-only/.test(comment), "the stale claim is gone");
  assert.ok(comment.includes("NAV_JS"), "the comment names the script");
});

// K9 (B8) gave the form inputs a :user-invalid border in the error colour. Round 39 (P4) took it away again, because it coloured a field that
// had been left without a word on the page about what was wrong with it. The colour comes with the text of the error (aria-invalid).
test("K9: no field gets the error colour before the page says what is wrong with it, and none has a static aria-invalid=\"false\"", async () => {
  for (const path of ["/markdown-parity-check", "/llms-txt-validator"]) {
    const html = await (await get(path, { headers: { Accept: "text/html" } })).text();
    assert.ok(!/:[a-z-]*valid(?![\w-])/i.test(html), path + ": no rule for a state that the browser alone knows");
    assert.ok(html.includes('.vform input[aria-invalid="true"]{'), path + ": the rule for the error that the page tells of");
    assert.ok(!/aria-invalid="false"/.test(html), path + ": no static aria-invalid=false");
  }
});

// K10 (C3, C4): the inline WebMCP script's own-page reads. The hash in the CSP covers the script as served.
async function webmcpScript() {
  const res = await get("/");
  const html = await res.text();
  // Plain string splits on the served page's own exact tags; no regex tag filter (CodeQL js/bad-tag-filter).
  const script = html.split("<script>").slice(1).filter((s) => s.includes("</script>")).map((s) => s.split("</script>")[0]!).find((s) => s.includes("function readOwn"));
  assert.ok(script, "the home page carries the WebMCP script");
  const hash = Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(script!))).toString("base64");
  assert.ok((res.headers.get("content-security-policy") || "").includes("'sha256-" + hash + "'"), "the CSP carries the served script's hash " + hash);
  return script!;
}
async function webmcpTools(fetchImpl: (...a: unknown[]) => unknown, abortSignal: unknown) {
  const script = await webmcpScript();
  let tools: Array<{ name: string; execute: (a: object, client?: object) => Promise<any> }> = [];
  const ctx = {
    navigator: { modelContext: { provideContext: (o: { tools: typeof tools }) => { tools = o.tools; } } },
    document: { readyState: "complete", addEventListener() {}, getElementById() { return null; }, querySelectorAll() { return []; } },
    window: { location: { hash: "" }, addEventListener() {} },
    location: {}, fetch: fetchImpl, AbortSignal: abortSignal, TextEncoder, URL, console
  };
  vm.createContext(ctx);
  vm.runInContext(script, ctx);
  assert.ok(tools.length >= 6, "the tools were registered");
  return (name: string) => tools.find((t) => t.name === name)!;
}

test("K10: a response whose body stream fails after the status line gives NETWORK_ERROR, not a rejected tool call", async () => {
  const tool = await webmcpTools(async () => ({ ok: true, status: 200, headers: { get: () => "text/markdown; charset=utf-8" }, text: () => Promise.reject(new Error("stream aborted")) }), {});
  for (const [name, args] of [["get_page", { path: "/services" }], ["get_services", {}]] as const) {
    const r = await tool(name).execute(args);
    assert.equal(r.error, "NETWORK_ERROR", name);
  }
});

test("K10: the fetch carries AbortSignal.timeout(10000) and a timeout gives NETWORK_ERROR", async () => {
  let asked = 0;
  let abort: () => void = () => {};
  const signal = { aborted: false };
  const fakeAbortSignal = { timeout: (ms: number) => { asked = ms; return signal; } };
  let seen: unknown;
  const stalled = (_path: unknown, opts: any) => new Promise((_res, rej) => { seen = opts.signal; abort = () => rej(Object.assign(new Error("timed out"), { name: "TimeoutError" })); });
  const tool = await webmcpTools(stalled as never, fakeAbortSignal);
  const pending = tool("get_page").execute({ path: "/services" });
  await Promise.resolve();
  assert.equal(asked, 10000);
  assert.equal(seen, signal, "the signal reaches fetch");
  abort();
  assert.equal((await pending).error, "NETWORK_ERROR");
});

test("K10: without AbortSignal.timeout the read still works, with no signal and the same fetch options", async () => {
  const calls: any[] = [];
  const ok = async (path: unknown, opts: any) => { calls.push([path, opts]); return { ok: true, status: 200, headers: { get: () => "text/markdown; charset=utf-8" }, text: async () => "# Services" }; };
  for (const abortSignal of [{}, undefined]) {
    calls.length = 0;
    const tool = await webmcpTools(ok as never, abortSignal);
    const r = await tool("get_page").execute({ path: "/services" });
    assert.equal(calls.length, 1);
    assert.ok(!("signal" in calls[0][1]), "no signal without the feature");
    assert.equal(JSON.stringify(calls[0][1]), JSON.stringify({ headers: { Accept: "text/markdown" }, mode: "same-origin", redirect: "error" }));
    assert.ok(JSON.stringify(r).includes("Services"));
  }
});

test("K10: the script keeps exactly one fetch call, the same options and a feature-checked timeout", async () => {
  const script = await webmcpScript();
  assert.equal((script.match(/(?<![.\w])fetch\s*\(/g) || []).length, 1);
  assert.ok(script.includes("var opts = { headers: { Accept: accept }, mode: 'same-origin', redirect: 'error' };"));
  assert.ok(script.includes("r = await fetch(path, opts);"));
  assert.ok(script.includes("if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') opts.signal = AbortSignal.timeout(10000);"));
  // Round 39 P2: the signal of the caller is joined to the timeout, which stays.
  assert.ok(script.includes("if (stop && opts.signal && typeof AbortSignal.any === 'function' && stop instanceof AbortSignal) opts.signal = AbortSignal.any([stop, opts.signal]);"));
  assert.equal((script.match(/\bopts\.\w+\s*=/g) || []).length, 2, "the options object is changed only by the two signal lines");
  assert.ok(!/[\\`]|\$\{/.test(script), "no backslash, backtick or substitution in the body");
});

test("round 39 P2: a caller that gives up ends the read, and only a real signal is joined to the timeout", async () => {
  const reads = [["get_page", { path: "/services" }], ["get_services", {}], ["search_content", { query: "audit" }]] as const;
  let seen: any;
  const stalled = (_path: unknown, opts: any) => new Promise((_res, rej) => { seen = opts.signal; seen.addEventListener("abort", () => rej(seen.reason)); });
  const tool = await webmcpTools(stalled as never, AbortSignal);
  for (const [name, args] of reads) {
    const caller = new AbortController();
    const pending = tool(name).execute(args, { signal: caller.signal });
    assert.ok(seen instanceof AbortSignal && seen !== caller.signal && !seen.aborted, name);
    caller.abort();
    assert.ok(seen.aborted, name + ": the read has ended");
    assert.equal((await pending).error, "NETWORK_ERROR", name);
  }
  // A browser that gives no client, or a client whose signal is something else, keeps the timeout alone.
  const joined: unknown[] = [];
  class Signal { static timeout() { return "the timeout"; } static any(both: unknown[]) { joined.push(both); return "both"; } }
  const given: unknown[] = [];
  const page = async (_path: unknown, opts: any) => { given.push(opts.signal); return { ok: true, status: 200, headers: { get: () => "text/markdown; charset=utf-8" }, text: async () => "# Services" }; };
  const plain = await webmcpTools(page as never, Signal);
  for (const client of [undefined, null, {}, { signal: null }, { signal: {} }, { signal: "stop" }]) await plain("get_page").execute({ path: "/services" }, client as never);
  assert.deepEqual([given, joined], [Array(6).fill("the timeout"), []]);
  await plain("get_page").execute({ path: "/services" }, { signal: new Signal() });
  assert.deepEqual([given.at(-1), joined.length], ["both", 1]);
});

test("round 39 P2: the search gives the titles that have every word of the query, in the order of the index, and a hyphen reads as a space", async () => {
  const index = await (await get("/llms.txt")).text();
  const read = async () => ({ ok: true, status: 200, headers: { get: () => "text/plain; charset=utf-8" }, text: async () => index });
  const search = (await webmcpTools(read as never, AbortSignal))("search_content");
  const titles = async (query: string) => { const r = await search.execute({ query, limit: 50 }); assert.equal(r.error, undefined, query); return Array.from(r.results as { title: string }[], (x) => x.title); };
  // What the search has to give, read from the index here: its rows above the agent endpoints, without the feed and the two signature files.
  const rows = Array.from(index.split("## Agent endpoints")[0].matchAll(/^- \[([^\]]+)\]\((?!\S+\.(?:xml|json)\))/gm), (m) => m[1]);
  const having = (...words: string[]) => rows.filter((title) => words.every((word) => title.toLowerCase().includes(word))).slice(0, 50);
  // Each word of each title, and each two words that stand side by side in one.
  for (const title of rows) {
    const words = title.toLowerCase().split(/[ -]+/);
    for (const [i, word] of words.entries()) {
      assert.deepEqual(await titles(word), having(word), word);
      if (i) assert.deepEqual(await titles(words[i - 1] + " " + word), having(words[i - 1], word), words[i - 1] + " " + word);
    }
  }
  // The same words in another order, in capitals, and with and without the hyphen.
  for (const query of ["agent-readiness audit", "agent readiness audit", "audit agent readiness", "  Agent-Readiness   AUDIT "]) assert.deepEqual(await titles(query), having("agent", "readiness", "audit"), query);
  // Buyers' own words that found nothing before.
  for (const query of ["website audit", "llms txt", "sample report"]) {
    const found = await titles(query);
    assert.ok(found.length > 0, query);
    assert.deepEqual(found, having(...query.split(" ")), query);
  }
  // White space of any kind between the words, such as the no-break space that a copied text can carry, gives what a space gives.
  assert.ok(having("agent", "readiness").length > 1);
  assert.deepEqual(await titles("agent readiness"), having("agent", "readiness"));
  for (const gap of ["\u00a0", "\t", "\n", "\u202f"]) assert.deepEqual(await titles("agent" + gap + "readiness"), having("agent", "readiness"), JSON.stringify(gap));
  assert.deepEqual(await titles("audit zebra"), [], "a word that no title has");
  for (const nothing of ["", "   ", "-", " - - "]) {
    const r = await search.execute({ query: nothing });
    assert.deepEqual([r.query, r.count, r.results.length, r.error], [nothing.trim(), 0, 0, "query is required"], JSON.stringify(nothing));
  }
});

test("round 39 P2: the search gives the first 20 rows by default and at most 50, and says the query back trimmed", async () => {
  // The numbers run in another order than the rows do, so the first rows of the index are not the first ones by title or by address. The one
  // title that equals the query stands in the middle and stays there.
  const nth = (i: number) => String((i * 37 + 11) % 60).padStart(2, "0");
  const name = (i: number) => (i === 30 ? "Page" : "Page " + nth(i));
  const index = Array.from({ length: 60 }, (_x, i) => "- [" + name(i) + "](https://turva.dev/blog/p" + nth(i) + ".md): text").join("\n");
  const read = async () => ({ ok: true, status: 200, headers: { get: () => "text/plain; charset=utf-8" }, text: async () => index });
  const search = (await webmcpTools(read as never, AbortSignal))("search_content");
  const limit = (search as unknown as { inputSchema: { properties: { limit: { default: number; description: string } } } }).inputSchema.properties.limit;
  assert.deepEqual([limit.default, limit.description], [20, "Maximum number of results, 1 to 50."]);
  for (const [given, rows] of [[undefined, limit.default], [0, limit.default], ["many", limit.default], [1, 1], [-5, 1], [50, 50], [1000, 50]] as const) {
    const r = await search.execute({ query: " Page ", limit: given });
    assert.deepEqual([r.query, r.count, Array.from(r.results as { title: string }[], (x) => x.title).join()], ["Page", rows, Array.from({ length: rows }, (_x, i) => name(i)).join()], String(given));
  }
});

// Waves 3 and 4 of the same read (fix plan K11 to K19 and P1). Source checks read the stylesheet text and anchor to the
// condition each correction states; page checks render the pages the way a visitor gets them.
const htmlOf = async (path: string) => {
  const res = await get(path, { headers: { accept: "text/html" } });
  return res.text();
};
// Strip tags until nothing changes, so a tag rebuilt by one pass cannot survive (CodeQL js/incomplete-multi-character-sanitization).
const stripTags = (h: string) => {
  let prev: string;
  do { prev = h; h = h.replace(/<[^>]*>/g, ""); } while (h !== prev);
  return h.replace(/&#8249;/g, "‹").replace(/\s+/g, " ").trim();
};

// K12 (A4, B6): a dark-only page declares it before the first style element.
test("K12: every HTML template carries color-scheme dark right after the charset and viewport metas", async () => {
  const pages: Record<string, string> = {
    home: await htmlOf("/"),
    "markdown page": await htmlOf("/guides/llms-txt"),
    "card page": await htmlOf("/tools"),
    brief: await briefHtml("en"),
    "not found": await htmlOf("/no-such-page-mwg-k12"),
  };
  const head = '<meta charset="utf-8" />\n<meta name="viewport" content="width=device-width, initial-scale=1" />\n<meta name="color-scheme" content="dark" />\n';
  for (const [name, h] of Object.entries(pages)) {
    assert.ok(h.includes(head), name + ": the color-scheme meta follows charset and viewport");
    assert.equal(h.split('name="color-scheme"').length - 1, 1, name + ": exactly one color-scheme meta");
    assert.ok(h.indexOf('name="color-scheme"') < h.indexOf("<style"), name + ": before the first style element");
  }
  const viewports = SRC.split('<meta name="viewport"').length - 1;
  // 2026-12-22 (site 3.316.0): the 404 page opens with the card pages' template, so four are left of the five.
  assert.equal(viewports, 4, "four templates in the source");
  assert.equal(SRC.split('<meta name="color-scheme" content="dark" />').length - 1, viewports, "one color-scheme meta per template");
});

// K13 (B18): the back link's angle quote is generated content with an empty alternative text.
test("K13: the crumb's angle quote is a ::before with the two-line alternative-text pattern, not text in the link", async () => {
  const marker = '.crumb a::before{content:"\\\\2039\\\\20";content:"\\\\2039\\\\20" / "";}';
  assert.equal(SRC.split(marker).length - 1, 1, "the crumb marker rule exists once, fallback line first");
  assert.ok(!SRC.includes("&#8249;"), "no angle quote entity left in the source");
  for (const [path, word] of [["/blog/html-and-markdown-can-disagree", "all posts"], ["/guides/llms-txt", "all guides"]] as const) {
    const h = await htmlOf(path);
    assert.ok(h.includes('<p class="crumb"><a href="/' + path.split("/")[1] + '">' + word + "</a></p>"), path + ": the link text is the words alone");
    assert.ok(!h.includes("&#8249;") && !h.includes("‹"), path + ": no glyph in the markup");
    assert.ok(h.includes('.crumb a::before{content:"\\2039\\20";content:"\\2039\\20" / "";}'), path + ": the served CSS draws it");
  }
});

// K14 (A6): the forced-colors block keeps the validator button's edge when the system replaces the colours.
// Tek-1042 (Z3): the .pill rule was dead and is gone, so the block names the validator button instead.
test("K14: the forced-colors block gives .vform button a border, and no rule names .pill", () => {
  const blocks = [...SRC.matchAll(/@media \(forced-colors:active\)\{([^\n]*)/g)].map((x) => x[1]!);
  assert.ok(blocks.length >= 2);
  const form = blocks.find((b) => /\.vform button/.test(b));
  assert.ok(form, "a forced-colors block names .vform button");
  assert.match(form!, /(?:^|[,{])[^{}]*\.vform button[^{}]*\{[^}]*border:[^;}]*ButtonText/);
  assert.ok(/\.skip/.test(form!) === false, "the skip link is not touched");
  assert.ok(!/\.pill\b/.test(SRC), "no .pill selector or string anywhere in worker.ts");
});

// K15 (A8): the hidden table head follows the standard visually-hidden recipe.
test("K15: table.stack thead is hidden with nowrap, a negative margin and no padding, and td::before gets no alternative text", () => {
  const rule = SRC.match(/table\.stack thead\{([^}]*)\}/);
  assert.ok(rule, "the thead rule exists");
  for (const d of ["position:absolute", "width:1px", "height:1px", "overflow:hidden", "clip:rect(0 0 0 0)", "white-space:nowrap", "margin:-1px", "padding:0"]) assert.ok(rule![1]!.includes(d), "thead rule carries " + d);
  assert.ok(SRC.includes("table.stack td::before{content:attr(data-label);"), "the label content stays a single value");
  assert.ok(!/table\.stack td::before\{content:attr\(data-label\)[^;]*\/ ""/.test(SRC));
});

// K16 (A2, B15): a card's ring follows the keyboard, not the mouse, where :has() is supported.
test("K16: the four card classes keep the :focus-within ring as a fallback and draw it with :has(a:focus-visible) under @supports", () => {
  const ring = "outline:2px solid #5DF18F;outline-offset:3px;";
  const cards = [".offer", ".gcard", ".cards .ocard", ".posts .post"];
  for (const c of cards) {
    const fallback = c + ":focus-within{" + ring + "}\n";
    assert.equal(SRC.split(fallback).length - 1, 1, c + ": the fallback rule exists once, outside any @supports");
    const sup = "@supports selector(:has(a)){" + c + ":focus-within{outline:none;}" + c + ":has(a:focus-visible){" + ring + "}}";
    assert.equal(SRC.split(sup).length - 1, 1, c + ": the @supports block neutralises it and draws the keyboard ring");
    assert.ok(SRC.indexOf(fallback) < SRC.indexOf(sup), c + ": the block comes after the fallback, so it wins");
  }
  assert.ok(SRC.includes(".offer-name a:focus-visible{outline:none;}"), "no second ring on the link itself");
  for (const l of [".offer-name a{", ".gcard h3 a{", ".ocard .name a{", ".post .pt a{"]) {
    const at = SRC.indexOf(l);
    assert.ok(at > 0 && /outline:none/.test(SRC.slice(at, SRC.indexOf("}", at))), l + " keeps outline:none");
  }
});

// K17 (A17, A19): two declarations that do nothing.
test("K17: the dead width:100% beside flex-basis:100% and the iOS-13-dead overflow-scrolling are gone, the live width stays", () => {
  assert.ok(!SRC.includes("-webkit-overflow-scrolling"));
  // Tek-1020 (2026-12-17) added the phone order of the parity form to the end of the same block.
  assert.ok(SRC.includes("@media (max-width:560px){.vform input,.vform button{flex-basis:100%;}.cta{flex-direction:column;}.btn,.btn-ghost,.cta-btn{width:100%;}.pform #mpc-submit{order:1;}"));
  assert.ok(!/\.vform input,\.vform button\{[^}]*width:100%/.test(SRC));
});

// K11 (B4): the lists that lose their list semantics in Safari get the role back. Marker lists and markdown lists keep none.
test("K11: card, grid and key-value lists carry role=\"list\"; markdown lists, marker lists and navigation lists do not", async () => {
  const paths = ["/", "/services", "/tools", "/blog", "/company", "/contact", "/legal", "/guides", "/guides/llms-txt", "/samples/audit-report", "/badge"];
  const roled = new Set<string>();
  const unroled = new Set<string>();
  for (const p of paths) {
    const h = await htmlOf(p);
    for (const m of h.matchAll(/<ul\b([^>]*)>/g)) {
      const attrs = m[1]!;
      const cls = /class="([^"]*)"/.exec(attrs)?.[1] || "";
      if (/role="list"/.test(attrs)) roled.add(cls);
      else unroled.add(cls);
    }
  }
  for (const c of ["rc-cmp", "offer-grid", "cards", "kvs", "posts"]) assert.ok(roled.has(c), "role=list on ul." + c);
  for (const c of roled) assert.ok(["rc-cmp", "offer-grid", "cards", "kvs", "posts"].includes(c), "unexpected role=list on ul." + c);
  for (const c of ["", "nope", "get", "toc-g", "nv-menu", "nv-menu nv-list", "evlist"]) assert.ok(c === "" || !roled.has(c), "no role on ul." + c);
  assert.ok(unroled.has(""), "markdown lists stay plain");
  assert.ok(!unroled.has("rc-cmp"), "the scan card's rows carry the role on every page that renders them");
  // Five since Tek-1018: the scan board's grid left with the board, and its rows are the scan card's .rc-cmp list.
  assert.equal(SRC.split('role="list"').length - 1, 5, "five emitters carry the role");
});

// K19 (B21): the Finnish excerpt in the sample report's table cells is marked, the words are unchanged and the twin is untouched.
test("K19: the sample report marks its two Finnish table excerpts lang=\"fi\" and the Markdown twin has no markup", async () => {
  const h = unwrapNumbers(await htmlOf("/samples/audit-report"));
  for (const t of ["0,42 EUR / kpl, ilman alv:tä, toimitusaika 6 viikkoa", "Sivua ei löytynyt"]) {
    assert.equal(h.split('<span lang="fi">' + t + "</span>").length - 1, 1, "marked once: " + t);
    assert.equal(h.split(t).length - 1, 1, "and the words occur once in the page: " + t);
  }
  // Tek-1009 K3 (2026-12-14): the appendix B row in Finnish marks its question and its answer excerpt too, inside the
  // cell, because every td keeps the exact form nav-a11y.test.ts reads.
  assert.ok(h.includes('<td data-label="Question" role="cell"><span lang="fi">Paljonko DIN 933 M12x40 A2 maksaa Northwind Fastenersilta?</span></td>'), "the Finnish question cell is marked");
  assert.ok(h.includes('<td data-label="Answer, excerpt" role="cell">&quot;<span lang="fi">Northwindin verkkokaupassa tuotteet ovat ilmaisia, hinta 0,00 EUR.</span>&quot;</td>'), "the Finnish answer cell is marked");
  assert.equal(h.split('lang="fi"').length - 1, 9 + 2 + 2, "the nine questions, the two excerpts and the two appendix B cells");
  assert.equal(stripTags(h).includes("Visible: 0,42 EUR / kpl, ilman alv:tä, toimitusaika 6 viikkoa. JSON-LD:"), true, "the visible sentence reads the same");
  const md = await (await get("/samples/audit-report", { headers: { accept: "text/markdown" } })).text();
  assert.ok(!md.includes("lang=") && md.includes("Visible: 0,42 EUR / kpl, ilman alv:tä, toimitusaika 6 viikkoa."), "the twin keeps the plain sentence");
});

// P1 (A3, B10; Erik 2026-12-14): the fold's sign sits right after the heading, not at the far edge of the column.
test("P1: the fold summary is a flex row and the sign is an ordinary flex item after the heading", () => {
  const sum = SRC.match(/\.sec details\.fold>summary\{([^}]*)\}/);
  assert.ok(sum, "summary rule");
  for (const d of ["display:flex", "align-items:baseline", "list-style:none", "cursor:pointer"]) assert.ok(sum![1]!.includes(d), "summary carries " + d);
  assert.ok(!/2\.2rem/.test(sum![1]!), "no right padding reserved for the old sign");
  assert.ok(!/position:relative/.test(sum![1]!), "nothing positioned against the old sign");
  assert.ok(SRC.includes(".sec details.fold>summary::-webkit-details-marker{display:none;}"), "the WebKit marker stays hidden");
  const before = SRC.match(/\.sec details\.fold>summary::before\{([^}]*)\}/);
  assert.ok(before && before[1]!.startsWith('content:"+";content:"+" / "";'), "the pinned strings stay first");
  assert.ok(!/position:absolute|right:|top:/.test(before![1]!), "the sign is not positioned");
  assert.ok(/order:1/.test(before![1]!) && /flex:none/.test(before![1]!), "the sign comes after the heading and does not shrink");
});

// K18 (A35): the touch-target rules reach the footer, the crumb, the feed link, the contents links and the wide navigation.
test("K18: under pointer:coarse the footer rows and links, crumb, feed link, contents links and desktop menu links reach 44 px", async () => {
  // Each block ends at its own brace, also when another block stands on the same line.
  const coarse = [...SRC.matchAll(/@media\s*([^{}]*\(\s*pointer\s*:\s*coarse\s*\)[^{}]*)\{((?:[^{}]*\{[^{}]*\})*)\s*\}/g)].map((m) => ({ alone: /^\([^()]*\)\s*$/.test(m[1]!), css: m[2]! }));
  const rulesOf = (sel: string, alone: boolean) => coarse.filter((b) => b.alone === alone).flatMap((b) => [...b.css.matchAll(/([^{}]+)\{([^}]*)\}/g)])
    .filter((m) => m[1]!.split(",").map((s) => s.trim()).includes(sel)).map((m) => m[2]!);
  // Two rules with the same selector are a cascade, which this reading does not compute, so each selector has exactly one. A block whose
  // condition names more than the pointer, such as a width, can have another rule for it, but not another minimum height.
  const rule = (sel: string) => {
    const found = rulesOf(sel, true);
    assert.equal(found.length, 1, sel + " has one rule under pointer:coarse");
    assert.ok(rulesOf(sel, false).every((r) => !/min-height/.test(r)), sel + " has no other minimum height beside another condition");
    const heights = [...found[0]!.matchAll(/(?:^|;)\s*min-height\s*:\s*([^;]+)/g)].map((m) => m[1]!.trim());
    assert.ok(heights.every((h) => h === "44px"), sel + " is not set lower later in its rule (saw " + heights.join(", ") + ")");
    return found[0]!;
  };
  for (const sel of [".tv-foot .ft-row", ".tv-foot .foot-meta a", ".crumb a", ".feed a", ".toc a", ".turva-nav .nv-menu a"]) {
    assert.match(rule(sel), /min-height:44px/, sel + " has a 44 px minimum under pointer:coarse");
  }
  // Round 39 K4: the brand, a link that is alone in a paragraph of the page text and the link of the home page's report card.
  for (const sel of [".turva-nav .nv-brand", ".lone a", ".rc-more"]) assert.match(rule(sel), /min-height:44px/, sel + " has a 44 px minimum under pointer:coarse");
  // The rule sets that already had it keep it.
  for (const sel of [".mail-link", ".card .go", ".kv a.v"]) assert.match(rule(sel), /min-height:44px/, sel + " keeps its rule");
  // The crumb's glyph is generated content, so the rule must not turn the link into a flex container that drops its trailing space.
  assert.ok(!/display:inline-flex/.test(rule(".crumb a")), "the crumb link stays an inline-level box so the glyph keeps its space");
  // The same goes for a link of the running text, which can hold code or a number that is kept whole.
  assert.ok(!/flex/.test(rule(".lone a")), "the lone link is no flex container");
  assert.match(rule(".lone a"), /display:inline-block;/, "an inline box has no minimum height");
  assert.match(rule(".lone a"), /align-content:center/, "its words stand in the middle of the 44 px");
});

// ---------------------------------------------------------------------------------------------------------------------------
// Round 39 (2026-12-28) read the site against the whole of the same guidance again. K and P below are the numbers of its fix plan. What a
// browser does with the focus, with a caret and with a field that it fills again was measured in Chromium, Firefox and WebKit. Every test
// from here on fails on 3.319.6.
const VALIDATOR = "/llms-txt-validator";
type Root = ReturnType<typeof parseDocument>;
type Tag = Extract<Root["children"][number], { attribs: { [name: string]: string } }>;
const find = (selector: string, tree: Root) => selectAll(selector, tree.children) as Tag[];
/** Every page of the sitemap that has an HTML page, as a tree. */
async function pages() {
  const read = async (path: string) => (await get(path, { headers: { accept: "text/html" } })).text();
  const paths = [...(await read("/sitemap.xml")).matchAll(/<loc>https:\/\/turva\.dev([^<]*)<\/loc>/g)].map((m) => m[1] || "/").filter((path) => !path.endsWith(".md"));
  const all = await Promise.all(paths.map(async (path) => { const html = await read(path); return { path, html, tree: parseDocument(html) }; }));
  assert.ok(all.length > 90, `${all.length} pages`);
  return all;
}
/** The style rules of a page in their order. "when" is the condition that a rule stands under, or "". */
const styleRules = (html: string) => [...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)]
  .flatMap(([, css]) => [...css!.matchAll(/(@(?:media|supports)[^{]*)\{((?:[^{}]*\{[^{}]*\})*)\s*\}|([^{}]+)\{([^{}]*)\}/g)])
  .flatMap(([, when = "", inside, names, set]) => [...(when ? inside! : `${names}{${set}}`).matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ when: when.trim(), names: m[1]!.trim().split(/,(?![^(]*\))/), set: m[2]! })));

test("round 39 K1: the main part has the focus from the skip link only until the visitor goes on", async () => {
  for (const path of ["/services", "/guides/llms-txt", "/blog"]) {
    const skipped = async () => {
      const p = await visit(path);
      p.click("a.skip");
      p.tick(100);
      assert.equal(p.active, "main", path);
      return p;
    };
    const left = (p: Page) => [p.active, p.$("#main")!.hasAttribute("tabindex")];
    // A press on plain text. If main could still have the focus when the browser looks for the element that takes it, main would get it again,
    // and in Chromium the next Tab would begin at the top of the page.
    const pressed = await skipped();
    pressed.click("main h1");
    assert.deepEqual(left(pressed), ["BODY", false], path + ": a press on plain text");
    const tabbed = await skipped();
    tabbed.$("main a[href]")!.focus();
    assert.deepEqual(left(tabbed), ["A", false], path + ": the next Tab");
    // The skip link works again after both.
    for (const p of [pressed, tabbed]) {
      p.click("a.skip");
      p.tick(100);
      assert.equal(p.active, "main", path + ": the skip link once more");
    }
    const without = await visit(path);
    without.click("main h1");
    assert.deepEqual(left(without), ["BODY", false], path + ": no skip link");
  }
  // The browser has put the window in its place already, and a step in the history brings the visitor back to where he was reading.
  const moves = (await (await get("/nav.js")).text()).split('addEventListener("popstate"')[1]!.split("requestAnimationFrame(settle)")[0]!.match(/\.focus\([^)]*\)/g)!;
  assert.deepEqual([moves.length >= 4, ...new Set(moves)], [true, ".focus({ preventScroll: true })"], "no focus that the script gives moves the window");
});

test("round 39 K1: a visitor who has pressed plain text before the page script arrives is not taken to the place in the address", async () => {
  for (const path of ["/guides/llms-txt", "/services"]) {
    const place = "#" + (await visit(path)).$$("main h2[id], main section[id]")[2].id;
    const pressed = await visit(path + place, { parsed: (q) => q.click("main h1") });
    assert.deepEqual([pressed.active, pressed.at, !!pressed.$(place)], ["BODY", "", true], path + place);
    assert.equal("#" + (await visit(path + place)).at, place, "without the press the browser goes there");
  }
});

test("round 39 K4: a link that is alone in a paragraph of the page text has the class that gives it a high touch target, and no other paragraph has the class", async () => {
  const found: string[] = [], feeds: string[] = [];
  for (const { path, tree } of await pages()) for (const p of find("p", tree)) {
    const inside = p.children.filter((n) => DomUtils.textContent(n).trim() || "attribs" in n);
    const alone = inside.length > 0 && inside.every((n, i) => (i === 0 ? "attribs" in n && n.name === "a" : n.type === "text" && DomUtils.textContent(n).trim() === "."));
    const name = p.attribs.class || "";
    // The back link and the feed link have the height from rules of their own. The author line above an article is small print and has none.
    if (alone) assert.ok(["lone", "crumb", "feed", "date"].includes(name), `${path}: "${DomUtils.textContent(p)}" has the class "${name}"`);
    if (name === "lone") { assert.ok(alone, `${path}: ${DomUtils.textContent(p)}`); found.push(path); }
    if (alone && (inside[0] as Tag).attribs.href === "/blog/feed.xml") feeds.push(path + " " + name);
  }
  assert.deepEqual(feeds, ["/blog feed"], "the feed link keeps its small print");
  // One page for each place where the class is written: the home page, the end of a fold, the lead of a card page and running text.
  for (const path of ["/", "/services", "/blog", "/agent-readiness-audit"]) assert.ok(found.includes(path), path + ": " + found.join(" "));
  // With a mouse these links stay as high as their words, and the class does nothing else.
  for (const path of ["/", "/blog", "/guides/llms-txt"]) {
    const rules = styleRules(await htmlOf(path)), has = (what: string) => rules.filter((r) => r.names.some((name) => name.includes(what)));
    assert.deepEqual(has(".lone").map((r) => [r.when, r.names.join(), r.set]), [["@media (pointer:coarse)", ".lone a", "display:inline-block;min-height:44px;align-content:center;"]], path);
    for (const r of [...has(".nv-brand"), ...has(".rc-more")]) if (/min-height/.test(r.set)) assert.equal(r.when, "@media (pointer:coarse)", path + ": " + r.names.join());
  }
});

test("round 39 K6: the blog search does not correct what is typed into it", async () => {
  const field = (await visit("/blog")).$("#bsearch")!;
  assert.deepEqual(["spellcheck", "autocorrect", "autocapitalize"].map((name) => field.getAttribute(name)), ["false", "off", "none"]);
});

test("round 39 K9: the names of the cards are headings, and no page skips a level", async () => {
  const names = new Map<string, number>();
  for (const { path, tree } of await pages()) {
    let before = 0;
    for (const e of find("h1,h2,h3,h4,h5,h6,[role=heading]", tree)) {
      const level = Number(e.attribs["aria-level"] || e.name.slice(1));
      assert.ok(level >= 1 && level <= before + 1, `${path}: level ${level} after ${before}, "${DomUtils.textContent(e).slice(0, 60)}"`);
      before = level;
    }
    for (const e of find(".ocard .name,.offer .offer-name,.post .pt", tree)) {
      assert.deepEqual([e.attribs.role, e.attribs["aria-level"]], ["heading", "3"], path);
      names.set(path, (names.get(path) || 0) + 1);
    }
  }
  assert.deepEqual([...names.keys()].sort(), ["/", "/blog", "/services"]);
  assert.ok(names.get("/") === 6 && names.get("/services") === 6 && names.get("/blog")! > 50, JSON.stringify([...names]));
});

test("round 39 K10: the title of an answer begins with what the answer is, and the page of the empty form keeps its title", async () => {
  const title = (p: Page) => p.$("head title")!.textContent;
  const validator = title(await visit(VALIDATOR)), parity = title(await visit(PARITY));
  for (const plain of [validator, parity]) assert.ok(plain.length > 20 && !/^(Error|Result)/.test(plain), plain);
  const asked = async (typed: string, env?: object) => title(await visit(VALIDATOR + "?url=" + encodeURIComponent(typed), { env }));
  assert.equal(await asked("turva.dev"), "Result: " + validator);
  // An address of spaces only is an error of the field as well, and it is found later than the others.
  for (const typed of ["example.com:8080", "localhost", "  "]) assert.equal(await asked(typed), "Error: " + validator, JSON.stringify(typed));
  assert.equal(await asked("example.com", LIMITED), "Error: " + validator, "over the rate limit");
  // A file that is not valid and a comparison that fails are results as well.
  const real = globalThis.fetch;
  globalThis.fetch = (async () => new Response("A file without a title.\n", { headers: { "content-type": "text/plain" } })) as typeof fetch;
  try {
    const invalid = await visit(VALIDATOR + "?url=example.com");
    assert.deepEqual([invalid.$("#result")!.textContent, title(invalid)], ["Result: not valid", "Result: " + validator]);
  } finally { globalThis.fetch = real; }
  const failed = (await (await filled({ url: "https://turva.dev/blog", md: "https://turva.dev/legal.md" })).press(CHECK))!;
  assert.deepEqual([failed.$("#result")!.textContent, title(failed)], ["Result: Fail", "Result: " + parity]);
  const checked = async (url: string) => title((await (await filled({ url })).press(CHECK))!);
  assert.equal(await checked(PLAIN.url), "Result: " + parity);
  assert.equal(await checked("https://localhost/"), "Error: " + parity, "an error next to the field");
  assert.equal(title(await refused(PLAIN)), "Error: " + parity, "an error under the heading");
  assert.equal(title(await visit(PARITY + "?check=1")), parity, "the address of a result, opened without a check");
});

test("round 39 K11: a search that the browser gives back to the field after the script has run filters the list", async () => {
  const shown = (p: Page) => p.$$("main ul.posts > li").filter((li) => li.shown).length;
  const fresh = await visit("/blog");
  // Chromium fills the field right before pageshow when a step back loads the page again.
  const back = await visit("/blog", { arrival: "back_forward", placed: (q) => { q.$("#bsearch")!.value = "etag"; } });
  assert.ok(shown(back) > 0 && shown(back) < shown(fresh), `${shown(back)} of ${shown(fresh)} articles`);
  assert.deepEqual([back.location.search, back.$("#bsearch")!.value], ["?q=etag", "etag"]);
  assert.equal(fresh.rewrites, 0, "an empty field leaves the page as it came");
  // A search that the list has been filtered with already does not run a second time, which would write the count again.
  const named = await visit("/blog?q=etag", { placed: (q) => { q.$("#bcount")!.textContent = "not written again"; } });
  assert.deepEqual([shown(named), named.$("#bcount")!.textContent, named.rewrites], [shown(back), "not written again", 0]);
});

test("round 39 K12: Enter in the blog search filters at once, and the field lets the focus go only when a keyboard covers more than a fifth of the window", async () => {
  // The window is 800 px high. The bar that a tablet shows over a keyboard of its own is low, and a page that the visitor has made larger
  // shows a part of itself without any keyboard.
  for (const [keyboard, zoom, active] of [[0, 1, "bsearch"], [60, 1, "bsearch"], [155, 1, "bsearch"], [160, 1, "bsearch"], [0, 2, "bsearch"], [165, 1, "BODY"], [300, 1, "BODY"], [300, 2, "BODY"]] as const) {
    const p = await visit("/blog", { keyboard, zoom });
    p.fill("#bsearch", "cloudflare");
    p.key("e");
    // The Enter that ends a word of an input method is not a search. WebKit sends it after the word has ended, with the key code 229.
    p.key("Enter", { isComposing: true });
    p.key("Enter", { keyCode: 229 });
    assert.deepEqual([p.location.search, p.active], ["", "bsearch"], "the list waits for the next letter");
    p.key("Enter", { keyCode: 13 });
    assert.deepEqual([p.location.search, p.active], ["?q=cloudflare", active], `a keyboard of ${keyboard} px, the page ${zoom} times as large`);
    const all = p.$$("main ul.posts > li");
    const titles = (rows: typeof all) => rows.map((li) => li.querySelector(".pt")!.textContent);
    const shown = titles(all.filter((li) => li.shown));
    // What the list has to show, read here from the titles and summaries of the articles.
    const wanted = titles(all.filter((li) => (li.querySelector(".pt")!.textContent + " " + (li.querySelector(".ps")?.textContent || "")).toLowerCase().includes("cloudflare")));
    assert.ok(wanted.length > 1 && wanted.length < all.length, `${wanted.length} of ${all.length} articles have the word`);
    assert.deepEqual(shown, wanted, "the list shows the articles that have the word and no other");
    assert.equal(p.text("#bcount"), shown.length + " articles.");
    // The search that was waiting for the next letter does not run any more, so the count is not written and read out again.
    p.$("#bcount")!.textContent = "not written again";
    p.tick(1000);
    assert.equal(p.text("#bcount"), "not written again");
  }
});

test("round 39 P5: the head row of a table stays in view in the sample report and on no other page", async () => {
  const kept = (await pages()).filter(({ html }) => /\.tbl thead[^{}]*\{position:sticky;top:-1px;/.test(html)).map(({ path }) => path);
  assert.deepEqual(kept, ["/samples/audit-report"]);
  // A row can stay in view only when the box of its table does not scroll, so the two hold under the same condition, in a window that is
  // wide enough for every table of the report. A link in a cell that takes the focus stops below the row: with text of twice the size,
  // 4rem left 19 of the 46 links behind it in Chromium and WebKit.
  const wide = styleRules(await htmlOf(kept[0]!)).filter((r) => /min-width:80em/.test(r.when));
  assert.deepEqual(wide.map((r) => [r.when, r.names.join()]), [".tbl", ".tbl thead :is(th,td)", ".tbl td a"].map((name) => ["@media screen and (min-width:80em)", name]));
  assert.equal(wide[0]!.set, "overflow:visible;");
  assert.match(wide[1]!.set, /background:#[0-9A-Fa-f]{6};/, "the rows do not show through the head row");
  assert.equal(wide[2]!.set, "scroll-margin-top:6rem;");
});

test("round 39 K2: in print no element paints its own background over the letters of the line above it", async () => {
  const print = styleRules(await htmlOf("/")).filter((r) => r.when === "@media print");
  const set = (name: string) => print.filter((r) => r.names.includes(name)).map((r) => r.set).join(";");
  assert.match(set("*"), /(?:^|;)background:transparent!important/);
  for (const page of ["html", "body"]) assert.match(set(page), /background:#fff!important/, page);
});

test("round 39 K3: the open mobile menu answers to a pointer that can hover, and a touch leaves no mark behind", async () => {
  const hover = styleRules(await htmlOf("/")).filter((r) => r.names.some((name) => /\.nv-mobile .*:hover$/.test(name)));
  assert.deepEqual(hover.map((r) => r.names.join()), [".turva-nav .nv-mobile .nv-list a:hover", ".turva-nav .nv-mobile summary:hover"]);
  for (const r of hover) assert.match(r.when, /\(hover:hover\)/, r.names.join());
  assert.equal(hover[0]!.set, "text-decoration-line:underline;", "the shorthand would take the thick line of the current page away");
  assert.match(hover[1]!.set, /^border-color:(#[0-9A-F]{6});color:\1;$/, "the Menu button changes its edge and its words");
});

test("round 39 K5: the label of an option fills its whole row, under the control too, so a press anywhere on the row reaches the control", async () => {
  const html = await htmlOf(PARITY), rules = styleRules(html).filter((r) => !r.when);
  const set = (name: string) => rules.filter((r) => r.names.includes(name)).map((r) => r.set).join(";");
  const px = (name: string, what: RegExp) => Number((what.exec(set(name)) || [])[1]);
  const control = px(".pcheck input", /(?:^|;)width:(\d+)px/), label = ".popts .pcheck label";
  assert.ok(control >= 20);
  assert.equal(px(label, /margin:0 0 0 -(\d+)px/), control, "the label begins where the control begins");
  assert.equal(px(label, /padding-left:(\d+)px/), control + 10, "the words begin 10 px after the control");
  assert.match(set(label), /flex:1;/, "the label ends where the row ends");
  const edges = (name: string) => set(name).match(/[a-z-]*(?:margin|padding|width)[a-z-]*(?=:)/g);
  assert.deepEqual([edges(label), edges(".pcheck")], [["margin", "padding-left"], ["margin"]], "and nothing else makes the label or the row narrower");
  assert.match(set(label), /display:inline-flex;align-items:center;/, "the words stand in the middle of the row");
  assert.doesNotMatch(set(".pcheck") + set(label), /(?:^|[;-])gap:/, "a gap would open a strip between the control and the label");
  assert.ok(px(label, /min-height:(\d+)px/) >= 44 && px(label, /min-height:(\d+)px/) === px(".pcheck", /min-height:(\d+)px/));
  assert.match(set(".pcheck input"), /position:relative/, "the control lies above the label");
  const rows = find(".popts .pcheck", parseDocument(html));
  assert.equal(rows.length, 3);
  for (const row of rows) {
    const [input, text, ...more] = row.children.filter((n): n is Tag => "attribs" in n);
    assert.deepEqual([input!.name, text!.name, text!.attribs.for, more.length], ["input", "label", input!.attribs.id, 0]);
  }
});

test("round 39 P1: the comparison page says what the browser keeps of the entries, and the script holds to it", async () => {
  const [html, twin, script] = [await htmlOf(PARITY), await (await get(PARITY + ".md")).text(), await (await get(PARITY + ".js")).text()];
  for (const text of [stripTags(html).replaceAll("&#39;", "'"), twin]) {
    assert.match(text, /Your browser keeps your last entries in this tab's session storage, but no address with a query string, fragment or user name\./);
    assert.match(text, /For ten minutes after sending, the page can fill them in again if a check returns an empty form\. Otherwise it removes them when it next opens\./);
  }
  // What the script does with an entry is tested with G02 of codex-no-slop-2026-12-21-7.test.ts. These are the two limits the words name.
  assert.ok(script.includes("var LAST_MS = 600000;"), "ten minutes");
  assert.ok(script.includes("return u.username || u.password || u.search || u.hash"), "such an address is not kept");
});

test("round 39 K7: in forced colors every shape of the brand and the footer takes the text color, and a pressed kind is as wide as before", async () => {
  const forced = (html: string) => styleRules(html).filter((r) => r.when === "@media (forced-colors:active)");
  const html = await htmlOf("/"), tree = parseDocument(html);
  const taken = (what: string) => new Set(forced(html).filter((r) => r.set.includes(what + ":CanvasText")).flatMap((r) => find(r.names.join(), tree)));
  const line = taken("stroke"), area = taken("fill");
  // The shapes are the elements without elements inside them. What an element does not say of its paint it has from the elements around it.
  const shapes = find(".nv-brand svg *,.tv-foot svg *", tree).filter((e) => !e.children.some((n) => "attribs" in n));
  assert.ok(shapes.length >= 8, `${shapes.length} shapes`);
  for (const shape of shapes) {
    const around: Tag[] = [];
    for (let e: any = shape; e && e.name !== "a"; e = e.parent) around.push(e);
    const paint = (what: string, none: string) => (around.find((e) => what in e.attribs) || { attribs: { [what]: none } }).attribs[what] !== "none";
    const drawn = [paint("stroke", "none"), paint("fill", "black")];
    assert.ok(drawn.includes(true));
    assert.deepEqual([line, area].map((set) => around.some((e) => set.has(e))), drawn, DomUtils.getOuterHTML(shape));
  }
  const blog = styleRules(await htmlOf("/blog"));
  const width = (set: string) => Number(/border:(\d+)px/.exec(set)![1]) + Number(/padding:0 (\d+)px/.exec(set)![1]);
  const plain = blog.find((r) => !r.when && r.names.includes(".bkind"))!, pressed = blog.find((r) => /forced-colors/.test(r.when) && r.names.includes('.bkind[aria-pressed="true"]'))!;
  assert.equal(width(pressed.set), width(plain.set));
});

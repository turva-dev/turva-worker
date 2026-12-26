import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import worker from "../src/worker.ts";
import { unwrapNumbers } from "../test-support/html-text.ts";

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
test("K2: every font-family that names ui-monospace carries the same full stack, the brief's two included", async () => {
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

// K9 (B8): the :user-invalid style reuses the colour the page already uses for its error state.
test("K9: the form inputs have a :user-invalid border in the error colour, and no static aria-invalid=\"false\"", async () => {
  for (const path of ["/markdown-parity-check", "/llms-txt-validator"]) {
    const html = await (await get(path, { headers: { Accept: "text/html" } })).text();
    const verr = /\.verr,\.sec \.verr\{color:(#[0-9A-Fa-f]{6})\}/.exec(html);
    assert.ok(verr, path + ": the error colour is declared");
    const rule = /\.vform input:user-invalid\{([^}]*)\}/.exec(html);
    assert.ok(rule, path + ": a :user-invalid rule of its own for the form inputs");
    assert.ok(rule![1]!.includes("border-color:" + verr![1]), path + ": the border takes the error colour, " + verr![1]);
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
  let tools: Array<{ name: string; execute: (a: object) => Promise<any> }> = [];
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
  assert.equal((script.match(/\bopts\.\w+\s*=/g) || []).length, 1, "the options object is changed only by the signal line");
  assert.ok(!/[\\`]|\$\{/.test(script), "no backslash, backtick or substitution in the body");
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
  const blocks = [...SRC.matchAll(/@media \(pointer:coarse\)\{([^\n]*)\}[\n`]/g)].map((m) => m[1]!);
  const rule = (sel: string) => {
    for (const b of blocks) {
      for (const m of b.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
        if (m[1]!.split(",").map((s) => s.trim()).includes(sel)) return m[2]!;
      }
    }
    return "";
  };
  for (const sel of [".tv-foot .ft-row", ".tv-foot .foot-meta a", ".crumb a", ".feed a", ".toc a", ".turva-nav .nv-menu a"]) {
    assert.match(rule(sel), /min-height:44px/, sel + " has a 44 px minimum under pointer:coarse");
  }
  // The four rule sets that already had it keep it.
  for (const sel of [".mail-link", ".card .go", ".kv a.v"]) assert.match(rule(sel), /min-height:44px/, sel + " keeps its rule");
  // The crumb's glyph is generated content, so the rule must not turn the link into a flex container that drops its trailing space.
  assert.ok(!/display:inline-flex/.test(rule(".crumb a")), "the crumb link stays an inline-level box so the glyph keeps its space");
});

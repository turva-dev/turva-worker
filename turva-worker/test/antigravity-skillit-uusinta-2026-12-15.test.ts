import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import worker from "../src/worker.ts";
import { unwrapNumbers } from "../test-support/html-text.ts";
import { validatorEnv } from "../test-support/validator-env.ts";

// Fixes from the second run of the seven Antigravity skill prompts over turva-worker (2026-12-15, Tek-1011, site 3.299.0).
// Offline, against the module itself. K3 extends the K10 test in antigravity-skillit-2026-12-14.test.ts; the rest are here.
const SRC = readFileSync(new URL("../src/worker.ts", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const get = (path: string, init: RequestInit = {}, env: object = {}) => worker.fetch(new Request("https://turva.dev" + path, init), env);
const html = async (p: string) => (await get(p, { headers: { accept: "text/html" } })).text();
const md = async (p: string) => (await get(p, { headers: { accept: "text/markdown" } })).text();
const rules = (h: string, sel: string) => [...h.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) => m[1]!.split(",").map((s) => s.trim()).includes(sel)).map((m) => m[2]!);

// K1 (R1/n6): the validator's result no longer promises a next step it does not give for every check. The sentence
// renders only inside a result, so the test reads a result page and not the empty form.
test("K1: the validator result no longer promises what to do next", async () => {
  const h = await html("/llms-txt-validator?url=turva.dev");
  assert.ok(h.includes('<section class="sec answer" aria-labelledby="result"><h2 id="result" tabindex="-1">Result: '), "a result was rendered");
  assert.ok(!h.includes("The result shows what each check found."), "the sentence is gone, the check list says it itself");
  assert.ok(!h.includes("what to do next"), "no promise of a next step");
  assert.ok(!SRC.includes("found and what to do next"), "the source carries no second copy");
});

// K2 (R7/n23): the parity result writes a singular count for one and a plural for every other number, zero included.
const limiter = () => ({ async limit() { return { success: true }; } });
async function parityHtml(n: { bytes: number; redirects: number; htmlBlocks: number; mdBlocks: number }) {
  const json = await get("/markdown-parity-check", { method: "POST", headers: { "content-type": "application/json", accept: "application/json" }, body: JSON.stringify({ url: "https://turva.dev/tools" }) }, { PARITY_LIMITER: limiter() });
  const report = JSON.parse(await json.text());
  for (const side of ["html", "markdown"] as const) {
    report.sources[side] = { ...report.sources[side], kind: "url", url: "https://example.com/" + side, status: 200, contentType: "text/plain", bytes: n.bytes, redirects: n.redirects };
  }
  report.extraction.html.blockCount = n.htmlBlocks;
  report.extraction.markdown.blockCount = n.mdBlocks;
  report.summary.coverage = { htmlMatched: n.htmlBlocks, htmlBlocks: n.htmlBlocks, markdownMatched: n.mdBlocks, markdownBlocks: n.mdBlocks };
  const env = { PARITY_LIMITER: limiter(), PARITY_REMOTE_FETCH: "on", PARITY: { fetch: async () => new Response(JSON.stringify({ status: 200, report })) } };
  const res = await get("/markdown-parity-check", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", accept: "text/html" }, body: new URLSearchParams({ url: "https://example.com/page" }).toString() }, env);
  return unwrapNumbers(await res.text());
}
test("K2: the parity result counts bytes, redirects and blocks as 1 thing and 0 or 2 things", async () => {
  const one = await parityHtml({ bytes: 1, redirects: 1, htmlBlocks: 1, mdBlocks: 1 });
  assert.ok(one.includes(", 1 byte, 1 redirect</p>"), "one byte and one redirect");
  assert.ok(one.includes(" confidence, 1 block. Markdown 1 block.</p>"), "one block on each side");
  assert.ok(one.includes("Aligned: 1 of 1 HTML block and 1 of 1 Markdown block.</p>"), "one block in the coverage line");
  const zero = await parityHtml({ bytes: 0, redirects: 0, htmlBlocks: 0, mdBlocks: 2 });
  assert.ok(zero.includes(", 0 bytes, 0 redirects</p>"), "zero is plural");
  assert.ok(zero.includes(" confidence, 0 blocks. Markdown 2 blocks.</p>"), "zero and two blocks");
  assert.ok(zero.includes("Aligned: 0 of 0 HTML blocks and 2 of 2 Markdown blocks.</p>"), "zero and two in the coverage line");
  const two = await parityHtml({ bytes: 2, redirects: 2, htmlBlocks: 2, mdBlocks: 2 });
  assert.ok(two.includes(", 2 bytes, 2 redirects</p>"), "two is plural");
  for (const h of [one, zero, two]) assert.ok(!/redirect\(s\)|\b1 (bytes|redirects|blocks)\b/.test(h), "no fixed plural and no 'redirect(s)'");
});

// K4 (sibling of Tek-1009 K16): after a submit whose navigation was cancelled, changing the strict box or a front matter
// choice frees the button, as editing a text field already does. The harness is the one antigravity-mwg-2026-12-14.test.ts
// runs PARITY_JS with, plus the three option elements.
type Stub = any;
function parityRun(withOptions: boolean) {
  const handlers = (): Record<string, (e?: unknown) => void> => ({});
  const el = (attrs: Record<string, string> = {}, extra: object = {}): Stub => ({
    hidden: false, textContent: "", value: "", checked: false, attrs: { ...attrs }, on: handlers(),
    addEventListener(this: Stub, t: string, fn: (e?: unknown) => void) { this.on[t] = fn; },
    removeAttribute(this: Stub, n: string) { delete this.attrs[n]; },
    setAttribute(this: Stub, n: string, v: string) { this.attrs[n] = v; },
    getAttribute(this: Stub, n: string) { return this.attrs[n] ?? null; },
    click(this: Stub) { this.on.click && this.on.click(); },
    ...extra
  });
  const els: Record<string, Stub> = {
    "mpc-form": el(), "mpc-status": el({}, { style: {} }), "mpc-submit": el({}, { textContent: "Check parity" }),
    "mpc-url": el({ "aria-describedby": "mpc-url-hint" }),
    "mpc-markdownUrl": el({ "aria-describedby": "mpc-markdownUrl-hint" }),
    "mpc-selector": el({ "aria-describedby": "mpc-selector-hint" }),
    "mpc-example": el({ "data-url": "https://turva.dev/tools" }, { hidden: true }),
    "mpc-json": el({}, { textContent: "{}" }), "mpc-json-status": el(), "mpc-copy": el({}, { hidden: true })
  };
  if (withOptions) {
    els["mpc-strict"] = el();
    els["mpc-fm-keep"] = el({}, { checked: true });
    els["mpc-fm-strip"] = el();
  }
  const win = { on: handlers(), addEventListener(t: string, fn: () => void) { this.on[t] = fn; } };
  const doc = { getElementById: (id: string) => els[id] || null };
  let busy: (() => void) | null = null;
  const setT = (fn: () => void, ms: number) => { if (ms === 1000) busy = fn; return 0; };
  const nav = { clipboard: { writeText: () => Promise.resolve() } };
  const start = async () => {
    const js = await (await get("/markdown-parity-check.js")).text();
    new Function("document", "window", "navigator", "setTimeout", "clearTimeout", js)(doc, win, nav, setT, () => {});
  };
  /** The second passes after which the page says in words that it is checking. */
  const second = () => { if (busy) busy(); };
  return { els, start, second };
}
test("K4: changing the strict box or a front matter choice after a submit frees the button", async () => {
  for (const id of ["mpc-strict", "mpc-fm-keep", "mpc-fm-strip"]) {
    const t = parityRun(true);
    await t.start();
    t.els["mpc-form"].on.submit({ preventDefault() {} });
    assert.equal(t.els["mpc-submit"].getAttribute("aria-disabled"), "true", id + ": the submit locks the button");
    t.second();
    assert.notEqual(t.els["mpc-status"].textContent, "", id + ": the submit writes a busy message");
    t.els["mpc-json-status"].textContent = "Copied.";
    assert.equal(typeof t.els[id].on.change, "function", id + ": a change listener");
    t.els[id].on.change();
    assert.equal(t.els["mpc-submit"].getAttribute("aria-disabled"), null, id + ": the button is free again");
    assert.equal(t.els["mpc-submit"].textContent, "Check parity", id + ": with its own label");
    // The second half of the fix, which the Antigravity follow-up check of 2026-12-15 found untested: the change also
    // clears the busy message and the stale note under the JSON report.
    assert.equal(t.els["mpc-status"].textContent, "", id + ": the busy message is cleared");
    assert.equal(t.els["mpc-json-status"].textContent, "", id + ": the stale note is cleared");
  }
  const bare = parityRun(false);
  await bare.start();
  bare.els["mpc-form"].on.submit({ preventDefault() {} });
  assert.equal(bare.els["mpc-submit"].getAttribute("aria-disabled"), "true", "a page without the options still runs the script");
});

// K5 (R7/n5): a page restored from the back-forward cache comes back with the search field emptied by the browser and the
// list still filtered; the filter runs again on pageshow when persisted is true, and a fresh load is left alone.
test("K5: the blog filter runs again when the page returns from the back-forward cache", async () => {
  const js = await (await get("/blog-filter.js")).text();
  const mk = (search: string) => ({ hidden: false, getAttribute: (n: string) => (n === "data-search" ? search : "Research"), getBoundingClientRect: () => ({ top: 400, bottom: 460 }) });
  const posts = [mk("cloudflare switches removed the etag"), mk("cloudflare runs the scanner"), mk("tla+ models")];
  const el = (): any => ({ hidden: true, textContent: "", value: "", addEventListener(this: any, t: string, fn: () => void) { this[t] = fn; }, querySelectorAll: () => [], focus() {} });
  const els: Record<string, any> = { bfilter: el(), bsearch: el(), bcount: el(), bempty: el(), bclear: el() };
  const doc = { getElementById: (id: string) => els[id], querySelectorAll: () => posts };
  const win: { on: Record<string, (e: { persisted: boolean }) => void>; addEventListener(t: string, fn: (e: { persisted: boolean }) => void): void } = { on: {}, addEventListener(t, fn) { this.on[t] = fn; } };
  let cleared = 0;
  new Function("document", "window", "setTimeout", "clearTimeout", js)(doc, win, (fn: () => void) => { fn(); return 1; }, () => { cleared++; });
  els.bsearch.value = "etag";
  els.bsearch.input();
  assert.deepEqual(posts.map((p) => !p.hidden), [true, false, false], "the search filters");
  assert.equal(els.bcount.textContent, "1 article.");
  els.bsearch.value = "";
  assert.equal(typeof win.on.pageshow, "function", "a pageshow listener");
  win.on.pageshow({ persisted: false });
  assert.deepEqual(posts.map((p) => !p.hidden), [true, false, false], "a fresh load does nothing");
  const before = cleared;
  win.on.pageshow({ persisted: true });
  assert.deepEqual(posts.map((p) => !p.hidden), [true, true, true], "every post shows again");
  assert.equal(els.bcount.textContent, "3 articles.");
  assert.ok(cleared > before, "a pending timer is cleared first");
});

// K6 (R4/n3): a field the server marked aria-invalid gets the error border too, in a rule of its own, because a browser
// that does not know :user-invalid would drop a shared selector list.
test("K6: an aria-invalid input has the error border on both tool pages, in its own rule", async () => {
  for (const p of ["/llms-txt-validator", "/markdown-parity-check"]) {
    const h = await html(p);
    const verr = /\.verr,\.sec \.verr\{color:(#[0-9A-Fa-f]{6})\}/.exec(h);
    assert.ok(verr, p + ": the error colour is declared");
    const r = rules(h, '.vform input[aria-invalid="true"]');
    assert.equal(r.length, 1, p + ": one rule for the server's invalid state");
    assert.ok(r[0]!.includes("border-color:" + verr![1]), p + ": the error colour");
    assert.ok(h.includes(".vform input:user-invalid{border-color:#F17F5D;}"), p + ": the :user-invalid rule is unchanged");
    assert.ok(!/:user-invalid,|,\.vform input\[aria-invalid/.test(h), p + ": the two selectors are not one list");
  }
});

// K7 (R4/n2): the home page's .svcnote link underline takes the house line-38 tone, 3,56:1 on the page background.
test("K7: the .svcnote link border uses alpha 0.38", async () => {
  const r = rules(await html("/"), ".svcnote a");
  assert.equal(r.length, 1);
  assert.ok(r[0]!.includes("border-bottom:1px solid rgba(255,255,255,0.38)"), r[0]);
  assert.ok(!SRC.includes("rgba(255,255,255,0.25)"), "no 0.25 line tone is left in the source");
});

// K8 (R1/n3): the fold comment no longer says every section shows its deliverables before the fold, and the three
// cases it names hold on the rendered /services page: deliverables before the first subsection stay visible, the MCP
// server security test keeps its labelled lists outside the folds, and a deliverables list inside another section's
// subsection folds with it.
test("K8: the Tek-808 fold comment says where the deliverables sit, and /services renders it so", async () => {
  const at = SRC.indexOf("function mdFoldSec(");
  const comment = SRC.slice(SRC.lastIndexOf("\n\n", at), at);
  assert.ok(!comment.includes("the description and the deliverables first"), "the old claim is gone");
  assert.ok(comment.includes("The MCP server security test section keeps its labelled lists"), "the comment names the section that keeps them outside");
  const h = await html("/services");
  const folded = (sid: string, label: string) => {
    const s = h.split('<section class="sec" id="' + sid + '"')[1]!.split("</section>")[0]!;
    const k = s.indexOf('<h3 class="lbl">' + label + "</h3>");
    assert.ok(k >= 0, sid + " has the list " + label);
    const before = s.slice(0, k);
    return before.split("<details").length > before.split("</details>").length;
  };
  assert.equal(folded("audit", "What the audit delivers"), false, "deliverables before the first subsection stay visible");
  assert.equal(folded("audit", "What you receive"), true, "deliverables inside a subsection fold with it");
  for (const label of ["What the test checks", "Standard test scope", "What the test delivers", "What the test leaves out"]) {
    assert.equal(folded("mcp-server-security-test", label), false, "the MCP server security test keeps " + label + " outside the folds");
  }
});

// P1 (R5/n1, Tek-1011): the audit page's coverage sentence names the page limit the written scope can set, on the page
// and in its twin.
test("P1: the audit coverage sentence names the page limit of the written scope", async () => {
  const s = "On a large site, structured data, prices and availability are read on every page reachable from the sitemap and the API, unless the written scope agreed before kickoff sets a page limit.";
  assert.ok((await md("/agent-readiness-audit")).includes(s), "the twin");
  assert.ok((await html("/agent-readiness-audit")).includes(s), "the page");
});

// Siblings that the Antigravity follow-up check of these fixes found (2026-12-15, objects 11 to 14 of its report):
// two fixed plurals in the validator result, as K2 fixed in the parity result, and two more link underlines on the home
// page under 3:1, as K7 fixed for .svcnote.
const venv = validatorEnv();
async function vcheck(text: string, id: string): Promise<{ status: string; detail: string }> {
  const orig = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const u = new URL(typeof input === "string" ? input : (input as Request).url);
    if (u.pathname === "/llms.txt") return new Response(text, { status: 200, headers: { "content-type": "text/plain; charset=utf-8" } });
    if (u.pathname === "/") return new Response("<!doctype html><html><head></head><body></body></html>", { status: 200, headers: { "content-type": "text/html" } });
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
  try {
    const res = await worker.fetch(new Request("https://turva.dev/llms-txt-validator?url=example.com", { headers: { accept: "application/json" } }), venv, {} as ExecutionContext);
    return (JSON.parse(await res.text()).checks as { id: string; status: string; detail: string }[]).find((c) => c.id === id)!;
  } finally {
    globalThis.fetch = orig;
  }
}
test("J1: the validator's size line writes 1 byte and 2 bytes", async () => {
  assert.equal((await vcheck("#", "size")).detail, "1 byte");
  assert.equal((await vcheck("#\n", "size")).detail, "2 bytes");
});
test("J2: the validator's link line writes 1 link that is not valid and 2 that are not", async () => {
  const head = "# Site\n\n> summary\n\n## Docs\n\n- [a](https://example.com/a): x\n";
  assert.equal((await vcheck(head + "- [b](https://)\n", "links")).detail, "2 links, 0 relative and 1 that is not a valid http or https URL. Absolute URLs travel better when the file is read out of context");
  assert.equal((await vcheck(head + "- [b](https://)\n- [c](https://)\n", "links")).detail, "3 links, 0 relative and 2 that are not valid http or https URLs. Absolute URLs travel better when the file is read out of context");
});
const contrast = (fg: [number, number, number, number], bg: [number, number, number]) => {
  const mix = fg.slice(0, 3).map((c, i) => c * fg[3] + bg[i]! * (1 - fg[3]));
  const lum = (rgb: number[]) => {
    const [r, g, b] = rgb.map((c) => { const s = c / 255; return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4); });
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  };
  const [a, b] = [lum(mix), lum(bg)].sort((x, y) => y - x);
  return (a! + 0.05) / (b! + 0.05);
};
test("J3: the home page mail link underline takes the line-38 tone, 3:1 or more on the page background", async () => {
  const r = rules(await html("/"), ".mail-link");
  assert.ok(r.length >= 2, "the base rule and the coarse pointer rule");
  assert.ok(r.some((x) => x.includes("border-bottom:1px solid rgba(255,255,255,0.38)")), "the border");
  assert.ok(r.some((x) => x.includes("text-decoration-color:rgba(255,255,255,0.38)")), "the coarse pointer underline");
  assert.ok(!SRC.includes("rgba(255,255,255,0.3)"), "no 0.3 line tone is left in the source");
  assert.ok(contrast([255, 255, 255, 0.38], [10, 19, 22]) >= 3, "3:1 on #0A1316");
});
test("J4: the report card's link underline takes the accent-line-45 tone, 3:1 or more on the card", async () => {
  const h = await html("/");
  // Tek-1024 Q2: the print sheet drops this border so a printed link has one underline; that rule is not the screen rule.
  const r = rules(h, ".rc-more").filter((x) => !x.includes("!important"));
  assert.equal(r.length, 1);
  assert.equal(rules(h, ".rc-more").length, 2, "the screen rule and the print rule");
  assert.ok(r[0]!.includes("border-bottom:1px solid rgba(93,241,143,0.45)"), r[0]);
  assert.ok(rules(h, ".rcard")[0]!.includes("background:#111F21"), "the card background the ratio is read against");
  assert.ok(contrast([93, 241, 143, 0.45], [17, 31, 33]) >= 3, "3:1 on #111F21");
  assert.ok(contrast([93, 241, 143, 0.4], [17, 31, 33]) < 3, "negative control: the old 0.4 tone is under 3:1");
});

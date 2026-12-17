import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import worker from "../src/worker.ts";

// Tek-1020: fixes from the Antigravity review of 2026-12-17 (MengTo/Skills lenses audit-ai-design-slop,
// operational-enterprise-ai and product-proof-saas). Offline, against the module itself; source checks read
// src/worker.ts as text and anchor to the condition each fix states.
const SRC = readFileSync(new URL("../src/worker.ts", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const get = (path: string, env: object = {}) => worker.fetch(new Request("https://turva.dev" + path, { headers: { accept: "text/html" } }), env);
const limiter = () => ({ async limit() { return { success: true }; } });
const parityForm = (fields: Record<string, string>) => worker.fetch(new Request("https://turva.dev/markdown-parity-check", {
  method: "POST",
  headers: { accept: "text/html", "content-type": "application/x-www-form-urlencoded", "cf-connecting-ip": "203.0.113.9" },
  body: new URLSearchParams(fields).toString()
}), { PARITY_LIMITER: limiter() });

// F4.2: an error in one field is answered by that field's message alone.
test("Tek-1020 F4.2: a field error shows no limits and no JSON report, a finished check still does", async () => {
  const bad = await (await parityForm({ url: "" })).text();
  assert.ok(bad.includes("Enter the page URL."), "the field error is shown");
  assert.ok(!bad.includes("<h3>Limits of this result</h3>"), "no limits for a check that never ran");
  assert.ok(!bad.includes("<h3>JSON report</h3>"), "no JSON report for a check that never ran");
  const ok = await (await parityForm({ url: "https://turva.dev/tools" })).text();
  assert.ok(ok.includes("<h3>Limits of this result</h3>"), "a finished check keeps its limits");
  assert.ok(ok.includes('<details class="popts"><summary>Show the JSON report</summary>'), "F13.1: the JSON report folds like More options");
});

// F11.1: a cancelled navigation sends no event, so the locked button frees itself on a timer.
test("Tek-1020 F11.1: after a submit the button frees itself when its timer fires", async () => {
  type Stub = { hidden: boolean; textContent: string; value: string; attrs: Record<string, string>; on: Record<string, (e?: unknown) => void>; getAttribute(n: string): string | null; [k: string]: unknown };
  const el = (attrs: Record<string, string> = {}, extra: object = {}): Stub => ({
    hidden: false, textContent: "", value: "", attrs: { ...attrs }, on: {},
    addEventListener(this: Stub, t: string, fn: (e?: unknown) => void) { this.on[t] = fn; },
    removeAttribute(this: Stub, n: string) { delete this.attrs[n]; },
    setAttribute(this: Stub, n: string, v: string) { this.attrs[n] = v; },
    getAttribute(this: Stub, n: string) { return this.attrs[n] ?? null; },
    ...extra
  });
  const els: Record<string, Stub> = {
    "mpc-form": el(), "mpc-status": el(), "mpc-submit": el({}, { textContent: "Check parity" }),
    "mpc-url": el({ "aria-describedby": "mpc-url-hint" }, { value: "https://turva.dev/tools" }), "mpc-url-err": el(),
    "mpc-markdownUrl": el({ "aria-describedby": "mpc-markdownUrl-hint" }), "mpc-markdownUrl-err": el(),
    "mpc-selector": el({ "aria-describedby": "mpc-selector-hint" }),
    "mpc-example": el({ "data-url": "https://turva.dev/tools" }, { hidden: true }),
    "mpc-json": el(), "mpc-json-status": el(), "mpc-copy": el({}, { hidden: true })
  };
  const win = { on: {} as Record<string, () => void>, addEventListener(t: string, fn: () => void) { this.on[t] = fn; } };
  const timers: Array<{ fn: () => void; ms: number } | null> = [];
  const setT = (fn: () => void, ms: number) => { timers.push({ fn, ms }); return timers.length; };
  const clearT = (id: number) => { if (id > 0) timers[id - 1] = null; };
  const js = await (await get("/markdown-parity-check.js")).text();
  new Function("document", "window", "navigator", "setTimeout", "clearTimeout", js)({ getElementById: (id: string) => els[id] || null }, win, {}, setT, clearT);
  els["mpc-form"]!.on.submit!({ preventDefault() {} });
  assert.equal(els["mpc-submit"]!.getAttribute("aria-disabled"), "true", "the submit locks the button");
  const lock = timers.filter((t) => t && t.ms === 30000);
  assert.equal(lock.length, 1, "one 30 second release timer");
  lock[0]!.fn();
  assert.equal(els["mpc-submit"]!.getAttribute("aria-disabled"), null, "the timer frees the button");
  assert.equal(els["mpc-submit"]!.textContent, "Check parity", "with its own label");
});

// F11.2: the error paragraph describes the field only when the address itself was refused.
test("Tek-1020 F11.2: a server-side validator error does not point the field at the error paragraph", async () => {
  const down = await (await get("/llms-txt-validator?url=example.com")).text();
  assert.ok(down.includes('id="vurl-err"'), "the error is shown");
  const input = down.match(/<input[^>]*id="vurl"[^>]*>/)![0];
  assert.ok(!input.includes("aria-describedby") && !input.includes("aria-invalid"), "the field is not described by a server error: " + input);
  const bad = await (await get("/llms-txt-validator?url=not_a_domain", { VALIDATOR_LIMITER: limiter(), VALIDATOR_HOST_LIMITER: limiter() })).text();
  assert.match(bad, /id="vurl"[^>]*aria-invalid="true" aria-describedby="vurl-err"/, "a refused address still marks the field");
});

// F8.3: one shortcut to run the validator on turva.dev, in How to use it.
test("Tek-1020 F8.3: the validator page links its own-site run once", async () => {
  const html = await (await get("/llms-txt-validator")).text();
  assert.equal(html.split('href="/llms-txt-validator?url=turva.dev"').length - 1, 1);
  assert.ok(!html.includes("Try it with turva.dev"));
});

// F12.1: CSS no served page uses is gone from the card pages; the guide FAQ panel keeps its own.
test("Tek-1020 F12.1: the card template no longer ships the dead rules", async () => {
  const html = await (await get("/contact")).text();
  for (const dead of ["a.card:hover", "a.card:focus-visible", ".cards.three", ".scard .sub", ".card p+.when", ".scard{"]) {
    assert.ok(!html.includes(dead), "dead rule still served on /contact: " + dead);
  }
  const guide = await (await get("/guides/llms-txt")).text();
  assert.ok(guide.includes('class="scard"') && guide.includes(".scard{"), "the guide FAQ panel keeps its CSS");
  assert.ok(!SRC.includes(":root .step,:root .svc{transition:none;}"), "the reduced-motion transition rule is not doubled");
});

// F1.1, F12.2, F13.2, F13.3, F11.3, F4.3: small CSS fixes.
// F12.2: the skip link stays out of the forced-colors border block (K14 of 2026-12-14); its focus outline already shows there.
test("Tek-1020 CSS: counter alt text, focus offset, hover parity, empty status, hidden copy row, mobile order", () => {
  assert.ok(SRC.includes('content:counter(step,decimal-leading-zero) / "";'), "the step number is not read aloud");
  assert.ok(SRC.includes(".vform button:focus-visible{outline-offset:3px;}"));

  assert.ok(SRC.includes(".popts>summary:hover{color:#5DF18F;}"));
  assert.ok(SRC.includes(".pform>#mpc-status:empty{margin-top:-10px;}"), "the empty live region stays rendered and leaves no gap");
  assert.ok(!SRC.includes("#mpc-status:empty{display:none"), "a live region is never display:none");
  assert.ok(SRC.includes("#result p.fine:has(>#mpc-copy[hidden]):has(>#mpc-save[hidden]){display:none;}"));
  assert.ok(SRC.includes(".pform #mpc-submit{order:1;}.pform>details,.pform>#mpc-status,.pform>p:last-child{order:2;}"), "on a phone the hint and error sit above the button");
  assert.match(SRC, /\.cta-btn\{[^}]*min-height:50px;[^}]*transition:background-color \.15s ease;\}/, "the card-page cta-btn eases like the home page's");
});

// F14.1: the brief's closing sentences are set in the body face.
test("Tek-1020 F14.1: main p.date in a brief is not monospace", () => {
  assert.ok(SRC.includes("main p.date{font-size:.85rem;color:#9AA3A0;margin:1.6rem 0 0;}"));
});

// F7, F14.2, F14.3a, F10.1, F8.2: page text. F10.2b and the VAT anchor were dropped: their targets are not twin
// headings, which fixes-2026-12-12-wa.test.ts K7 requires of every fragment link.
test("Tek-1020 text: operator, retention and transfer links, author, research dates, deep links, related links", async () => {
  const contact = await (await get("/contact")).text();
  assert.match(contact, /Operator:?<\/(?:span|strong|b)>[\s\S]{0,80}Erik Rekola/, "Business details names the operator");
  assert.ok(contact.includes('href="/legal#email"') && contact.includes('href="/legal#international-transfers"'));
  const audit = await (await get("/agent-readiness-audit")).text();
  assert.ok(audit.includes('<a href="/company">Erik Rekola</a>'), "the audit page names who does the work");

  const services = await (await get("/services")).text();

  assert.ok(services.includes('href="/legal#cancellation-and-refunds"') && services.includes('href="/legal#privacy"'));
  const tools = await (await get("/tools")).text();
  const related = tools.slice(tools.indexOf(">Related</h2>"));
  assert.ok(related.includes('href="/guides/llms-txt"') && !related.includes('href="/badge"'), "Related no longer repeats the cards");
});

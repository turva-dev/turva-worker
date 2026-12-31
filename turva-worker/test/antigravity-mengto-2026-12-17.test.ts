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
    "mpc-form": el(), "mpc-status": el({}, { style: {} }), "mpc-submit": el({}, { textContent: "Check parity" }),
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
  assert.ok(down.includes('<p class="verr" id="tool-notice-why">The validator is unavailable'), "the error is shown");
  const input = down.match(/<input[^>]*id="vurl"[^>]*>/)![0];
  // 2026-12-21 (site 3.311.2, A18): the log sentence describes the field on every page, so only the error id and the invalid mark are absent here.
  assert.ok(!input.includes("vurl-err") && !input.includes("aria-invalid") && input.includes('aria-describedby="vurl-log"'), "the field is not described by a server error: " + input);
  const bad = await (await get("/llms-txt-validator?url=not_a_domain", { VALIDATOR_LIMITER: limiter(), VALIDATOR_HOST_LIMITER: limiter() })).text();
  assert.match(bad, /id="vurl"[^>]*aria-invalid="true" aria-describedby="vurl-err vurl-log"/, "a refused address still marks the field");
});

// F8.3: one shortcut to run the validator on turva.dev, in How to use it.
test("Tek-1020 F8.3: the validator page links its own-site run once", async () => {
  const html = await (await get("/llms-txt-validator")).text();
  assert.equal(html.split('href="/llms-txt-validator?url=turva.dev#result"').length - 1, 1);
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
  // Tek-1021 U4: a negative margin on the empty flex item itself closed nothing, so the paragraph after it takes it.
  assert.ok(SRC.includes(".pform>#mpc-status:empty+p{margin-top:-10px;}"), "the empty live region stays rendered and leaves no gap");
  assert.ok(!SRC.includes(".pform>#mpc-status:empty{margin-top:-10px;}"), "the rule that had no effect is gone");
  assert.ok(!SRC.includes("#mpc-status:empty{display:none"), "a live region is never display:none");
  assert.ok(SRC.includes(".answer p.fine:has(>#mpc-copy[hidden]):has(>#mpc-save[hidden]){display:none;}"));
  assert.ok(SRC.includes(".pform #mpc-submit{order:1;}.pform>details,.pform>#mpc-status,.pform>p:last-child{order:2;}"), "on a phone the hint and error sit above the button");
  assert.match(SRC, /\.cta-btn\{[^}]*min-height:50px;[^}]*transition:background-color \.15s ease;\}/, "the card-page cta-btn eases like the home page's");
});

// F14.1: the brief's closing sentences are set in the body face.
test("Tek-1020 F14.1: main p.date in a brief is not monospace", () => {
  assert.ok(SRC.includes("main p.date{font-size:.85rem;color:#9AA3A0;margin:1.6rem 0 0;}"));
});

// F7, F14.3a, F10.1, F8.2: page text. The VAT anchor was dropped because its target is not a twin heading, which
// fixes-2026-12-12-wa.test.ts K7 requires of every fragment link. F10.2b was dropped for the same reason and because the
// first mentions of the correction add-on sit in sentences that verify.mts and the tests lock. Tek-1021 U5 gave the
// target section its twin heading id (pinned in the Tek-1021 U5 test below), but the audit page's one price mention is
// inside that section, so no link was added (Tek-1022).
test("Tek-1020 text: operator, retention and transfer links, author, deep links, related links", async () => {
  const contact = await (await get("/contact")).text();
  assert.match(contact, /Operator:?<\/(?:span|strong|b)>[\s\S]{0,80}Erik Rekola/, "Business details names the operator");
  assert.ok(contact.includes('href="/legal#email"') && contact.includes('href="/legal#international-transfers"'));
  const audit = await (await get("/agent-readiness-audit")).text();
  // 3.322.4: the owner asked for the name to leave the opening of the page. The link to the page that names the operator stays.
  assert.ok(audit.includes('You <a href="/company">work directly with me</a>, in writing.'), "the audit page links to who does the work");
  assert.ok(!audit.includes("I'm <a href=\"/company\">Erik Rekola</a>") && !audit.includes("I&#39;m <a href=\"/company\">Erik Rekola</a>"), "the opening gives no name");
  const company = await (await get("/company")).text();
  assert.match(company, /Operator:?<\/(?:span|strong|b)>[\s\S]{0,80}Erik Rekola/, "the linked page names the operator");

  const services = await (await get("/services")).text();

  assert.ok(services.includes('href="/legal#cancellation-and-refunds"') && services.includes('href="/legal#privacy"'));
  const tools = await (await get("/tools")).text();
  const related = tools.slice(tools.indexOf(">Related</h2>"));
  assert.ok(related.includes('href="/guides/llms-txt"') && !related.includes('href="/badge"'), "Related no longer repeats the cards");
});

// Tek-1021: fixes from the Antigravity re-read of 3.308.0 the same day (U1 to U6).
test("Tek-1021 U1: the example button cancels the release timer, so the timer cannot clear its message", async () => {
  type Stub = { hidden: boolean; textContent: string; value: string; checked?: boolean; attrs: Record<string, string>; on: Record<string, (e?: unknown) => void>; getAttribute(n: string): string | null; [k: string]: unknown };
  const el = (attrs: Record<string, string> = {}, extra: object = {}): Stub => ({
    hidden: false, textContent: "", value: "", attrs: { ...attrs }, on: {},
    addEventListener(this: Stub, t: string, fn: (e?: unknown) => void) { this.on[t] = fn; },
    removeAttribute(this: Stub, n: string) { delete this.attrs[n]; },
    setAttribute(this: Stub, n: string, v: string) { this.attrs[n] = v; },
    getAttribute(this: Stub, n: string) { return this.attrs[n] ?? null; },
    ...extra
  });
  const els: Record<string, Stub> = {
    "mpc-form": el(), "mpc-status": el({}, { style: {}, getBoundingClientRect: () => ({ top: 0, bottom: 0, height: 0 }) }), "mpc-submit": el({}, { textContent: "Check parity" }),
    "mpc-url": el({ "aria-describedby": "mpc-url-hint" }, { value: "https://turva.dev/tools" }), "mpc-url-err": el(),
    "mpc-example": el({ "data-url": "https://turva.dev/tools" }, { hidden: true })
  };
  const win = { on: {} as Record<string, () => void>, addEventListener(t: string, fn: () => void) { this.on[t] = fn; } };
  const timers: Array<{ fn: () => void; ms: number } | null> = [];
  const setT = (fn: () => void, ms: number) => { timers.push({ fn, ms }); return timers.length; };
  const clearT = (id: number) => { if (id > 0) timers[id - 1] = null; };
  const js = await (await get("/markdown-parity-check.js")).text();
  new Function("document", "window", "navigator", "setTimeout", "clearTimeout", js)({ getElementById: (id: string) => els[id] || null }, win, {}, setT, clearT);
  els["mpc-form"]!.on.submit!({ preventDefault() {} });
  assert.equal(timers.filter((t) => t && t.ms === 30000).length, 1, "the submit starts the release timer");
  els["mpc-example"]!.on.click!();
  assert.equal(els["mpc-status"]!.textContent, "", "the message waits, so that it does not come with the focus");
  // The example's message comes 350 ms later (Tek-1094). Its timer is taken out of the list as it runs.
  const due = timers.findIndex((t) => t && t.ms === 350);
  assert.ok(due >= 0, "the example's message has its timer");
  const say = timers[due]!;
  timers[due] = null;
  say.fn();
  const message = els["mpc-status"]!.textContent;
  assert.ok(message.includes("Press Check parity to run it."), "the example writes its message");
  assert.equal(timers.filter((t) => t && t.ms === 30000).length, 0, "the example cancelled the release timer");
  for (const t of timers) if (t) t.fn();
  assert.equal(els["mpc-status"]!.textContent, message, "no timer clears the message afterwards");
});

test("Tek-1021 U2: an error answered before either page was fetched shows no limits and no JSON report", async () => {
  const refused = await worker.fetch(new Request("https://turva.dev/markdown-parity-check", {
    method: "POST",
    headers: { accept: "text/html", "content-type": "application/x-www-form-urlencoded", "cf-connecting-ip": "203.0.113.9" },
    body: new URLSearchParams({ url: "https://turva.dev/tools" }).toString()
  }), { PARITY_LIMITER: { async limit() { return { success: false }; } } });
  assert.equal(refused.status, 429);
  const html = await refused.text();
  assert.ok(!html.includes("<h3>Limits of this result</h3>"), "no limits for a check that never ran");
  assert.ok(!html.includes("<h3>JSON report</h3>"), "no JSON report for a check that never ran");
});

test("Tek-1021 U3: the list, note and definition rules nothing renders are gone; the FAQ panel keeps its last-paragraph rule", async () => {
  for (const dead of [".scard ul{", ".scard li{", ".scard .note{", ".scard p{", "\n.card ul{", "\n.card li{", "\n.dl{", ".dl .term{", "\n.faq{}"]) {
    assert.ok(!SRC.includes(dead), "dead rule still in the source: " + JSON.stringify(dead));
  }
  const guide = await (await get("/guides/llms-txt")).text();
  assert.ok(guide.includes(".scard p:last-child{margin-bottom:0;}"), "the last FAQ answer keeps its zero bottom margin");
});

test("Tek-1021 U5: a section with its own id gives its heading the twin's slug", async () => {
  const services = await (await get("/services")).text();
  assert.ok(services.includes('<h2 id="frequently-asked">Frequently asked</h2>'), "the FAQ section heading");
  assert.ok(services.includes(' id="work-you-can-inspect">'), "an open section heading");
  const audit = await (await get("/agent-readiness-audit")).text();
  assert.ok(audit.includes(' id="if-you-want-help-with-the-fixes">'), "an open section's heading (mdOpenSec)");
});

test("Tek-1021 U6: validator 503 retry time, scanner link, legal section links, brief date contrast", async () => {
  const down = await get("/llms-txt-validator?url=example.com");
  assert.equal(down.status, 503, "no limiter configured answers 503");
  assert.equal(down.headers.get("retry-after"), "60", "a 503 says when to retry");
  const badge = await (await get("/badge")).text();
  assert.ok(badge.includes('<a href="https://isitagentready.com/">isitagentready.com</a>'), "the badge page links the scanner");
  const company = await (await get("/company")).text();
  assert.ok(company.includes('href="/legal#providers"'), "the company page links the providers section");
  const validator = await (await get("/llms-txt-validator")).text();
  assert.ok(validator.includes('href="/legal#server-logs"'), "the validator page links the server logs section");
  assert.ok(SRC.includes("@media (prefers-contrast:more){main p.date{color:#A6AFAC;}}"), "the brief date line follows the high-contrast setting");
});

// The owner's choices of 2026-12-30 and 2026-12-31 (3.322.2, 3.322.4 and 3.322.5). The heading of /company and its business details keep the name.
test("the home, company, services and audit pages do not open with the owner's name, and no email button of theirs has it", async () => {
  for (const path of ["/", "/company", "/services", "/agent-readiness-audit"]) {
    const res = await worker.fetch(new Request("https://turva.dev" + path, { headers: { accept: "text/markdown" } }), {});
    assert.match(res.headers.get("content-type") || "", /^text\/markdown\b/, path);
    const text = await res.text();
    const opening = text.split(/^## /m)[0]!;
    assert.ok(opening.length > 200, path + " has an opening");
    assert.doesNotMatch(path === "/company" ? opening.replace(/^# .*$/m, "") : opening, /\bErik\b/, path + ": the opening");
    assert.doesNotMatch(text, /\bI(?:'|\u2019)m \[?Erik\b/, path);
    const mail = [...text.matchAll(/\[([^\]]*)\]\(mailto:/g)].map((m) => m[1]!);
    assert.ok(path === "/" || mail.length > 0, path + " has an email link");
    assert.deepEqual(mail.filter((label) => /\bErik\b/.test(label)), [], path + ": the email links");
  }
});

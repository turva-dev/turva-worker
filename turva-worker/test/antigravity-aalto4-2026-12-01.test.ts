import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import worker from "../src/worker.ts";

// Wave 4 of the outside repo read of 2026-12-01 (P4 and K36 to K55). Offline, against the module
// itself. Source checks read src/worker.ts as text and anchor to the condition each correction
// states, so a reworded line that keeps the condition passes and a line that drops it fails.
const env = {};
const get = (path: string, init: RequestInit = {}) => worker.fetch(new Request("https://turva.dev" + path, init), env);
const SRC = readFileSync(new URL("../src/worker.ts", import.meta.url), "utf8").replace(/\r\n/g, "\n");

// P4: a trailing slash on the two payable paths answers 308, so a POST keeps its method and body.
test("P4: POST /x402/ and POST /api/agent/audit/ answer 308 to the canonical path", async () => {
  for (const [path, canonical] of [["/x402/", "https://turva.dev/x402"], ["/api/agent/audit/", "https://turva.dev/api/agent/audit"]] as const) {
    for (const method of ["POST", "GET"]) {
      const res = await get(path, { method });
      assert.equal(res.status, 308, method + " " + path);
      assert.equal(res.headers.get("location"), canonical);
    }
  }
  const withQuery = await get("/x402/?a=1", { method: "POST" });
  assert.equal(withQuery.status, 308);
  assert.equal(withQuery.headers.get("location"), "https://turva.dev/x402?a=1");
});

// K36: the workflow's checkouts do not leave the token in .git/config.
test("K36: every actions/checkout step in ci.yml sets persist-credentials: false", () => {
  const ci = readFileSync(new URL("../../.github/workflows/ci.yml", import.meta.url), "utf8");
  const steps = ci.split(/\n(?=\s*- )/).filter((s) => /uses: actions\/checkout@/.test(s));
  assert.equal(steps.length, 2, "the workflow has two checkout steps");
  for (const s of steps) assert.match(s, /persist-credentials: false/);
});

// K38: the slashed lower-case twin path redirects like the mixed-case one.
test("K38: GET /services.md/ answers 301 to /services.md like /Services.md/", async () => {
  const mixed = await get("/Services.md/");
  assert.equal(mixed.status, 301);
  const lower = await get("/services.md/");
  assert.equal(lower.status, 301);
  assert.equal(lower.headers.get("location"), mixed.headers.get("location"));
  assert.equal((await get("/nonexistent-page.md/")).status, 404, "an unknown twin path keeps its 404");
});

// K39: the 405 of a markdown twin is an agent response and carries ACAO like the twin's GET.
test("K39: POST /services.md answers 405 with access-control-allow-origin", async () => {
  const res = await get("/services.md", { method: "POST" });
  assert.equal(res.status, 405);
  assert.equal(res.headers.get("access-control-allow-origin"), "*");
});

// K42: the Boxicons icon in the footer has its notice.
test("K42: THIRD-PARTY-NOTICES.md names the Boxicons Mastodon icon, its version and its licence wording", () => {
  const notices = readFileSync(new URL("../../THIRD-PARTY-NOTICES.md", import.meta.url), "utf8");
  assert.match(notices, /^## Boxicons$/m);
  assert.match(notices, /bxl-mastodon\.svg/);
  assert.match(notices, /2\.0\.8/);
  assert.match(notices, /CC 4\.0/);
});

// K43: Worker to doc direction. The doc to Worker direction is read by routes.test.ts (P8); this one
// reads every exact /.well-known/ path the Worker routes and wants it in docs/endpoints.md. The three
// fediverse paths are handed to social.turva.dev and are listed under that host.
test("K43: docs/endpoints.md lists every exact /.well-known/ path the Worker serves", () => {
  const doc = readFileSync(new URL("../../docs/endpoints.md", import.meta.url), "utf8");
  const handedOff = new Set(["/.well-known/host-meta", "/.well-known/webfinger", "/.well-known/nodeinfo"]);
  const served = [...new Set([...SRC.matchAll(/pathLower === "(\/\.well-known\/[^"]+)"/g)].map((m) => m[1]!))];
  assert.ok(served.length > 30, "the Worker routes many well-known paths (saw " + served.length + ")");
  const missing = served.filter((p) => !handedOff.has(p) && !doc.includes(p));
  assert.deepEqual(missing, [], "served by the Worker, not listed in docs/endpoints.md");
  assert.ok(doc.includes("/.well-known/http-message-signatures-directory"));
});

// K44: the search heading drops bidirectional and zero-width characters and C1 controls.
test("K44: the search title carries no bidi control, zero-width or C1 character", async () => {
  const res = await get("/.well-known/search?q=audit%E2%80%AE%C2%85evil%E2%80%8B");
  assert.equal(res.status, 200);
  const first = (await res.text()).split("\n")[0]!;
  assert.ok(!/[‮​\u0085]/.test(first), "heading: " + JSON.stringify(first));
  assert.equal(res.headers.get("content-type"), "text/markdown; charset=utf-8");
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
});

// K46: unused helpers are gone.
test("K46: BIDI_CONTROLS, mdCard, mdLinksCard and mdPcard are not defined", () => {
  for (const name of ["BIDI_CONTROLS", "mdCard", "mdLinksCard", "mdPcard"]) {
    assert.ok(!new RegExp("(const|function|let|var)\\s+" + name + "\\b").test(SRC), name + " is still defined");
  }
});

// K48: a decorative ::before character is hidden from the accessibility tree with a "/ ''" alternative,
// declared after a plain fallback for a browser that does not know the slash form.
test("K48: every non-empty content string of a ::before rule is followed by its own '/ \"\"' declaration", () => {
  const plain = [...SRC.matchAll(/content:("[^"]+")(?! \/ "")/g)];
  assert.ok(plain.length >= 9, "the stylesheets declare their decorative characters (saw " + plain.length + ")");
  for (const m of plain) {
    const after = SRC.slice(m.index! + m[0].length, m.index! + m[0].length + m[1]!.length + 16);
    assert.ok(after.startsWith(";content:" + m[1] + ' / ""'), "no alternative text after content:" + m[1] + " at offset " + m.index);
  }
});

// K50: every page with the navigation wraps it in <header>, and the blog filter is a <search>.
test("K50: every HTML sitemap page and the 404 page wrap the navigation in <header>", async () => {
  const xml = await (await get("/sitemap.xml")).text();
  const paths = [...xml.matchAll(/<loc>https:\/\/turva\.dev([^<]*)<\/loc>/g)].map((m) => m[1] || "/");
  paths.push("/no-such-page-aalto4");
  let seen = 0;
  for (const p of paths) {
    const r = await get(p, { headers: { Accept: "text/html" } });
    if (!/text\/html/.test(r.headers.get("content-type") || "")) continue;
    const html = await r.text();
    if (!html.includes('class="turva-nav"')) continue;
    seen++;
    assert.match(html, /<header>\s*<nav class="turva-nav" aria-label="Main">[\s\S]*?<\/nav>\s*<\/header>/, p + " wraps its navigation in <header>");
  }
  assert.ok(seen > 10, "pages with the navigation were checked (saw " + seen + ")");
});

test("K50: the blog filter is a <search> element and not a div", async () => {
  const blog = await (await get("/blog", { headers: { Accept: "text/html" } })).text();
  assert.match(blog, /<search class="bfilter" id="bfilter" hidden>[\s\S]*?<\/search>/);
  assert.ok(!blog.includes('<div class="bfilter"'));
});

// K51: the blog filter counts after a pause in typing, and the copy note is cleared before a new message.
test("K51: the blog filter does not update the live count on every keystroke", async () => {
  const js = await (await get("/blog-filter.js")).text();
  const mk = (search: string) => ({ hidden: false, getAttribute: (n: string) => (n === "data-search" ? search : "Research") });
  const posts = [mk("cloudflare etag"), mk("tla models")];
  const el = (): any => ({ hidden: true, textContent: "", value: "", addEventListener(this: any, t: string, fn: () => void) { this[t] = fn; }, querySelectorAll: () => [], focus() {} });
  const els: Record<string, any> = { bfilter: el(), bsearch: el(), bcount: el(), bempty: el(), bclear: el() };
  const doc = { getElementById: (id: string) => els[id], querySelectorAll: () => posts };
  const timers: Array<() => void> = [];
  const fakeSetTimeout = (fn: () => void) => { timers.push(fn); return timers.length; };
  const fakeClearTimeout = (id: number) => { timers[id - 1] = () => {}; };
  new Function("document", "setTimeout", "clearTimeout", js)(doc, fakeSetTimeout, fakeClearTimeout);
  els.bsearch.value = "e";
  els.bsearch.input();
  els.bsearch.value = "etag";
  els.bsearch.input();
  assert.equal(els.bcount.textContent, "", "nothing is announced while the visitor is still typing");
  timers.forEach((fn) => fn());
  assert.equal(els.bcount.textContent, "1 article.");
});

test("K51: the copy note is emptied before the same message is written again", async () => {
  const js = await (await get("/markdown-parity-check.js")).text();
  const el = (extra: object = {}): any => ({ hidden: true, textContent: "", value: "", addEventListener(this: any, t: string, fn: (e?: unknown) => void) { this[t] = fn; }, removeAttribute() {}, setAttribute() {}, getAttribute: () => null, ...extra });
  const els: Record<string, any> = {
    "mpc-form": el(), "mpc-status": el(), "mpc-submit": el({ textContent: "Check" }), "mpc-url": el(),
    "mpc-json": el({ textContent: "{}" }), "mpc-json-status": el({ textContent: "The JSON report is copied." }), "mpc-copy": el()
  };
  const doc = { getElementById: (id: string) => els[id] || null };
  const timers: Array<() => void> = [];
  const nav = { clipboard: { writeText: () => Promise.resolve() } };
  new Function("document", "window", "navigator", "setTimeout", js)(doc, { addEventListener() {} }, nav, (fn: () => void) => { timers.push(fn); return timers.length; });
  els["mpc-copy"].click();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(els["mpc-json-status"].textContent, "", "the stale message is gone before the new one is written");
  timers.forEach((fn) => fn());
  assert.equal(els["mpc-json-status"].textContent, "The JSON report is copied.");
});

// K52: a pressed filter button must differ from an unpressed one in forced-colors mode too.
test("K52: forced-colors mode styles the pressed blog filter button", () => {
  assert.match(SRC, /@media \(forced-colors:active\)\{\.bkind\[aria-pressed="true"\]\{[^}]*(border|outline)/);
});

// K53: the parity form's address fields.
test("K53: #mpc-url is required and the address fields are not auto-capitalised and carry an enter key hint", async () => {
  const html = await (await get("/markdown-parity-check", { headers: { Accept: "text/html" } })).text();
  const tag = (id: string) => (new RegExp('<input[^>]*id="' + id + '"[^>]*>').exec(html) || [""])[0];
  assert.match(tag("mpc-url"), /\srequired[\s>]/);
  for (const id of ["mpc-url", "mpc-markdownUrl"]) assert.match(tag(id), /autocapitalize="none"/, id);
  for (const id of ["mpc-url", "mpc-markdownUrl", "mpc-selector"]) assert.match(tag(id), /enterkeyhint="go"/, id);
  // 2026-12-03 (site 3.280.3): this line used to assert that autocorrect stays out because it is not standard. An Apple HIG
  // and WebKit audit showed iOS Safari reads it, so the three address and selector fields now carry autocorrect="off".
  for (const id of ["mpc-url", "mpc-markdownUrl", "mpc-selector"]) assert.match(tag(id), /autocorrect="off"/, id);
  assert.match(tag("mpc-selector"), /autocapitalize="none"/, "mpc-selector");
});

// K54: no page uses <base>, so the CSP forbids it outright.
test("K54: the Content-Security-Policy says base-uri 'none'", async () => {
  for (const path of ["/", "/services", "/blog"]) {
    const csp = (await get(path)).headers.get("content-security-policy") || "";
    assert.match(csp, /(^|;\s*)base-uri 'none'(;|$)/, path);
    assert.ok(!/base-uri 'self'/.test(csp), path);
  }
  assert.ok(!/<base[\s>]/i.test(await (await get("/")).text()), "no page uses <base>");
});

// K55: a font-size clamp() keeps a rem part in its middle argument, so a larger root font size or a zoom moves it,
// and its computed size at 1440 px and at 320 px with a 16 px root stays what the pure vw form gave.
test("K55: every font-size clamp() has a rem part and keeps its size at 1440 px and 320 px", () => {
  const before: Record<string, [number, number]> = {
    "17|20": [19.44, 17], "17|19": [18.72, 17], "18|20": [20, 18], "24|28": [28, 24], "30|46": [46, 30],
    "16|18": [18, 16], "34|56": [56, 34], "34|38": [38, 34]
  };
  const px = (v: string, u: string) => parseFloat(v) * (u === "rem" ? 16 : 1);
  const all = [...SRC.matchAll(/font-size:clamp\(([0-9.]+)(rem|px),([^,]+),([0-9.]+)(rem|px)\)/g)];
  // Tek-1024 Q1: the home score follows the width of its card, so at 200 % text size it stays inside the card. Its bounds
  // are rem, so a larger root font size still moves it, and it is the one clamp whose middle is a container unit.
  const container = all.filter((m) => /^[0-9.]+cqi$/.test(m[3]!));
  assert.deepEqual(container.map((m) => m[0]), ["font-size:clamp(1.25rem,20cqi,2.25rem)"], "one container-unit clamp, the home score");
  const found = all.filter((m) => !container.includes(m));
  assert.equal(found.length, 16, "the stylesheets carry sixteen font-size clamp() values on fifteen lines");
  for (const m of found) {
    const lo = px(m[1]!, m[2]!), hi = px(m[4]!, m[5]!);
    const mid = m[3]!;
    const calc = /^calc\(([0-9.]+)rem \+ ([0-9.]+)vw\)$/.exec(mid);
    assert.ok(calc, "the middle argument is calc(<rem> + <vw>): " + mid);
    const at = (vw: number) => Math.max(lo, Math.min(hi, parseFloat(calc![1]!) * 16 + parseFloat(calc![2]!) * vw / 100));
    const want = before[lo + "|" + hi];
    assert.ok(want, "a known size pair " + lo + "|" + hi);
    assert.ok(Math.abs(at(1440) - want![0]) <= 1, mid + " at 1440 px: " + at(1440) + " against " + want![0]);
    assert.ok(Math.abs(at(320) - want![1]) <= 1, mid + " at 320 px: " + at(320) + " against " + want![1]);
  }
});

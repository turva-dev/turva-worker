import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { DomUtils, parseDocument } from "htmlparser2";
import { selectAll } from "css-select";
import worker from "../src/worker.ts";
import { OPEN, visit, type El, type Page } from "../test-support/browser.ts";
import { CHECK, PARITY, PLAIN, filled, refused, values } from "../test-support/parity-form.ts";

// Codex round 12 and the Antigravity run on 3.316.2, both of 2026-12-23, with what our own search found beside them. The history steps,
// the scrolling and the widths behind these tests were measured in Chromium, Firefox and WebKit against the Worker in workerd. The tests
// keep what the page does, and the browser's own part is not in them.

const VALIDATOR = "/llms-txt-validator";
const SEND = "form button[type=submit]";
const MENU = "details.nv-mobile";
const char = (code: number) => String.fromCharCode(code);

for (const [path, field, first, next] of [[PARITY, "#mpc-url", PLAIN.url, "https://turva.dev/guides"], [VALIDATOR, "#vurl", "turva.dev", "turva.dev/llms.txt"]] as const) {
  test("L04: the answer keeps its address and its history entry when the visitor is already in the form or the menu, " + path, async () => {
    const early: Array<[string, (q: Page) => void, string]> = [
      ["typing", (q) => q.fill(field, next), field.slice(1)],
      ["the menu is open", (q) => { q.$(MENU)!.open = true; }, "BODY"]
    ];
    for (const [what, parsed, active] of early) {
      const form = await visit(path);
      form.fill(field, first);
      let answer: El | null = null;
      const p = (await form.press(SEND, {
        parsed: (q) => { answer = q.$("#result"); parsed(q); },
        placed: (q) => assert.ok(!q.$("#result"), what + ": the browser finds no place to move to")
      }))!;
      assert.deepEqual([p.active, p.at], [active, ""], what + ": the visitor stays there");
      assert.deepEqual([p.location.hash, p.rewrites], ["#result", 0], what + ": WebKit forgets the sent form of an entry that a script writes");
      assert.ok(answer && p.$("#result") === answer, what + ": the answer has its id again once the page has loaded");
      assert.deepEqual(p.dangling(), []);
    }
    const form = await visit(path);
    form.fill(field, first);
    const calm = (await form.press(SEND))!;
    assert.deepEqual([calm.active, calm.location.hash, calm.rewrites], ["result", "#result", 0], "anyone else is taken to the answer");
  });
}

test("L04: the example button hides the answer also while the answer is without its id", async () => {
  const p = (await (await filled({ url: PLAIN.url })).press(CHECK, { parsed: (q) => q.$("#mpc-url")!.focus(), placed: (q) => { assert.ok(!q.$("#result")); q.click("#mpc-example"); } }))!;
  assert.equal(p.$(".answer")!.hidden, true);
});

test("L03: a refused field has room around it, so the sentence under it comes into the window with the focus", async () => {
  // WebKit moves a window only until the line of text in the field shows, and the sentence under the field stayed outside. It takes the
  // room from the page alone. In Chromium and Firefox, room on the page would shorten every Page Down step, so there the field has it.
  // The page has the room only for a field that the answer refused, while that field has the focus: with it, WebKit moved the window for
  // every other field that was typed in (round 13). A field that the script asks for again is brought into the window by the script.
  // A rem in a rule on html stays at 16 px in WebKit when the text of the page is larger, so the room on the page is in em.
  const REFUSED = ".vform input[aria-invalid=\"true\"]", room = "3rem min(16rem,50vh);", onPage = room.replaceAll("rem", "em");
  const send = (body: Record<string, string>) => visit(PARITY + "#result", { init: { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(body).toString() } });
  const asked = await refused({ url: PLAIN.url, md: PLAIN.md + "#top" });
  assert.equal(await asked.press(CHECK), null);
  for (const [p, field] of [[asked, "mpc-markdownUrl"], [await send({ url: PLAIN.url, selector: "main[" }), "mpc-selector"], [await visit(VALIDATOR + "?url=not+a+domain"), "vurl"]] as const) {
    assert.equal(p.active, field);
    assert.ok(p.$(REFUSED) === p.$("#" + field), field + " is the refused field");
    assert.ok(p.html.includes(REFUSED + "{border-color:#F17F5D;scroll-margin-block:" + room + "}"));
    assert.ok(p.html.includes("@supports (hanging-punctuation:first){html:has(" + REFUSED + "[autofocus]:focus){scroll-padding-block:" + onPage + "}}"));
    const whole = (target: string) => { const box = p.$(target)!.getBoundingClientRect(); return box.height > 0 && box.top >= 0 && box.bottom <= 800; };
    assert.ok(p === asked ? whole("#" + field) && whole("#" + field + "-err") : p.$("#" + field)!.hasAttribute("autofocus"), field + " comes with its sentence");
    assert.equal(p.html.split("scroll-padding").length, 2, "no other rule puts the room on the page");
    // The room ends with the refusal, so typing in the field does not move the window.
    p.fill("#" + field, "x");
    assert.ok(!p.$(REFUSED));
  }
});

test("K02: what the visitor entered again on the page is not said to be back", async () => {
  const again = (entry: { url?: string; strict?: boolean }) => (q: Page) => {
    if (entry.url) { q.click("#mpc-url"); q.type(entry.url); }
    if (entry.strict) { q.click("#mpc-form details.popts > summary"); q.click("#mpc-strict"); }
  };
  const note = async (sent: Parameters<typeof refused>[0], typed: { url?: string; strict?: boolean }) => {
    const p = await refused(sent, { parsed: again(typed) });
    return [p.text("#mpc-kept"), values(p)];
  };
  const none = { url: "", md: "", sel: "", strict: false, strip: false };
  assert.deepEqual(await note({ url: PLAIN.url }, { url: PLAIN.url }), ["", { ...none, url: PLAIN.url }]);
  assert.deepEqual(await note({ strict: true }, { strict: true }), ["", { ...none, strict: true }]);
  assert.deepEqual(await note({ url: PLAIN.url, strict: true }, { strict: true }), ["Your entries are back in the form below.", { ...none, url: PLAIN.url, strict: true }]);
  assert.deepEqual(await note(PLAIN, { url: PLAIN.url }), ["Your other entries are back in the form below.", PLAIN]);
});

test("AB9: an empty Page URL is asked for first, because it has no default", async () => {
  const p = await refused({ url: PLAIN.url + "?sample=1", md: PLAIN.md + "#top" });
  // Changed for SR15 (2026-12-28): the status line says the sentence, once the focus has moved.
  for (let press = 0; press < 2; press++) {
    assert.equal(await p.press(CHECK), null);
    p.tick(350);
    assert.deepEqual([p.text("#mpc-url-err"), p.text("#mpc-status"), p.active], ["Enter the Page URL first.", "Enter the Page URL first.", "mpc-url"], "press " + press);
  }
  p.fill("#mpc-url", PLAIN.url);
  assert.equal(await p.press(CHECK), null);
  assert.deepEqual([p.text("#mpc-markdownUrl-err")!.split(".")[0], p.text("#mpc-status"), p.active], ["The Markdown URL was not kept", "", "mpc-markdownUrl"]);
  p.fill("#mpc-url", " ");
  assert.equal(await p.press(CHECK), null);
  p.tick(350);
  assert.deepEqual([p.text("#mpc-url-err"), p.text("#mpc-status"), p.active], ["Enter the Page URL first.", "Enter the Page URL first.", "mpc-url"], "emptied after the warning");
  p.fill("#mpc-url", PLAIN.url);
  assert.equal((await p.press(CHECK, { env: OPEN }))!.text("#result"), "Result: Pass", "the warning was given once, so this press takes the default");
});

test("Z15b: the validator says that it is checking, and says so no longer when the page is left or the check may have been stopped", async () => {
  const p = await visit(VALIDATOR);
  p.fill("#vurl", "turva.dev");
  for (const end of [() => p.tick(30000), () => p.awayAndBack(), () => p.fill("#vurl", "turva.dev")]) {
    assert.ok(await p.press(SEND));
    p.tick(1000);
    assert.deepEqual([p.text("#vurl-status"), p.text(SEND)], ["Checking. The file is being fetched and read.", "Checking llms.txt"]);
    end();
    assert.ok(!p.text("#vurl-status")!.startsWith("Checking"));
    assert.equal(p.text(SEND), "Check llms.txt");
  }
});

test("AB2, R-1: an answer next to a field says when the field no longer has a character of the text that was sent", async () => {
  const LOST = "The text you sent had characters that do not show. The form has left them out, so check the field and press ";
  const post = (body: Record<string, string>) => visit(PARITY + "#result", { init: { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(body).toString() } });
  const url = (t: string) => post({ url: t }), md = (t: string) => post({ url: PLAIN.url, markdown_url: t }), selector = (t: string) => post({ url: PLAIN.url, selector: t });
  const site = (t: string) => visit(VALIDATOR + "?url=" + encodeURIComponent(t));
  for (const code of [0x200b, 0x00ad, 0x200e, 0x2060, 0x2800, 0x7f, 0x0b, 0x0c]) {
    const c = char(code);
    // The URL parser writes such a character inside a path or at the end of one as a percent code, so the place matters.
    for (const [send, sent, id, clean, button] of [
      [selector, "ma" + c + "in", "mpc-selector", "main", CHECK],
      [url, c + PLAIN.url, "mpc-url", PLAIN.url, CHECK],
      [url, "https://turva.dev/to" + c + "ols", "mpc-url", PLAIN.url, CHECK],
      [url, PLAIN.url + c, "mpc-url", PLAIN.url, CHECK],
      [md, c + PLAIN.md, "mpc-markdownUrl", PLAIN.md, CHECK],
      [md, "https://turva.dev/to" + c + "ols.md", "mpc-markdownUrl", PLAIN.md, CHECK],
      [md, PLAIN.md + c, "mpc-markdownUrl", PLAIN.md, CHECK],
      [site, c + "https://turva.dev", "vurl", "https://turva.dev", SEND],
      [site, "https:/" + c + "/turva.dev", "vurl", "https://turva.dev", SEND]
    ] as const) {
      // A vertical tab or a form feed at an end of an address is trimmed like a space, so nothing is said about it. In a selector a
      // form feed is white space, and the form gives a space back for it.
      if (sent.trim() === clean || (code === 0x0c && send === selector)) continue;
      const name = "U+" + code.toString(16) + " " + id + " " + encodeURIComponent(sent);
      const p = await send(sent);
      const field = p.$("#" + id)!;
      assert.equal(field.getAttribute("aria-invalid"), "true", name);
      assert.equal(field.value, clean, name);
      assert.ok(p.text("#" + id + "-err")!.endsWith(LOST + p.text(button) + " again."), name + ": " + p.text("#" + id + "-err"));
      assert.ok(p.describedBy(field).includes(LOST), "the sentence is read with the field");
      const next = (await p.press(button))!;
      assert.match(next.text("#result")!, /^Result: (Pass|valid)/, name + ": the next press checks what the field shows");
    }
  }
  // What is left can be refused as well. The next press then gives the reason alone, because the field holds what is sent.
  for (const [start, id, button] of [
    [() => visit(VALIDATOR + "?url=" + encodeURIComponent(char(0x200b) + "not a domain")), "vurl", SEND],
    [() => post({ url: PLAIN.url, selector: "main[" + char(0x200b) }), "mpc-selector", CHECK]
  ] as const) {
    const p = await start();
    const first = p.text("#" + id + "-err")!, sentence = LOST + p.text(button) + " again.";
    assert.equal(first, (await p.press(button))!.text("#" + id + "-err") + " " + sentence);
  }
  // White space that the form takes out is named too: a tab in an address of another site or in the text of the validator, and a thin
  // space between the two slashes, which the validator's field never shows.
  for (const [p, id, clean] of [
    [await post({ url: "https://exa" + char(9) + "mple.com/" }), "mpc-url", "https://example.com/"],
    [await visit(VALIDATOR + "?url=" + encodeURIComponent("https:/" + char(0x2009) + "/turva.dev")), "vurl", "https://turva.dev"],
    [await visit(VALIDATOR + "?url=" + encodeURIComponent("not a " + char(9) + "domain")), "vurl", "not a domain"]
  ] as const) {
    assert.equal(p.$("#" + id)!.value, clean);
    assert.ok(p.text("#" + id + "-err")!.includes(LOST), p.text("#" + id + "-err")!);
  }
  // Nothing was left out: no sentence about it. White space at the ends and between the words of a selector is no such character.
  for (const p of [await post({ url: "not an address" }), await post({ url: PLAIN.url, selector: " main " + char(9) + " [" }), await visit(VALIDATOR + "?url=" + encodeURIComponent(" not a domain" + char(0xa0)))]) {
    assert.equal(p.$$("p.verr").length, 1);
    assert.ok(!p.html.includes("characters that do not show"), p.text("p.verr")!);
  }
  // An agent has no field, and gets the reason alone.
  const headers = { accept: "application/json", "content-type": "application/json" };
  const json = [
    await worker.fetch(new Request("https://turva.dev" + VALIDATOR + "?url=" + encodeURIComponent(char(0x200b) + "https://turva.dev"), { headers }), OPEN),
    await worker.fetch(new Request("https://turva.dev" + PARITY, { method: "POST", headers, body: JSON.stringify({ url: PLAIN.url, selector: "main" + char(0x200b) }) }), OPEN)
  ];
  for (const res of json) {
    assert.ok([400, 422].includes(res.status), "the check accepts what it accepted before: " + res.status);
    assert.ok(!(await res.text()).includes("do not show"));
  }
});

test("AB7: only an address with something after the colon is said to name a port", async () => {
  const said = async (typed: string) => (await visit(VALIDATOR + "?url=" + encodeURIComponent(typed))).text("#vurl-err");
  for (const typed of ["<https://turva.dev>", "x https://turva.dev", char(0x301) + "https://turva.dev", char(0xfffd) + "https://turva.dev"]) {
    assert.equal(await said(typed), "That does not look like a public domain name. Enter a domain like example.com.", typed);
  }
  for (const typed of ["https://turva.dev:8443", "turva.dev:8443", "https://turva.dev:invalid/", "erik@turva.dev:8443"]) {
    assert.equal(await said(typed), "That address names a port. Enter the domain alone, like example.com.", typed);
  }
});

test("S-1: a post in view stays in place when the filter takes the post above it out of the window", async () => {
  const KIND = "Build notes";
  const posts = (q: Page) => q.$$("#all-posts .post");
  const stays = (post: El) => post.getAttribute("data-kind") === KIND;
  const all = posts(await visit("/blog"));
  const places = all.map((post, i) => i).filter((i) => i > 0 && stays(all[i]) && !stays(all[i - 1]));
  assert.ok(places.length > 5, `${places.length} places in the list`);
  let kept = 0;
  for (const i of places) {
    let post: El | null = null;
    let before = 0;
    // The menu is open, so the page does not go to the heading of the list. The page keeps a place only when the first post begins
    // above the window, so the window goes one pixel into that post when it is the one right above.
    const p = await visit("/blog?kind=" + encodeURIComponent(KIND), { parsed: (q) => { q.$(MENU)!.open = true; post = posts(q)[i]; q.scroll(posts(q)[i - 1], i === 1 ? 1 : 0); before = post.getBoundingClientRect().top; } });
    const after = post!.getBoundingClientRect().top;
    assert.ok(p.$(MENU)!.open);
    // Near the end of the page the window cannot go as far down as before, and the post is then lower in it.
    assert.ok(after === before || (after > before && after < 800), `post ${i} was at ${before} and is at ${after}`);
    if (after === before) kept += 1;
  }
  assert.ok(kept > places.length / 2, `${kept} of ${places.length} posts stayed at the same place`);
});

const page = async (path: string) => (await worker.fetch(new Request("https://turva.dev" + path, { headers: { accept: "text/html" } }), OPEN)).text();
const rules = (source: string) => [...source.slice(source.indexOf("<style>") + 7, source.indexOf("</style>")).replace(/@media[^{]*\{/g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ sel: m[1].trim(), body: m[2] }));

test("L01: the thousands of a number stay together, and the word bytes after them may go to the next line", async () => {
  const source = await page("/blog/my-audit-report-kept-eight-folders");
  assert.ok(source.includes('<span class="nb">288 788 355</span> bytes'));
  const held = selectAll(".nb", parseDocument(source)).map((e) => DomUtils.textContent(e));
  assert.ok(held.length > 5 && !held.some((text) => text.includes("byte")), held.join(", "));
});

test("M-1, AB13: the audit page and the privacy text say what the terms and the source they name say", async () => {
  const text = async (path: string) => DomUtils.textContent(parseDocument(await page(path))).replace(/\s+/g, " ");
  const legal = await text("/legal");
  assert.ok(legal.includes("A fixed-price service or the correction add-on is charged by the share of listed parts or fixes delivered."));
  assert.ok((await text("/agent-readiness-audit")).includes("a canceled audit is charged by the share of listed parts already delivered."));
  assert.ok(legal.includes("gives a standard retention of 30 days. For both, the article says that inputs and outputs flagged by Anthropic's systems"), "the article's other periods are said of the API and of the Team plan");
});

test("M-2: the home page's JSON lists what turva.dev sells and no general uses of agents", async () => {
  const home = await (await worker.fetch(new Request("https://turva.dev/", { headers: { accept: "application/json" } }), OPEN)).json() as Record<string, unknown>;
  assert.deepEqual(Object.keys(home).filter((k) => !["name", "url", "description", "founder", "location", "businessId", "email", "signal", "sameAs", "services", "bundledImplementation", "quotedAddOns", "engagement", "resources", "pricesValidUntil"].includes(k)), []);
});

test("every share card is a JPEG of 1200 x 630 pixels", () => {
  const cards = Object.keys(JSON.parse(readFileSync(new URL("../../tools/og-cards.json", import.meta.url), "utf8")));
  assert.ok(cards.length > 90, `${cards.length} cards`);
  for (const card of cards) {
    const b = readFileSync(new URL("../public/" + card, import.meta.url));
    let i = 2, size: number[] = [];
    // The start-of-frame segment holds the height and then the width.
    while (i < b.length && !size.length) {
      if (b[i] !== 0xff) { i++; continue; }
      if (b[i + 1] >= 0xc0 && b[i + 1] <= 0xc3) size = [b.readUInt16BE(i + 7), b.readUInt16BE(i + 5)];
      else i += 2 + b.readUInt16BE(i + 2);
    }
    assert.deepEqual([b[0], b[1], ...size], [0xff, 0xd8, 1200, 630], card);
  }
});

test("every file in public/ is named by the Worker or is on this list with its reason", () => {
  const dir = fileURLToPath(new URL("../public/", import.meta.url));
  const source = readFileSync(new URL("../src/worker.ts", import.meta.url), "utf8");
  const unnamed = [
    ".assetsignore", // read by wrangler and never uploaded
    "_headers", // read by Cloudflare as the header rules
    // Dated records of the scanner's answers.
    "evidence/isitagentready-turva-dev-2026-11-09.txt", "evidence/isitagentready-turva-dev-2026-11-15.txt",
    "evidence/isitagentready-turva-dev-2026-11-25.json", "evidence/isitagentready-turva-dev-2026-11-29.json",
    "evidence/isitagentready-turva-dev-2026-12-08.json"
  ];
  const files = readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => (e.parentPath + "/" + e.name).replaceAll("\\", "/").slice(dir.length).replace(/^\//, ""));
  assert.ok(files.length > 90, `${files.length} files`);
  assert.deepEqual(files.filter((f) => !unnamed.includes(f) && !source.includes("/" + f)), [], "a file that nothing names is not served");
  assert.deepEqual(unnamed.filter((f) => !files.includes(f)), [], "the list names no file that is gone");
});

test("a closed section prints its text without scripts too", async () => {
  for (const [path, least] of [["/legal", 11], ["/services", 19]] as const) {
    const source = await page(path);
    const folds = selectAll("details.fold", parseDocument(source));
    assert.ok(folds.length >= least && folds.every((d) => DomUtils.textContent(d).length > 100), `${path}: ${folds.length} closed sections`);
    // [^@] keeps the rule inside the print block: no other at-rule may start between the two.
    assert.match(source, /@media print\{[^@]*[;}]details\.fold::details-content\{content-visibility:visible!important;\}/, path);
  }
});

test("L02: without scripts the menu is part of the bar, so its rows take their side space from the bar alone", async () => {
  for (const path of ["/", "/contact", "/guides/llms-txt", "/no-such-page"]) {
    const all = rules(await page(path));
    assert.ok(all.some((r) => r.sel === ".turva-nav .nv-mobile:not(.nv-js) .nv-list a" && r.body === "padding-inline:0;"), path);
    assert.match(all.find((r) => r.sel === ".turva-nav .nv-mobile .nv-list a")!.body, /min-height:44px;/, path);
  }
});

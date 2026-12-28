import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import worker from "../src/worker.ts";
import { LINE, OPEN, visit, type El, type Page } from "../test-support/browser.ts";
import { CHECK, PARITY, PLAIN, filled, refused } from "../test-support/parity-form.ts";

// Codex round 14 (N02 to N04) and the second Antigravity rerun (AD1 to AD15), both on 3.316.6, with what our own trials found beside them.
// How far a page moved, and in which order a browser gives the focus and sends popstate, was measured in Chromium, Firefox and WebKit
// against the Worker in workerd. Every test here fails on 3.316.6.

const VALIDATOR = "/llms-txt-validator";
const SEND = "form button[type=submit]";
const MENU = "details.nv-mobile";
const char = (code: number) => String.fromCharCode(code);
const step = (n: number) => PARITY + "?check=" + n + "#result";

test("AD1: the next press of the validator checks the same domain, however many characters that do not show the entry has", async (t) => {
  const asked: string[] = [];
  const network = globalThis.fetch;
  globalThis.fetch = (async (u: unknown) => { asked.push(new URL(u instanceof Request ? u.url : String(u)).host); return new Response("no such file", { status: 404 }); }) as typeof fetch;
  t.after(() => { globalThis.fetch = network; });
  const run = char(0x200b).repeat(290);
  // A joiner between Persian letters is a part of the name, and to the URL parser a Braille blank is a letter.
  const persian = [0x646, 0x627, 0x645, 0x647, 0x200c, 0x627, 0x6cc].map(char).join("");
  const entries = [
    ["https://turva.dev" + run + ".evil.example", "turva.dev.evil.example", "https://turva.dev.evil.example"],
    ["https://example.com" + run + ".net", "example.com.net", "https://example.com.net"],
    ["https://" + run + "example.com/docs", "example.com", "https://example.com/docs"],
    ["  https://example.com/docs" + run + "  ", "example.com", "https://example.com/docs"],
    ["https:" + "/".repeat(300) + "example.com", "example.com", "example.com"],
    ["example.com" + run + char(0x2800), "example.xn--com-096a", "example.xn--com-096a"],
    ["https://" + persian + run + ".evil.example", "xn--mgba3gch31f060k.evil.example", "xn--mgba3gch31f060k.evil.example"]
  ];
  for (const [typed, domain, shown] of entries) {
    asked.length = 0;
    const p = await visit(VALIDATOR + "?url=" + encodeURIComponent(typed));
    assert.deepEqual([[...new Set(asked)], p.$("#vurl")!.value], [[domain], shown]);
    asked.length = 0;
    await p.press(SEND);
    assert.deepEqual([...new Set(asked)], [domain], shown + " is checked again");
  }
  // The sentence that an address names a port stands beside an address with a port.
  const port = await visit(VALIDATOR + "?url=" + encodeURIComponent("https://turva.dev" + run + ":8443"));
  assert.deepEqual([port.$("#vurl")!.value, port.text("#vurl-err")!.startsWith("That address names a port.")], ["https://turva.dev:8443", true]);
  // What is left without those characters is still cut to 300.
  assert.equal((await visit(VALIDATOR + "?url=" + encodeURIComponent("https://example.com/" + "a".repeat(400)))).$("#vurl")!.value.length, 300);
});

test("AD9: the address of a check counts on only from a number as the form writes it", async () => {
  for (const given of ["2e1", "0x10", "+2", " 2", "2 ", "02", "2.0", "0b11"]) {
    assert.equal((await visit(PARITY + "?check=" + encodeURIComponent(given))).$("#mpc-form")!.getAttribute("action"), step(1), given);
  }
  assert.equal((await visit(PARITY + "?check=20")).$("#mpc-form")!.getAttribute("action"), step(21));
});

test("AD9: the notice that no result is stored at an address does not look like an error", async () => {
  const look = (p: Page) => [p.$("#tool-notice")!.className, p.$("#tool-notice-why")!.className, p.active];
  const empty = await visit(step(3));
  assert.deepEqual(look(empty), ["tnote plain", "", "tool-notice"], "it is still what the browser goes to first");
  assert.ok(empty.html.includes(".tnote.plain{border-color:#5A6B68;}"));
  assert.deepEqual(look(await refused(PLAIN)), ["tnote", "verr", "tool-notice"], "a refusal does");
});

test("N02: when the filter hides the post that has the focus and the menu is open, the topmost post in view that it leaves keeps its place", async () => {
  for (const address of ["/blog?kind=Build+notes", "/blog?kind=Research", "/blog?q=markdown"]) {
    const wanted = new URL(address, "https://turva.dev").searchParams;
    const left = (e: El) => e.getAttribute("data-kind") === (wanted.get("kind") ?? e.getAttribute("data-kind")) && e.getAttribute("data-search")!.includes(wanted.get("q") ?? "");
    let next = null as El | null;
    let before = NaN;
    const p = await visit(address, { parsed: (q) => {
      const posts = q.$$("#all-posts .post");
      const at = posts.findIndex((e, i) => i > 2 && !left(e) && i + 1 < posts.length && left(posts[i + 1]));
      next = posts[at + 1];
      q.click(MENU + " > summary");
      q.scroll(posts[at]);
      posts[at].querySelector("a")!.focus();
      before = next.getBoundingClientRect().top;
    } });
    assert.ok(before > 0 && before < 800, address + ": the next post is in the window");
    assert.deepEqual([next!.shown, next!.getBoundingClientRect().top, p.$(MENU)!.open], [true, before, true], address);
  }
});

test("N03: a line that the top edge of the window cuts stays when a note goes in right below it", async () => {
  const places = [
    [PARITY, "#mpc-url", PLAIN.url, "https://turva.dev/guides", "#result", "#mpc-stale"],
    [PARITY, "#mpc-url", PLAIN.url, "https://turva.dev/guides", "#mpc-json-for", "#mpc-stale-json"],
    [VALIDATOR, "#vurl", "turva.dev", "example.com", "#result", "#vurl-stale"]
  ];
  for (const [path, field, typed, next, line, note] of places) for (const past of [0, 5, LINE - 5]) {
    const form = await visit(path);
    form.fill(field, typed);
    // While half of the line is in the window, that line is what is read. With less of it, the text below it is.
    const half = past <= LINE / 2;
    const under = (q: Page) => { const all = q.$$(".answer *").filter((e) => e.shown && e.tagName === "P" && "#" + e.id !== note); const top = q.$(line)!.getBoundingClientRect().top; return all.find((e) => e.getBoundingClientRect().top > top)!; };
    const read = (q: Page) => (half ? q.$(line)! : under(q)).getBoundingClientRect().top;
    let before = NaN;
    // The result's heading is the place that the address names, and the style sheet keeps 1rem free above it. /nav.js takes a window that
    // stands there, with that space, to be held by the browser, so the model has to know the space (Tek-1094).
    assert.ok(form.html.includes(".sec>h2,.sec>h3{scroll-margin-top:1rem;}"), path + ": the free space above the heading");
    const p = (await form.press(SEND, { margins: { ".sec>h2": 16 }, parsed: (q) => { q.fill(field, next); q.scroll(line, past); before = read(q); } }))!;
    const name = `${path}, ${line}, the edge ${past} px below its top`;
    assert.ok(p.text(note)!.includes("before your edits"), name + ": the note is on the page");
    assert.equal(before, (half ? 0 : LINE) - past, name);
    assert.equal(read(p), before, name);
  }
});

test("N04: a visitor who goes on with Tab right after a link to a place on the page keeps the focus", async () => {
  for (const [path, link] of [["/", "a.skip"], ["/services", "a.skip"], ["/guides/llms-txt", "a.skip"], ["/guides/llms-txt", "nav.toc a"]]) {
    const p = await visit(path);
    p.click(link);
    const place = p.location.hash;
    // The script waits for two frames before it gives the focus to a heading. This comes before them.
    const next = p.$$("main a")[1];
    next.focus();
    p.tick(100);
    const headings = p.$$("main h1, main h2, main h3").filter((e) => e.hasAttribute("tabindex"));
    assert.deepEqual([p.active, headings.length, p.location.hash], ["A", 0, place], path + " " + link);
  }
  // Without the Tab the heading at the place still gets it. By then the browser has taken the focus from the link and given it to the body,
  // which is not a place that the visitor has chosen. The link of /services used to stand here too. It leads to the heading of a fold, and
  // since 3.317.1 the button of the fold takes the focus there (AF1, codex-no-slop-2026-12-25-16.test.ts).
  for (const [path, link] of [["/guides/llms-txt", "nav.toc a"], ["/guides/agent-authentication", "nav.toc a"]]) {
    const calm = await visit(path);
    calm.click(link);
    calm.tick(0);
    assert.equal(calm.active, "BODY", path);
    calm.tick(100);
    const headings = calm.$$("main h1, main h2, main h3").filter((e) => e.hasAttribute("tabindex"));
    assert.deepEqual([headings.length, calm.$(calm.location.hash)!.contains(headings[0]), calm.active], [1, true, headings[0]?.id || headings[0]?.tagName], path);
  }
  // A step in the history leaves the focus on the link that has it. The visitor has not moved it since, so the heading gets it here too.
  const step = await visit("/guides/llms-txt");
  step.$("main p a[href]")!.focus();
  step.step(step.$("nav.toc a")!.getAttribute("href")!);
  step.tick(100);
  assert.equal("#" + step.active, step.location.hash);
});

test("AD6: a menu that Escape closes lies over the page the next time, also when it is opened again at once", async () => {
  const state = (p: Page) => [p.$(MENU)!.open, p.$(MENU)!.className.split(" ").includes("nv-js")];
  const p = await visit("/services", { parsed: (q) => q.click(MENU + " > summary") });
  assert.deepEqual(state(p), [true, false], "it was opened before the script, so it is in the page flow");
  p.atOnce(() => { p.key("Escape"); p.click(MENU + " > summary"); });
  assert.deepEqual(state(p), [true, true]);
  p.click("main h1");
  assert.deepEqual(state(p), [false, true], "a press beside it closes it");
});

test("AD5: the room that a text leaves behind is the room of the text and not a height in pixels", async () => {
  const fixed = (p: Page) => p.$$("*").filter((e) => e.style.minHeight || e.style.height).length;
  for (const [path, field, wrong, right] of [[PARITY, "#mpc-url", "https://localhost/", PLAIN.url], [VALIDATOR, "#vurl", "not a domain", "turva.dev"]]) {
    const form = path === PARITY ? await filled({ url: wrong }) : await visit(path);
    if (path === VALIDATOR) form.fill(field, wrong);
    let room = NaN;
    const p = (await form.press(SEND, { parsed: (q) => { room = q.$(field + "-err")!.getBoundingClientRect().height; q.fill(field, right); } }))!;
    assert.ok(room > 0, path + ": the page opens with the error");
    assert.deepEqual([p.text(field + "-err"), p.$(field + "-err")!.getBoundingClientRect().height, fixed(p)], ["", room, 0], path);
    assert.ok(!p.describedBy(p.$(field)!).includes(p.$(field + "-err")!.textContent), path + ": the field is no longer described by it");
  }
  const kept = await refused(PLAIN);
  assert.equal(kept.describedBy(kept.$("#tool-notice")!), "Your entries are back in the form below.");
  kept.fill("#mpc-url", "https://turva.dev/guides");
  assert.deepEqual([kept.text("#mpc-kept"), kept.describedBy(kept.$("#tool-notice")!), fixed(kept)], ["", "", 0], "the line goes and the notice is no longer described by it");
  assert.equal((await kept.press(CHECK, { env: OPEN }))!.status, 200, "the form works on");
});

test("AD8: a press that finds an entry missing says so at its field, and the whole sentence comes into the window with the field", async () => {
  const dropped = 'a[title="@"]';
  for (const [entry, name, says] of [
    [{ url: PLAIN.url, sel: dropped }, "selector", "The CSS selector was not kept."],
    [{ url: PLAIN.url, md: PLAIN.md + "#top", sel: dropped }, "markdownUrl", "The Markdown URL was not kept."],
    [{ url: PLAIN.url + "?a=1", sel: dropped }, "url", "Enter the Page URL first."]
  ] as const) for (const [rows, height] of [[1, 200], [4, 140], [4, 60]]) {
    const field = "#mpc-" + name, note = field + "-err", label = `${field}, ${rows} rows, ${height} px`;
    const p = await refused(entry, { height, rows: { [note]: rows } });
    // The field is on the last line of the window, where the sentence has no room left.
    p.scroll(field, LINE - height);
    assert.equal(await p.press(CHECK), null, label + ": the press is stopped");
    const whole = (target: string) => { const box = p.$(target)!.getBoundingClientRect(); return box.height > 0 && box.top >= 0 && box.bottom <= height; };
    assert.deepEqual([p.active, whole(field), whole(note)], [field.slice(1), true, height > 60], label);
    // The window moves no further than the sentence needs. Where both do not fit, the field is what the visitor sees, with its focus ring
    // of four pixels.
    if (height > 60) assert.equal(p.$(note)!.getBoundingClientRect().bottom, height, label);
    else assert.equal(p.$(field)!.getBoundingClientRect().top, 4, label);
    assert.ok(p.text(note)!.startsWith(says), label);
  }
  // The Page URL is asked for as often as a press finds it empty. The sentence is written once, below the button beside the field, and it goes
  // when the visitor types. The field is not one of the options, so options that the visitor has closed stay closed until one of them is asked for.
  const p = await refused({ url: PLAIN.url + "?a=1", sel: dropped });
  const options = p.$("#mpc-form details.popts")!;
  p.click("#mpc-form details.popts > summary");
  for (let press = 0; press < 2; press++) {
    assert.equal(await p.press(CHECK), null);
    assert.deepEqual([p.$$(CHECK + " + #mpc-url-err").length, p.$("#mpc-url")!.getAttribute("aria-describedby"), p.$("#mpc-url")!.getAttribute("aria-invalid"), options.open], [1, "mpc-url-hint", "true", false]); // SR15: the press leaves the description as it is.
  }
  p.fill("#mpc-url", PLAIN.url);
  assert.deepEqual([p.text("#mpc-url-err"), p.$("#mpc-url")!.getAttribute("aria-describedby"), p.$("#mpc-url")!.getAttribute("aria-invalid")], [null, "mpc-url-hint", null]);
  assert.equal(await p.press(CHECK), null);
  assert.deepEqual([p.active, options.open], ["mpc-selector", true]);
});

test("AD15: the image description of a page is the text of its share card", async () => {
  const cards = JSON.parse(readFileSync(new URL("../../tools/og-cards.json", import.meta.url), "utf8")) as Record<string, Record<string, string>>;
  const get = async (path: string, env: object = OPEN) => (await (worker as any).fetch(new Request("https://turva.dev" + path, { headers: { accept: "text/html" } }), env, { waitUntil() {}, passThroughOnException() {} })).text() as Promise<string>;
  const plain = (s: string) => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
  const described = (html: string) => ['property="og:image:alt"', 'name="twitter:image:alt"'].map((tag) => plain((new RegExp(`<meta ${tag} content="([^"]*)"`).exec(html) || [])[1] || ""));
  const paths = [...(await get("/sitemap.xml")).matchAll(/<loc>https:\/\/turva\.dev([^<]*)<\/loc>/g)].map((m) => m[1] || "/");
  const used = new Set<string>();
  for (const path of paths) {
    const html = await get(path);
    const file = (/<meta property="og:image" content="https:\/\/turva\.dev\/([^"]+)"/.exec(html) || [])[1];
    // The authentication document has no HTML page of its own and so no card.
    if (path === "/auth.md") { assert.equal(file, undefined); continue; }
    used.add(file);
    const card = cards[file];
    const end = (s: string) => (/[.?!]$/.test(s) ? s : s + ".");
    // The headline of the home page has its green words in the middle, so there the white part already is the whole of it.
    const text = path === "/" ? `turva.dev: ${end(card.kicker)} ${end(card.white)} ${card.subhead}`
      : `turva.dev ${card.kicker.toLowerCase()} card: ${end([card.white, card.green].filter(Boolean).join(" "))} ${card.subhead}`;
    assert.deepEqual(described(html), [text, text], path);
  }
  assert.ok(used.size > 90, `${used.size} cards`);
  // A brief is not in the sitemap. It shows the card of the home page.
  const brief = await get("/brief/testbrief-kortti-14", { BRIEFIT: { get: async () => ({ md: "# Brief\n\nHello.", json: { a: 1 }, otsikko: "t", kieli: "fi" }) } });
  assert.ok(brief.includes('content="https://turva.dev/og.jpg"'), "the brief page has the card");
  assert.deepEqual(described(brief), described(await get("/")), "the brief page");
});

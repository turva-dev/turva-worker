import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "../src/worker.ts";
import { LINE, OPEN, visit, type El, type Page } from "../test-support/browser.ts";
import { PARITY, PLAIN, refused } from "../test-support/parity-form.ts";

// Codex round 15 (O01 and O02) and the Antigravity run of 2026-12-24 (AE1, AE2, AE6 and AE7; its other findings are about texts), both on
// 3.316.8, with what further trials found beside them. In which order a browser gives the focus, sends popstate and goes to the place in the
// address was measured in Chromium, Firefox and WebKit against the Worker in workerd. Every test here fails on 3.316.8.

const VALIDATOR = "/llms-txt-validator";
const GUIDE = "/guides/llms-txt";
const MENU = "details.nv-mobile";
const SEND = "form button[type=submit]";
const CONTENTS = "nav.toc a";
const char = (code: number) => String.fromCharCode(code);
const top = (e: El) => e.getBoundingClientRect().top;
/** One of the elements of a page, by what a visitor sees of it. */
const named = (e: El) => `${e.tagName} "${e.textContent.replace(/\s+/g, " ").trim().slice(0, 40)}"`;
const same = (now: El, wanted: El, message: string) => assert.ok(now === wanted, `${message} is on ${named(now)} and not on ${named(wanted)}`);
const checked = (typed: string) => visit(VALIDATOR + "?url=" + encodeURIComponent(typed));

/** Every page of the sitemap that has an HTML page, and an answer of each tool. */
async function pages(): Promise<[string, string][]> {
  const get = async (path: string, init: RequestInit = {}) => (await (worker as any).fetch(new Request("https://turva.dev" + path, { ...init, headers: { accept: "text/html", ...(init.headers as Record<string, string>) } }), OPEN, { waitUntil() {}, passThroughOnException() {} })).text() as Promise<string>;
  const paths = [...(await get("/sitemap.xml")).matchAll(/<loc>https:\/\/turva\.dev([^<]*)<\/loc>/g)].map((m) => m[1] || "/");
  const sent = { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "url=" + encodeURIComponent(PLAIN.url) };
  const all = await Promise.all([...paths.filter((p) => p !== "/auth.md"), VALIDATOR + "?url=turva.dev"].map(async (p) => [p, await get(p)] as [string, string]));
  return [...all, [PARITY + ", checked", await get(PARITY, sent)]];
}

/** The rules of a page: the at-rules around each, its selectors and its declarations. */
function rules(html: string): { media: string; selectors: string[]; body: string }[] {
  const out: { media: string; selectors: string[]; body: string }[] = [];
  const read = (css: string, media: string) => {
    for (let from = 0, open = css.indexOf("{"); open >= 0; open = css.indexOf("{", from)) {
      let end = open + 1;
      for (let depth = 1; depth && end < css.length; end++) depth += css[end] === "{" ? 1 : css[end] === "}" ? -1 : 0;
      const head = css.slice(from, open).trim(), body = css.slice(open + 1, end - 1);
      if (head.startsWith("@")) read(body, media + head + " ");
      else out.push({ media, selectors: head.split(",").map((s) => s.trim()), body });
      from = end;
    }
  };
  for (const style of html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)) read(style[1], "");
  return out;
}

test("O02: a visitor who has gone on from a place on the page before the page script arrives is not taken back to it", async () => {
  // A link has led to its place, and the next key gave the focus to another link.
  for (const [path, link] of [["/", "a.skip"], ["/services", "a.skip"], ["/services", 'main a[href^="/services#"]'], [GUIDE, "a.skip"], [GUIDE, CONTENTS]]) {
    let next = null as El | null, before = NaN;
    const p = await visit(path, { parsed: (q) => {
      q.click(link);
      next = q.$$("main p a[href], main li a[href]").find((e) => e.shown && top(e) >= 0)!;
      next.focus();
      before = top(next);
    } });
    same(p.focused, next!, `${path}, ${link}: the focus`);
    assert.equal(top(next!), before, `${path}, ${link}: the window`);
    assert.ok(p.$(p.location.hash)?.shown, `${path}, ${link}: the place has its id again`);
  }
  // A link has led to its place, and the visitor has scrolled up from it. The place is below the top edge then, and only the link tells that
  // the page has been used.
  const up = await visit(GUIDE, { parsed: (q) => { q.click(CONTENTS); q.tick(100); q.scroll("h1"); } });
  assert.deepEqual([top(up.$("h1")!), up.active], [0, "BODY"], "the visitor has scrolled up");
  // The page was opened at a place.
  const headings = (await visit(GUIDE)).$$("main h2[id], main section[id]").map((e) => "#" + e.id);
  const [at, on] = [headings[1], headings[3]];
  const read = await visit(GUIDE + at, { parsed: (q) => q.scroll(on) });
  assert.deepEqual([read.at, !!read.$(at)], [on.slice(1), true], "the reader has scrolled on");
  const menu = await visit(GUIDE + at, { parsed: (q) => q.click(MENU + " > summary") });
  assert.deepEqual([menu.focused.tagName, menu.at, menu.$(MENU)!.open, !!menu.$(at)], ["SUMMARY", "", true, true], "the menu is open");
  // Safari does not give the focus to what is pressed.
  const pressed = await visit(GUIDE + at, { parsed: (q) => { q.$(MENU)!.open = true; } });
  assert.deepEqual([pressed.active, pressed.at, pressed.$(MENU)!.open], ["BODY", "", true], "the menu is open, and the page has the focus");
  // A word is half typed, on a page opened at another place and on one opened at the field itself.
  for (const place of ["#limits", "#mpc-url"]) {
    let before = NaN;
    const typing = await visit(PARITY + place, { parsed: (q) => { q.$("#mpc-url")!.focus(); q.type("https://turva.d"); before = top(q.$("#mpc-url")!); } });
    typing.type("ev/tools");
    assert.deepEqual([typing.$("#mpc-url")!.value, typing.lost, top(typing.$("#mpc-url")!)], [PLAIN.url, "", before], place);
  }
  // A visitor who has not gone on is taken to the place, as a browser does without the script, and also one who is a line below its start.
  const calm = await visit(GUIDE + at);
  assert.deepEqual([calm.at, calm.active, !!calm.$(at)], [at.slice(1), "BODY", true]);
  assert.equal(top((await visit(GUIDE + at, { parsed: (q) => q.scroll(at, LINE) })).$(at)!), 0);
  // Before the script nothing gives the main part the focus. The body has it, and the browser goes on from the main part at the next Tab
  // all the same (round 39 K1, measured in Chromium, Firefox and WebKit).
  const skipped = await visit(GUIDE, { parsed: (q) => q.click("a.skip") });
  assert.deepEqual([skipped.active, skipped.location.hash, !!skipped.$("#main")], ["BODY", "#main", true], "the link to the main part");
});

test("O02: no style that gives a place its room hangs on the id of the place", async () => {
  // The place in the address is without its id for a moment when the visitor has gone on, and it must not change its height then.
  const all = await pages();
  assert.ok(all.length > 90, `${all.length} pages`);
  const led = new Set(all.flatMap(([, html]) => [...html.matchAll(/ (?:href|action)="[^"#]*#([^"]+)"/g)].map((m) => m[1])));
  assert.ok(led.has("result") && led.has("main") && led.size > 200, `${led.size} places`);
  for (const [path, html] of all) for (const { selectors, body } of rules(html)) {
    const named = selectors.filter((s) => [...s.matchAll(/#([\w-]+)/g)].some((m) => led.has(m[1])));
    if (named.length) assert.match(body, /^outline(-offset)?:[^;]+(;outline(-offset)?:[^;]+)*;?$/, `${path}: ${named.join(",")}`);
  }
});

test("AE1: a visitor who goes on with Tab right after a step back keeps the focus", async () => {
  for (const focus of ["after", "before", "never"] as const) {
    const open = async (links: string[]) => { const p = await visit(GUIDE); for (const link of links) { p.click(link); p.tick(100); } return p; };
    const quick = await open([CONTENTS]);
    quick.back(focus);
    // The script waits for two frames before it gives the focus back. This comes before them.
    const next = quick.$$(CONTENTS)[2];
    next.focus();
    quick.tick(100);
    same(quick.focused, next, focus + ", a quick Tab: the focus");
    // Without the Tab the link gets it, and also when the entry names the main part, which can have the focus itself. Two browsers give
    // it that, one before the event and one after it, and that is not a choice of the visitor.
    for (const before of [[], ["a.skip"]]) {
      const calm = await open([...before, CONTENTS]);
      calm.back(focus);
      calm.tick(100);
      same(calm.focused, calm.$(CONTENTS)!, `${focus}, ${before.length} links before, no Tab: the focus`);
    }
    // Of two quick steps the last one counts.
    const twice = await open([CONTENTS, "nav.toc li:nth-of-type(3) a"]);
    twice.back(focus);
    twice.back(focus);
    twice.tick(100);
    same(twice.focused, twice.$(CONTENTS)!, focus + ", two steps: the focus");
  }
});

test("O01: a line that the top edge of the window cuts at its half stays, with a fraction of a pixel to either side", async () => {
  const places = [
    [PARITY, "#mpc-url", PLAIN.url, "https://turva.dev/guides", "#result", "#mpc-stale"],
    [PARITY, "#mpc-url", PLAIN.url, "https://turva.dev/guides", "#mpc-json-for", "#mpc-stale-json"],
    [VALIDATOR, "#vurl", "turva.dev", "example.com", "#result", "#vurl-stale"]
  ];
  for (const [path, field, typed, next, line, note] of places) for (const past of [-0.6, LINE / 2 - 0.4, LINE / 2 + 0.4, LINE / 2 + 0.9]) {
    const form = await visit(path);
    form.fill(field, typed);
    let before = NaN;
    // The result's heading is the place that the address names, and the style sheet keeps 1rem free above it. /nav.js takes a window that
    // stands there, with that space, to be held by the browser, so the model has to know the space (Tek-1094).
    assert.ok(form.html.includes(".sec>h2,.sec>h3{scroll-margin-top:1rem;}"), path + ": the free space above the heading");
    const p = (await form.press(SEND, { margins: { ".sec>h2": 16 }, parsed: (q) => { q.fill(field, next); q.scroll(line, past); before = top(q.$(line)!); } }))!;
    const name = `${path}, ${line}, the edge ${past} px below its top`;
    assert.ok(p.text(note)!.includes("before your edits"), name + ": the note is on the page");
    assert.ok(Math.abs(top(p.$(line)!) - before) < 1, `${name}: it went from ${before} to ${top(p.$(line)!)}`);
  }
  // The options open downwards. Their own top is what stays when it is a fraction above the edge, and not the text below them.
  let before = NaN;
  const p = await refused({ url: PLAIN.url, sel: "main" }, { parsed: (q) => { q.scroll("#mpc-form details.popts", 0.6); before = top(q.$("#mpc-form details.popts")!); } });
  assert.equal(p.$("#mpc-form details.popts")!.open, true);
  assert.ok(Math.abs(top(p.$("#mpc-form details.popts")!) - before) < 1, `it went from ${before} to ${top(p.$("#mpc-form details.popts")!)}`);
});

test("AE2: at twice the text size the room beside the text of a button does not grow in a narrow window", async () => {
  const px = (value: string, width: number, root: number): number => {
    const least = /^min\((.+),(.+)\)$/.exec(value);
    if (least) return Math.min(px(least[1], width, root), px(least[2], width, root));
    const [, n, unit] = /^([\d.]+)(rem|vw|px)?$/.exec(value)!;
    return Math.round(+n * (unit === "rem" ? root : unit === "vw" ? width / 100 : 1) * 1000) / 1000;
  };
  const paddings = new Set<string>();
  for (const [, html] of await pages()) for (const { selectors, body } of rules(html)) {
    const padding = /(?:^|;)padding:([^;]+)/.exec(body);
    if (padding && selectors.some((s) => /(^|\s)\.(btn|btn-ghost|cta-btn|next)$/.test(s))) paddings.add(padding[1]);
  }
  assert.ok(paddings.size >= 4, [...paddings].join(" | "));
  for (const padding of paddings) {
    const side = padding.split(" ")[1];
    const rem = /[\d.]+rem/.exec(side)![0];
    assert.equal(px(side, 320, 32), px(side, 320, 16), padding + ": twice the text size");
    for (const width of [320, 390, 768, 1280]) assert.equal(px(side, width, 16), px(rem, width, 16), `${padding}: the ordinary size at ${width} px is as it was`);
    assert.equal(px(side, 1280, 32), px(rem, 1280, 32), padding + ": in a wide window it grows with the text");
  }
});

test("AE6: the validator gives back what the visitor can use of an address with an @, and speaks of the field only when there is something in it", async (t) => {
  const network = globalThis.fetch;
  globalThis.fetch = (async () => new Response("no such file", { status: 404 })) as typeof fetch;
  t.after(() => { globalThis.fetch = network; });
  const left = "The form has left them out, so check the field";
  // The answer names the host it checked, and the field names it too.
  for (const [typed, host] of [["https://turva.dev/@erik", "turva.dev"], ["https://example.com/@erik/1?tab=posts#top", "example.com"], ["example.com/@erik", "example.com"], ["example.com/library@1.2.3/index.js", "example.com"], ["//example.com/?from=erik@turva.dev", "example.com"]]) {
    const p = await checked(typed);
    assert.deepEqual([p.$("#vurl")!.value, p.text("#vurl-err"), p.text(".answer")!.includes(`https://${host}/llms.txt`)], [host, null, true], typed);
  }
  // Without a slash right after the host, what stands before the @ can be a user name or a password. The parser reads a user name with a dot
  // in it as the host when a ? or a # follows it, also with a slash further on, and an empty port hides a password that starts with a slash.
  // A word without a dot is no public host, so it does not come back either.
  for (const typed of ["erik.example?@turva.dev", "//erik.example?x@turva.dev", "erik.example#@turva.dev", "erik.example?x/y@turva.dev", "erik.example#x/y@turva.dev", "erik.example:/secret/x@turva.dev", "https://turva.dev" + char(92) + "erik:secret@example.com", "secret/@turva.dev"]) {
    assert.equal((await checked(typed)).$("#vurl")!.value, "", typed);
  }
  // A refused address with a user name in it does not come back, so there is no field to check.
  for (const typed of ["https://erik:secret@" + char(0x200b), "erik" + char(0x200b) + ":secret@localhost"]) {
    const p = await checked(typed);
    assert.deepEqual([p.$("#vurl")!.value, p.html.includes("secret"), p.text("#vurl-err")!.includes(left)], ["", false, false], JSON.stringify(typed));
  }
  // What the form has given back is spoken of, and so is an entry that had nothing else than such characters.
  for (const [typed, shown] of [["loc" + char(0x200b) + "alhost", "localhost"], [char(0x200b) + char(0x200b), ""]]) {
    const p = await checked(typed);
    assert.deepEqual([p.$("#vurl")!.value, p.text("#vurl-err")!.includes(left)], [shown, true], JSON.stringify(typed));
  }
});

test("AE7: only a port is called a port, and an address that was refused for one does not come back without it", async () => {
  const says = async (typed: string) => { const p = await checked(typed); return [p.text("#vurl-err")!.startsWith("That address names a port."), p.$("#vurl")!.value]; };
  for (const typed of ["about:blank", "https:localhost", "javascript:alert", "data:text/plain", "mailto:erik", "foo:bar", "hello world:8080", "a".repeat(254) + ":8080"]) {
    assert.deepEqual(await says(typed), [false, typed], typed.slice(0, 40));
  }
  for (const typed of ["turva.dev:8443", "https://turva.dev:8443/docs", "https://turva.dev:invalid/", "turva.dev:https", "localhost:3000", "http://localhost:x"]) {
    assert.deepEqual(await says(typed), [true, typed], typed);
  }
  // The field shows 300 characters. When what the address was refused for comes after them, the rest names a domain that nobody asked for.
  for (const end of [":8443", ".invalid", "x"]) assert.deepEqual(await says("https://turva.dev" + " ".repeat(300) + end), [false, ""], end);
});

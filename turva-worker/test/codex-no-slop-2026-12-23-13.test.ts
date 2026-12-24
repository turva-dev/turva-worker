import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "../src/worker.ts";
import { LIMITED, OPEN, visit, type Page, type Visit } from "../test-support/browser.ts";
import { CHECK, PARITY, PLAIN, filled, refused } from "../test-support/parity-form.ts";

// Codex round 13 and the second Antigravity run on 3.316.3, both of 2026-12-23, with what our own search found beside them. How far a
// late script moved the page, and what a step in the history does, was measured in Chromium, Firefox and WebKit against the Worker in
// workerd. The tests keep what the page does, and the browser's own part is not in them.

const VALIDATOR = "/llms-txt-validator";
const SEND = "form button[type=submit]";
const MENU = "details.nv-mobile";
const OPTIONS = "#mpc-form details.popts > summary";
const char = (code: number) => String.fromCharCode(code);
const get = (path: string, init: RequestInit = {}) => worker.fetch(new Request("https://turva.dev" + path, init), OPEN);

test("M01: a menu that was opened before its script stays in the page flow until it is closed", async () => {
  const openMenu = (q: Page) => q.click(MENU + " > summary");
  const state = (p: Page) => [p.$(MENU)!.open, p.$(MENU)!.className.split(" ").includes("nv-js")];
  // In the page flow the menu covers nothing, so what closes a list that lies over the page leaves this one open.
  const ways: Array<[string, (p: Page) => void]> = [
    ["a press beside it", (p) => p.click("main h1")],
    ["the focus that goes on to the page", (p) => { p.$(MENU + " a")!.focus(); p.$("main a")!.focus(); }],
    ["the way back from another page", (p) => p.awayAndBack()]
  ];
  for (const [what, act] of ways) {
    const early = await visit("/services", { parsed: openMenu });
    assert.deepEqual(state(early), [true, false], "the script does not take the list out of the page flow");
    act(early);
    assert.deepEqual(state(early), [true, false], what + " leaves it open");
    const late = await visit("/services");
    openMenu(late);
    assert.deepEqual(state(late), [true, true], "a menu that is opened after the script lies over the page");
    act(late);
    assert.deepEqual(state(late), [false, true], what + " closes that one");
  }
  for (const [what, close] of [["its button", openMenu], ["Escape", (p: Page) => p.key("Escape")]] as const) {
    const p = await visit("/services", { parsed: openMenu });
    close(p);
    assert.deepEqual([...state(p), p.active], [false, true, "SUMMARY"], what + " closes it");
    openMenu(p);
    p.click("main h1");
    assert.deepEqual(state(p), [false, true], "from then on it is a menu like any other");
  }
});

test("J01: the skip link leaves the focus on the main part, and a contents link still moves it to its heading", async () => {
  for (const path of ["/services", "/guides/llms-txt", "/blog"]) {
    const p = await visit(path);
    p.click("a.skip");
    p.tick(100);
    assert.deepEqual([p.active, p.location.hash], ["main", "#main"], path);
    assert.ok(!p.$("main h1")!.hasAttribute("tabindex"), path + ": the heading gets no focus ring");
  }
  const guide = await visit("/guides/llms-txt");
  guide.click("nav.toc a");
  guide.tick(100);
  assert.ok(guide.location.hash.length > 1);
  assert.equal("#" + guide.active, guide.location.hash);
});

test("M02: what the script gives back does not move the place where the visitor already is", async () => {
  // The script writes a line into the notice, opens the options and writes a note at each field whose entry was not kept.
  const entries = [PLAIN, { ...PLAIN, md: PLAIN.md + "?draft=1", sel: "main[title='a@b']" }, { url: PLAIN.url, strict: true }];
  const places: Array<[string, string, (q: Page) => void]> = [
    ["the visitor types in the first field", "#mpc-url", (q) => q.fill("#mpc-url", "https://turva.dev/guides")],
    ["the visitor types in the last field", "#mpc-selector", (q) => { q.click(OPTIONS); q.fill("#mpc-selector", "article"); }],
    ["the visitor is at the button", CHECK, (q) => q.scroll(CHECK)],
    ["the window begins where the notice ends", "#mpc-url", (q) => q.scroll("#tool-notice + *")],
    ["the visitor reads the options and is in no field", "#mpc-selector", (q) => { q.click(OPTIONS); q.scroll("#mpc-selector"); }],
    ["the visitor reads what is below the form, and the top edge of the window cuts the options", "#how-to-use-it", (q) => q.scroll(OPTIONS)],
    ["the visitor reads what is below the form", "#scope", (q) => q.scroll("#scope")]
  ];
  // Every line of the page counts as one here, so a window that shows the notice and the form together is a high one.
  const height = 1600;
  for (const entry of entries) for (const [what, target, go] of places) {
    let before = NaN;
    const top = (q: Page) => q.$(target)!.getBoundingClientRect().top;
    const p = await refused(entry, { height, parsed: (q) => { go(q); before = top(q); } });
    assert.ok(p.text("#mpc-kept"), what + ": the script has written its line");
    assert.ok(before >= 0 && before < height, what + ": the place is in the window");
    assert.equal(top(p), before, what + ", " + JSON.stringify(entry));
  }
  // A field that was left with the focus and is below the window is not the place where the visitor is.
  let first = NaN;
  const back = await refused(entries[1], { height: 100, parsed: (q) => { q.click(OPTIONS); q.click("#mpc-selector"); q.scroll("#mpc-url"); first = q.$("#mpc-url")!.getBoundingClientRect().top; } });
  assert.deepEqual([back.active, first], ["mpc-selector", 0]);
  assert.ok(back.$("#mpc-selector")!.getBoundingClientRect().top >= 100, "the field with the focus is below the window");
  assert.equal(back.$("#mpc-url")!.getBoundingClientRect().top, 0, "what the visitor sees stays");
  // A visitor who has done nothing yet stays at the top of the page, where the notice is.
  const calm = await refused(PLAIN);
  assert.deepEqual([calm.at, calm.active], ["", "tool-notice"]);
  // One who reads the end of the notice keeps it in the window. The line of the script goes below it.
  const reader = await refused(PLAIN, { parsed: (q) => q.scroll("#tool-notice p") });
  assert.ok(reader.text("#mpc-kept"), "the script has written its line");
  assert.equal(reader.$("#tool-notice p")!.getBoundingClientRect().top, 0, "the reason stays where it is read");
  // An error goes when its field was corrected before the script ran. The visitor is in a field below it by then, and that one stays.
  let below = NaN;
  const corrected = (await (await filled({ url: "https://localhost/" })).press(CHECK, { height: 400, parsed: (q) => {
    assert.ok(q.text("#mpc-url-err"), "the page opens with the error");
    q.click(OPTIONS);
    q.fill("#mpc-url", PLAIN.url);
    q.scroll("#mpc-url");
    q.click("#mpc-selector");
    below = q.$("#mpc-selector")!.getBoundingClientRect().top;
  } }))!;
  assert.deepEqual([corrected.text("#mpc-url-err"), corrected.active], ["", "mpc-selector"]);
  assert.ok(below > 0 && below < 400, "the field is in the window: " + below);
  assert.equal(corrected.$("#mpc-selector")!.getBoundingClientRect().top, below, "the field below the error stays in the window");
});

test("M02: the press that asks for an entry again brings its field into the window", async () => {
  const height = 200;
  const p = await refused({ ...PLAIN, sel: "main[title='a@b']" }, { height });
  const place = () => p.$("#mpc-selector")!.getBoundingClientRect();
  assert.ok(place().top >= height, "the field is below the window before the press");
  assert.equal(await p.press(CHECK), null, "nothing is sent");
  assert.equal(p.active, "mpc-selector");
  assert.ok(place().top >= 0 && place().bottom <= height, "the field is in the window: " + JSON.stringify(place()));
});

test("M02: the line about the entries leaves its room behind", async () => {
  for (const [what, act] of [["the first edit", (p: Page) => p.type("a")], ["the example button", (p: Page) => p.click("#mpc-example")]] as const) {
    const p = await refused(PLAIN, { parsed: (q) => q.click("#mpc-url") });
    assert.equal(p.text("#mpc-kept"), "Your entries are back in the form below.");
    const before = p.$("#mpc-url")!.getBoundingClientRect().top;
    const height = p.$("#mpc-kept")!.getBoundingClientRect().height;
    act(p);
    assert.equal(p.text("#mpc-kept"), "", what + " ends it");
    assert.deepEqual([height > 0, p.$("#mpc-kept")!.getBoundingClientRect().height], [true, height], what + " leaves all of its room");
    assert.equal(p.$("#mpc-url")!.getBoundingClientRect().top, before, what + " leaves the field at its place");
    // The space above the line belongs to its room. It is for a line that holds a text, and the text stays in it.
    assert.ok(p.html.includes(".tnote .fine:not(:empty){margin-top:"));
  }
  // A tab that stored nothing has nothing to give back, so there is no line, and the first edit makes no room for one.
  const bare = await visit(PARITY + "#result", { env: LIMITED, init: { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ url: PLAIN.url }).toString() } });
  bare.click("#mpc-url");
  bare.type("a");
  assert.deepEqual([bare.text("#mpc-kept"), bare.$("#mpc-kept")!.style], ["", {}]);
});

test("M02: a control that waits for its script has its room from the start, so nothing on the page moves when the script shows it", async () => {
  const send = (body: Record<string, string>) => (next: Visit) => visit(step(1), { ...next, init: { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(body).toString() } });
  const pages: Array<[string, (next: Visit) => Promise<Page>, string]> = [
    ["the list of articles", (next) => visit("/blog", next), "#bfilter"],
    ["the empty form", (next) => visit(PARITY, next), "#mpc-example"],
    ["a finished check", send({ url: PLAIN.url }), "#mpc-copy,#mpc-save"],
    ["an error at a field", send({ url: "https://localhost/" }), "#mpc-example"]
  ];
  // Places in the document, because the window goes to a result.
  const places = (q: Page) => q.$$("main h2, main h3, main details, footer").map((e) => e.getBoundingClientRect().top - q.$("header")!.getBoundingClientRect().top);
  for (const [what, open, controls] of pages) {
    const seen: number[][] = [];
    const p = await open({ parsed: (q) => { assert.ok(q.$$(controls).every((e) => !e.shown), what); seen.push(places(q)); } });
    assert.ok(p.$$(controls).length > 0 && p.$$(controls).every((e) => e.shown), what + ": the script shows " + controls);
    assert.deepEqual(places(p), seen[0], what);
  }
  // The line around the two buttons of a finished check is not shown while both are hidden, unless a script is on its way.
  assert.ok((await visit(PARITY)).html.includes("#result p.fine:has(>#mpc-copy[hidden]):has(>#mpc-save[hidden]){display:block;}}"));
});

test("our own finding: an error that goes when the script arrives leaves its room, so nothing below it moves", async () => {
  // In a narrow window the styles place the button below the error too. It comes before the error in the page, so the text after the form
  // is the measure here.
  for (const [path, field, wrong, right] of [[PARITY, "#mpc-url", "https://localhost/", PLAIN.url], [VALIDATOR, "#vurl", "not a domain", "turva.dev"]] as const) {
    const top = (q: Page) => q.$("main h2")!.getBoundingClientRect().top;
    const form = await visit(path);
    form.fill(field, wrong);
    let below = NaN;
    let room = NaN;
    const p = (await form.press(SEND, { parsed: (q) => {
      room = q.$(field + "-err")!.getBoundingClientRect().height;
      q.fill(field, right);
      below = top(q);
    } }))!;
    assert.ok(room > 0, path + ": the page opens with the error");
    assert.deepEqual([p.text(field + "-err"), p.$(field + "-err")!.getBoundingClientRect().height, top(p)], ["", room, below], path);
    assert.deepEqual([p.$(field)!.getAttribute("aria-invalid"), p.dangling()], [null, []], path);
    // The next key is the visitor's own. The room goes then, as it does at the first key in any refused field.
    p.type("/");
    assert.equal(p.text(field + "-err"), null, path);
    assert.equal(top(p), below - room, path);
  }
});

test("our own finding: the note that a result is for an earlier entry does not move a visitor who reads on below it", async () => {
  for (const [path, field, typed, next, note] of [[PARITY, "#mpc-url", PLAIN.url, "https://turva.dev/guides", "#mpc-stale"], [VALIDATOR, "#vurl", "turva.dev", "example.com", "#vurl-stale"]] as const) {
    // The first line of the answer that comes after the heading, one in the middle of it, its last one, and the text after it.
    const places: Array<[string, (q: Page) => ReturnType<Page["$$"]>[number]]> = [
      ["the line under the heading", (q) => q.$$("#result *").find((e) => e.shown && e.tagName === "P" && e.textContent.trim())!],
      ["the middle of the answer", (q) => { const all = q.$$("#result p, #result h3").filter((e) => e.shown && e.textContent.trim()); return all[Math.floor(all.length / 2)]; }],
      ["the end of the answer", (q) => q.$$("#result p, #result h3").filter((e) => e.shown && e.textContent.trim()).at(-1)!],
      ["the text after the answer", (q) => q.$$("main > section.sec:not(#result) h2")[1]]
    ];
    for (const [what, find] of places) {
      const form = await visit(path);
      form.fill(field, typed);
      let line = null as ReturnType<typeof find> | null;
      const p = (await form.press(SEND, { height: 200, parsed: (q) => { q.fill(field, next); line = find(q); q.scroll(line); } }))!;
      assert.ok(p.text(note)!.includes("before your edits"), path + ": the note is on the page");
      assert.equal(line!.getBoundingClientRect().top, 0, `${path}: ${what} stays`);
    }
    // At the form the heading of the answer stays, and the note comes under it.
    const form = await visit(path);
    form.fill(field, typed);
    let heading = NaN;
    const p = (await form.press(SEND, { parsed: (q) => { q.scroll(field); q.fill(field, next); heading = q.$("#result h2")!.getBoundingClientRect().top; } }))!;
    assert.deepEqual([p.$("#result h2")!.getBoundingClientRect().top, p.active], [heading, field.slice(1)], path);
  }
});

test("our own finding: the script changes no position in a closed menu, so the browser keeps the place of a reader when it arrives", async () => {
  // In the frame in which an element becomes absolute Firefox and WebKit do not follow the text that is read.
  for (const path of ["/", "/services", "/blog", "/guides/llms-txt", PARITY, VALIDATOR, "/no-such-page"]) {
    const rules = [...(await visit(path)).html.matchAll(/([^{}]*)\{([^{}]*)\}/g)].filter((r) => /\.nv-js(?!\))/.test(r[1]) && r[2].includes("position:"));
    assert.deepEqual(rules.map((r) => r[1]), [".turva-nav .nv-mobile:not([open]) .nv-list,.turva-nav .nv-mobile.nv-js .nv-list"], path);
  }
});

test("AC7: a visitor who reads the answer before the script runs is not taken back to its start", async () => {
  for (const [path, field, typed] of [[PARITY, "#mpc-url", PLAIN.url], [VALIDATOR, "#vurl", "turva.dev"]] as const) {
    const answer = async (next: Visit) => {
      const form = await visit(path);
      form.fill(field, typed);
      return (await form.press(SEND, next))!;
    };
    let place = "";
    const reader = await answer({ parsed: (q) => { const last = q.$$("#result p").at(-1)!; q.scroll(last); place = q.at; assert.ok(last.getBoundingClientRect().top === 0); } });
    assert.deepEqual([reader.at, reader.active], [place, "BODY"], path);
    assert.ok(reader.$("#result"), path + ": the answer has its id again once the page has loaded");
    // A few lines into the answer are enough.
    const near = await answer({ parsed: (q) => {
      const start = q.$("#result")!.getBoundingClientRect().top;
      q.scroll(q.$$("#result *").find((e) => e.shown && e.getBoundingClientRect().top - start >= 60)!);
      place = q.at;
      assert.ok(q.$("#result")!.getBoundingClientRect().top > -200);
    } });
    assert.deepEqual([near.at, near.active], [place, "BODY"], path + ", a few lines into the answer");
    // One who has not come to the answer yet is taken there, and so is one who has just seen it begin.
    for (const target of ["h1", "#result"]) {
      const p = await answer({ parsed: (q) => q.scroll(target) });
      assert.deepEqual([p.at, p.active], ["result", "result"], path + " from " + target);
    }
  }
});

const action = (p: Page) => p.$("#mpc-form")!.getAttribute("action");
const step = (n: number) => PARITY + "?check=" + n + "#result";

test("M03: the answers of one form have an address each, and a form that is opened anew takes its first number from the clock", async () => {
  const address = (q: Page) => q.location.pathname + q.location.search + q.location.hash;
  // A result, a refusal over the rate limit, another result, an error at a field, and the check after it.
  const checks = [[PLAIN.url, OPEN, "#result"], [PLAIN.url, LIMITED, "#tool-notice"], ["https://turva.dev/", OPEN, "#result"], ["https://localhost/", OPEN, "#mpc-url-err"], [PLAIN.url, OPEN, "#result"]] as const;
  const seen: string[] = [];
  // The form is opened anew for each round, at the address of the page or at the one of a result. With its script the first number comes
  // from the clock, and it is never the number of the page that the form is sent from. The clock gives the same number again after nine
  // seconds, so two forms can still meet at one by chance; the moments here are ones at which they do not. Without the script the number
  // goes on from that address, and only the answers that follow each other differ.
  const rounds = [
    [PARITY, 1, 1_800_000_000_000, false, 2], [PARITY, 1, 1_800_000_000_700, false, 702], [PARITY, 1, 1_800_000_008_999, false, 9001], [PARITY, 1, 1_800_000_009_300, false, 302],
    [step(77), 78, 1_800_000_001_400, false, 1402], [step(77), 78, 1_800_000_002_400, false, 2402], [step(3002), 3003, 1_800_000_003_000, false, 3003],
    [PARITY, 1, 1_800_000_000_700, true, 1], [step(77), 78, 1_800_000_000_700, true, 78]
  ] as const;
  const real = Date.now;
  try {
    for (const [path, served, now, noScripts, first] of rounds) {
      Date.now = () => now;
      let p = await visit(path, { noScripts });
      let n: number = first;
      assert.equal(action(p), step(served), "the page itself is the same for everyone");
      for (const [url, env, shows] of checks) {
        p.fill("#mpc-url", url);
        p = (await p.press(CHECK, { env }))!;
        assert.ok(p.text(shows), url + " is answered at " + shows);
        assert.deepEqual([address(p), action(p)], [step(n), step(n + 1)]);
        if (!noScripts) seen.push(address(p));
        n += 1;
      }
    }
  } finally {
    Date.now = real;
  }
  assert.deepEqual([seen.length, new Set(seen).size], [35, 35], "no two answers of these seven forms share an address");
  // Whatever the address says, the next number is a whole number from 1 to 9999.
  for (const [given, next] of [["1", 2], ["9998", 9999], ["9999", 1], ["0", 1], ["-4", 1], ["1.5", 1], ["", 1], ['2"><b>', 1], ["99999999999999999999", 1]] as const) {
    assert.equal(action(await visit(PARITY + "?check=" + encodeURIComponent(given))), step(next), given);
  }
  // An agent sends no form and gets the same report at every address.
  const report = async (path: string) => (await get(path, { method: "POST", headers: { accept: "application/json", "content-type": "application/json" }, body: JSON.stringify({ url: PLAIN.url }) })).text().then((s) => s.replace(/"generatedAt": "[^"]*"/, ""));
  assert.equal(await report(PARITY + "?check=7"), await report(PARITY));
});

test("M03: the address of a result that is opened without a check says that no result is stored there", async () => {
  const p = await visit(step(3));
  assert.equal(p.text("#tool-notice"), "No result is stored at this address. Enter the page address and press Check parity.");
  assert.equal(p.active, "tool-notice", "the sentence is read first");
  const about = (q: Page) => [q.status, q.res.headers.get("cache-control"), q.res.headers.get("x-robots-tag")];
  assert.deepEqual(about(p), [200, "no-store", "noindex"]);
  assert.deepEqual(p.dangling(), []);
  p.fill("#mpc-url", PLAIN.url);
  assert.equal((await p.press(CHECK))!.text("#result h2"), "Result: Pass", "the form there works");
  const plain = await visit(PARITY);
  assert.ok(!plain.$("#tool-notice") && !plain.html.includes("No result is stored"));
  assert.ok(about(plain)[1] !== "no-store" && about(plain)[2] === null, "the page itself is stored and indexed as before");
  // The Markdown of the page has no form and no result, so it is the same at both addresses.
  const twin = async (path: string) => (await get(path, { headers: { accept: "text/markdown" } })).text();
  assert.equal(await twin(PARITY + "?check=3"), await twin(PARITY));
});

test("F1: the validator's field names the domain that was checked, so the next press checks the same one", async (t) => {
  const asked: string[] = [];
  const network = globalThis.fetch;
  globalThis.fetch = (async (u: unknown) => { asked.push(new URL(u instanceof Request ? u.url : String(u)).host); return new Response("no such file", { status: 404 }); }) as typeof fetch;
  t.after(() => { globalThis.fetch = network; });
  // To the URL parser a Braille blank is a letter, and a joiner between Persian letters is a part of the name. Neither one shows.
  const persian = [0x646, 0x627, 0x645, 0x647, 0x200c, 0x627, 0x6cc].map(char).join("") + ".com";
  for (const typed of [char(0x2800) + "turva.dev", char(0x2800) + "example.com", persian, "https://" + persian + "/llms.txt"]) {
    asked.length = 0;
    const p = await visit(VALIDATOR + "?url=" + encodeURIComponent(typed));
    const first = [...new Set(asked)];
    assert.equal(first.length, 1, "one domain is asked: " + first.join(", "));
    asked.length = 0;
    assert.ok(p.$("#result")!.textContent.includes(first[0]), "the answer names " + first[0]);
    await p.press(SEND);
    assert.deepEqual([...new Set(asked)], first, encodeURIComponent(typed) + " came back as " + p.$("#vurl")!.value);
  }
  // What names the same domain without the characters that do not show comes back without them, as before.
  for (const typed of ["exa" + char(0x200b) + "mple.com", "https://example.com/" + char(0x200e), "example.com"]) {
    assert.ok(!/xn--|[^\x20-\x7e]/.test((await visit(VALIDATOR + "?url=" + encodeURIComponent(typed))).$("#vurl")!.value), encodeURIComponent(typed));
  }
});

test("S2: the Allow header of a checkout session names every method that is answered there, and no other", async () => {
  const path = "/api/acp/checkout_sessions/acp_sess_audit_00000000-0000-4000-8000-000000000000";
  const named = (await get(path, { method: "DELETE" })).headers.get("allow")!.split(", ");
  for (const method of ["GET", "HEAD", "OPTIONS", "POST", "PUT", "PATCH", "DELETE"]) {
    assert.equal((await get(path, { method })).status !== 405, named.includes(method), method);
  }
  assert.equal((await get(path, { method: "OPTIONS" })).headers.get("allow"), named.join(", "), "the preflight says the same");
});

test("AC: the home page's JSON says until when its prices hold, with the date of the services page", async () => {
  const home = await (await get("/", { headers: { accept: "application/json" } })).json() as Record<string, unknown>;
  const services = await (await get("/services", { headers: { accept: "text/html" } })).text();
  const dates = [...services.matchAll(/"priceValidUntil": ?"([^"]*)"/g)].map((m) => m[1]);
  assert.ok(dates.length > 0 && dates.every((d) => d === home.pricesValidUntil), `${home.pricesValidUntil}: ${dates.join(", ")}`);
  assert.ok(!("lastVerified" in home), "no date says that something was checked without saying what");
});

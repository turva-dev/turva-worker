import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DomUtils, parseDocument } from "htmlparser2";
import { selectAll } from "css-select";
import worker from "../src/worker.ts";
import { LIMITED, OPEN, visit, type El, type Page, type Visit } from "../test-support/browser.ts";
import { CHECK, PARITY, PLAIN, filled, refused, values, type Entry } from "../test-support/parity-form.ts";

// Codex round 11 (2026-12-22) and the review of our own design made with it. The pages below are the ones the Worker serves and
// the scripts are the ones they link (test-support/browser.ts), so a test here follows a visitor and not a script.

const VALIDATOR = "/llms-txt-validator";
const LIMIT_TEXT = "Too many checks from your IP address. Wait a minute and try again.";
const DOWN = { ...OPEN, PARITY_LIMITER: { limit: async () => { throw new Error("down"); } } };
const OWED_SEL = "The CSS selector was not kept. Enter it again, or press Check parity again to use the default content area.";

// ---------------------------------------------------------------------------------------------------------------------------
// K01, K02, J02 and A-5: the page after a refused check.
for (const late of [false, true]) {
  const when = late ? "when the scripts arrive after the browser has placed the focus" : "when the scripts run first";

  test("K01: an address the visitor starts to type on the refused page is whole, " + when, async () => {
    for (const address of ["https://turva.dev/tools", "https://turva.dev/tools?sample=1"]) for (const sel of ["", 'a[title="@"]']) {
      const p = await refused({ url: address, sel }, {
        scriptsLate: late,
        parsed: (q) => { q.click("#mpc-url"); q.type("https://turva"); },
        placed: (q) => q.type(".dev/gui")
      });
      p.type("des");
      assert.equal(p.lost, "", "every key press has a field to go to");
      assert.equal(p.active, "mpc-url", "the focus stays where the visitor put it");
      assert.equal(p.$("#mpc-url")!.value, "https://turva.dev/guides");
      assert.equal(p.$("#mpc-selector")!.value, "");
      assert.equal(p.text("#tool-notice-why"), LIMIT_TEXT);
      if (sel) {
        assert.equal(await p.press(CHECK), null, "the selector is still owed, so the first press asks about it");
        // The field says it, and the status does not say it again (antigravity-sr-2026-12-26.test.ts).
        assert.deepEqual([p.text("#mpc-selector-err"), p.text("#mpc-status")], [OWED_SEL, ""]);
        assert.equal(p.active, "mpc-selector");
      } else {
        assert.equal((await p.press(CHECK, { env: OPEN }))!.status, 200);
      }
    }
  });

  test("a refused check answers in one notice under the heading, which takes the focus, " + when, async () => {
    for (const [status, env, why] of [[429, LIMITED, LIMIT_TEXT], [503, DOWN, "The check is unavailable because its rate limiter did not answer. Try again later."]] as const) {
      const p = await refused(PLAIN, { env, scriptsLate: late });
      assert.equal(p.status, status);
      assert.equal(p.active, "tool-notice");
      const notice = p.$("#tool-notice")!;
      assert.equal(p.labelledBy(notice), why, "the notice is named by its reason");
      // A screen reader hears the line with the notice, or from the live region when the notice had the focus before the script came.
      assert.equal(p.text("#mpc-kept"), "Your entries are back in the form below.");
      assert.equal(p.describedBy(notice), late ? "" : "Your entries are back in the form below.");
      assert.equal(p.$("h1 + #tool-notice"), notice, "it follows the heading, so a small phone shows it without scrolling");
      assert.equal(p.$("#result"), null, "the fragment of the form's address has nothing to jump to");
      assert.deepEqual(values(p), PLAIN);
      assert.equal(p.$("#mpc-form details.popts")!.open, true);
      assert.deepEqual(p.dangling(), []);
      const again = await p.press(CHECK, { env: OPEN });
      assert.equal(again!.status, 200, "one press runs the same check again");
      assert.equal(again!.active, "result");
    }
  });
}

test("K02: the notice says which entries came back and which did not, and nothing when there is nothing to say", async () => {
  const query = "https://turva.dev/tools?sample=1";
  const hash = "https://turva.dev/tools.md#top";
  const at = 'a[title="@"]';
  const cases: [Entry, string | null][] = [
    [{ url: PLAIN.url }, "Your entries are back in the form below."],
    [{ strict: true }, "Your entries are back in the form below."],
    [{ url: query }, "The Page URL was not kept. Enter it again before you retry."],
    [{ url: PLAIN.url, md: hash }, "The Markdown URL was not kept. Its field says what to do."],
    [{ url: PLAIN.url, sel: at }, "The CSS selector was not kept. Its field says what to do."],
    [{ url: query, md: hash }, "The Page URL and the Markdown URL were not kept. Enter the Page URL again before you retry."],
    [{ url: PLAIN.url, md: hash, sel: at }, "The Markdown URL and the CSS selector were not kept. Their fields say what to do."],
    [{ url: query, md: hash, sel: at }, "The Page URL, the Markdown URL and the CSS selector were not kept. Enter the Page URL again before you retry."],
    [{}, ""]
  ];
  for (const [entry, note] of cases) assert.equal((await refused(entry)).text("#mpc-kept"), note, JSON.stringify(entry));
  // The visitor has started another address before the script runs: that one did not come back, it was typed here.
  const started = { parsed: (q: Page) => { q.click("#mpc-url"); q.type("https://turva.dev/g"); } };
  const only = await refused({ url: PLAIN.url }, started);
  assert.equal(only.$("#mpc-url")!.value, "https://turva.dev/g");
  assert.equal(only.text("#mpc-kept"), "");
  const others = await refused(PLAIN, started);
  assert.equal(others.text("#mpc-kept"), "Your other entries are back in the form below.");
  assert.deepEqual(values(others), { ...PLAIN, url: "https://turva.dev/g" });
  // The same for a field under More options.
  const selector = { parsed: (q: Page) => { q.click("#mpc-form details.popts > summary"); q.click("#mpc-selector"); q.type("article"); } };
  const rest = await refused(PLAIN, selector);
  assert.equal(rest.text("#mpc-kept"), "Your other entries are back in the form below.");
  assert.deepEqual(values(rest), { ...PLAIN, sel: "article" });
  assert.equal((await refused({ sel: "main" }, selector)).text("#mpc-kept"), "");
});

test("on paper the notice keeps its reason and drops the line about the form, which is not printed", async () => {
  const page = await html(PARITY);
  const hidden = /@media print\{[^@]*?([^{}]*)\{display:none!important;\}/.exec(page)![1].split(",");
  assert.ok(hidden.includes(".pform") && hidden.includes("#mpc-kept"), "the form and the line about it are hidden together");
  assert.ok(!hidden.some((s) => /tnote|tool-notice/.test(s)), "the reason is printed");
});

test("a form that is too large to read is a refusal too: the entries that were kept come back", async () => {
  const p = await refused({ url: PLAIN.url, sel: "a".repeat(9000), strict: true }, { env: OPEN });
  assert.equal(p.status, 413);
  assert.equal(p.active, "tool-notice");
  assert.equal(p.$("#mpc-url")!.value, PLAIN.url);
  assert.equal(p.$("#mpc-strict")!.checked, true);
  assert.equal(p.text("#mpc-kept"), "The CSS selector was not kept. Its field says what to do.");
});

test("C-2: a blocked press opens More options before it moves the focus to the field that is missing", async () => {
  const p = await refused({ url: PLAIN.url, md: "https://turva.dev/tools.md#top" });
  p.click("#mpc-form details.popts > summary");
  assert.equal(p.$("#mpc-form details.popts")!.open, false);
  assert.equal(await p.press(CHECK), null);
  assert.equal(p.active, "mpc-markdownUrl");
  assert.equal(p.describedBy(p.$("#mpc-markdownUrl")!).endsWith("The Markdown URL was not kept. Enter it again, or press Check parity again to use the page address."), true);
  assert.equal((await p.press(CHECK, { env: OPEN }))!.status, 200, "a second press without an edit takes the default");
});

test("an edit clears the note about the entries and leaves the reason, and the example keeps only a reason that still holds", async () => {
  const edited = await refused({ url: PLAIN.url });
  edited.fill("#mpc-url", "https://turva.dev/guides");
  assert.equal(edited.text("#mpc-kept"), "");
  assert.equal(edited.text("#tool-notice-why"), LIMIT_TEXT);
  const example = await refused({ url: PLAIN.url, sel: 'a[title="@"]' });
  example.click("#mpc-example");
  assert.equal(example.text("#mpc-kept"), "");
  assert.equal(example.text("#tool-notice-why"), LIMIT_TEXT, "the limit does not depend on the address");
  assert.equal(example.active, "mpc-submit");
  assert.equal((await example.press(CHECK, { env: OPEN }))!.status, 200, "nothing is owed for the example");
});

// ---------------------------------------------------------------------------------------------------------------------------
// J02: the parts of the pages a script depends on, followed on the served page. Each of these broke for a visitor without a red
// test when the script tests had their own elements.
test("J02: the example button of the parity form resets the options, says so and leads to the button", async () => {
  const p = await visit(PARITY);
  assert.deepEqual(p.dangling(), []);
  p.click("#mpc-form details.popts > summary");
  p.click("#mpc-fm-strip");
  p.click("#mpc-strict");
  p.click("#mpc-example");
  assert.deepEqual(values(p), { url: "https://turva.dev/tools", md: "", sel: "", strict: false, strip: false });
  assert.equal(p.$("#mpc-fm-keep")!.checked, true);
  // The message comes 350 ms after the focus (Tek-1094).
  assert.equal(p.text("#mpc-form [aria-live=polite]"), "");
  p.tick(350);
  assert.ok(p.text("#mpc-form [aria-live=polite]")!.startsWith("The example address is in the Page URL field"));
  assert.equal(p.active, "mpc-submit");
});

test("J02: a press shows that the check runs, a second press is stopped, and after 30 seconds the page says what it does not know", async () => {
  for (const [path, fill, press, busy] of [[PARITY, "#mpc-url", CHECK, "Checking parity"], [VALIDATOR, "#vurl", "form button[type=submit]", null]] as const) {
    const p = await visit(path);
    p.fill(fill, "https://turva.dev/tools");
    const label = p.text(press);
    assert.ok(await p.press(press), path);
    assert.equal(p.$(press)!.getAttribute("aria-disabled"), "true");
    if (busy) assert.equal(p.text(press), busy);
    assert.equal(await p.press(press), null, "the second press is stopped");
    p.tick(31000);
    assert.equal(p.text(press), label);
    assert.ok($status(p).includes("could not confirm that the check finished"), path);
  }
});
const $status = (p: Page) => p.$$("main [aria-live=polite]").filter((e) => e.shown).map((e) => e.textContent).join(" ");

test("J02: a finished comparison copies its JSON report and says when an edit has made it old", async () => {
  const p = await (await filled({ url: PLAIN.url })).press(CHECK);
  assert.equal(p!.status, 200);
  assert.equal(p!.active, "result");
  assert.equal(p!.labelledBy(p!.$(".answer")!), "Result: Pass");
  assert.equal(p!.$("#tool-notice"), null);
  assert.deepEqual(p!.dangling(), []);
  p!.click("#mpc-copy");
  await p!.settle();
  p!.tick(100);
  assert.equal(JSON.parse(p!.clipboard[0]).summary.result, "pass");
  assert.equal(p!.text("#mpc-json-status"), "The JSON report is copied.");
  assert.ok(p!.$("#mpc-save")!.shown);
  p!.fill("#mpc-url", "https://turva.dev/guides");
  assert.equal(p!.text("#mpc-stale"), "Result for /tools, Strict off, before your edits.");
  p!.fill("#mpc-url", PLAIN.url);
  assert.equal(p!.text("#mpc-stale"), null, "the submitted address makes the result current again");
});

// The address of a finished check ends in #result and the browser takes the visitor there. One who is already in the form stays, and
// since 3.316.9 so does one who has gone on to anything else that can have the focus (Codex round 15 O02).
for (const [path, field, first, next, stale, note] of [
  [PARITY, "#mpc-url", PLAIN.url, "https://turva.dev/guides", "#mpc-stale", "Result for /tools, Strict off, before your edits."],
  [VALIDATOR, "#vurl", "turva.dev", "turva.dev/llms.txt", "#vurl-stale", "Result for the address you checked, before your edits."]
] as const) {
  const finished = async (next: Visit = {}) => {
    const form = await visit(path);
    form.fill(field, first);
    const p = (await form.press("form button[type=submit]", next))!;
    assert.equal(p.status, 200);
    assert.ok(p.$("#result"));
    return p;
  };

  test("S19: an address the visitor starts to type on the page with a result is whole, and the result is still named after the checked one, " + path, async () => {
    const p = await finished({ parsed: (q) => q.fill(field, next.slice(0, 9)), placed: (q) => q.type(next.slice(9, 15)) });
    p.type(next.slice(15));
    assert.equal(p.lost, "", "every key press has a field to go to");
    assert.equal(p.$(field)!.value, next);
    assert.equal("#" + p.active, field);
    assert.equal(p.text(stale), note);
    p.fill(field, first);
    assert.equal(p.text(stale), null, "the checked address makes the result current again");
  });

  test("S19: text that was finished before the script ran marks the result as the earlier one at once, " + path, async () => {
    const p = await finished({ parsed: (q) => q.fill(field, next) });
    assert.equal(p.text(stale), note);
  });

  test("S19: a visitor who has not gone on is taken to the result, and one who has the focus elsewhere or the menu open stays, " + path, async () => {
    const MENU = "details.nv-mobile";
    // A press does not give the menu the focus in every browser, so it can be open, or closed again, while the focus is on the page.
    for (const parsed of [undefined, (q: Page) => { q.$(MENU)!.open = true; q.$(MENU)!.open = false; }]) {
      const p = await finished({ parsed });
      assert.equal(p.active, "result");
      assert.equal(p.location.hash, "#result");
      assert.equal(p.text(stale), null, "nothing was edited");
    }
    for (const [parsed, active, open] of [
      [(q: Page) => q.$("nav a")!.focus(), "A", false],
      [(q: Page) => { q.click(MENU + " > summary"); q.click(MENU + " > summary"); }, "SUMMARY", false],
      [(q: Page) => q.click(MENU + " > summary"), "SUMMARY", true],
      [(q: Page) => { q.$(MENU)!.open = true; }, "BODY", true]
    ] as const) {
      const p = await finished({ parsed });
      assert.equal(p.active, active);
      assert.equal(p.at, "");
      assert.equal(p.$(MENU)!.open, open, "the menu is as the visitor left it");
      assert.ok(p.$("#result"), "the result has its id back");
      assert.equal(p.text(stale), null, "nothing was edited");
    }
  });
}

test("S19: an option changed before the script ran does not change what the result is said to be for", async () => {
  const change = (q: Page) => { q.click("#mpc-form details.popts > summary"); q.click("#mpc-strict"); };
  const p = (await (await filled({ url: PLAIN.url })).press(CHECK, { parsed: change }))!;
  assert.equal(p.active, "mpc-strict");
  assert.equal(p.text("#mpc-stale"), "Result for /tools, Strict off, before your edits.");
  p.click("#mpc-strict");
  assert.equal(p.text("#mpc-stale"), null, "the options are the submitted ones again");
});

test("J02: the blog search, the kinds and the clear button act on the list the visitor sees", async () => {
  const p = await visit("/blog");
  const rows = () => p.$$("main ul.posts > li");
  const shown = () => rows().filter((li) => li.shown);
  const counted = () => assert.equal($status(p), shown().length === 1 ? "1 article." : shown().length + " articles.");
  const button = (label: string) => p.$$("main button").find((b) => b.shown && b.textContent.trim() === label)!;
  assert.equal(shown().length, rows().length);
  p.fill("#bsearch", "cloudflare");
  p.tick(1000);
  assert.ok(shown().length > 0 && shown().length < rows().length);
  counted();
  p.click(button("Clear search and filters"));
  assert.equal(shown().length, rows().length);
  p.click(button("Lab notes"));
  assert.ok(shown().length > 0 && shown().length < rows().length && shown().every((li) => li.textContent.includes("Lab notes")));
  counted();
});

// ---------------------------------------------------------------------------------------------------------------------------
// A-1 and A-2: what was typed is still there after a trip to another page.
test("A-1, A-2: a search and an address typed in a tool are in their fields when the visitor comes back to a page the browser kept", async () => {
  const blog = await visit("/blog");
  blog.fill("#bsearch", "etag");
  blog.tick(1000);
  const found = blog.$$("main ul.posts > li").filter((li) => li.shown).length;
  assert.equal(blog.location.search, "?q=etag");
  blog.awayAndBack();
  assert.equal(blog.$("#bsearch")!.value, "etag");
  assert.equal(blog.$$("main ul.posts > li").filter((li) => li.shown).length, found);
  assert.equal(blog.location.search, "?q=etag");

  // A browser that did not keep the page loads it again and may put the text back before the script shows the field.
  const loaded = await visit("/blog", { parsed: (q) => { q.$("#bsearch")!.value = "etag"; } });
  loaded.tick(1000);
  assert.equal(loaded.$$("main ul.posts > li").filter((li) => li.shown).length, found);

  const parity = await filled(PLAIN);
  parity.awayAndBack();
  assert.deepEqual(values(parity), PLAIN);
  // The answer to a check is sent with no-store. A browser that does not keep such a page asks about sending the form again
  // instead, and nothing in the page can change that.
  const result = (await (await filled({ url: PLAIN.url })).press(CHECK))!;
  result.fill("#mpc-url", "https://turva.dev/guides");
  result.awayAndBack();
  assert.equal(result.$("#mpc-url")!.value, "https://turva.dev/guides");
  assert.equal(result.text("#mpc-stale"), "Result for /tools, Strict off, before your edits.");

  const validator = await visit(VALIDATOR);
  validator.fill("#vurl", "example.com");
  validator.awayAndBack();
  assert.equal(validator.$("#vurl")!.value, "example.com");
});

// ---------------------------------------------------------------------------------------------------------------------------
// A-3 and F-3: the validator's answers.
test("A-3: a validator answer that is not about the address is a notice, and typing does not take it away", async (t) => {
  const network = globalThis.fetch;
  globalThis.fetch = (async () => { throw new TypeError("network"); }) as typeof fetch;
  t.after(() => { globalThis.fetch = network; });
  const cases = [[429, LIMITED, "Too many validations from your IP address. Wait a minute and try again."], [200, OPEN, "Could not fetch https://example.com/llms.txt: network error."]] as const;
  for (const [status, env, why] of cases) {
    const form = await visit(VALIDATOR);
    form.fill("#vurl", "example.com");
    const p = (await form.press("form button[type=submit]", { env }))!;
    assert.equal(p.status, status);
    assert.equal(p.active, "tool-notice");
    assert.equal(p.labelledBy(p.$("#tool-notice")!), why);
    assert.equal(p.$("h1 + #tool-notice"), p.$("#tool-notice"));
    assert.equal(p.$("#result"), null);
    assert.equal(p.$("#vurl")!.value, "example.com");
    assert.equal(p.$("#vurl")!.getAttribute("aria-invalid"), null);
    assert.deepEqual(p.dangling(), []);
    p.type("lost");
    p.click("#vurl");
    p.type("x");
    assert.equal(p.text("#tool-notice-why"), why);
  }
});

test("F-3: the validator's result is a named section, and an edit says that the result is for the earlier address", async () => {
  const form = await visit(VALIDATOR);
  assert.deepEqual(form.dangling(), []);
  form.fill("#vurl", "turva.dev");
  const p = (await form.press("form button[type=submit]"))!;
  assert.equal(p.active, "result");
  assert.equal(p.labelledBy(p.$(".answer")!), p.text("#result"));
  assert.ok(p.text("#result")!.startsWith("Result: "));
  p.fill("#vurl", "example.org");
  assert.ok(p.text(".answer")!.includes("before your edits"));
  assert.deepEqual(p.dangling(), []);
});

test("a refused address is answered next to its field, and typing clears that answer", async () => {
  for (const [path, field, value] of [[VALIDATOR, "vurl", "not a domain"], [PARITY, "mpc-url", "https://example.com/"]] as const) {
    const form = await visit(path);
    form.fill("#" + field, value);
    const p = (await form.press("form button[type=submit]"))!;
    assert.equal(p.active, field);
    assert.equal(p.$("#tool-notice"), null);
    assert.equal(p.$("#result"), null);
    const input = p.$("#" + field)!;
    assert.equal(input.getAttribute("aria-invalid"), "true");
    const answer = p.text("#" + field + "-err")!;
    assert.ok(answer.length > 20 && p.describedBy(input).includes(answer), path);
    p.type("x");
    assert.equal(input.getAttribute("aria-invalid"), null);
    assert.equal(p.text("#" + field + "-err"), null);
  }
});

test("S21: the validator checks the same address again, after a result, a limit, a failed fetch and an address it cannot read", async (t) => {
  const network = globalThis.fetch;
  let asked = 0;
  globalThis.fetch = (async () => { asked += 1; throw new TypeError("network"); }) as typeof fetch;
  t.after(() => { globalThis.fetch = network; });
  const SEND = "form button[type=submit]";
  for (const noScripts of [false, true]) {
    const first = async (address: string, env = OPEN) => {
      const form = await visit(VALIDATOR, { noScripts });
      assert.equal(form.$("form.vform")!.getAttribute("action"), VALIDATOR + "#result", "the first check goes straight to its address");
      form.fill("#vurl", address);
      return (await form.press(SEND, { env }))!;
    };
    let result = await first("turva.dev");
    for (let round = 0; round < 2; round++) {
      const again = await result.press(SEND);
      assert.ok(again, "the press sends a request");
      assert.equal(again.location.href, "https://turva.dev/llms-txt-validator?url=turva.dev#result");
      assert.equal(again.active, "result");
      assert.equal(again.at, "result");
      result = again;
    }
    const limited = await first("example.com", LIMITED);
    assert.equal(limited.status, 429);
    assert.equal(asked, 0, "the limit stops the check before it fetches");
    const failed = await limited.press(SEND, { env: OPEN });
    assert.ok(asked > 0, "the check runs once the limit is over");
    assert.equal(failed!.text("#tool-notice-why"), "Could not fetch https://example.com/llms.txt: network error.");
    asked = 0;
    assert.ok(await failed!.press(SEND));
    assert.ok(asked > 0, "a failed fetch is tried again");
    asked = 0;
    const refused = (await first("not a domain"))!;
    assert.equal((await refused.press(SEND))!.$("#vurl")!.getAttribute("aria-invalid"), "true");
  }
});

test("S22: a shared blog search opens at the list, unless the menu is open, the focus is on something the filter leaves or the reader is outside the list", async () => {
  const HEADING = "browse-all-articles";
  const MENU = "details.nv-mobile";
  const posts = (q: Page) => q.$$("#all-posts .post");
  const link = (q: Page, found: boolean) => posts(q).find((e) => e.getAttribute("data-search")!.includes("etag") === found)!.querySelector("a")!;
  // Every focus with every place, the menu open and closed. The second column says whether that alone keeps the reader in place.
  const focus: Array<[string, boolean, (q: Page) => void]> = [
    ["no focus", false, () => {}],
    ["the focus on main, as after a press on plain text", false, (q) => q.$("main")!.focus()],
    ["the focus on a link of the header", true, (q) => q.$("header a")!.focus()],
    ["the focus on a post that the search finds", true, (q) => link(q, true).focus()],
    ["the focus on a post that the search hides", false, (q) => link(q, false).focus()]
  ];
  const places: Array<[string, boolean, (q: Page) => void]> = [
    ["the top of the page", false, () => {}],
    ["the part above the list", true, (q) => q.scroll("#start-with-the-research")],
    ["the start of the list", true, (q) => q.scroll("#all-posts")],
    ["the middle of the list", false, (q) => q.scroll(posts(q)[20])],
    ["the end of the list", true, (q) => q.scroll(posts(q).at(-1)!)],
    ["the end of the page", true, (q) => q.scroll("footer")]
  ];
  for (const [who, held, takeFocus] of focus) for (const [where, outside, go] of places) for (const menu of [false, true]) {
    const name = `${who}, ${where}, the menu ${menu ? "open" : "closed"}`;
    let before: string[] = [];
    const p = await visit("/blog?q=etag", { parsed: (q) => { takeFocus(q); go(q); q.$(MENU)!.open = menu; before = [q.at, q.active]; } });
    assert.deepEqual([p.at, p.active], menu || held || outside ? before : [HEADING, HEADING], name);
    assert.equal(p.$(MENU)!.open, menu, name);
    assert.equal(posts(p).filter((e) => e.shown).length, 1, name + ": the list is filtered");
  }
  const pressed = await visit("/blog?q=etag", { parsed: (q) => q.click(MENU + " summary") });
  assert.deepEqual([pressed.at, pressed.active, pressed.$(MENU)!.open], ["", "SUMMARY", true]);
});

test("S23: text typed before the script ran takes away the answer that was next to the field", async () => {
  for (const [path, field, value, next] of [[VALIDATOR, "vurl", "not a domain", "example.com"], [PARITY, "mpc-url", "https://example.com/", PLAIN.url]] as const) {
    const answer = async (parsed?: (q: Page) => void) => {
      const form = await visit(path);
      form.fill("#" + field, value);
      return (await form.press("form button[type=submit]", { parsed }))!;
    };
    const p = await answer((q) => q.fill("#" + field, next));
    assert.equal(p.$("#" + field)!.getAttribute("aria-invalid"), null, path);
    assert.equal(p.text("#" + field + "-err"), "", path + ", only the room of the answer stays");
    assert.equal(p.$("#" + field)!.value, next);
    assert.deepEqual(p.dangling(), []);
    assert.equal((await answer()).$("#" + field)!.getAttribute("aria-invalid"), "true", path + ", nothing was typed");
  }
});

test("S24: an entry nobody has touched on the answer page counts as unedited, whatever white space and invisible characters it had", async () => {
  const send = (body: Record<string, string>) => visit(PARITY + "#result", { init: { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(body).toString() } });
  const edges = ["", " ", "\t", "\r\n", "\u200b ", " \u200b", "\ufeff \u200b ", "\u00a0", "\u200b\u3000 ", "\u202e "];
  let errors = 0, results = 0;
  for (const text of ["not an address", PLAIN.url]) for (const left of edges) for (const right of edges) {
    const entry = left + text + right;
    const pages: Array<[Page, string[]]> = [
      [await visit(VALIDATOR + "?url=" + encodeURIComponent(left + "not a domain" + right) + "#result"), ["vurl"]],
      [await send({ url: entry }), ["mpc-url", "mpc-markdownUrl", "mpc-selector"]],
      [await send({ url: PLAIN.url, markdown_url: entry, selector: left + "main" + right }), ["mpc-url", "mpc-markdownUrl", "mpc-selector"]]
    ];
    for (const [p, fields] of pages) {
      const name = JSON.stringify(entry) + " " + p.location.pathname;
      for (const id of fields) assert.equal(p.$("#" + id)!.value, p.$("#" + id)!.getAttribute("value"), name + " " + id);
      for (const error of p.$$("p.verr")) {
        errors += 1;
        assert.ok(p.text("#" + error.id), name + ": the answer is still next to its field");
        assert.equal(p.$("#" + error.id.replace(/-err$/, ""))!.getAttribute("aria-invalid"), "true", name);
      }
      if (p.$("#result")) results += 1;
      for (const stale of ["#mpc-stale", "#mpc-stale-json", "#vurl-stale"]) assert.equal(p.text(stale), null, name + ": nothing was edited");
    }
  }
  // An address with an invisible character at an end is refused, so only the entries with plain white space give a result.
  assert.ok(errors > 100 && results > 40, `${errors} answers next to a field and ${results} results were read`);
});

test("S25: an address with white space at its ends gets the same answer from the next press, because the form gives it back trimmed", async () => {
  // Every character that String.prototype.trim() takes away, which is how the check reads an address. A copied address can bring a
  // no-break space with it, and the mask writes that as %C2%A0 when it is still at the end of the text.
  const spaces = Array.from({ length: 0x10000 }, (_, code) => String.fromCharCode(code)).filter((c) => c.trim() === "");
  assert.ok(spaces.includes("\u00a0") && spaces.includes("\ufeff") && spaces.length > 20, `${spaces.length} characters`);
  const form = (body: Record<string, string>) => visit(PARITY + "#result", { init: { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(body).toString() } });
  const same = async (left: string, right: string, name: string) => {
    let p = await form({ url: left + PLAIN.url + right, markdown_url: left + PLAIN.md + right });
    for (let press = 1; press <= 2; press++) {
      assert.equal(p.text("#result"), "Result: Pass", name + ", press " + press);
      assert.equal(p.$("#mpc-url")!.getAttribute("value"), PLAIN.url, name);
      assert.equal(p.$("#mpc-markdownUrl")!.getAttribute("value"), PLAIN.md, name);
      if (press === 1) p = (await p.press("#mpc-submit"))!;
    }
  };
  for (const c of spaces) {
    const name = "U+" + c.charCodeAt(0).toString(16).padStart(4, "0");
    await same("", c, name + " at the end");
    await same(c, "", name + " at the start");
  }
  // Here the text is longer than the cap of an address, and the address in it is not.
  await same("", "\u00a0" + " ".repeat(2100), "a no-break space and 2100 spaces at the end");
  // The selector is not an address: the form gives it back as it was typed.
  const typed = await form({ url: PLAIN.url, markdown_url: PLAIN.md, selector: "  main " });
  assert.equal(typed.$("#mpc-selector")!.getAttribute("value"), "  main ");
  assert.equal(typed.text("#result"), "Result: Pass");
});

// Since round 13 the search box has its room before the script shows it. A browser that does not know the scripting media feature has no
// such rule, and there the script itself still keeps the reader's place.
const older: typeof visit = (path, options = {}) => visit(path, { ...options, older: true });

test("S26: a post that has the focus stays at its place in the window when the script shows the search box and filters the list", async () => {
  const visit = older;
  const KIND = "Build notes";
  const address = "/blog?kind=" + encodeURIComponent(KIND);
  const posts = (q: Page) => q.$$("#all-posts .post");
  const link = (post: El) => post.querySelector("a")!;
  const total = posts(await visit("/blog")).filter((post) => post.getAttribute("data-kind") === KIND).length;
  assert.ok(total > 15, `${total} posts of one kind`);
  // Without a filter in the address no post goes away, and the search box still pushes the list down.
  for (const path of [address, "/blog"]) {
    let kept = 0;
    for (let i = 0; i < total; i++) {
      let post: El | null = null;
      let before = 0;
      const p = await visit(path, { parsed: (q) => {
        const all = posts(q);
        post = all.filter((e) => e.getAttribute("data-kind") === KIND)[i];
        // The window begins two posts above it.
        q.scroll(all[Math.max(0, all.indexOf(post) - 2)]);
        link(post).focus();
        before = link(post).getBoundingClientRect().top;
      } });
      const after = link(post!).getBoundingClientRect().top;
      assert.equal(p.active, "A", `${path}: post ${i} still has the focus`);
      // Near the end of the page the window cannot go as far down as before, and the post is then lower in it.
      assert.ok(after === before || (after > before && after < 800), `${path}: post ${i} was at ${before} and is at ${after}`);
      if (after === before) kept += 1;
    }
    assert.ok(kept > total / 2, `${path}: ${kept} of ${total} posts stayed at the same place`);
    // A window so tall that the list is in it while the page is at its top.
    let first: El | null = null;
    let top = 0;
    const tall = await visit(path, { height: 4000, parsed: (q) => {
      first = posts(q).filter((e) => e.getAttribute("data-kind") === KIND)[0];
      link(first).focus();
      top = link(first).getBoundingClientRect().top;
      assert.equal(q.at, "", "the page is at its top");
    } });
    assert.ok(top > 0 && top < 4000, `${path}: the first post is in view at ${top}`);
    assert.equal(link(first!).getBoundingClientRect().top, top, path + ": the first post stays in place at the top of the page");
    assert.equal(tall.active, "A");
  }
  // The visitor scrolled away from the focused post before the script ran: the window is not taken back to it.
  let place = "";
  const away = await visit(address, { parsed: (q) => {
    const all = posts(q);
    link(all.filter((e) => e.getAttribute("data-kind") === KIND)[2]).focus();
    const far = all[Math.floor(all.length * 0.8)];
    q.scroll(link(far));
    place = q.at;
  } });
  assert.deepEqual([away.at, away.active], [place, "A"]);
  const seen = posts(away).filter((e) => e.shown)[2].getBoundingClientRect();
  assert.ok(seen.bottom <= 0, "the focused post is above the window, as it was");
  // The same when the focused post is below the window, which is at the top of the page.
  const above = await visit(address, { parsed: (q) => { link(posts(q).filter((e) => e.getAttribute("data-kind") === KIND)[10]).focus(); } });
  assert.deepEqual([above.at, above.active], ["", "A"]);
  // In a full list, the first post in view stays when the focus was left on a post that is out of view.
  let read: El | null = null;
  let there = 0;
  await visit("/blog", { parsed: (q) => {
    const all = posts(q);
    link(all[2]).focus();
    read = all[Math.floor(all.length / 2)];
    q.scroll(read);
    there = read.getBoundingClientRect().top;
  } });
  assert.equal(read!.getBoundingClientRect().top, there);
  // A reader without the focus on a post: the first post in view stays, except where the list starts in the window.
  const count = posts(await visit("/blog")).length;
  for (let i = 0; i < count - 10; i += 3) {
    let post: El | null = null;
    let before = 0;
    const p = await visit("/blog", { parsed: (q) => {
      post = posts(q)[i];
      q.scroll(post);
      before = post.getBoundingClientRect().top;
    } });
    const after = post!.getBoundingClientRect().top;
    assert.equal(p.active, "BODY", `post ${i}`);
    if (i > 0) assert.equal(after, before, `post ${i} in view stays in place`);
    else assert.ok(after > before, "no post is above the window, so the search box comes into view");
  }
  // The focus on a link outside the list keeps the reader in the list too, on the first post in view if the search finds it.
  let found: El | null = null;
  let at = 0;
  // The window is low, so that the page does not end inside it once the search has taken the other posts away.
  await visit("/blog?q=etag", { height: 400, parsed: (q) => {
    found = posts(q).find((e) => e.getAttribute("data-search")!.includes("etag"))!;
    q.$("header a")!.focus();
    q.scroll(found);
    at = found.getBoundingClientRect().top;
  } });
  assert.equal(found!.getBoundingClientRect().top, at);
});

test("S27: a list that is opened again by a reload or a history step stays where the browser puts it", async () => {
  const visit = older;
  const posts = (q: Page) => q.$$("#all-posts .post");
  // The distance of the window from the top of the page.
  const distance = (q: Page) => -q.$("header")!.getBoundingClientRect().top;
  for (const path of ["/blog", "/blog?q=ai", "/blog?kind=Build+notes", "/blog?q=ai&kind=Build+notes"]) for (const arrival of ["reload", "back_forward", "navigate"] as const) {
    const name = path + " " + arrival;
    let before = 0;
    const p = await visit(path, { arrival, parsed: (q) => { q.scroll(posts(q)[8]); before = distance(q); } });
    assert.ok(before > 0, name);
    if (arrival !== "navigate") assert.deepEqual([distance(p), p.active], [before, "BODY"], name);
    // A first visit is different: a filtered list opens at its heading, and in a full list the reader's post stays in place.
    else if (path !== "/blog") assert.deepEqual([p.at, p.active], ["browse-all-articles", "browse-all-articles"], name);
    else assert.ok(distance(p) > before, name);
    const filtered = posts(p).filter((e) => e.shown).length;
    assert.ok(path === "/blog" ? filtered === posts(p).length : filtered < posts(p).length && filtered > 8, `${name}: ${filtered} posts`);
  }
  // A post that the reader has moved the focus to before the script runs is still kept in place.
  let link: El | null = null;
  let top = 0;
  await visit("/blog?kind=Build+notes", { arrival: "reload", parsed: (q) => {
    const post = posts(q).filter((e) => e.getAttribute("data-kind") === "Build notes")[4];
    link = post.querySelector("a");
    q.scroll(post);
    link!.focus();
    top = link!.getBoundingClientRect().top;
  } });
  assert.equal(link!.getBoundingClientRect().top, top);
});

// ---------------------------------------------------------------------------------------------------------------------------
// The machine interfaces, read as an agent reads them.
const get = (path: string, accept = "text/html") => worker.fetch(new Request("https://turva.dev" + path, { headers: { accept } }), OPEN);
const html = async (path: string) => (await get(path)).text();
const send = (path: string, body: string, type = "application/json") => worker.fetch(new Request("https://turva.dev" + path, { method: "POST", headers: { "content-type": type, accept: type === "application/json" ? type : "text/html" }, body }), OPEN);
const spec = async () => JSON.parse(await (await get("/openapi.json", "application/json")).text());

test("K04: the OpenAPI description of the comparison says that the answer is a page or a report, as the responses do", async () => {
  const post = (await spec()).paths[PARITY].post;
  assert.ok(post.description.includes("The response is an HTML page or a JSON report in the format of the markdown-parity-check package. In the JSON report, summary.exitCode is 0, 1 or 2."));
  assert.deepEqual(Object.keys(post.responses["200"].content).sort(), ["application/json", "text/html"]);
});

test("E-1: a JSON field that the comparison does not know is refused and not dropped, and the form is as before", async () => {
  const schema = (await spec()).paths[PARITY].post.requestBody.content["application/json"].schema;
  assert.equal(schema.additionalProperties, false);
  const fields = Object.keys(schema.properties);
  const all = { url: PLAIN.url, markdownUrl: PLAIN.md, selector: "main", strict: false, frontMatter: "keep" };
  assert.deepEqual(Object.keys(all), fields, "every declared field is sent");
  assert.equal((await send(PARITY, JSON.stringify(all))).status, 200);
  for (const [name, shown] of [["markdown_url", "Unknown field: markdown_url."], ["Strict", "Unknown field: Strict."], ["<b>", "The request has an unknown field."], ["x".repeat(41), "The request has an unknown field."]]) {
    const res = await send(PARITY, JSON.stringify({ url: PLAIN.url, [name]: "" }));
    assert.equal(res.status, 400, name);
    const report = JSON.parse(await res.text());
    assert.equal(report.summary.error, shown + " The fields are url, markdownUrl, selector, strict and frontMatter.");
    assert.equal(report.summary.exitCode, 2);
  }
  assert.equal((await send(PARITY, new URLSearchParams({ url: PLAIN.url, extra: "1" }).toString(), "application/x-www-form-urlencoded")).status, 200);
});

test("E-2: the answer to an A2A message says that nobody reads the message, and where to write instead", async () => {
  const res = await send("/v1/message:send", JSON.stringify({ message: { messageId: "m", role: "user", parts: [{ kind: "text", text: "Please send me a quote for example.com" }] } }));
  const { message } = JSON.parse(await res.text());
  assert.equal(message.metadata.delivery, "This answer is automatic. The message is not stored and nobody reads it. To reach a person, write to info@turva.dev.");
  assert.ok(message.parts.every((part: { kind: string }) => part.kind === "data"), "the parts stay data, the output mode the agent card declares");
  assert.ok((await spec()).paths["/v1/message:send"].post.description.includes("The answer is automatic: the message is not stored and nobody reads it."));
});

test("E-3: the endpoint index names both tools as the pages that a GET answers with", async () => {
  const { endpoints } = JSON.parse(await (await get("/api/v1", "application/json")).text());
  for (const [key, path] of [["llmsTxtValidatorPage", VALIDATOR], ["markdownParityCheckPage", PARITY]]) {
    assert.equal(endpoints[key], "https://turva.dev" + path);
    const res = await get(path, "*/*");
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type")!, /^text\/html/);
  }
});

test("P10: the Permissions-Policy header names no feature that Chromium reports as unknown and no browser implements", async () => {
  const policy = (await get("/")).headers.get("permissions-policy")!;
  // Chrome 159 does not know the name browsing-topics and warned about it on every page (round 39 P6).
  for (const gone of ["ambient-light-sensor", "battery", "document-domain", "browsing-topics"]) assert.ok(!policy.includes(gone), gone);
  for (const kept of ["camera=()", "geolocation=()", "microphone=()", "payment=()"]) assert.ok(policy.includes(kept), kept);
});

// ---------------------------------------------------------------------------------------------------------------------------
// Every page: the script addresses, the page that does not exist and the numbers that stay on one line.
const PAGES = async () => [...(await (await get("/sitemap.xml", "*/*")).text()).matchAll(/<loc>https:\/\/turva\.dev([^<]*)<\/loc>/g)].map((m) => m[1] || "/").filter((path) => !path.endsWith(".md"));
const MISSING = "/no-such-page";

test("B-3: a script's address changes with its text, so no page runs a script that was cached from an earlier release", async () => {
  const fnv1a = (text: string) => {
    let hash = 2166136261;
    for (const unit of Buffer.from(text, "utf16le").filter((_: number, i: number) => i % 2 === 0)) hash = Number((BigInt(hash ^ unit) * 16777619n) & 0xffffffffn);
    return hash.toString(16).padStart(8, "0");
  };
  const seen = new Set<string>();
  for (const page of ["/", "/guides/llms-txt", "/blog", "/blog/tla-plus-in-numbers", "/contact", PARITY, VALIDATOR, MISSING]) {
    const addresses = [...(await html(page)).matchAll(/<script[^>]* src="([^"]+)"/g)].map((m) => m[1]);
    assert.ok(addresses.length > 0, page);
    for (const address of addresses) {
      const res = await get(address, "*/*");
      assert.equal(res.status, 200, address);
      const text = await res.text();
      assert.match(text, /^[\x00-\x7f]*$/, "the hash above reads one byte per character");
      assert.equal(address, address.split("?")[0] + "?v=" + fnv1a(text), page);
      seen.add(address.split("?")[0]);
    }
  }
  assert.deepEqual([...seen].sort(), ["/blog-filter.js", "/llms-txt-validator.js", "/markdown-parity-check.js", "/nav.js"]);
});

test("S1: a page that does not exist looks like the other pages and describes itself as no page", async () => {
  const missing = await html(MISSING);
  const contact = await html("/contact");
  const part = (page: string, from: string, to: string) => page.slice(page.indexOf(from), page.indexOf(to, page.indexOf(from)) + to.length);
  assert.equal(part(missing, "<style>", "</style>"), part(contact, "<style>", "</style>"));
  assert.equal(part(missing, "<header>", "</header>"), part(contact, "<header>", "</header>").replaceAll(' aria-current="page"', ""));
  // The page is shorter than most windows: the window below the footer has the footer's colour.
  const styles = rules(missing);
  const last = (sel: string, prop: RegExp) => styles.filter((r) => r.sel.split(",").includes(sel) && prop.test(r.body)).map((r) => prop.exec(r.body)![1]).pop();
  assert.equal(last("html", /background-color:(#\w+)/), last(".tv-foot", /background:(#\w+)/));
  assert.notEqual(last("body", /background-color:(#\w+)/), last("html", /background-color:(#\w+)/));
  assert.ok(missing.includes('<meta name="robots" content="noindex" />'));
  for (const claim of ['rel="canonical"', 'type="text/markdown"', "application/ld+json", "og:title", "modelContext"]) assert.ok(!missing.includes(claim), claim);
});

test("B-1: a machine-readable address that does not exist answers a script of any site with the short 404, and a browser with the page", async () => {
  const ask = (path: string, accept?: string) => worker.fetch(new Request("https://turva.dev" + path, accept ? { headers: { accept } } : {}), {}, {});
  for (const path of ["/.well-known/nope.json", "/api/nope", "/agent/auth/nope", "/X402/nope"]) {
    for (const accept of [undefined, "*/*", "application/json", "text/html;q=0, */*"]) {
      const r = await ask(path, accept);
      assert.equal(r.status, 404, path);
      assert.match(r.headers.get("content-type")!, /^text\/markdown/, path + " for " + accept);
      assert.equal(r.headers.get("access-control-allow-origin"), "*");
      assert.equal(r.headers.get("cross-origin-resource-policy"), "cross-origin");
      assert.equal(r.headers.get("vary"), "Accept");
      const text = await r.text();
      assert.ok(text.startsWith("# Page not found\n") && text.length < 600 && !text.includes("nope"), path);
    }
    const page = await ask(path, "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8");
    assert.equal(page.status, 404);
    assert.match(page.headers.get("content-type")!, /^text\/html/, path);
    assert.equal(page.headers.get("access-control-allow-origin"), null);
  }
  // Any other address keeps the page for a client that does not ask for Markdown.
  for (const accept of [undefined, "*/*", "application/json"]) assert.match((await ask(MISSING, accept)).headers.get("content-type")!, /^text\/html/);
});

test("S2: a date, a business ID, a number with spaces in it, a number with its unit and a level never break over two lines", async () => {
  const number = /\bLevel \d\b|\b\d{4}-\d{2}-\d{2}\b|\b\d{7}-\d\b|\b\d{1,3}( \d{3})+\b|\d (%|EUR|USDC?|[kKMGT]i?B|h|min|ms|W|V|A|GHz|MT\/s|°C|mm|cm)(?!\w)/;
  const kept: string[] = [];
  for (const page of [...(await PAGES()), MISSING]) {
    const source = await html(page);
    const document = parseDocument(source);
    assert.match(source, /<style>[^<]*\.nb,time\{white-space:nowrap;\}/, page);
    for (const node of DomUtils.find((n) => n.type === "text", [document], true, Infinity)) {
      const up: string[] = [];
      for (let e = node.parent; e && "name" in e; e = e.parent) up.push(e.attribs.class === "nb" ? "nb" : e.name);
      const text = (node as unknown as { data: string }).data;
      if (up.some((name) => ["head", "script", "style"].includes(name))) assert.ok(!text.includes('class="nb"'), page + ": a script or the head was changed");
      if (up.some((name) => ["head", "script", "style", "pre"].includes(name))) continue;
      if (number.test(text)) assert.ok(["nb", "time"].includes(up[0]), page + ": " + text.slice(0, 80));
      if (up[0] === "nb") kept.push(text);
    }
    for (const e of DomUtils.find((n) => "attribs" in n, [document], true, Infinity)) {
      for (const value of Object.values((e as unknown as { attribs: { [k: string]: string } }).attribs)) assert.ok(!value.includes("<span"), page + ": a tag was changed: " + value.slice(0, 80));
    }
  }
  assert.ok(kept.length > 700, "the pages carry many of them: " + kept.length);
  for (const text of kept) assert.match(text, /^(Level \d|\d{4}-\d{2}-\d{2}|\d{7}-\d|\d+( \d{3})*(,\d+)? (%|EUR|USDC?|[kKMGT]i?B|h|min|ms|W|V|A|GHz|MT\/s|°C|mm|cm)|\d{1,3}( \d{3})+)$/, "nothing else is wrapped");
  // The card with this site's own result showed "Level" at the end of one line and "5," at the start of the next.
  assert.match(await html("/"), /at 100\/100, <span class="nb">Level \d<\/span>, Agent-Native/);
  for (const text of ["Level 0", "Level 5", "256 KiB", "11,6 GiB", "16 TB", "62 °C", "250 W", "66 min", "43 h", "1,12 V", "137,5 A", "8000 MT/s"]) assert.ok(kept.includes(text), text);
});

// The rules of a page's style sheet, media blocks opened, in order.
const rules = (page: string) => [...page.slice(page.indexOf("<style>") + 7, page.indexOf("</style>")).replace(/@media[^{]*\{/g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ sel: m[1].trim(), body: m[2] }));

test("S3, S5: the footer keeps each of its parts together, and the open menu's rows start where the bar starts", async () => {
  const page = await html("/contact");
  const body = (sel: string) => rules(page).filter((r) => r.sel === sel).map((r) => r.body).join("");
  assert.match(body(".tv-foot .foot-meta a"), /display:inline-block;max-width:100%;/);
  assert.match(page, /<span>Business ID <span class="nb">3600281-7<\/span><\/span><\/a> · ©&nbsp;\d{4} turva\.dev/);
  const side = /padding:\d+px (clamp\([^)]+\))/;
  assert.equal(side.exec(body(".turva-nav .nv-mobile .nv-list a"))![1], side.exec(body(".turva-nav"))![1]);
});

test("S2: a number that is kept whole is never an item of a flex container next to text, which would drop the space between them", async () => {
  for (const page of [...(await PAGES()), MISSING]) {
    const source = await html(page);
    const document = parseDocument(source);
    for (const { sel, body } of rules(source)) {
      if (!/display:(?:inline-)?(?:flex|grid)/.test(body)) continue;
      for (const box of selectAll(sel.split(",").filter((s) => !s.includes("::")).join(",") || "none", document)) {
        const parts = DomUtils.getChildren(box).filter((n) => DomUtils.textContent(n).trim());
        const number = parts.some((n) => "attribs" in n && (n as unknown as { attribs: { class?: string } }).attribs.class === "nb");
        assert.ok(!number || parts.length === 1, page + ": " + sel + ": " + DomUtils.textContent(box).slice(0, 80));
      }
    }
  }
});

test("S6: a two-column table of names and values drops the labels on a narrow screen, and only such a table does", async () => {
  const rule = rules(await html("/samples/audit-report")).find((r) => r.body === "content:none;" && r.sel.startsWith("table"))!;
  const rows = rule.sel.replace(/>td::before$/, "");
  assert.notEqual(rows, rule.sel);
  const tables = new Map<string, number>();
  for (const page of await PAGES()) {
    const document = parseDocument(await html(page));
    for (const table of selectAll("table", document)) {
      const second = selectAll("thead th", table).map((th) => DomUtils.textContent(th))[1];
      const plain = selectAll("table.cols-2", document).includes(table) && ["Value", "Content"].includes(second);
      const hit = selectAll(rows, document).filter((tr) => DomUtils.getChildren(table).some((section) => DomUtils.getChildren(section).includes(tr))).length;
      assert.equal(hit, plain ? selectAll("tbody tr", table).length : 0, page);
      if (plain) tables.set(page, (tables.get(page) || 0) + 1);
    }
  }
  assert.equal(tables.get("/samples/audit-report"), 4);
});

test("F-1: the parity form does not colour a half-typed address before it says what is wrong with it", async () => {
  const all = rules(await html(PARITY));
  const border = (sel: string) => /border(?:-color)?:(?:1px solid )?(#[0-9A-F]{6})/i.exec(all.find((r) => r.sel === sel)!.body)![1];
  // Until 3.319.6 a rule for :user-invalid coloured the field, and this form had a second rule that took the colour away again.
  assert.deepEqual(all.filter((r) => r.sel.includes(":user-invalid")), []);
  assert.notEqual(border('.vform input[aria-invalid="true"]'), border(".vform input"));
});

test("S13: in More options the note under a field stands as far from the field as the label above it", async () => {
  const styles = rules(await html(PARITY));
  const body = (sel: string) => styles.filter((r) => r.sel === sel).map((r) => r.body).join("");
  const space = /margin:\S+ 0 (\S+);/.exec(body(".popts label"))![1];
  assert.equal(body(".popts input+p,.popts .verr+p"), `margin-top:${space};`);
  assert.match(body(".popts .verr"), /margin-bottom:0;/);
});

test("S17: the paragraph after a list of questions stands as far from the last answer as the next question would", async () => {
  const after: string[] = [];
  for (const page of await PAGES()) {
    const text = await html(page);
    if (!selectAll(".faq+p", parseDocument(text)).length) continue;
    after.push(page);
    const styles = rules(text);
    const body = (sel: string) => styles.filter((r) => r.sel === sel).map((r) => r.body).join("");
    const space = /margin:(\S+) 0 /.exec(body(".faq .q"))![1];
    assert.equal(body(".faq+p"), `margin-top:${space};`, page);
    // The rule only works when no later rule of the same weight sets the margin again.
    const order = styles.map((r) => r.sel);
    assert.ok(order.lastIndexOf(".faq+p") > order.lastIndexOf(".sec p"), page);
  }
  assert.deepEqual(after.sort(), ["/guides", "/services"]);
});

test("S18: an address that any site may read with GET, the site's own scripts apart, gives the same permission in its preflight, its 405 and its 429", async () => {
  const source = readFileSync(new URL("../src/worker.ts", import.meta.url), "utf8");
  const named = new Set([...source.matchAll(/pathLower === "(\/[^"]*)"/g)].map((m) => m[1]));
  const key = "/" + /const INDEXNOW_KEY = "([0-9a-f]{32})"/.exec(source)![1] + ".txt";
  named.add(key);
  for (const page of await PAGES()) named.add(page === "/" ? "/index.md" : page + ".md");
  const busy = { RATE_LIMITER: { limit: async () => ({ success: false }) } };
  const permission = async (path: string, method: string, env = {}) => {
    const answer = (await worker.fetch(new Request(new URL(path, "https://turva.dev"), { method, headers: { accept: "*/*" } }), env, {})) as Response;
    assert.equal(answer.status, env === busy ? 429 : method === "OPTIONS" ? 204 : method === "DELETE" ? 405 : 200, path + " " + method);
    return answer.headers.get("access-control-allow-origin");
  };
  const open: string[] = [];
  for (const path of named) {
    // The site's own scripts are parts of its pages, and a browser asks no preflight for a script element.
    const res = await get(path, "*/*");
    if (path.endsWith(".js") || res.status !== 200 || res.headers.get("access-control-allow-origin") !== "*") continue;
    open.push(path);
    assert.equal(await permission(path, "OPTIONS"), "*", path + " preflight");
    assert.equal(await permission(path, "DELETE"), "*", path + " 405");
    assert.equal(await permission(path, "GET", busy), "*", path + " 429");
  }
  const hash = /const PGP_WKD_HASH = "([a-z0-9]{32})"/.exec(source)![1];
  for (const file of ["policy", "hu/" + hash]) {
    const address = "https://openpgpkey.turva.dev/.well-known/openpgpkey/turva.dev/" + file;
    for (const method of ["GET", "OPTIONS", "DELETE"]) {
      assert.equal(await permission(address, method), "*", file + " " + method);
      const answer = (await worker.fetch(new Request(address, { method }), {}, {})) as Response;
      assert.equal(answer.headers.get("cross-origin-resource-policy"), "cross-origin", file + " " + method);
    }
    assert.equal(await permission(address, "GET", busy), "*", file + " 429");
  }
  // The mail policy on its own host gives no permission on GET, so its preflight gives none.
  for (const method of ["GET", "OPTIONS"]) assert.equal(await permission("https://mta-sts.turva.dev/.well-known/mta-sts.txt", method), null, "mail policy " + method);
  for (const path of [key, "/pgp-key.asc", "/pgp-key-v6.asc", "/favicon.svg", "/site.webmanifest", "/llms.txt", "/.well-known/mcp/server-card.json", "/tools.md"]) assert.ok(open.includes(path), path + " is read");
});

test("S20: an OPTIONS answer names the methods of the address in Allow, the same ones as its 405", async () => {
  const source = readFileSync(new URL("../src/worker.ts", import.meta.url), "utf8");
  const paths = new Set([...source.matchAll(/path(?:Lower|name) === "(\/[^"]*)"/g)].map((m) => m[1]));
  for (const page of await PAGES()) paths.add(page).add(page === "/" ? "/index.md" : page + ".md");
  for (const path of ["/no-such-page", "/.well-known/no-such-file", "/v1/no-such-route", "/v1/tasks/x", "/v1/tasks/x:cancel", "/api/acp/checkout_sessions/x", "/api/acp/checkout_sessions/x/complete"]) paths.add(path);
  const ask = async (path: string, method: string) => (await worker.fetch(new Request("https://turva.dev" + path, { method }), {}, {})) as Response;
  let answers = 0;
  for (const path of paths) {
    const options = await ask(path, "OPTIONS");
    if (options.status !== 204) { assert.ok([301, 308].includes(options.status), path + " redirects"); continue; }
    answers += 1;
    const refused = await ask(path, "DELETE");
    assert.ok(options.headers.get("allow"), path + " names its methods");
    // An ACP session that does not exist is a 404 for every method, so there is no list to compare with.
    if (refused.status !== 404) assert.equal(options.headers.get("allow"), refused.headers.get("allow"), path);
  }
  assert.ok(answers > 250, answers + " addresses are read");
});

test("S9: the guide on data that agents act on ends with the service that writes those limits", async () => {
  const guide = await visit("/guides/letting-agents-act-on-data");
  const next = guide.$(".pagefoot aside.next a")!;
  assert.equal(next.getAttribute("href"), "/services#agent-operations");
  assert.ok((await visit("/services")).$("#agent-operations"));
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { visit, type Page } from "../test-support/browser.ts";
import { CHECK, PARITY, PLAIN, filled, refused } from "../test-support/parity-form.ts";

// The listening report of 2026-12-26 (Orca with Firefox and Chromium): SR1 to SR3 are sentences that a screen reader read twice or too
// late. The order of the focus and the script, and what each of the two channels gives, was measured in Chromium, Firefox and WebKit
// against the Worker in workerd. A screen reader does not run here. Every test fails on 3.318.5.

const VALIDATOR = "/llms-txt-validator";
const SEND = 'main form button[type="submit"]';
const DROPPED = 'a[title="@"]';
const BACK = "Your entries are back in the form below.";

/** The ways in which a screen reader is given the line about the entries: with the notice that gets the focus, or as a live region. */
const ways = (p: Page) => [
  p.describedBy(p.$("#tool-notice")!).includes(p.text("#mpc-kept")!) ? "description" : "",
  p.$("#mpc-kept")!.getAttribute("role") === "status" ? "live region" : ""
].filter(Boolean);

test("SR1: the line about the entries is given to a screen reader once, in the way that is still to come", async () => {
  const lost = { url: PLAIN.url, md: PLAIN.md + "#top" };
  for (const [entry, line] of [[PLAIN, BACK], [lost, "The Markdown URL was not kept. Its field says what to do."]] as const) {
    // The script has run when the browser gives the notice the focus, and the notice is read with its description.
    const early = await refused(entry);
    assert.deepEqual([early.active, early.text("#mpc-kept"), ways(early)], ["tool-notice", line, ["description"]]);
    // The notice has been read when the script comes, and nothing reads its description again.
    const late = await refused(entry, { scriptsLate: true });
    assert.deepEqual([late.active, late.text("#mpc-kept"), ways(late)], ["tool-notice", line, ["live region"]]);
  }
  // A visitor who is in a field already keeps the focus, so the notice never gets it.
  const typing = await refused(PLAIN, { parsed: (p) => { p.click("#mpc-url"); p.type("https://turva.dev/"); } });
  assert.deepEqual([typing.active, typing.text("#mpc-kept"), ways(typing)], ["mpc-url", "Your other entries are back in the form below.", ["live region"]]);
  // The live region stands in the page before the script writes into it, because a region that comes with its text is often not read.
  const served = await refused(PLAIN, { noScripts: true });
  assert.deepEqual([served.$("#mpc-kept")!.getAttribute("role"), served.text("#mpc-kept")], ["status", ""]);
});

test("SR1: a notice that does not get the focus after all gives its line to the live region, and never to both", async () => {
  const notice = "#tool-notice", kept = "#mpc-kept";
  const gone: [string, (p: Page) => void][] = [
    ["the browser gives no focus", (p) => p.$(notice)!.removeAttribute("autofocus")],
    ["the visitor has taken the focus away before the script", (p) => { p.$(notice)!.focus(); p.$(notice)!.blur(); p.$(notice)!.removeAttribute("autofocus"); }]
  ];
  for (const [what, parsed] of gone) {
    const start = async () => {
      const p = await refused(PLAIN, { parsed });
      assert.deepEqual([p.active, p.text(kept), ways(p)], ["BODY", BACK, ["description"]], what);
      return p;
    };
    const p = await start(), height = p.$(kept)!.getBoundingClientRect().height, below = p.$("#mpc-url")!.getBoundingClientRect().top;
    p.tick(300);
    // The region is there first and its text comes after that. The form below does not move in between.
    assert.deepEqual([p.text(kept), p.$(kept)!.getAttribute("role"), p.describedBy(p.$(notice)!)], ["", "status", ""], what);
    assert.deepEqual([p.$(kept)!.getBoundingClientRect().height, p.$("#mpc-url")!.getBoundingClientRect().top], [height, below], what);
    p.tick(100);
    assert.deepEqual([p.text(kept), ways(p), p.$(kept)!.style.minHeight], [BACK, ["live region"], ""], what);
    p.tick(60000);
    assert.equal(p.text(kept), BACK, what);
    // An edit takes the line away for good, before the page has loaded, before the change, during it and after it.
    const soon = await refused(PLAIN, { parsed, placed: (q) => q.fill("#mpc-url", "https://turva.dev/guides") });
    soon.tick(60000);
    assert.deepEqual([soon.text(kept), soon.describedBy(soon.$(notice)!), soon.$(kept)!.style.visibility], ["", "", "hidden"], what);
    for (const wait of [100, 350, 1000]) {
      const q = await start();
      q.tick(wait);
      q.fill("#mpc-url", "https://turva.dev/guides");
      const room = q.$(kept)!.getBoundingClientRect().height;
      q.tick(60000);
      assert.deepEqual([q.text(kept), q.describedBy(q.$(notice)!), room, q.$(kept)!.getBoundingClientRect().height], ["", "", height, height], `${what}, an edit after ${wait} ms`);
    }
  }
  // The notice has had the focus. The line has been read with it and stays as it is, also when the focus moves on.
  const read = await refused(PLAIN);
  read.$("footer a")!.focus();
  read.tick(60000);
  assert.deepEqual([read.text(kept), ways(read)], [BACK, ["description"]]);
});

test("SR1: the line waits for a visitor who is in another tab or window while the page loads", async () => {
  const notice = "#tool-notice", kept = "#mpc-kept";
  const away = async (at: "tab" | "window", autofocus = false, scriptsLate = false) => {
    const p = await refused(PLAIN, { scriptsLate, parsed: (q) => { q.look(at); if (!autofocus) q.$(notice)!.removeAttribute("autofocus"); } });
    p.tick(60000);
    assert.deepEqual([p.text(kept), ways(p)], [BACK, ["description"]], at + ": nothing is said to a visitor who is not here");
    p.look("page");
    return p;
  };
  // A browser that gives no focus: the line is said shortly after the tab is shown.
  const shown = await away("tab");
  shown.tick(299);
  assert.deepEqual(ways(shown), ["description"]);
  shown.tick(101);
  assert.deepEqual([shown.text(kept), ways(shown)], [BACK, ["live region"]]);
  // The visitor looks in and goes away again before that.
  const again = await away("tab");
  again.tick(100);
  again.look("tab");
  again.tick(60000);
  assert.deepEqual(ways(again), ["description"]);
  again.look("page");
  again.tick(400);
  assert.deepEqual([again.text(kept), ways(again)], [BACK, ["live region"]]);
  // A browser that gives the focus when the tab is shown, and one that has given it to the notice of a window behind another one.
  const given = await away("tab");
  given.$(notice)!.focus();
  given.tick(60000);
  assert.deepEqual([given.active, given.text(kept), ways(given)], ["tool-notice", BACK, ["description"]]);
  // The script comes before the focus or after it: in both cases nobody has read the notice yet.
  for (const at of ["window", "tab"] as const) for (const late of [false, true]) {
    const behind = await away(at, true, late);
    behind.tick(60000);
    assert.deepEqual([behind.active, behind.text(kept), ways(behind)], ["tool-notice", BACK, ["description"]], `${at}, script late: ${late}`);
  }
  // The visitor comes back and edits at once.
  const edited = await away("tab");
  edited.fill("#mpc-url", "https://turva.dev/guides");
  edited.tick(60000);
  assert.deepEqual([edited.text(kept), edited.describedBy(edited.$(notice)!)], ["", ""]);
});

test("SR2: a stopped press gives its sentence once, with the field that gets the focus", async () => {
  const markdown = "The Markdown URL was not kept. Enter it again, or press Check parity again to use the page address.";
  const selector = "The CSS selector was not kept. Enter it again, or press Check parity again to use the default content area.";
  const query = PLAIN.url + "?sample=1", hash = PLAIN.md + "#top";
  for (const [entry, field, sentence] of [
    [{ url: PLAIN.url, md: hash }, "#mpc-markdownUrl", markdown],
    [{ url: PLAIN.url, sel: DROPPED }, "#mpc-selector", selector]
  ] as const) {
    const p = await refused(entry);
    assert.equal(await p.press(CHECK), null, field + ": the press is stopped");
    assert.deepEqual([p.active, p.text("#mpc-status")], [field.slice(1), ""], field);
    assert.ok(p.describedBy(p.$(field)!).endsWith(sentence), field + ": the sentence is read with the field");
  }
  // The Page URL is asked for by the status line instead, because its note comes with the press (SR15, 2026-12-28).
  const asked = await refused({ url: query, md: hash });
  assert.equal(await asked.press(CHECK), null);
  asked.tick(1000);
  assert.deepEqual([asked.active, asked.text("#mpc-status")], ["mpc-url", "Enter the Page URL first."]);
  assert.ok(!asked.describedBy(asked.$("#mpc-url")!).includes("Enter the Page URL first."));
  // Two fields are missing: the status names both, and the field that gets the focus names itself.
  const p = await refused({ url: PLAIN.url, md: hash, sel: DROPPED });
  assert.equal(await p.press(CHECK), null);
  assert.ok(p.text("#mpc-status")!.startsWith("The Markdown URL and the CSS selector were not kept."), p.text("#mpc-status")!);
  // One of them is given, and the status does not keep the sentence about both.
  p.fill("#mpc-markdownUrl", PLAIN.md);
  assert.equal(await p.press(CHECK), null);
  assert.deepEqual([p.active, p.text("#mpc-selector-err"), p.text("#mpc-status")], ["mpc-selector", selector, ""]);
});

test("SR2: Enter in the field that is missing is answered by the status, also the second time, because the focus does not move", async () => {
  const p = await refused({ url: PLAIN.url + "?sample=1", sel: DROPPED });
  p.$("#mpc-url")!.focus();
  assert.equal(await p.enter(), null);
  assert.deepEqual([p.active, p.text("#mpc-status")], ["mpc-url", "Enter the Page URL first."]);
  // The same sentence again is taken out first, because a live region says nothing about a text that has not changed.
  assert.equal(await p.enter(), null);
  assert.equal(p.text("#mpc-status"), "");
  p.tick(60);
  assert.equal(p.text("#mpc-status"), "Enter the Page URL first.");
  // An edit in that moment ends it.
  assert.equal(await p.enter(), null);
  p.fill("#mpc-url", "https://turva.dev/guides");
  p.tick(1000);
  assert.equal(p.text("#mpc-status"), "");
  p.fill("#mpc-url", PLAIN.url);
  assert.equal(await p.enter(), null, "the selector is asked about");
  assert.deepEqual([p.active, p.text("#mpc-status")], ["mpc-selector", ""], "the focus moves, so the field says it");
});

test("SR3: a page says in words that it is checking when the answer has taken a second, and the button says it at once", async () => {
  for (const [path, field, wrong, status, busy] of [
    [PARITY, "#mpc-url", "https://localhost/", "#mpc-status", "Checking. Both versions are being read and compared."],
    [VALIDATOR, "#vurl", "not a domain", "#vurl-status", "Checking. The file is being fetched and read."]
  ] as const) {
    const start = async () => {
      const p = path === PARITY ? await filled({ url: wrong }) : await visit(path);
      if (path === VALIDATOR) p.fill(field, wrong);
      assert.ok(await p.press(SEND), path + ": the form is sent");
      assert.deepEqual([p.text(status), p.text(SEND)!.split(" ")[0]], ["", "Checking"], path + ": at once");
      return p;
    };
    const p = await start();
    p.tick(999);
    assert.equal(p.text(status), "", path + ": nothing yet, so an answer that comes now is not followed by it");
    p.tick(1);
    assert.equal(p.text(status), busy, path);
    p.tick(29000);
    assert.ok(p.text(status)!.startsWith("The page could not confirm that the check finished."), path + ": the other timer still ends it");
    assert.ok(await p.press(SEND));
    assert.equal(p.text(status), "", path + ": the next press takes that sentence away at once");
    // The page is left, or the visitor goes on with the form, before the second has passed.
    for (const end of [(q: Page) => q.awayAndBack(), (q: Page) => q.fill(field, "turva.dev")]) {
      const q = await start();
      q.tick(500);
      end(q);
      q.tick(40000);
      assert.equal(q.text(status), "", path + ": nothing is said later");
    }
  }
  // What the status said before the press is not left there for the second.
  const p = await filled({});
  p.click("#mpc-example");
  assert.equal(p.text("#mpc-status"), "");
  p.tick(350);
  assert.ok(p.text("#mpc-status")!.includes("Press Check parity to run it."));
  assert.ok(await p.press(CHECK));
  assert.equal(p.text("#mpc-status"), "");
});

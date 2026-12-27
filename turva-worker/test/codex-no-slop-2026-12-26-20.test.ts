import { test } from "node:test";
import assert from "node:assert/strict";
import { LINE, visit } from "../test-support/browser.ts";
import { CHECK, PARITY, PLAIN, filled, refused } from "../test-support/parity-form.ts";

// Codex round 20 (S01 and S02) and the listening report of 2026-12-26 on 3.318.7 (SR9 and SR10). What a browser does with the focus and the
// window was measured in Chromium, Firefox and WebKit against the Worker in workerd. A screen reader does not run here.

const EXAMPLE = "The example address is in the Page URL field, and the other options are back to their defaults. Press Check parity to run it.";
const BUSY = "Checking. Both versions are being read and compared.";
const FIRST = "Enter the Page URL first.";

const FOLDS = [
  ["/legal", "#roles", 'nav.toc a[href="#roles"]'],
  ["/services", "#active-security-testing", 'main a[href$="#active-security-testing"]']
] as const;

test("S01: a step forward gives the button of a fold the focus only when half a row of its heading is in the window", async () => {
  for (const [path, row, link] of FOLDS) {
    // In this model the button is one line and the heading in it the next one, so the edge of the window is measured from the heading.
    for (const [past, seen] of [[0, true], [LINE / 2 - 1, true], [LINE / 2, false], [LINE - 2, false], [LINE, false]] as const) {
      const p = await visit(path);
      p.click(link);
      p.tick(100);
      p.back();
      p.tick(100);
      p.forward();
      p.scroll(`${row} h3`, past);
      p.tick(100);
      const text = p.$(`summary${row} + *`)!;
      const name = `${path}, ${past} px of the heading above the window`;
      assert.ok(p.focused === (seen ? p.$(row) : text), `${name}: ${p.active}`);
      assert.equal(text.getAttribute("tabindex"), seen ? null : "-1", name);
    }
  }
});

test("S01: a step back takes the focus from the button of a fold when only its edge is left in the window", async () => {
  for (const [path, row] of FOLDS) for (const [past, seen] of [[0, true], [LINE - 2, false]] as const) {
    // A place that was typed into the address bar leaves no link to go back to.
    const p = await visit(path);
    p.address(row);
    p.tick(100);
    p.$(row)!.focus();
    p.back();
    p.$(row)!.focus();
    p.scroll(`${row} h3`, past);
    p.tick(100);
    assert.equal(p.focused === p.$(row), seen, `${path}, ${past} px of the heading above the window: ${p.active}`);
  }
});

test("S02: the message of the example button comes 350 ms after the focus, in room that it has from the start", async () => {
  const p = await visit(PARITY);
  p.click("#mpc-example");
  const status = p.$("#mpc-status")!;
  const below = () => p.$("#how-to-use-it")!.getBoundingClientRect().top;
  // An empty line has a height of its own only while a sentence is on its way.
  assert.deepEqual([p.active, p.text("#mpc-status"), status.style.marginBottom], ["mpc-submit", "", "10px"]);
  assert.ok(status.style.minHeight);
  const before = below();
  p.tick(349);
  assert.equal(p.text("#mpc-status"), "");
  p.tick(1);
  assert.deepEqual([p.text("#mpc-status"), status.style.minHeight, status.style.marginBottom], [EXAMPLE, "", ""]);
  assert.equal(below(), before, "nothing below the line moves when the sentence comes");
});

test("S02: what the visitor does before the message comes drops it, and a move of the focus does not", async () => {
  const start = async () => { const p = await visit(PARITY); p.click("#mpc-example"); p.tick(200); return p; };
  const sent = await start();
  assert.ok(await sent.press(CHECK), "the example is checked");
  sent.tick(999);
  assert.equal(sent.text("#mpc-status"), "");
  sent.tick(1);
  assert.equal(sent.text("#mpc-status"), BUSY, "the line speaks of the check");
  const edited = await start();
  edited.fill("#mpc-url", "https://turva.dev/guides");
  const option = await start();
  option.click("#mpc-form details.popts > summary");
  option.click("#mpc-strict");
  const away = await start();
  away.awayAndBack();
  for (const [p, name] of [[edited, "an edit"], [option, "an option"], [away, "another page and back"]] as const) {
    p.tick(1000);
    assert.equal(p.text("#mpc-status"), "", name);
    assert.deepEqual([p.$("#mpc-status")!.style.minHeight, p.$("#mpc-status")!.style.marginBottom], ["", ""], name + ": the room goes too");
  }
  // A second press begins again, and the sentence comes once.
  const twice = await start();
  twice.click("#mpc-example");
  twice.tick(349);
  assert.equal(twice.text("#mpc-status"), "");
  twice.tick(1);
  assert.equal(twice.text("#mpc-status"), EXAMPLE);
  const gone = await start();
  gone.$("footer a")!.focus();
  gone.tick(150);
  assert.equal(gone.text("#mpc-status"), EXAMPLE, "the sentence is still true");
});

// Changed for SR13 (2026-12-27): the empty line stays, and every other time the sentence itself ends in a no-break space.
test("SR10 and SR13: the sentence that Enter asks for again leaves an empty line for a moment and is never the same text twice in a row", async () => {
  const p = await refused({ url: PLAIN.url + "?sample=1", sel: 'a[title="@"]' });
  p.$("#mpc-url")!.focus();
  assert.equal(await p.enter(), null);
  assert.equal(p.$("#mpc-status")!.textContent, FIRST, "the first press writes it at once");
  let last = FIRST;
  for (const press of [2, 3, 4, 5]) {
    const before = p.$("#mpc-example")!.getBoundingClientRect().top;
    assert.equal(await p.enter(), null, "press " + press);
    assert.equal(p.$("#mpc-status")!.textContent, "", "press " + press);
    assert.equal(p.$("#mpc-example")!.getBoundingClientRect().top, before, `press ${press}: nothing below moves`);
    p.tick(60);
    const now = p.$("#mpc-status")!.textContent;
    assert.equal(now, press % 2 ? FIRST : FIRST + "\u00a0", "press " + press);
    assert.notEqual(now, last, "press " + press);
    last = now;
    assert.equal(p.$("#mpc-example")!.getBoundingClientRect().top, before, `press ${press}: nothing below moves`);
  }
});

test("SR9: the heading of a finished result has the focus and names its section, in both tools", async () => {
  const parity = (await (await filled({ url: PLAIN.url })).press(CHECK))!;
  const form = await visit("/llms-txt-validator");
  form.fill("#vurl", "turva.dev");
  const validator = (await form.press("form button[type=submit]"))!;
  for (const [p, field, note] of [[parity, "#mpc-url", "#mpc-stale"], [validator, "#vurl", "#vurl-stale"]] as const) {
    const heading = p.$("#result")!, section = p.$(".answer")!;
    assert.deepEqual([heading.tagName, heading.getAttribute("tabindex"), p.active], ["H2", "-1", "result"], field);
    assert.ok(p.text("#result")!.startsWith("Result: "), field);
    // The section keeps its name, so it stays a landmark, and it is no stop of its own.
    assert.ok(heading.parentNode === section, field);
    assert.deepEqual([section.tagName, p.labelledBy(section), section.getAttribute("tabindex"), section.getAttribute("role")], ["SECTION", p.text("#result"), null, null], field);
    assert.deepEqual(p.dangling(), [], field);
    // An edit puts its note right below the heading.
    p.fill(field, "https://turva.dev/guides");
    assert.ok(heading.parentNode!.querySelector(`#result + ${note}`), field);
  }
});

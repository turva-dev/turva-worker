import { test } from "node:test";
import assert from "node:assert/strict";
import { visit } from "../test-support/browser.ts";
import { CHECK, PARITY, PLAIN, filled, refused } from "../test-support/parity-form.ts";

// Codex round 19 (R01) and the listening report of 2026-12-26 on 3.318.6 (SR6 and SR7). What a browser does with the focus and the window
// was measured in Chromium, Firefox and WebKit against the Worker in workerd, where 3.318.6 had all three faults. A screen reader does not
// run here.

const FIRST = "Enter the Page URL first.";
const DROPPED = 'a[title="@"]';

test("R01: a step forward that leaves the button of a fold out of the window gives the focus to the text behind it, where Enter does nothing", async () => {
  for (const [path, row, link] of [
    ["/legal", "#roles", 'nav.toc a[href="#roles"]'],
    ["/services", "#active-security-testing", 'main a[href$="#active-security-testing"]']
  ] as const) {
    const start = async (given: boolean) => {
      const p = await visit(path);
      p.click(link);
      p.tick(100);
      assert.ok(p.focused === p.$(row), `${path}: the link leads to the button`);
      p.back();
      p.tick(100);
      assert.ok(p.focused !== p.$(row), `${path}: the step back takes the focus from it`);
      p.forward();
      // Some browsers give the button the focus themselves.
      if (given) p.$(row)!.focus();
      return p;
    };
    for (const given of [false, true]) {
      // The browser takes the window back to where the visitor was reading, below the button or above it.
      for (const [at, side] of [["footer", "above"], ["h1", "below"]] as const) {
        const p = await start(given);
        p.scroll(at);
        p.tick(100);
        const box = p.$(row)!.getBoundingClientRect();
        assert.ok(side === "above" ? box.bottom <= 0 : box.top >= 800, `${path}: the button is ${side} the window`);
        // Enter would shut the fold on the button, and on the link that the step back gave the focus to it would move the window.
        // Not the heading: it is a part of the button, and Enter there shuts the fold in Chrome 156 (measured 2026-12-26).
        const text = p.$(`summary${row} + *`)!;
        assert.ok(p.focused === text && text.getAttribute("tabindex") === "-1" && !text.closest("summary"), `${path}, ${side}, given ${given}: ${p.active}`);
        p.$("footer a")!.focus();
        assert.equal(text.getAttribute("tabindex"), null, `${path}, ${side}, given ${given}: gone on`);
      }
      // A button in the window has the focus, as before, and Enter works there.
      const seen = await start(given);
      seen.scroll(row, -100);
      seen.tick(100);
      assert.ok(seen.focused === seen.$(row), `${path}, in the window, given ${given}: ${seen.active}`);
    }
    // What the visitor has gone to since keeps the focus.
    const gone = await start(false);
    gone.$("footer a")!.focus();
    gone.scroll("footer");
    gone.tick(100);
    assert.ok(gone.focused === gone.$("footer a"), `${path}, gone on: ${gone.active}`);
  }
});

// Changed for SR11 (2026-12-27): the note does not join the description when the focus leaves the field. It is the error message of the field.
test("SR7 and SR11: Enter in the empty Page URL field leaves the description of the field alone, and the note is its error message", async () => {
  const start = async () => {
    const p = await refused({ url: PLAIN.url + "?sample=1", sel: DROPPED });
    p.$("#mpc-url")!.focus();
    const hint = p.describedBy(p.$("#mpc-url")!);
    assert.ok(hint && !hint.includes(FIRST));
    for (const press of [1, 2]) {
      assert.equal(await p.enter(), null, "press " + press);
      p.tick(100);
      assert.deepEqual([p.active, p.text("#mpc-status"), p.text("#mpc-url-err")], ["mpc-url", FIRST, FIRST], "press " + press);
      assert.deepEqual([p.describedBy(p.$("#mpc-url")!), p.errorOf(p.$("#mpc-url")!), p.$("#mpc-url")!.getAttribute("aria-invalid")], [hint, FIRST, "true"], "press " + press);
    }
    return { p, hint };
  };
  // The focus leaves the field, and a visitor who comes back to it hears the note with it, once.
  const { p, hint } = await start();
  p.$("footer a")!.focus();
  assert.deepEqual([p.describedBy(p.$("#mpc-url")!), p.errorOf(p.$("#mpc-url")!)], [hint, FIRST]);
  // Changed for SR15 (2026-12-28): the button sends the visitor back to the field, whose description stays as it is, and the status line says
  // the sentence. The link with the note is away for that time, so that the sentence is not said twice.
  const button = await start();
  assert.equal(await button.p.press(CHECK), null);
  button.p.tick(350);
  const told = () => [button.p.active, button.p.text("#mpc-status"), button.p.describedBy(button.p.$("#mpc-url")!), button.p.errorOf(button.p.$("#mpc-url")!)];
  assert.deepEqual(told(), ["mpc-url", FIRST, button.hint, ""]);
  // Enter after that links the note as the error message, and the status line says the sentence.
  assert.equal(await button.p.enter(), null);
  button.p.tick(100);
  assert.deepEqual(told(), ["mpc-url", FIRST, button.hint, FIRST]);
  // An edit takes the note away with its link, and leaving the field does not bring it back.
  const edit = await start();
  edit.p.fill("#mpc-url", "https://turva.dev/guides");
  edit.p.$("footer a")!.focus();
  assert.deepEqual([edit.p.describedBy(edit.p.$("#mpc-url")!), edit.p.$("#mpc-url")!.getAttribute("aria-errormessage"), edit.p.text("#mpc-url-err")], [edit.hint, null, null]);
});

test("SR6: a status line that is empty when the page comes is a live region without a role, so it is no stop of its own", async () => {
  const form = await filled({}), validator = await visit("/llms-txt-validator");
  for (const [p, id] of [[form, "#mpc-status"], [validator, "#vurl-status"]] as const) {
    const line = p.$(id)!;
    assert.deepEqual(["role", "aria-live", "aria-atomic"].map((a) => line.getAttribute(a)), [null, "polite", "true"], id);
    assert.equal(p.text(id), "", id);
  }
  for (const path of [PARITY, "/llms-txt-validator"]) {
    const p = await visit(path);
    for (const e of p.$$("[role=status]")) assert.ok(e.textContent.trim(), `${path}: #${e.id} is an empty line with the status role`);
  }
});

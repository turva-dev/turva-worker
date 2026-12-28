import { test } from "node:test";
import assert from "node:assert/strict";
import { CHECK, PLAIN, refused } from "../test-support/parity-form.ts";

// SR15 (listening reports of 2026-12-28 on 3.319.2 and 3.319.5). Orca reads the description of a field again when it changes right before the
// focus comes to the field. So a press of the button leaves the description as it is, and the status line says the sentence once the focus has
// moved. A screen reader does not run here: with this script Orca 46.1 said the hint and the sentence once in Firefox and in Chromium.

const FIRST = "Enter the Page URL first.";
const NBSP = String.fromCharCode(160);
const OTHER = "https://turva.dev/guides";

async function start() {
  const p = await refused({ url: PLAIN.url + "?sample=1", sel: 'a[title="@"]' });
  const field = p.$("#mpc-url")!;
  const hint = p.describedBy(field);
  const press = async () => {
    assert.equal(await p.press(CHECK), null);
    p.tick(1000);
    return [p.active, p.$("#mpc-status")!.textContent, p.describedBy(field), p.errorOf(field), field.getAttribute("aria-invalid"), p.text("#mpc-url-err")];
  };
  return { p, field, hint, press };
}

test("SR15: the button leaves the description of the empty Page URL field alone, and the status line says the sentence on every press", async () => {
  const { hint, press } = await start();
  assert.ok(hint && !hint.includes(FIRST));
  for (const n of [1, 2, 3]) assert.deepEqual(await press(), ["mpc-url", n % 2 ? FIRST : FIRST + NBSP, hint, "", "true", FIRST], "press " + n);
});

test("SR15: a visitor who leaves the field and comes back hears the note as the error message of the field", async () => {
  const { p, field, hint, press } = await start();
  await press();
  p.$("footer a")!.focus();
  assert.deepEqual([p.describedBy(field), p.errorOf(field)], [hint, FIRST]);
  // The next press takes the link away again, so that the sentence is not said twice.
  assert.deepEqual(await press(), ["mpc-url", FIRST + NBSP, hint, "", "true", FIRST]);
});

test("SR15: Enter in the field and then the button, and the other way round, never change the description", async () => {
  const { p, field, hint, press } = await start();
  field.focus();
  assert.equal(await p.enter(), null);
  p.tick(1000);
  assert.deepEqual([p.$("#mpc-status")!.textContent, p.describedBy(field), p.errorOf(field)], [FIRST, hint, FIRST]);
  assert.deepEqual(await press(), ["mpc-url", FIRST + NBSP, hint, "", "true", FIRST]);
  assert.equal(await p.enter(), null);
  p.tick(1000);
  assert.deepEqual([p.$("#mpc-status")!.textContent, p.describedBy(field), p.errorOf(field)], [FIRST, hint, FIRST]);
});

test("SR15: an edit takes the note away, and leaving the field does not bring it back", async () => {
  const { p, field, hint, press } = await start();
  await press();
  p.fill("#mpc-url", OTHER);
  p.$("footer a")!.focus();
  assert.deepEqual([p.describedBy(field), field.getAttribute("aria-errormessage"), field.getAttribute("aria-invalid"), p.text("#mpc-url-err"), p.$("#mpc-status")!.textContent], [hint, null, null, null, ""]);
});

test("SR15: the sentence comes 350 ms after the focus, and Enter in the field before that says it at once", async () => {
  const { p } = await start();
  const line = () => p.$("#mpc-status")!.textContent;
  assert.equal(await p.press(CHECK), null);
  assert.deepEqual([p.active, line()], ["mpc-url", ""]);
  p.tick(349);
  assert.equal(line(), "");
  p.tick(1);
  assert.equal(line(), FIRST);
  // The first sentence of this press has not come yet, so it is not a repeat.
  const early = await start();
  assert.equal(await early.p.press(CHECK), null);
  assert.equal(await early.p.enter(), null);
  assert.equal(early.p.$("#mpc-status")!.textContent, FIRST);
  early.p.tick(1000);
  assert.equal(early.p.$("#mpc-status")!.textContent, FIRST);
});

test("SR15: an edit right after the press drops a sentence that is still to come", async () => {
  const { p } = await start();
  assert.equal(await p.press(CHECK), null);
  p.fill("#mpc-url", OTHER);
  p.tick(1000);
  assert.equal(p.$("#mpc-status")!.textContent, "");
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { visit } from "../test-support/browser.ts";
import { CHECK, PLAIN, filled } from "../test-support/parity-form.ts";

// SR14 and SR16 of the listening reports of 2026-12-27 and 2026-12-28 (site 3.319.5). A screen reader does not run here. Orca leaves out a
// sentence that is the same as the last one it got from a live region, so what is tested is that the page never writes the same text twice
// in a row. The listening test with Orca heard the sentence on every press, in Firefox and in Chromium.

const COPIED = "The JSON report is copied.";
const SAVED = "The JSON report download was requested as markdown-parity-report.json. Check your downloads.";
const BUSY = "Checking. The file is being fetched and read.";
const NBSP = String.fromCharCode(160);

async function finished() {
  const p = (await (await filled({ url: PLAIN.url })).press(CHECK))!;
  const push = async (button: string) => {
    p.click(button);
    await p.settle();
    p.tick(1000);
    return p.$("#mpc-json-status")!.textContent;
  };
  return { p, push };
}

test("SR14: Copy JSON says its sentence again on every press, and never as the same text twice in a row", async () => {
  const { push } = await finished();
  for (const press of [1, 2, 3, 4, 5]) assert.equal(await push("#mpc-copy"), press % 2 ? COPIED : COPIED + NBSP, "press " + press);
});

test("SR14: an edit between two presses empties the line, and the sentence after it is still another text", async () => {
  const { p, push } = await finished();
  assert.equal(await push("#mpc-copy"), COPIED);
  p.fill("#mpc-url", "https://turva.dev/guides");
  assert.equal(p.$("#mpc-json-status")!.textContent, "");
  assert.equal(await push("#mpc-copy"), COPIED + NBSP);
});

test("SR14: the sentences of Copy JSON and Save JSON share the line, and one after the other needs no mark", async () => {
  const { push } = await finished();
  // Save JSON makes and releases an object URL, which workerd does not have. The address is not part of this test.
  const { createObjectURL, revokeObjectURL } = URL;
  URL.createObjectURL = () => "blob:sr14";
  URL.revokeObjectURL = () => {};
  try {
    assert.deepEqual([await push("#mpc-copy"), await push("#mpc-save"), await push("#mpc-save"), await push("#mpc-copy")], [COPIED, SAVED, SAVED + NBSP, COPIED]);
  } finally {
    URL.createObjectURL = createObjectURL;
    URL.revokeObjectURL = revokeObjectURL;
  }
});

test("SR16: the validator says that it is checking again when the address is edited during a check and sent again", async () => {
  const p = await visit("/llms-txt-validator");
  for (const press of [1, 2, 3]) {
    p.fill("#vurl", press % 2 ? "turva.dev" : "turva.dev/");
    assert.equal(p.$("#vurl-status")!.textContent, "", "press " + press);
    assert.ok(await p.press("form button[type=submit]"), "press " + press);
    p.tick(1000);
    assert.equal(p.$("#vurl-status")!.textContent, press % 2 ? BUSY : BUSY + NBSP, "press " + press);
  }
});

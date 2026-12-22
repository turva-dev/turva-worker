import { test } from "node:test";
import assert from "node:assert/strict";
import { LIMITED, OPEN, visit, type Page } from "../test-support/browser.ts";

// Codex round 10 J01: the parity script is deferred, so a visitor can click a field and type before it runs. The rest of the typing
// must not land in another field, which would also clear that field's "not kept" warning. The first repair moved the focus back
// after the browser's jump to #result, and round 11 (K01) found the gap between the two. Since then a refused page has no #result
// and the script moves no focus while the page loads. The pages here are the served ones, opened by a press of the form before;
// an address typed over the load is followed in codex-no-slop-2026-12-22-11.test.ts.

const DOWN = { ...OPEN, PARITY_LIMITER: { limit: async () => { throw new Error("down"); } } };
const OPTIONS = "#mpc-form details.popts > summary";

async function refused(env: object, visitor: { parsed?: (p: Page) => void; placed?: (p: Page) => void } = {}) {
  const form = await visit("/markdown-parity-check");
  form.fill("#mpc-url", "https://turva.dev/tools");
  form.click(OPTIONS);
  form.fill("#mpc-selector", 'main:not([title="@"])');
  return (await form.press("#mpc-submit", { env, ...visitor }))!;
}

test("J01: the 429 and the 503 refusal of the parity POST both give the entries back", async () => {
  for (const [env, status] of [[LIMITED, 429], [DOWN, 503]] as const) {
    const p = await refused(env);
    assert.equal(p.status, status);
    assert.equal(p.$("#mpc-form")!.getAttribute("data-refused"), "1");
    assert.equal(p.$("#mpc-url")!.value, "https://turva.dev/tools");
    assert.equal(p.$("#mpc-selector")!.getAttribute("aria-invalid"), "true", "the selector is owed");
  }
});

test("J01: text typed over the load into the field that is owed is whole, and the field is owed no more", async () => {
  const p = await refused(LIMITED, {
    parsed: (q) => { q.click(OPTIONS); q.click("#mpc-selector"); q.type("ma"); },
    placed: (q) => q.type("i")
  });
  p.type("n");
  assert.equal(p.lost, "");
  assert.equal(p.$("#mpc-selector")!.value, "main");
  assert.equal(p.$("#mpc-selector")!.getAttribute("aria-invalid"), null);
  assert.equal(p.$("#mpc-url")!.value, "https://turva.dev/tools");
  assert.equal((await p.press("#mpc-submit", { env: OPEN }))!.status, 200, "the first press is sent");
});

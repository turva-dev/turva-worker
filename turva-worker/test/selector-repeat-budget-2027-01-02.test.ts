import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "../src/worker.ts";

// The selector budget of the hosted parity check: in one compound selector, the tokens between two combinators, each pseudo-class
// without an argument after the first adds 6, those inside its arguments included. The tests read what is refused before any
// page is fetched and never a limit in milliseconds.

const limiter = { async limit() { return { success: true }; } };
const UNFETCHED = { html: { kind: "url", bytes: 0 }, markdown: { kind: "url", bytes: 0 } };
const TAIL = " * * ~ * * * *";

async function check(selector: string) {
  const init = { method: "POST", headers: { accept: "application/json", "content-type": "application/json", "cf-connecting-ip": "203.0.113.9" }, body: JSON.stringify({ url: "https://turva.dev/guides/llms-txt", selector }) };
  const res = await worker.fetch(new Request("https://turva.dev/markdown-parity-check", init), { PARITY_LIMITER: limiter });
  return { status: res.status, report: JSON.parse(await res.text()) };
}
async function refused(selector: string) {
  const { status, report } = await check(selector);
  assert.equal(status, 422, selector);
  assert.match(report.summary.error, /^This selector's total cost is more than 24, .*each pseudo-class without an argument after the first adds 6\. Pseudo-classes inside an argument in that compound selector count too\. /, selector);
  assert.deepEqual(report.sources, UNFETCHED, selector + " must be refused before any page is fetched");
}
async function fetched(selector: string) {
  const { report } = await check(selector);
  assert.equal(report.sources.html.status, 200, selector + " -> " + report.summary.error);
}

test("a pseudo-class repeated in one compound selector is refused before any fetch", async () => {
  await refused("div:only-child:only-child " + ":only-of-type".repeat(20) + TAIL);
  for (const name of ["only-of-type", "first-of-type", "last-of-type", "only-child", "first-child", "last-child", "empty", "root"]) {
    await refused("div " + (":" + name).repeat(6) + TAIL);
  }
  // Different names, upper case, the arguments of :not() and :is(), and :parent, which css-select expands, count the same way.
  await refused("div :first-of-type:last-of-type:only-child:only-of-type:first-child:last-child" + TAIL);
  await refused("div " + ":ONLY-OF-TYPE".repeat(4) + TAIL);
  await refused("div " + ":not(:only-of-type)".repeat(6) + TAIL);
  await refused("div " + ":is(:only-of-type)".repeat(6) + TAIL);
  await refused("div :is(" + ":only-of-type".repeat(6) + ")" + TAIL);
  await refused("div :not(" + ":only-of-type".repeat(6) + ")" + TAIL);
  await refused("div " + ":parent".repeat(4) + TAIL);
});

test("the price ends at the same place: three in one compound run in the longest chain and four do not", async () => {
  await fetched("div " + ":only-of-type".repeat(3) + " * * ~ * * *");
  await refused("div " + ":only-of-type".repeat(4) + " * * ~ * * * *");
  // Each compound is priced on its own: four in one cost 18 more, and two in each of two compounds cost 12.
  await fetched("div:first-child:last-child p:first-child:last-child");
});

test("a single use per compound and the ordinary combinations still run", async () => {
  for (const selector of [
    "li:first-child",
    "ul li:first-child, ol li:first-child, nav a:last-child",
    "main > article:first-of-type > p:first-child",
    "li:first-child:last-child",
    "p:not(:empty):first-child",
    "p:empty",
    "h1:first-child + p:last-child ~ ul:only-of-type",
    "tr:not(:first-child):not(:last-child) td:first-child",
    ":is(:first-child, :last-child) a",
    "input:disabled:required",
    ":first-child > :first-child > :first-child > :first-child > :first-child > :first-child",
  ]) await fetched(selector);
});

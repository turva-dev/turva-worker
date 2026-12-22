import { test } from "node:test";
import assert from "node:assert/strict";
import { parse, type Selector } from "css-what";
import worker from "../src/worker.ts";
import { loadInternals } from "../test-support/load-internals.ts";

// The hosted parity check bounds the cost of a CSS selector with a total budget (Tek-1016, K18). css-select replaces an alias, a
// pseudo-class without an argument such as :disabled, with a longer selector when it compiles, and the budget counted the alias as
// nothing. The tests read what is refused before any page is fetched and never a limit in milliseconds.

const { PARITY_ALIAS_COST } = loadInternals<{ PARITY_ALIAS_COST: Map<string, number> }>(["PARITY_ALIAS_COST"]);
// The package exports only its main entry, so the table is read from the installed file.
const { aliases: ALIASES } = await import(new URL("../node_modules/css-select/dist/pseudo-selectors/aliases.js", import.meta.url).href) as { aliases: Record<string, string> };
const limiter = { async limit() { return { success: true }; } };
const UNFETCHED = { html: { kind: "url", bytes: 0 }, markdown: { kind: "url", bytes: 0 } };

async function check(selector: string) {
  const init = { method: "POST", headers: { accept: "application/json", "content-type": "application/json", "cf-connecting-ip": "203.0.113.9" }, body: JSON.stringify({ url: "https://turva.dev/guides/llms-txt", selector }) };
  const res = await worker.fetch(new Request("https://turva.dev/markdown-parity-check", init), { PARITY_LIMITER: limiter });
  return { status: res.status, report: JSON.parse(await res.text()) };
}
async function refused(selector: string) {
  const { status, report } = await check(selector);
  assert.equal(status, 422, selector);
  assert.match(report.summary.error, /^This selector's total cost is more than 24, /, selector);
  assert.deepEqual(report.sources, UNFETCHED, selector + " must be refused before any page is fetched");
}
async function fetched(selector: string) {
  const { report } = await check(selector);
  assert.equal(report.sources.html.status, 200, selector + " -> " + report.summary.error);
}

// The budget's rule applied to the selector css-select puts in an alias's place, with the aliases inside it expanded too.
function cost(list: Selector[][]): number {
  let sum = 0;
  for (const sequence of list) {
    sum += 1;
    for (const token of sequence) {
      if (token.type === "descendant" || token.type === "sibling") sum += 1;
      else if (token.type === "pseudo" && Array.isArray(token.data)) sum += cost(token.data);
      else if (token.type === "pseudo" && Object.hasOwn(ALIASES, token.name)) sum += cost(parse(ALIASES[token.name]));
    }
  }
  return sum;
}
const branches = (part: string, n: number, tail: string) => ":is(" + Array(n).fill(part).join(",") + ")" + tail;

test("the alias costs are those of the installed css-select, name for name", () => {
  const expected = Object.fromEntries(Object.keys(ALIASES).map((name) => [name, cost(parse(ALIASES[name]))]));
  assert.ok(Object.keys(expected).length > 0);
  assert.deepEqual(Object.fromEntries(PARITY_ALIAS_COST), expected);
});

test("a selector whose aliases expand past the budget is refused before any fetch", async () => {
  for (const name of ["disabled", "enabled", "header", "input", "required", "link", "any-link", "read-write", "optional", "button"]) {
    await refused(branches(":" + name, 15, " * * * ~ * * * *"));
  }
  // Upper case, an alias inside :not(), and a comma list reach the same count.
  await refused(branches(":DISABLED", 2, ""));
  await refused("main:not(:enabled) p");
  await refused("input:disabled, select:disabled");
});

test("the budget ends at the same place with an alias in the selector: 24 runs and 25 does not", async () => {
  await fetched("main input:enabled");
  await refused("main form input:enabled");
});

test("a single alias and a pseudo-class that is no alias still run", async () => {
  for (const selector of ["a:any-link", "a:link", "input:disabled", "input:enabled", "h1:header", "p:empty", "main p:first-of-type", ":is(z,z,z,z,z,z,z,z,z,z,z,z,z,z,z) * * * ~ * * * *"]) await fetched(selector);
});

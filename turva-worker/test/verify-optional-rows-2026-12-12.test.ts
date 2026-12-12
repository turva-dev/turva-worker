import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { optionalRowProblems } from "../../tools/verify-helpers.mts";

// K18 of the ChatGPT deep read of 2026-12-12 (R21, P3). tools/verify.mts used to check the rows that exist in the
// linked evidence JSON, so a recording that lacked one of the five optional rows still passed. The helper now
// requires every optional row named in facts.json pageShape to be present with the status pass. The fixture is the
// real evidence file the gate reads, so a change of either file shows up here.

const FACTS = JSON.parse(readFileSync(new URL("../../tools/facts.json", import.meta.url), "utf8"));
const OPTIONAL: string[] = FACTS.agentReadiness.isitagentready.pageShape.optional;
const dir = new URL("../public/evidence/", import.meta.url);
const file = readdirSync(dir).filter((f) => /^isitagentready-turva-dev-\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort().pop()!;
const EV = JSON.parse(readFileSync(new URL(file, dir), "utf8"));

type Row = { g: string; n: string; s: unknown };
const rowsOf = (ev: any): Row[] =>
  Object.entries(ev.checks as Record<string, any>).flatMap(([g, v]) =>
    Object.entries(v as Record<string, any>).map(([n, x]) => ({ g, n, s: x && x.status })));
const without = (name: string): Row[] => rowsOf(EV).filter((r) => r.n !== name);
const withStatus = (name: string, status: string): Row[] => rowsOf(EV).map((r) => (r.n === name ? { ...r, s: status } : r));

test("K18: facts.json names the five optional rows", () => {
  assert.deepEqual([...OPTIONAL].sort(), ["authMd", "oauthDiscovery", "oauthProtectedResource", "personalAgentProtocol", "searchForAgents"]);
});

test("K18: the recorded evidence file has every optional row passing", () => {
  assert.deepEqual(optionalRowProblems(rowsOf(EV), OPTIONAL), []);
});

for (const name of ["searchForAgents", "personalAgentProtocol", "oauthDiscovery", "oauthProtectedResource", "authMd"]) {
  test(`K18: a recording without the optional row ${name} is red`, () => {
    const problems = optionalRowProblems(without(name), OPTIONAL);
    assert.deepEqual(problems, [`${name}=missing`]);
  });
  test(`K18: the optional row ${name} in state fail is red`, () => {
    const problems = optionalRowProblems(withStatus(name, "fail"), OPTIONAL);
    assert.deepEqual(problems, [`${name}=fail`]);
  });
}

test("K18: an optional row in state neutral or with no status is red", () => {
  assert.deepEqual(optionalRowProblems(withStatus("authMd", "neutral"), OPTIONAL), ["authMd=neutral"]);
  assert.deepEqual(optionalRowProblems(withStatus("authMd", undefined as unknown as string), OPTIONAL), ["authMd=undefined"]);
});

test("K18: an empty recording lists all five optional rows as missing", () => {
  assert.equal(optionalRowProblems([], OPTIONAL).length, 5);
});

test("K18: tools/verify.mts calls the helper and prints the optional rows it found wrong", () => {
  const v = readFileSync(new URL("../../tools/verify.mts", import.meta.url), "utf8");
  assert.match(v, /optionalRowProblems\(/);
  assert.match(v, /optional rows not passing:/);
});

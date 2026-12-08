import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { servicePrerequisiteProblems, advisoryExitProblems, machineSurfaceProblems } from "../../tools/verify-helpers.mts";

// K20 and K1 of the OpenAI December 4 outside read (2026-12-07). The fixtures hold the sentences of the services
// page as site 3.284.0 (turva-worker e50f5fe9) served them, so each red case fails on the old text and passes on the
// fixed text. The vocabulary and its limits are named in tools/verify-helpers.mts.

const FACTS = JSON.parse(readFileSync(new URL("../../tools/facts.json", import.meta.url), "utf8"));
const ALIASES = { "audit-fixes": ["correction add-on"], "active-security-testing": ["active security testing"] };
const ADDONS = [...FACTS.bundledImplementation, ...FACTS.quotedAddOns];

const ADDON_LINES = [
  "Active security testing is an add-on to an audit, priced by quote for each written scope.",
  "The correction add-on covers the complete fix list. It is sold only with the audit, with its report, or after the report.",
].join("\n");
const OLD_IMPL = "The audit comes first, so I understand the work before it starts. New agent-ready infrastructure is scoped in days too.";
const OLD_ADVISORY = "I need the audit baseline, your priority questions, a named written contact and the URLs and release notes for each requested change review.";
const NEW_IMPL = "The audit usually comes first, so I understand the work before it starts. Without one, I start from a measured baseline of your own, such as a dated scan with the same scanner and profile. New agent-ready infrastructure is scoped in days too.";
const NEW_ADVISORY = "I need either the turva audit baseline or your own measured baseline, such as a dated scan with the same scanner and profile, plus your priority questions, a named written contact and the URLs and release notes for each requested change review.";

const run = (text: string, statements = true) => servicePrerequisiteProblems(text, FACTS.services, ADDONS, ALIASES, statements);

test("K20: the 3.284.0 sentence 'The audit comes first' is red", () => {
  const r = run(ADDON_LINES + "\n" + OLD_IMPL);
  assert.equal(r.problems.length, 1);
  assert.match(r.problems[0], /audit a hard prerequisite/);
});

test("K20: the 3.284.0 sentence 'I need the audit baseline' is red", () => {
  const r = run(ADDON_LINES + "\n" + OLD_ADVISORY);
  assert.equal(r.problems.length, 1);
  assert.match(r.problems[0], /I need the audit baseline/);
});

test("K20: the fixed sentences are green", () => {
  assert.deepEqual(run(ADDON_LINES + "\n" + NEW_IMPL + "\n" + NEW_ADVISORY).problems, []);
});

test("K20 control: recommendation wording passes", () => {
  for (const s of [
    "We recommend that the audit comes first.",
    "Work usually starts with the audit and I need the audit baseline for it.",
    "The audit typically comes first.",
    "I need the audit baseline, which I normally take from the report.",
  ]) assert.deepEqual(run(ADDON_LINES + "\n" + s).problems, [], s);
});

test("K20: other hard-prerequisite forms are red, and an add-on line is exempt", () => {
  for (const s of [
    "Advisory requires the audit.",
    "Implementation days are bought only after an audit.",
    "Advisory is sold only with the audit.",
  ]) assert.equal(run(ADDON_LINES + "\n" + s).problems.length, 1, s);
  assert.deepEqual(run(ADDON_LINES + "\nThe correction add-on is sold only with the audit.").problems, []);
});

test("K20: an add-on with requires must state its prerequisite on the services page", () => {
  const r = run("Active security testing is offered.\nThe correction add-on covers the fix list.");
  assert.equal(r.problems.length, 2);
  assert.match(r.problems.join(" "), /audit-fixes requires audit/);
  assert.match(r.problems.join(" "), /active-security-testing requires audit/);
  assert.equal(run("Nothing here.", false).problems.length, 0);
});

const ADV_OLD = [
  "- [Monthly advisory, €3,000, minimum three months](https://buy.stripe.com/x)",
  '      "description": "Monthly advisory (€3,000 / 3421 USDC)",',
  '    imageAlt: "services card: Advisory 3,000 euros per month, implementation 1,500 euros per day."',
].join("\n");
const ADV_NEW = [
  "- [Monthly advisory, €3,000, minimum three months](https://buy.stripe.com/x). You can end the retainer by email during the first month if you are not satisfied.",
  '      "description": "Monthly advisory (€3,000 / 3421 USDC), minimum three months, which can be ended by email during the first month if you are not satisfied",',
  '    imageAlt: "services card: Advisory 3,000 euros per month, which can be ended in the first month if you are not satisfied."',
].join("\n");

test("K1: three lines of 3.284.0 that state the Advisory price without the first-month exit are red", () => {
  const r = advisoryExitProblems(ADV_OLD, FACTS.prices.advisory);
  assert.equal(r.read, 3);
  assert.equal(r.problems.length, 3);
});

test("K1: the fixed lines are green, and a line without the advisory word or another figure is not read", () => {
  assert.equal(advisoryExitProblems(ADV_NEW, FACTS.prices.advisory).problems.length, 0);
  assert.equal(advisoryExitProblems("**€3,000. Per month. Minimum three months.**\nAdvisory for €13,000 a month.", FACTS.prices.advisory).read, 0);
});

// Outside read 2026-12-08, S52: the gate reads the exit and its condition, not the words "first month" alone.
test("S52: a line that names the first month without an exit, or an exit without the condition, is red", () => {
  const billed = "Advisory 3,000 euros per month. The first month is billed up front.";
  const noCondition = "Advisory 3,000 euros per month, which can be ended by email in the first month.";
  const r = advisoryExitProblems(billed + "\n" + noCondition, FACTS.prices.advisory);
  assert.equal(r.read, 2);
  assert.equal(r.problems.length, 2);
  const card = "Advisory 3,000 euros per month, three month minimum. End it by email in the first month if not satisfied and only the first month is charged.";
  assert.equal(advisoryExitProblems(card, FACTS.prices.advisory).problems.length, 0);
});

const MS_OLD = [
  '        { "name": "Audit", "price": 4300, "unit": "fixed" },',
  '    "typical_response_time": "P1D",',
  '    "languages": ["en", "fi"],',
].join("\n");
const MS_NEW = [
  '        { "name": "Audit", "price": 4300, "unit": "fixed", "duration": "2 weeks", "duration_from": "agreed written kickoff" },',
  '    "typical_response_time": "P1D",',
  '    "typical_response_time_note": "One business day, Monday to Friday excluding Finnish public holidays, and not calendar days.",',
  '    "languages": ["en", "fi"],',
].join("\n");

test("K16: the UCP Audit item without a delivery time and the registration record P1D without its note are red", () => {
  const r = machineSurfaceProblems(MS_OLD);
  assert.equal(r.auditItems, 1);
  assert.equal(r.p1d, 1);
  assert.equal(r.problems.length, 2);
});

test("K16: the fixed lines are green", () => {
  assert.deepEqual(machineSurfaceProblems(MS_NEW).problems, []);
});

test("K20 and K1: verify.mts calls both helpers", () => {
  const v = readFileSync(new URL("../../tools/verify.mts", import.meta.url), "utf8");
  assert.match(v, /servicePrerequisiteProblems\(svc,/);
  assert.match(v, /advisoryExitProblems\(src\.worker\.text,/);
});

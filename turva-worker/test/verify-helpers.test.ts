import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { generateKeyPairSync } from "node:crypto";
import {
  scopeListsAgree, parseScopeList, readmeMeasurementDates, homeRequiresMatches, markdownTwinProblem,
  htmlTwinProblem, jwkToEd25519Key, isRealIsoDate, headersFileProblems, rateAge, pricedSurfaceProblems,
} from "../../tools/verify-helpers.mts";

// Regression tests for the Sol repo-read items WL-24 to WL-29 (Tek-578, session S2): the
// comparisons that tools/verify.mts makes on turva's own surfaces. Each test fails when the
// matching fix in tools/verify-helpers.mts is reverted. The last block checks that verify.mts
// still calls every helper, so a revert of the wiring is caught as well.

// ---------------------------------------------------------------- WL-24

test("WL-24: two scope lists of the same length and different values do not agree", () => {
  assert.equal(scopeListsAgree(['"a", "b", "c"', '"a", "b", "d"']).ok, false);
});

test("WL-24: a duplicated scope value is refused and the unique count is the parsed count", () => {
  assert.deepEqual(parseScopeList('"a", "b", "a"').duplicates, ["a"]);
  assert.equal(scopeListsAgree(['"a", "b", "a"', '"a", "b", "a"']).ok, false);
  const ok = scopeListsAgree(['"a", "b", "c"', '"c", "b", "a"']);
  assert.equal(ok.ok, true);
  assert.equal(ok.count, 3);
});

test("WL-24: one list, three lists and an empty list are not an agreement", () => {
  assert.equal(scopeListsAgree(['"a"']).ok, false);
  assert.equal(scopeListsAgree(['"a"', '"a"', '"a"']).ok, false);
  assert.equal(scopeListsAgree(["", ""]).ok, false);
});

// ---------------------------------------------------------------- WL-25

const README = [
  "The reference build recorded 100/100, Level 5 on [isitagentready.com](https://isitagentready.com/) on 2026-10-21. A fork needs its own checks.",
  "",
  "Measured on 2026-10-20: all 24 categories passed on Hardenize and 98/100 on Internet.nl.",
].join("\n");

test("WL-25: each README date is read from its own sentence", () => {
  const d = readmeMeasurementDates(README);
  assert.equal(d.scannerDate, "2026-10-21");
  assert.equal(d.securityDate, "2026-10-20");
  assert.ok(d.securityLine.includes("Internet.nl"));
});

test("T-1: the README's scanner result is read from its own sentence, not from the table under it", () => {
  const table = README + "\n\n| Discoverability | 100/100 | Level 5 |";
  assert.equal(readmeMeasurementDates(table).scannerResult, "100/100, Level 5");
  assert.equal(readmeMeasurementDates(table.replace("recorded 100/100", "recorded 90/100")).scannerResult, "90/100, Level 5");
  assert.equal(readmeMeasurementDates("| Discoverability | 100/100 | Level 5 |").scannerResult, null);
});

test("WL-25: a date that appears only in the other claim's sentence is not borrowed", () => {
  // The scanner sentence carries 2026-10-19; 2026-10-21 appears only in the security sentence.
  const swapped = README.replace("on 2026-10-21.", "on 2026-10-19.").replace("Measured on 2026-10-20", "Measured on 2026-10-21");
  const d = readmeMeasurementDates(swapped);
  assert.notEqual(d.scannerDate, "2026-10-21");
  assert.equal(d.scannerDate, "2026-10-19");
  // No anchored scanner sentence at all: the date is absent, whatever else the file contains.
  assert.equal(readmeMeasurementDates("Measured on 2026-10-21: all 24 categories passed.").scannerDate, null);
});

// ---------------------------------------------------------------- WL-26

const SERVICES = [{ id: "audit", name: "Audit" }, { id: "shopify", name: "Shopify agent storefront check" }];

test("WL-26 (K16): the required service must be the exact service id, not the display name or any other service", () => {
  assert.equal(homeRequiresMatches(SERVICES, "audit", "audit"), true);
  assert.equal(homeRequiresMatches(SERVICES, "audit", "Audit"), false);
  assert.equal(homeRequiresMatches(SERVICES, "audit", "Shopify agent storefront check"), false);
  assert.equal(homeRequiresMatches(SERVICES, "audit", "Implementation"), false);
  assert.equal(homeRequiresMatches(SERVICES, "unknown", "Audit"), false);
  assert.equal(homeRequiresMatches(SERVICES, "audit", undefined), false);
});

// ---------------------------------------------------------------- WL-27

test("WL-27: a Markdown twin must answer exactly 200", () => {
  assert.equal(markdownTwinProblem("/x", 200), null);
  assert.match(markdownTwinProblem("/x", 206) || "", /HTTP 206/);
  assert.match(markdownTwinProblem("/x", 404) || "", /HTTP 404/);
});

test("WL-27: the HTML side needs 200 and an HTML content type before the h1 compare", () => {
  assert.equal(htmlTwinProblem("/x", 200, "text/html; charset=utf-8"), null);
  assert.match(htmlTwinProblem("/x", 404, "text/html") || "", /HTTP 404/);
  assert.match(htmlTwinProblem("/x", 500, "text/html") || "", /HTTP 500/);
  assert.match(htmlTwinProblem("/x", 200, "text/markdown") || "", /content-type/);
  assert.match(htmlTwinProblem("/x", 200, null) || "", /content-type none/);
});

// ---------------------------------------------------------------- WL-28

test("WL-28: the key is built from a JWK that declares OKP, Ed25519 and EdDSA", () => {
  const jwk = generateKeyPairSync("ed25519").publicKey.export({ format: "jwk" }) as { kty: string; crv: string; x: string };
  const key = jwkToEd25519Key({ ...jwk, alg: "EdDSA" });
  assert.equal(key.asymmetricKeyType, "ed25519");
  assert.throws(() => jwkToEd25519Key(jwk), /alg/); // alg not published: refused
});

test("WL-28: a JWK with another key type, curve or algorithm is refused instead of being read as Ed25519", () => {
  const jwk = generateKeyPairSync("ed25519").publicKey.export({ format: "jwk" }) as { kty: string; crv: string; x: string };
  assert.throws(() => jwkToEd25519Key({ ...jwk, kty: "EC" }), /kty/);
  assert.throws(() => jwkToEd25519Key({ ...jwk, crv: "Ed448" }), /crv/);
  assert.throws(() => jwkToEd25519Key({ ...jwk, alg: "RS256" }), /alg/);
  assert.throws(() => jwkToEd25519Key({ crv: jwk.crv, x: jwk.x } as never), /kty/);
});

// ---------------------------------------------------------------- WL-29

test("WL-29: impossible calendar dates are not ISO dates", () => {
  assert.equal(isRealIsoDate("2026-10-27"), true);
  assert.equal(isRealIsoDate("2024-02-29"), true);
  assert.equal(isRealIsoDate("2026-02-31"), false);
  assert.equal(isRealIsoDate("2026-13-45"), false);
  assert.equal(isRealIsoDate("2026-02-29"), false);
  assert.equal(isRealIsoDate("2026-1-5"), false);
});

// ---------------------------------------------------------------- wiring

test("WL-24 to WL-29: tools/verify.mts imports and calls every helper at the place the fix belongs", () => {
  const v = readFileSync(new URL("../../tools/verify.mts", import.meta.url), "utf8");
  assert.match(v, /from '\.\/verify-helpers\.mts'/);
  assert.match(v, /scopeListsAgree\(scopeMatches\.map/);
  assert.match(v, /const n = scopeAgree\.count;/);
  assert.match(v, /readmeMeasurementDates\(src\.readme\.text\)/);
  assert.match(v, /rmDates\.scannerDate === ar/);
  assert.match(v, /rmDates\.scannerResult === `\$\{iar\.score\}, \$\{lvl\} Agent-Native`/);
  assert.match(v, /homeRequiresMatches\(facts\.services/);
  assert.match(v, /markdownTwinProblem\(pth, r\.status\)/);
  assert.match(v, /htmlTwinProblem\(pth, htmlRes\.status/);
  assert.equal((v.match(/jwkToEd25519Key\(k\)/g) || []).length, 2);
  assert.doesNotMatch(v, /302a300506032b6570032100/);
  assert.match(v, /isRealIsoDate\(cm\[1\]\)/);
  assert.match(v, /headersFileProblems\(readFileSync\(join\(ROOT, 'turva-worker\/public\/_headers'\)/);
});

// ---------------------------------------------------------------- round 24, D1-5

const WORKER_FIXTURE = `
const PP = ["a=()", "b=(self)"].join(", ");
function applySecurityHeaders(headers: Headers, kind: string) {
  headers.set("Strict-Transport-Security", "max-age=31536000; includeSubDomains; preload");
  headers.set("X-Frame-Options", "DENY");
  headers.set("Permissions-Policy", PP);
  headers.set("RateLimit-Policy", '"default";q=100;w=60');
  if (kind === "html") {
    headers.set("Cross-Origin-Resource-Policy", "same-origin");
  } else {
    headers.set("Cross-Origin-Resource-Policy", "cross-origin");
  }
}
`;
const HEADERS_FIXTURE = "/*\n  Strict-Transport-Security: max-age=31536000; includeSubDomains; preload\n  X-Frame-Options: DENY\n  Permissions-Policy: a=(), b=(self)\n  Cross-Origin-Resource-Policy: same-origin\n\n/*.png\n  Cache-Control: public, max-age=86400\n";

// ---------------------------------------------------------------- Tek-1058: the age of the EUR/USDC rate and the six price lists

test("Tek-1058: the rate is fine to day 89, a note from day 90, a failure from day 180, and a future or unreal date fails", () => {
  const at = (day: string) => new Date(day + "T10:00:00Z");
  assert.deepEqual(rateAge("2026-12-22", at("2026-12-22")), { days: 0, state: "ok" });
  assert.deepEqual(rateAge("2026-12-22", at("2027-03-21")), { days: 89, state: "ok" });
  assert.deepEqual(rateAge("2026-12-22", at("2027-03-22")), { days: 90, state: "note" });
  assert.deepEqual(rateAge("2026-12-22", at("2027-06-19")), { days: 179, state: "note" });
  assert.deepEqual(rateAge("2026-12-22", at("2027-06-20")), { days: 180, state: "fail" });
  // A rate read after midnight in Helsinki carries the next UTC day for up to three hours, and that is not a future date.
  assert.equal(rateAge("2026-12-22", new Date("2026-12-21T22:30:00Z")).state, "ok");
  assert.equal(rateAge("2027-12-22", at("2026-12-22")).state, "fail");
  assert.equal(rateAge("2026-02-31", at("2026-12-22")).state, "fail");
  assert.equal(rateAge("undefined", at("2026-12-22")).state, "fail");
});

test("Tek-1058: the six price lists of the source match facts.json, and a changed, repeated, extra or missing row is a problem", () => {
  const source = readFileSync(new URL("../src/worker.ts", import.meta.url), "utf8");
  const facts = JSON.parse(readFileSync(new URL("../../tools/facts.json", import.meta.url), "utf8"));
  const priced = facts.services.filter((s: { priceKey?: string }) => s.priceKey);
  const addOns = facts.bundledImplementation.map((x: { price: number }) => x.price);
  const read = (text: string, prices = facts.prices) => pricedSurfaceProblems(text, priced, prices, addOns);
  const now = read(source);
  assert.equal(now.length, 6);
  for (const r of now) assert.deepEqual(r.problems, [], r.label);
  for (const r of now) assert.equal(r.rows.length, priced.length, r.label);
  // One wrong amount on one surface is reported for that surface alone.
  const cases: [string, string, string, string][] = [
    ["/.well-known/ap2", "const AP2_MANIFEST = ", '"name": "Audit", "price": 4300', '"name": "Audit", "price": 4400'],
    ["/.well-known/mpp", "const MPP_MANIFEST = ", '"name": "Advisory", "price": 3000', '"name": "Advisory", "price": 300'],
    ["/.well-known/ucp", "const UCP_PROFILE = ", '"name": "Implementation", "price": 1500', '"name": "Implementation", "price": 1500.5'],
    ["agent.json and ai-plugin.json", "const AGENT_JSON = ", "Audit \u20ac4,300", "Audit \u20ac4,800"],
    ["services skill", "const SKILL_SERVICES = ", "**Advisory.** \u20ac3,000", "**Advisory.** \u20ac3,100"],
    ["WebMCP get_services", "name: 'get_services'", "implementation: { price: 1500", "implementation: { price: 1600"],
  ];
  const changed = (start: string, from: string, to: string) => {
    const i = source.indexOf(from, source.indexOf(start));
    assert.ok(source.includes(start) && i > 0, start);
    return source.slice(0, i) + to + source.slice(i + from.length);
  };
  for (const [label, start, from, to] of cases) {
    const red = read(changed(start, from, to)).filter((r) => r.problems.length);
    assert.deepEqual(red.map((r) => r.label), [label]);
  }
  const ap2 = (from: string, to: string) => read(changed("const AP2_MANIFEST = ", from, to))[0].problems.join("; ");
  assert.match(ap2('{ "name": "Implementation", "price": 1500', '{ "name": "Audit", "price": 4300'), /Audit is stated 2 times.*Implementation is stated 0 times/);
  assert.match(ap2('{ "name": "Audit", "price": 4300', '{ "name": "Workshop", "price": 900 },\n { "name": "Audit", "price": 4300'), /Workshop at 900 is not a priced service/);
  // An amount after a price key or a euro sign is counted outside a row too: keys in the other order and a figure in prose.
  // An exponent or a broken group does not read as the row's price.
  assert.match(ap2('{ "name": "Audit", "price": 4300', '{ "price": 900, "name": "Workshop" },\n { "name": "Audit", "price": 4300'), /the amount 900 is in no row/);
  assert.match(ap2('{ "name": "Audit", "price": 4300', '{ "name": "Audit", "price": 4300e3'), /Audit is stated 0 times/);
  const skill = (from: string, to: string) => read(changed("const SKILL_SERVICES = ", from, to))[4].problems.join("; ");
  assert.match(skill("**Advisory.** \u20ac3,000", "**Advisory.** \u20ac3,000 (now \u20ac9,999)"), /the amount 9,999 is in no row/);
  assert.match(skill("**Advisory.** \u20ac3,000", "**Advisory.** \u20ac3,0,00"), /Advisory is stated 0 times/);
  assert.match(pricedSurfaceProblems(source, priced, facts.prices, [])[4].problems.join(), /the amount 499 is in no row/);
  assert.match(read(source.replace("const AP2_MANIFEST = ", "const AP2_X = "))[0].problems.join(), /start anchor was not found/);
  assert.ok(pricedSurfaceProblems(source, [], facts.prices, addOns).every((r) => r.problems.length > 0), "an empty service list is not a pass");
  // A price changed in facts.json alone turns all six red.
  assert.equal(read(source, { ...facts.prices, audit: 4400 }).filter((r) => r.problems.length).length, 6);
});

test("Tek-1058: tools/verify.mts fails on the rate age and reads the six price lists", () => {
  const v = readFileSync(new URL("../../tools/verify.mts", import.meta.url), "utf8");
  assert.match(v, /check\(age\.state !== 'fail'/);
  assert.match(v, /for \(const r of pricedSurfaceProblems\(w, PRICED, facts\.prices, ADD_ON_PRICES\)\)/);
});

test("D1-5: matching headers file and applySecurityHeaders give four compared headers and no problem", () => {
  const r = headersFileProblems(HEADERS_FIXTURE, WORKER_FIXTURE);
  assert.deepEqual(r.problems, []);
  assert.equal(r.compared.length, 4);
});

test("D1-5: a differing value, a header the function never sets and a missing function are each reported by name", () => {
  const hsts = headersFileProblems(HEADERS_FIXTURE.replace("max-age=31536000", "max-age=1"), WORKER_FIXTURE);
  assert.equal(hsts.problems.length, 1);
  assert.match(hsts.problems[0], /^Strict-Transport-Security: /);
  const pp = headersFileProblems(HEADERS_FIXTURE.replace("b=(self)", "b=()"), WORKER_FIXTURE);
  assert.match(pp.problems.join(" "), /Permissions-Policy/);
  const extra = headersFileProblems(HEADERS_FIXTURE.replace("X-Frame-Options: DENY", "X-Frame-Options: DENY\n  X-Extra: 1"), WORKER_FIXTURE);
  assert.match(extra.problems.join(" "), /X-Extra: set in public\/_headers but never/);
  const gone = headersFileProblems(HEADERS_FIXTURE, "const nothing = 1;");
  assert.match(gone.problems.join(" "), /applySecurityHeaders was not found/);
  assert.equal(headersFileProblems("# nothing\n", WORKER_FIXTURE).problems[0], "public/_headers has no /* block");
});

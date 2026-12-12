import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dnsSourceLine } from "../../tools/verify-helpers.mts";

// K19 and K20 of the ChatGPT deep read of 2026-12-12 (R22 to R25). tools/verify.mts is a script that runs on import,
// so the logic that can stand alone lives in tools/verify-helpers.mts and is tested here directly, and the three
// edits that sit inside the --live flow are pinned by reading the source for the specific lines.

const V = readFileSync(new URL("../../tools/verify.mts", import.meta.url), "utf8");
const H = readFileSync(new URL("../../tools/verify-helpers.mts", import.meta.url), "utf8");

test("K20 (R25): the DNS summary names one source when both reads agree", () => {
  assert.equal(dnsSourceLine({ MX: "doh", TXT: "doh" }, "https://1.1.1.2/dns-query"),
    "the MX and TXT reads above came from https://1.1.1.2/dns-query over DNS-over-HTTPS");
  assert.equal(dnsSourceLine({ MX: "system", TXT: "system" }, "x"),
    "the MX and TXT reads above came from this machine's own resolver");
});

test("K20 (R25): the DNS summary names each source when they differ, in both directions", () => {
  const a = dnsSourceLine({ MX: "doh", TXT: "system" }, "https://1.1.1.2/dns-query");
  assert.match(a, /MX read came from https:\/\/1\.1\.1\.2\/dns-query over DNS-over-HTTPS/);
  assert.match(a, /TXT read came from this machine's own resolver/);
  const b = dnsSourceLine({ MX: "system", TXT: "doh" }, "https://1.1.1.2/dns-query");
  assert.match(b, /MX read came from this machine's own resolver/);
  assert.match(b, /TXT read came from https:\/\/1\.1\.1\.2\/dns-query over DNS-over-HTTPS/);
});

test("K20 (R25): no read gives no claim, and verify.mts records the source per label", () => {
  assert.equal(dnsSourceLine({}, "x"), "no DNS read was made");
  assert.match(V, /dnsSources\[label\] = 'doh'/);
  assert.match(V, /dnsSources\[label\] = 'system'/);
  assert.doesNotMatch(V, /dohUsed/);
});

test("K20 (R23): a no-store call skips the answer cache and the MCP card re-read uses it", () => {
  assert.match(V, /init\.cache === 'no-store'\) return null/);
  assert.match(V, /tryN === 0\s+\? await fetchBytesMcp\('\/\.well-known\/mcp\/server-card\.json'\)\s+: Buffer\.from\(await \(await fetch\(base \+ '\/\.well-known\/mcp\/server-card\.json', \{ cache: 'no-store' \}\)\)/);
});

test("K20 (R24): a 429 on the HTML twin goes to the rate-limited list, and the helper comment says so", () => {
  assert.match(V, /if \(htmlRes\.status === 429\) \{ rateLimited\.push\(pth\); continue; \}\s+const htmlProblem/);
  assert.doesNotMatch(H, /The 429 case is handled by the caller before this runs\./);
  assert.match(H, /a 429 on the HTML twin both go to its rate-limited list/);
});

test("K19 (R22): the get_principles output line names the promises it checks, not 'any wording'", () => {
  assert.doesNotMatch(V, /in any wording/);
  assert.match(V, /get_principles has none of the listed higher-reading promises \("reads higher", "scores higher", or a score, reading or level that rises, goes up, improves or increases\)/);
  // The listed expressions are the ones the pattern matches, and the text does not claim more.
  const re = /\b(?:reads?|scores?|scored)\s+higher\b|\b(?:score|reading|level)\s+(?:rises|goes up|improves|increases)\b/i;
  for (const s of ["Your site reads higher after the fixes.", "The score rises with each fix.", "The level goes up.", "The reading improves.", "A level increases."]) assert.equal(re.test(s), true, s);
  for (const s of ["We guarantee a better score.", "Doing this lifts your reading.", "A higher level is promised."]) assert.equal(re.test(s), false, s);
});

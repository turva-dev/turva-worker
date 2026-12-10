import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypes } from "../test-support/strip-types.ts";
import { run, errorReport, renderJson, redactReport, RunError, maskUrl } from "markdown-parity-check";
import { parse as cssWhatParse } from "css-what";

// Fixes from the Antigravity run of Cloudflare's security-audit skill on turva-worker (2026-12-10).
// K1, finding F-a7256a373d: the block reader's Step 1 measured the remaining indent again for every open container, so
// a line under N nested list items cost about N squared steps; 256 KB of input took about 7 s per pass on the old code,
// and a raw HTML line made the validator run the reader twice. The indent is now measured once and reduced as list
// items consume it. K2, finding X-12031c5e1c: the /brief/ trailing punctuation cleanup ran a regex whose time grew with
// the square of a long run. K3, an owner fact of the same report: the parity result page now escapes the confidence word.
// The functions are not exported, so they are run from the type-stripped source, the way
// test/validator-ag-commonmark-2026-12-09.test.ts does; the two imports of worker.ts are handed in under their worker.ts names.

interface Check { id: string; status: string; detail: string }
interface Parsed { blocks: number[]; code: boolean[]; quotePrefixLen: number[] }
interface Loaded {
  validateLlmsTxt: (f: Record<string, unknown>) => Check[];
  parseBlocks: (lines: string[], htmlBlocks?: boolean) => Parsed;
  briefCleanupTarget: (p: string) => string | null;
  briefRoute: (p: string) => unknown;
  parityResultHtml: (r: unknown, status: number | undefined) => string;
}
function load(): Loaded {
  let src = stripTypes(readFileSync(new URL("../src/worker.ts", import.meta.url), "utf8"));
  const imp = /^import \{[^}]*\} from "markdown-parity-check";(\r?)$/m;
  const cssImp = /^import \{[^}]*\} from "css-what";(\r?)$/m;
  const exp = /\nexport \{[^}]*\};?\s*$/;
  assert.ok(imp.test(src) && cssImp.test(src) && exp.test(src), "worker.ts has its two imports and its export list");
  src = src.replace(imp, "$1").replace(cssImp, "$1").replace(exp, "\n");
  const names = ["mpcRun", "mpcErrorReport", "mpcRenderJson", "mpcRedactReport", "MpcRunError", "mpcMaskUrl", "cssWhatParse"];
  const body = '"use strict";\n' + src + "\nreturn { validateLlmsTxt, parseBlocks, briefCleanupTarget, briefRoute, parityResultHtml };";
  return new Function(...names, body)(run, errorReport, renderJson, redactReport, RunError, maskUrl, cssWhatParse);
}
const W = load();

const T = "\t";
function validate(text: string): Check[] {
  return W.validateLlmsTxt({ status: 200, contentType: "text/plain", text, bytes: Buffer.byteLength(text), truncated: false });
}
// The growth check of the package (test/growth.ts), carried inline because every file under test/ is run as a test
// file: two inputs of one shape, timed by their fastest runs, the ratio held under sizes ** 1.5. A new timing test
// measures a ratio and never a limit in milliseconds, because a fixed limit failed on the slower CI runners
// (mds/gotchas.md 2026-12-02 in the workspace).
type Work = (input: string) => unknown;

async function timeIt(work: Work, input: string, reps: number): Promise<number> {
  const started = performance.now();
  for (let i = 0; i < reps; i++) {
    const out = work(input);
    if (out instanceof Promise) await out;
  }
  return performance.now() - started;
}

const growthLimit = (sizes: number): number => sizes ** 1.5;

async function growthRatio(work: Work, small: string, large: string, limit: number = Infinity): Promise<{ ratio: number; rounds: number }> {
  await timeIt(work, large, 1);
  await timeIt(work, small, 1);
  let reps = 1;
  while (reps < 4096 && (await timeIt(work, small, reps)) < 1) reps *= 2;
  const begun = performance.now();
  let minSmall = Infinity;
  let minLarge = Infinity;
  let rounds = 0;
  for (;;) {
    minSmall = Math.min(minSmall, await timeIt(work, small, reps));
    minLarge = Math.min(minLarge, await timeIt(work, large, reps));
    rounds++;
    const ratio = minLarge / minSmall;
    if (rounds >= 9 && ratio < limit) return { ratio, rounds };
    if (rounds >= 60 || (rounds >= 9 && performance.now() - begun > 4000)) return { ratio, rounds };
  }
}

async function assertLinear(label: string, work: Work, small: string, large: string, explicitLimit?: number): Promise<void> {
  const sizes = large.length / small.length;
  const limit = explicitLimit ?? growthLimit(sizes);
  const g = await growthRatio(work, small, large, limit);
  assert.ok(g.ratio < limit, label + ": " + sizes.toFixed(1) + "x the input took " + g.ratio.toFixed(1) + "x as long after " + g.rounds + " rounds, limit " + limit.toFixed(1));
}

// The three shapes of the audit and its check, from 8 000 to 64 000 nested items, the largest of which fits the
// validator's fetch limit of 262 144 bytes. On the old code the first took about 15 s at 64 000 items (two passes of
// 7.4 s), and the check measured 470 ms for the second and 3 345 ms for the third at 32 000; on the new code all three
// took under 120 ms at 64 000 on the workstation, but the test holds the ratio and not that number.
const shapes: Record<string, (n: number) => string> = {
  "spaces under N items, then a raw HTML line": (n) => ["- ".repeat(n) + "a", " ".repeat(2 * n) + "a", "<div>"].join("\n"),
  "tabs under N items": (n) => ["- ".repeat(n) + "a", T.repeat(n / 2) + "a", "<div>"].join("\n"),
  "one column short, closing the deepest item, then closing all": (n) => ["- ".repeat(n) + "a", " ".repeat(2 * n - 1) + "- b", "***", "<div>"].join("\n"),
};
for (const [name, build] of Object.entries(shapes)) {
  test(`K1: the validator reads ${name} in time linear in N`, async () => {
    const large = build(64000);
    assert.ok(Buffer.byteLength(large) <= 262144, "the input fits the validator's fetch limit of 262 144 bytes");
    await assertLinear(name, validate, build(8000), large);
  });
}

// What the old reader returned for the cases the new arithmetic must keep: a partial tab after a marker, a tab after
// ">", mixed "> - > -" chains and tab indents under nested items. Each expectation was taken from the code before the fix,
// and a differential run over 603 086 documents (the source, the test strings and random nested inputs) found no difference.
const kept: Array<[string[], Parsed]> = [
  [["- " + T + "a", "  " + T + "b"], { blocks: [1, 1], code: [false, false], quotePrefixLen: [0, 0] }],
  [["-" + T + T + "a", T + T + "b"], { blocks: [1, 1], code: [true, true], quotePrefixLen: [0, 0] }],
  [[">" + T + "- a", ">" + T + "  b"], { blocks: [1, 1], code: [false, false], quotePrefixLen: [2, 2] }],
  [["> - > - a", "> - > - b", ">   >   c"], { blocks: [1, 2, 2], code: [false, false, false], quotePrefixLen: [6, 6, 6] }],
  [["> - > - a", "  > - b"], { blocks: [1, 2], code: [false, false], quotePrefixLen: [6, 4] }],
  [["1." + T + "a", T + "b", "  " + T + " c"], { blocks: [1, 1, 1], code: [false, false, false], quotePrefixLen: [0, 0, 0] }],
  [["- a", T + "- b", T + T + "- c", T + T + "  " + T + "d"], { blocks: [1, 2, 3, 3], code: [false, false, false, false], quotePrefixLen: [0, 0, 0, 0] }],
  [["- ".repeat(40) + "a", " ".repeat(79) + "- b", "c"], { blocks: [1, 2, 2], code: [false, false, false], quotePrefixLen: [0, 0, 0] }],
];
test("K1: the block reader reads tabs, partial tabs and mixed containers as before", () => {
  for (const [lines, want] of kept) {
    const r = W.parseBlocks(lines, false);
    assert.deepEqual({ blocks: r.blocks, code: r.code, quotePrefixLen: r.quotePrefixLen }, want, JSON.stringify(lines).slice(0, 120));
  }
});

test("K2: the /brief/ cleanup strips the same trailing run the regex did", () => {
  const re = /[.,;:!?)\]\/]+$/;
  const cases = ["/brief/abcdefgh12345678.", "/brief/abcdefgh12345678).", "/brief/abcdefgh12345678/", "/brief/abcdefgh12345678]!?",
    "/brief/abcdefgh12345678", "/brief/abcdefgh12345678-", "/brief/.", "/brief/", "/brief///", "/brief/abc.def.", "/services."];
  for (const p of cases) {
    const viaRegex = p.startsWith("/brief/") && re.test(p) ? p.replace(re, "") : null;
    const want = viaRegex !== null && W.briefRoute(viaRegex) ? viaRegex : null;
    assert.equal(W.briefCleanupTarget(p), want, p);
  }
  assert.equal(W.briefCleanupTarget("/brief/abcdefgh12345678.)"), "/brief/abcdefgh12345678");
});

test("K2: a punctuation run that does not reach the end is read in time linear in its length", async () => {
  const path = (n: number): string => "/brief/" + "!".repeat(n) + "a";
  assert.equal(W.briefCleanupTarget(path(16000)), null);
  await assertLinear("brief cleanup", W.briefCleanupTarget, path(2000), path(16000));
});

test("K3: the parity result page escapes the confidence word", () => {
  const report = {
    summary: { result: "pass", errors: 0, warnings: 0, infos: 0, strict: false },
    sources: { html: { url: "https://example.com/" }, markdown: { url: "https://example.com/index.md" } },
    findings: [], limitations: [],
    extraction: { html: { blockCount: 1, notes: [], strategy: "main", confidence: "<img src=x onerror=alert(1)>" }, markdown: { blockCount: 1, notes: [] } },
  };
  const html = W.parityResultHtml(report, 200);
  assert.ok(!html.includes("<img src=x"), "the raw tag is not in the page");
  assert.ok(html.includes("&lt;img src=x onerror=alert(1)&gt; confidence"), "the word is shown escaped");
});

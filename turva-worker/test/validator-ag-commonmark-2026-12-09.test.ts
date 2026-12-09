import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypes } from "../test-support/strip-types.ts";

// Tests for the hosted validator, the CommonMark series ltv-cm2 of the Antigravity run (Tek-976, 2026-12-09): inline and
// definition titles, multi-line labels and definitions, block containers, top-level headings from the block reader, the
// no-html check and raw HTML blocks of CommonMark 4.6. The package turva-llms-txt-validator 0.10.0 carries the same cases
// in test/ag-commonmark.test.ts; "0.9.11" in a test name or comment is the package release whose reading the hosted
// validator of site 3.287.7 shared. validateLlmsTxt is not exported, so it is run from the type-stripped source, the way
// test/validator-antigravity-2026-12-02.test.ts does. The growth check is carried inline, because every file under test/
// is run as a test file.

interface Check { id: string; status: string; detail: string }
function loadValidate(): (f: Record<string, unknown>) => Check[] {
  let src = stripTypes(readFileSync(new URL("../src/worker.ts", import.meta.url), "utf8"));
  const imp = /^import \{[^}]*\} from "markdown-parity-check";(\r?)$/m;
  const cssImp = /^import \{[^}]*\} from "css-what";(\r?)$/m;
  const exp = /\nexport \{[^}]*\};?\s*$/;
  assert.ok(imp.test(src) && cssImp.test(src) && exp.test(src), "worker.ts has its two imports and its export list");
  src = src.replace(imp, "$1").replace(cssImp, "$1").replace(exp, "\n");
  return new Function('"use strict";\n' + src + "\nreturn validateLlmsTxt;")();
}
const validateLlmsTxt = loadValidate();

// The growth check of the package (test/growth.ts): two inputs of one shape, timed by their fastest runs, the ratio held
// under sizes ** 1.5.
type Work = (input: string) => unknown;

async function timeIt(work: Work, input: string, reps: number): Promise<number> {
  const started = performance.now();
  for (let i = 0; i < reps; i++) {
    const out = work(input);
    if (out instanceof Promise) await out;
  }
  return performance.now() - started;
}

// The limit for an input that is `sizes` times larger: the midpoint, on the log scale, between a
// linear scan (sizes) and a quadratic one (sizes squared).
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

// Regression tests for CommonMark parity improvements.
// Every test fails on 0.9.11 unless its name ends in "(control)", and every expected reading was
// confirmed against both commonmark.js 0.31.2 and micromark 4.0.3 (or 0.9.11 where they disagree).

const BS = String.fromCharCode(92);
const head = "# T\n\n> s\n\n## Docs\n\n";
const check = (body: string, id = "links") => {
  const text = head + body;
  const r = validateLlmsTxt({ status: 200, contentType: "text/plain", text, bytes: Buffer.byteLength(text), truncated: false });
  return r.find((c) => c.id === id)!;
};
const count = (body: string): number => {
  const d = check(body).detail;
  if (d.startsWith("no markdown links")) return 0;
  const m = /^(\d+) links?\b/.exec(d);
  assert.ok(m, d);
  return Number(m[1]);
};

// --- Item 1(a) and 1(b): inline link and image titles ---

test("item 1a: an inline link with a title in parentheses counts", () => {
  assert.equal(count("- [Guide](https://example.org/ZQA1 (Overview))\n"), 1);
  assert.equal(count("- [Guide](https://example.org/ZQA1 ())\n"), 1);
  assert.equal(count("- [Guide](https://example.org/ZQA1\n  (Overview))\n"), 1);
  assert.equal(count("- [Guide](https://example.org/ZQA1\n\t(Overview))\n"), 1);
  assert.equal(count("- [Guide](<https://example.org/ZQA1> (Overview))\n"), 1);
  assert.equal(count("- [Guide](https://example.org/ZQA1 (Over" + BS + "(view" + BS + ")))\n"), 1);
});

test("item 1a: an image with a parenthesized title holding ] inside link text does not break the outer link", () => {
  assert.equal(count("- [Outer ![Alt](https://example.org/img (fig ]1))](https://example.org/ZQA2)\n"), 1);
});

test("item 1a: invalid parenthesized titles and balanced destination parens (control)", () => {
  assert.equal(count("- [Guide](https://example.org/ZQA1(Overview))\n"), 1);
  assert.equal(count("- [Guide](https://example.org/ZQA1 (unclosed)\n"), 0);
  assert.equal(count("- [Guide](https://example.org/ZQA1 (a) extra)\n"), 0);
  assert.equal(count("![Alt](https://example.org/img (Overview))\n"), 0);
});

test("item 1b: backslash-escaped quotes inside inline link titles count and do not close early", () => {
  assert.equal(count('- [A](https://example.org/ZQA1 "Ti' + BS + '"tle' + BS + '"")\n'), 1);
  assert.equal(count("- [A](https://example.org/ZQA1 'Ti" + BS + "'tle" + BS + "''" + ")\n"), 1);
  assert.equal(count('- [A](https://example.org/ZQA1 "end' + BS + BS + BS + '")\n'), 0);
  assert.equal(count('- [Outer ![Alt](https://example.org/img "fig ' + BS + '" ]1")](https://example.org/ZQA2)\n'), 1);
});

test("item 1b: inline link titles spanning line breaks count within one paragraph", () => {
  assert.equal(count('- [A](https://example.org/ZQA1 "line1\nline2")\n'), 1);
  assert.equal(count("- [A](https://example.org/ZQA1 'line1\n  line2\nline3')\n"), 1);
  assert.equal(count("- [A](https://example.org/ZQA1 (line1\nline2))\n"), 1);
  assert.equal(count('- [Outer ![Alt](https://example.org/img "line1\n] line2")](https://example.org/ZQA2)\n'), 1);
});

test("item 1b: inline titles ending in escaped backslash or crossing block boundaries (control)", () => {
  assert.equal(count('- [A](https://example.org/ZQA1 "end' + BS + BS + '")\n'), 1);
  assert.equal(count('- [A](https://example.org/ZQA1 "line1\n\nline2")\n'), 0);
  assert.equal(count('- [A](https://example.org/ZQA1 "line1\n# H")\n'), 0);
  assert.equal(count('- [A](https://example.org/ZQA1 "line1\n> q")\n'), 0);
});

test("item 1ab: R1 class 1 (same-line tab), class 2 (nested parens), and R2 shapes keep 0.9.11 reading (control)", () => {
  // Class 1: commonmark.js rejects same-line tab around destination/title; micromark accepts.
  assert.equal(count("- [Ref]( https://example.org/ZQW4\t(word0 word1))\n"), 0);
  assert.equal(count("- [Ref](https://example.org/ZQW4 (word0)\t)\n"), 0);
  assert.equal(count('- [Ref](https://example.org/ZQW4\t"line1\nline2")\n'), 0);
  assert.equal(count('- [Ref](https://example.org/ZQW4 "line1\nline2"\t)\n'), 0);
  assert.equal(count('- [Ref](https://example.org/ZQW4\t"ti' + BS + '"tle")\n'), 0);
  assert.equal(count("- [Ref](\thttps://example.org/ZQW4 (word0))\n"), 0);
  // Single-line unescaped quoted titles with same-line tab already counted in 0.9.11.
  assert.equal(count('- [Ref](https://example.org/ZQW4\t"word0")\n'), 1);
  // Class 2 & R2: unescaped nested parens in parenthesized titles stay 0 (matching 0.9.11 and commonmark.js).
  assert.equal(count("- [Guide](https://example.org/ZQA1 (Over(view)))\n"), 0);
  assert.equal(count("- [Intro](https://example.org/ZQD9\n(] (nest))\n)\n"), 0);
  assert.equal(count("- [Intro]( https://example.org/ZQP7 \n ((nest)))\n"), 0);
  assert.equal(
    count('- [Intro](https://example.org/ZQC8\t"' + BS + '"")\n\n- [Intro](https://example.org/ZQD9\n(] (nest))\n)\n'),
    0,
  );
  assert.equal(
    count("- [Intro]( https://example.org/ZQP7 \n ((nest)))\n\n- [Spec](https://example.org/ZQQ8 (word0 \n    cont1 word2 word3)\t)\n"),
    0,
  );
});

test("item 1ab: inline title scanning stays linear on repeated escaped quotes and unclosed titles (control)", async () => {
  const work = (body: string) => check(body);
  const shapes = [
    '[a](https://example.org/ZQA1 "x' + BS + '" ',
    "[a](https://example.org/ZQA1 (x" + BS + ") ",
  ];
  for (const unit of shapes) {
    await assertLinear(JSON.stringify(unit), work, head + unit.repeat(2000), head + unit.repeat(8000));
  }
});

// --- Item 1(b) definitions, 1(c) multi-line references & definitions, 1(d) Unicode labels ---

test("item 1b: link reference definition titles with escaped quotes and line breaks count", () => {
  assert.equal(count('[r]: https://example.org/ZQA1 "Ti' + BS + '"tle' + BS + '""\n\n- [Guide][r]\n'), 1);
  assert.equal(count("[r]: https://example.org/ZQA1 'Ti" + BS + "'tle" + BS + "''\n\n- [Guide][r]\n"), 1);
  assert.equal(count("[r]: https://example.org/ZQA1 (Ti" + BS + "(tle" + BS + "))\n\n- [Guide][r]\n"), 1);
  assert.equal(count('[r]: https://example.org/ZQA1 "line1\nline2"\n\n- [Guide][r]\n'), 1);
  assert.equal(count('[r]: https://example.org/ZQA1\n"line1\nline2"\n\n- [Guide][r]\n'), 1);
  assert.equal(count('[r]: https://example.org/ZQA1 "line1\nline2"\n[s]: https://example.org/ZQB2\n\n- [A][r] [B][s]\n'), 2);
});

test("item 1b: invalid definition title on next line falls back to title-less definition (control)", () => {
  assert.equal(count('[r]: https://example.org/ZQA1\n"bad" extra\n\n- [Guide][r]\n'), 1);
  assert.equal(count('[r]: https://example.org/ZQA1 "bad" extra\n\n- [Guide][r]\n'), 0);
  assert.equal(count('[r]: https://example.org/ZQA1\n"unclosed\n\n- [Guide][r]\n'), 1);
});

test("item 1c: full reference links and reference images with multi-line labels resolve", () => {
  assert.equal(count("[my label]: https://example.org/ZQA1\n\n- [Guide][my\nlabel]\n"), 1);
  assert.equal(count("[my label]: https://example.org/ZQA1\n\n- [Guide][my\n  label]\n"), 1);
  assert.equal(count("[my label]: https://example.org/ZQA1\n\n![Alt][my\nlabel]\n"), 0);
  assert.equal(count("[my label]: https://example.org/ZQA1\n\n[Outer ![Alt][my\nlabel]](https://example.org/ZQB2)\n"), 1);
  assert.ok(!check("[my label]: https://example.org/ZQA1\n\n- [Guide][my\nlabel]\n").detail.includes("looks like a link entry"));
});

test("item 1c: definitions whose destination stands on the next line resolve", () => {
  assert.equal(count("[r]:\nhttps://example.org/ZQA1\n\n- [Guide][r]\n"), 1);
  assert.equal(count("[r]:\n  https://example.org/ZQA1\n\n- [Guide][r]\n"), 1);
  assert.equal(count("[r]:\n\thttps://example.org/ZQA1\n\n- [Guide][r]\n"), 1);
  assert.equal(count("[r]:\n    https://example.org/ZQA1\n\n- [Guide][r]\n"), 1);
  assert.equal(count("[r]:\n  <https://example.org/ZQA1>\n\n- [Guide][r]\n"), 1);
  assert.equal(count('[r]:\n  https://example.org/ZQA1\n  "Title"\n\n- [Guide][r]\n'), 1);
  assert.equal(count("[r]:\nhttps://example.org/ZQA1\n[s]: https://example.org/ZQB2\n\n- [A][r] [B][s]\n"), 2);
  assert.equal(count("- [r]:\n  https://example.org/ZQA1\n\n- [Guide][r]\n"), 1);
  assert.equal(count("> [r]:\n> https://example.org/ZQA1\n\n- [Guide][r]\n"), 1);
  assert.equal(count("> [r]:\nhttps://example.org/ZQA1\n\n- [Guide][r]\n"), 1);
});

test("item 1c: definitions whose label spans lines resolve and hide their own lines", () => {
  assert.equal(count("[my\nlabel]: https://example.org/ZQA1\n\n- [Guide][my label]\n"), 1);
  assert.equal(count("[my\n  label]:\n  https://example.org/ZQA1\n  (Overview)\n\n- [Guide][my label]\n"), 1);
  assert.equal(count("[my\n2. label]: https://example.org/ZQA1\n\n- [Guide][my 2. label]\n"), 1);
  assert.equal(count("[my" + BS + "]\nlabel]: https://example.org/ZQA1\n\n- [Guide][my" + BS + "] label]\n"), 1);
  assert.equal(count("> [my\n> label]: https://example.org/ZQA1\n\n- [Guide][my label]\n"), 1);
  assert.equal(count("> [my\nlabel]: https://example.org/ZQA1\n\n- [Guide][my label]\n"), 1);
  assert.equal(count("[my\nlabel]: [other]\n[other]: https://example.org/ZQA1\n\nText\n"), 0);
  assert.ok(!check("- [my\n  label]: https://example.org/ZQA1\n\n- [Guide][my label]\n").detail.includes("looks like a link entry"));
});

test("item 1c: failed next-line definition still allows shortcut resolution and 1000-char definition label is rejected", () => {
  assert.equal(count("[r]: https://example.org/ZQA1\n\n[r]:\nhttps://example.org/ZQB2 extra\n"), 1);
  assert.equal(count("[" + "a".repeat(999) + "]: https://example.org/ZQA1\n\n[" + "a".repeat(999) + "]\n"), 1);
  assert.equal(count("[" + "a".repeat(1000) + "]: https://example.org/ZQA1\n\n[" + "a".repeat(1000) + "]\n"), 0);
});

test("item 1c: invalid multi-line definitions and labels interrupted by blocks (control)", () => {
  assert.equal(count("[my\n\nlabel]: https://example.org/ZQA1\n\n- [Guide][my label]\n"), 0);
  assert.equal(count("[my\n# label]: https://example.org/ZQA1\n\n- [Guide][my # label]\n"), 0);
  assert.equal(count("[my\n1. label]: https://example.org/ZQA1\n\n- [Guide][my 1. label]\n"), 0);
  assert.equal(count("[my\n[label]: https://example.org/ZQA1\n\n- [Guide][my [label]\n"), 0);
  assert.equal(count("[r]:\n\nhttps://example.org/ZQA1\n\n- [Guide][r]\n"), 0);
  assert.equal(count("[my label]: https://example.org/ZQA1\n\n- [Guide][my\n\nlabel]\n"), 0);
  assert.equal(count("[my label]: https://example.org/ZQA1\n\n- [Guide][my\n# label]\n"), 0);
  assert.equal(count("[r]: https://example.org/ZQA1\n\n[Guide][r" + " ".repeat(999) + "]\n"), 1);
});

test("item 1cd: R1 class 1 (def tab), class 3 (non-ASCII edge whitespace), and class 4 (unclosed ref) keep 0.9.11 reading (control)", () => {
  // Class 1: same-line tab on new definition shapes stays 0 (0.9.11 & commonmark.js); legacy single-line defs keep 1.
  assert.equal(count("[r]:\t\nhttps://example.org/ZQA1\n\n- [Guide][r]\n"), 0);
  assert.equal(count("[r]:\nhttps://example.org/ZQA1\t\n\n- [Guide][r]\n"), 0);
  assert.equal(count('[r]: https://example.org/ZQA1\t"line1\nline2"\n\n- [Guide][r]\n'), 0);
  assert.equal(count('[r]: https://example.org/ZQA1 "line1\nline2"\t\n\n- [Guide][r]\n'), 0);
  assert.equal(count("[r\n2]:\thttps://example.org/ZQA1\n\n- [Guide][r 2]\n"), 0);
  assert.equal(count("[Map]:\thttps://example.org/ZQO4  (" + BS + "( word1 word2)\n\n- [Link][Map]\n"), 0);
  assert.equal(count("[r]:\thttps://example.org/ZQA1\n\n- [Guide][r]\n"), 1);
  assert.equal(count("[r]: https://example.org/ZQA1\t(Overview)\n\n- [Guide][r]\n"), 1);
  // Class 3: NBSP at label edges (commonmark.js trims, micromark keeps); 0.9.11 gave 0 on both.
  assert.equal(count("[\u00a0a\u00a0]: https://example.org/ZQA1\n\n[a]\n"), 0);
  assert.equal(count("[\u00a0a\u00a0]:\nhttps://example.org/ZQV3\n[alt]: https://example.org/ZQW4\n\n[a] and [Alt][alt]\n"), 0);
  // Class 4: unclosed second bracket after shortcut reference (0.9.11 & micromark = 0, commonmark.js = 1).
  assert.equal(count("[a]: https://example.org/ZQA1\n\n[a][unclosed\n"), 0);
});

test("item 1d: Unicode case-folded reference labels where both references agree (control)", () => {
  const pairs: [string, string][] = [
    ["\u00df", "ss"],
    ["\u1e9e", "\u00df"],
    ["\u0130", "i\u0307"],
    ["\u017f", "s"],
    ["\u00b5", "\u03bc"],
    ["\u03c2", "\u03c3"],
    ["\u03f4", "\u03b8"],
    ["\u212a", "k"],
    ["\ufb00", "ff"],
    ["\u1c90", "\u10d0"],
    ["\u13f8", "\u13f0"],
  ];
  for (const [a, b] of pairs) {
    assert.equal(count(`[${a}]: https://example.org/ZQA1\n\n- [Guide][${b}]\n`), 1, `${a} -> ${b}`);
  }
});

test("item 1c: multi-line definition and unclosed reference label scanning stays linear (control)", async () => {
  const work = (body: string) => check(body);
  const shapes = [
    "[a]: https://example.org/ZQA1\n\"unclosed\n",
    "[a][b\n",
  ];
  for (const unit of shapes) {
    await assertLinear(JSON.stringify(unit), work, head + unit.repeat(2000), head + unit.repeat(8000));
  }
});

// --- Item 2 (block structure): blockquotes, nested containers, fences, and definitions ---

test("item 2: fenced code blocks inside blockquotes and nested containers hide links", () => {
  assert.equal(count("> ```\n> [A](https://example.org/ZQA1)\n> ```\n"), 0);
  assert.equal(count("> ~~~\n> [A](https://example.org/ZQA1)\n> ~~~\n"), 0);
  assert.equal(count("> > ```\n> > [A](https://example.org/ZQA1)\n> > ```\n"), 0);
  assert.equal(count("> - ```\n>   [A](https://example.org/ZQA1)\n>   ```\n"), 0);
  assert.equal(count("- > ```\n  > [A](https://example.org/ZQA1)\n  > ```\n"), 0);
  // Leaving the blockquote closes an unclosed fence inside it (CommonMark 5.1).
  assert.equal(count("> ```\n> [A](https://example.org/ZQA1)\n[B](https://example.org/ZQB2)\n"), 1);
  assert.equal(count("> ```\n> [A](https://example.org/ZQA1)\n\n[B](https://example.org/ZQB2)\n"), 1);
});

test("item 2: block boundaries inside blockquotes break code spans and link labels", () => {
  assert.equal(count("> `a\n> # H\n> b` [A](https://example.org/ZQA1)\n"), 1);
  assert.equal(count("> `a\n> ---\n> [A](https://example.org/ZQA1) b`\n"), 1);
  assert.equal(count("> `a\n> - [A](https://example.org/ZQA1) b`\n"), 1);
  assert.equal(count("> `a\n> > [A](https://example.org/ZQA1) b`\n"), 1);
  assert.equal(count("> `a\n> [A](https://example.org/ZQA1)\n> ---\n> b`\n"), 1);
});

test("item 2: multi-line inline link titles and full reference labels work inside blockquotes", () => {
  assert.equal(count('> [A](https://example.org/ZQA1\n> "title")\n'), 1);
  assert.equal(count("> [A](https://example.org/ZQA1\n> (title))\n"), 1);
  assert.equal(count("> [A][my\n> label]\n\n[my label]: https://example.org/ZQA1\n"), 1);
  assert.equal(count("- > [A](https://example.org/ZQA1\n  > (title))\n"), 1);
});

test("item 2: link reference definitions inside empty list items and nested containers resolve", () => {
  assert.equal(count("-\n  [r]: https://example.org/ZQA1\n\n- [A][r]\n"), 1);
  assert.equal(count("> > [r]: https://example.org/ZQA1\n\n- [A][r]\n"), 1);
  assert.equal(count("- > [r]: https://example.org/ZQA1\n\n- [A][r]\n"), 1);
});

test("item 2: blockquote prose, lazy continuations, and list fences stay unchanged (control)", () => {
  assert.equal(count("> [A](https://example.org/ZQA1)\n"), 1);
  assert.equal(count("> `a\n> [A](https://example.org/ZQA1) b`\n"), 0);
  assert.equal(count("> `a\n[A](https://example.org/ZQA1) b`\n"), 0);
  assert.equal(count("- ```\n  [A](https://example.org/ZQA1)\n  ```\n"), 0);
  assert.equal(count("- ```\n  [A](https://example.org/ZQA1)\n[B](https://example.org/ZQB2)\n"), 1);
});

test("item 2: R1 class 5 (list marker after indented code) and class 8 (empty marker after interrupting quote) keep 0.9.11 reading (control)", () => {
  // Class 5: commonmark.js opens a list item after indented code; micromark and 0.9.11 keep top-level ATX/setext H1.
  assert.equal(count(">     # IndH1\n> > -\n> > [r]: https://example.org/ZQX5\n\n[r]\n"), 0);
  assert.match(check("    ## Indented H2\n\n-\n  ## Empty item H2\n", "sections").detail, /^2 sections/);
  assert.match(check("    --- trailing\n   -\n-\n  ## ATX H2\n", "sections").detail, /^2 sections/);
  assert.match(check("    1. First\n2. Numbered\n   ## ATX H2\n", "sections").detail, /^2 sections/);
  assert.ok(check("    ***\n    =\n-\n   ===\n =\n", "sections").detail.includes("out of place"));
  // Class 8: empty list marker on a blockquote opener interrupting a paragraph (commonmark.js = 1, micromark & 0.9.11 = 0).
  assert.equal(count("para\n> -\n> [r]: https://example.org/ZQX5\n\n[r]\n"), 0);
  assert.equal(count("> text\n> > -\n> > [r]: https://example.org/ZQX5\n\n[r]\n"), 0);
});

test("item 2: deeply nested lists with blank lines and deep blockquotes stay linear (control)", async () => {
  const work = (body: string) => check(body);
  const deepListBlanks = (n: number) => "- ".repeat(n) + "x\n" + "\n".repeat(n);
  const deepQuotes = (n: number) => "> ".repeat(n) + "x\n";
  await assertLinear("deep list + blank lines", work, head + deepListBlanks(2000), head + deepListBlanks(8000));
  await assertLinear("deep blockquotes", work, head + deepQuotes(2000), head + deepQuotes(8000));
});

// --- Item 2 (headings, M2): multi-line setext, nested container headings, and top-level H1/H2 ---

const fullCheck = (text: string, id: string) => {
  const r = validateLlmsTxt({ status: 200, contentType: "text/plain", text, bytes: Buffer.byteLength(text), truncated: false });
  return r.find((c) => c.id === id)!;
};

test("item 2: multi-line setext H1 titles and leading-hash setext titles pass h1-title and place summary after underline", () => {
  const multi = "Line 1\nLine 2\n======\n\n> Summary\n\n## Docs\n\n- [A](https://example.org/ZQA1)\n";
  assert.equal(fullCheck(multi, "h1-title").status, "pass");
  assert.equal(fullCheck(multi, "summary").status, "pass");
  assert.equal(fullCheck(multi, "sections").status, "pass");

  const hashNoSpace = "#Project\n===\n\n> Summary\n\n## Docs\n\n- [A](https://example.org/ZQA1)\n";
  assert.equal(fullCheck(hashNoSpace, "h1-title").status, "pass");

  const indentedCont = "  Line 1\n    Line 2\n   ===\n\n> Summary\n\n## Docs\n\n- [A](https://example.org/ZQA1)\n";
  assert.equal(fullCheck(indentedCont, "h1-title").status, "pass");
});

test("item 2: setext H2 headings work without a preceding blank line, across multiple lines, and after definitions", () => {
  for (const doc of [
    "# T\nDocs\n---\n\n- [A](https://example.org/ZQA1)\n",
    "# T\n\n---\nDocs\n---\n\n- [A](https://example.org/ZQA1)\n",
    "# T\n\n```\ncode\n```\nDocs\n---\n\n- [A](https://example.org/ZQA1)\n",
    "# T\n\nLine 1\nLine 2\n---\n\n- [A](https://example.org/ZQA1)\n",
    "# T\n\n[a]: https://example.org/ZQA1\nDocs\n---\n\n- [a]\n",
    "# T\n\n    code\nDocs\n---\n\n- [A](https://example.org/ZQA1)\n",
    "# T\n\n#NoSpace\n---\n\n- [A](https://example.org/ZQA1)\n",
  ]) {
    const s = fullCheck(doc, "sections");
    assert.equal(s.status, "pass", doc + " => " + s.detail);
    assert.match(s.detail, /^1 section, 1 carrying a file list/, doc);
  }
  // A link reference definition alone over --- is a definition plus thematic break, not an H2.
  const defOnly = "# T\n\n[a]: https://example.org/ZQA1\n---\n\n- [a]\n";
  assert.match(fullCheck(defOnly, "sections").detail, /^no H2 sections found/);
});

test("item 2: headings inside blockquotes and list items are not counted as top-level H1 or H2", () => {
  const inQuote = head + "> # Quoted H1\n> ## Quoted H2\n> Title\n> ===\n> Sub\n> ---\n\n- [A](https://example.org/ZQA1)\n";
  assert.equal(fullCheck(inQuote, "sections").status, "pass");
  assert.equal(fullCheck(inQuote, "sections").detail, "1 section, 1 carrying a file list");

  const inList = head + "- # List H1\n- ## List H2\n-\n  # Empty item H1\n-\n  ## Empty item H2\n- item\n\n  ## Indented H2\n-   item\n\n    ## Tab/4-space H2\n- > # Nested H1\n  > ## Nested H2\n- [A](https://example.org/ZQA1)\n";
  assert.equal(fullCheck(inList, "sections").status, "pass");
  assert.equal(fullCheck(inList, "sections").detail, "1 section, 1 carrying a file list");
});

test("item 2: a single top-level H1 after non-H1 opening text fails h1-title without flagging a second H1", () => {
  const doc = "Intro paragraph\n\n# Only H1\n\n## Docs\n\n- [A](https://example.org/ZQA1)\n";
  assert.equal(fullCheck(doc, "h1-title").status, "fail");
  assert.ok(!fullCheck(doc, "sections").detail.includes("out of place"));
});

test("item 2: deliberate heading readings and non-heading shapes stay unchanged (control)", () => {
  // Link reference definition before title still fails h1-title (deliberate reading).
  assert.equal(fullCheck("[a]: https://example.org/ZQA1\n# Title\n\n## Docs\n\n- [a]\n", "h1-title").status, "fail");
  assert.equal(fullCheck("[a]: https://example.org/ZQA1\nTitle\n===\n\n## Docs\n\n- [a]\n", "h1-title").status, "fail");
  // Bare "##" without space or tab is not counted as an H2 (deliberate reading).
  assert.match(fullCheck("# T\n\n##\n\n- [A](https://example.org/ZQA1)\n", "sections").detail, /^no H2 sections found/);
  // Heading after empty list item + blank line IS top-level H2 (CommonMark 5.2).
  assert.match(fullCheck(head + "-\n\n  ## Top H2\n\n- [A](https://example.org/ZQA1)\n", "sections").detail, /^2 sections/);
  // Setext underline after blockquote or list item without matching container is not a heading.
  assert.equal(fullCheck("> Title\n===\n\n## Docs\n\n- [A](https://example.org/ZQA1)\n", "h1-title").status, "fail");
  assert.equal(fullCheck("- Title\n===\n\n## Docs\n\n- [A](https://example.org/ZQA1)\n", "h1-title").status, "fail");
});

// --- Item 3 (no-html, M3): CommonMark raw HTML alignment ---

const htmlStatus = (body: string): string => check("- [A](https://example.org/ZQA1)\n\nIntro.\n\n" + body, "no-html").status;

test("item 3: unclosed inline HTML comments and cross-block comments do not warn, while block-start and short comments warn", () => {
  assert.equal(htmlStatus("See <!-- unclosed comment\n"), "pass");
  assert.equal(htmlStatus("See <!-- a --!> here.\n"), "pass");
  assert.equal(htmlStatus("See <!-- a\n\nb --> here.\n"), "pass");
  assert.equal(htmlStatus("See <!-- a\n# H\nb --> here.\n"), "pass");
  assert.equal(htmlStatus("See <!--> here.\n"), "warn");
  assert.equal(htmlStatus("See <!---> here.\n"), "warn");
  assert.equal(htmlStatus("See <!-- -- --> here.\n"), "warn");
  assert.equal(htmlStatus("<!-- unclosed block comment\n"), "warn");
});

test("item 3: multi-line tags stop at block boundaries and work across blockquote prefixes", () => {
  assert.equal(htmlStatus("See <div\n\nclass=\"x\"> text.\n"), "pass");
  assert.equal(htmlStatus("See <div\n# H\n> text.\n"), "pass");
  assert.equal(htmlStatus("See <div\n> quote\n"), "pass");
  assert.equal(htmlStatus("See </div\n\n> text.\n"), "pass");
  assert.equal(htmlStatus("See <div id=\"a\n\nb\"> text.\n"), "pass");
  assert.equal(htmlStatus("See <div\nclass=\"x\"> text.\n"), "warn");
  assert.equal(htmlStatus("> See <span\n> id=\"x\"> text.\n"), "warn");
  assert.equal(htmlStatus("> See <span\n> id=\"x\"\n> > nested>\n"), "pass");
});

test("item 3: multi-line angle destinations, link titles, and definitions do not warn, while invalid targets warn", () => {
  assert.equal(htmlStatus("[Guide\ntext](<api>)\n"), "pass");
  assert.equal(htmlStatus("[Guide](\n<api>)\n"), "pass");
  assert.equal(htmlStatus("[Guide](<a" + BS + ">b>)\n"), "pass");
  assert.equal(htmlStatus("![Alt\ntext](<api>)\n"), "pass");
  assert.equal(htmlStatus("[r]: <api>\n\n[r]\n"), "pass");
  assert.equal(htmlStatus("[r]:\n  <api>\n\n[r]\n"), "pass");
  assert.equal(htmlStatus('[r]: https://example.org/ZQA1 "<div>"\n\n[r]\n'), "pass");
  assert.equal(htmlStatus('[Guide](https://example.org/ZQA1 "<b>bold</b>")\n'), "pass");
  assert.equal(htmlStatus("[Guide](https://example.org/ZQA1 (<span>))\n"), "pass");
  assert.equal(htmlStatus("[Guide](https://example.org/ZQA1/<b>)\n"), "pass");
  // Unclosed title makes the link invalid, so <api> is raw HTML again.
  assert.equal(htmlStatus('[Guide](<api> "unclosed)\n'), "warn");
  // A backtick inside a definition title cannot pair with a backtick on the following paragraph line.
  assert.equal(htmlStatus('[r]: https://example.org/ZQA1 "`"\nSee <div> `\n'), "warn");
});

test("item 3: indented code, slash email autolinks, and non-ASCII unquoted values", () => {
  assert.equal(htmlStatus("    <div>indented code</div>\n"), "pass");
  assert.equal(htmlStatus("- item\n\n      <div>indented in list</div>\n"), "pass");
  assert.equal(htmlStatus("See <a/b@example.org> and <a+b/c@example.org>.\n"), "pass");
  assert.equal(htmlStatus("See <span id=\u00a0> text.\n"), "warn");
});

test("item 3: type 6 raw HTML block openers warn when closed with > or ending before EOF", () => {
  assert.equal(htmlStatus("</div attr=1>\n"), "warn");
  assert.equal(htmlStatus("</div/>\n"), "warn");
  assert.equal(htmlStatus("</div />\n"), "warn");
  assert.equal(htmlStatus("<div\nfoo\n\nMore text.\n"), "warn");
  assert.equal(htmlStatus("</div\n\nMore text.\n"), "warn");
});

test("item 3: R1 class 6 (tag whitespace), R5 (embedded tags and mid-doc openers), deliberate readings, and linearity (control)", async () => {
  // R1 class 6: non-ASCII / form-feed whitespace inside tags keeps 0.9.11 & commonmark.js reading.
  assert.equal(htmlStatus('See <div\u00a0id="x"> text.\n'), "warn");
  assert.equal(htmlStatus("See </div\u00a0> text.\n"), "warn");
  assert.equal(htmlStatus("See <div\f> text.\n"), "warn");
  assert.equal(htmlStatus("See <span id=\f> text.\n"), "pass");
  assert.equal(htmlStatus('<div\u00a0@click="x"\n\n>\n> quote\n'), "warn");
  assert.equal(htmlStatus("- item <br\u00a0@click=\u00a0> end.\n"), "pass");
  assert.equal(htmlStatus("Text <x1\u00a0id=\n\u00a0>\n\nmore\n"), "pass");
  // R5: tags embedded in inline/block PI/CDATA/declarations and mid-doc incomplete openers still warn.
  assert.equal(htmlStatus("See <![CDATA[<b>]]> and <?pi <b>?> and <!DOCTYPE <b>>.\n"), "warn");
  assert.equal(htmlStatus("<![CDATA[<b>]]>\n"), "warn");
  assert.equal(htmlStatus("<div\nfoo\n\n> quote\n"), "warn");
  assert.equal(htmlStatus("</div\n\n> end.\n"), "warn");
  // Deliberate HTML5/framework attribute rules and malformed bracket shapes.
  assert.equal(htmlStatus("See <div @click=\"x\"> and <img/src=x> and <p \u00e4=1>.\n"), "warn");
  assert.equal(htmlStatus("](<img src=x>)\n"), "warn");
  assert.equal(htmlStatus("[a] ](<img src=x>)\n"), "warn");
  // Deliberate non-warning cases: plain PI/declaration/CDATA without tags, incomplete block opener at EOF.
  assert.equal(htmlStatus("<?xml version=\"1.0\"?>\n"), "pass");
  assert.equal(htmlStatus("<!DOCTYPE html>\n"), "pass");
  assert.equal(htmlStatus("<![CDATA[text]]>\n"), "pass");
  assert.equal(htmlStatus("<div\nfoo\n"), "pass");
  assert.equal(htmlStatus("<div class=\"x\"\n"), "pass");
  // Linearity on hostile no-html inputs.
  const work = (body: string) => htmlStatus(body);
  for (const unit of ["<!-- ", "<![CDATA[ ", "<? ", "<!A ", "<a/b ", "[a](<x "]) {
    await assertLinear(JSON.stringify(unit), work, unit.repeat(2000), unit.repeat(8000));
  }
});

// --- Item 4 (CommonMark 4.6 raw HTML block start): interrupting paragraphs and inside containers ---

test("item 4: raw HTML blocks of types 1-6 interrupt paragraphs and hide links and headings", () => {
  assert.equal(count("para\n<div>\n[B](https://example.org/ZQB1)\n"), 0);
  assert.equal(count("para\n<div/>\n[B](https://example.org/ZQB2)\n"), 0);
  assert.equal(count("para\n<pre>\n[B](https://example.org/ZQB3)\n</pre>\n[C](https://example.org/ZQC3)\n"), 1);
  assert.equal(count("para\n<!--\n[B](https://example.org/ZQB4)\n-->\n[C](https://example.org/ZQC4)\n"), 1);
  assert.equal(count("para\n<?\n[B](https://example.org/ZQB5)\n?>\n[C](https://example.org/ZQC5)\n"), 1);
  assert.equal(count("para\n<!A\n[B](https://example.org/ZQB6)\n>\n[C](https://example.org/ZQC6)\n"), 1);
  assert.equal(count("para\n<![CDATA[\n[B](https://example.org/ZQB7)\n]]>\n[C](https://example.org/ZQC7)\n"), 1);
  assert.equal(fullCheck(head + "para\n<div>\n# Second H1\n## Inside H2\n\n- [A](https://example.org/ZQA1)\n", "sections").detail, "1 section, 1 carrying a file list");
});

test("item 4: raw HTML blocks inside blockquotes hide inner markdown and close when the quote ends", () => {
  assert.equal(count("> <div>\n> [B](https://example.org/ZQE1)\n"), 0);
  assert.equal(count("> <div>\n[B](https://example.org/ZQE2)\n"), 1);
  assert.equal(count("> <!--\n> [B](https://example.org/ZQE3)\n"), 0);
  assert.equal(count("> <!--\n>\n> [B](https://example.org/ZQE4)\n"), 0);
  assert.equal(count("> <!--\n\n[B](https://example.org/ZQE5)\n"), 1);
  assert.equal(count("> <!--\n[B](https://example.org/ZQE6)\n"), 1);
  assert.equal(count("> <span>\n> [B](https://example.org/ZQE7)\n"), 0);
  assert.equal(count("> <!A\n> text\n> [B](https://example.org/ZQE8)\n> end>\n> [C](https://example.org/ZQF8)\n"), 1);
});

test("item 4: raw HTML blocks inside list items and empty items follow item indentation and close on dedent", () => {
  assert.equal(count("- <div>\n  [B](https://example.org/ZQG1)\n"), 0);
  assert.equal(count("- <div>\n[B](https://example.org/ZQG2)\n"), 1);
  assert.equal(count("- <!--\n\n  [B](https://example.org/ZQG3)\n"), 0);
  assert.equal(count("- <!--\n\n[B](https://example.org/ZQG4)\n"), 1);
  assert.equal(count("- <span>\n  [B](https://example.org/ZQG5)\n"), 0);
  assert.equal(count("-\n  <div>\n  [B](https://example.org/ZQG6)\n"), 0);
  assert.equal(count("- item\n  <div>\n  [B](https://example.org/ZQG7)\n"), 0);
  assert.equal(count("- item\n<div>\n[B](https://example.org/ZQG8)\n"), 0);
  assert.equal(count("- > <div>\n  > [B](https://example.org/ZQG9)\n"), 0);
});

test("item 4: type 7 closing and self-closing pre/script/style/textarea tags start blocks outside paragraphs", () => {
  assert.equal(count("</pre>\n[B](https://example.org/ZQH1)\n"), 0);
  assert.equal(count("<pre/>\n[B](https://example.org/ZQH2)\n"), 0);
  assert.equal(count("</script>\n[B](https://example.org/ZQH3)\n"), 0);
  assert.equal(count("---\n<span>\n[B](https://example.org/ZQH4)\n"), 0);
  assert.equal(count("```\ncode\n```\n<span>\n[B](https://example.org/ZQH5)\n"), 0);
  assert.equal(count("    indented\n<span>\n[B](https://example.org/ZQH6)\n"), 0);
});

test("item 4: no-html warns on non-standard closing tags, unclosed comments, and non-EOF openers inside containers and interrupting blocks", () => {
  assert.equal(htmlStatus("> </div attr=1>\n"), "warn");
  assert.equal(htmlStatus("> <!-- unclosed\n"), "warn");
  assert.equal(htmlStatus("para\n<div\nfoo\n\nMore text.\n"), "warn");
});

test("item 4: R1 class 7, R5 embedded/blockquote openers, type 7 non-interruption, and HTML block linearity (control)", async () => {
  // R1 class 7: lazy type-7 tags under container paragraphs keep 0.9.11 reading where commonmark.js and micromark disagree.
  assert.match(
    fullCheck("# Site\n\n> Summary.\n\n> quote\n</pre>\n<br>\n <![CDATA[\n\n## Docs\n\n- [z](https://e.com/z)\n", "sections").detail,
    /^1 section/,
  );
  assert.equal(count("> quote para\n  </span>\n> [Q](https://example.org/ZQR9)\n"), 1);
  // R5: tags inside PI/CDATA blocks and blockquote incomplete openers with ">" warn (matching 0.9.11, commonmark.js, micromark).
  assert.equal(htmlStatus("> <?pi\n> <b>\n> ?>\n"), "warn");
  assert.equal(htmlStatus("para\n<![CDATA[\n<b>\n]]>\n"), "warn");
  assert.equal(htmlStatus("> <div\n> foo\n"), "warn");
  // Deliberate non-warning cases: plain PI/CDATA without tags and EOF incomplete opener with no ">".
  assert.equal(htmlStatus("> <?pi\n> text\n> ?>\n"), "pass");
  assert.equal(htmlStatus("para\n<![CDATA[\ntext\n]]>\n"), "pass");
  assert.equal(htmlStatus("> <div\n"), "pass");
  assert.equal(count("para\n<span>\n[B](https://example.org/ZQI1)\n"), 1);
  assert.equal(count("para\n</pre>\n[B](https://example.org/ZQI2)\n"), 1);
  assert.equal(count("para\n<pre/>\n[B](https://example.org/ZQI3)\n"), 1);
  assert.equal(count("[r]: https://example.org/ZQI4\n<span>\n[r]\n"), 1);
  // Deliberate reading: a backtick pair across a raw HTML block stays a code span for no-html.
  assert.equal(htmlStatus("`a\n<div>\nb`\n"), "pass");
  // Linearity on repeated interrupting and nested HTML blocks.
  const work = (body: string) => check(body);
  for (const unit of ["x\n<div>\n\n", "- <div>\n\n", "> <!--\n\n", "<span a='x' b='y'>\n\n"]) {
    await assertLinear(JSON.stringify(unit), work, head + unit.repeat(1000), head + unit.repeat(4000));
  }
});



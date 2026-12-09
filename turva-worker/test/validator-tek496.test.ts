import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "../src/worker.ts";
import { validatorEnv } from "../test-support/validator-env.ts";

// Growth check for the tests that say a scan "stays linear".
// The package turva-llms-txt-validator keeps the same function in test/growth.ts; it is inline here
// because this repo's test runner would treat a shared file in test/ as a test.
//
// Why a ratio and not a limit in milliseconds. A fixed limit fails on a slow CI runner and lets a
// slow but quadratic scan through. Two inputs of one shape, the second about four times the first,
// are timed instead. A linear scan takes about four times as long on the larger one, a quadratic
// scan about sixteen times, and the limit sits between the two on the log scale: sizes ** 1.5, which
// is 8 for 4x the input and about 22.6 for 8x. Each input is timed several times and the fastest
// run counts, because load on the machine only ever adds time, never removes it. The small input is
// repeated until one sample takes at least 1 ms, so the clock resolution does not decide the ratio and
// the samples stay short: a short sample is likelier to fall between two interruptions of a busy machine.
// The check passes as soon as nine rounds give a ratio under the limit. On a loaded machine the ratio
// of the fastest runs can sit above the limit because the larger input was interrupted more often, so
// more rounds are taken, at most 60 and at most four seconds, before the check fails. A scan that is
// really quadratic stays above the limit through all of them (checked against a deliberately quadratic scan).
async function timeIt(work: (input: string) => unknown, input: string, reps: number): Promise<number> {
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

async function growthRatio(work: (input: string) => unknown, small: string, large: string, limit: number = Infinity): Promise<{ ratio: number; rounds: number }> {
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

async function assertLinear(label: string, work: (input: string) => unknown, small: string, large: string): Promise<void> {
  const sizes = large.length / small.length;
  const limit = growthLimit(sizes);
  const g = await growthRatio(work, small, large, limit);
  assert.ok(g.ratio < limit, label + ": " + sizes.toFixed(1) + "x the input took " + g.ratio.toFixed(1) + "x as long after " + g.rounds + " rounds, limit " + limit.toFixed(1));
}

// Regression tests for Tek-496 (outside audit 2026-09-26): the hosted llms.txt validator reads the
// H1, the links, the order of headings, the link targets and the media type the way the format and
// CommonMark do, refuses localhost.localdomain, masks the discovery targets it shows and says when
// it read only part of a long head. The first cases gave the opposite result before the change. The file
// has grown since: the guards (the base file stays valid, turva.dev's own llms.txt stays valid) pin results
// that were right before the change and still are, and the Tek-564, Tek-565 and Tek-745 (K10b) cases were
// added later with their own changes.

const BS = String.fromCharCode(92);
const ESC = String.fromCharCode(27);
const base = "# Example\n\n> Summary.\n\n## Docs\n\n- [Guide](https://example.com/guide)\n";

async function check(llms: string, { contentType = "text/plain; charset=utf-8", home = "" } = {}) {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u === "https://example.com/llms.txt") return new Response(llms, { status: 200, headers: { "content-type": contentType } });
    if (u === "https://example.com/") return new Response(home, { status: home ? 200 : 404, headers: { "content-type": "text/html" } });
    throw new Error("unexpected fetch to " + u);
  };
  try {
    const res = await worker.fetch(new Request("https://turva.dev/llms-txt-validator?url=example.com", { headers: { accept: "application/json" } }), validatorEnv());
    assert.equal(res.status, 200);
    return JSON.parse(await res.text());
  } finally {
    globalThis.fetch = realFetch;
  }
}
const status = (body: { checks: { id: string; status: string }[] }, id: string) => body.checks.find((c) => c.id === id)!.status;

test("Tek-496: the base file stays valid", async () => {
  assert.equal((await check(base)).summary, "valid");
});

test("Tek-496, H1: whitespace after the marker is allowed, a heading with no text is not", async () => {
  for (const t of ["#  Example", "#\tExample", "# Example #", "   # Example"]) {
    assert.equal(status(await check(base.replace("# Example", t)), "h1-title"), "pass", t);
  }
  for (const t of ["# ###", "#", "#   #  "]) {
    const body = await check(base.replace("# Example", t));
    assert.equal(status(body, "h1-title"), "fail", t);
    assert.match(body.checks.find((c: { id: string }) => c.id === "h1-title").detail, /has no text/, t);
  }
  assert.equal(status(await check(base.replace("# Example", "#Example")), "h1-title"), "fail");
});

// F08 (Tek-496 audit round): the summary check used to trim the line before testing it, which
// erases the difference between a blockquote and an indented code block. Four spaces or a tab
// makes the line a code block under CommonMark, not a summary, and up to three spaces is still
// a blockquote, the same boundary the H1 check above already allows.
test("Tek-496, summary: an indented code block is not a blockquote summary", async () => {
  for (const line of ["    > this is an indented code block", "\t> tab-indented, also a code block"]) {
    const body = await check(base.replace("> Summary.", line));
    assert.equal(status(body, "summary"), "warn", line);
  }
  for (const line of ["> Summary.", "   > three spaces is still a blockquote"]) {
    assert.equal(status(await check(base.replace("> Summary.", line)), "summary"), "pass", line);
  }
});

test("Tek-496, links: code, an escaped bracket and an image are not links", async () => {
  for (const line of ["- `[Guide](https://example.com/guide)`", "- " + BS + "[Guide](https://example.com/guide)", "- ![Guide](https://example.com/guide)", "- ``[Guide](https://example.com/guide)``"]) {
    const body = await check(base.replace("- [Guide](https://example.com/guide)", line));
    assert.equal(status(body, "links"), "warn", line);
    assert.equal(body.summary, "valid with warnings", line);
  }
});

test("Tek-496, links: an ordered list, a tab, a title and an angle target are links", async () => {
  for (const line of ["1. [Guide](https://example.com/guide)", "2) [Guide](https://example.com/guide)", "-\t[Guide](https://example.com/guide)", "- [Guide](https://example.com/guide \"Guide\")", "- [Guide](https://example.com/guide 'Guide')", "- [Guide](<https://example.com/guide>)", "- [Guide](  https://example.com/guide  )", "- " + BS + "![Guide](https://example.com/guide)", "- " + BS + BS + "[Guide](https://example.com/guide)", "- `x` [Guide](https://example.com/guide) `y`"]) {
    assert.equal((await check(base.replace("- [Guide](https://example.com/guide)", line))).summary, "valid", line);
  }
});

test("Tek-496, links: one line ending may stand around the destination, a blank line may not", async () => {
  const wrapped = await check(base + "\nSee [the guide](https://example.com/guide\n) and [more](\nhttps://example.com/more).\n");
  assert.match(wrapped.checks.find((c: { id: string }) => c.id === "links").detail, /^3 links, all absolute URLs/);
  const broken = await check(base + "\nSee [the guide](\n\nhttps://example.com/guide).\n");
  assert.match(broken.checks.find((c: { id: string }) => c.id === "links").detail, /^1 link, all absolute URLs/);
});

test("Tek-496, structure: a second H1 warns and names its line, an H3 before the first H2 passes since llms.txt v2.1", async () => {
  const extra = await check(base.replace("## Docs", "# Extra heading\n\n## Docs"));
  assert.equal(status(extra, "sections"), "warn");
  assert.match(extra.checks.find((c: { id: string }) => c.id === "sections").detail, /heading at line 5 is out of place/);
  assert.equal(status(await check(base.replace("## Docs", "### Extra heading\n\n## Docs")), "sections"), "pass");
  assert.equal(status(await check(base.replace("## Docs", "# Another\n\n## Docs")), "sections"), "warn");
  assert.equal(status(await check(base + "\n# Another\n"), "sections"), "warn");
  assert.equal(status(await check(base + "\n### Sub\n\n- [B](https://example.com/b)\n"), "sections"), "pass");
  assert.equal(status(await check(base.replace("## Docs", "```\n### in a fence\n```\n\n## Docs")), "sections"), "pass");
});

test("Tek-496, links: a target the URL parser refuses is not an absolute URL", async () => {
  for (const u of ["https://%", "https://example.com:99999/", "https://[", "https://user@", "https://example.com:bogus/"]) {
    const body = await check(base.replace("https://example.com/guide", u));
    assert.equal(status(body, "links"), "warn", u);
    assert.match(body.checks.find((c: { id: string }) => c.id === "links").detail, /not valid http or https URLs/, u);
  }
  assert.equal(status(await check(base.replace("https://example.com/guide", "HTTPS://EXAMPLE.COM/guide")), "links"), "pass");
});

test("Tek-496, content type: the media type is compared whole", async () => {
  for (const ct of ["application/x-text/plain", "text/markdownish", "application/json; x=text/plain"]) {
    assert.equal(status(await check(base, { contentType: ct }), "content-type"), "warn", ct);
  }
  for (const ct of ["text/plain", "text/markdown; charset=utf-8", "Text/Plain ; charset=utf-8"]) {
    assert.equal(status(await check(base, { contentType: ct }), "content-type"), "pass", ct);
  }
});

test("Tek-496, host: localhost.localdomain is refused without a fetch", async () => {
  const realFetch = globalThis.fetch;
  const seen: string[] = [];
  globalThis.fetch = async (url) => { seen.push(String(url)); throw new Error("must not be called"); };
  try {
    const res = await worker.fetch(new Request("https://turva.dev/llms-txt-validator?url=localhost.localdomain", { headers: { accept: "application/json" } }), validatorEnv());
    assert.equal(res.status, 400);
    assert.deepEqual(seen, []);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("Tek-496, discovery: a shown target is masked and carries no control character", async () => {
  const marker = "m" + Math.random().toString(36).slice(2);
  const home = "<head><link rel=\"describedby\" href=\"https://u:" + marker + "@example.com/llms.txt?token=" + marker + "#" + marker + "\">" +
    "<link rel=\"alternate\" type=\"text/markdown\" href=\"/index.md?k=" + marker + ESC + "[2J\"></head>";
  const body = await check(base, { home });
  const text = JSON.stringify(body.checks);
  assert.ok(!text.includes(marker), "no user name, password, query value or fragment in the report");
  assert.ok(!body.checks.some((c: { detail: string }) => c.detail.includes(ESC)), "no ESC in any detail");
  assert.equal(status(body, "v2-describedby"), "pass");
  assert.match(body.checks.find((c: { id: string }) => c.id === "v2-markdown-alternate").detail, /to \/index\.md\?\*\*\*/);
});

test("Tek-496, discovery: a relation past the 65,536 character cap is reported as not found in the part read", async () => {
  const links = "<link rel=\"describedby\" href=\"/llms.txt\"><link rel=\"alternate\" type=\"text/markdown\" href=\"/index.md\">";
  const long = "<html><head><meta name=\"pad\" content=\"" + "x".repeat(65536) + "\">" + links + "</head><body></body></html>";
  const body = await check(base, { home: long });
  assert.equal(status(body, "v2-describedby"), "info");
  assert.match(body.checks.find((c: { id: string }) => c.id === "v2-describedby").detail, /first 65,536 UTF-16 code units of the head/);
  const short = await check(base, { home: "<head>" + links + "</head>" });
  assert.equal(status(short, "v2-describedby"), "pass");
});

// Tek-745 K10b: the home page is read up to 256 KiB. A page cut inside a long comment or script reaches the
// relation scan with a short head, because the head drops comments and scripts before it is measured, so the
// text says what was read. Only the text moves: the status stays info and the summary does not change.
test("Tek-745 K10b: a home page cut by the 256 KiB read limit reports the part that was read", async () => {
  const links = "<link rel=\"describedby\" href=\"/llms.txt\"><link rel=\"alternate\" type=\"text/markdown\" href=\"/index.md\">";
  const detailOf = (body: { checks: { id: string; detail: string }[] }, id: string) => body.checks.find((c) => c.id === id)!.detail;
  const pad = "x".repeat(300 * 1024);
  const cutInComment = await check(base, { home: "<!doctype html><html><head><title>t</title><!-- " + pad + " -->" + links + "</head><body></body></html>" });
  const cutInScript = await check(base, { home: "<!doctype html><html><head><title>t</title><script>" + pad + "</script>" + links + "</head><body></body></html>" });
  for (const body of [cutInComment, cutInScript]) {
    assert.equal(status(body, "v2-describedby"), "info");
    assert.equal(status(body, "v2-markdown-alternate"), "info");
    assert.equal(detailOf(body, "v2-describedby"),
      "no rel=\"describedby\" in the first 256 KiB of the home page, the part that was read, or in the Link header; v2 recommends it so an agent finds the file without guessing");
    assert.equal(detailOf(body, "v2-markdown-alternate"),
      "no rel=\"alternate\" type=\"text/markdown\" in the first 256 KiB of the home page, the part that was read, or in the Link header; v2 recommends it so an agent finds the markdown form without guessing");
    assert.equal(body.summary, "valid");
  }
  // a head that is itself over the 65,536 character cap keeps its own text, cut by the read limit or not
  const longHead = await check(base, { home: "<html><head>" + "<meta name=\"a\" content=\"b\">".repeat(12000) + links + "</head></html>" });
  assert.match(detailOf(longHead, "v2-describedby"), /^no rel="describedby" in the first 65,536 UTF-16 code units of the head, the part that was read, or in the Link header;/);
  // a page under the limit, and a relation before the cut, keep their old wording and result
  const small = await check(base, { home: "<head><title>t</title></head>" });
  assert.match(detailOf(small, "v2-describedby"), /^no rel="describedby" in the head or the Link header;/);
  const before = await check(base, { home: "<head>" + links + "<!-- " + pad + " --></head>" });
  assert.equal(status(before, "v2-describedby"), "pass");
  assert.equal(detailOf(before, "v2-describedby"), "rel=\"describedby\" to /llms.txt");
});

test("Tek-496: turva.dev's own llms.txt stays valid", async () => {
  const res = await worker.fetch(new Request("https://turva.dev/llms-txt-validator?url=turva.dev", { headers: { accept: "application/json" } }), validatorEnv());
  const body = JSON.parse(await res.text());
  assert.equal(body.summary, "valid");
});

// The scan is measured by its growth, not by a wall clock: four times the input takes about four
// times as long when the scan is linear and sixteen times when it is quadratic. A fixed time limit
// passed on this machine and failed on a slower CI runner once.
test("Tek-496: the link scan stays linear on hostile input", async () => {
  const hostile = (k: number) => "# T\n\n## S\n\n- " + "[a](x \"".repeat(Math.round(4000 * k)) + "\n" + " ``".repeat(Math.round(3000 * k)) + "`\n" + BS.repeat(Math.round(10000 * k)) + "[a](b)\n" + "[a](<".repeat(Math.round(4000 * k)) + "\n" + "[a](".repeat(Math.round(8000 * k)) + "\n# " + " #".repeat(Math.round(5000 * k)) + "x";
  // Both sizes stay under the 256 KB body cap, or the larger one would be cut before the scan.
  await assertLinear("hostile link text", (text) => check(text), hostile(0.5), hostile(2));
});

// Tek-564 (outside re-check W36 to W44, V1): a second H1 written as a setext heading, one text
// line over a run of "=", warns like "# Second title" does, with the same detail and the line of
// the text. Before v3.203.0 only the "#" form was read after the title. The package
// turva-llms-txt-validator mirrors this from 0.3.19.
const sectionsOf = async (text: string) => (await check(text)).checks.find((c: { id: string }) => c.id === "sections");
const setextBetween = base.replace("## Docs", "Second title\n============\n\n## Docs");
const atxBetween = base.replace("## Docs", "# Second title\n\n## Docs");
const setextAfter = base + "\nSecond title\n============\n";
const atxAfter = base + "\n# Second title\n";

test("Tek-564: a setext second H1 between the title and the first H2 warns and names its text line", async () => {
  const body = await check(setextBetween);
  const s = body.checks.find((c: { id: string }) => c.id === "sections");
  assert.equal(s.status, "warn");
  assert.match(s.detail, /heading at line 5 is out of place/);
  assert.equal(body.summary, "valid with warnings");
});

test("Tek-564: a setext second H1 after the last section warns and names its text line", async () => {
  const body = await check(setextAfter);
  const s = body.checks.find((c: { id: string }) => c.id === "sections");
  assert.equal(s.status, "warn");
  assert.match(s.detail, /heading at line 9 is out of place/);
  assert.equal(body.summary, "valid with warnings");
});

test("Tek-564: the ATX and the setext form give the same check status and the same detail", async () => {
  for (const [atx, setext] of [[atxBetween, setextBetween], [atxAfter, setextAfter]]) {
    const a = await sectionsOf(atx);
    const s = await sectionsOf(setext);
    assert.equal(s.status, a.status);
    assert.equal(s.detail, a.detail);
    assert.equal(a.status, "warn");
  }
});

test("Tek-564: a setext second H1 ends the section before it, like an ATX one", async () => {
  const withList = base + "\nSecond title\n============\n\n- [More](https://example.com/more)\n";
  assert.equal((await sectionsOf(withList)).detail.startsWith("1 section, 1 carrying a file list"), true);
  const noList = "# Example\n\n> Summary.\n\n## Docs\n\nSecond title\n============\n\n- [Guide](https://example.com/guide)\n";
  const atxNoList = "# Example\n\n> Summary.\n\n## Docs\n\n# Second title\n\n- [Guide](https://example.com/guide)\n";
  assert.equal((await sectionsOf(noList)).detail, (await sectionsOf(atxNoList)).detail);
  assert.match((await sectionsOf(noList)).detail, /but no file list under any of them/);
});

test("Tek-564: CommonMark multi-line and leading-hash setext H1s warn while list and quote continuations stay non-H1", async () => {
  // Since Tek-976 (2026-12-09) the block reader follows CommonMark 4.3: a paragraph of several lines, or "#Second" without a
  // space, underlined with "=" is a second H1 and out of place.
  for (const extra of ["Line one\nSecond title\n============\n", "#Second title\n============\n"]) {
    const s = await sectionsOf(base + "\n" + extra);
    assert.equal(s.status, "warn", extra);
    assert.match(s.detail, /out of place/, extra);
  }
  for (const extra of ["- item\nSecond title\n============\n", "> quote\nSecond title\n============\n"]) {
    const s = await sectionsOf(base + "\n" + extra);
    assert.equal(s.status, "pass", extra);
    assert.ok(!/out of place/.test(s.detail), extra);
  }
  // The underline alone is never a heading, and a fenced pair is code.
  assert.equal((await sectionsOf(base + "\n============\n")).status, "pass");
  assert.equal((await sectionsOf(base + "\n```\nSecond title\n============\n```\n")).status, "pass");
  // A setext title is still the title, and nothing after it is out of place.
  const setextTitle = "Example\n=======\n\n> Summary.\n\n## Docs\n\n- [Guide](https://example.com/guide)\n";
  assert.equal((await check(setextTitle)).summary, "valid");
});

test("Tek-564: a second setext H1 right under a setext title, with no blank line, is out of place", async () => {
  const s = await sectionsOf("Example\n=======\nSecond title\n============\n\n## Docs\n\n- [Guide](https://example.com/guide)\n");
  assert.equal(s.status, "warn");
  assert.match(s.detail, /heading at line 3 is out of place/);
});

test("Tek-564: a thematic break, an HTML block or a link reference definition over = is not a second H1", async () => {
  for (const extra of ["---\n============\n", "***\n============\n", "___\n============\n", "<div>\n============\n", "<!-- c -->\n============\n", "[a]: https://example.com/x\n============\n"]) {
    const s = await sectionsOf(base + "\n" + extra);
    assert.equal(s.status, "pass", extra);
    assert.ok(!/out of place/.test(s.detail), extra);
  }
  // An autolink is paragraph text, so an autolink line over a run of "=" is still a second H1.
  assert.equal((await sectionsOf(base + "\n<https://example.com/x>\n============\n")).status, "warn");
});

// Tek-565 (outside review W46): a four-space line that does not continue a paragraph is indented
// code, so the next unindented "Title" over "===" is a second H1 even after it. The six fixtures
// are the W46 cases, with the line of the text each must name. The package turva-llms-txt-validator
// mirrors this from 0.3.20.
const w46: Record<string, [string, number]> = {
  f1: ["# Site\n\n> Summary\n\nSecond title\n===\n\n## Docs\n- [Doc](https://turva.dev)\n", 5],
  f2: ["# Site\n\n> Summary\n\n    code\nSecond title\n===\n\n## Docs\n- [Doc](https://turva.dev)\n", 6],
  f3: ["# Site\n\n> Summary\n\n    code\n# Second title\n\n## Docs\n- [Doc](https://turva.dev)\n", 6],
  f4: ["# Site\n\n> Summary\n\n## Docs\n- [Doc](https://turva.dev)\n\n---\n\nSecond title\n===\n", 10],
  f5: ["# Site\n\n> Summary\n\n## Docs\n- [Doc](https://turva.dev)\n\n---\n\n    code\nSecond title\n===\n", 11],
  f6: ["# Site\n\n> Summary\n\n## Docs\n- [Doc](https://turva.dev)\n\n---\n\n    code\n# Second title\n", 11]
};

test("Tek-565: a second H1 after an indented code line warns like the ATX form, at the same line", async () => {
  for (const [name, [text, line]] of Object.entries(w46)) {
    const body = await check(text);
    const s = body.checks.find((c: { id: string }) => c.id === "sections");
    assert.equal(s.status, "warn", name);
    assert.match(s.detail, new RegExp("heading at line " + line + " is out of place"), name);
    assert.equal(body.summary, "valid with warnings", name);
  }
});

test("Tek-565: a four-space line inside a paragraph continues a CommonMark multi-line setext H1, while list, quote, and HTML blocks stay non-H1", async () => {
  // Paragraph continuation: under CommonMark 4.3 a four-space line continues the paragraph and "===" turns the whole
  // three-line paragraph (starting at line 5) into a second H1 (Tek-976).
  const para = "# Site\n\n> Summary\n\nPara text\n    continued\nTitle\n===\n\n## Docs\n- [Doc](https://turva.dev)\n";
  const s = await sectionsOf(para);
  assert.equal(s.status, "warn");
  assert.match(s.detail, /heading at line 5 is out of place/);
  assert.equal((await check(para)).summary, "valid with warnings");
  // A list item keeps its blank and indented lines, so "    code" there is a continuation paragraph.
  const l = await sectionsOf(base + "\n    code\nTitle\n===\n");
  assert.equal(l.status, "pass");
  assert.ok(!/out of place/.test(l.detail));
  // Inside a block quote (lazy continuation) or an HTML block, "===" is not a top-level setext H1.
  for (const extra of ["> quote\nTitle\n===\n    code\nTitle\n===", "> quote\nTitle\n===\n\tcode\nTitle\n===", "> quote\nTitle\n===\n    - sub\nTitle\n===", "<div>\n---\n\tcode\nTitle\n==="]) {
    const q = (await sectionsOf(base + "\n" + extra));
    assert.equal(q.status, "pass", extra);
    assert.ok(!/out of place/.test(q.detail), extra);
  }
  // After a link reference definition, "===" starts a new paragraph whose continuation lines become a CommonMark setext H1.
  const afterDef = await sectionsOf(base + "\n[a]: https://example.com/x\n===\n    code\nTitle\n===");
  assert.equal(afterDef.status, "warn");
  assert.match(afterDef.detail, /out of place/);
  // An HTML block of type 1 to 5 runs past blank lines to its end marker.
  for (const extra of ["# T\n\n## Docs\n- [Doc](https://turva.dev)\n\n<!-- a\n\n    b\nTitle\n===\n-->\n", "# T\n\n## Docs\n- [Doc](https://turva.dev)\n\n<pre>\n\n    x\nTitle\n===\n</pre>\n"]) {
    const q = (await sectionsOf(extra));
    assert.ok(!/out of place/.test(q.detail), extra);
  }
});

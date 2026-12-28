import { test } from "node:test";
import assert from "node:assert/strict";
import { assertLinear } from "../test-support/growth.ts";
import { loadInternals } from "../test-support/load-internals.ts";

// The checked site chooses the file and the headers, so the work for them must not grow faster than their size.

interface LlmsCheck { id: string; status: string }
const { validateLlmsTxt, findLinkRelations } = loadInternals<{
  validateLlmsTxt(f: Record<string, unknown>): LlmsCheck[];
  findLinkRelations(html: string, linkHeader: string, readCut?: boolean, homeUrls?: string[]): { describedby: string | null; markdown: string | null };
}>(["validateLlmsTxt", "findLinkRelations"]);
const read = (text: string): LlmsCheck[] => validateLlmsTxt({ status: 200, contentType: "text/plain", text, bytes: Buffer.byteLength(text), truncated: false });
const statusOf = (text: string, id: string): string => read(text).find((c) => c.id === id)!.status;
const linkTo = (target: string): string => "# T\n\n> S.\n\n## Docs\n\n- [G](" + target + "): d\n";

test("a long paragraph before many HTML blocks is read in linear time", async () => {
  const shapes: [string, string, string][] = [
    ["an underline in each block", "a\n", "<?\n=\n```\n?>\n"],
    ["a bracket first and an underline in each block", "[a\n", "<?\n=\n```\n?>\n"],
    ["a bracket first and a fence in each block", "[a\n", "<?\n```\n?>\n"],
  ];
  for (const [name, first, block] of shapes) {
    const file = (n: number): string => first + "a\n".repeat(n * 5) + block.repeat(n);
    await assertLinear(name, read, file(400), file(1600));
  }
});

test("a paragraph that goes on after an HTML block pairs its backticks as before", () => {
  const head = linkTo("https://example.com/g") + "\n";
  const rest = "\n<b>y</b>` z\n";
  assert.equal(statusOf(head + "a `x\n<!-- c -->" + rest, "no-html"), "pass");
  // An underline inside the block ends the paragraph for the lines after it.
  assert.equal(statusOf(head + "a `x\n<!--\n=\n-->" + rest, "no-html"), "warn");
  // A block that leaves a fence open puts the paragraph back, and a later underline ends it again.
  const open = "\n<?\n=\n```\n?>\n";
  assert.equal(statusOf(head + "a `x" + open + "b" + open + rest.slice(1), "no-html"), "pass");
  assert.equal(statusOf(head + "a" + open + "b `x\n=" + rest, "no-html"), "warn");
});

test("a link host over 1,024 characters is no absolute address", () => {
  const host = (n: number): string => "a".repeat(n - 8) + ".example";
  assert.equal(statusOf(linkTo("https://" + host(1024) + "/x"), "links"), "pass");
  assert.equal(statusOf(linkTo("https://" + host(1025) + "/x"), "links"), "warn");
  // The URL parser drops a tab, so a tab hides no long host.
  assert.equal(statusOf(linkTo("https://&#9;/" + host(1025) + "/x"), "links"), "warn");
  assert.equal(statusOf(linkTo("<https://\t/" + host(1025) + "/x>"), "links"), "warn");
  // Only the host counts, not what stands around it.
  assert.equal(statusOf(linkTo("https://example.com/" + "p".repeat(3000)), "links"), "pass");
  assert.equal(statusOf(linkTo("https://example.com?" + "q".repeat(3000)), "links"), "pass");
  assert.equal(statusOf(linkTo("https://" + "u".repeat(3000) + "@example.com/"), "links"), "pass");
});

test("an anchor is resolved for the first hundred Link values that would be used", () => {
  const home = ["https://example.com/"];
  const other = '</o.txt>; rel="describedby"; anchor="/other"';
  const own = '</llms.txt>; rel="describedby"; anchor="/"';
  const list = (...parts: string[]): string => parts.join(", ");
  const many = (value: string, n: number): string[] => new Array<string>(n).fill(value);
  assert.equal(findLinkRelations("", list(...many(other, 99), own), false, home).describedby, "/llms.txt");
  assert.equal(findLinkRelations("", list(...many(other, 100), own), false, home).describedby, null);
  // A value without an anchor, and one with another relation, take nothing from the hundred.
  assert.equal(findLinkRelations("", list(...many(other, 200), '</llms.txt>; rel="describedby"'), false, home).describedby, "/llms.txt");
  assert.equal(findLinkRelations("", list(...many('</n>; rel="next"; anchor="/other"', 200), own), false, home).describedby, "/llms.txt");
});

test("many anchored Link values against a long home address stay linear", async () => {
  const work = (input: string): unknown => findLinkRelations("", "<>;anchor=a,".repeat(input.length / 12), false, ["https://example.com/#" + input]);
  await assertLinear("anchored values", work, "x".repeat(6000), "x".repeat(24000));
});

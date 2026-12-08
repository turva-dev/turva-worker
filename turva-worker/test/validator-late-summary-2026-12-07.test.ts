import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypes } from "../test-support/strip-types.ts";

// The ChatGPT outside read of 2026-12-07, finding S26 (fix plan SK14). A heading-like line inside a raw HTML block ended the
// scan for a late summary, so the detail dropped the line number that the tool page promises. The lines of raw HTML blocks are
// now masked like fences in that scan, as the sections check already did. Case B of the verifier is the regression; A, C and D
// are the controls it was measured against. The status is warn in all four cases. The package turva-llms-txt-validator carries
// the same cases. The functions are not exported, so they run from the type-stripped source.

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
const validate = loadValidate();
const summary = (text: string): Check => {
  const c = validate({ status: 200, contentType: "text/plain", text, bytes: Buffer.byteLength(text), truncated: false }).find((x) => x.id === "summary");
  assert.ok(c, "a summary check");
  return c;
};

const tail = "\n\n## Docs\n\n- [A](https://example.com/a): x\n";
const CASES: Array<[string, string]> = [
  ["A control, a late summary after prose", "# Site\n\nIntro text.\n\n> late summary" + tail],
  ["B an HTML block with a heading-like line, then a late summary", "# Site\n\n<div>\n## Docs\n</div>\n\n> late summary" + tail],
  ["C an HTML block without a heading-like line, then a late summary", "# Site\n\n<div>\ntext\n</div>\n\n> late summary" + tail],
  ["D a fenced block with a heading-like line, then a late summary", "# Site\n\n```\n## Docs\n```\n\n> late summary" + tail],
];

for (const [name, text] of CASES) {
  test(`S26: ${name} warns with the line number of the late summary`, () => {
    const c = summary(text);
    assert.equal(c.status, "warn");
    const line = text.split("\n").indexOf("> late summary") + 1;
    assert.match(c.detail, new RegExp("the blockquote at line " + line + " comes after other text"));
  });
}

test("S26 control: a real H2 before the blockquote still ends the scan", () => {
  const c = summary("# Site\n\nIntro.\n\n## Docs\n\n> later quote\n\n- [A](https://example.com/a): x\n");
  assert.equal(c.status, "warn");
  assert.equal(c.detail, "recommended by the format (> short summary), not required");
});

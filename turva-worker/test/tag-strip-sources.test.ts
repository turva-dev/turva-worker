import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

// CodeQL reads this public repository after each push, its tests included. A replace call that deletes tags in one pass can open the alert
// js/incomplete-multi-character-sanitization, because a tag split around an inner one can survive a single pass. New tests have opened it
// more than once, so this test looks for such calls before the push. A test that reads page text has visibleText and unwrapNumbers in
// test-support/html-text.ts.
//
// It reads replace and replaceAll calls that hold their regular expression themselves and replace with an empty string, and tries each
// expression that names the character < on the samples below. It is not CodeQL and does not promise its result: an expression held in a
// variable or built with new RegExp, one that fits none of the samples and the other kinds of the same alert are left to CodeQL.
const SAMPLES = [["<script", "<script>x</script>"], ["<script", '<script type="application/ld+json">x</script>'], ["<style", "<style>x</style>"], ["<iframe", "<iframe>x</iframe>"], ["<!--", "<!-- x -->"]] as const;
const EXPRESSION = /\/((?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\[\n])+)\/([a-z]*)/.source;
const EMPTY = /(?:""|''|``)/.source;
// "", or a function that returns it: () => "", m => "", (m: string) => { return ""; }, function () { return ""; }
const REPLACEMENT = "(?:(?:function\\s*)?(?:\\w+|\\([^()\\n]*\\))\\s*(?:=>\\s*)?(?:\\{\\s*return\\s+)?)?" + EMPTY + "(?:;?\\s*\\})?";
const EMPTY_REPLACE = new RegExp("\\.replace(?:All)?\\s*\\(\\s*" + EXPRESSION + "\\s*,\\s*" + REPLACEMENT + "\\s*,?\\s*\\)", "g");
// The accepted loop is do { prev = text; text = text.replace(...); } while (text !== prev); and nothing else, so that it runs until nothing changes.
const LOOP_HEAD = /\bdo\s*\{\s*(\w+)\s*=\s*(?!\1\b)(\w+);\s*\2\s*=\s*\2$/;

/** The calls that delete the start of a sample, each with its line and whether it stands in the accepted loop. */
function tagDeletes(source: string): { line: number; repeated: boolean }[] {
  return [...source.matchAll(EMPTY_REPLACE)].flatMap((call) => {
    const [text, expression, flags] = [call[0], call[1]!, [...new Set(call[2] + "g")].join("")];
    if (!expression.includes("<")) return [];
    if (!SAMPLES.some(([start, sample]) => [...("a " + sample + " b\n" + sample + "\nc").matchAll(new RegExp(expression, flags))].some((m) => m[0].includes(start)))) return [];
    const end = call.index + text.length;
    const head = LOOP_HEAD.exec(source.slice(Math.max(0, call.index - 200), call.index));
    const tail = source.slice(end, end + 200).replace(/\s+/g, "");
    const repeated = head !== null && tail.startsWith(";}while(" + head[2] + "!==" + head[1] + ")");
    return [{ line: source.slice(0, call.index).split("\n").length, repeated }];
  });
}

test("the scan finds no single-pass tag delete in the tests, the helpers, the Worker source and the checkers", () => {
  const files: string[] = [];
  const found: string[] = [];
  const repeated: string[] = [];
  for (const dir of ["../test/", "../test-support/", "../src/", "../../tools/"]) {
    for (const name of readdirSync(new URL(dir, import.meta.url))) {
      // A name that starts with a dot is a file that another test writes and removes while this one runs.
      if (!/^[^.].*\.m?ts$/.test(name)) continue;
      const file = dir.replaceAll("../", "") + name;
      files.push(file);
      for (const hit of tagDeletes(readFileSync(new URL(dir + name, import.meta.url), "utf8"))) (hit.repeated ? repeated : found).push(file + ":" + hit.line);
    }
  }
  for (const file of ["test/routes.test.ts", "test-support/html-text.ts", "src/worker.ts", "tools/verify.mts"]) assert.ok(files.includes(file), file + " is read");
  assert.ok(repeated.length >= 4, "the scan still reads real calls: " + repeated.join(", "));
  assert.deepEqual(found, [], "read page text with test-support/html-text.ts, or repeat the delete until the text no longer changes");
});

// The calls are put together here, so that this file does not hold one itself.
const call = (expression: string, replacement: string) => "text = text.replace(" + expression + ", " + replacement + ")";
const TAG = "/<[^>]+>/g";
const single = [{ line: 1, repeated: false }];

test("the scan finds a delete in the common spellings of the expression, the replacement and the call", () => {
  const expressions = [
    TAG, "/<[^>]+>/", "/<[^>]*>/g", "/<.*?>/g", "/<\\/?[a-z][^>]*>/gi", "/<\\/?\\w+[^>]*>/g", "/<(?:[^>]+)>/g", "/<([^>]+)>/g", "/<!?\\/?[^>]+>/g",
    "/<[^>]*>?/g", "/<[^<>]{0,500}>/g", "/<[^\\]>]+>/g", "/<[/a-z][^>]*>/g", "/<(?:\"[^\"]*\"|'[^']*'|[^>\"'])*>/g", "/\\s*<[^>]+>\\s*/g", "/(\\s)?<[^>]*>/g",
    "/\\s+|<[^>]+>/g", "/<script>/g", "/<script[\\s\\S]*?<\\/script>/g", "/<SCRIPT[^>]*>/gi", "/[ \\t]*<style[\\s\\S]*?<\\/style>/g", "/<iframe[^>]*>/g", "/\\s*<!--[\\s\\S]*?-->/g",
    "/<!--[\\s\\S]*?-->\\n/g", "/\\n<[^>]+>/g", "/<script type=\"application\\/ld\\+json\">[\\s\\S]*?<\\/script>/g"
  ];
  for (const expression of expressions) assert.deepEqual(tagDeletes(call(expression, '""')), single, expression);
  const replacements = [
    "''", "``", '"" ', '"",', '() => ""', 'm => ""', '(_m) => ""', '(m, p1) => ""', '(m: string) => ""', '() => { return ""; }', 'function () { return ""; }', "function (m) { return '' }"
  ];
  for (const replacement of replacements) assert.deepEqual(tagDeletes(call(TAG, replacement)), single, replacement);
  for (const [from, to] of [[".replace(", ".replaceAll("], [".replace(", ".replace( "], [".replace(", ".replace ("], [", ", " , "], [", ", ",\n  "], [".replace(", "?.replace("]] as const) {
    assert.deepEqual(tagDeletes(call(TAG, '""').replace(from, to)), single, JSON.stringify(to));
  }
  assert.deepEqual(tagDeletes("assert.match(page.trim()" + call(TAG, '""').slice(11) + ".trim(), /x/);"), single);
});

test("the scan leaves alone a replacement that keeps something, another element, a single character and an anchored expression", () => {
  const kept = [
    call(TAG, '" "'), call(TAG, '"$1"'), call(TAG, "(m) => m"), call(TAG, 'm => m + ""'), call('/<span class="nb">([^<]*)<\\/span>/g', '"$1"'),
    call('/<li class="kv">[\\s\\S]*?<\\/li>/g', '""'), call("/</g", '"&lt;"'), call("/</g", '""'), call("/^<[a-zA-Z0-9-]+/", '""'), call("/\\s+/g", '""')
  ];
  for (const text of kept) assert.deepEqual(tagDeletes(text), [], text);
});

test("the scan accepts only the loop that ends when the text no longer changes", () => {
  const strip = call(TAG, '""') + ";";
  assert.deepEqual(tagDeletes("do {\n  prev = text;\n  " + strip + "\n} while (text !== prev);"), [{ line: 3, repeated: true }]);
  assert.deepEqual(tagDeletes("do { prev = text; " + strip + " } while (text !== prev);"), [{ line: 1, repeated: true }]);
  const others = [
    "do { " + strip + " prev = text; } while (text !== prev);", // compares the text with itself, so it runs once
    "do { " + strip + " } while (text !== prev);",
    "do { prev = text; " + strip + " } while (text !== prev && ++n < 1);",
    "do { prev = text; " + strip + " } while (rounds--);",
    "do { text = text; " + strip + " } while (text !== text);",
    "do { prev = other; " + strip + " } while (other !== prev);",
    "do { prev = text; clean" + strip.slice(4) + " } while (text !== prev);",
    "do { prev = text; text = page" + strip.slice(11) + " } while (text !== prev);",
    "do { prev = text; text = text.trim(); " + strip.replaceAll("text", "other") + " } while (text !== prev);",
    "if (dirty) { prev = text; " + strip + " } while (text !== prev) {}"
  ];
  for (const text of others) assert.deepEqual(tagDeletes(text), single, text);
});

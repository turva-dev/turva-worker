import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { tagDeletes } from "../test-support/tag-deletes.ts";

// This test fails on a source that the scan sees deleting tags in one pass, because CodeQL opens an alert for that after the push. What it
// reads, and what it leaves to CodeQL, is in test-support/tag-deletes.ts. turva-mcp holds the same scan and a test of its own. A test that
// reads page text has visibleText and unwrapNumbers in test-support/html-text.ts.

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
    "/<!--[\\s\\S]*?-->\\n/g", "/\\n<[^>]+>/g", "/<script type=\"application\\/ld\\+json\">[\\s\\S]*?<\\/script>/g",
    "/<[^>]*\\/>/g", "/<[a-z]+ class=\"[^\"]*\">/g", "/<[^>]+class=\"x\"[^>]*>/g", "/<script[^>]*src=[^>]*><\\/script>/g"
  ];
  for (const expression of expressions) assert.deepEqual(tagDeletes(call(expression, '""')), single, expression);
  const replacements = [
    "''", "``", '"" ', '"",', '() => ""', 'm => ""', '(_m) => ""', '(m, p1) => ""', '(m: string) => ""', '() => { return ""; }', 'function () { return ""; }', "function (m) { return '' }",
    '(m): string => ""', '(m: string): string => ""', 'm => keep.has(m) ? m : ""', 'm => keep.has(m) ? "" : m', 'm => kept[m] || ""', 'm => keep.has(m) && ""', '(m) => { n++; return ""; }'
  ];
  for (const replacement of replacements) assert.deepEqual(tagDeletes(call(TAG, replacement)), single, replacement);
  for (const [from, to] of [[".replace(", ".replaceAll("], [".replace(", ".replace( "], [".replace(", ".replace ("], [", ", " , "], [", ", ",\n  "], [".replace(", "?.replace("]] as const) {
    assert.deepEqual(tagDeletes(call(TAG, '""').replace(from, to)), single, JSON.stringify(to));
  }
  for (const earlier of ['(/&nbsp;/g, () => " ")', "(/&nbsp;/g, spaces)", '(/&nbsp;/g, m => m + "")']) {
    for (const replacement of ['() => { return ""; }', 'm => keep.has(m) ? m : ""', '""']) {
      assert.deepEqual(tagDeletes("text = text.replace" + earlier + call(TAG, replacement).slice(11)), single, earlier + " then " + replacement);
    }
  }
  assert.deepEqual(tagDeletes("assert.match(page.trim()" + call(TAG, '""').slice(11) + ".trim(), /x/);"), single);
});

test("the scan leaves alone a replacement that keeps something, another element, a single character and an anchored expression", () => {
  const kept = [
    call(TAG, '" "'), call(TAG, '"$1"'), call(TAG, "(m) => m"), call(TAG, 'm => m + ""'), call(TAG, 'm => m === "" ? "a" : m'), call('/<span class="nb">([^<]*)<\\/span>/g', '"$1"'),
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

test("the scan reads an expression as CodeQL does, without its lookarounds and word boundaries", () => {
  const inline = "/<\\/?(?:a|strong|em|b|i|span|code|abbr|sup|sub|small|nobr|mark)(?=[\\s/>])[^>]*>/gi"; // alert 43 of this repository, alert 3 of turva-mcp
  for (const expression of [inline, "/<(?:a|i)(?![a-z])[^>]*>/g", "/<i\\b[^>]*>/g", "/<(?!br)[^>]+>/g", "/(?<!x)<s(?=[)\\]])[^>]*>/g", "/<cript[^>]*>/g"]) {
    assert.deepEqual(tagDeletes(call(expression, '""')), single, expression);
  }
  for (const expression of ["/<\\/?(?:b|i)(?=[\\s/>])>/g", "/<a(?=\\s)[^>]*>/g", "/<a[(?=]>/g"]) assert.deepEqual(tagDeletes(call(expression, '""')), [], expression);
});

test("the scan follows an expression that a constant of the same file holds", () => {
  for (const held of ["const TAGS = " + TAG + ";", "const TAGS: RegExp = " + TAG + ";", "let TAGS = " + TAG + ";"]) {
    assert.deepEqual(tagDeletes(held + "\n" + call("TAGS", '""')), [{ line: 2, repeated: false }], held);
    assert.deepEqual(tagDeletes(held + "\n" + call("TAGS", '" "')), [], held);
  }
  assert.deepEqual(tagDeletes("const SPACES = /\\s+/g;\n" + call("SPACES", '""')), []);
  assert.deepEqual(tagDeletes(call("TAGS", '""')), [], "a name that this file does not hold is left to CodeQL");
});

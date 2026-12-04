import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "../src/worker.ts";
import { validatorEnv } from "../test-support/validator-env.ts";

// Regression tests for the hosted validator and the package turva-llms-txt-validator 0.9.7 (2026-12-04). A differential run
// of the links check against a CommonMark reference (Codex run K11, 2026-12-04) found eight shapes where the count of links
// differed; every case here was reduced from that run, except the destination of a definition, which turned up while
// fixing them, and the expected count was confirmed with micromark, a CommonMark reference implementation, on the same
// text. The package carries the same cases, and the growth-ratio checks of the new
// readers, in test/commonmark-links-2026-12-04.test.ts.

const env = validatorEnv();
const BS = String.fromCharCode(92);
const head = "# T\n\n> s\n\n## Docs\n\n";
const LOOKALIKE = "1 list line looks like a link entry but is not a Markdown link (line 7)";

async function links(body: string): Promise<{ status: string; detail: string }> {
  const text = head + body;
  const orig = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const u = new URL(typeof input === "string" ? input : (input as Request).url);
    if (u.pathname === "/llms.txt") return new Response(text, { status: 200, headers: { "content-type": "text/plain; charset=utf-8" } });
    if (u.pathname === "/") return new Response("<!doctype html><html><head></head><body></body></html>", { status: 200, headers: { "content-type": "text/html" } });
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
  try {
    const res = await worker.fetch(
      new Request("https://turva.dev/llms-txt-validator?url=" + encodeURIComponent("example.com"), { headers: { accept: "application/json" } }),
      env,
      {} as ExecutionContext
    );
    const parsed = JSON.parse(await res.text()) as { checks: { id: string; status: string; detail: string }[] };
    return parsed.checks.find((c) => c.id === "links")!;
  } finally {
    globalThis.fetch = orig;
  }
}
async function count(body: string): Promise<number> {
  const d = (await links(body)).detail;
  if (d.startsWith("no markdown links")) return 0;
  const m = /^(\d+) links?\b/.exec(d);
  assert.ok(m, d);
  return Number(m[1]);
}

test("an escaped > inside an angle-bracket destination belongs to the destination", async () => {
  assert.equal(await count("- [a](<" + BS + ">>)\n"), 1);
  assert.equal(await count("[](<" + BS + ">)\n"), 0);
  assert.equal(await count("[a](<b" + BS + "<c>)\n"), 1);
  assert.equal(await count("[a](<b<c>)\n"), 0);
});

test("a link text that holds an image with a link in its alt text is no link", async () => {
  assert.equal(await count("[![[]()]()]()\n"), 0);
  assert.equal(await count("[a ![b [c](d)](e)](f)\n"), 0);
  assert.equal(await count("- [a ![b](e.png)](https://example.com/a.md)\n"), 1);
});

test("a ] inside raw inline HTML or an autolink does not close a link text", async () => {
  assert.equal(await count("[<a b=]()>\n"), 0);
  assert.equal(await count("[<a b=]>]()\n"), 1);
  assert.equal(await count("- [x <span title=\"]\">](https://example.com/x.md)\n"), 1);
  assert.equal(await count("[<aa:]()>\n"), 0);
  assert.equal(await count("- [a " + BS + "<b c=]>](https://example.com/a.md)\n"), 0);
  assert.equal(await count("*<!--[a](b)]<\n>a(-->'' \n"), 1);
  assert.equal(await count("a <!--x [a](b)\n<div>\nc-->\n"), 1);
  assert.equal(await count("a <span title=\"x [a](b)\n<div>b\">\n"), 1);
  assert.equal(await count("a <!--x [a](b)\n<!--b-->\n"), 1);
  assert.equal(await count("a <!--x [a](b)\n<span>\nc-->\n"), 0);
});

test("definition labels with brackets and lines that are no definition", async () => {
  assert.equal(await count("[" + BS + "]]:x\n\n[" + BS + "]]\n"), 1);
  assert.equal((await links("- [" + BS + "]]:a\n")).detail, "no markdown links found");
  assert.equal(await count("[[]:a\n\n[][[]\n"), 0);
  assert.equal((await links("- [[]:a\n")).detail, "no markdown links found. " + LOOKALIKE);
  assert.equal(await count("[x]:a\n\n[t][x[]\n"), 0);
  assert.equal(await count("[a]:x\n[a]:\n"), 1);
  assert.equal(await count("[a]: [b]\n[b]: c\n\nx\n"), 0);
  assert.equal(await count("[x]:<>a\n\n[x]\n"), 0);
  assert.equal(await count("[x]:<y>\n\n[x]\n"), 1);
});

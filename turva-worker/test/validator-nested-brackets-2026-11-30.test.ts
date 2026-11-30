import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "../src/worker.ts";
import { validatorEnv } from "../test-support/validator-env.ts";

// Regression tests for the hosted validator and the package turva-llms-txt-validator 0.9.1 (2026-11-30). A link whose
// text holds a balanced bracket pair, or a backslash-escaped bracket, is a link (CommonMark 0.31.2, section 6.3), so it
// is counted and draws no look-alike warning. A link whose text holds another link is no link. The expected results were
// confirmed with micromark, a CommonMark reference implementation, on the same lines. The package carries the same
// cases in test/nested-brackets-2026-11-30.test.ts.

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

test("a link text with a balanced bracket pair parses as a link", async () => {
  const l = await links("- [rewrite Optional[T] to T](https://example.com/a.md)\n- [Plain](https://example.com/b.md)\n");
  assert.equal(l.status, "pass", l.detail);
  assert.equal(l.detail, "2 links, all absolute URLs");
});

test("real corpus pattern: ast-grep, Optional[T] in the link text", async () => {
  const l = await links("- [Rewrite Optional[T] to T](https://ast-grep.github.io/catalog/python/optional-to-none-union.md)\n");
  assert.equal(l.status, "pass", l.detail);
  assert.equal(l.detail, "1 link, all absolute URLs");
});

test("real corpus pattern: finagentti, brackets in the text and in a relative destination", async () => {
  const l = await links("- [/[...locale]](/[...locale])\n");
  assert.equal(l.status, "pass", l.detail);
  assert.match(l.detail, /^1 link, 1 relative and 0 absolute\. /);
  assert.ok(!l.detail.includes("looks like a link entry"), l.detail);
});

test("backslash-escaped brackets in the link text parse as a link", async () => {
  const l = await links("- [a " + BS + "[b" + BS + "] c](https://example.com/a.md)\n");
  assert.equal(l.status, "pass", l.detail);
  assert.equal(l.detail, "1 link, all absolute URLs");
});

test("a bracket inside a code span in the link text does not count", async () => {
  const l = await links("- [a `]` b](https://example.com/a.md)\n");
  assert.equal(l.status, "pass", l.detail);
  assert.equal(l.detail, "1 link, all absolute URLs");
});

test("an image in the link text is link content", async () => {
  const l = await links("- [a ![i](x.png) b](https://example.com/a.md)\n");
  assert.equal(l.status, "pass", l.detail);
  assert.equal(l.detail, "1 link, all absolute URLs");
});

test("a reference-style link with nested brackets in the text resolves", async () => {
  const l = await links("- [a [b] c][r]\n\n[r]: https://example.com/a.md\n");
  assert.equal(l.status, "pass", l.detail);
  assert.equal(l.detail, "1 link, all absolute URLs");
});

test("links do not nest: the outer text holds a complete link, so only the inner one is a link", async () => {
  const l = await links("- [foo [bar](https://example.com/b.md)](https://example.com/a.md)\n");
  assert.equal(l.status, "warn", l.detail);
  assert.equal(l.detail, "1 link, all absolute URLs. " + LOOKALIKE);
});

test("links do not nest: an inner reference that resolves also makes the outer one no link", async () => {
  const l = await links("- [a [b] c](https://example.com/x)\n\n[b]: https://example.com/b\n");
  assert.equal(l.status, "warn", l.detail);
  assert.equal(l.detail, "1 link, all absolute URLs. " + LOOKALIKE);
});

test("negative control: a stray closing bracket is no link and still warns", async () => {
  const l = await links("- [a]b](https://example.com/a.md)\n- [Plain](https://example.com/b.md)\n");
  assert.equal(l.status, "warn", l.detail);
  assert.equal(l.detail, "1 link, all absolute URLs. " + LOOKALIKE);
});

test("negative control: an outer bracket that never closes is no link and still warns", async () => {
  const l = await links("- [a [b](https://example.com/a.md\n- [Plain](https://example.com/b.md)\n");
  assert.equal(l.status, "warn", l.detail);
  assert.equal(l.detail, "1 link, all absolute URLs. " + LOOKALIKE);
});

test("many nested openers are read in bounded time", async () => {
  // The growth-ratio check lives in the package test; here one large input must finish far inside a quadratic scan's time.
  const started = performance.now();
  const l = await links("- " + "[".repeat(20000) + "a](https://example.com/a.md)\n- " + "[a ".repeat(10000) + "x" + "]".repeat(10000) + "(https://example.com/a.md)\n");
  assert.ok(["pass", "warn", "fail"].includes(l.status), l.detail);
  assert.ok(performance.now() - started < 5000, "took " + (performance.now() - started) + " ms");
});

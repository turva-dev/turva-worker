import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "../src/worker.ts";
import { validatorEnv } from "../test-support/validator-env.ts";

// Regression tests for the hosted validator and the package turva-llms-txt-validator 0.10.24 (2027-01-02). Raw inline HTML
// and autolinks are read before the link brackets also while the code spans are found. The package carries the same cases in
// test/autolink-brackets-runner-commands-2027-01-02.test.ts.

const env = validatorEnv();
const head = "# T\n\n> s\n\n## Docs\n\n";

async function count(body: string): Promise<number> {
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
    const parsed = JSON.parse(await res.text()) as { checks: { id: string; detail: string }[] };
    const d = parsed.checks.find((c) => c.id === "links")!.detail;
    if (d.startsWith("no markdown links")) return 0;
    const m = /^(\d+) links?\b/.exec(d);
    assert.ok(m, d);
    return Number(m[1]);
  } finally {
    globalThis.fetch = orig;
  }
}

test("a bracket inside an autolink or a tag does not open a link target that hides a code span", async () => {
  for (const lead of ["<ab:[y](>", "<a t=\"[y](\">", "<!--[y](-->", "<?[y](?>", "<!A [y](>", "<![CDATA[y](]]>"]) {
    assert.equal(await count("- " + lead + "`[a](https://e.example/)`)\n- [b](https://example.com/b.md)\n"), 1, lead);
  }
  assert.equal(await count("- <ab:[y](>`[a](https://e.example/)`)\n"), 0);
});

test("a backtick inside an autolink or a tag opens no code span before a link", async () => {
  assert.equal(await count("- <ab:`> [a](https://example.com/a.md) `x`\n"), 1);
  assert.equal(await count("- <a t=\"`\"> [a](https://example.com/a.md) `x`\n"), 1);
});

test("a < in a code span or after a backslash opens nothing (control)", async () => {
  assert.equal(await count("- `<ab:` [a](https://example.com/a.md) `>`\n"), 1);
  assert.equal(await count("- \\<ab:[y](>`[a](https://e.example/)`)\n"), 1);
  assert.equal(await count("- [y](<ab:x> \"`\") [a](https://example.com/a.md) `x`\n"), 2);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "../src/worker.ts";
import { validatorEnv } from "../test-support/validator-env.ts";

// Tests for the hosted validator following llms.txt v2.1 (decision P1, 2026-11-30). Relative links in a file
// list pass, with an optional standalone "Base URL:" line in the top section; H3 and deeper headings are allowed
// before the first H2; a section may open with a summary paragraph; "Optional" is no special section. The package
// turva-llms-txt-validator 0.9.0 carries the same cases in test/v21-2026-11-30.test.ts.

const env = validatorEnv();

async function validate(text: string): Promise<{ checks: { id: string; status: string; detail: string }[]; summary: string }> {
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
    return JSON.parse(await res.text());
  } finally {
    globalThis.fetch = orig;
  }
}
const check = async (text: string, id: string) => (await validate(text)).checks.find((c) => c.id === id)!;
const A = "- [Abs](https://example.com/a): x\n";

test("v2.1: relative links with a Base URL line pass and the detail names the Base URL line", async () => {
  const l = await check("# Site\n\n> summary\n\nBase URL: https://example.com/docs\n\n## Docs\n\n" + A + "- [Rel](guide.md): y\n- [Root](/root): z\n", "links");
  assert.equal(l.status, "pass", l.detail);
  assert.equal(l.detail, "3 links, 2 relative and 1 absolute. The relative links resolve against the Base URL line");
});

test("v2.1: relative links without a Base URL line pass with an information note", async () => {
  const r = await validate("# Site\n\n> summary\n\n## Docs\n\n" + A + "- [Rel](guide.md): y\n");
  const l = r.checks.find((c) => c.id === "links")!;
  assert.equal(l.status, "pass", l.detail);
  assert.equal(l.detail, "2 links, 1 relative and 1 absolute. The relative links resolve against the address the file was fetched from and break when the file is read from disk or a mirror. A Base URL line keeps them working");
  assert.equal(r.summary, "valid");
});

test("v2.1: a Base URL line that is not an absolute http or https URL warns and is named", async () => {
  for (const v of ["docs/", "ftp://example.com/", "", "https://"]) {
    const l = await check("# Site\n\n> summary\n\nBase URL: " + v + "\n\n## Docs\n\n" + A + "- [Rel](guide.md): y\n", "links");
    assert.equal(l.status, "warn", v);
    assert.match(l.detail, /The Base URL line at line 5 is not an absolute http or https URL$/, v);
  }
});

test("v2.1: a Base URL line is read in the top section only and not inside a code fence", async () => {
  const afterH2 = await check("# Site\n\n> summary\n\n## Docs\n\nBase URL: nonsense\n\n" + A + "- [Rel](guide.md): y\n", "links");
  assert.equal(afterH2.status, "pass", afterH2.detail);
  const fenced = await check("# Site\n\n> summary\n\n```\nBase URL: nonsense\n```\n\n## Docs\n\n" + A + "- [Rel](guide.md): y\n", "links");
  assert.equal(fenced.status, "pass", fenced.detail);
});

test("v2.1: a hostless link with a scheme still warns, with or without a Base URL line", async () => {
  const text = "# Site\n\n> summary\n\n## Docs\n\n" + A + "- [Rel](guide.md): y\n- [Bad](https://): z\n";
  const l = await check(text, "links");
  assert.equal(l.status, "warn");
  assert.equal(l.detail, "3 links, 1 relative and 1 that is not a valid http or https URL. Absolute URLs travel better when the file is read out of context. The relative links resolve against the address the file was fetched from and break when the file is read from disk or a mirror. A Base URL line keeps them working");
  const l2 = await check(text.replace("## Docs", "Base URL: https://example.com/\n\n## Docs"), "links");
  assert.equal(l2.status, "warn");
});

test("U/n14: a nameless link or one with another scheme does not displace the note on what relative links resolve against", async () => {
  const FETCHED = /\. The relative links resolve against the address the file was fetched from and break when the file is read from disk or a mirror\. A Base URL line keeps them working$/;
  const BASE = /\. The relative links resolve against the Base URL line$/;
  const head = "# Site\n\n> summary\n\n";
  for (const [label, entries] of [
    ["a nameless link", A + "- [Rel](guide.md): y\n- [](https://example.com/b)\n"],
    ["a nameless relative link", A + "- [](guide.md)\n"],
    ["a mailto link", A + "- [Rel](guide.md): y\n- [Mail](mailto:info@example.com): z\n"],
  ] as const) {
    const fetched = await check(head + "## Docs\n\n" + entries, "links");
    assert.equal(fetched.status, "warn", label);
    assert.match(fetched.detail, FETCHED, label);
    const based = await check(head + "Base URL: https://example.com/\n\n## Docs\n\n" + entries, "links");
    assert.equal(based.status, "warn", label);
    assert.match(based.detail, BASE, label);
  }
  // Control: a file without a relative link says nothing about them.
  for (const entry of ["- [](https://example.com/b)\n", "- [Mail](mailto:info@example.com): z\n"]) {
    assert.doesNotMatch((await check(head + "## Docs\n\n" + A + entry, "links")).detail, /relative links/, entry);
  }
});

test("v2.1: an H3 or deeper heading in the top section is no longer out of place", async () => {
  const s = await check("# Site\n\n> summary\n\n### Notes\n\ntext\n\n#### Deeper\n\n## Docs\n\n" + A, "sections");
  assert.equal(s.status, "pass", s.detail);
  assert.equal(s.detail, "1 section, 1 carrying a file list");
});

test("v2.1: a second H1 still warns as out of place", async () => {
  const s = await check("# Site\n\n> summary\n\n# Other\n\n## Docs\n\n" + A, "sections");
  assert.equal(s.status, "warn");
  assert.match(s.detail, /The heading at line 5 is out of place, because the format has one H1$/);
});

test("v2.1: an H2 section that starts with a summary paragraph before its list gives no warn", async () => {
  const r = await validate("# Site\n\n> summary\n\n## Docs\n\nA short paragraph about this section.\n\n" + A + "\n## More\n\nAnother paragraph.\n\n- [B](https://example.com/b): y\n");
  assert.equal(r.checks.find((c) => c.id === "sections")!.status, "pass");
  assert.equal(r.summary, "valid");
});

test("v2.1: a section named Optional gets no special treatment", async () => {
  const plain = await validate("# Site\n\n> summary\n\n## Docs\n\n" + A + "\n## Other\n\n- [B](https://example.com/b): y\n");
  const opt = await validate("# Site\n\n> summary\n\n## Docs\n\n" + A + "\n## Optional\n\n- [B](https://example.com/b): y\n");
  // The file size differs by the length of the section name, so the size row is left out of the comparison.
  const noSize = (r: { checks: { id: string }[] }) => r.checks.filter((c) => c.id !== "size");
  assert.deepEqual(noSize(opt), noSize(plain));
  const onlyOpt = await check("# Site\n\n> summary\n\n## Optional\n\n" + A, "sections");
  assert.equal(onlyOpt.status, "pass");
  assert.equal(onlyOpt.detail, "1 section, 1 carrying a file list");
});

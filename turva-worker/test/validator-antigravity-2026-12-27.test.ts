import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "../src/worker.ts";
import { validatorEnv } from "../test-support/validator-env.ts";
import { assertLinear } from "../test-support/growth.ts";

// Mirrors llms-txt-validator/test/antigravity-cloudflare-2026-12-27.test.ts against the hosted validator route. The typed
// target case of that file has no counterpart here: the hosted error does not repeat such a target. PW is a made-up value.

const PW = "CANARYPWD7f3a";
const BRAILLE = String.fromCharCode(0x2800);
const BOM = String.fromCharCode(0xfeff);
const bytes = (s: string): string => String.fromCharCode(...Buffer.from(s, "utf8"));
const HEAD = "# T\n\n> S.\n\n## Docs\n\n- [G](https://example.com/g)\n\n";
const sec = (body: string): string => "# T\n\n> S.\n\n## Docs\n\n" + body;
const LINK = "[Guide](https://example.com/guide.md)";
const env = validatorEnv();

type Answer = { status?: number; headers?: Record<string, string>; body?: string };
type Check = { id: string; status: string; detail: string };

async function validate(file: Answer, home: Answer = { headers: { "content-type": "text/html" }, body: "<!doctype html>" }): Promise<Check[]> {
  const orig = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const path = new URL(typeof input === "string" ? input : (input as Request).url).pathname;
    const r = path === "/llms.txt" ? file : path === "/" ? home : { status: 404 };
    // A body given as bytes gets no content-type of its own, so an answer without the header really has none.
    return new Response(r.body === undefined ? null : new TextEncoder().encode(r.body), { status: r.status ?? 200, headers: r.headers ?? {} });
  }) as typeof fetch;
  try {
    const res = await worker.fetch(new Request("https://turva.dev/llms-txt-validator?url=example.com", { headers: { accept: "application/json" } }), env, {});
    return (JSON.parse(await res.text()) as { checks: Check[] }).checks;
  } finally {
    globalThis.fetch = orig;
  }
}
const plain = { "content-type": "text/plain" };
const byId = (checks: Check[], id: string): Check => checks.find((c) => c.id === id)!;
const statusOf = async (body: string, id: string): Promise<string> => byId(await validate({ headers: plain, body }), id).status;

test("F-155dcd55fa: a refused Location with an unseen character between its slashes shows no password", async () => {
  for (const scheme of ["http:", "ws:", "ftp:"]) {
    const checks = await validate({ status: 302, headers: { location: bytes(scheme + "/" + BRAILLE + "/user:" + PW + "@evil.example") } });
    assert.ok(!JSON.stringify(checks).includes(PW), scheme);
    assert.ok(byId(checks, "http-status").detail.includes("(" + scheme + "//evil.example/)"), byId(checks, "http-status").detail);
  }
  const kept = await validate({ status: 302, headers: { location: "https://other.example/docs/@name" } });
  assert.ok(byId(kept, "http-status").detail.startsWith("redirects to https://other.example/docs/@name,"));
});

test("X-052621f20e: link elements are read from an HTML response only", async () => {
  const html = "<!doctype html><link rel=describedby href=/llms.txt>";
  const found = async (headers: Record<string, string>, body: string): Promise<string> =>
    byId(await validate({ headers: plain, body: HEAD }, { headers, body }), "v2-describedby").status;
  for (const type of ["text/html", "application/xhtml+xml", "TEXT/HTML; charset=utf-8", "text/plain, text/html"]) {
    assert.equal(await found({ "content-type": type }, html), "pass", type);
  }
  for (const type of ["text/plain", "text/markdown", "application/json", "application/octet-stream", "text/xml", "image/png"]) {
    assert.equal(await found({ "content-type": type }, html), "info", type);
  }
  assert.equal(await found({}, "  \n" + html), "pass");
  assert.equal(await found({}, "# Title\n" + html), "info");
  assert.equal(await found({ "content-type": "text/plain", link: "</llms.txt>; rel=describedby" }, "x"), "pass");
});

test("X-bb2aaaa3aa: one byte-order mark is removed from a fetched file, not two", async () => {
  const title = async (marks: number): Promise<string> => statusOf(BOM.repeat(marks) + HEAD, "h1-title");
  assert.equal(await title(0), "pass");
  assert.equal(await title(1), "pass");
  assert.equal(await title(2), "fail");
});

test("X-f3951f81b7: a backtick in a link destination or title opens no code span", async () => {
  const link = '- [Guide](https://example.com/a "`") ';
  assert.equal(await statusOf(sec(link + "<script>alert(1)</script> `\n"), "no-html"), "warn");
  assert.equal(await statusOf(sec(link + "[Click](javascript:alert(1)) `\n"), "links"), "warn");
  assert.equal(await statusOf(sec('- ![i](https://example.com/i.png "`") <script>alert(1)</script> `\n'), "no-html"), "warn");
  assert.equal(await statusOf(sec('- [Guide](https://example.com/a "the ` key") then `<div>` tag\n'), "no-html"), "pass");
  assert.equal(await statusOf(sec('- `[a](https://example.com/a "` <b> ")\n'), "no-html"), "warn");
  assert.equal(await statusOf(sec("- `<b>` and [a](https://example.com/a)\n"), "no-html"), "pass");
});

test("X-b433c7d0ce, X-85a7165604: the lines of a raw HTML block leave no container or fence open", async () => {
  const cases: [string, string, string][] = [
    ["X-85a7165604", "> <?\n> > a\n> ?>\n> `\n> ===\n> <script>alert(1)</script>`", "warn"],
    ["X-85a7165604 fence", "<?x\n```\n?>\n\nUse `<b>` here.", "pass"],
    ["X-b433c7d0ce", "- <?php\n  - x\n  ?>\n  `\n  ===\n  x <script>alert(1)</script> `", "warn"],
    ["X-b433c7d0ce fence", "<?php\n```\n?>\n\nUse `<b>` here.", "pass"],
    ["X-b433c7d0ce CDATA", "<![CDATA[\n```\n]]>\n\nUse `<b>` here.", "pass"],
    ["control: a pair across a block", "a `\n<div>\n</div>` <b>", "warn"],
  ];
  for (const [name, body, expected] of cases) assert.equal(await statusOf(HEAD + body, "no-html"), expected, name);
});

test("X-a17d6637c5, F-456e6f3d23: list membership comes from the block reader", async () => {
  const cases: [string, string, string][] = [
    ["* in a paragraph", "Intro\n*\n  " + LINK, "warn"],
    ["1. in a paragraph", "Intro\n1.\n   " + LINK, "warn"],
    ["a definition title", '[ref]: https://example.com/ "title\n2. x\n end"\n   ' + LINK, "warn"],
    ["control: a list in a definition title ends it", '[ref]: https://example.com/ "title\n* x\n end"\n' + LINK, "pass"],
    ["underline in the item", "- item\n  ===\n" + LINK, "warn"],
    ["break with a tab", "- item\n___\t\n" + LINK, "warn"],
    ["heading in a wide item", "-   item\n    ### Sub\n" + LINK, "warn"],
    ["control: lazy line", "- item\n" + LINK, "pass"],
    ["spaced break, not a list item", "- - -\n" + LINK, "warn"],
    ["a number that is not 1 under a paragraph", "Intro\n2. " + LINK, "warn"],
    ["control: number 1 under a paragraph", "Intro\n1. " + LINK, "pass"],
    ["a marker after a marker that interrupted a paragraph", "Intro\n- +\n" + LINK, "pass"],
    ["control: a list in a quote", "> - " + LINK, "warn"],
    ["control: a quote in a list", "- > " + LINK, "pass"],
  ];
  for (const [name, body, expected] of cases) assert.equal(await statusOf(sec(body + "\n"), "sections"), expected, name);
});

const AFTER_BLOCKS: [string, string, Record<string, string>][] = [
  // An empty marker after indented code keeps the reading of 0.9.11.
  ["a link inside a raw HTML block after indented code", " -    <!X\n\t<?x\n* *\n<b>\n - [c](https://example.com/z)", { sections: "warn", links: "warn" }],
  ["a definition after nested markers and indented code", "- [r]\n> - >\n    code\n- - \n\t[r]: https://example.com/r", { sections: "pass", links: "pass" }],
  ["an empty marker after a bullet that follows indented code is text", "    x\n- +\n[c](https://example.com/z)", { sections: "pass", links: "pass" }],
  ["a number that is not 1 after a marker that interrupted a paragraph is text", "p\n+ 2. ---\n[c](https://example.com/z)", { sections: "pass" }],
  ["a link in the text of an H2 is no file list", "    x\n3) *\n[c](https://example.com/z)\n---", { sections: "warn", links: "pass" }],
  ["a marker read as text is no paragraph for a quote after it", "text\n* 2. \n> - 3) -\n\t2. x <b> `", { "no-html": "pass" }],
];

test("after HTML blocks, indented code and empty markers the checks read as CommonMark does", async () => {
  for (const [name, body, expected] of AFTER_BLOCKS) {
    const checks = await validate({ headers: plain, body: sec(body + "\n") });
    for (const [id, status] of Object.entries(expected)) assert.equal(byId(checks, id).status, status, name + ": " + id);
  }
});

// Each shape opens a deep container stack and then many HTML blocks under it, or closes and reopens the stack each time.
const HTML_BLOCK_SHAPES: Record<string, (n: number) => string> = {
  "deep quote": (n) => "> ".repeat(n / 4) + "a\n" + "<!X>\n".repeat(n / 10),
  "deep quote, no space": (n) => ">".repeat(n / 2) + "a\n" + "<!X>\n".repeat(n / 10),
  "deep quote, PI": (n) => ">".repeat(n / 2) + "a\n" + "<?>\n".repeat(n / 8),
  "deep list": (n) => "- ".repeat(n / 4) + "a\n" + "<!X>\n".repeat(n / 10),
  "closed and reopened": (n) => ("> > > > > > > > <!X>\n\n").repeat(n / 22 | 0),
};

test("many HTML blocks under a deep container stack stay linear", async () => {
  for (const [name, shape] of Object.entries(HTML_BLOCK_SHAPES)) {
    await assertLinear(name, (text) => validate({ headers: plain, body: text }), sec(shape(16384)), sec(shape(65536)));
  }
});

test("the walk over brackets and backticks stays linear", async () => {
  for (const unit of ['[a](x "`") ', "![a](`) ", "[`", "[[`]](x) "]) {
    await assertLinear(JSON.stringify(unit), (text) => validate({ headers: plain, body: text }), sec(unit.repeat(2000) + "`"), sec(unit.repeat(8000) + "`"));
  }
});

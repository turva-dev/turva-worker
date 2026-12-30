import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "../src/worker.ts";
import { validatorEnv } from "../test-support/validator-env.ts";

// ChatGPT outside read of 2026-12-08, verifier V (fix plan SL21, SL22, SL24). S54: a home page that answers with a redirect and no
// Location header, or with a same-host redirect chain that is too long, said "redirects away from this host". S55 and S57 are two
// section-state bugs (Tek-160 decisions, both directions of the result): the link-entry warning now ends its section at an
// underlined (setext) H1 as it ends at an ATX H1, and a list marker inside a raw HTML block no longer opens list state for the
// sections check. U56: the head limit counts UTF-16 code units and the message says so. S76 was a limit that stayed on
// purpose until Tek-976 (2026-12-09), which masks a raw HTML block under a paragraph as CommonMark 4.6 reads it. The
// package turva-llms-txt-validator carries the same cases in test/sl-2026-12-08.test.ts.

interface Check { id: string; status: string; detail: string }
const GOOD = "# Example\n\n> Summary.\n\n## Docs\n\n- [Guide](https://example.com/guide)\n";

async function route(llms: string, home: (url: string) => Response = () => new Response("", { status: 404, headers: { "content-type": "text/html" } })): Promise<{ checks: Check[]; summary: string; urls: string[] }> {
  const realFetch = globalThis.fetch;
  const urls: string[] = [];
  globalThis.fetch = (async (input: unknown) => {
    const url = String(input);
    urls.push(url);
    if (url === "https://example.com/llms.txt") return new Response(llms, { status: 200, headers: { "content-type": "text/plain; charset=utf-8" } });
    if (url.startsWith("https://example.com/")) return home(url);
    throw new Error("unexpected fetch to " + url);
  }) as typeof fetch;
  try {
    const res = await worker.fetch(new Request("https://turva.dev/llms-txt-validator?url=example.com", { headers: { accept: "application/json" } }), validatorEnv());
    assert.equal(res.status, 200);
    const body = JSON.parse(await res.text());
    return { checks: body.checks, summary: body.summary, urls };
  } finally {
    globalThis.fetch = realFetch;
  }
}
const byId = (checks: Check[], id: string): Check => checks.find((c) => c.id === id)!;
const redirect = (to?: string) => new Response("", { status: 302, headers: to ? { location: to } : {} });

// ---- S54 ----

test("S54: a redirect without a Location header says so and does not say the page redirects away", async () => {
  const r = await route(GOOD, () => redirect());
  for (const id of ["v2-describedby", "v2-markdown-alternate"]) {
    assert.equal(byId(r.checks, id).status, "info");
    assert.equal(byId(r.checks, id).detail, "the home page answered with a redirect that has no Location header, so this was not measured");
  }
  assert.equal(r.summary, "valid");
});

test("S54: a same-host redirect chain that is too long says so and does not say the page redirects away", async () => {
  const r = await route(GOOD, (u) => redirect(u === "https://example.com/" ? "/r1" : "/r" + (Number(u.slice("https://example.com/r".length)) + 1)));
  for (const id of ["v2-describedby", "v2-markdown-alternate"]) {
    assert.equal(byId(r.checks, id).status, "info");
    assert.equal(byId(r.checks, id).detail, "the home page redirects more than four times, so this was not measured");
  }
  assert.equal(r.summary, "valid");
  assert.equal(r.urls.filter((u) => u.startsWith("https://example.com/") && u !== "https://example.com/llms.txt").length, 5, "five requests were made, then the chain was refused");
});

test("S54 control: a redirect to another host keeps the old wording", async () => {
  const r = await route(GOOD, () => redirect("https://other.example/"));
  assert.equal(byId(r.checks, "v2-describedby").detail, "the home page redirects away from this host, so this was not measured");
});

// R5 (K4 of Tek-993): the reasons bad-location and unsafe-target said "redirects away from this host" too, so a same-host
// redirect to http:// or to a port got a wrong reason. Wording only: status stays info and the summary stays valid.
const R5_BAD = "the home page redirect has a Location that is not a valid address, so this was not measured";
const R5_UNSAFE = "the home page redirects to an address the validator does not follow (not https, a port, user information or a non-public host), so this was not measured";

test("R5: a Location that does not parse says so and does not say the page redirects away", async () => {
  const r = await route(GOOD, () => redirect("http://["));
  for (const id of ["v2-describedby", "v2-markdown-alternate"]) {
    assert.equal(byId(r.checks, id).status, "info");
    assert.equal(byId(r.checks, id).detail, R5_BAD);
  }
  assert.equal(r.summary, "valid");
});

test("R5: a same-host redirect to http or to a port says the target is not followed, not that it leaves the host", async () => {
  for (const to of ["http://example.com/", "https://example.com:8443/", "https://user:pw@example.com/", "https://localhost/"]) {
    const r = await route(GOOD, () => redirect(to));
    for (const id of ["v2-describedby", "v2-markdown-alternate"]) {
      assert.equal(byId(r.checks, id).status, "info", to);
      assert.equal(byId(r.checks, id).detail, R5_UNSAFE, to);
    }
    assert.equal(r.summary, "valid", to);
  }
});

// ---- S55 ----

const withSecondH1 = (h1: string) => ["# Site", "", "> Summary.", "", "## A", "", "- [A](https://example.com/a): x", "", h1, "", "- [Name](https://example.com/b.md: notes)", "", "## B", "", "- [B](https://example.com/b): y", ""].join("\n");

test("S55: a look-alike entry after a setext H1 is no entry under an H2, as after an ATX H1", async () => {
  const atx = byId((await route(withSecondH1("# Second"))).checks, "links");
  const setextRun = await route(withSecondH1("Second\n======"));
  const setext = byId(setextRun.checks, "links");
  assert.equal(atx.status, "pass", atx.detail);
  assert.equal(setext.status, "pass", setext.detail);
  assert.equal(setext.detail, atx.detail);
  assert.equal(byId(setextRun.checks, "sections").status, "warn");
});

test("S55 control: the same line after plain text instead of a heading still warns", async () => {
  const c = byId((await route(withSecondH1("Second"))).checks, "links");
  assert.equal(c.status, "warn");
  assert.match(c.detail, /looks like a link entry but is not a Markdown link/);
});

test("S55 control: the same line under a setext H2 still warns", async () => {
  assert.equal(byId((await route(withSecondH1("Second\n------"))).checks, "links").status, "warn");
});

// ---- S57 ----

const section = (body: string) => "# Site\n\n> Summary.\n\n## Docs\n\n" + body;
const sections = async (body: string) => byId((await route(section(body))).checks, "sections");

test("S57: a list marker line inside a raw HTML block does not make a later indented link paragraph a file list", async () => {
  const c = await sections("<div>\n- note\n</div>\n\n  [x](https://example.com/a)\n");
  assert.equal(c.status, "warn", c.detail);
  assert.match(c.detail, /no file list/);
});

test("S57 control: the same text without the HTML block warns too", async () => {
  assert.equal((await sections("- note\n\n")).status, "warn");
  assert.equal((await sections("note\n\n  [x](https://example.com/a)\n")).status, "warn");
});

test("S57 control: a real list item followed by an indented link paragraph still counts", async () => {
  assert.equal((await sections("- item\n\n  [x](https://example.com/a)\n")).status, "pass");
});

test("S57 control: a list item before the HTML block and a link item after it still count", async () => {
  assert.equal((await sections("<div>\n- note\n</div>\n\n- [x](https://example.com/a)\n")).status, "pass");
  assert.equal((await sections("- [x](https://example.com/a)\n\n<div>\n- note\n</div>\n")).status, "pass");
});

// ---- S76: a raw HTML block directly under a paragraph (CommonMark 4.6, Tek-976) ----

const lateTail = "\n\n## Docs\n\n- [A](https://example.com/a): x\n";

test("S76: a raw HTML block directly under a paragraph is masked under CommonMark 4.6, so the late summary warning keeps its line number", async () => {
  const summary = async (text: string) => byId((await route(text)).checks, "summary");
  const underParagraph = await summary("# Site\n\nIntro text.\n<div>\n## Docs\n</div>\n\n> late summary" + lateTail);
  assert.equal(underParagraph.status, "warn");
  assert.match(underParagraph.detail, /the blockquote at line 8 comes after other text/);
  const afterBlank = await summary("# Site\n\n<div>\n## Docs\n</div>\n\n> late summary" + lateTail);
  assert.equal(afterBlank.status, "warn");
  assert.match(afterBlank.detail, /the blockquote at line 7 comes after other text/);
});

// ---- U56 ----

test("U56: the head-limit message names UTF-16 code units, and 33,000 emoji (66,000 code units) are over the limit", async () => {
  const emoji = String.fromCodePoint(0x1f600).repeat(33000);
  const home = "<html><head><meta name=\"pad\" content=\"" + emoji + "\"><link rel=\"describedby\" href=\"/llms.txt\"></head><body></body></html>";
  const r = await route(GOOD, () => new Response(home, { status: 200, headers: { "content-type": "text/html" } }));
  const c = byId(r.checks, "v2-describedby");
  assert.equal(c.status, "info");
  assert.match(c.detail, /^no rel="describedby" in the first 65,536 UTF-16 code units of the head, the part that was read, or in the Link header\. Version 2/);
  assert.ok(!/characters of the head/.test(c.detail));
});

// ---- SL20 and SL24: the page text ----

test("SL20 and SL24: the validator page names the inputs of a matching result and says pass or info", async () => {
  const md = await (await worker.fetch(new Request("https://turva.dev/llms-txt-validator.md", { headers: { accept: "text/markdown" } }), validatorEnv())).text();
  assert.match(md, /For the same responses, a completed validation's --json output matches the web tool's JSON in target, summary and checks, except for www\.turva\.dev, where the command reports https:\/\/www\.turva\.dev\/llms\.txt\. The same responses means the same llms\.txt bytes, status and Content-Type, home page status and Content-Type, HTML head, Link header and each redirect's Location\. Each read stops at its limit in both runs or neither\./);
  assert.ok(!md.includes("same fetched text"));
  assert.match(md, /The two v2 discovery checks read pass or info, and neither fails the build\./);
  assert.ok(!md.includes("reported as information"));
});

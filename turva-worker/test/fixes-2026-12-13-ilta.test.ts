import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import worker from "../src/worker.ts";
import { validatorEnv } from "../test-support/validator-env.ts";
import { visibleText } from "../test-support/html-text.ts";

// Fixes from the ChatGPT deep read of the evening of 2026-12-13 (site 3.292.1 and 3.292.2), items K1 and K3 of its
// fix plan. Both are documentation of behaviour that did not change: the validator page now names the task box that
// the look-alike warning has always skipped, and the search endpoint's usage text and OpenAPI description now name
// the ten word limit that docs/endpoints.md already stated. The text assertions fail on site 3.292.2. The behaviour
// assertions passed there too and pin what the new sentences describe.

const env = { ...validatorEnv(), PARITY_LIMITER: { limit: async () => ({ success: true }) } };
const get = (path: string, accept?: string): Promise<Response> =>
  worker.fetch(new Request("https://turva.dev" + path, accept ? { headers: { accept } } : {}), env as never, {} as never);
const src = readFileSync(new URL("../src/worker.ts", import.meta.url), "utf8");
const endpointsDoc = readFileSync(new URL("../../docs/endpoints.md", import.meta.url), "utf8");
const flat = (s: string) => s.replace(/\s+/g, " ");

// ---- K1: a task box under an H2 gets neither list-line warning ----

const EN = String.fromCharCode(0x2013);
const EM = String.fromCharCode(0x2014);
const BULLET = String.fromCharCode(0x2022);
const base = "# Example\n\n> Summary.\n\n## Docs\n\n- [Guide](https://example.com/guide)\n";

interface Check { id: string; status: string; detail: string }
async function links(llms: string): Promise<Check> {
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: RequestInfo | URL) => {
    const u = String(url);
    if (u === "https://example.com/llms.txt") return new Response(llms, { status: 200, headers: { "content-type": "text/plain; charset=utf-8" } });
    if (u === "https://example.com/") return new Response("", { status: 404, headers: { "content-type": "text/html" } });
    throw new Error("unexpected fetch to " + u);
  }) as typeof fetch;
  try {
    const res = await get("/llms-txt-validator?url=example.com", "application/json");
    assert.equal(res.status, 200);
    const body = JSON.parse(await res.text()) as { checks: Check[] };
    const c = body.checks.find((x) => x.id === "links");
    assert.ok(c, "the links check");
    return c!;
  } finally {
    globalThis.fetch = realFetch;
  }
}

test("K1: a task box after a list marker or after an en dash, an em dash or a bullet draws no warning", async () => {
  const boxes = [
    "- [x] done",
    "- [ ] open",
    BULLET + " [x] done",
    EN + " [ ] open",
    EM + " [X] done",
    BULLET + " [x]\tdone",
    BULLET + " [x]",
  ];
  for (const line of boxes) {
    const c = await links(base + line + "\n");
    assert.equal(c.status, "pass", JSON.stringify(line));
    assert.equal(c.detail, "1 link, all absolute URLs", JSON.stringify(line));
  }
});

test("K1: the same markers before a link, or before a box with no space, tab or line end after it, still warn", async () => {
  const link = await links(base + BULLET + " [Guide](https://example.com/a)\n");
  assert.equal(link.status, "warn");
  assert.match(link.detail, /1 list line opens with a dash or bullet that is not a Markdown list marker \(line 8\)$/);
  const glued = await links(base + BULLET + " [x]done\n");
  assert.equal(glued.status, "warn", "a box followed by a letter is no task box");
  const unclosed = await links(base + "- [Name](https://example.com/a.md: notes)\n");
  assert.equal(unclosed.status, "warn", "the other kind of warning is unchanged");
});

test("K1: the validator page names the task box right after the two warnings, in the twin and the HTML", async () => {
  const md = flat(await (await get("/llms-txt-validator.md")).text());
  const html = visibleText(await (await get("/llms-txt-validator")).text());
  // 3.292.2 ended the bullet at "then a space or tab and `[`." and named no exception.
  assert.match(md, /then a space or tab and `\[`\. A task box gets neither warning\./);
  assert.match(html, /then a space or tab and \[\. A task box gets neither warning\./);
  // The code stays the truth: the skip sits in unparsedLinkEntries before either kind is counted.
  const fn = src.slice(src.indexOf("function unparsedLinkEntries("), src.indexOf("function entryLineList("));
  const skip = fn.indexOf("if (/^\\[[ xX]\\](?:[ \\t]|$)/.test(");
  assert.ok(skip > 0, "the task box skip");
  assert.ok(skip < fn.indexOf("marker.push("), "the skip comes before the look-alike marker count");
  assert.ok(skip < fn.indexOf("unparsed.push("), "the skip comes before the unparsed entry count");
});

// ---- K3: only the first SEARCH_MAX_TERMS distinct search words of a query count ----

const MAX_TERMS = Number(/\nconst SEARCH_MAX_TERMS = (\d+);/.exec(src)![1]);
// Words that occur on no page, so a query made of them alone has no hit.
const filler = (n: number): string[] => Array.from({ length: n }, (_, i) => "zqxj" + String.fromCharCode(97 + i) + "w");
const search = async (words: string[]): Promise<string> => (await get("/.well-known/search?q=" + encodeURIComponent(words.join(" ")))).text();

test("K3: a word after the first SEARCH_MAX_TERMS distinct search words is not searched", async () => {
  assert.equal(MAX_TERMS, 10);
  assert.match(await search(filler(MAX_TERMS)), /\n0 results\./, "the filler words hit nothing");
  assert.doesNotMatch(await search(filler(MAX_TERMS - 1).concat("audit")), /\n0 results\./, "the last counted word is searched");
  assert.match(await search(filler(MAX_TERMS).concat("audit")), /\n0 results\./, "the word after the limit is dropped");
});

test("K3: a repeated word and a run that is no search word do not use up the limit", async () => {
  const f = filler(MAX_TERMS - 1);
  assert.doesNotMatch(await search(f.concat(f[0], "audit")), /\n0 results\./, "a repeated word is counted once");
  assert.doesNotMatch(await search(["x", "--"].concat(f, "audit")), /\n0 results\./, "a one-letter run and a run of punctuation are no search words");
});

// Tek-1081 (2026-12-25): AI Search reads the whole query, so the sentence names the search that has the limit.
const LIMIT_SENTENCE = "In the keyword search, only the first " + MAX_TERMS + " distinct search words of a query count.";

test("K3: the usage text of a 400 states the limit, with the number of the constant", async () => {
  const sentence = LIMIT_SENTENCE;
  const res = await get("/.well-known/search");
  assert.equal(res.status, 400);
  // 3.292.2 went from the limit parameter straight to "The answer is Markdown."
  assert.ok((await res.text()).includes("an optional limit from 1 to 50. " + sentence + " The answer is Markdown."), "the usage text of a 400");
});

test("K3: the OpenAPI description of q and docs/endpoints.md state the same limit", async () => {
  const sentence = LIMIT_SENTENCE;
  const spec = JSON.parse(await (await get("/openapi.json")).text());
  const q = spec.paths["/.well-known/search"].get.parameters.find((p: { name: string }) => p.name === "q") as { description: string };
  // OPENAPI_SPEC is built before the constant is defined, so its number is a literal, compared here with the constant.
  assert.ok(q.description.endsWith("it has at least two UTF-16 code units. " + sentence), "the OpenAPI description of q");
  assert.ok(endpointsDoc.includes(sentence), "docs/endpoints.md");
});

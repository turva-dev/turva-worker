import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import worker from "../src/worker.ts";

// The ChatGPT deep read of 2026-12-08, wave 1b of its fix plan: SL13 and SL14 (the search limits stated for the
// cleaned value and in code units), SL15 (the token endpoint's body cap) and SL19 (the echoed query is text).

const env = { PARITY_LIMITER: { limit: async () => ({ success: true }) } };
const get = (path: string, init: RequestInit = {}): Promise<Response> =>
  worker.fetch(new Request("https://turva.dev" + path, init), env, {});
const text = async (path: string) => (await get(path)).text();
const endpointsDoc = readFileSync(new URL("../../docs/endpoints.md", import.meta.url), "utf8");

async function searchQ(): Promise<{ description: string; schema: { maxLength: number } }> {
  const spec = JSON.parse(await text("/openapi.json"));
  return spec.paths["/.well-known/search"].get.parameters.find((p: { name: string }) => p.name === "q");
}

test("SL13: the OpenAPI q description names the cleaning and the unit, and says maxLength approximates the raw limit", async () => {
  const q = await searchQ();
  assert.match(q.description, /search words, at most 200 UTF-16 code units/);
  assert.match(q.description, /applies to the cleaned value, with control characters replaced by a space, invisible characters removed, runs of whitespace collapsed to one space and the ends trimmed/);
  assert.match(q.description, /maxLength of 200 approximates that limit on the raw value/);
  assert.equal(q.schema.maxLength, 200, "maxLength stays 200 (Tek-967 P2)");
});

test("SL13: the usage text of a 400 and docs/endpoints.md say the count follows the cleaning", async () => {
  const res = await get("/.well-known/search");
  assert.equal(res.status, 400);
  assert.match(await res.text(), /at most 200 UTF-16 code units, counted after control characters are replaced by a space, invisible characters are removed, whitespace runs are collapsed to one space and the ends are trimmed/);
  assert.match(endpointsDoc, /applies to the cleaned value, with control characters replaced by a space, invisible characters removed, runs of whitespace collapsed to one space and the ends trimmed/);
  assert.match(endpointsDoc, /`maxLength` of 200 approximates that limit on the raw value/);
});

test("SL13: the behaviour is unchanged, so the limit follows the cleaned value", async () => {
  assert.equal((await get("/.well-known/search?q=" + encodeURIComponent(" ".repeat(201) + "ab"))).status, 200, "padding over 200 raw characters passes");
  assert.equal((await get("/.well-known/search?q=" + "a".repeat(201))).status, 400);
});

test("SL14: the lower limit is stated in UTF-16 code units in the error, the OpenAPI text and the doc", async () => {
  const res = await get("/.well-known/search?q=a");
  assert.equal(res.status, 400);
  assert.match(await res.text(), /A search word is a run between spaces, with the characters that are not letters or numbers cut from both ends, and it has at least two UTF-16 code units, where a character outside the Basic Multilingual Plane counts as two\./);
  assert.match((await searchQ()).description, /A search word is a run between spaces, with the characters that are not letters or numbers cut from both ends, and it has at least two UTF-16 code units\./);
  assert.match(endpointsDoc, /without a word of at least two UTF-16 code units once the characters that are not letters or numbers are cut from its ends, where a character outside the Basic Multilingual Plane counts as two/);
  assert.equal((await get("/.well-known/search?q=" + encodeURIComponent("\u{1D49C}"))).status, 200, "one astral letter is two code units and still passes");
  // Numbers and not only the digits 0 to 9, and a character that is neither is cut (the outside read of 2026-12-30, K10).
  for (const [q, status] of [["\u00bd\u00bd", 200], ["\u2167\u2167", 200], ["m\u00b2", 200], ["(ab)", 200], ["c#", 400], ["#c", 400], ["??", 400]] as const) {
    assert.equal((await get("/.well-known/search?q=" + encodeURIComponent(q))).status, status, q);
  }
});

// 2026-12-27 (round 38 K14): the number has no thousands separator, because the site writes a comma only for decimals.
test("SL15: the OpenAPI token description names the 16384 byte cap and the unreadable body, and the route keeps both", async () => {
  const spec = JSON.parse(await text("/openapi.json"));
  const d = spec.paths["/oauth/token"].post.responses["400"].description;
  assert.match(d, /read up to 16384 bytes/);
  assert.match(d, /including a body over 16384 bytes or a body that cannot be read/);
  const post = (body: string) => get("/oauth/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body });
  // 2026-12-31 (Tek-1129): a refresh is answered with invalid_grant, because this server never issued a refresh token.
  assert.equal(((await (await post("grant_type=refresh_token")).json()) as { error: string }).error, "invalid_grant");
  const exact = "grant_type=refresh_token&pad=" + "x".repeat(16384 - "grant_type=refresh_token&pad=".length);
  assert.equal(exact.length, 16384);
  assert.equal(((await (await post(exact)).json()) as { error: string }).error, "invalid_grant", "16384 bytes is still read");
  assert.equal(((await (await post(exact + "x")).json()) as { error: string }).error, "invalid_request", "16385 bytes is over the cap");
  // 2026-12-12 (deep read S28): a body that cannot be read keeps invalid_request and does not become a 500.
  const broken = new ReadableStream<Uint8Array>({ pull(controller) { controller.error(new Error("boom")); } });
  const unreadable = await get("/oauth/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: broken, duplex: "half" } as RequestInit);
  assert.equal(unreadable.status, 400);
  assert.equal(((await unreadable.json()) as { error: string }).error, "invalid_request", "an unreadable body is invalid_request");
});

test("SL19: a Markdown link in q is echoed as a code span in the heading, for both Accept values", async () => {
  const q = "[x](https://example.com) ab";
  for (const accept of ["text/markdown", "text/html"]) {
    const body = await (await get("/.well-known/search?q=" + encodeURIComponent(q), { headers: { accept } })).text();
    assert.equal(body.split("\n")[0], "# Search results for: `[x](https://example.com) ab`", accept);
  }
});

test("SL19: angle brackets, asterisks and underscores in q stay literal inside the code span, and a backtick becomes an apostrophe", async () => {
  const heading = async (q: string) => (await (await get("/.well-known/search?q=" + encodeURIComponent(q))).text()).split("\n")[0];
  assert.equal(await heading("<b>ab</b> `ab` *ab* _ab_"), "# Search results for: `<b>ab</b> 'ab' *ab* _ab_`");
  assert.equal(await heading("llms.txt"), "# Search results for: `llms.txt`");
});

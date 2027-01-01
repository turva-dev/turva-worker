import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "../src/worker.ts";
import { validatorEnv } from "../test-support/validator-env.ts";

// Regression tests for Tek-562 (outside reviews W26 to W35): the x402 EIP-712 name, the UCP key,
// the closed ACP capabilities object, the A2A task routes, the server card CORS headers, the v6 key
// footer and the H2 rule of the hosted llms.txt validator. The package turva-llms-txt-validator
// 0.3.18 carries the same H2 cases in test/tek562.test.ts.

const env = validatorEnv();
const get = (path: string, opts: { method?: string; headers?: Record<string, string> } = {}): Promise<Omit<Response, "json"> & { json(): Promise<any> }> =>
  worker.fetch(new Request("https://turva.dev" + path, { method: opts.method || "GET", headers: opts.headers || {} }), env);
// The digests below pin public bytes, so they go through WebCrypto rather than a hash CodeQL reads as a password hash.
const sha256Hex = async (bytes: BufferSource) => Buffer.from(await crypto.subtle.digest("SHA-256", bytes)).toString("hex");

// ---------------------------------------------------------------- x402, UCP, ACP

test("x402: every mainnet USDC entry in the manifest and the 402 challenge names the EIP-712 domain USD Coin", async () => {
  const res = await get("/.well-known/x402");
  const m = JSON.parse(await res.text());
  const mainnet = m.accepts.filter((a: { network: string; asset: string; extra?: { name: string }; resource: string }) => a.network === "eip155:8453" && a.asset.toLowerCase() === "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913");
  assert.ok(mainnet.length >= 5);
  for (const a of mainnet) assert.equal(a.extra.name, "USD Coin", a.resource);
  assert.equal(m.accepts.filter((a: { extra?: { name: string } }) => a.extra && a.extra.name === "USDC").length, 0, "no entry keeps the old name");
  const ch = await get("/api/agent/audit");
  assert.equal(ch.status, 402);
  const body = JSON.parse(await ch.text());
  assert.equal(body.accepts[0].extra.name, "USD Coin");
  assert.equal(body.accepts[0].extra.version, "2");
});

test("UCP: the service key is the underscore form the profile schema allows", async () => {
  const j = JSON.parse(await (await get("/.well-known/ucp")).text());
  const keys = Object.keys(j.ucp.services);
  assert.deepEqual(keys, ["dev.turva.agent_readiness"]);
  assert.ok(keys.every((k) => /^[a-z][a-z0-9_]*(?:[.][a-z][a-z0-9_]*)+$/.test(k)));
});

test("ACP: capabilities is a closed object with no checkout_note, and the wording lives in the OpenAPI spec", async () => {
  const j = JSON.parse(await (await get("/.well-known/acp")).text());
  assert.deepEqual(Object.keys(j.capabilities).sort(), ["services", "supported_currencies"]);
  const spec = await (await get("/openapi.json")).text();
  assert.ok(spec.includes("agreed by email and a written scope"));
});

test("API index: the description does not claim every surface", async () => {
  const spec = JSON.parse(await (await get("/openapi.json")).text());
  const d = spec.paths["/api/v1"].get.description;
  assert.match(d, /main agent entrypoints, with links to the full catalogs/);
  assert.ok(!/every agent surface/.test(d));
});

// ---------------------------------------------------------------- A2A

test("A2A: GET /v1/tasks/{id} and POST /v1/tasks/{id}:cancel answer -32001 task not found with status 404", async () => {
  const g = await get("/v1/tasks/abc-123");
  assert.equal(g.status, 404);
  assert.match(g.headers.get("content-type")!, /application\/json/);
  const gj = await g.json();
  assert.equal(gj.error.code, -32001);
  assert.equal(gj.error.message, "task not found");
  assert.deepEqual(gj.error.data, { taskId: "abc-123" });
  const p = await get("/v1/tasks/abc-123:cancel", { method: "POST" });
  assert.equal(p.status, 404);
  const pj = await p.json();
  assert.equal(pj.error.code, -32001);
  assert.deepEqual(pj.error.data, { taskId: "abc-123" });
});

test("A2A: the task routes keep their method rules and CORS preflights", async () => {
  const getCancel = await get("/v1/tasks/x:cancel");
  assert.equal(getCancel.status, 405);
  assert.equal(getCancel.headers.get("allow"), "POST, OPTIONS");
  const postGet = await get("/v1/tasks/x", { method: "POST" });
  assert.equal(postGet.status, 405);
  const o1 = await get("/v1/tasks/x", { method: "OPTIONS" });
  assert.equal(o1.status, 204);
  assert.equal(o1.headers.get("access-control-allow-methods"), "GET, OPTIONS");
  assert.equal(o1.headers.get("access-control-allow-origin"), "*");
  const o2 = await get("/v1/tasks/x:cancel", { method: "OPTIONS" });
  assert.equal(o2.status, 204);
  assert.equal(o2.headers.get("access-control-allow-methods"), "POST, OPTIONS");
});

test("A2A: an unknown /v1 path is still the 404 method-not-found and lists the two task routes as supported", async () => {
  for (const p of ["/v1/unknown", "/v1/tasks", "/v1/tasks/", "/v1/tasks/a/b"]) {
    const r = await get(p);
    assert.equal(r.status, 404, p);
    const j = await r.json();
    assert.equal(j.error.code, -32601, p);
    assert.deepEqual(j.error.data.supported, ["POST /v1/message:send", "GET /v1/tasks/{id}", "POST /v1/tasks/{id}:cancel"]);
  }
});

test("OpenAPI: the A2A message schema names messageId and kind as optional, and parts stays the only required key", async () => {
  const spec = JSON.parse(await (await get("/openapi.json")).text());
  const schema = spec.paths["/v1/message:send"].post.requestBody.content["application/json"].schema;
  const msg = schema.properties.message;
  assert.deepEqual(msg.required, ["parts"]);
  assert.equal(msg.properties.messageId.type, "string");
  assert.deepEqual(msg.properties.kind.enum, ["message"]);
  const ex = spec.paths["/v1/message:send"].post.requestBody.content["application/json"].example.message;
  assert.equal(ex.kind, "message");
  assert.match(ex.messageId, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
});

// ---------------------------------------------------------------- server card CORS

test("MCP server card: the GET exposes ETag and the preflight answers 204 with the four CORS headers", async () => {
  const g = await get("/.well-known/mcp/server-card.json", { headers: { origin: "https://example.com" } });
  assert.equal(g.status, 200);
  assert.equal(g.headers.get("access-control-allow-origin"), "*");
  assert.match(g.headers.get("access-control-expose-headers")!, /ETag/);
  assert.equal(g.headers.get("access-control-allow-methods"), "GET");
  assert.equal(g.headers.get("access-control-allow-headers"), "Content-Type, If-None-Match");
  const o = await get("/.well-known/mcp/server-card.json", { method: "OPTIONS", headers: { origin: "https://example.com", "access-control-request-method": "GET" } });
  assert.equal(o.status, 204);
  assert.equal(o.headers.get("access-control-allow-origin"), "*");
  assert.equal(o.headers.get("access-control-allow-methods"), "GET");
  assert.equal(o.headers.get("access-control-allow-headers"), "Content-Type, If-None-Match");
  assert.equal(o.headers.get("access-control-expose-headers"), "ETag");
});

// History of the card's versions and lengths: CHANGELOG.md and mds/decisions.md, one dated entry per bump.
// Only the current card is pinned below; its signature lives in SIGNATURES_JSON, outside these bytes.
// After a card change, move the length and the digest below together with the stored signature (the resign script).
// 2026-12-11: card 1.15.26 (version-only bump, length unchanged at 5637, digest moved).
// 2026-12-11: card 1.15.27 (turva-mcp 1.15.27, legal mirror; version-only bump, length unchanged at 5637, digest moved).
// 2026-12-12: card 1.15.28 (turva-mcp 1.15.28, site 3.291.2; version-only bump, length unchanged at 5637, digest moved).
// 2026-12-13: card 1.15.29 (turva-mcp 1.15.29, site 3.291.4; version-only bump, length unchanged at 5637, digest moved).
// 2026-12-13: card 1.15.30 (turva-mcp 1.15.30, site 3.292.1; version-only bump, length unchanged at 5637, digest moved).
// 2026-12-14: card 1.15.31 (turva-mcp 1.15.31, site 3.293.0, round 34): the add-on is named correction add-on and its purchase window lost the serial comma (length 5637 to 5599).
// 2026-12-14: card 1.15.32 (turva-mcp 1.15.32, site 3.295.0, Tek-1009 P5 advisory terms; version-only bump, length unchanged at 5599, digest moved).
// 2026-12-14: card 1.15.33 (turva-mcp 1.15.33, site 3.296.0, Tek-1010 advisory answer time and K27 compatibility date; version-only bump, length unchanged at 5599, digest moved).
// 2026-12-15: card 1.15.33 unchanged in version (site 3.298.0, audit round 35 K4): four serial commas left the tool descriptions and the card description (length 5599 to 5595, digest moved).
// 2026-12-15: card 1.15.34 (turva-mcp 1.15.34, site 3.299.0, Tek-1011 K9 and K9b; version-only bump, length unchanged at 5595, digest moved).
// 2026-12-16: card 1.15.35 (turva-mcp 1.15.35, site 3.304.0, Tek-1015; version-only bump, length unchanged at 5595, digest moved).
// 2026-12-16: card 1.15.36 (turva-mcp 1.15.36, site 3.305.0, Tek-1016 K24; version-only bump, length unchanged at 5595, digest moved).
// 2026-12-16: card 1.15.37 (turva-mcp 1.15.37, site 3.305.1, Tek-1017 L5; version-only bump, length unchanged at 5595, digest moved).
// 2026-12-20: card 1.15.38 (turva-mcp 1.15.38, site 3.309.1, Codex no-slop content fixes, legal mirror; version-only bump, length unchanged at 5595, digest moved).
// 2026-12-20: card 1.15.39 (turva-mcp 1.15.39, site 3.309.8, Tek-1045): the server description names the page index (length 5595 to 5611, digest moved).
// 2026-12-20: card 1.15.40 (turva-mcp 1.15.40, site 3.309.9, request-body deadline and per-caller get_page limit; version-only bump, length unchanged at 5611, digest moved).
// 2026-12-21: card 1.15.41 (turva-mcp 1.15.41, site 3.311.0, audit round 37: serial commas removed from the advisory summary and the skipped_links description; version-only bump of the card, length unchanged at 5611, digest moved).
// 2026-12-21: card 1.15.42 (turva-mcp 1.15.42, site 3.312.0, Tek-1053): the quotedAddOns scope names DeepSeek V4.1 Flash instead of GLM 5.3 (length 5611 to 5623, digest moved).
// 2026-12-21: card 1.15.43 (turva-mcp 1.15.43, site 3.312.1, Tek-1054: get_page_index shares the per-caller get_page limit and the request key bound counts array elements; version-only bump of the card, length unchanged at 5623, digest moved).
// 2026-12-22: card 1.15.44 (turva-mcp 1.15.44, site 3.314.0, Tek-1058: the page-text sentence of the legal mirror and the content-type refusal in two tool descriptions; version-only bump of the card, length unchanged at 5623, digest moved).
// 2026-12-22: card 1.15.45 (turva-mcp 1.15.45, site 3.314.1, Tek-1059: the privacy sections of the legal mirror; version-only bump of the card, length unchanged at 5623, digest moved).
// 2026-12-22: card 1.15.46 (turva-mcp 1.15.46, site 3.315.0, Tek-1060: the legal and service mirrors say that DeepSeek V4.1 Flash does the testing and Claude checks the findings; version-only bump of the card, length unchanged at 5623, digest moved).
// 2026-12-22: card 1.15.47 (turva-mcp 1.15.47, site 3.316.0, Tek-1062: the legal mirror says that client material may be processed on a Claude Team plan as well as through the Anthropic API; version-only bump of the card, length unchanged at 5623, digest moved).
// 2026-12-22: card 1.15.48 (turva-mcp 1.15.48, site 3.316.1, Tek-1064: the service data says that the MCP server security test is for a server that requires authentication; version-only bump of the card, length unchanged at 5623, digest moved).
// 2026-12-23: card 1.15.49 (turva-mcp 1.15.49, site 3.316.3, Tek-1066: the legal mirror says that three more of Anthropic's retention rules apply to the Team plan; version-only bump of the card, length unchanged at 5623, digest moved).
// 2026-12-23: card 1.15.50 (turva-mcp 1.15.50, site 3.316.6, Tek-1071: the audit in the service data names the manual review; version-only bump of the card, length unchanged at 5623, digest moved).
// 2026-12-24: card 1.15.51 (turva-mcp 1.15.51, site 3.316.9, Tek-1077: two texts of the tools speak for one person; version-only bump of the card, length unchanged at 5623, digest moved).
// 2026-12-25: card 1.15.52 (turva-mcp 1.15.52, site 3.316.10, Tek-1079: two texts of the tools end a sentence with a full stop; version-only bump of the card, length unchanged at 5623, digest moved).
// 2026-12-25: card 1.15.53 (turva-mcp 1.15.53, site 3.317.0, Tek-1081: the legal mirror says that search words go to Cloudflare AI Search; version-only bump of the card, length unchanged at 5623, digest moved).
// 2026-12-25: card 1.16.0 (turva-mcp 1.16.0, site 3.318.0, Tek-1083: the card lists the new tool search_pages, get_page points to it and the server description names the site search; length 5623 to 5896).
// 2026-12-27: card 1.16.1 (turva-mcp 1.16.1, site 3.318.9, Tek-1095: the legal mirror says that Claude fills in the report of an MCP server security test by default; version-only bump of the card, length unchanged at 5896, digest moved).
// 2026-12-27 (Tek-1095, MCP 1.17.0, audit round 38 P3): the card lists no tools any more (length 5896 to 3964).
// 2026-12-27: card 1.17.1 (turva-mcp 1.17.1, site 3.319.1, Tek-1098: the MCP server package moves to 2.6.0; version-only bump of the card, length unchanged at 3964, digest moved).
// 2026-12-30: card 1.17.2 (turva-mcp 1.17.2, site 3.322.1, outside read of 2026-12-28: character counts, get_page's description and the legal mirror; version-only bump of the card, length unchanged at 3964, digest moved).
// 2026-12-30: card 1.17.3 (turva-mcp 1.17.3, site 3.322.3, outside read of 2026-12-30: the word rule of search_pages and the legal mirror; version-only bump of the card, length unchanged at 3964, digest moved).
// 2026-12-31: card 1.17.4 (turva-mcp 1.17.4, site 3.322.5, Tek-1120, outside read of 2026-12-30: the legal mirror and three field descriptions of get_contact; version-only bump of the card, length unchanged at 3964, digest moved).
// 2026-12-31: card 1.17.5 (turva-mcp 1.17.5, site 3.322.6, Tek-1122, outside read of 2026-12-31: the legal mirror of get_contact; version-only bump of the card, length unchanged at 3964, digest moved).
// 2026-12-31: card 1.17.6 (turva-mcp 1.17.6, site 3.322.8, Tek-1125, fourth outside read of 2026-12-31: the legal mirror and three field descriptions; version-only bump of the card, length unchanged at 3964, digest moved).
// 2026-12-31: card 1.17.7 (turva-mcp 1.17.7, site 3.322.9, Tek-1128, fifth outside read of 2026-12-31: the legal mirror and one field description; version-only bump of the card, length unchanged at 3964, digest moved).
// 2026-12-31: card 1.17.8 (turva-mcp 1.17.8, site 3.323.0, Tek-1129: the services data name the limits the services page already gave, and the legal mirror; version-only bump of the card, length unchanged at 3964, digest moved).
// 2027-01-01: card 1.17.9 (turva-mcp 1.17.9, site 3.323.1, Tek-1059: the legal mirror says that the old private repository is deleted; version-only bump of the card, length unchanged at 3964, digest moved).
// 2027-01-01: card 1.17.10 (turva-mcp 1.17.10, site 3.323.2, measurement day; version-only bump of the card, length 3964 to 3966, digest moved).
test("MCP server card: the signed bytes are unchanged", async () => {
  const b = Buffer.from(await (await get("/.well-known/mcp/server-card.json")).arrayBuffer());
  assert.equal(b.length, 3966);
  assert.equal(await sha256Hex(b), "abc436cdfbc3f71c7b9af95d718393f973e857543f2360fb3772c5dac1476c23");
});

// ---------------------------------------------------------------- PGP v6 key

test("PGP: the version 6 armor has no CRC24 footer and its binary key is the same 13678 bytes", async () => {
  const t = await (await get("/pgp-key-v6.asc")).text();
  const lines = t.split(/\r?\n/);
  assert.ok(!lines.some((l) => /^=[A-Za-z0-9+/]{4}$/.test(l)), "RFC 9580 section 6.1: no CRC24 line in a v6 key armor");
  assert.ok(lines.includes("-----END PGP PUBLIC KEY BLOCK-----"));
  const bin = Buffer.from(lines.filter((l) => l && !l.startsWith("-----") && !l.includes(":")).join(""), "base64");
  assert.equal(bin.length, 13678);
  assert.equal(await sha256Hex(bin), "94c06baec8eadd24dc21b558fa1bdbfaad3d92db93aeba1731676327d6f0db22");
  const t4 = await (await get("/pgp-key.asc")).text();
  assert.ok(/\n=[A-Za-z0-9+/]{4}\n/.test(t4), "the version 4 block keeps its CRC footer");
});

// ---------------------------------------------------------------- hosted validator H2 rule

async function check(llms: string) {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u === "https://example.com/llms.txt") return new Response(llms, { status: 200, headers: { "content-type": "text/plain; charset=utf-8" } });
    if (u === "https://example.com/") return new Response("", { status: 404, headers: { "content-type": "text/html" } });
    throw new Error("unexpected fetch to " + u);
  };
  try {
    const res = await worker.fetch(new Request("https://turva.dev/llms-txt-validator?url=example.com", { headers: { accept: "application/json" } }), validatorEnv());
    assert.equal(res.status, 200);
    return JSON.parse(await res.text());
  } finally {
    globalThis.fetch = realFetch;
  }
}
const sections = async (text: string) => (await check(text)).checks.find((c: { id: string }) => c.id === "sections");
const link = "- [Guide](https://example.org/a)\n";
const head = "# Test\n\n> Summary\n\n";

test("hosted validator: ## followed by a tab is an H2, and the report's 74-byte fixture passes", async () => {
  const fixture = "# Test\n\n> Summary\n\n##\tLinks\n\n- [Guide](https://turva.dev/guides/llms-txt)\n";
  assert.equal(Buffer.byteLength(fixture), 74);
  const s = await sections(fixture);
  assert.equal(s.status, "pass");
  assert.match(s.detail, /1 section, 1 carrying a file list/);
  assert.equal((await sections(head + "## Links\n\n" + link)).status, "pass");
  assert.equal((await sections(head + "##  Links\n\n" + link)).status, "pass");
});

test("hosted validator: a single-line setext H2 is a section and its links are that section's file list", async () => {
  for (const underline of ["-----", "---", "-", "---  "]) {
    const s = await sections(head + "Links\n" + underline + "\n\n" + link);
    assert.equal(s.status, "pass", JSON.stringify(underline));
    assert.match(s.detail, /1 section, 1 carrying a file list/, JSON.stringify(underline));
  }
  const two = await sections(head + "Docs\n----\n\n" + link + "\nMore\n----\n\n" + "- [Other](https://example.org/b)\n");
  assert.match(two.detail, /2 sections, 2 carrying a file list/);
  const atFileStart = await sections("Links\n---\n\n" + link);
  assert.equal(atFileStart.status, "pass", "a text line at the start of the file is a heading");
});

// 2026-11-29 (site 3.270.0): a line inside a raw HTML block is no heading for the misplaced-heading check
// either. Before, "# Inside" or "### Inside" in such a block raised "The heading at line N is out of place".
// The package turva-llms-txt-validator 0.8.6 carries the same cases in test/rawhtml-headings-2026-11-29.test.ts.
test("hosted validator: a heading line inside a raw HTML block is no misplaced heading", async () => {
  const wrap = (middle: string) => "# Site\n\n> summary\n\n" + middle + "\n\n## Docs\n\n- [A](https://example.com/a): x\n";
  for (const middle of ["<div>\n# Inside\n</div>", "<div>\n### Inside\n</div>", "<?x\n# Inside\n?>", "```\n# Inside\n### Deeper\n```"]) {
    const s = await sections(wrap(middle));
    assert.equal(s.status, "pass", middle + ": " + s.detail);
  }
  // Control: an H1 line outside a block still warns. An H3 in the top section passes since llms.txt v2.1 (2026-11-30).
  const h1 = await sections(wrap("# Inside"));
  assert.equal(h1.status, "warn");
  assert.match(h1.detail, /The heading at line 5 is out of place/);
  const h3 = await sections(wrap("### Inside"));
  assert.equal(h3.status, "pass", h3.detail);
});

test("hosted validator: what stays out of H2", async () => {
  const noH2 = "no H2 sections found. Sections are the convention for grouping links";
  // A list item followed by a thematic break.
  let s = await sections(head + "- [Guide](https://example.org/a)\n---\n");
  assert.equal(s.status, "warn");
  assert.equal(s.detail, noH2);
  // A thematic break after a blank line.
  s = await sections(head + "---\n\n" + link);
  assert.equal(s.detail, noH2);
  // A thematic break under a thematic break.
  s = await sections(head + "---\n---\n\n" + link);
  assert.equal(s.detail, noH2);
  // Under CommonMark 4.3 a paragraph of several lines underlined with hyphens is a setext H2 (Tek-976).
  s = await sections(head + "intro\nLinks\n---\n\n" + link);
  assert.match(s.detail, /^1 section, 1 carrying a file list/);
  // Inside a fence.
  s = await sections(head + "```\nLinks\n---\n```\n\n" + link);
  assert.equal(s.detail, noH2);
  s = await sections(head + "```\n## Links\n```\n\n" + link);
  assert.equal(s.detail, noH2);
  // A bare ## and three hashes.
  s = await sections(head + "##\n\n" + link);
  assert.equal(s.detail, noH2);
  s = await sections(head + "### Links\n\n" + link);
  assert.ok(s.detail.startsWith(noH2), "three hashes are not an H2 (the misplaced-heading note is the old behavior)");
  // Four spaces make an indented code block, a list marker or a quote starts another block.
  s = await sections(head + "    Links\n---\n\n" + link);
  assert.equal(s.detail, noH2);
  s = await sections(head + "> Links\n---\n\n" + link);
  assert.equal(s.detail, noH2);
  s = await sections(head + "1. Links\n---\n\n" + link);
  assert.equal(s.detail, noH2);
});

test("hosted validator: #Project with === is a setext H1 under CommonMark, and a setext H2 ends the summary scan", async () => {
  // "#Project" without a space is paragraph text, so "===" under it makes an H1 (CommonMark 4.3, Tek-976).
  const r = await check("#Project\n===\n\n> Summary\n\n## Docs\n\n" + link);
  assert.equal(r.checks.find((c: { id: string }) => c.id === "h1-title").status, "pass");
  // A blockquote after a setext H2 is not read as a late summary of the title.
  const late = await check("# Test\n\nDocs\n----\n\n> not a summary\n\n" + link);
  const sum = late.checks.find((c: { id: string }) => c.id === "summary");
  assert.equal(sum.status, "warn");
  assert.match(sum.detail, /recommended by the format/);
  assert.equal(late.checks.find((c: { id: string }) => c.id === "sections").status, "pass");
});

// ---------------------------------------------------------------- text

// The sample audit report states the day it was last revised. A hand-pinned sentence only proves the sentence is
// there, so the day could go stale while the body changed under it. This pins the pair instead: the sha256 of the
// served markdown twin with the date masked out, and the date string. A body change moves the digest and the test
// fails until the date in the page is set to the release day and both pinned values are updated together.
const REVISED_RE = /(This page itself was last revised on )([^.]+)(\.)/g;
// 2026-11-17: F3, F1 and F7 wording and the scope line under the security scan table (Astra and buyer read, K7, K8, P2).
// 2026-11-29: the head metadata row now says the missing image changes no fact on the page (outside read F15).
// 2026-12-07 (site 3.285.0, Tek-965): the sample report names who delivers the acceptance script (with the fix work) and is revised 7 December 2026.
// 2026-12-08 (site 3.287.0, Tek-967): finding F8 carries its fix and the reason it waits, the source total names its non-implementation parts, and About this sample says where the script and its output are delivered; revised 8 December 2026.
// 2026-12-08 (site 3.287.2, Tek-973): the eight waiting checks get their fix in F6 with the reason apart, every home of the script, the directory request, the exception products, the Sitemap line and the D4 dependency says the same thing, and the totals are dated; still revised 8 December 2026.
// 2026-12-09 (site 3.287.6): each FAIL cell of the findings table links to its finding F1 to F9, F3 is worded more plainly, and the page is revised 9 December 2026.
// 2026-12-09 (site 3.287.7): the sample says turva.dev runs its own copy of the whole-catalog script at the retest on every route and against the confirmed product register; still revised 9 December 2026 (same day).
// 2026-12-12 (site 3.291.2, K7 and K12): each FAIL cell links its finding by the heading slug the Markdown twin has, F9 names the source the answer cites, and the page is revised 12 December 2026.
// 2026-12-13 (site 3.291.4): F9 names the source the answer cites and the pages F2 converts, the fix list, F2 and F3 bound the twin and the header to the pages F2 converts, and the page is revised 13 December 2026.
// 2026-12-13 (site 3.292.1, Tek-1001): the acceptance-test output is delivered with the changes and the retest report repeats it when a re-scan day is chosen; still revised 13 December 2026 (same day).
// 2026-12-14 (site 3.293.0, round 34 P1): serial commas removed from the sample's English lists, and the page is revised 14 December 2026.
// 2026-12-14 (same release, QA1-2 and QA3-1): the commas that close the F7 relative clause and the F2 list in About this sample and the fix list are back; still revised 14 December 2026.
// 2026-12-14 (same release, QA4-3 and QA4-4): two table cells keep the comma before an item that itself holds and or or; still revised 14 December 2026.
// 2026-12-14 (same release, QA5-1): the delivery list keeps the comma before the 60 AI answers; still revised 14 December 2026.
// 2026-12-15 (site 3.298.0, round 35 K2 and K3): the robots.txt line keeps its comma before "or whichever preference", and the fix list for the sitemap is two sentences without a serial comma; revised 15 December 2026.
// 2026-12-19 (Tek-1038): the fictional-example line under "The findings in detail" (K6) and the nine finding links of
// the contents line (K7) changed the text, so the date moved to the release day with the digest.
// 2026-12-20 (site 3.309.1, Codex no-slop content fixes): F1 carries the fictional-example line, the contents links have short topics,
// one back link ends the findings, appendix B says what a missing answer would look like; the date moved to the release day with the digest.
// 2026-12-20 (Tek-1040 A25 and C04): F2 to F9 carry the fictional-example line under their headings and F4 names the edge sitemap check that can pass
// before the source correction, so the digest moved. The revised date is the release day, and it moves with the digest if the ship is on a later day.
// 2026-12-20 (Tek-1041): the three tables say the readings are invented and the F references in the manual review and fix order tables link to their findings, so the digest moved.
// 2026-12-21 (site 3.311.2, Tek-1048 C03): the What was checked section opens with "What this invented example measured, in this order.", so the digest moved and the revised date is the release day.
// 2026-12-21 (site 3.311.3, Tek-1049 C03): the acceptance section opens with "In this invented example, when turva.dev does the fixes", so the digest moved; the revised date is still the release day.
// 2026-12-21 (site 3.311.4, Codex round 7 G03): the F2 content line points to the open-source markdown-parity-check CLI with --selector instead of the hosted check that refuses other sites, so the digest moved; the revised date is still the release day.
// 2026-12-21 (site 3.311.5, Codex round 8 H03 and D03): the delivery date is named as invented in its sentence and F1 and F9 are links in the follow-up column of the error table, so the digest moved; the revised date is still the release day.
// 2026-12-27 (site 3.318.9, Tek-1095 K1 and K11): F6 publishes the MCP server card at the server's own address and lists it in the AI Catalog without
// a tool list, the WebMCP line names no interface, and F2 and the retest use the words of the validator and of the product record, so the digest moved
// and the revised date is the release day.
// 2026-12-30 (site 3.322.1, outside read of 2026-12-28): the decisions table gives one deadline for D2 to D4 when turva.dev makes the fixes, and the
// manual review quotes the question of its list as it was asked, so the digest moved and the revised date is the release day.
// 2026-12-31 (site 3.322.8, Tek-1125): After the report says when the retest lapses, so the digest moved and the revised date is the release day.
// 2026-12-31 (site 3.323.0, Tek-1129): robotsTxtAiRules passes on a wildcard group as the scanner's recipe says, the fixes name the delivery time, the
// certificate path under /.well-known/ and the HEAD request, and Implementation names the delivery and the approval, so the digest moved.
const SAMPLE_REPORT_PIN = { digest: "9a6478c1a3641947e69a7d2bf49d32693b50be37f94453a4c6ef67782be4360d", revised: "31 December 2026" };
async function assertRevisionDateBoundToContent(page: string, pin: { digest: string; revised: string } = SAMPLE_REPORT_PIN) {
  const found = [...page.matchAll(REVISED_RE)];
  assert.equal(found.length, 1, "the sentence 'This page itself was last revised on <date>.' must occur exactly once in /samples/audit-report.md");
  const date = found[0][2];
  const parsed = new Date(date + " 00:00:00 UTC");
  assert.ok(!Number.isNaN(parsed.getTime()), "the revision date must parse: " + date);
  assert.ok(parsed.getTime() <= Date.now(), "the revision date must not be in the future: " + date);
  const digest = await sha256Hex(new TextEncoder().encode(page.replace(REVISED_RE, "$1<DATE>$3")));
  assert.deepEqual({ digest, revised: date }, pin,
    "the text of /samples/audit-report changed, or its date did: update the 'last revised' date in the page to the release day, then update both pinned values (digest and date) in SAMPLE_REPORT_PIN together");
}


test("page text: services reply promise, validator implementation sentence, legal re-scan window and sample dates", async () => {
  const services = await (await get("/services.md")).text();
  // 2026-11-29 (outside read F7): the promise names the first reply and its channels, as /contact does.
  assert.ok(services.includes("I send a first reply within one business day by email or Signal. All prices exclude VAT."));
  assert.ok(!services.includes("I acknowledge a new message"));
  const validator = await (await get("/llms-txt-validator.md")).text();
  // 2026-11-21 (kierros 29 S1-4): the sentence names both ways implementation is sold, the audit add-on and separately scoped days.
  // 2026-12-14 (Tek-1009 K28): three words shorter to keep the page under its readability cap after the audit sentence gained "recorded AI answers"; both ways stay.
  // 2026-12-15 (kierros 35 K9): the sentence names the correction add-on for the report's fixes and separately scoped days for other implementation work, within the page's readability cap.
  assert.ok(validator.includes("The correction add-on fixes what the report lists, and other [implementation](/services#implementation) is scoped in days."));
  const legal = await (await get("/legal.md")).text();
  // Tek-782 (P30, 2026-11-08): the 14 days start at the delivery of the written re-scan or retest result.
  assert.ok(legal.includes("You can report a deviation in an earlier deliverable within 14 calendar days of delivery of the written result of the included re-scan or retest in which it first shows."));
  // 2026-11-17: Cancellation and refunds gained the advisory first-month opt-out in the words of
  // /services (Astra and buyer read of 2026-11-17, K9), so the Terms date moved.
  // 2026-11-21 (Tek-885): the MCP server security test joined the services, so the Terms date moved again.
  // 2026-12-04 (workspace audit E4, Tek-950): the readability release changed the text of the terms and privacy sections, so both dates moved to 2026-12-04.
  // 2026-12-13 (Tek-1001 P1): the engagement closes with any re-scan or retest, so the Terms date moved to 2026-12-13.
  // 2026-12-22 (Tek-1058): the terms state how the text of the public pages may be used, so the Terms date moved again.
  assert.ok(legal.includes("**Terms last updated:** 2026-12-22"));
  const audit = await (await get("/samples/audit-report.md")).text();
  await assertRevisionDateBoundToContent(audit);
  assert.ok(audit.includes("today the three pages that were read weigh between 188 kB and 340 kB of markup"));
  assert.ok(!audit.includes("more than 200 kB"));
  const parity = await (await get("/markdown-parity-check.md")).text();
  assert.ok(parity.includes("That page passed again on 2 October 2026."));
});

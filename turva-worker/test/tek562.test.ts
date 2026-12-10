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

// Tek-564 moved the card to MCP 1.6.15 and the 2026-10-05 measurement day to MCP 1.6.16 (both version fields, same length) and site 3.209.2 to MCP 1.6.17 and site 3.209.3 to MCP 1.6.18 and site 3.210.1 to MCP 1.6.19 and the 2026-10-21 measurement day to MCP 1.6.20 (same length again) and site 3.213.0 to MCP 1.6.21 with the narrower VAT note and the Tek-679 durationFrom and firstMonthOptOut fields (4621 bytes) and site 3.213.3 to MCP 1.6.22 and site 3.213.8 to MCP 1.6.23 (same length both times) and site 3.215.11 to MCP 1.6.25 (same length), so the pinned
// digest is that card's; the signature lives in SIGNATURES_JSON, outside these bytes.
// Tek-716: the card moved to MCP 1.6.24 and carries the domain-check pricing key and the external domain check in its name lists.
// Tek-725: the card moved to MCP 1.6.26, whose snapshot dates are the 2026-10-29 readings; only the two version fields changed.
// Tek-734 point 7: the card moved to MCP 1.7.0 and no longer names the Shopify agent storefront check, its price key or its add-on in its description, tool text and pricing; the stored signature must be renewed by the resign script before the ship.
// 2026-11-02: the card moved to MCP 1.7.1; only the two version fields changed, the length stays 4213.
// 2026-11-02: the card moved to MCP 1.7.2; only the two version fields changed, the length stays 4213.
// 2026-11-03: the card moved to MCP 1.7.3 and get_principles says each fix is checked with a scanner or a direct test, so the length is 4223.
// 2026-11-05: the card moved to MCP 1.7.4; only the two version fields changed, the length stays 4223.
// 2026-11-05: the card moved to MCP 1.8.0; only the two version fields changed, the length stays 4223.
// 2026-11-06 (Tek-758): the card moved to MCP 1.9.0 and no longer names the withdrawn external domain check, its price key or its sample, so the length is 4015.
// 2026-11-07 (Tek-773): the card moved to MCP 1.9.1; only the two version fields changed, the length stays 4015.
// 2026-11-07 (Tek-777): the card moved to MCP 1.9.2 and its languages list reads en and fi (it said en only), so the length is 4027.
// 2026-11-08 (Tek-784): the card moved to MCP 1.10.0 and carries the quotedAddOns entry for active security testing, a longer serverInfo description and get_services tool text, so the length is 4603.
// 2026-11-11 (Tek-802): the card moved to MCP 1.10.1 and its quotedAddOns scope names GLM 5.3 and Burp Suite Professional for web traffic, so the length is 4661.
// 2026-11-15: the card moved to MCP 1.10.2; only the two version fields changed, the length stays 4661.
// 2026-11-15 (measurement day, Tek-826 session): the card moved to MCP 1.10.3; only the two version fields changed, the length stays 4661.
// 2026-11-15 (Tek-827): the card moved to MCP 1.11.0 and its get_contact text names the business details and legal page, so the length is 4698.
// 2026-11-21 (Tek-885): the card moved to MCP 1.12.0 and its service list names the MCP server security test, so the length is 4750.
// 2026-11-21 (Tek-886): the card moved to MCP 1.13.0 and its get_services and get_contact text name the contract terms, the sample report and the privacy data, so the length is 4820.
// 2026-11-22 (Tek-895): the card moved to MCP 1.13.1; only the two version fields changed, the length stays 4820.
// 2026-11-22 (fix round after the ChatGPT reads): the card moved to MCP 1.13.2; only the two version fields changed, the length stays 4820.
// 2026-11-23 (round 30 fixes): the card moved to MCP 1.13.3; only the two version fields changed, the length stays 4820.
// 2026-11-24 (Tek-908): the card moved to MCP 1.14.0, lists the sixth tool get_page and carries the serverInfo description that names the contact, privacy and page reads, so the length is 5080; the stored signature must be renewed by the resign script before the ship.
// 2026-11-24 (Tek-911): the card moved to MCP 1.14.1; only the two version fields changed, the length stays 5080.
// 2026-11-25 (Tek-915): the card moved to MCP 1.15.0 and lists the seventh tool get_page_index (get_page's text now points to it), so the length is 5277; the stored signature must be renewed by the resign script before the ship.
// 2026-11-25 (Tek-916): the public repositories moved to the GitHub organization turva-dev, so the card's repository URL is https://github.com/turva-dev/turva-mcp and the length is 5279; the MCP version stays 1.15.0 and the stored signature must be renewed by the resign script before the ship.
// 2026-11-26 (site 3.265.2): the card moved to MCP 1.15.1 after the seven tool descriptions of turva-mcp were shortened; only the two version fields changed, the length stays 5279 and the sha256 is new; the stored signature must be renewed by the resign script before the ship.
// 2026-11-26 (site 3.265.3): the card moved to MCP 1.15.2 after six tool descriptions and the server instructions of turva-mcp were reworded, which the card does not carry; only the two version fields changed, the length stays 5279 and the sha256 is new; the stored signature must be renewed by the resign script before the ship.
// 2026-11-26 (site 3.265.4): the card moved to MCP 1.15.3 after the get_principles description of turva-mcp was reworded, which the card does not carry; only the two version fields changed, the length stays 5279 and the sha256 is new; the stored signature must be renewed by the resign script before the ship.
// 2026-11-28 (site 3.268.2): the card moved to MCP 1.15.4 after two code comments and the get_page description and server instructions of turva-mcp were corrected, which the card does not carry; only the two version fields changed, the length stays 5279 and the sha256 is new; the stored signature must be renewed by the resign script before the ship.
// 2026-11-29 (site 3.270.0): the card moved to MCP 1.15.5 after code comments, README lines and the descriptions of the sample report sections and the page index title of turva-mcp were corrected, and the privacy text says up to two documents, which the card does not carry; only the two version fields changed, the length stays 5279 and the sha256 is new; the stored signature must be renewed by the resign script before the ship.
// 2026-11-29 (site 3.270.1): the card moved to MCP 1.15.6 after the measured_at date of the agent-readiness data of turva-mcp moved to 2026-11-29, which the card does not carry; only the two version fields changed, the length stays 5279 and the sha256 is new; the stored signature must be renewed by the resign script before the ship.
// 2026-11-30 (site 3.270.2): the card moved to MCP 1.15.7 after the agent-readiness note of turva-mcp names the scanner page's optional rows and says every check of its default run passes (Tek-935), which the card does not carry; only the two version fields changed, the length stays 5279 and the sha256 is new; the stored signature must be renewed by the resign script before the ship.
// 2026-12-01 (site 3.273.0, Tek-940): the card moved to MCP 1.15.8 after turva-mcp says the audit uses public surfaces and needs no access, states that the correction add-on covers the whole fix list, and mirrors the /legal Hardenize and LinkedIn transfer paragraphs, none of which the card carries; only the two version fields changed, so the length stays 5279.
// 2026-12-01 (site 3.274.0, Tek-941): the card moved to MCP 1.15.9 after the corrections of the outside repo read of 2026-12-01 to turva-mcp, which the card does not carry (its serverInfo description still equals the one in turva-mcp); only the two version fields changed, the length stays 5279 and the sha256 is new; the stored signature must be renewed by the resign script before the ship.
// 2026-12-01 (site 3.276.0): the card moved to MCP 1.15.10 after turva-mcp replaced a polynomial regular expression in its K31 skipped-link count (CodeQL alert 2), which the card does not carry; only the two version fields changed, each one character longer, so the length is 5281 and the sha256 is new; the stored signature must be renewed by the resign script before the ship.
// 2026-12-01 (site 3.277.0): the card moved to MCP 1.15.11 after turva-mcp changed its CONTACT.privacy sentence on rate limits (the /64 prefix for IPv6), which the card does not carry; only the two version fields changed, the length stays 5281 and the digest changes.
// 2026-12-02 (site 3.278.0, Tek-944): the card moved to MCP 1.15.12 after turva-mcp added a response-body depth guard and dropped runtime exception text from error data, which the card does not carry; only the two version fields changed, the length stays 5281 and the digest changes; the stored signature must be renewed by the resign script before the ship.
// 2026-12-03 (site 3.280.4, round 32 P1): the card moved to MCP 1.15.13 after get_page_index of turva-mcp stopped listing the llms.txt links to files that are not pages, which the card does not carry; only the two version fields changed, the length stays 5281 and the digest changes; the stored signature must be renewed by the resign script before the ship.
// 2026-12-04 (site 3.281.0): the card moved to MCP 1.15.14 after the pageIndexOutput path description of turva-mcp was corrected, which the card does not carry; only the two version fields changed, the length stays 5281 and the digest changes; the stored signature must be renewed by the resign script before the ship.
// 2026-12-04 (site 3.281.1): the card moved to MCP 1.15.15 after turva-mcp's get_contact privacy text took the /legal corrections of the outside source check, which the card does not carry; only the two version fields changed, the length stays 5281 and the digest changes; the stored signature must be renewed by the resign script before the ship.
// 2026-12-07 (site 3.285.0, Tek-965): the card moved to MCP 1.15.17 after turva-mcp aligned its get_services names and deliverables with the site and corrected two output descriptions, which the card does not carry; only the two version fields changed, the length stays 5281 and the digest changes; the stored signature must be renewed by the resign script before the ship.
// 2026-12-06 (site 3.284.0, Tek-955, Tek-956): the card moved to MCP 1.15.16 after turva-mcp refused params with more than 1000 object keys, answered a classifier exception with its own refusal and corrected its nested-bracket link count, which the card does not carry; only the two version fields changed, the length stays 5281 and the digest changes; the stored signature must be renewed by the resign script before the ship.
// 2026-12-08 (site 3.287.0, Tek-967): the card moved to MCP 1.15.18 after turva-mcp's audit deliverable gave every finding a fix instruction with the reason to leave a gap open only in addition to it, which the card does not carry; only the two version fields changed, the length stays 5281 and the digest changes; the stored signature must be renewed by the resign script before the ship.
// 2026-12-08 (site 3.287.2, Tek-973): the card moved to MCP 1.15.19 after turva-mcp's get_services gave the security test, agent operations and server design the deliverables /services lists, which the card does not carry; only the two version fields changed, the length stays 5281 and the digest changes; the stored signature must be renewed by the resign script before the ship.
// 2026-12-08 (site 3.287.3, measurement day): the card moved to MCP 1.15.20 after the measured_at dates of the agent-readiness and security data of turva-mcp moved to 2026-12-08, which the card does not carry; only the two version fields changed, the length stays 5281 and the digest changes; the stored signature must be renewed by the resign script before the ship.
// 2026-12-09 (site 3.287.6): the card moved to MCP 1.15.21 and its description now names the audit fix implementation add-on; the add-on carries a purchaseWindow, so the length and digest moved.
// 2026-12-09 (site 3.287.7): the card moved to MCP 1.15.22 after turva-mcp's /legal text named the backup restore purpose and the 16-week rule for the restore point of overlapping engagements, which the card does not carry; only the two version fields changed, the length stays 5563 and the digest changes; the stored signature must be renewed by the resign script before the ship.
// 2026-12-10 (site 3.289.1, Tek-980): the card moved to MCP 1.15.23 after the documentation read of 2026-12-09 to turva-mcp; its serverInfo description now says prices or quote-on-request terms, that prices exclude VAT and web and email security scan evidence for its own domain, and the get_security_evidence entry says web and email security, so the length moved from 5563 to 5637 and the digest changes; the stored signature must be renewed by the resign script before the ship.
// 2026-12-10 (site 3.289.4): the card moved to MCP 1.15.24 after the security audit of 2026-12-10 to turva-mcp bounded params, result and error of every body the SDK receives, which the card does not carry; only the two version fields changed, the length stays 5637 and the digest changes.
// 2026-12-10 (site 3.289.5, Tek-989): the card moved to MCP 1.15.25 after turva-mcp's /legal mirror dropped the Amazon Bedrock route and named the client's option to have GLM 5.3 through Melious AI GmbH process all client material, which the card does not carry; only the two version fields changed, the length stays 5637 and the digest changes; the stored signature must be renewed by the resign script before the ship.
test("MCP server card: the signed bytes are unchanged", async () => {
  const b = Buffer.from(await (await get("/.well-known/mcp/server-card.json")).arrayBuffer());
  assert.equal(b.length, 5637);
  assert.equal(await sha256Hex(b), "de43e3e692e724fd76b727d8123de88a93832159fd0f9838b4a6595d244c3833");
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
const SAMPLE_REPORT_PIN = { digest: "86e7330e8e5c97faca32a96ded0158f9cb6b3cb537474a75416f1e2c64366b9f", revised: "9 December 2026" };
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
  assert.ok(validator.includes("If you want the findings fixed, [implementation](/services#implementation) is sold as an add-on to the audit or as separately scoped days."));
  const legal = await (await get("/legal.md")).text();
  // Tek-782 (P30, 2026-11-08): the 14 days start at the delivery of the written re-scan or retest result.
  assert.ok(legal.includes("You can report a deviation in an earlier deliverable within 14 calendar days of delivery of the written result of the included re-scan or retest in which it first shows."));
  // 2026-11-17: Cancellation and refunds gained the advisory first-month opt-out in the words of
  // /services (Astra and buyer read of 2026-11-17, K9), so the Terms date moved.
  // 2026-11-21 (Tek-885): the MCP server security test joined the services, so the Terms date moved again.
  // 2026-12-04 (workspace audit E4, Tek-950): the readability release changed the text of the terms and privacy sections, so both dates moved to 2026-12-04.
  assert.ok(legal.includes("**Terms last updated:** 2026-12-04"));
  const audit = await (await get("/samples/audit-report.md")).text();
  await assertRevisionDateBoundToContent(audit);
  assert.ok(audit.includes("today each page weighs between 188 kB and 340 kB of markup"));
  assert.ok(!audit.includes("more than 200 kB"));
  const parity = await (await get("/markdown-parity-check.md")).text();
  assert.ok(parity.includes("That page passed again on 2 October 2026."));
});

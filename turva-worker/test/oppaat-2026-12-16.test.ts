import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import worker from "../src/worker.ts";

// Guide source check of 2026-12-16 (ChatGPT agent runs O1 to O8, verified by six Sonnet verifiers).
// Each test reads the source, the served twin, a served header or a repository doc, and fails on the
// text of site 3.305.1. The old sentences are listed by home, so a sentence fixed in one home and left
// in another fails here.

const env = { PARITY_LIMITER: { limit: async () => ({ success: true }) } };
const get = (path: string, init?: RequestInit): Promise<Response> => worker.fetch(new Request("https://turva.dev" + path, init), env, {});
const text = async (path: string) => (await get(path)).text();
const src = readFileSync(new URL("../src/worker.ts", import.meta.url), "utf8");
const doc = (name: string) => readFileSync(new URL("../../docs/" + name, import.meta.url), "utf8");

const OLD_IN_WORKER: Array<[string, string]> = [
  ["K1", "may still consult"],
  ["K1", "MAY also consult"],
  ["K1", "ARD predecessor path"],
  ["K1", "the predecessor path"],
  ["K1", "ARD v0.91 requires"],
  ["K1", "ARD v0.91 names /.well-known/ard.json"],
  ["K2", "draft-ietf-aipref-vocab-08"],
  ["K2", "Revision 08 of the vocabulary draft"],
  ["K3", "DNS TXT records"],
  ["K3", "draft-morrison-mcp-dns-discovery-10"],
  ["K5", "their standard requires"],

  ["K8", "a lost packet can leave the agent"],
];

test("K1 to K8: no old sentence of the 2026-12-16 guide check is left in worker.ts", () => {
  for (const [k, old] of OLD_IN_WORKER) assert.ok(!src.includes(old), `${k}: worker.ts still says "${old}"`);
});

test("K1 and K6: the repository docs carry neither the ARD predecessor label nor the old x402 governance line", () => {
  assert.ok(!doc("endpoints.md").includes("predecessor path"), "docs/endpoints.md");
  const ar = doc("agent-readiness.md");
  assert.ok(!ar.includes("led by its contributing"), "docs/agent-readiness.md x402 row");
  assert.match(ar, /x402 Foundation under the Linux Foundation since July 2026/);
});

test("K1: the ARD guide states the revised consumer rule and the SHOULD and MAY members", async () => {
  const md = await text("/guides/agentic-resource-discovery.md");
  assert.match(md, /It says a consumer MUST fetch both paths and MUST honor both link relations, ai-catalog and ard\./);
  assert.match(md, /The manifest SHOULD carry specVersion and MAY carry host/);
  assert.match(md, /and SHOULD carry a display name\./);
  // 2026-12-21 (audit round 37 K1): the guide names ARD v1.0, which keeps the display name at SHOULD.
  assert.match(md, /ARD v1\.0 recommends/);
  assert.doesNotMatch(md, /predecessor/);
});

test("K1: the served Link header, the OpenAPI summary and llms.txt label the AI Catalog path without calling it a predecessor", async () => {
  const res = await get("/");
  assert.ok(!(res.headers.get("link") ?? "").includes("predecessor"), "Link header");
  assert.ok(!(await text("/openapi.json")).includes("predecessor"), "openapi.json");
  assert.match(await text("/llms.txt"), /- \[AI catalog \(AI Catalog path, also read by ARD\)\]\(https:\/\/turva\.dev\/\.well-known\/ai-catalog\.json\)/);
});

test("K2 and K3: the AIPREF and MCP DNS sources point at revisions 09 and 11, and the DNS sentence names SVCB", async () => {
  const sr = await text("/guides/sitemaps-and-robots-for-agents.md");
  assert.match(sr, /Revision 09 of the vocabulary draft, published on 14 December 2026, defines/);
  assert.match(sr, /draft-ietf-aipref-vocab-09\)/);
  const card = await text("/guides/mcp-server-card.md");
  assert.match(card, /an SVCB record that points to the endpoint and a companion TXT record, with a TXT-only form/);
  assert.match(card, /draft-morrison-mcp-dns-discovery-11\)/);
});

test("K6: the x402 guide names the x402 Foundation under the Linux Foundation", async () => {
  const md = await text("/guides/x402-agent-payments.md");
  assert.match(md, /Since July 2026 the protocol has been governed by the \[x402 Foundation under the Linux Foundation\]\(https:\/\/www\.linuxfoundation\.org\/press\//);
  assert.match(md, /and it is not an IETF or W3C specification\./);
});

test("K4 and K7: the ACP discovery sentence names supported_versions, and not_ready_for_payment is called a reading", async () => {
  const md = await text("/guides/agent-commerce-discovery.md");
  assert.match(md, /It states the protocol name acp, a version and a supported_versions array/);
  assert.match(md, /That is one reasonable reading of the status\./);
  assert.match(md, /although the ACP specification does not define that use/);
});

test("K5 and K8: the measurement guide names the scanner's expected types, and the data guide no longer loses a packet", async () => {
  const ml = await text("/guides/measurement-led-agent-readiness.md");
  assert.match(ml, /the content type the scanner expects: application\/linkset\+json \(RFC 9727\) and text\/markdown/);
  const data = await text("/guides/letting-agents-act-on-data.md");
  assert.match(data, /a retransmitted packet can leave the agent working from late or stale input/);
});

// The date moves with each full read of the guides against their sources: 2026-12-16, 2026-12-29, then 2027-01-01.
test("checked: every guide carries the source-check date 2027-01-01", () => {
  const dates = [...src.matchAll(/^    checked: "(\d{4}-\d{2}-\d{2})",$/gm)].map((m) => m[1]);
  assert.equal(dates.length, 24, "24 guides");
  for (const d of dates) assert.equal(d, "2027-01-01");
});

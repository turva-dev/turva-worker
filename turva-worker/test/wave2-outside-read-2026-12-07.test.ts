import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import worker from "../src/worker.ts";

// Wave 2 of the OpenAI December 4 outside read (2026-12-07). Each test fails on the text of site 3.284.x as served
// before this wave and passes after it.

const env = { PARITY_LIMITER: { limit: async () => ({ success: true }) } };
const get = (path: string, init: RequestInit = {}): Promise<Response> =>
  worker.fetch(new Request("https://turva.dev" + path, init), env, {});
const text = async (path: string) => (await get(path)).text();

test("K6: the OpenAPI 500 of the parity check lists JSON, HTML and plain text", async () => {
  const spec = JSON.parse(await text("/openapi.json"));
  const r500 = spec.paths["/markdown-parity-check"].post.responses["500"];
  assert.deepEqual(Object.keys(r500.content).sort(), ["application/json", "text/html", "text/plain"]);
});

test("K7: the ACP cancel operation says the cancellation applies to this response only", async () => {
  const spec = JSON.parse(await text("/openapi.json"));
  const op = spec.paths["/api/acp/checkout_sessions/{session_id}/cancel"].post;
  assert.match(op.description || "", /this response only/);
  assert.match(op.description || "", /not_ready_for_payment/);
});

test("K14: the OpenAPI description of the parity check no longer says every other address answers 403", async () => {
  const spec = JSON.parse(await text("/openapi.json"));
  const d: string = spec.paths["/markdown-parity-check"].post.description;
  assert.doesNotMatch(d, /any other address answers 403/);
  assert.match(d, /well-formed address outside turva\.dev's published pages answers 403/);
  assert.match(d, /An address with credentials or the address of a Markdown page answers 400/);
  assert.match(d, /Localhost, an IP literal or a Markdown address on another site answers 422/);
  assert.doesNotMatch(d, /localhost[^.]*answers 400/i);
});

test("K9: every output mode the A2A card declares is a content type the message handler answers with", async () => {
  const card = JSON.parse(await text("/.well-known/agent-card.json"));
  const res = await get("/v1/message:send", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ message: { role: "user", parts: [{ kind: "text", text: "services" }], messageId: "k9" } }),
  });
  assert.equal(res.status, 200);
  const type = res.headers.get("content-type") || "";
  // QA 3 (QA3-02): an emptied list would pass the loop, so the card must still declare an output mode.
  assert.ok(Array.isArray(card.defaultOutputModes) && card.defaultOutputModes.length > 0, "the card declares at least one output mode");
  for (const mode of card.defaultOutputModes) assert.ok(type.includes(mode), `${mode} is not what the handler answers with (${type})`);
});

test("K15: the badge card alt text and its card text name isitagentready.com, not a public scanner", async () => {
  const html = await text("/badge");
  const alt = (html.match(/<meta property="og:image:alt" content="([^"]*)"/) || [])[1] || "";
  assert.match(alt, /isitagentready\.com/);
  assert.doesNotMatch(alt, /a public agent-readiness scanner/);
  const cards = JSON.parse(readFileSync(new URL("../../tools/og-cards.json", import.meta.url), "utf8"));
  assert.match(cards["og-badge.jpg"].subhead, /isitagentready\.com/);
});

test("K5 and K11: the hosted tool page says it runs a pinned release and lists the selector refusals", async () => {
  const md = await text("/markdown-parity-check.md");
  assert.doesNotMatch(md, /run the same code/);
  assert.match(md, /pinned release/);
  assert.match(md, /toolVersion/);
  assert.match(md, /:has\(\)/);
  assert.match(md, /300 characters/);
  // QA 1 (2026-12-07): localhost is refused with 422 like an IP literal (parityTarget, test/markdown-parity.test.ts), so neither text may list it under 400.
  // Shortened in v3.305.0 to keep the page under its readability word limit; the two cases are the same.
  assert.match(md, /A 400 also answers an address with credentials or the address of a Markdown page/);
  assert.doesNotMatch(md, /400[^.]*localhost/i);
});

test("K1: the commerce post states the first-month exit beside the advisory payment link and carries a dated correction", async () => {
  const md = await text("/blog/finishing-the-optional-commerce-checks.md");
  // Round 36 K3 (2026-12-16): the link text names the service Ongoing advisory, as every other surface does (Tek-1013).
  // 2026-12-27 (round 38 K3): the link text says that the price is per month.
  const line = md.split("\n").find((l) => l.includes("Ongoing advisory, €3,000 per month, minimum three months")) || "";
  assert.match(line, /first month/);
  // 2026-12-21 (audit round 37 K8): the line names the link by its current text, Ongoing advisory.
  assert.match(md, /^Corrected 2026-12-07\. The advisory link below, now named Ongoing advisory,/m);
});

// K17 wording: [path, a string that must be gone, a string that must be there].
const WORDING: Array<[string, RegExp, RegExp]> = [
  ["/guides/agent-readiness-audit.md", /reads that file on any site/, /reads that file on any public domain/],
  ["/guides/llms-txt.md", /Check any site's llms\.txt structure/, /Check the llms\.txt structure of a public domain/],
  ["/guides/llms-txt.md", /an opening summary in each H2 section/, /H3 subheadings inside the top section/],
  ["/guides/measurement-led-agent-readiness.md", /A scan reads the live site and fails on it/, /A scan runs its selected checks against the live site/],
  ["/guides/prerendering-for-agents.md", /usually costs a fraction/, /It does not promise the same for every client and every page/],
  ["/guides/response-headers-for-agents.md", /ETag marked with W\/ or a Last-Modified date/, /when used as a validator in a request, is implicitly weak unless it can be deduced to be strong/],
  ["/guides/json-ld-structured-data.md", /It also tells an agent the whole catalog is free/, /could then read the whole catalog as free/],
  ["/guides/get-cited-by-ai-assistants.md", /and find corroboration elsewhere\. None/, /My working assumption is that a site is more likely to be cited when the assistant can reach its content, read it cheaply and confirm the facts\. I assume corroboration elsewhere helps too\. This guide does not measure either\./],
  ["/blog/what-a-publisher-owes-someone-elses-agent.md", /check a result against a schema only if you publish one/, /against the publisher's schema only if you publish one/],
  ["/blog/everyone-has-the-same-models.md", /Its listing gives/, /When I read it, its listing gave/],
  ["/blog/four-more-outside-reads-of-my-tla-plus-models.md", /the model is an upper bound on what the code may do\. When/, /the model is meant to be an upper bound on what the code may do\. I did not prove that for each tool/],
  ["/blog/llms-txt-files-changed-in-four-days.md", /no one-line (blockquote )?summary/, /That leaves 14 of the 400 hosts that this post does not account for/],
  ["/llms-txt-validator.md", /matches the web tool's JSON in target, summary and checks\. Errors differ/, /except for www\.turva\.dev/],
  ["/samples/audit-report.md", /delivered with the report/, /When turva\.dev does the fixes, it delivers the acceptance script from F1/],
];
for (const [path, gone, there] of WORDING) {
  test(`K17: ${path} no longer says ${gone.source.slice(0, 40)} and says the corrected form`, async () => {
    const md = await text(path);
    // The Corrected note of a post may quote the old words; the check reads the text outside such notes.
    const body = md.split("\n").filter((l) => !/^(Corrected|Updated) 20/.test(l)).join("\n");
    assert.doesNotMatch(body, gone);
    assert.match(md, there);
  });
}

test("K17: the hosted validator check text says short summary", () => {
  const src = readFileSync(new URL("../src/worker.ts", import.meta.url), "utf8");
  assert.ok(src.includes('"recommended by the format (> short summary), not required"'));
  assert.ok(!src.includes("(> one-line summary)"));
});

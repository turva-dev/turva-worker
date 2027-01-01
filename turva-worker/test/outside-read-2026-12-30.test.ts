import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "../src/worker.ts";
import { visibleText } from "../test-support/html-text.ts";

// The outside read of 2026-12-30, K1: the sentence of the legal page that deletes client material within thirty days named the law as the
// only exception, while other sections of the same page describe copies that stay longer. The sentence after it says where they are.
const SENTENCE = "Some copies can outlast that, as described below for backups and in the sections AI tools and Where the work runs.";
const text = async (path: string, accept: string) => (await worker.fetch(new Request("https://turva.dev" + path, { headers: { accept } }), {})).text();

test("K1: every home of the thirty-day deletion sentence on the legal page is followed by the sentence on the copies that outlast it", async () => {
  for (const t of [await text("/legal.md", "text/markdown"), visibleText(await text("/legal", "text/html")), await text("/llms-full.txt", "text/plain")]) {
    assert.ok(t.includes("it is deleted from them within thirty days of the engagement closing. " + SENTENCE + " The engagement closes on the day"), t.slice(0, 60));
  }
});

test("K1: each place that the sentence names describes a copy that stays longer", async () => {
  const md = await text("/legal.md", "text/markdown");
  const section = (name: string) => {
    const at = md.indexOf("\n### " + name + "\n");
    assert.ok(at > md.indexOf(SENTENCE) || name === "Client material", name + " comes after the sentence");
    return md.slice(at, md.indexOf("\n### ", at + 5));
  };
  assert.match(section("Client material").split(SENTENCE)[1]!, /has left every backup within 16 weeks of its deletion/);
  assert.match(section("AI tools"), /are kept for up to two years/);
  assert.match(section("Where the work runs"), /which can be more than thirty days after the earlier one closed/);
});

// The second outside read of 2026-12-30 (Tek-1120). K2: both sections that delete an old repository say how long it can be restored. K3: the
// two resource catalogs differ in representativeQueries alone, so neither the guide nor the OpenAPI text names another difference.
test("K2: each section of the legal page that deletes the old repository says that it can be restored for 90 days", async () => {
  for (const t of [await text("/legal.md", "text/markdown"), visibleText(await text("/legal", "text/html"))]) {
    assert.equal(t.split("A deleted repository can be restored for 90 days.").length - 1, 2);
    assert.ok(t.includes("from turva.dev's backups within 16 weeks after that. A deleted repository can be restored for 90 days."));
    // 2027-01-01 (Tek-1059): the server-log section says that the old private repository is deleted, so the Privacy date moved again.
    assert.ok(t.includes("On 1 January 2027 turva.dev moved to a repository without those addresses and deleted the old one. A deleted repository can be restored for 90 days."));
    assert.match(t, /Privacy last updated:(?:\*\*)? 2027-01-01/, "the changed paragraph moved the Privacy date");
  }
});

// The outside read of 2026-12-31 (Tek-1122). K2: the outreach section names the sessions of the Claude app as a place of the contact's
// details, so it says how long Anthropic keeps them. The exceptions stand in the same paragraph, or 30 days would read as a limit without any.
test("the legal page says how long Anthropic keeps the sessions of the outreach, with the exceptions in the same paragraph", async () => {
  const md = await text("/legal.md", "text/markdown");
  const paragraphs = md.slice(md.indexOf("\n### Outreach records\n"), md.indexOf("\n### AI tools\n")).split("\n\n");
  const at = paragraphs.findIndex((p) => p.includes("Model training is turned off in the account used for this"));
  const kept = paragraphs[at + 1]!;
  assert.match(kept, /^Within the Claude app, turva\.dev does this work in Claude Code\. For an account with model training turned off, /);
  for (const part of ["(https://code.claude.com/docs/en/data-usage)", "a retention period of 30 days", "(https://privacy.claude.com/en/articles/10023548-how-long-do-you-store-my-data)",
    "a deleted conversation leaves Anthropic's back-end storage systems within 30 days",
    "If Anthropic's systems flag a chat or session as violating its Usage Policy, inputs and outputs are kept for up to two years, and their trust and safety classification scores for up to seven years.", "Feedback sent to Anthropic is kept for five years", "de-identified data can be kept longer", "as required by law, to resolve disputes or as necessary to combat violations"]) assert.ok(kept.includes(part), part);
});

// K1: both manifests list the x402 rail, and no route of the site settles a payment.
test("the AP2 and MPP manifests list the same rails and both say that no machine can pay here", async () => {
  const read = async (path: string) => JSON.parse(await text(path, "application/json"));
  const ap2 = await read("/.well-known/ap2"), mpp = (await read("/.well-known/mpp")).payment_discovery;
  assert.deepEqual(ap2.supported_rails, mpp.supported_rails);
  assert.deepEqual([ap2.machine_payable, mpp.machine_payable], [false, false]);
});

test("K3: ard.json and ai-catalog.json differ in representativeQueries alone, and the texts about them say so", async () => {
  const catalog = async (path: string) => JSON.parse(await text(path, "application/json"));
  const ard = await catalog("/.well-known/ard.json"), ai = await catalog("/.well-known/ai-catalog.json");
  assert.ok(ard.entries.length > 0 && ard.entries.every((e: any) => e.representativeQueries.length > 0));
  assert.ok(ai.entries.every((e: any) => !("representativeQueries" in e)));
  for (const e of ard.entries) delete e.representativeQueries;
  assert.deepEqual(ard, ai);
  const spec = await catalog("/openapi.json");
  assert.equal(spec.paths["/.well-known/ard.json"].get.responses["200"].description, "Agentic Resource Discovery manifest with the same four resources as ai-catalog.json, plus representativeQueries on each entry");
  assert.equal(ard.entries.length, 4);
  const guide = await text("/guides/agentic-resource-discovery.md", "text/markdown");
  assert.ok(guide.includes("turva.dev indexes the same four resources at both paths, and at both the MCP entry has the MCP Server Card media type."));
  assert.ok(guide.includes("Only ard.json carries representativeQueries for each entry."));
});

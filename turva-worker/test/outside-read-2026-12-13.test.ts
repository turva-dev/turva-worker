import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "../src/worker.ts";
import { validatorEnv } from "../test-support/validator-env.ts";
import { visibleText } from "../test-support/html-text.ts";

// Fixes from the ChatGPT deep read of 2026-12-13, wave 1 (items K1 to K8 and K10 of the fix plan). Each test reads the
// served output of every home of the claim (the Markdown twin, the HTML text, the JSON-LD or the machine surface) and
// each one fails on the text or the helper of site 3.292.0. K9 is a code comment and has no test.

const env = { ...validatorEnv(), PARITY_LIMITER: { limit: async () => ({ success: true }) } };
const call = (path: string, init: RequestInit = {}): Promise<Response> =>
  worker.fetch(new Request("https://turva.dev" + path, init), env as never, {} as never);
const twin = async (path: string): Promise<string> => (await call(path + ".md")).text();
const flat = (s: string) => s.replace(/\s+/g, " ");
const html = async (path: string): Promise<string> => (await call(path)).text();

// The twin flattened and the visible text of the HTML page, so that one assertion reads both renderings.
async function both(path: string): Promise<string[]> {
  return [flat(await twin(path)), visibleText(await html(path))];
}

// ---- K1: the gaps guide limits "automatic discovery" to the two signals it has just named ----

test("K1: the gaps guide says the site loses automatic discovery through those two signals, not the API itself", async () => {
  for (const t of await both("/guides/agent-readiness-gaps")) {
    // 3.292.0 said "what the site loses is automatic discovery rather than the API itself", with no bound on which discovery.
    assert.doesNotMatch(t, /loses is automatic discovery rather than/);
    const sentence = t.split(/(?<=\.) /).find((s) => s.includes("automatic discovery"));
    assert.ok(sentence, "a sentence that names automatic discovery");
    assert.match(sentence!, /the site loses automatic discovery through those two signals, not the API itself\.$/);
  }
});

// ---- K2: "after" is tied to the re-scan day the buyer chooses ----

const AUDIT_FAQ = "The scanner reads scored checks before the fixes and again on the re-scan day you choose. A direct test verifies manual-review fixes.";
const CHOOSING = "An independent scanner reads the site before the fixes, and again on the re-scan day you choose.";

function jsonLd(page: string): string[] {
  const out: string[] = [];
  for (const m of page.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)) out.push(m[1]);
  return out;
}

test("K2: the audit guide FAQ answer and the choosing guide Deliverables paragraph tie the after-reading to the day the buyer chooses", async () => {
  for (const t of await both("/guides/agent-readiness-audit")) {
    assert.ok(t.includes(AUDIT_FAQ), "the FAQ answer in the guide text");
    assert.doesNotMatch(t, /verifies scored checks before and after/);
  }
  for (const t of await both("/guides/choosing-an-agent-readiness-audit")) {
    assert.ok(t.includes(CHOOSING), "the Deliverables sentence");
    assert.doesNotMatch(t, /reads the site before and after/);
  }
  // The FAQ JSON-LD is derived from the same answer and must carry it as plain text.
  const blocks = jsonLd(await html("/guides/agent-readiness-audit")).filter((b) => b.includes("again on the re-scan day you choose"));
  assert.equal(blocks.length, 1, "one JSON-LD block carries the answer");
  const doc = JSON.parse(blocks[0]);
  const answers: string[] = (doc.mainEntity || []).map((q: any) => q.acceptedAnswer.text);
  assert.ok(answers.some((a) => a.includes(AUDIT_FAQ)), "the FAQPage answer");
});

test("K2: every paragraph of the two guides that says before and after names the re-scan the buyer chooses or its lapse", async () => {
  for (const path of ["/guides/agent-readiness-audit", "/guides/choosing-an-agent-readiness-audit"]) {
    for (const para of (await twin(path)).split(/\n\s*\n/)) {
      if (!/before and after/i.test(para)) continue;
      assert.match(flat(para), /re-?scan[^.]*(choose|chosen)|lapses/i, path + ": " + flat(para).slice(0, 80));
    }
  }
});

// ---- K3: the audit guide uses the tool-description wording of the audit service page ----

test("K3: the audit guide and the audit service page say a tool description tells the model no more than what the tool does and when to use it", async () => {
  const phrase = "more than what the tool does and when to use it";
  const [guideTwin, guideHtml] = await both("/guides/agent-readiness-audit");
  const [pageTwin, pageHtml] = await both("/agent-readiness-audit");
  for (const t of [guideTwin, guideHtml, pageTwin, pageHtml]) assert.ok(t.includes(phrase), t.slice(0, 40));
  // The guide's old sentence stopped at "what the tool does", which made "when to use it" a quoted finding.
  assert.doesNotMatch(guideTwin, /more than what the tool does\./);
});

// ---- K4: the sample report's acceptance-test delivery follows the services page deadline paragraph ----

test("K4: the sample report delivers the acceptance-test output with the changes and ties the retest report to a chosen re-scan day", async () => {
  const services = flat(await twin("/services"));
  assert.ok(services.includes("At the deadline, I deliver the changes with test results"), "the premise: the services deadline paragraph");
  for (const t of await both("/samples/audit-report")) {
    assert.ok(t.includes("In this invented example, when turva.dev does the fixes, the acceptance tests of F1 to F7 and F9 are run on the day it declares the work done, and their output is delivered with the changes. When a re-scan day is chosen, the retest report repeats it."));
    assert.doesNotMatch(t, /their output is delivered with the retest report/);
  }
});

// ---- K5: the ACP error message does not ask for an id the endpoint does not require ----

test("K5: a non-object entry in items answers invalid_item with a message that does not demand an id, and an entry without id is accepted", async () => {
  const post = (body: string) => call("/api/acp/checkout_sessions", { method: "POST", headers: { "content-type": "application/json" }, body });
  const bad = await post('{"items":[1]}');
  assert.equal(bad.status, 400);
  const j: any = await bad.json();
  assert.equal(j.code, "invalid_item");
  assert.doesNotMatch(j.message, /with an id/);
  assert.equal(j.message, "Each entry in items must be an object. Omit id to use the default service.");
  // The first run of this path: an item object with no id keeps the default service.
  const ok = await post('{"items":[{}]}');
  assert.equal(ok.status, 201);
});

// ---- K6: both machine homes of the access sentence point to the add-on's own conditions ----

test("K6: llms.txt and auth.md keep the task-by-task access sentence and point to the add-on's own access conditions", async () => {
  const sentence = "Correction add-ons and implementation need delegated access agreed in writing in advance: deployment access or DNS access when a fix requires it. The €499 correction add-on lists its own access conditions in its service description.";
  for (const path of ["/llms.txt", "/auth.md"]) {
    const t = flat(await (await call(path)).text());
    assert.ok(t.includes(sentence), path);
  }
});

// ---- K7: the validator page names the redirect Location among the same responses ----

test("K7: the validator page lists each redirect's Location among the same responses and keeps the status and the head", async () => {
  const want = "The same responses means the same llms.txt bytes, status and Content-Type, home page status and Content-Type, HTML head, Link header and each redirect's Location. Each read stops at its limit in both runs or neither.";
  for (const t of await both("/llms-txt-validator")) {
    assert.ok(t.includes(want));
    assert.doesNotMatch(t, /Link header and followed redirect/);
  }
  // The reason: a home page that redirects without a Location and one that redirects to another host give different detail
  // texts in the package, so a run that matches in everything else but this does not have the same responses.
  const body = flat(await twin("/llms-txt-validator"));
  assert.match(body, /For the same responses, a completed validation's --json output matches the web tool's JSON in target, summary and checks/);
});

// ---- K8: the search_content description covers the match that has no markdown twin ----

async function webMcpTool(name: string, llmsTxt: string): Promise<{ description: string; execute: (a: unknown) => Promise<any> }> {
  const page = await html("/");
  const start = page.indexOf("<script>\n(function(){\n try {\n var NL");
  assert.notEqual(start, -1, "the home page carries the WebMCP script");
  const end = page.indexOf("</script>", start);
  const body = page.slice(start + "<script>".length, end);
  let tools: Array<{ name: string; description: string; execute: (a: unknown) => Promise<any> }> = [];
  const nav = { modelContext: { provideContext: (c: { tools: typeof tools }) => { tools = c.tools; } } };
  const fakeFetch = async () => new Response(llmsTxt, { status: 200, headers: { "content-type": "text/plain; charset=utf-8" } });
  new Function("navigator", "document", "location", "fetch", body)(nav, undefined, undefined, fakeFetch);
  const tool = tools.find((t) => t.name === name);
  assert.ok(tool, "tool " + name + " is registered");
  return tool!;
}

test("K8: search_content says a match with no markdown twin carries the same URL in both fields, and the served index returns exactly that for the site search", async () => {
  const llms = await (await call("/llms.txt")).text();
  const tool = await webMcpTool("search_content", llms);
  assert.ok(
    tool.description.includes("A match with no markdown twin, such as the site search itself, carries the same URL in both fields."),
    tool.description
  );
  const site = await tool.execute({ query: "site search" });
  const hit = site.results.find((r: any) => r.title === "Site search");
  assert.ok(hit, "the site search line of llms.txt is a match");
  assert.equal(hit.url, hit.markdownUrl, "no twin: the same URL in both fields");
  const services = await tool.execute({ query: "services" });
  const page = services.results.find((r: any) => r.title === "Services");
  assert.ok(page, "a page with a twin");
  assert.notEqual(page.url, page.markdownUrl, "a page with a twin keeps two different fields");
});

// ---- K10: the test helper reads a closing tag name to its end, as it does for the opening tag ----

test("K10: visibleText does not end a script block at a closing tag whose name only starts with script", () => {
  const out = visibleText('<p>a</p><script>var s = "</scripted>"; hidden();</script><p>b</p>').trim();
  assert.equal(out, "a b");
  assert.doesNotMatch(out, /hidden/);
  // The real end tags still close the block, with a space, capitals or a newline before the bracket.
  assert.equal(visibleText("a<script>x</script >b<STYLE>y</STYLE\n>c").trim(), "a b c");
  assert.equal(visibleText("a<style>x</styled>y</style>b").trim(), "a b");
});

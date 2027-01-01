import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import worker from "../src/worker.ts";

// The ChatGPT outside read of 2026-12-07 (site 3.286.0), items SK1 to SK14 of its fix plan. Each test fails on
// the text of 3.286.0 and passes after the fix.

const env = { PARITY_LIMITER: { limit: async () => ({ success: true }) } };
const get = (path: string, init: RequestInit = {}): Promise<Response> =>
  worker.fetch(new Request("https://turva.dev" + path, init), env, {});
const text = async (path: string) => (await get(path)).text();
const src = readFileSync(new URL("../src/worker.ts", import.meta.url), "utf8");

test("SK1: no worker surface offers the reason to leave a gap open in place of a fix", () => {
  // Tek-317 promises a fix instruction for every finding; a justified open gap gets its reason as well.
  assert.ok(!src.includes("or the reason the gap is left open"));
  assert.ok(!src.includes("reason for any gap"));
});

test("SK1: the five guide sentences give a fix and the reason only where leaving the gap open is justified", async () => {
  for (const path of ["/guides/agent-readiness-audit.md", "/guides/measurement-led-agent-readiness.md", "/guides/agent-readiness-gaps.md", "/guides/choosing-an-agent-readiness-audit.md"]) {
    const md = await text(path);
    assert.match(md, /[Ww]here (that|leaving a gap open) is justified/, path);
    // 2026-12-12 (K1): the sentence that names the justified gap also gives a fix, and the reason comes with it, never in place of it.
    const sentences = md.split(/(?<=\.)\s+/).filter((s) => /[Ww]here (that|leaving a gap open) is justified/.test(s));
    assert.ok(sentences.length > 0, path);
    for (const s of sentences) {
      assert.match(s, /\bfix\b/, `${path}: ${s}`);
      assert.doesNotMatch(s, /\b(?:fix instruction|fix), or (?:with )?the reason/, `${path}: ${s}`);
    }
  }
});

test("SK1: sample finding F8 carries a fix and the reason it waits", async () => {
  const md = await text("/samples/audit-report.md");
  const f8 = md.slice(md.indexOf("### F8."), md.indexOf("### F9."));
  assert.doesNotMatch(f8, /What to change\.\*\* No change\./);
  assert.match(f8, /\*\*What to change\.\*\* The fix, when the company decides to sell to agents/);
  assert.match(f8, /\*\*Why the gap stays open in this round\.\*\*/);
});

test("SK2: the sample says the script file comes with the fix work and its output with the retest", async () => {
  const md = await text("/samples/audit-report.md");
  const about = md.slice(md.indexOf("## About this sample"));
  assert.doesNotMatch(about, /the whole-catalog script and its output/);
  // 2026-12-09 (K6): the retest script is turva.dev's own copy on every route, so the sentence says that before the delivery clause.
  assert.match(about, /The retest report carries the output of the whole-catalog script, which turva\.dev runs from its own copy on every route, and the script itself is a file delivered with the fix work/);
});

test("SK3: the source total names the parts that are not implementation work", async () => {
  const md = await text("/samples/audit-report.md");
  // 2026-12-08 (SL3): the request to the directory is the implementer's work, so one part is left (outside-read-2026-12-08.test.ts).
  assert.match(md, /D1 decides who makes the implementation work in them\. One part of the source total is not implementation work/);
});

test("SK4 and SK5: the audit guide states the redirect rule and the neutral result", async () => {
  const md = await text("/guides/agent-readiness-audit.md");
  assert.doesNotMatch(md, /without following a redirect to another host/);
  // 2026-12-14 (round 34 K10): the sentence now reads "It follows a redirect only within the same host or between its www and bare forms."
  assert.match(md, /It follows a redirect only within the same host or between its www and bare forms\./);
  assert.match(md, /Each check passes or fails, unless it is marked neutral or cannot be checked\. Only scored checks enter the score\./);
});

test("SK8: the commerce FAQ says the embedded session is loaded from the continue_url", async () => {
  const md = await text("/guides/agentic-commerce-readiness.md");
  // 2026-12-16 (guide source check O1/n174): UCP ECP says a platform MAY load the continue_url, so "may load".
  assert.match(md, /the platform may load the continue_url in an embedded session/);
  assert.doesNotMatch(md, /the buyer can complete the blocking step in the embedded session/);
});

test("SK9: auth.md and the JSON pathways name the same registration and revocation fields", async () => {
  const md = await text("/auth.md");
  assert.match(md, /^- Operator name\.$/m);
  assert.match(md, /^- Operator legal entity\.$/m);
  assert.match(md, /agent identifier and the reason for the request/);
  const reg = JSON.parse(await text("/agent/auth/register"));
  assert.ok(reg.required_fields.includes("operator_name") && reg.required_fields.includes("operator_legal_entity"));
  const rev = JSON.parse(await text("/agent/auth/revoke"));
  assert.deepEqual(rev.required_fields, ["agent_identifier", "reason"]);
});

test("SK11: every business-day note carries the /legal definition, public holidays included", async () => {
  assert.match(await text("/legal.md"), /Monday to Friday, excluding Finnish public holidays/);
  const notes = [...src.matchAll(/"typical_response_time_note": "([^"]*)"/g)].map((m) => m[1]);
  assert.ok(notes.length >= 3, `notes read: ${notes.length}`);
  for (const n of notes) assert.match(n, /excluding Finnish public holidays/);
});

test("SK12: the search limit is stated in UTF-16 code units and the code still counts them", async () => {
  const spec = JSON.parse(await text("/openapi.json"));
  const q = spec.paths["/.well-known/search"].get.parameters.find((p: { name: string }) => p.name === "q");
  assert.match(q.description, /200 UTF-16 code units/);
  const res = await get("/.well-known/search?q=" + encodeURIComponent("\u{1D49C}".repeat(101)));
  assert.equal(res.status, 400);
  assert.match(await res.text(), /longer than 200 UTF-16 code units[\s\S]*at most 200 UTF-16 code units/);
});

test("SK13: /guides says a section can be newer than its guide's check date", async () => {
  assert.match(await text("/guides.md"), /A section added or corrected after that date can be newer than it/);
});

test("N2: the closed token endpoint names an unsupported grant type and keeps invalid_request otherwise", async () => {
  const post = (body: string) => get("/oauth/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body });
  const cc = await post("grant_type=client_credentials");
  assert.equal(cc.status, 400);
  assert.equal(((await cc.json()) as { error: string }).error, "unsupported_grant_type");
  assert.equal(((await (await post("grant_type=authorization_code&code=x")).json()) as { error: string }).error, "invalid_request");
  assert.equal(((await (await post("")).json()) as { error: string }).error, "invalid_request");
  const getRes = await get("/oauth/token");
  assert.equal(getRes.status, 400);
  assert.equal(((await getRes.json()) as { error: string }).error, "invalid_request");
});

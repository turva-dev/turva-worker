import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import worker from "../src/worker.ts";

// The ChatGPT outside read of 2026-12-08 (site 3.287.0), items SL1 to SL12 of its fix plan. The same promise
// in the sample report came back three rounds in a row because each fix changed the quoted sentence and left
// the claim in its other homes. These tests read the structure and every named home of a claim, not one
// wording, and each failed on the text of 3.287.1 before the fix.

const env = { PARITY_LIMITER: { limit: async () => ({ success: true }) } };
const get = (path: string): Promise<Response> => worker.fetch(new Request("https://turva.dev" + path), env, {});
const text = async (path: string) => (await get(path)).text();
const src = readFileSync(new URL("../src/worker.ts", import.meta.url), "utf8");

const sample = () => text("/samples/audit-report.md");

// A finding's section runs from its own ### heading to the next ### heading.
function finding(md: string, n: number): string {
  const start = md.indexOf(`### F${n}.`);
  assert.ok(start >= 0, `F${n} heading`);
  const next = md.indexOf("\n### ", start + 4);
  const end = md.indexOf("\n## ", start + 4);
  const stop = [next, end].filter((i) => i > 0).sort((a, b) => a - b)[0] ?? md.length;
  return md.slice(start, stop);
}

// A labelled block runs from its bold label to the next paragraph that opens with a bold label.
function block(section: string, label: string): string {
  const start = section.indexOf(`**${label}**`);
  if (start < 0) return "";
  const rest = section.slice(start + label.length + 4);
  const next = rest.search(/\n\n\*\*[^*]+\*\*/);
  return next < 0 ? rest : rest.slice(0, next);
}

function scanRows(md: string): { check: string; reading: string; fix: string }[] {
  const sec = md.slice(md.indexOf("## Technical scan results"), md.indexOf("## Findings from the manual review"));
  return sec
    .split("\n")
    .filter((l) => l.startsWith("| ") && !l.startsWith("| Category") && !l.startsWith("| ---"))
    .map((l) => l.split("|").map((c) => c.trim()))
    .map((c) => ({ check: c[2], reading: c[3], fix: c[5] }));
}

test("SL1 (a): every FAIL row points at a finding whose fix names that check", async () => {
  const md = await sample();
  const rows = scanRows(md).filter((r) => r.reading === "FAIL");
  // 2026-12-31 (Tek-1129): robotsTxtAiRules reads PASS on the wildcard group, so one FAIL row less.
  assert.equal(rows.length, 18, "FAIL rows read");
  for (const r of rows) {
    const refs = [...r.fix.matchAll(/\bF(\d)\b/g)].map((m) => Number(m[1]));
    assert.ok(refs.length > 0, `${r.check}: the Fix cell names a finding`);
    const named = refs.some((n) => {
      const f = finding(md, n);
      const change = block(f, "What to change.");
      const effect = block(f, "Category and scanner effect.");
      return change.length > 0 && !/^\s*(None|No change)\b/.test(change) && (change.includes(r.check) || effect.includes(r.check));
    });
    assert.ok(named, `${r.check}: ${r.fix}`);
  }
});

test("SL1: the eight waiting checks get their fix in F6 and the reason in its own paragraph", async () => {
  const md = await sample();
  const f6 = finding(md, 6);
  const change = block(f6, "What to change.");
  for (const c of ["oauthDiscovery", "oauthProtectedResource", "authMd", "mcpServerCard", "a2aAgentCard", "agentSkills", "webMcp", "ard"]) {
    assert.ok(change.includes(c), `F6 What to change names ${c}`);
  }
  assert.ok(block(f6, "Why the gap stays open in this round.").length > 0, "F6 says why the eight wait");
  for (const r of scanRows(md)) assert.ok(!/^Waits, see F6$/.test(r.fix), `${r.check}: bare "Waits, see F6"`);
});

test("SL1 (b): the sample and the audit pages promise a fix and never a reason in its place", async () => {
  for (const path of ["/samples/audit-report.md", "/guides/agent-readiness-audit.md", "/agent-readiness-audit.md", "/services.md"]) {
    const md = await text(path);
    assert.doesNotMatch(md, /or explains why/, path);
    assert.doesNotMatch(md, /or the reason the gap/, path);
  }
  assert.ok(!src.includes("explains why no change is planned"));
  // 2026-12-12 (K1): the four guides carry the same promise, so the "or" form is refused there too, in the twin and in the source.
  for (const path of ["/guides/agent-readiness-audit.md", "/guides/measurement-led-agent-readiness.md", "/guides/agent-readiness-gaps.md", "/guides/choosing-an-agent-readiness-audit.md"]) {
    assert.doesNotMatch(await text(path), /\b(?:fix instruction|fix), or (?:with )?the reason/, path);
  }
  assert.ok(!src.includes("fix instruction, or the reason"));
  assert.ok(!src.includes("a fix, or with the reason"));
  const md = await sample();
  assert.match(md, /Each failing row links to the finding that gives its fix, and the reason where the gap stays open/);
  assert.match(md, /the report still carries the instruction for every row of the fix list/);
});

test("S6: the five guide sentences, counted per page, each give a fix", async () => {
  const expect: Record<string, number> = {
    "/guides/agent-readiness-audit.md": 2,
    "/guides/measurement-led-agent-readiness.md": 1,
    "/guides/agent-readiness-gaps.md": 1,
    "/guides/choosing-an-agent-readiness-audit.md": 1,
  };
  let total = 0;
  for (const [path, n] of Object.entries(expect)) {
    const md = await text(path);
    const sentences = md.split(/(?<=\.)\s+/).filter((s) => /[Ww]here (that|leaving a gap open) is justified/.test(s));
    assert.equal(sentences.length, n, path);
    // 2026-12-12 (K1): a fix, and the reason with it. The old check only looked for the word "fix", which "fix instruction, or the reason" passed.
    for (const s of sentences) {
      assert.match(s, /\bfix\b/, `${path}: ${s}`);
      assert.match(s, /\bfix(?: instruction)?, (?:and )?with the reason|the reason next to the fix/, `${path}: ${s}`);
      assert.doesNotMatch(s, /, or (?:with )?the reason/, `${path}: ${s}`);
    }
    total += sentences.length;
  }
  assert.equal(total, 5);
});

test("SL2 (c): every line of the sample that names the acceptance script carries the condition or the retest output", async () => {
  const md = await sample();
  const lines = md.split("\n").filter((l) => /\bscript\b/i.test(l) && !/script shell/.test(l));
  const homes = [
    "| 1 | [F1](#f1-product-prices-and-availability-disagree-across-the-page-structured-data-and-api) product data on all three surfaces |",
    "For the acceptance, when turva.dev does the fixes",
    "plus one hour for the whole-catalog acceptance script",
    "**How to check the fix.** A script the company keeps",
    "In every case the retest is the same",
    "When turva.dev does the fixes, it delivers the acceptance script from F1",
    "The retest report carries the output of the whole-catalog script",
  ];
  assert.equal(lines.length, homes.length, "lines naming the script:\n" + lines.join("\n"));
  for (const h of homes) assert.equal(lines.filter((l) => l.includes(h)).length, 1, `home ${h}`);
  for (const l of lines) {
    assert.match(l, /[Ww]hen turva\.dev does the fixes|its output goes into the retest report|retest report carries the output/, l);
  }
  assert.doesNotMatch(md, /script from F1 is run again\b/);
  assert.doesNotMatch(md, /The delivery is accepted when four things hold/);
  assert.match(md, /In this invented example, when turva\.dev does the fixes, the acceptance tests of F1 to F7 and F9 are run/);
});

test("SL3 (d): the directory request is sent by the implementer D1 names, and only the listing is the directory's", async () => {
  const md = await sample();
  assert.doesNotMatch(md, /belongs to the directory/);
  assert.doesNotMatch(md, /turva\.dev sends the request/);
  // Every line that says who sends or asks names D1, including the fixed price route, where D1 names turva.dev.
  const sends = md
    .split("\n")
    .filter((l) => /sends the (F9 )?request|request that asks for|request to an outside party|asks the directory|request sent to the directory|hour includes the request/.test(l));
  assert.equal(sends.length, 7, "lines on who sends the request:\n" + sends.join("\n"));
  for (const l of sends) assert.match(l, /D1/, l);
});

test("SL3 (e): no sentence says every correction without limiting it to implementation work", async () => {
  for (const path of ["/samples/audit-report.md", "/agent-readiness-audit.md", "/services.md"]) {
    assert.doesNotMatch(await text(path), /every correction/, path);
  }
  assert.match(await sample(), /every implementation correction/);
});

test("SL4: the exception products are exempt from the ordinary price agreement, not from their own rules", async () => {
  const md = await sample();
  assert.doesNotMatch(md, /exempt from the price rules F1 writes for them/);
  assert.match(md, /The ten exception products are exempt from the ordinary rule that every row carries the same price on every surface/);
});

test("SL5: the Sitemap line is part of F4 and its source setting is recorded as not verified", async () => {
  const md = await sample();
  const f4 = finding(md, 4);
  assert.match(block(f4, "How to check the fix."), /source setting for it is recorded as not verified/);
  assert.match(block(finding(md, 5), "How to check the fix."), /Sitemap line[^.]*F4/);
  const robots = scanRows(md).find((r) => r.check === "robotsTxt");
  assert.match(robots!.fix, /F4/);
});

test("SL6: D4 names F4, and the company's inputs list the template URLs and the address", async () => {
  const md = await sample();
  const d4 = md.split("\n").find((l) => l.startsWith("| D4."))!;
  assert.match(d4, /F4/);
  const first = md.slice(md.indexOf("### What the company has in place first"), md.indexOf("### Why the source rows are on the list"));
  assert.match(first, /two template pages/);
  assert.match(first, /current address/);
});

test("SL7: F8's false claim is a checkout that does not answer or claims an unsupported purchase", async () => {
  const f8 = finding(await sample(), 8);
  assert.doesNotMatch(f8, /a checkout an agent cannot complete is a false claim/);
  assert.match(f8, /does not answer, or that claims a purchase the site does not support/);
  assert.match(f8, /not_ready_for_payment/);
});

test("SL8: the removal of an edge correction is not promised as a delivery step", async () => {
  assert.doesNotMatch(await sample(), /the edge correction for that row is removed and the acceptance run repeated/);
});

test("SL9: the 109 are the priced simple products", async () => {
  const md = await sample();
  assert.match(md, /109 priced simple products/);
  assert.doesNotMatch(md, /, 109 simple products/);
});

test("SL10: the sample dates its scoring", async () => {
  const md = await sample();
  const sec = md.slice(md.indexOf("Category totals:"), md.indexOf("After F2, F3, F5 and F6"));
  assert.match(sec, /2026-09-03/);
  assert.match(sec, /a2aAgentCard, ap2, oauthDiscovery, oauthProtectedResource and authMd checks/);
  assert.match(sec, /no longer/);
});

test("SL11: no short statement of the add-on stops at 'sold only with the audit.' and leaves out the purchase window", async () => {
  for (const path of ["/.md", "/services.md", "/guides/choosing-an-agent-readiness-audit.md"]) {
    const md = await text(path === "/.md" ? "/index.md" : path);
    assert.doesNotMatch(md, /sold only with the audit\./, path);
  }
  assert.doesNotMatch(src, /add-on sold only with the audit\./);
  assert.doesNotMatch(src, /at a fixed price, sold only with the audit\./);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import worker from "../src/worker.ts";

// Wave 1 of the fix plan for the ChatGPT outside read of 2026-12-08 evening (items K1, K2, K3, K5 and K14). Each test reads the
// served text or the source and fails on the text of site 3.287.5.

const env = { PARITY_LIMITER: { limit: async () => ({ success: true }) } };
const get = (path: string, init?: RequestInit): Promise<Response> => worker.fetch(new Request("https://turva.dev" + path, init), env, {});
const text = async (path: string) => (await get(path)).text();
const src = readFileSync(new URL("../src/worker.ts", import.meta.url), "utf8");
// 2026-12-14 (round 34 P1): the window lost its serial comma, "with the audit or its report, or after the report".
const WINDOW = "Bought together with the audit or its report, or after the report and before implementation starts.";

test("K1: every FAIL cell of the sample scanner table links to a finding anchor that the page renders", async () => {
  const md = await text("/samples/audit-report.md");
  const sec = md.slice(md.indexOf("## Technical scan results"), md.indexOf("## Findings from the manual review"));
  const fails = sec.split("\n").filter((l) => l.startsWith("| ") && l.split(" | ")[2] === "FAIL");
  assert.equal(fails.length, 18, "FAIL rows"); // 2026-12-31 (Tek-1129): robotsTxtAiRules reads PASS
  const html = await text("/samples/audit-report");
  for (const row of fails) {
    const fix = row.split(" | ")[4];
    // 2026-12-12 (K7): the link carries the finding's heading slug (#f3-publish-llms-txt-...), which the Markdown twin has as a heading, and the HTML renders it as an id.
    const targets = [...fix.matchAll(/\[F(\d)\]\(#(f(\d)-[a-z0-9-]+)\)/g)];
    assert.ok(targets.length > 0, `a link to a #f anchor in: ${fix}`);
    for (const t of targets) {
      assert.equal(t[1], t[3], `the link text and the anchor agree in: ${fix}`);
      assert.ok(html.includes(`id="${t[2]}"`), `the page renders the anchor #${t[2]}`);
      assert.ok(md.includes(`### F${t[3]}.`), `the twin has the finding heading F${t[3]}`);
    }
    assert.ok(!/\bF\d\b/.test(fix.replace(/\[F\d\]\(#f\d-[a-z0-9-]+\)/g, "")), `no bare finding reference left in: ${fix}`);
  }
});

test("K2: the sample's F3 keeps the two home page links apart from the structure result", async () => {
  const md = await text("/samples/audit-report.md");
  // 2026-12-27 (round 38 K11): the hosted validator gives both home page link checks a pass, so the sample no longer calls them information.
  assert.match(md, /reads the file's structure as valid and, separately, reads both home page link checks as pass/);
  assert.ok(!md.includes("a reading of the file's own shape and of the two home page links"));
});

test("K3: the selection guide states the re-scan window from the report, as the sample and /services do", async () => {
  const md = await text("/guides/choosing-an-agent-readiness-audit.md");
  const line = md.split("\n").find((l) => /one re-scan/i.test(l));
  assert.ok(line, "the guide has a re-scan sentence");
  assert.match(line!, /one re-scan within 30 days of the report, or within 30 days of the delivered corrections when the correction add-on is bought/);
  assert.ok(!/re-scan after the fixes/.test(md), "the re-scan is not tied to fixes that may not be made");
  for (const p of ["/samples/audit-report.md", "/services.md"]) {
    assert.match(await text(p), /within 30 days of the report/, p);
  }
});

test("K5: every machine-readable add-on object carries the purchase window, in facts.json first", async () => {
  const facts = JSON.parse(readFileSync(new URL("../../tools/facts.json", import.meta.url), "utf8"));
  assert.equal(facts.bundledImplementation.length, 1);
  assert.equal(facts.bundledImplementation[0].purchaseWindow, WINDOW);
  // The MCP server card.
  const card = JSON.parse(await text("/.well-known/mcp/server-card.json"));
  const cardAddOns = card.pricing?.bundledImplementation ?? card.bundledImplementation ?? Object.values(card).map((v: any) => v?.bundledImplementation).find(Boolean);
  assert.equal(cardAddOns.length, 1);
  for (const o of cardAddOns) assert.equal(o.purchaseWindow, WINDOW, "server card");
  // HOME_JSON, served to a client that asks for JSON.
  const home = JSON.parse(await (await get("/", { headers: { accept: "application/json" } })).text());
  assert.equal(home.bundledImplementation.length, 1);
  for (const o of home.bundledImplementation) assert.equal(o.purchaseWindow, WINDOW, "HOME_JSON");
  // WebMCP get_services: one object serves both the result and the error branch.
  const a = src.indexOf("name: 'get_services'");
  const region = src.slice(a, src.indexOf("name: 'get_company'", a));
  const bundled = region.match(/var bundled = \[([^\]]*)\];/);
  assert.ok(bundled, "WebMCP bundled object");
  assert.ok(bundled![1].includes(`purchaseWindow: '${WINDOW}'`), "WebMCP get_services object");
  assert.equal([...region.matchAll(/bundledImplementation: bundled\b/g)].length, 2, "result and error branch both return the object");
});

test("K5: the three descriptions name the fixed 499 euro correction add-on sold only with the audit", async () => {
  // 2026-12-14 (round 34 P2): the add-on has one name on every surface, correction add-on.
  const phrase = "the fixed €499 correction add-on sold only with the audit";
  const card = await text("/.well-known/mcp/server-card.json");
  assert.ok(card.includes(phrase), "server card descriptions");
  const hits = src.split(phrase).length - 1;
  // 2026-12-27 (audit round 38, P3): the card's get_services text left with its tool list, so the phrase stands in three places.
  assert.equal(hits, 3, `card description, A2A skill, WebMCP tool (saw ${hits})`);
  const a = src.indexOf("name: 'get_services'");
  assert.ok(src.slice(a, src.indexOf("name: 'get_company'", a)).includes(phrase), "WebMCP get_services description");
});

test("K14: the x402 guide body names the copy as last read and no stale sources-checked date", async () => {
  const md = await text("/guides/x402-agent-payments.md");
  // Audit round 33 K1 (2026-12-09): paymentauth.org reissued the copy at the same address, now
  // dated 8 December 2026 with expiry 11 June 2027, and the guide follows the copy.
  // 2026-12-16: the guide's sources were checked again that day, so the sentence comparing the copy
  // with the old sources-checked date 2026-12-02 was removed.
  // 2026-12-29: the copy now shows 29 December 2026 with expiry 2 July 2027, so the guide names that read.
  assert.match(md, /named the same revision with 29 December 2026 and 2 July 2027 when read on 29 December 2026\./);
  assert.doesNotMatch(md, /later than the sources-checked date/);
  assert.ok(md.includes('"Payment" HTTP Authentication Scheme'), "the section is the Payment scheme section");
  assert.ok(!md.includes("—") && !md.includes("–"), "no dash characters");
});

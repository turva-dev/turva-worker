import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import worker from "../src/worker.ts";
import { validatorEnv } from "../test-support/validator-env.ts";
import { visibleText } from "../test-support/html-text.ts";

// Fixes from the ChatGPT deep read of 2026-12-13, the two items Erik decided on 2026-12-13 (Tek-1001 P1 and P4):
// K11, the ACP checkout description of the audit carries the lapse sentence of the included re-scan, and K12, the
// closing condition of an engagement on /legal counts the audit's re-scan with the retest. Both tests fail on the
// text of site 3.292.0.

const env = { ...validatorEnv(), PARITY_LIMITER: { limit: async () => ({ success: true }) } };
const call = (path: string, init: RequestInit = {}): Promise<Response> =>
  worker.fetch(new Request("https://turva.dev" + path, init), env as never, {} as never);
const flat = (s: string) => s.replace(/\s+/g, " ");

const LAPSE = "You choose the day, and if you choose no day, the re-scan lapses.";
const WINDOW = "within 30 days of the delivered corrections when the correction add-on is bought. " + LAPSE;

function jsonLdStrings(page: string): string[] {
  const out: string[] = [];
  const walk = (v: unknown): void => {
    if (typeof v === "string") out.push(v);
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === "object") Object.values(v as Record<string, unknown>).forEach(walk);
  };
  for (const m of page.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)) walk(JSON.parse(m[1]!));
  return out;
}

// ---- K11: every full statement of the 30 day window is followed by the lapse sentence ----

test("K11: the ACP checkout session describes the audit with the 30 day window and the lapse sentence", async () => {
  const res = await call("/api/acp/checkout_sessions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: '{"items":[{"id":"audit"}]}',
  });
  assert.equal(res.status, 201);
  const body = flat(await res.text());
  // 3.292.0 ended the description at "when the correction add-on is bought." with no word on the lapse.
  assert.ok(body.includes("Includes one re-scan within 30 days of the report, or " + WINDOW), "the session carries the window and the lapse");
});

test("K11: the JSON-LD descriptions and the /services list that state the window state the lapse right after it", async () => {
  let ldHits = 0;
  for (const path of ["/", "/services", "/agent-readiness-audit"]) {
    const page = await (await call(path)).text();
    for (const s of jsonLdStrings(page)) {
      // A JSON-LD string that gives the whole window must not stop before the lapse sentence.
      if (!s.includes("or within 30 days of the delivered corrections when the correction add-on is bought.")) continue;
      ldHits += 1;
      assert.ok(flat(s).includes(WINDOW), path + ": a JSON-LD description states the window without the lapse");
    }
  }
  assert.ok(ldHits >= 2, "at least two JSON-LD descriptions state the window, found " + ldHits);
  const services = flat(await (await call("/services.md")).text());
  assert.ok(services.includes("One re-scan within 30 days of the report, or " + WINDOW));
  assert.ok(visibleText(await (await call("/services")).text()).includes(LAPSE));
});

// ---- K12: the engagement closes with the re-scan or retest, and the mirror and the date moved with it ----

const CLOSING =
  "The engagement closes on the day the last deliverable, any re-scan or retest included, is delivered. When no re-scan or retest is requested, or a requested one lapses or is not carried out, it closes 90 days after the last deliverable was delivered.";

test("K12: /legal closes the engagement on the delivery of any re-scan or retest, in the twin and in the HTML", async () => {
  const md = flat(await (await call("/legal.md")).text());
  const text = visibleText(await (await call("/legal")).text());
  for (const t of [md, text]) {
    assert.ok(t.includes(CLOSING));
    // 3.292.0 named only the retest, which left open whether the audit's re-scan closes the engagement.
    assert.ok(!t.includes("any retest included"));
    assert.ok(!t.includes("When no retest is requested"));
    assert.ok(t.includes("when the last deliverable arrives on 1 March and no re-scan or retest is requested, the engagement closes on 30 May."));
  }
  // 2026-12-22 (Tek-1058): a later change of the terms moved the date from 2026-12-13.
  assert.ok(md.includes("**Terms last updated:** 2026-12-22"), "the changed term moved the Terms date");
});

const mcpSource = new URL("../../../turva-mcp/src/index.ts", import.meta.url);
const mcpSkip = existsSync(mcpSource) ? false : "turva-mcp is not next to this checkout";

test("K12: the MCP mirror of the terms carries the same closing sentences and the same Terms date", { skip: mcpSkip }, () => {
  const src = readFileSync(mcpSource, "utf8");
  assert.ok(src.includes(CLOSING));
  assert.ok(!src.includes("any retest included"));
  // The example under the closing sentence is mirrored too; the first pass of this fix changed it on /legal only.
  assert.ok(src.includes("when the last deliverable arrives on 1 March and no re-scan or retest is requested, the engagement closes on 30 May."));
  assert.ok(!src.includes("no retest is requested"));
  assert.equal((src.match(/Terms last updated:\*\* 2026-12-22/g) ?? []).length, 2);
});

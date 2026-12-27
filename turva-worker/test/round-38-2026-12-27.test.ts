import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "../src/worker.ts";
import { OPEN } from "../test-support/browser.ts";

// Round 38 (2026-12-27, Tek-1095). Two facts had drifted while every check was green: several pages told where the isitagentready.com
// scanner looks for an MCP server card after its recipe had changed, and the MCP server stated two terms that no page of the site did.
// Every test here fails on 3.318.8.

const markdown = async (path: string): Promise<string> => {
  const r: Response = await worker.fetch(new Request("https://turva.dev" + path, { headers: { accept: "text/markdown" } }), OPEN as never, {} as never);
  assert.equal(r.status, 200, path);
  return r.text();
};

/** The text under a heading, up to the next heading of any level. */
function section(md: string, heading: string): string {
  const at = md.indexOf(`\n${heading}\n`);
  assert.ok(at >= 0, "missing heading: " + heading);
  const next = md.indexOf("\n#", at + heading.length + 1);
  return md.slice(at, next < 0 ? undefined : next);
}

test("K1: a page that names the scanner beside the fixed path of the MCP server card says that the path is an older one", async () => {
  const paths = [...(await markdown("/sitemap.xml")).matchAll(/<loc>https:\/\/turva\.dev([^<]*)<\/loc>/g)].map((m) => m[1] || "/");
  assert.ok(paths.length > 90, `${paths.length} pages`);
  const off: string[] = [];
  let read = 0;
  for (const path of paths) {
    for (const line of (await markdown(path)).split("\n")) {
      // A dated line keeps what the page said, or what the scanner did, on its own day.
      if (/^(Corrected|Updated) \d{4}-\d{2}-\d{2}\./.test(line) || !line.includes("/.well-known/mcp/server-card.json") || !/\bscanner\b/i.test(line)) continue;
      read++;
      if (!/\b(older|legacy)\b/i.test(line)) off.push(`${path}: ${line.slice(0, 200)}`);
    }
  }
  assert.ok(read >= 4, `${read} lines name both`);
  assert.deepEqual(off, []);
});

test("K3: the x402 manifest says that the advisory price is per month, as the services page does", async () => {
  const offer = /Ongoing advisory \((€[\d,]+) \/ \d+ USDC\) per month, minimum three months/.exec(await markdown("/.well-known/x402"));
  assert.ok(offer, "the manifest names the advisory offer per month");
  assert.ok((await markdown("/services")).includes(`(/services#ongoing-advisory). ${offer[1]} per month.`), offer[1]);
});

test("K3: the OpenAPI document and the ACP checkout answer say that the advisory amount they carry is per month", async () => {
  const operation = JSON.parse(await markdown("/openapi.json")).paths["/api/agent/advisory"].post;
  assert.match(operation.summary, /^Ongoing advisory, priced per month with a three-month minimum, /);
  assert.match(operation["x-payment-info"].description, / Amount is the price per month in minor units \(cents\)\.$/);
  const checkout: Response = await worker.fetch(new Request("https://turva.dev/api/acp/checkout_sessions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ items: [{ id: "advisory", quantity: 1 }] }),
  }), OPEN as never, {} as never);
  assert.equal(checkout.status, 201);
  const [line] = (await checkout.json() as { line_items: [{ total: number; description: string }] }).line_items;
  assert.equal(String(line.total), operation["x-payment-info"].amount, "both surfaces carry the same amount");
  assert.match(line.description, / The price is per month, with a minimum of three months, /);
});

test("K12: the AI Catalog and the ARD manifest name the page search among what the MCP server answers with", async () => {
  for (const path of ["/.well-known/ai-catalog.json", "/.well-known/ard.json"]) assert.match(await markdown(path), /a page index, a page search and page markdown/, path);
});

test("P1: the services page and the audit page state what the written scope limits, and the services page states when MCP server design is done", async () => {
  const services = await markdown("/services");
  assert.match(section(services, "## Website and API agent-readiness audit"), /The written scope sets the number of follow-up questions and any page limit\. Work beyond them is quoted at the day rate\./);
  assert.match(await markdown("/agent-readiness-audit"), /Work beyond the follow-up question or page limit in the scope is quoted separately at the \[day rate\]\(\/services#implementation\)\./);
  assert.match(section(services, "### Change plan, deadline and billable day"), /Work beyond the pages and handover questions in the written scope is quoted at the day rate\./);
  assert.match(section(services, "### Server acceptance checks"), /The work is done when the checks named in the written plan pass\./);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "../src/worker.ts";
import { visibleText } from "../test-support/html-text.ts";

// The fourth outside read of 2026-12-31 (site 3.322.7). Each test fails on the text of that version.
const get = async (address: string, accept = "*/*") => worker.fetch(new Request(new URL(address, "https://turva.dev"), { headers: { accept } }), {});
const text = async (address: string, accept?: string) => (await get(address, accept)).text();
const jsonLd = (html: string): unknown[] => [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1]!));

/** Every object in a parsed JSON-LD value, at any depth, for which the predicate holds. */
function objects(value: unknown, wanted: (o: Record<string, unknown>) => boolean): Record<string, unknown>[] {
  if (!value || typeof value !== "object") return [];
  const own = !Array.isArray(value) && wanted(value as Record<string, unknown>) ? [value as Record<string, unknown>] : [];
  return [...own, ...Object.values(value).flatMap((child) => objects(child, wanted))];
}

// K1: discovery cards for an MCP server that already runs belong to the day, so only the building of the server is a separate engagement.
test("the implementation offer leaves out the building of an MCP server, as the services page does", async () => {
  assert.match(await text("/services.md"), /building the MCP server itself/);
  assert.match(await text("/.well-known/agent-skills/services/SKILL.md"), /building the MCP server itself/);
  for (const path of ["/", "/services"]) {
    const offers = objects(jsonLd(await text(path, "text/html")), (o) => o["@type"] === "Offer" && o.name === "Implementation");
    assert.equal(offers.length, 1, path);
    const description = String(offers[0]!.description);
    assert.match(description, /Building the MCP server itself is a separate engagement\./, path);
    assert.doesNotMatch(description, /An MCP server is a separate engagement/, path);
  }
});

// K2: the paragraph gives every condition of the retest, so it also says what happens when no day is chosen.
test("the sample report says in the paragraph on the retest when the retest lapses", async () => {
  const section = (await text("/samples/audit-report.md")).split("\n## After the report\n")[1]!.split("\n## ")[0]!;
  const retest = section.split(/\n\s*\n/).filter((paragraph) => paragraph.includes("on the day the company names"));
  assert.equal(retest.length, 1);
  assert.match(retest[0]!, /If the company names no day, the retest lapses\./);
});

// K3: one time for the removal of a restore point that an overlapping engagement keeps longer: within thirty days, as for any other.
test("/legal and /services give the same time for the removal of an overlapping engagement's restore point", async () => {
  const faq = jsonLd(await text("/services", "text/html")).flatMap((block) => objects(block, (o) => o["@type"] === "Question" && o.name === "Which copies can outlast the thirty days?"));
  assert.equal(faq.length, 1, "the JSON-LD of /services holds the answer once");
  const places: [string, string][] = [["the JSON-LD of /services", JSON.stringify(faq[0])]];
  for (const path of ["/services", "/legal"]) places.push([path + ".md", await text(path + ".md")], [path, visibleText(await text(path, "text/html"))]);
  for (const [place, body] of places) {
    assert.match(body, /That copy is removed within thirty days of the later engagement closing/, place);
    assert.doesNotMatch(body, /when the later engagement closes|until that engagement closes/, place);
  }
});

// K4: /auth.md refers to the service descriptions, and a reader of that document alone needs their address.
test("/auth.md gives the address of the services page, and the address answers", async () => {
  const address = (await text("/auth.md")).match(/^- Services: (https:\/\/turva\.dev\/\S+)$/m)?.[1];
  assert.ok(address, "no line for the services page");
  assert.match(address, /^https:\/\/turva\.dev\/services(\.md)?$/);
  const answer = await get(address);
  assert.equal(answer.status, 200);
  assert.match(await answer.text(), /correction add-on/i);
});

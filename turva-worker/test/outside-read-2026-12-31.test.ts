import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "../src/worker.ts";
import { visibleText } from "../test-support/html-text.ts";

// The third outside read of 2026-12-31 (site 3.322.6). Each test fails on the text of that version.
const get = async (address: string, accept = "*/*") => worker.fetch(new Request(new URL(address, "https://turva.dev"), { headers: { accept } }), {});
const text = async (address: string, accept?: string) => (await get(address, accept)).text();

// K1: the manifest named /services as the ACP documentation, and that page says nothing about ACP. The address is read from the answer and
// followed, so any document of this site that names the checkout route under api_base_url passes.
test("the documentation that the ACP manifest names has the checkout route of the ACP API", async () => {
  for (const path of ["/.well-known/acp", "/.well-known/acp.json", "/.well-known/acp/config.json", "/.well-known/acp/manifest.json"]) {
    const manifest = JSON.parse(await text(path));
    const documentation = new URL(manifest.protocol.documentation_url);
    assert.equal(documentation.origin, "https://turva.dev", path);
    const answer = await get(documentation.href);
    assert.equal(answer.status, 200, documentation.href);
    const body = await answer.text();
    const route = new URL(manifest.api_base_url).pathname + "/checkout_sessions";
    assert.ok(body.includes(route), documentation.href + " does not name " + route);
  }
});

// K2: /auth.md stands on its own, so a reader of its price has no other place in the document that says what the price leaves out.
test("/auth.md says that prices exclude VAT if it gives a price in euros", async () => {
  const auth = await text("/auth.md");
  const amounts = auth.match(/(?:€|\bEUR)\s?\d[\d.,]*|\d[\d.,]*\s?(?:€|EUR\b|euros?\b)/g) ?? [];
  assert.ok(amounts.length === 0 || auth.includes("All prices exclude VAT."), "/auth.md gives " + amounts.join(", ") + " without the sentence on VAT");
});

// K3: the virtual machine runs on the workstation, so it is apart from the rest of it and not from the workstation.
test("/services and /legal both say that the virtual machine is kept apart from the rest of the workstation", async () => {
  const faq = [...(await text("/services", "text/html")).matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => m[1]!).filter((block) => block.includes("Do you use AI tools?"));
  assert.equal(faq.length, 1, "one JSON-LD block of /services holds the answer");
  const places: [string, string][] = [["the JSON-LD of /services", faq[0]!]];
  for (const path of ["/services", "/legal"]) places.push([path + ".md", await text(path + ".md")], [path, visibleText(await text(path, "text/html"))]);
  for (const [place, body] of places) {
    assert.ok(/virtual machine kept apart from the rest of (?:my|turva\.dev['’]s) workstation/.test(body), place + " does not say it");
    assert.ok(!/(?:apart|separate|isolated) from (?:my|the|turva\.dev['’]s) workstation/.test(body), place + " sets it apart from the workstation itself");
  }
});

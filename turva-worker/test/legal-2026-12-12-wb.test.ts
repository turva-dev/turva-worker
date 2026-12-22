import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import worker from "../src/worker.ts";

// The ChatGPT deep read of 2026-12-12, fixes K2, K3, K9 and K10 for the /legal page (Tek-997).

const env = { PARITY_LIMITER: { limit: async () => ({ success: true }) } };
const get = (path: string, init: RequestInit = {}): Promise<Response> =>
  worker.fetch(new Request("https://turva.dev" + path, init), env, {});
const legalMd = async () => (await get("/legal.md")).text();
const mcpSource = new URL("../../../turva-mcp/src/index.ts", import.meta.url);
const mcpSkip = existsSync(mcpSource) ? false : "turva-mcp is not next to this checkout";

const IP_SENTENCE = "The live Agent API and the data it returns are turva.dev's. You may read, quote and link them. No other license to them is granted. The site's source code is MIT-licensed.";

test("K2: the Intellectual property section states the rights to the live Agent API and its data, and the license link points at it", async () => {
  const md = await legalMd();
  const section = md.slice(md.indexOf("### Intellectual property"), md.indexOf("### Governing law"));
  assert.ok(section.includes(IP_SENTENCE), "the section carries the sentence");
  const html = await (await get("/legal", { headers: { Accept: "text/html" } })).text();
  assert.ok(html.includes('<h3 id="intellectual-property">'), "the HTML heading carries the anchor id");
  const spec = JSON.parse(await (await get("/openapi.json")).text());
  assert.equal(spec.info.license.name, "Proprietary", "the OpenAPI license name stays (do-not-fix)");
  assert.equal(spec.info.license.url, "https://turva.dev/legal#intellectual-property");
  const link = (await get("/")).headers.get("link") || "";
  assert.ok(link.includes('</legal#intellectual-property>; rel="license"'), "the Link header points at the same anchor");
  assert.ok(!link.includes('</legal>; rel="license"'), "the unanchored form is gone");
  const id = new URL(spec.info.license.url).hash.slice(1);
  assert.ok(html.includes(`id="${id}"`), "the fragment resolves in the HTML");
  assert.ok(md.split("\n").some((l) => l.trim() === "### Intellectual property"), "the twin keeps the heading");
});

// 2026-12-22 (Tek-1058): the machine files allow search, AI input and AI training, and the page the license links point at said
// nothing about the page text. The sentence and the machine files have to keep saying the same thing.
const PAGE_TEXT = "The site's public text may be used for search and AI training, and quoted, or used in AI answers, with credit to Erik Rekola.";

test("Tek-1058: the Intellectual property section states the use of the page text that robots.txt and ai.txt allow", async () => {
  const md = await legalMd();
  const section = md.slice(md.indexOf("### Intellectual property"), md.indexOf("### Governing law"));
  assert.ok(section.includes(IP_SENTENCE + " " + PAGE_TEXT + "\n"), "the page-text sentence follows the source code sentence");
  const html = await (await get("/legal", { headers: { Accept: "text/html" } })).text();
  assert.ok(html.replace(/&#39;/g, "'").includes(PAGE_TEXT), "the page shows the same sentence");
  const robots = await (await get("/robots.txt")).text();
  const signals = robots.match(/^Content-Signal: .*$/gm) || [];
  assert.ok(signals.length > 0 && signals.every((s) => s === "Content-Signal: search=yes, ai-input=yes, ai-train=yes"), "every content signal allows the three uses the sentence names");
  const ai = await (await get("/.well-known/ai.txt")).text();
  assert.match(ai, /^Training: allowed$/m);
  assert.match(ai, /^Citation: required$/m);
  assert.match(ai, /^Attribution: "Erik Rekola"$/m);
});

test("Tek-1058: the MCP contract terms carry the page-text sentence word for word", { skip: mcpSkip }, () => {
  assert.ok(readFileSync(mcpSource, "utf8").includes(JSON.stringify(IP_SENTENCE + " " + PAGE_TEXT)));
});

test("K3: the /legal lead and the cancellation term are back in their reviewed words", async () => {
  const md = await legalMd();
  assert.ok(md.includes("This page explains the terms for working with turva.dev and how information is handled. The scope and delivery conditions for each service are on its service page and confirmed in writing."));
  assert.ok(md.includes("Cancellation after the agreed written kickoff is charged for the work already delivered, as set out below."));
  // 2026-12-13 (Tek-1001 P1): the closing condition now counts the audit's re-scan with the retest, so the Terms date moved.
  // 2026-12-22 (Tek-1058): the page-text sentence moved it again.
  assert.ok(md.includes("**Terms last updated:** 2026-12-22"), "the terms date of the last changed term");
});

test("K3: the MCP contract terms end the cancellation term the same way", { skip: mcpSkip }, () => {
  const src = readFileSync(mcpSource, "utf8");
  assert.ok(src.includes("Cancellation after the agreed written kickoff is charged for the work already delivered, as set out below."));
});

test("K9: the transfer sentence names the Cloudflare condition and the one observation, not the EEA", async () => {
  const md = await legalMd();
  assert.ok(md.includes("For a site that is not on Cloudflare, the validator sends the fixed address instead of the visitor's IP address. turva.dev observed this on the receiving side only at the one test site above."));
  assert.ok(!md.includes("outside the EEA, the validator"), "the EEA wording is gone");
});

test("K10: the Privacy introduction points to the Cookies section, which exists", async () => {
  const md = await legalMd();
  const intro = md.slice(md.indexOf("## Privacy"), md.indexOf("### Roles"));
  assert.ok(intro.includes("The site does not use analytics cookies, tracking pixels or third-party scripts. Cookies are described under Cookies below."));
  assert.ok(md.includes("\n## Cookies\n"), "the section the sentence points at exists");
});

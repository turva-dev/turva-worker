import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync } from "node:fs";
import worker from "../src/worker.ts";

// Every price of turva.dev excludes VAT, and the machine-readable surfaces say it with a boolean. A boolean that turns true tells an
// agent the opposite of what the site sells, and no other test read them. The fields are read from the served answers: each GET path of
// the OpenAPI document that has no parameter in the path and answers in JSON, the home page, the MCP server card at both of its addresses, the
// JSON-LD of each page in the sitemap, the A2A answer about the services, the WebMCP get_services and a new ACP session. Their number is
// pinned for each of these, so a field that goes away or appears there fails as well as one that turns. The sentences are read from the
// source and compared with a pinned list, so a new or changed sentence on the tax fails until the list has it. The comment of
// vatSentences says what gets past the reading. Since 2026-12-31 the amounts are read too: the price inside each offer's
// priceSpecification, and the tax and the totals of an ACP session.
const get = (path: string, init: RequestInit = {}) => worker.fetch(new Request("https://turva.dev" + path, init), {});
const post = (path: string, body: object) => get(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const KEY = /^(vatIncluded|vat_included|valueAddedTaxIncluded)$/;

/** The line without its inline tags. The delete repeats until nothing changes, so that no tag is left behind when one stood inside another. */
function withoutInlineTags(line: string): string {
  let prev;
  do { prev = line; line = line.replace(/<\/?(?:a|strong|em|b|i|span|code|abbr|sup|sub|small|nobr|mark)(?=[\s/>])[^>]*>/gi, ""); } while (line !== prev);
  return line;
}

/** Every distinct piece of a source that speaks of the tax: each line but a line comment, inline tags taken out, cut at sentence ends,
 * escaped newlines, double quotes and the other tags. A piece speaks of the tax when it has the word in any letter case, a figure with a
 * % sign beside "Finnish" or "rate", or a figure with the word percent beside both. Two things get past it: a sentence with none of
 * these, and one whose cut leaves only approved pieces, as the quotes do in: Prices include "VAT". */
function vatSentences(src: string): string[] {
  const pieces = src.split(/\r?\n/).filter((line) => !/^\s*\/\//.test(line))
    .flatMap((line) => withoutInlineTags(line)
      .split(/(?<=[.!?])(?<!(?:incl|excl|inc)\.)\s+|\\n|"|<[^>]*>/i))
    .map((s) => s.trim())
    .filter((s) => /\b(?:vat|tax|taxes|alv)\b|arvonlis/i.test(s) || (/\d\s?%/.test(s) && /\b(?:Finnish|rate)\b/i.test(s)) || (/\d\s?per\s?cent\b/i.test(s) && /\bFinnish\b/i.test(s) && /\brate\b/i.test(s)));
  return [...new Set(pieces)].sort();
}
// Every sentence of the source on the tax, as approved. A new or changed one fails here until it is added to this list on purpose. Three
// rows start with a Stripe payment link, so a new link needs a new row too.
const VAT_SENTENCES: string[] = [
  "## Pricing (EUR, VAT not included)",
  "## Services (fixed prices in EUR for the audit, advisory and implementation, VAT not included.",
  "## VAT",
  "(€[\\d,]+) plus VAT\\.",
  ")} plus VAT.",
  "- **VAT ID:** FI36002817",
  "- VAT ID: FI36002817",
  "0,42 EUR / kpl, ilman alv:tä, toimitusaika 6 viikkoa",
  "25,5% for Finnish customers, reverse charge for business customers in another EU member state with a valid VAT ID, no Finnish VAT for customers outside the EU, because the place of supply is outside Finland.",
  "25,5% for Finnish customers, reverse charge for business customers in another EU member state with a valid VAT ID, no Finnish VAT for customers outside the EU.",
  "All prices exclude VAT.",
  "Before kickoff, I confirm the amount, currency, VAT treatment, payment milestones and any third-party costs in the written quote.",
  "Before kickoff, I confirm the amount, currency, VAT treatment, payment milestones and third-party costs in the written quote.",
  "Customers outside the EU pay no Finnish VAT, because the place of supply is outside Finland.",
  "For Finnish customers, VAT is 25,5%.",
  "For monthly advisory, that fee is the fees paid in the twelve months before the claim, excluding VAT.",
  "Liability is limited to the fee for the engagement excluding VAT, including any add-on bought with it, as one aggregate limit for the whole engagement.",
  "Listed prices exclude VAT and are valid until 2027-06-30.",
  "Looking up a Business ID there, a foreign register ID in that country's open register or a VAT ID in the EU's VIES service sends that ID to the public register or service.",
  "No field in the API response says whether its price includes VAT, and that is a remaining limit of this fix.",
  "Payment terms are in the [engagement terms](/legal#payment), and the VAT rules are on the [services page](/services#vat).",
  "Prices exclude VAT and are valid until 2027-06-30.",
  "Prices exclude VAT.",
  "Pricing (EUR, VAT not included): Audit €4,300 (fixed, within two weeks of the agreed written kickoff), Advisory €3,000/month (three-month minimum, which can be ended by email during the first month if the client is not satisfied with it, so that only the first month is charged), Implementation €1,500/day (scoped per task).",
  "Reverse charge applies to business customers in another EU member state with a valid VAT ID.",
  "The EUR list prices exclude VAT, and so do the converted amounts.",
  "The Finnish Patent and Registration Office is responsible for its technical maintenance and development, and that Office and the Tax Administration can make entries in it.",
  "The JSON-LD Offer price is the number the page shows, in EUR, VAT excluded as the page states, and the API's prices.price is the same number in minor units, with currency_code EUR and currency_minor_unit 2.",
  "The [VAT rules](/services#vat) are on the services page.",
  "The audit has a fixed price of €4,300 plus VAT and covers up to two targets named in the written scope.",
  "The retest report repeats the two remaining limits, that the API publishes no price basis and does not say whether its price includes VAT, so a closed F1 is not read as an API that states either.",
  "The three fixed offerings have a card checkout link each, prices ex VAT.",
  "The visible page shows 0,42 EUR per piece, excl. VAT, and a lead time of six weeks.",
  "Total (excl. VAT)",
  "VAT",
  "VAT (added on invoice where it applies)",
  "VAT is added on the invoice rather than by the link, so an EU business buying under reverse charge sends its VAT ID with the scope.",
  "VAT-registered, VAT ID FI36002817.",
  "https://buy.stripe.com/6oUaEX81C0dBfRSbwf5EY02 The price excludes VAT.",
  "https://buy.stripe.com/7sYcN5eq04tRfRSeIr5EY01 The price excludes VAT.",
  "https://buy.stripe.com/bJe5kD5Tu0dBcFG9o75EY03 The price excludes VAT.",
  "tax",
  "turva.dev's own VAT ID is FI36002817.",
  "turva.dev: Agent-readiness audit (fixed scope, within two weeks of the agreed written kickoff, price excludes VAT)",
  "turva.dev: Implementation day (scoped per task, price excludes VAT)",
  "turva.dev: Ongoing advisory (monthly, price excludes VAT, min 3 months, can be ended by email during the first month if the client is not satisfied with it, so that only the first month is charged)",
  "| Response excerpt | Visible: 0,42 EUR / kpl, ilman alv:tä, toimitusaika 6 viikkoa.",
  "€4,300 plus VAT."
];
/** Every VAT field of a parsed answer, with its place. */
function vatFields(value: unknown, place = "$", out: [string, unknown][] = []): [string, unknown][] {
  if (value && typeof value === "object") {
    for (const [key, child] of Object.entries(value)) {
      if (KEY.test(key)) out.push([place + "." + key, child]);
      vatFields(child, place + "." + key, out);
    }
  }
  return out;
}
/** The number of VAT fields of an answer, each of which has to be false. */
function countFalse(value: unknown, surface: string): number {
  const found = vatFields(value);
  for (const [place, v] of found) assert.equal(v, false, surface + " " + place);
  return found.length;
}

test("VAT: every JSON answer that the OpenAPI document or the home page gives says that the prices exclude VAT", async () => {
  const spec = await (await get("/openapi.json")).json() as { paths: Record<string, { get?: object }> };
  const paths = Object.entries(spec.paths).filter(([path, item]) => item.get && !path.includes("{")).map(([path]) => path);
  assert.ok(paths.length > 20, "the document lists its paths (saw " + paths.length + ")");
  const seen: Record<string, number> = {};
  for (const path of new Set(["/", "/.well-known/mcp.json", "/.well-known/mcp/server-card.json", ...paths])) {
    const res = await get(path, { headers: { accept: "application/json" } });
    if (!/[/+]json\b/.test(res.headers.get("content-type") || "")) continue;
    const count = countFalse(await res.json(), path);
    if (count) seen[path] = count;
  }
  assert.deepEqual(seen, { "/": 4, "/.well-known/mcp.json": 1, "/.well-known/mcp/server-card.json": 1, "/.well-known/ap2": 1, "/.well-known/mpp": 1, "/.well-known/ucp": 1 });
});

test("VAT: the JSON-LD of every page in the sitemap says that the prices exclude VAT", async () => {
  const paths = [...(await (await get("/sitemap.xml")).text()).matchAll(/<loc>https:\/\/turva\.dev([^<]*)<\/loc>/g)].map((m) => m[1] || "/");
  assert.ok(paths.length > 80, "the sitemap lists the pages (saw " + paths.length + ")");
  const seen: Record<string, number> = {};
  const priced: Record<string, number> = {};
  const samePrice = (value: unknown, path: string): void => {
    if (!value || typeof value !== "object") return;
    const v = value as { price?: unknown; priceCurrency?: unknown; priceSpecification?: { price?: unknown; priceCurrency?: unknown } };
    if (v.priceSpecification) {
      priced[path] = (priced[path] || 0) + 1;
      assert.ok(Number(v.price) > 0, path + ": an offer with a price specification states its price");
      assert.deepEqual([v.priceSpecification.price, v.priceSpecification.priceCurrency, v.priceCurrency], [v.price, "EUR", "EUR"], path);
    }
    for (const child of Object.values(value)) samePrice(child, path);
  };
  for (const path of paths) {
    const html = await (await get(path, { headers: { accept: "text/html" } })).text();
    // Plain string splits on the served page's own exact tags; no regex tag filter (CodeQL js/bad-tag-filter).
    const blocks = html.split('<script type="application/ld+json">').slice(1).map((s) => JSON.parse(s.split("</script>")[0]!));
    const count = countFalse(blocks, path);
    if (count) seen[path] = count;
    samePrice(blocks, path);
  }
  assert.deepEqual(seen, { "/": 4, "/services": 4, "/agent-readiness-audit": 1 });
  assert.deepEqual(priced, { "/": 4, "/services": 4, "/agent-readiness-audit": 1 }, "each offer with a VAT field gives its price twice, and the two are the same");
});

test("VAT: the sentences of the source on the tax are the approved ones", () => {
  const src = readFileSync(new URL("../src/worker.ts", import.meta.url), "utf8");
  assert.deepEqual(vatSentences(src), VAT_SENTENCES);
});

test("VAT: the A2A answer about the services says that every price excludes VAT", async () => {
  const res = await post("/v1/message:send", { message: { role: "user", parts: [{ kind: "text", text: "services" }], metadata: { skillId: "services" } } });
  assert.equal(res.status, 200);
  assert.equal(countFalse(await res.json(), "A2A"), 4);
});

test("VAT: the get_services tool of the home page script gives vatIncluded false", async () => {
  const html = await (await get("/")).text();
  // The hash that the CSP holds for this script is checked elsewhere.
  const script = html.split("<script>").slice(1).map((s) => s.split("</script>")[0]!).find((s) => s.includes("function readOwn"));
  assert.ok(script, "the home page carries the WebMCP script");
  let tools: Array<{ name: string; execute: (a: object) => Promise<any> }> = [];
  const read = async () => ({ ok: true, status: 200, headers: { get: () => "text/markdown; charset=utf-8" }, text: async () => "# Services" });
  const ctx = {
    navigator: { modelContext: { provideContext: (o: { tools: typeof tools }) => { tools = o.tools; } } },
    document: { readyState: "complete", addEventListener() {}, getElementById() { return null; }, querySelectorAll() { return []; } },
    window: { location: { hash: "" }, addEventListener() {} },
    location: {}, fetch: read, AbortSignal, TextEncoder, URL, console
  };
  vm.createContext(ctx);
  vm.runInContext(script, ctx);
  const answer = await tools.find((t) => t.name === "get_services")!.execute({});
  assert.equal(countFalse(answer, "WebMCP get_services"), 1);
});

test("VAT: an ACP checkout session adds VAT on the invoice and totals without it, for every service", async () => {
  for (const id of ["audit", "advisory", "implementation"]) {
    const res = await post("/api/acp/checkout_sessions", { items: [{ id }] });
    assert.equal(res.status, 201, id);
    const session = (await res.json()) as { totals: { type: string; display_text: string; amount: number }[]; line_items: { base_amount: number; subtotal: number; tax: number; total: number }[] };
    const totals = session.totals;
    const amounts = (type: string) => totals.filter((t) => t.type === type).map((t) => t.amount);
    const price = amounts("items_base_amount")[0]!;
    assert.ok(price > 0, id + " has a price");
    assert.deepEqual([amounts("items_base_amount"), amounts("subtotal"), amounts("tax"), amounts("total")], [[price], [price], [0], [price]], id);
    assert.deepEqual(session.line_items.map((li) => [li.base_amount, li.subtotal, li.tax, li.total]), [[price, price, 0, price]], id);
    const text = (type: string) => totals.filter((t) => t.type === type).map((t) => t.display_text);
    assert.deepEqual(text("tax"), ["VAT (added on invoice where it applies)"], id);
    assert.deepEqual(text("total"), ["Total (excl. VAT)"], id);
  }
});

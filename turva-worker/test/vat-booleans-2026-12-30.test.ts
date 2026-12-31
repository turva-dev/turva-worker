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
// source. Since 2026-12-31 the amounts are read too: the price inside each offer's priceSpecification, the tax and the totals of an ACP
// session, and the Finnish VAT rate in each place that writes it.
const get = (path: string, init: RequestInit = {}) => worker.fetch(new Request("https://turva.dev" + path, init), {});
const post = (path: string, body: object) => get(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const KEY = /^(vatIncluded|vat_included|valueAddedTaxIncluded)$/;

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

test("VAT: no sentence of the source says that a price includes VAT", () => {
  const src = readFileSync(new URL("../src/worker.ts", import.meta.url), "utf8");
  const includes = /\b(?:includ\w+|incl?\.?)\s+(?:the\s+)?(?:\d+(?:[.,]\d+)?\s?%\s+)?(?:Finnish\s+)?VAT\b|\bVAT[\s-]+(?:of\s+\d+(?:[.,]\d+)?\s?%\s+)?(?:is\s+|are\s+)?(?:included|inclusive)\b/gi;
  assert.deepEqual("Prices include VAT. Fees including VAT, VAT included, incl. VAT, inc VAT.".match(includes), ["include VAT", "including VAT", "VAT included", "incl. VAT", "inc VAT"], "the pattern finds each form");
  assert.deepEqual("Including 25,5% VAT, incl. 25.5 % Finnish VAT, includes the VAT, VAT-inclusive, VAT of 25,5% is included.".match(includes), ["Including 25,5% VAT", "incl. 25.5 % Finnish VAT", "includes the VAT", "VAT-inclusive", "VAT of 25,5% is included"], "the pattern finds each form that names the rate or the country");
  assert.deepEqual(src.match(includes) || [], []);
  assert.ok(src.match(/\bexclud\w+ VAT\b|\bVAT not included\b/g)!.length > 10, "the source says that prices exclude VAT");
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
    assert.deepEqual(text("tax"), ["VAT (added on invoice)"], id);
    assert.deepEqual(text("total"), ["Total (excl. VAT)"], id);
  }
});

test("VAT: every place that writes the Finnish rate writes 25,5%", () => {
  const src = readFileSync(new URL("../src/worker.ts", import.meta.url), "utf8");
  const rates = [...src.matchAll(/\bVAT is (\d+(?:[.,]\d+)?)\s?%|(\d+(?:[.,]\d+)?)\s?% for Finnish customers/g)].map((m) => m[1] ?? m[2]);
  assert.ok(rates.length >= 5, "the source writes the rate (saw " + rates.length + ")");
  assert.deepEqual([...new Set(rates)], ["25,5"]);
});

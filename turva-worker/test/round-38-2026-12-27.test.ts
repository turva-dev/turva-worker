import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import worker from "../src/worker.ts";
import { OPEN } from "../test-support/browser.ts";

// Round 38 (2026-12-27, Tek-1095). Two facts had drifted while every check was green: several pages told where the isitagentready.com
// scanner looks for an MCP server card after its recipe had changed, and the MCP server stated two terms that no page of the site did.
// Every test here fails on 3.318.8. The tests of the decisions P2 and P3 at the end came with the second release of the round and fail on
// 3.318.9 too.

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

// P3: the MCP server card. The MCP server serves it at the address the accepted proposal reserves, the endpoint URL plus /server-card, and
// the catalogs name that address. The card and the catalogs have media types of their own, and the card lists no tools.
const CARD_TYPE = "application/mcp-server-card+json", CATALOG_TYPE = "application/ai-catalog+json";
const answer = async (path: string, headers: Record<string, string> = {}): Promise<Response> =>
  worker.fetch(new Request("https://turva.dev" + path, { headers }), OPEN as never, {} as never);

test("P3: the server card lists no tools, resources or prompts, and both catalogs name it at the MCP server's own address", async () => {
  const card = await (await answer("/.well-known/mcp/server-card.json")).json() as { remotes: [{ url: string }] };
  for (const key of ["tools", "resources", "prompts"]) assert.equal(key in card, false, key);
  for (const path of ["/.well-known/ai-catalog.json", "/.well-known/ard.json"]) {
    const { entries } = await (await answer(path)).json() as { entries: { type: string; url: string }[] };
    assert.deepEqual(entries.filter((e) => e.type === CARD_TYPE).map((e) => e.url), [card.remotes[0].url + "/server-card"], path);
  }
});

test("P3: the card and the catalogs are served under their own media types, and every place that declares a type says the same one", async () => {
  const served = { "/.well-known/mcp/server-card.json": CARD_TYPE, "/.well-known/ard.json": CATALOG_TYPE, "/.well-known/ai-catalog.json": CATALOG_TYPE };
  for (const [path, type] of Object.entries({ ...served, "/.well-known/mcp.json": CARD_TYPE, "/.well-known/ai-catalog": CATALOG_TYPE })) {
    const r = await answer(path);
    assert.equal(r.status, 200, path);
    assert.equal(r.headers.get("content-type"), type, path);
    // The Worker gives an entity tag by media type, so a type it did not know would lose the 304.
    assert.equal((await answer(path, { "if-none-match": r.headers.get("etag") ?? "" })).status, 304, path);
  }
  const { linkset } = await (await answer("/.well-known/api-catalog")).json() as { linkset: { "service-meta"?: { href: string; type: string }[] }[] };
  const { paths } = await (await answer("/openapi.json")).json() as { paths: Record<string, { get: { responses: { 200: { content: object } } } }> };
  const links = ((await answer("/")).headers.get("link") ?? "").split(/,\s*(?=<)/);
  for (const [path, type] of Object.entries(served)) {
    const inCatalog = linkset.flatMap((set) => set["service-meta"] ?? []).filter((m) => m.href === "https://turva.dev" + path).map((m) => m.type);
    assert.deepEqual(inCatalog, [type], path + " in the API catalog");
    assert.deepEqual(Object.keys(paths[path]!.get.responses[200].content), [type], path + " in openapi.json");
    const inHeader = links.filter((l) => l.startsWith(`<${path}>`)).map((l) => /; type="([^"]*)"/.exec(l)?.[1]);
    assert.deepEqual(inHeader, [type], path + " in the Link header");
  }
  for (const path of ["/", "/services", "/guides/mcp-server-card", "/blog", "/no-such-page"]) {
    const html = await (await answer(path)).text();
    const inHead = [...html.slice(0, html.indexOf("</head>")).matchAll(/<link rel="ard" href="https:\/\/turva\.dev\/\.well-known\/ard\.json" type="([^"]*)"/g)].map((m) => m[1]);
    assert.deepEqual(inHead, [CATALOG_TYPE], path + " in the page head");
  }
});

// P2: the page's WebMCP script. The interface moved from navigator.modelContext to document.modelContext and then to window.toolManager,
// and the script asks the newest one first.
type PageTool = { name: string; description?: string; inputSchema?: object; outputSchema?: object; annotations?: { readOnlyHint?: boolean }; naturalLanguageProperties?: { description: string; inputSchema: object; outputSchema: object; annotations?: { effectHint: string } }; execute(input: object): Promise<Record<string, unknown>> };
const INTERFACES = ["toolManager", "document", "navigator", "provideContext"] as const;
type Interface = typeof INTERFACES[number];

/** Runs the script of the served home page where only the named interfaces exist, and returns what each of them was given. With `hollow` the
 * objects of the others exist too, without the call that takes a tool. */
async function registered(offered: readonly Interface[], answer: () => unknown = () => undefined, hollow = false): Promise<Record<Interface, PageTool[]>> {
  const html = await (await worker.fetch(new Request("https://turva.dev/"), OPEN as never, {} as never) as Response).text();
  const start = html.indexOf("<script>\n(function(){\n try {\n var NL");
  assert.ok(start >= 0, "the home page carries the script");
  const got: Record<Interface, PageTool[]> = { toolManager: [], document: [], navigator: [], provideContext: [] };
  const taker = (name: Interface) => (tool: PageTool) => { got[name].push(tool); return answer(); };
  const has = (name: Interface) => offered.includes(name);
  const navigatorContext: Record<string, unknown> = {};
  if (has("navigator")) navigatorContext.registerTool = taker("navigator");
  if (has("provideContext")) navigatorContext.provideContext = (given: { tools: PageTool[] }) => { got.provideContext.push(...given.tools); };
  vm.runInNewContext(html.slice(start + "<script>".length, html.indexOf("</script>", start)), {
    window: { location: { hash: "" }, addEventListener() {}, ...(has("toolManager") ? { toolManager: { registerTool: taker("toolManager") } } : hollow ? { toolManager: {} } : {}) },
    document: { readyState: "complete", addEventListener() {}, ...(has("document") ? { modelContext: { registerTool: taker("document") } } : hollow ? { modelContext: {} } : {}) },
    navigator: has("navigator") || has("provideContext") || hollow ? { modelContext: navigatorContext } : {},
    URL, TextEncoder,
  });
  return got;
}

test("P2: the page's tools are registered once, through the newest WebMCP interface the browser has", async () => {
  // Every combination of the four, from none to all: bit i of the number says whether INTERFACES[i] exists. Each runs twice, because a
  // browser can also have the object of an interface without its call.
  for (let bits = 0; bits < 2 ** INTERFACES.length; bits++) {
    const offered = INTERFACES.filter((_, i) => bits & (1 << i));
    const want = Object.fromEntries(INTERFACES.map((name) => [name, name === offered[0] ? 6 : 0]));
    for (const hollow of [false, true]) {
      const got = await registered(offered, undefined, hollow);
      assert.deepEqual(Object.fromEntries(INTERFACES.map((name) => [name, got[name].length])), want, `${offered.join(" + ") || "none"}, hollow ${hollow}`);
    }
  }
});

test("P2: window.toolManager gets the tool object of the draft, with the same texts, schemas and code as the older interfaces", async () => {
  const older = (await registered(["document"])).document;
  const draft = (await registered(["toolManager"])).toolManager;
  assert.deepEqual(draft.map((t) => t.name), older.map((t) => t.name));
  for (const [i, tool] of draft.entries()) {
    const before = older[i]!;
    assert.deepEqual(Object.keys(tool).sort(), ["execute", "name", "naturalLanguageProperties"], tool.name);
    const words = tool.naturalLanguageProperties!;
    // The draft refuses an empty description and a missing schema.
    assert.ok(words.description.length > 0, tool.name);
    assert.equal(words.description, before.description, tool.name);
    assert.equal(JSON.stringify(words.inputSchema), JSON.stringify(before.inputSchema), tool.name);
    assert.equal(JSON.stringify(words.outputSchema), JSON.stringify(before.outputSchema), tool.name);
    // readOnlyHint is the older name of effectHint none. open_page moves the tab, which fits the draft's modifies: a change that is not
    // significant and is easily undone. The draft reads a missing hint as unknown.
    assert.equal(words.annotations?.effectHint, before.annotations?.readOnlyHint ? "none" : "modifies", tool.name);
    assert.equal(before.annotations?.readOnlyHint === true, tool.name !== "open_page", tool.name);
  }
  const company = await draft.find((t) => t.name === "get_company")!.execute({});
  assert.equal(company.businessId, "3600281-7");
});

test("P2: a browser that refuses a tool leaves no unhandled rejection and still gets the other tools", async () => {
  const unhandled: unknown[] = [];
  const note = (reason: unknown) => { unhandled.push(reason); };
  process.on("unhandledRejection", note);
  try {
    for (const name of ["toolManager", "document", "navigator"] as const) {
      const got = await registered([name], () => Promise.reject(new Error("a tool with this name is already registered")));
      assert.equal(got[name].length, 6, name);
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  } finally { process.off("unhandledRejection", note); }
  assert.deepEqual(unhandled, []);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "../src/worker.ts";
import { OPEN } from "../test-support/browser.ts";
import { unwrapNumbers } from "../test-support/html-text.ts";

// Outside read of 2026-12-28, checked 2026-12-29. Each test reads the surfaces that carried its claim, because an earlier fix of one sentence
// had left the same claim standing elsewhere. Every test here fails on 3.322.0.

const get = async (path: string, accept: string): Promise<string> => {
  const r: Response = await worker.fetch(new Request("https://turva.dev" + path, { headers: { accept } }), OPEN as never, {} as never);
  assert.ok(r.status === 200 || r.status === 402, path + " " + r.status);
  return r.text();
};
const markdown = (path: string) => get(path, "text/markdown");

test("U/n21: the x402 manifest, its service challenges and the OpenAPI payment notes say that the price excludes VAT", async () => {
  const manifest = JSON.parse(await get("/.well-known/x402", "application/json")) as { priceNote: string };
  assert.match(manifest.priceNote, /list prices exclude VAT, and so do the converted amounts\./);
  for (const service of ["audit", "advisory", "implementation"]) {
    const challenge = JSON.parse(await get("/api/agent/" + service, "application/json")) as { resource: { description: string }; accepts: { description: string }[] };
    assert.match(challenge.resource.description, /price excludes VAT/, service);
    assert.match(challenge.accepts[0]!.description, /price excludes VAT/, service);
  }
  const spec = JSON.parse(await get("/openapi.json", "application/json")) as { paths: Record<string, Record<string, Record<string, { description: string }> | undefined>> };
  const paid = Object.values(spec.paths).flatMap((ops) => Object.values(ops)).filter((op) => op?.["x-payment-info"]);
  assert.equal(paid.length, 3);
  for (const op of paid) assert.match(op!["x-payment-info"]!.description, / The price excludes VAT\. Amount is /);
});

test("S/n38: the page and the post name the same routes by which client material leaves the virtual machine", async () => {
  const legal = await markdown("/legal");
  const isolates = legal.split("\n").find((l) => l.startsWith("The virtual machine isolates execution."))!;
  const post = await markdown("/blog/keeping-my-lab-and-client-work-apart");
  const answer = post.split("\n").find((l) => l.startsWith("Yes, in four ways."))!;
  for (const [label, text] of [["legal", isolates], ["post", answer]] as const) {
    assert.match(text, /session records/, label);
    assert.match(text, /deliver/, label);
    assert.match(text, /disk images/, label);
  }
  assert.match(answer, /goes to the model/);
  assert.match(isolates, /does not isolate what the AI model reads/);
});

test("C2: the two guides on AP2 say that v0.2 no longer defines the Agent Card extension, and one names what its samples declare", async () => {
  const guide = await markdown("/guides/agent-commerce-discovery");
  const body = guide.split("\n").filter((l) => !l.startsWith("Corrected ")).join("\n");
  assert.doesNotMatch(body, /drops the Agent Card extension|has no Agent Card extension|does not read the Agent Card extension/);
  assert.equal(body.match(/no longer defines (the|an) Agent Card extension/g)?.length, 2);
  const wellKnown = await markdown("/guides/well-known-for-agents");
  assert.match(wellKnown, /AP2 v0\.1 declares itself in the A2A Agent Card and v0\.2 no longer defines that extension\./);
  assert.doesNotMatch(wellKnown, /drops the Agent Card extension|has no Agent Card extension/);
  assert.match(body, /`https:\/\/github\.com\/google-agentic-commerce\/ap2\/v1`/);
  // The card of this site stays on the v0.1 form that the guide recommends.
  const card = await get("/.well-known/agent-card.json", "application/json");
  assert.match(card, /google-agentic-commerce\/ap2\/tree\/v0\.1"/);
});

test("C3 L1: the TDMRep date in the text and the version its source link opens are the same", async () => {
  const guide = await markdown("/guides/sitemaps-and-robots-for-agents");
  assert.match(guide, /final report, dated 10 May 2024,/);
  assert.match(guide, /CG-FINAL-tdmrep-20240510\//);
  assert.doesNotMatch(guide, /CG-FINAL-tdmrep-20240202/);
});

test("S/n1, S/n2: the sample report gives one deadline for D2 to D4 when turva.dev does the work, and quotes the question it asked", async () => {
  const report = await markdown("/samples/audit-report");
  assert.match(report, /When turva\.dev makes the fixes, the company confirms D2 and D4 in writing before the work starts, and D3 before F3 goes live\. In all other cases the last column gives the deadline\./);
  assert.match(report, /what the company arranges in writing before the work starts:[\s\S]{0,900}- The two decisions D2 and D4,/);
  const asked = "What does Northwind Fasteners sell and where is the company located";
  assert.equal(report.split(asked).length - 1, 3, "the question stands in the same words at all three places");
  assert.doesNotMatch(report, /"What does Northwind Fasteners sell"/);
});

test("guides: sentences that the source read of 2026-12-29 corrected are gone and the added sources are linked", async () => {
  const guide = (slug: string) => markdown("/guides/" + slug);
  const discovery = await guide("agent-commerce-discovery");
  assert.doesNotMatch(discovery, /Deployed sites still use|A wrong type often|usually reads only the document/);
  assert.match(await guide("agentic-commerce-readiness"), /Unless the AP2 Mandates extension is supported, the user has to \[finalize the checkout manually\]\(https:\/\/ucp\.dev\/2026-08-25\/specification\/shopping\/checkout\/\) in a trusted UI\./);
  const headers = await guide("response-headers-for-agents");
  assert.doesNotMatch(headers, /only supports semantic equivalence/);
  assert.match(headers, /might not change with every change to the data, so a match does not prove identical bytes\./);
  const sitemaps = await guide("sitemaps-and-robots-for-agents");
  assert.doesNotMatch(sitemaps, /robots\.txt \(1994\)|sitemaps \(2005\)/);
  assert.match(sitemaps, /the metadata of an HTML, EPUB or PDF file\./);
  assert.doesNotMatch(await guide("get-cited-by-ai-assistants"), /Wikidata/);
  assert.match(await guide("agent-readiness-gaps"), /A site can point to a Markdown version another way, with an \[alternate link or an HTTP Link header\]\(https:\/\/llmstxt\.org\/\), and it can advertise a search endpoint in the page head\./);
  const resources = await guide("agentic-resource-discovery");
  assert.doesNotMatch(resources, /two large hosts, github\.com and huggingface\.co, both served one/);
  assert.match(resources, /On 31 October 2026 turva\.dev read files at \/\.well-known\/ai-catalog\.json on github\.com and huggingface\.co,/);
  assert.match(await guide("agent-authentication"), /register_uri, which \[version 0\.2\.0\]\([^)]+\) of the WorkOS protocol renamed identity_endpoint\./);
  const linked: [string, string][] = [
    ["get-cited-by-ai-assistants", "https://developers.google.com/search/docs/appearance/structured-data/organization"],
    ["seo-vs-agent-readiness", "https://support.google.com/webmasters/answer/7440203?hl=en"],
    ["agent-readiness-audit", "https://personalagentprotocol.org/docs/1.0/spec.md"],
    ["agent-readiness-audit", "https://datatracker.ietf.org/doc/draft-ietf-webbotauth-httpsig-protocol/"],
    ["agent-authentication", "https://workos.com/auth-md"],
    ["agent-authentication", "https://github.com/workos/auth.md/blob/main/CHANGELOG.md"],
    ["letting-agents-act-on-data", "https://ucp.dev/2026-08-25/specification/shopping/checkout/"],
  ];
  for (const [slug, address] of linked) assert.ok((await guide(slug)).includes("](" + address + ")"), slug + " links " + address);
});

test("a correction note after the last answer stays out of the FAQ data of the page", async () => {
  for (const path of ["/guides/sitemaps-and-robots-for-agents", "/guides/agent-commerce-discovery", "/blog/keeping-my-lab-and-client-work-apart", "/blog/tla-plus-in-numbers"]) {
    const html = await get(path, "text/html");
    const faq = [...html.matchAll(/<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]!).filter((t) => t.includes("FAQPage"));
    assert.ok(faq.length > 0, path);
    assert.doesNotMatch(faq.join(""), /Corrected 20\d\d|Updated 20\d\d/, path);
    // The renderer keeps a date on one line with a span of its own, so the text is read without that span.
    assert.match(unwrapNumbers(html), /Corrected 2026-12-\d\d\./, path);
  }
});

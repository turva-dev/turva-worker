import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { generateKeyPairSync, sign } from "node:crypto";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfm } from "micromark-extension-gfm";
import { gfmFromMarkdown } from "mdast-util-gfm";
import worker from "../src/worker.ts";
import * as verifyHelpers from "../../tools/verify-helpers.mts";
import { validatorEnv } from "../test-support/validator-env.ts";

// Fixes from the second outside read of 2026-12-12 (site 3.291.3 to 3.291.4). Each test reads every home of the claim it
// guards, the HTML page and its Markdown twin or the source, and each failed on the text or the code of 3.291.3. The helper
// namespace is imported whole so that a missing export fails the one test that needs it and not the file.

const env = { ...validatorEnv(), PARITY_LIMITER: { limit: async () => ({ success: true }) } };
const get = (path: string, accept?: string): Promise<Response> =>
  worker.fetch(new Request("https://turva.dev" + path, accept ? { headers: { accept } } : {}), env as never, {} as never);
import { visibleText } from "../test-support/html-text.ts";
const twin = async (path: string) => (await get(path + ".md")).text();
const src = readFileSync(new URL("../src/worker.ts", import.meta.url), "utf8");
const flat = (s: string) => s.replace(/\s+/g, " ");

async function htmlText(path: string): Promise<string> {
  return visibleText(await (await get(path)).text());
}
test("visibleText drops script and style blocks whose end tag has a space or capitals, and keeps the text around them", () => {
  assert.equal(visibleText("a<script>x</script >b<STYLE>y</STYLE\n>c<scripted>d</scripted>"), "a b c d ");
  assert.equal(visibleText("kept<script>never closed"), "kept ");
});

// Both renderings of a page, flattened, so one assertion reads the twin and the HTML.
async function both(path: string): Promise<string[]> {
  return [flat(await twin(path)), await htmlText(path)];
}

// ---- K1: the sample report says the source an answer cites, never where it read ----

test("K1: no sentence of the sample report says where an assistant read, and every Retest cell that names a source says it cites", async () => {
  // 3.291.3 said "whether an answer still gives the old address and where it read it": the method records the cited source, not where the assistant read.
  for (const t of await both("/samples/audit-report")) assert.doesNotMatch(t, /where it read it/);
  assert.doesNotMatch(src, /where it read it/);
  const md = await twin("/samples/audit-report");
  const lines = md.split("\n");
  const head = lines.findIndex((l) => /^\| Error \| Answers \| Source cited \| Follow-up \| Owner \| Retest \|$/.test(l));
  assert.ok(head >= 0, "the error table of the answer record");
  let rows = 0;
  for (let i = head + 2; i < lines.length && lines[i].startsWith("|"); i++) {
    const cells = lines[i].slice(1, -1).split(" | ").map((c) => c.trim());
    const retest = cells[cells.length - 1];
    rows++;
    if (/\b(?:source|where)\b/i.test(retest)) assert.match(retest, /\bcites?\b/, lines[i].slice(0, 60));
  }
  assert.ok(rows >= 2, "rows read: " + rows);
});

test("K1: the F9 retest and its How to check paragraph name the source the answer cites", async () => {
  for (const t of await both("/samples/audit-report")) {
    assert.match(t, /whether an answer still gives the old address and which source the answer cites\./);
    assert.match(t, /and the report names the source the answer cites, rather than counting it against the site\./);
    assert.doesNotMatch(t, /and the report says which, rather than counting it against the site/);
  }
});

// ---- K2: the Organization node sentences of F9 name the pages F2 converts ----

test("K2: the three F9 sentences about the Organization node name the pages F2 converts and never say every page", async () => {
  for (const t of await both("/samples/audit-report")) {
    assert.doesNotMatch(t, /Organization node[^.]{0,120}\bon every page\b(?! F2 converts)/);
    // "content page" is not used here: finding F4 of the same report uses it for the eleven pages that are not product pages.
    assert.doesNotMatch(t, /content pages? F2 converts/);
    const bounded = t.match(/Organization node[^.]{0,120}\bon every page F2 converts\b/g) || [];
    assert.equal(bounded.length, 3, "sentences with the bounded phrase: " + bounded.length);
  }
});

test("K2 second read: the fix list and the F2 change paragraph bound the twin to the pages F2 converts", async () => {
  for (const t of await both("/samples/audit-report")) {
    assert.doesNotMatch(t, /The markdown twin of every page,/);
    assert.match(t, /The markdown twin of every page F2 converts, with its acceptance list\./);
    assert.match(t, /which are the pages F2 converts\./);
    assert.doesNotMatch(t, /publishes each page at its/);
    assert.match(t, /publishes each converted page at its/);
  }
});

// ---- K3: the 567 sites post says most sites, as its counts do ----

test("K3: the Level 0 notes paragraph says most sites and still carries the four counts", async () => {
  for (const t of await both("/blog/website-agent-readiness-567-sites")) {
    assert.doesNotMatch(t, /For each site I wrote down/);
    assert.match(t, /For most sites I wrote down the single sharpest finding, the thing I would fix first\./);
    assert.match(t, /Sixty-eight of the 74 Level 0 sites have such a note/);
    assert.match(t, /Of the 485 Level 1 sites, 439 have such a note/);
    assert.match(t, /Corrected 2026-12-13\./);
  }
});

// ---- K4: the Audit description names what the assistants answer, in every home ----

test("K4: the Audit line of the services skill says what selected AI assistants answer, as llms.txt does, and no home says retrieve the site", async () => {
  const core = "what selected AI assistants answer about the site and which sources they name";
  assert.doesNotMatch(src, /retrieve the site/);
  assert.doesNotMatch(src, /answer engine optimization, AEO/);
  const skill = await (await get("/.well-known/agent-skills/services/SKILL.md")).text();
  const auditLine = skill.split("\n").find((l) => l.startsWith("- **Audit.**"));
  assert.ok(auditLine, "the Audit bullet of the services skill");
  assert.ok(auditLine!.includes(core), auditLine);
  assert.doesNotMatch(skill, /retrieve the site/);
  const llms = await (await get("/llms.txt")).text();
  assert.ok(llms.includes("what selected AI assistants answer about the"), "llms.txt keeps the phrase the skill shares");
});

// ---- K5, K6, K7: one sentence each ----

test("K5: the gaps guide says an agent has neither the card nor the catalog to find the capability from", async () => {
  for (const t of await both("/guides/agent-readiness-gaps")) {
    assert.doesNotMatch(t, /no standard signal to find it from/);
    assert.match(t, /an agent has neither of those signals to find it from\./);
  }
});

test("K6: the commerce post separates the 402 challenge in USDC from the card link of the OpenAPI discovery, and the challenge names no card", async () => {
  for (const t of await both("/blog/finishing-the-optional-commerce-checks")) {
    assert.doesNotMatch(t, /both declare a real payment surface/);
    assert.match(t, /The 402 challenge declares a price in USDC on Base, and the OpenAPI discovery adds a Stripe link that a person pays by card\. Both are real payment surfaces, but the money is confirmed out of band rather than taken by the site\./);
    assert.match(t, /Corrected 2026-12-13\./);
    assert.match(t, /Scope for bespoke work is agreed in writing first\./);
  }
  // The code stays the truth the sentence rests on: the challenge body carries USDC on Base and no card or Stripe wording.
  const ch = await get("/api/agent/audit");
  assert.equal(ch.status, 402);
  const body = await ch.text();
  assert.match(body, /eip155:8453/);
  assert.doesNotMatch(body, /\bcard\b|stripe/i);
  const fn = src.slice(src.indexOf("function build402Body("), src.indexOf("function build402Body(") + 1500);
  assert.doesNotMatch(fn, /\bcard\b|stripe/i);
});

test("K7: the headers guide names what the Worker sends everywhere and what only where it applies, and serveStatic sets content-language on a condition", async () => {
  for (const t of await both("/guides/response-headers-for-agents")) {
    assert.doesNotMatch(t, /sets these headers on every response it generates/);
    assert.match(t, /On turva\.dev the edge is a Cloudflare Worker\. It sends RateLimit-Policy on every response it renders\. Content-Language goes on its pages and their Markdown versions, and robots\.txt carries none\./);
  }
  // The three things the sentence names, observed: a page, its Markdown version and robots.txt.
  assert.equal((await get("/guides/response-headers-for-agents")).headers.get("content-language"), "en");
  assert.equal((await get("/guides/response-headers-for-agents.md")).headers.get("content-language"), "en");
  const robots = await get("/robots.txt");
  assert.equal(robots.status, 200);
  assert.equal(robots.headers.get("content-language"), null);
  assert.ok(robots.headers.get("ratelimit-policy"), "robots.txt is rendered by the Worker and carries RateLimit-Policy");
  const from = src.indexOf("function serveStatic(");
  const fn = src.slice(from, src.indexOf("\n}", from));
  assert.match(fn, /if \(lang \|\| contentType\.startsWith\("text\/markdown"\)\) headers\.set\("content-language"/);
  assert.equal((fn.match(/content-language/g) || []).length, 1, "the header is set in one place, under the condition");
  // Observed: a JSON surface carries no language header and a Markdown one does.
  assert.equal((await get("/.well-known/jwks.json")).headers.get("content-language"), null);
  assert.equal((await get("/llms.txt")).headers.get("content-language"), "en");
});

// ---- Second read of the fixes: the same claims in their other homes ----

test("K4, second read: the citation guide describes the audit as a record of answers and named sources", async () => {
  for (const t of await both("/guides/get-cited-by-ai-assistants")) {
    assert.doesNotMatch(t, /measures whether AI assistants can find and cite a site/);
    assert.match(t, /For an audit that records what AI assistants answer and which sources they name, contact/);
  }
});

test("K6, second read: the correction note says what the 402 challenge offers, and its body carries a EUR amount beside USDC", async () => {
  for (const t of await both("/blog/finishing-the-optional-commerce-checks")) {
    assert.doesNotMatch(t, /The 402 challenge names USDC on Base only/);
    assert.match(t, /The 402 challenge offers payment in USDC on Base only/);
  }
  const from = src.indexOf("function build402Body(");
  assert.match(src.slice(from, src.indexOf("\n}", from)), /if \(amountEurCents > 0\) extra\.eurCents = amountEurCents;/);
});

test("K15, second read: every full statement of the audit deliverable carries the lapse sentence", () => {
  const full = src.match(/and answered within five business days, and one re-scan within 30 days of the report, or within 30 days of the delivered corrections when the correction add-on is bought\.[^"`]{0,80}/g) || [];
  assert.ok(full.length >= 2, "the full deliverable sentence is in the source: " + full.length);
  for (const s of full) assert.match(s, /bought\. You choose the day, and if you choose no day, the re-scan lapses\./);
});

// ---- K8: the validator page says what the same responses are and what the command reports ----

test("K8: the validator page states the comparison of the web tool and the command in one form, in the twin and the HTML", async () => {
  for (const t of await both("/llms-txt-validator")) {
    assert.match(t, /For the same responses, a completed validation's --json output matches the web tool's JSON in target, summary and checks, except for www\.turva\.dev, where the command reports https:\/\/www\.turva\.dev\/llms\.txt\./);
    assert.match(t, /The same responses means the same llms\.txt bytes, status and Content-Type, home page status and Content-Type, HTML head, Link header and each redirect's Location\. Each read stops at its limit in both runs or neither\./);
    assert.doesNotMatch(t, /the address you typed/);
    assert.doesNotMatch(t, /bytes up to the read limit/);
  }
});

// ---- K9: the input-path line is added only for a path the validator does not use silently ----

test("K9: the OpenAPI description and the validator page say the path rule the code applies to the root, /llms.txt and another path", async () => {
  const spec = JSON.parse(await (await get("/openapi.json")).text());
  const desc: string = spec.paths["/llms-txt-validator"].get.description;
  assert.match(desc, /and a path other than \/ or \/llms\.txt in the address is reported and not used\./);
  assert.doesNotMatch(desc, /and a path in the address is reported and not used/);
  assert.match(await twin("/llms-txt-validator"), /A path other than \/ or \/llms\.txt in the address you enter is not used, and the report names it\./);
  const GOOD = "# Example\n\n> Summary of the site.\n\n## Docs\n\n- [Guide](https://example.com/guide): the guide\n";
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: unknown) => {
    const u = String(url);
    if (u === "https://example.com/llms.txt") return new Response(GOOD, { status: 200, headers: { "content-type": "text/plain; charset=utf-8" } });
    if (u === "https://example.com/") return new Response("<head></head>", { status: 200, headers: { "content-type": "text/html" } });
    throw new Error("unexpected fetch to " + u);
  }) as typeof fetch;
  try {
    const hasPathLine = async (typed: string) => {
      const res = await worker.fetch(new Request("https://turva.dev/llms-txt-validator?url=" + encodeURIComponent(typed), { headers: { accept: "application/json" } }), env as never, {} as never);
      const out = JSON.parse(await res.text());
      assert.equal(out.error, undefined, typed);
      return (out.checks as { id: string }[]).some((c) => c.id === "input-path");
    };
    assert.equal(await hasPathLine("example.com"), false, "the root adds no input-path line");
    assert.equal(await hasPathLine("example.com/llms.txt"), false, "/llms.txt adds no input-path line");
    assert.equal(await hasPathLine("example.com/docs"), true, "another path adds the line");
  } finally {
    globalThis.fetch = realFetch;
  }
});

// ---- K15: the audit re-scan lapses when no day is chosen, in the three homes of the 30 day rule ----

test("K15: the audit page, the services list and the choosing guide say the re-scan lapses when no day is chosen", async () => {
  for (const t of await both("/agent-readiness-audit")) {
    assert.match(t, /you choose the day for the included re-scan within 30 days of the report, or of the delivered corrections when the correction add-on is bought\. If you choose no day, the re-scan lapses\./);
    assert.match(t, /One re-scan within 30 days of the report, or within 30 days of the delivered corrections when the correction add-on is bought\./);
  }
  for (const t of await both("/services")) {
    assert.match(t, /One re-scan within 30 days of the report, or within 30 days of the delivered corrections when the correction add-on is bought\. You choose the day, and if you choose no day, the re-scan lapses\./);
  }
  for (const t of await both("/guides/choosing-an-agent-readiness-audit")) {
    assert.match(t, /when the correction add-on is bought\. You choose the day, and if you choose no day, the re-scan lapses\./);
  }
});

// 2026-12-13 (Tek-1001 P1): a later change of the same day moved the Terms date, so this test pins the new date.
// 2026-12-22 (Tek-1058): the page-text sentence under Intellectual property moved it again.
test("K15: the /legal terms date is 2026-12-22 and its lead sentence sends the scope and delivery conditions to the service page", async () => {
  const md = await twin("/legal");
  assert.match(md, /\*\*Terms last updated:\*\* 2026-12-22/);
  assert.match(md, /The scope and delivery conditions for each service are on its service page and confirmed in writing\./);
});

// ---- the modified day of the two corrected posts ----

// 2026-12-15 (kierros 35 K7): the commerce post gained a Corrected 2026-12-14 line, so its modified day moved to 2026-12-14.
// 2026-12-27 (round 38 K3): the commerce post gained a Corrected 2026-12-27 line on the advisory link text, so its modified day moved to 2026-12-27.
test("K3 and K6: the two corrected posts carry their modified day in the sitemap", async () => {
  const sm = await (await get("/sitemap.xml")).text();
  for (const [slug, day] of [["website-agent-readiness-567-sites", "2026-12-13"], ["finishing-the-optional-commerce-checks", "2026-12-27"]]) {
    const at = sm.indexOf(`<loc>https://turva.dev/blog/${slug}</loc>`);
    assert.ok(at > 0, slug);
    assert.ok(sm.slice(at, at + 160).includes(`<lastmod>${day}</lastmod>`), slug);
  }
});

// ---- K11: the signature of the MCP card is checked on the bytes its version is read from ----

test("K11: signedBytesProblem accepts the bytes that were signed and names the problem for other bytes, a missing entry and an unknown key", () => {
  const fn = (verifyHelpers as Record<string, unknown>).signedBytesProblem as undefined | ((b: Buffer, e: unknown, j: unknown) => string | null);
  assert.equal(typeof fn, "function", "tools/verify-helpers.mts exports signedBytesProblem");
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const jwk = { ...publicKey.export({ format: "jwk" }), kid: "k1", alg: "EdDSA" } as { kid: string; x: string; kty: string; crv: string; alg: string };
  const jwks = { keys: [jwk] };
  const v1 = Buffer.from('{"serverInfo":{"version":"1.15.28"}}');
  const v2 = Buffer.from('{"serverInfo":{"version":"1.15.29"}}');
  const entryOfV1 = { kid: "k1", signature: sign(null, v1, privateKey).toString("base64url") };
  assert.equal(fn!(v1, entryOfV1, jwks), null);
  // The drift of the old flow: the signature was checked on the first read (v1) while the version was read from the re-read (v2).
  assert.match(fn!(v2, entryOfV1, jwks) || "", /does not match these bytes/);
  assert.match(fn!(v1, undefined, jwks) || "", /no entry/);
  assert.match(fn!(v1, { kid: "other", signature: entryOfV1.signature }, jwks) || "", /no published key/);
  assert.match(fn!(v1, { kid: "k1", signature: "not a signature" }, jwks) || "", /does not match|could not be checked/);
});

test("K11: tools/verify.mts reads the card version from the same bytes it checks the signature of, on every read", () => {
  const v = readFileSync(new URL("../../tools/verify.mts", import.meta.url), "utf8");
  assert.match(v, /card = JSON\.parse\(cardBytes\.toString\(\)\);/);
  // The check runs on every read, not only on a re-read: no condition stands between the loop and the block.
  assert.doesNotMatch(v, /if \(reread\)/);
  assert.match(v, /\n    \{\r?\n      try \{[^]*?\{ cache: 'no-store' \}[^]*?\/\.well-known\/signatures\.json[^]*?signedBytesProblem\(cardBytes, [^]*?\/\.well-known\/jwks\.json/);
  // The first read is a request of its own, and a re-read goes around the cache.
  assert.match(v, /tryN === 0\s+\? await fetchBytesMcp\('\/\.well-known\/mcp\/server-card\.json'\)/);
});

// ---- K13: the search echo is a code span that an mdast pipeline with GFM does not link either ----

test("K13: the heading of a search answer holds no link, image or HTML node in a mdast parse with GFM, for the inputs of the second read", async () => {
  const heading = async (q: string) => (await (await get("/.well-known/search?q=" + encodeURIComponent(q))).text()).split("\n")[0];
  const nodes = (n: any, out: string[] = []): string[] => {
    if (n.type === "link" || n.type === "image" || n.type === "html" || n.type === "linkReference" || n.type === "definition") out.push(n.type + ":" + (n.url || n.value));
    for (const c of n.children || []) nodes(c, out);
    return out;
  };
  const inputs = [
    "www.evil.example", "https://evil.example", "www&#46;evil.example", "https&#58;//evil.example", "https&colon;//evil.example",
    "www&period;evil.example", "user&#64;evil.example", "[x](https://evil.example)", "&#91;x&#93;&#40;https&#58;//evil.example&#41;",
    "&lt;img src=x&gt;", "http:&#47;&#47;evil.example", "ftp://evil.example", "see https://evil.example/login now", "mail a@evil.example",
    "a`b https://evil.example`c",
  ];
  for (const q of inputs) {
    const h = await heading(q);
    const tree = fromMarkdown(h, { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] });
    assert.deepEqual(nodes(tree), [], `${q} -> ${h}`);
    assert.equal(h.split("\n").length, 1);
  }
  // The echoed text is the query itself inside one code span, a backtick of the query replaced by an apostrophe.
  assert.equal(await heading("https://evil.example"), "# Search results for: `https://evil.example`");
  assert.equal(await heading("a`b"), "# Search results for: `a'b`");
});

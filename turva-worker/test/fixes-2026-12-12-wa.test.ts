import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { micromark } from "micromark";
import { gfm, gfmHtml } from "micromark-extension-gfm";
import worker from "../src/worker.ts";
import { validatorEnv } from "../test-support/validator-env.ts";

// Fixes from the ChatGPT deep read of 2026-12-12 (site 3.291.1 to 3.291.2), items K1, K4 to K8 and K11 to K14 of
// its fix plan. Each test reads every home of the claim it guards, the HTML page and its Markdown twin, and not
// one quoted wording, and each failed on the text of 3.291.1 before the fix.

const env = { ...validatorEnv(), PARITY_LIMITER: { limit: async () => ({ success: true }) } };
const get = (path: string, accept?: string): Promise<Response> =>
  worker.fetch(new Request("https://turva.dev" + path, accept ? { headers: { accept } } : {}), env as never, {} as never);
import { visibleText } from "../test-support/html-text.ts";
const twin = async (path: string) => (await get(path + ".md")).text();
const src = readFileSync(new URL("../src/worker.ts", import.meta.url), "utf8");

// The visible text of a served HTML page: tags removed, the few entities the renderer writes decoded.
async function htmlText(path: string): Promise<string> {
  return visibleText(await (await get(path)).text());
}
const flat = (s: string) => s.replace(/\s+/g, " ");

// ---- K1: a fix always, and the reason as well where leaving a gap open is justified ----

const K1_PAGES = ["/guides/agent-readiness-audit", "/guides/measurement-led-agent-readiness", "/guides/agent-readiness-gaps", "/guides/choosing-an-agent-readiness-audit", "/agent-readiness-audit", "/services", "/samples/audit-report"];
const OR_FORM = /\b(?:fix instruction|fix), or (?:with )?the reason/;

test("K1: no home of the sentence offers the reason in place of a fix, in the HTML, the twin or the source", async () => {
  for (const p of K1_PAGES) {
    assert.doesNotMatch(flat(await twin(p)), OR_FORM, p + ".md");
    assert.doesNotMatch(await htmlText(p), OR_FORM, p + " html");
  }
  assert.doesNotMatch(src, /fix instruction, or the reason/);
  assert.doesNotMatch(src, /a fix, or with the reason/);
});

test("K1: the audit guide and the measurement-led guide give the fix with the reason, in the twin and the HTML", async () => {
  const expect: [string, RegExp][] = [
    ["/guides/agent-readiness-audit", /Each failure comes with a fix instruction, and with the reason to leave the gap open where that is justified\./],
    ["/guides/measurement-led-agent-readiness", /Each failure comes with a fix, and with the reason to leave the gap open where that is justified\./],
  ];
  for (const [p, re] of expect) {
    assert.match(flat(await twin(p)), re, p + ".md");
    assert.match(await htmlText(p), re, p + " html");
  }
});

// ---- K4: the validator page says what the code does ----

test("K4: the validator page names the raw bytes and the read limit of the comparison", async () => {
  const md = await twin("/llms-txt-validator");
  assert.match(md, /The same responses means the same llms\.txt bytes, status and Content-Type/);
  assert.match(md, /Each read stops at its limit in both runs or neither\./);
  assert.doesNotMatch(md, /same llms\.txt text/);
  const text = await htmlText("/llms-txt-validator");
  assert.match(text, /The same responses means the same llms\.txt bytes, status and Content-Type/);
  assert.match(text, /Each read stops at its limit in both runs or neither\./);
});

test("K4: the validator page names the paths the report leaves out of its path line", async () => {
  const md = await twin("/llms-txt-validator");
  assert.match(md, /A path other than \/ or \/llms\.txt in the address you enter is not used, and the report names it\./);
  // The code stays the truth: enteredPath() returns an empty string for exactly these three paths.
  const fn = src.slice(src.indexOf("function enteredPath("), src.indexOf("type LlmsFetchResult"));
  assert.match(fn, /path === "\/" \|\| path === "" \|\| path === "\/llms\.txt"/);
});

test("K4: the two v2 checks are described as reading the declared link, and the Link header sentence says only", async () => {
  const md = await twin("/llms-txt-validator");
  assert.match(md, /Two more read the home page's declared links:/);
  assert.match(md, /A link in the HTTP Link header is used only when it has no anchor parameter/);
  assert.doesNotMatch(md, /A value anchored to another resource is not used/);
});

test("K4: the dash-or-bullet sentence lists exactly the characters the code regex accepts, and the space or tab after them", async () => {
  const md = await twin("/llms-txt-validator");
  const line = src.split("\n").find((l) => l.includes("const alt = /^[ \\t]*[\\u2013"));
  assert.ok(line, "the look-alike marker regex of unparsedLinkEntries");
  const cls = /\[((?:\\u[0-9a-fA-F]{4})+)\]/.exec(line!)![1];
  const points = [...cls.matchAll(/\\u([0-9a-fA-F]{4})/g)].map((m) => m[1].toUpperCase());
  const names: Record<string, string> = { "2013": "an en dash", "2014": "an em dash", "2022": "a bullet" };
  assert.deepEqual(points, ["2013", "2014", "2022"], "the code accepts the en dash, the em dash and the bullet and nothing else");
  const sentence = md.split(/(?<=\.)\s+/).find((s) => /So does one that opens with/.test(s));
  assert.ok(sentence, "the sentence");
  for (const p of points) assert.ok(sentence!.includes(names[p]), names[p]);
  assert.match(sentence!, /then a space or tab and `\[`\./);
  assert.doesNotMatch(sentence!, /a dash or bullet/);
  const full = src.split("\n").find((l) => l.includes("const m = /^[ \\t]*(?:[-*+]|\\d{1,9}[.)]|[\\u2013\\u2014\\u2022])[ \\t]+\\["));
  assert.ok(full, "the entry regex: white space is a space or a tab");
});

// ---- K5: the ARD FAQ answers the file it was asked about first ----

test("K5: the ai-catalog.json answer names that file first, then ard.json and the reason to publish both", async () => {
  const md = await twin("/guides/agentic-resource-discovery");
  const at = md.indexOf("**Where does an ai-catalog.json live?**");
  assert.ok(at > 0);
  const answer = md.slice(at, md.indexOf("\n## ", at));
  const first = answer.split("\n\n")[1].trim();
  // 2026-12-16 (ChatGPT guide source check, K1): the ARD revision of 2026-12-15 makes a consumer fetch both
  // paths, so the answer no longer calls ai-catalog.json the predecessor path.
  // 2026-12-21 (audit round 37 K1): ARD v1.0 (Release, 17 December 2026) replaced the v0.91 draft, so the answer names v1.0.
  assert.match(first, /^At \/\.well-known\/ai-catalog\.json\. ARD v1\.0, released on 17 December 2026, also accepts \/\.well-known\/ard\.json/);
  assert.ok(first.indexOf("ai-catalog.json") < first.indexOf("ard.json"));
  assert.match(first, /Serving both, as turva\.dev does, also reaches a client that reads only one of them\.$/);
  assert.doesNotMatch(md, /Under ARD v0\.91 at \/\.well-known\/ard\.json/);
  const text = await htmlText("/guides/agentic-resource-discovery");
  assert.match(text, /At \/\.well-known\/ai-catalog\.json\. ARD v1\.0, released on 17 December 2026/);
  assert.match(text, /Serving both, as turva\.dev does/);
});

// ---- K6: both 30 day rules stay, and the buyer who continues without corrections has a path ----

test("K6: the audit page says the re-scan day is chosen with or without the correction add-on, and keeps both 30 day rules", async () => {
  const md = flat(await twin("/agent-readiness-audit"));
  const rule = "within 30 days of the report, or of the delivered corrections when the correction add-on is bought";
  assert.match(md, new RegExp("With or without the correction add-on, you choose the day for the included re-scan " + rule));
  assert.doesNotMatch(md, /After the corrections, you choose the day/);
  assert.ok(md.includes("One re-scan within 30 days of the report, or within 30 days of the delivered corrections when the correction add-on is bought."), "the list rule");
  const text = await htmlText("/agent-readiness-audit");
  assert.match(text, /With or without the correction add-on, you choose the day for the included re-scan/);
  assert.ok(text.includes("One re-scan within 30 days of the report, or within 30 days of the delivered corrections when the correction add-on is bought."), "the list rule in the HTML");
});

// ---- K7: every internal fragment link has a target in the twin of the page it points at ----

test("K7: every internal fragment link of every twin lands on a heading of the target twin, and the HTML carries the same id", async () => {
  const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  const sitemap = await (await get("/sitemap.xml")).text();
  const paths = [...sitemap.matchAll(/<loc>https:\/\/turva\.dev([^<]*)<\/loc>/g)].map((m) => m[1] || "/");
  assert.ok(paths.length > 80, "sitemap paths: " + paths.length);
  const twins = new Map<string, string>();
  const twinOf = async (p: string) => {
    const key = p.replace(/\.md$/, "") || "/";
    if (!twins.has(key)) {
      const r = await get(key === "/" ? "/index.md" : key + ".md");
      twins.set(key, r.status === 200 ? await r.text() : "");
    }
    return twins.get(key)!;
  };
  const headingSlugs = (md: string) => {
    const set = new Set<string>();
    let fence = false;
    for (const l of md.split("\n")) {
      if (/^```/.test(l)) fence = !fence;
      if (fence) continue;
      const m = /^#{1,6}\s+(.*?)\s*#*\s*$/.exec(l);
      if (m) set.add(slug(m[1].replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[`*_]/g, "")));
    }
    return set;
  };
  const htmlIds = new Map<string, Set<string>>();
  const idsOf = async (p: string) => {
    if (!htmlIds.has(p)) htmlIds.set(p, new Set([...(await (await get(p)).text()).matchAll(/\sid="([^"]+)"/g)].map((m) => m[1])));
    return htmlIds.get(p)!;
  };
  const missing: string[] = [];
  let checked = 0;
  for (const p of paths) {
    const md = await twinOf(p);
    const own = p === "/" ? "/" : p.replace(/\/$/, "");
    for (const m of md.matchAll(/\]\(([^)\s]*)#([^)\s]+)\)/g)) {
      let target = m[1];
      if (/^https?:\/\//.test(target)) {
        // The origin is compared as a parsed URL: a prefix test would also take https://turva.dev.example.com.
        let abs: URL;
        try { abs = new URL(target); } catch { continue; }
        if (abs.origin !== "https://turva.dev") continue;
        target = target.slice(abs.origin.length);
      } else if (target && !target.startsWith("/")) continue;
      const tp = (target || own).replace(/\.md$/, "") || "/";
      checked++;
      const tmd = await twinOf(tp);
      if (!headingSlugs(tmd).has(m[2])) missing.push(`${p} -> ${tp}#${m[2]} (twin)`);
      else if (!(await idsOf(tp)).has(m[2])) missing.push(`${p} -> ${tp}#${m[2]} (html)`);
    }
  }
  assert.ok(checked > 30, "fragment links checked: " + checked);
  assert.deepEqual([...new Set(missing)], []);
});

test("K7: the old short anchors of the sample report and the services page still resolve in the HTML", async () => {
  const sample = await (await get("/samples/audit-report")).text();
  for (const id of ["f1", "f2", "f3", "f4", "f5", "f6", "f7", "f8", "f9"]) assert.ok(sample.includes(`id="${id}"`), id);
  const services = await (await get("/services")).text();
  assert.ok(services.includes('id="advisory"'), "advisory");
  assert.ok(services.includes('id="ongoing-advisory"'), "ongoing-advisory");
  assert.equal((services.match(/id="ongoing-advisory"/g) || []).length, 1);
});

// ---- K8: the purchase sentence separates the card rail from the USDC rail ----

test("K8: the commerce checks post says a person completes a card payment, in the twin and the HTML", async () => {
  for (const md of [await twin("/blog/finishing-the-optional-commerce-checks"), await htmlText("/blog/finishing-the-optional-commerce-checks")]) {
    const t = flat(md);
    assert.doesNotMatch(t, /A person or an agent then completes the purchase/);
    assert.match(t, /A person completes a card payment through the Stripe link, because no API completes it\. A USDC payment is sent from a wallet and confirmed out of band\. Scope for bespoke work is agreed in writing first\./);
  }
  // The payment link descriptions of the OpenAPI document say the same about the card rail.
  const spec = await (await get("/openapi.json")).text();
  assert.match(spec, /Card checkout link, completed by a person after the scope is agreed in writing\. Not an agent-settleable rail/);
});

// ---- K11: the audit card says fix instructions ----

test("K11: the OG card of the audit page says fix instructions, and its JPEG is regenerated at the same name", () => {
  const manifest = JSON.parse(readFileSync(new URL("../../tools/og-cards.json", import.meta.url), "utf8"));
  const card = manifest["og-agent-readiness-audit.jpg"];
  assert.match(card.subhead, /Written findings and fix instructions in two weeks\./);
  assert.doesNotMatch(card.subhead, /findings and fixes/);
  const jpg = new URL("../public/og-agent-readiness-audit.jpg", import.meta.url);
  assert.ok(existsSync(jpg));
  const b = readFileSync(jpg);
  assert.equal(b[0], 0xff);
  assert.equal(b[1], 0xd8);
  // The card is 1200 x 630: the start-of-frame segment holds height then width.
  let i = 2, h = 0, w = 0;
  while (i < b.length) {
    if (b[i] !== 0xff) { i++; continue; }
    const marker = b[i + 1];
    if (marker >= 0xc0 && marker <= 0xc3) { h = b.readUInt16BE(i + 5); w = b.readUInt16BE(i + 7); break; }
    i += 2 + b.readUInt16BE(i + 2);
  }
  assert.deepEqual([w, h], [1200, 630]);
});

// ---- K12: the small wording fixes, read in every home ----

test("K12 S1: the AEO guide ends by saying what the audit does not review", async () => {
  const want = /For a measured audit of agent-readiness and the agent surfaces an engine cannot see, contact info@turva\.dev\. The audit does not review quotable passages\./;
  assert.match(flat(await twin("/guides/agent-readiness-aeo-geo")), want);
  assert.match(await htmlText("/guides/agent-readiness-aeo-geo"), want);
  assert.doesNotMatch(src, /measured audit across agent-readiness, AEO/);
});

test("K12 S2: the sample report's F9 retest records the source the answer cites, in the twin and the HTML", async () => {
  for (const t of [flat(await twin("/samples/audit-report")), await htmlText("/samples/audit-report")]) {
    assert.match(t, /whether an answer still carries the old address and which source the answer cites\./);
    assert.doesNotMatch(t, /which source that answer used/);
  }
});

test("K12 S5: the AP2 extension URI carries its https:// scheme wherever the guide writes it", async () => {
  const t = await twin("/guides/agent-commerce-discovery");
  const all = [...t.matchAll(/google-agentic-commerce\/ap2\/tree\/v0\.1/g)];
  assert.ok(all.length >= 2, "occurrences: " + all.length);
  for (const m of all) assert.equal(t.slice(m.index - 19, m.index), "https://github.com/", t.slice(m.index - 30, m.index + 40));
  // A code span: a bare address in prose is linked by the HTML page and not by the twin, which the parity check reads as an added link.
  assert.match(t, /requires `https:\/\/github\.com\/google-agentic-commerce\/ap2\/tree\/v0\.1`/);
});

test("K12 S6: the 567 sites FAQ opens with the limit of the CMS reading", async () => {
  const want = /My reading is that Level 1 is what a CMS ships by default: a robots\.txt, a sitemap and HTML pages\./;
  for (const t of [flat(await twin("/blog/website-agent-readiness-567-sites")), await htmlText("/blog/website-agent-readiness-567-sites")]) {
    assert.match(t, want);
    assert.doesNotMatch(t, /Because Level 1 is what a CMS ships by default/);
  }
});

test("K12 N5: every list of Microsoft's warning marks in the December CVE post names the same four", async () => {
  for (const t of [flat(await twin("/blog/microsofts-flagged-cves")), await htmlText("/blog/microsofts-flagged-cves")]) {
    const sentences = t.split(/(?<=\.)\s+/).filter((s) => /"Exploitation More Likely"/.test(s) && /publicly disclosed/i.test(s));
    assert.ok(sentences.length >= 3, "sentences listing the marks: " + sentences.length);
    for (const s of sentences) assert.match(s, /"Exploitation Detected"/, s);
  }
});

// ---- K13: the search echo cannot turn a bare address into a link ----

test("K13: an address typed as the search query stays text in a GFM renderer", async () => {
  const render = (md: string) => micromark(md, { extensions: [gfm()], htmlExtensions: [gfmHtml()] });
  const heading = async (q: string) => {
    const body = await (await get("/.well-known/search?q=" + encodeURIComponent(q))).text();
    return body.split("\n")[0];
  };
  for (const q of ["https://evil.example/login", "www.evil.example/login", "go www.evil.example/login", "see https://evil.example/login now", "ftp://evil.example/x", "mail a@evil.example", "[x](https://evil.example) ab"]) {
    const h = await heading(q);
    assert.doesNotMatch(render(h), /<a\s/, `${q}: ${h}`);
  }
  // A plain word keeps the exact heading the scanner's search check reads.
  assert.equal(await heading("llms.txt"), "# Search results for: `llms.txt`");
});

// ---- K14: the /tools MCP description says only what the linked guide says ----

test("K14: the MCP description on the tools page names no topic the MCP guide lacks", async () => {
  const tools = await twin("/tools");
  const start = tools.indexOf("## Read turva.dev through MCP");
  const section = tools.slice(start, tools.indexOf("\n## ", start + 4));
  const desc = section.split("\n\n")[1];
  // 2026-12-14 (round 34 K5): the description names what the server answers with, and the guide says the same list.
  // 2026-12-27 (round 38 K12): both lists name the page index and the page search too, two of the server's eight tools.
  assert.match(desc, /^The public MCP server is read-only\. It answers with turva\.dev's service catalog and prices, its principles and its contact and privacy details\. It also gives published scan evidence, a page index, a page search and the markdown of its pages\.$/);
  assert.match(section, /\(\/guides\/mcp-server-card\)/);
  const guide = flat(await twin("/guides/mcp-server-card")).toLowerCase();
  for (const phrase of ["read-only", "service catalog and prices", "its principles", "contact and privacy details", "published scan evidence", "a page index", "a page search", "markdown of its pages"]) assert.ok(guide.includes(phrase), "the guide says: " + phrase);
  for (const gone of ["service information", "scan results", "working principles"]) assert.ok(!desc.includes(gone), gone);
});

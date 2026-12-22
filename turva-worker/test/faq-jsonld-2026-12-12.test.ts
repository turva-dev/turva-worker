import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "../src/worker.ts";

// 2026-12-12 (Tek-997, site 3.291.3). Site 3.291.2 shipped a /services FAQ answer with a Markdown link, so the FAQPage JSON-LD
// answer differed from the visible text; only the live verify compared the two. This test makes the same comparison offline for
// every page that publishes a FAQ. The pages are enumerated from the served sitemap and each page's Markdown twin (a twin with a
// "Frequently asked" section publishes a card), so a new FAQ page is covered without editing this file.

const env = { PARITY_LIMITER: { limit: async () => ({ success: true }) } };
const get = (path: string): Promise<Response> => worker.fetch(new Request("https://turva.dev" + path), env, {});

// Copied from turva-worker/tools/verify.mts lines 1512 to 1529 (twDecode, twSquash, twHtml) so the comparison is the same one.
const TW_ENTITIES: Record<string, string> = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'", "&#x27;": "'" };
const twDecode = (s: string) => s.replace(/&(?:amp|lt|gt|quot|#39|#x27);/g, (m) => TW_ENTITIES[m]);
const twSquash = (s: string) => s.replace(/https?:\/\//g, "").replace(/\s+/g, " ").replace(/ ([,.;:])/g, "$1").trim();
const twHtml = (s: string) => twSquash(twDecode(s.replace(/<span class="nb">([^<]*)<\/span>/g, "$1").replace(/<[^>]+>/g, " ")));

type FaqLdNode = { "@type"?: string; mainEntity?: { name: string; acceptedAnswer?: { text?: string } }[]; "@graph"?: FaqLdNode } | FaqLdNode[] | null | undefined;

// Copied from verify.mts lines 3433 to 3446 (faqNodes).
const faqNodes = (html: string): { q: string; a: string }[] => {
  const out = [] as { q: string; a: string }[];
  for (const m of html.matchAll(/<script type="application\/ld\+json">\s*([\s\S]*?)\s*<\/script>/g)) {
    let j;
    try { j = JSON.parse(m[1].replace(/<\\\/script/g, "</script")); } catch { continue; }
    const walk = (n: FaqLdNode) => {
      if (Array.isArray(n)) { n.forEach(walk); return; }
      if (!n || typeof n !== "object") return;
      if (n["@type"] === "FAQPage") for (const q of n.mainEntity || []) out.push({ q: twSquash(q.name), a: twSquash((q.acceptedAnswer || {}).text || "") });
      if (n["@graph"]) walk(n["@graph"]);
    };
    walk(j);
  }
  return out;
};

async function faqPaths(): Promise<string[]> {
  const sitemap = await (await get("/sitemap.xml")).text();
  const paths = [...sitemap.matchAll(/<loc>https:\/\/turva\.dev([^<]*)<\/loc>/g)].map((m) => m[1] || "/");
  assert.ok(paths.length > 30, `sitemap paths (${paths.length})`);
  const out: string[] = [];
  for (const p of paths) {
    const r = await get(p === "/" ? "/index.md" : p + ".md");
    if (r.status !== 200) continue;
    const md = (await r.text()).replace(/\r\n/g, "\n");
    if (/\n## Frequently asked\n/.test(md)) out.push(p);
  }
  return out;
}

test("every page that publishes a FAQ shows exactly the questions and answers its FAQPage JSON-LD carries", async () => {
  const paths = await faqPaths();
  assert.ok(paths.length >= 10, `pages publishing a FAQ, enumerated from the twins (${paths.length})`);
  assert.ok(paths.includes("/services"), "/services is among them");
  const failures: string[] = [];
  for (const p of paths) {
    const page = await (await get(p)).text();
    const cards = [...page.matchAll(/<div class="faq">([\s\S]*?)<\/div>/g)];
    if (cards.length !== 1) { failures.push(`${p}: exactly one FAQ card (saw ${cards.length})`); continue; }
    const vis = [...cards[0][1].matchAll(/<p class="q"[^>]*>([\s\S]*?)<\/p>\s*<p>([\s\S]*?)<\/p>/g)].map((m) => ({ q: twHtml(m[1]), a: twHtml(m[2]) }));
    const jl = faqNodes(page);
    if (jl.length === 0) failures.push(`${p}: no FAQPage JSON-LD`);
    if (JSON.stringify(vis.map((x) => x.q)) !== JSON.stringify(jl.map((x) => x.q))) failures.push(`${p}: questions on the page differ from the FAQPage`);
    for (const n of jl) if (!vis.some((v) => v.q === n.q && v.a === n.a)) failures.push(`${p}: answer differs from the visible text :: ${n.q}`);
  }
  assert.deepEqual(failures, []);
});

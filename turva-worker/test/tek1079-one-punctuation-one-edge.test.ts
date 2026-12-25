import { test } from "node:test";
import assert from "node:assert/strict";
import { DomUtils, parseDocument } from "htmlparser2";
import { selectAll } from "css-select";
import worker from "../src/worker.ts";
import { OPEN, visit } from "../test-support/browser.ts";

// Tek-1079 (2026-12-25): the comparison of the design system with the whole site found five places where a few pages or texts did not
// follow what all the others do, and these tests hold the next text to the same. The first test reads every page of the sitemap and the
// 404 page: the text with the code left out, the title, the descriptions, the structured data and the Markdown. It also reads robots.txt,
// the feed, the skills, and every address that the OpenAPI description lists for GET without a parameter in its path. The answers of the
// two forms and of a search with a query are not read here. Every test here fails on 3.316.9.

type Node = Parameters<typeof DomUtils.textContent>[0] & { name?: string; attribs?: Record<string, string>; parent?: Node | null };
const get = (path: string, accept = "*/*"): Promise<Response> => worker.fetch(new Request("https://turva.dev" + path, { headers: { accept } }), OPEN as never, {} as never);
const text = (n: Node) => DomUtils.textContent(n).replace(/\s+/g, " ").trim();

/** Every page of the sitemap that is an HTML page. */
async function pages(): Promise<[string, string][]> {
  const paths = [...(await (await get("/sitemap.xml")).text()).matchAll(/<loc>https:\/\/turva\.dev([^<]*)<\/loc>/g)].map((m) => m[1] || "/");
  const all = await Promise.all(paths.filter((p) => p !== "/auth.md").map(async (p) => [p, await (await get(p, "text/html")).text()] as [string, string]));
  assert.ok(all.length > 90, `${all.length} pages`);
  return all;
}

/** The text of a page with code, scripts and styles left out. */
function prose(html: string): Node {
  const document = parseDocument(html) as unknown as Node;
  for (const n of selectAll("pre,code,script,style,svg", document as never)) DomUtils.removeElement(n);
  return document;
}

// A semicolon with anything after it but the parameter of a header value, as in "text/html; charset=utf-8".
const JOINED = /;\s+(?![\w-]+=)\S/;
/** Every string of a JSON value, at any depth. */
const strings = (v: unknown): string[] => typeof v === "string" ? [v] : v && typeof v === "object" ? Object.values(v).flatMap(strings) : [];

test("a sentence of a page, of its description or of a machine-readable text does not go on after a semicolon", async () => {
  const off: string[] = [], twins = new Set<string>();
  // Inline code is not a sentence, and neither is the name of a character in a feed ("&amp;").
  const look = (where: string, value: string) => { const v = value.replace(/`[^`\n]*`|&#?\w+;/g, "x"), m = JOINED.exec(v); if (m) off.push(`${where}: ${v.slice(Math.max(0, m.index - 60), m.index + 60).replace(/\s+/g, " ")}`); };
  const all = await pages(), missing = await get("/no-such-page", "text/html"), missingMarkdown = await get("/no-such-page", "text/markdown");
  assert.deepEqual([missing.status, missingMarkdown.status, missingMarkdown.headers.get("content-type")], [404, 404, "text/markdown; charset=utf-8"]);
  look("/no-such-page as Markdown", await missingMarkdown.text());
  for (const [path, html] of [...all, ["/no-such-page", await missing.text()]]) {
    const twin = /<link rel="alternate" href="https:\/\/turva\.dev([^"]+)" type="text\/markdown"/.exec(html);
    if (twin) twins.add(twin[1]);
    const page = prose(html), seen = selectAll("title,body", page as never) as unknown as Node[];
    assert.deepEqual(seen.map((n) => n.name), ["title", "body"], path);
    for (const n of seen) look(path, text(n));
    for (const n of selectAll("meta[content],[alt],[aria-label],[title],[placeholder]", page as never) as unknown as Node[]) for (const name of ["content", "alt", "aria-label", "title", "placeholder"]) look(`${path} ${name}`, n.attribs![name] ?? "");
    for (const [, data] of html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)) for (const s of strings(JSON.parse(data))) look(path + " JSON-LD", s);
  }
  const spec = JSON.parse(await (await get("/openapi.json")).text()) as { paths: Record<string, { get?: unknown }> };
  const skills = JSON.parse(await (await get("/.well-known/agent-skills/index.json")).text()) as { skills: { url: string }[] };
  const read = new Set(["/openapi.json", "/llms.txt", "/auth.md", "/ai.txt", "/robots.txt", "/blog/feed.xml", "/.well-known/signatures.json", ...skills.skills.map((s) => new URL(s.url, "https://turva.dev").pathname),
    ...Object.keys(spec.paths).filter((p) => spec.paths[p].get && !p.includes("{"))]);
  assert.ok(read.size > 30 && skills.skills.length > 1, `${read.size} machine-readable texts, ${skills.skills.length} skills`);
  // A page whose Markdown is not found here would pass unread.
  assert.equal(twins.size, all.length);
  for (const path of new Set([...read, ...twins])) {
    const res = await get(path);
    assert.ok(res.ok || !(twins.has(path) || path === "/blog/feed.xml"), `${path} answers ${res.status}`);
    const type = res.headers.get("content-type") || "";
    if (/text\/html|image\/|octet-stream/.test(type)) continue;
    // A line of code in the Markdown of a page starts with four spaces.
    const body = twins.has(path) ? (await res.text()).replace(/^ {4}.*$/gm, "") : await res.text();
    for (const s of /json/.test(type) ? strings(JSON.parse(body)) : body.split(/\n(?=\s*(?:[-*#>|]|$))/)) look(path, s.replace(/\s+/g, " "));
  }
  assert.deepEqual(off, []);
});

test("an item of a list ends with a full stop or another end mark, unless it holds only links, is a label with its value or ends in an address", async () => {
  const off: string[] = [];
  let items = 0, marked = 0;
  // A label with its value has no address in the middle of the value: "As an agent: GET https://... with Accept: ..." is a sentence.
  const goesOn = /https?:\/\/\S+ \S/;
  // The sample report on the home page is a picture of a report with a reading on each row.
  for (const [path, html] of await pages()) for (const li of selectAll("main li:not(.rcard li)", parseDocument(html)) as unknown as Node[]) {
    // An item that holds a list of its own is read without it.
    const own = (DomUtils.getChildren(li as never) as unknown as Node[]).filter((n) => !/^[ou]l$/.test(n.name || ""));
    const line = own.map((n) => DomUtils.textContent(n)).join("").replace(/\s+/g, " ").trim();
    const parts = own.filter((n) => text(n));
    if (parts.every((n) => n.name === "a" || text(n) === ",")) continue;
    items++;
    if (/[.!?:]["')\]]*$/.test(line) || /(?:https?:\/\/\S+|[a-z0-9.-]+\.[a-z]{2,}(?:\/\S*)?)$/.test(line) || (/^[A-Z][^.:]{1,40}: [^.]+(?:\.[^.]+)*$/.test(line) && !goesOn.test(line))) continue;
    off.push(path + ": " + line.slice(0, 80));
  }
  // The Markdown of a page: an item with the words of an item of the page has its end mark too, and an item with words of its own
  // follows the same rule (AG6 of the Antigravity run of 2026-12-25).
  for (const [path, html] of await pages()) {
    const same = new Set((selectAll("main li", parseDocument(html)) as unknown as Node[]).map(text));
    for (const [, raw] of (await (await get(path, "text/markdown")).text()).matchAll(/^- (.+)$/gm)) {
      const line = raw.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[`*]/g, "").replace(/\s+/g, " ").trim();
      marked++;
      if (!/[.!?:]["')\]]*$/.test(line) && (same.has(line + ".") || goesOn.test(line))) off.push(`${path} as Markdown: ${line.slice(0, 80)}`);
    }
  }
  // auth.md has no HTML page. An item that goes on on the next line is indented there.
  const auth = [...(await (await get("/auth.md")).text()).matchAll(/^- (.+(?:\n {2,}\S.*)*)/gm)].map((m) => m[1].replace(/\s+/g, " ").trim());
  assert.ok(auth.length > 20, `${auth.length} items in auth.md`);
  for (const line of auth) if (!/[.?!:]$/.test(line) && !/^[A-Z][^.:]{1,40}: \S/.test(line) && !/https?:\/\/\S+$/.test(line)) off.push("/auth.md: " + line.slice(0, 80));
  assert.ok(items > 400 && marked > 900, `${items} items, ${marked} in Markdown`);
  assert.deepEqual(off, []);
});

test("a link that is a paragraph of its own has no full stop", async () => {
  const off: string[] = [];
  let links = 0;
  for (const [path, html] of await pages()) for (const p of selectAll("main p", parseDocument(html)) as unknown as Node[]) {
    const parts = (DomUtils.getChildren(p as never) as unknown as Node[]).filter((n) => text(n));
    if (parts[0]?.name !== "a" || parts.length > 2) continue;
    if (parts.length === 1) links++;
    else if (text(parts[1]) === ".") off.push(path + ": " + text(p));
  }
  assert.ok(links > 5, `${links} links`);
  assert.deepEqual(off, []);
});

test("at 360 pixels and below every part of a page starts at the same distance from the edge", async () => {
  const GUTTER = "clamp(24px,5vw,72px)";
  type Rule = { media: string; selectors: string[]; body: string };
  const rules = (css: string, media = ""): Rule[] => {
    const out: Rule[] = [];
    for (let i = 0; i < css.length;) {
      const open = css.indexOf("{", i);
      if (open < 0) break;
      let end = open + 1;
      for (let depth = 1; depth; end++) depth += css[end] === "{" ? 1 : css[end] === "}" ? -1 : 0;
      const head = css.slice(i, open).trim(), body = css.slice(open + 1, end - 1);
      if (/^@(media|supports)/.test(head)) out.push(...rules(body, (media + " " + head).trim()));
      else if (!head.startsWith("@")) out.push({ media, selectors: head.split(",").map((s) => s.trim()), body });
      i = end;
    }
    return out;
  };
  const checked = new Set<string>();
  for (const path of ["/", "/services", "/contact", "/blog", "/tools", "/markdown-parity-check", "/guides", "/guides/llms-txt", "/blog/reliable-agent-decisions", "/no-such-page"]) {
    const html = await (await get(path, "text/html")).text();
    const all = rules([...html.matchAll(/<style>([\s\S]*?)<\/style>/g)].map((m) => m[1]).join("\n"));
    const narrow = (r: Rule) => r.media === "@media (max-width:360px)" && /^padding-left:20px;padding-right:20px;$/.test(r.body);
    all.forEach((rule, i) => {
      if (!rule.body.includes(GUTTER)) return;
      for (const s of rule.selectors) {
        checked.add(s);
        assert.ok(all.slice(i + 1).some((r) => narrow(r) && r.selectors.includes(s)), `${path}: ${s} keeps its wide edge at 360 px`);
      }
    });
  }
  assert.deepEqual([...checked].sort(), [".hero", ".page", ".pagefoot", ".pagehead", ".sec.offers", ".turva-nav", ".turva-nav .nv-mobile .nv-list a", ".tv-foot", "main"]);
});

test("a finding about the response names its value once and says nothing about the two versions", async () => {
  const side = (path: string, status: number) => ({ kind: "url", url: "https://example.com" + path, status, contentType: "text/html", bytes: 1200, redirects: 0 });
  const finding = (more: object) => ({ code: "DELIVERY_HTTP_ERROR", severity: "error", direction: "markdown_only", message: "The Markdown request returned HTTP 404. The error page is not treated as content.", ...more });
  // Package versions up to 0.2.72 had the value in before, and 0.2.73 has it in after.
  for (const more of [{ before: "404" }, { after: "404" }]) {
    const report = { schemaVersion: 1, toolVersion: "0.2.73", mode: "url", sources: { html: side("/p", 200), markdown: side("/p.md", 404) }, limitations: ["One limit."], extraction: null,
      summary: { result: "fail", strict: false, errors: 1, warnings: 0, infos: 0, coverage: null, exitCode: 1 }, findings: [finding(more)] };
    const env = { ...OPEN, PARITY_REMOTE_FETCH: "on", PARITY: { fetch: async () => new Response(JSON.stringify({ status: 200, report })) } };
    const p = await visit("/markdown-parity-check", { env: env as never, init: { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "url=https%3A%2F%2Fexample.com%2Fp" } });
    assert.deepEqual(p.$$("#result .chk").map((row) => row.textContent.replace(/\s+/g, " ").trim()), ["Error DELIVERY_HTTP_ERROR, Markdown only: " + finding({}).message]);
  }
});

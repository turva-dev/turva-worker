import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import worker from "../src/worker.ts";

// Tek-1081: /.well-known/search asks the Cloudflare AI Search instance first, and the keyword search of Tek-925
// answers whenever the instance does not. The stubs stand in for the two bindings; the real instance is
// measured after a deploy.
type Chunk = { score?: unknown; item?: { key?: unknown } };
type Params = { messages: { role: string; content: string }[]; ai_search_options: { retrieval: Record<string, unknown>; [option: string]: unknown } };
const AI_LINE = "Search by meaning and keyword over turva.dev's own pages, by Cloudflare AI Search.";
const KEYWORD_LINE = "Keyword search over turva.dev's own pages.";
const chunk = (key: unknown, score: unknown = 0.5): Chunk => ({ score, item: { key } });

function setup(search: (p: Params) => unknown, limiter: unknown = { limit: async () => ({ success: true }) }) {
  const calls: Params[] = [];
  const env: Record<string, unknown> = { SITE_SEARCH: { search: async (p: Params) => { calls.push(p); return search(p); } } };
  if (limiter !== undefined && limiter !== null) env.SITE_SEARCH_LIMITER = limiter;
  const get = (path: string, init: RequestInit = {}): Promise<Response> =>
    worker.fetch(new Request("https://turva.dev" + path, init), env as never, {});
  return { calls, get };
}
const links = (body: string) => [...body.matchAll(/^## \[[^\]]*\]\(https:\/\/turva\.dev([^)]*)\)$/gm)].map((m) => m[1]);
const quiet = async <T>(run: () => Promise<T>): Promise<{ value: T; errors: string[] }> => {
  const errors: string[] = [];
  const original = console.error;
  console.error = (...a: unknown[]) => { errors.push(a.map(String).join(" ")); };
  try { return { value: await run(), errors }; } finally { console.error = original; }
};
// A clock wound by hand in place of setTimeout. The mock timers of node:test would do in Node only, and these tests
// run in workerd too.
type Clock = { tick: (ms: number) => void; waiting: () => number };
async function withClock(run: (clock: Clock) => Promise<void>): Promise<void> {
  const { setTimeout, clearTimeout } = globalThis;
  const timers = new Map<number, { at: number; call: () => void }>();
  let now = 0;
  let last = 0;
  globalThis.setTimeout = ((call: () => void, ms = 0) => { timers.set(++last, { at: now + ms, call }); return last; }) as never;
  globalThis.clearTimeout = ((id: number) => { timers.delete(id); }) as never;
  const tick = (ms: number) => {
    now += ms;
    for (const [id, timer] of [...timers]) if (timer.at <= now) { timers.delete(id); timer.call(); }
  };
  try { await run({ tick, waiting: () => timers.size }); } finally { Object.assign(globalThis, { setTimeout, clearTimeout }); }
}
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve)); };

test("AI Search answers first: pages in the order of their first chunk, each once, with this site's own title and twin", async () => {
  const { calls, get } = setup(() => ({ chunks: [
    chunk("https://turva.dev/services", 0.84149), chunk("https://turva.dev/", 0.7), chunk("https://turva.dev/services", 0.6), chunk("https://turva.dev/contact/", 0.9)
  ] }));
  const r = await get("/.well-known/search?q=" + encodeURIComponent("how much does an audit cost"));
  assert.equal(r.status, 200);
  assert.match(r.headers.get("content-type")!, /^text\/markdown/);
  const body = await r.text();
  assert.ok(body.startsWith("# Search results for: `how much does an audit cost`\n\n3 results. " + AI_LINE + "\n"), body.slice(0, 200));
  assert.deepEqual(links(body), ["/services", "/", "/contact"]);
  assert.ok(body.includes("Markdown: https://turva.dev/services.md\nScore: 0.841\n"));
  assert.ok(body.includes("Markdown: https://turva.dev/index.md\n"));
  assert.ok(!body.includes(KEYWORD_LINE));
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].messages, [{ role: "user", content: "how much does an audit cost" }]);
  // Every option is pinned: each of them moves the ranking or what /legal says about the cache.
  assert.deepEqual(calls[0].ai_search_options, {
    retrieval: { retrieval_type: "hybrid", fusion_method: "rrf", keyword_match_mode: "or", match_threshold: 0.4, max_num_results: 50, return_on_failure: false },
    query_rewrite: { enabled: false },
    reranking: { enabled: false },
    cache: { enabled: true, cache_threshold: "super_strict_match" }
  });
  assert.equal(r.headers.get("cache-control"), "public, max-age=300");
});

test("a chunk from another host, an unlisted page or a broken key never becomes a result", async () => {
  const { get } = setup(() => ({ chunks: [
    chunk("https://evil.example/services"), chunk("https://mcp.turva.dev/services"), chunk("https://turva.dev/auth.md"), chunk("https://turva.dev/no-such-page"),
    chunk("services"), chunk("evil.example/services"), chunk(undefined), {}, null, chunk("turva.dev/company", "x")
  ] }));
  const body = await (await get("/.well-known/search?q=company")).text();
  assert.deepEqual(links(body), ["/company"]);
  assert.ok(body.includes("\n1 result. " + AI_LINE + "\n"));
  assert.ok(body.includes("Score: 0\n"), "a score that is no number is 0, not NaN");
});

test("the limit parameter bounds the shown pages, and pages with several chunks do not take the places of the others", async () => {
  // The instance as it is: it gives the best chunks up to the number it was asked for, and the first pages have three each (AG1 of the
  // Antigravity run of 2026-12-25). Fails on 3.318.1, where a small limit gave fewer pages than it asked for.
  const pages = ["/services", "/contact", "/company", "/legal", "/tools", "/badge", "/guides", "/blog", "/agent-readiness-audit", "/llms-txt-validator", "/markdown-parity-check", "/"];
  const chunks = pages.flatMap((p) => [1, 2, 3].map(() => chunk("https://turva.dev" + p)));
  const { calls, get } = setup((p) => ({ chunks: chunks.slice(0, p.ai_search_options.retrieval.max_num_results as number) }));
  for (const limit of [1, 2, 3, 5, 10]) {
    const body = await (await get("/.well-known/search?q=audit&limit=" + limit)).text();
    assert.deepEqual(links(body), pages.slice(0, limit), `limit=${limit}`);
    assert.ok(body.includes(`\n${pages.length} results, showing the first ${limit}. ${AI_LINE}\n`), `limit=${limit}: the count is the same for every limit`);
  }
  assert.deepEqual(links(await (await get("/.well-known/search?q=audit&limit=50")).text()), pages);
  assert.deepEqual([...new Set(calls.map((c) => c.ai_search_options.retrieval.max_num_results))], [50]);
});

test("the keyword search answers when AI Search is empty, malformed or throws, and a throw is logged", async () => {
  const cases: [string, () => unknown, number][] = [
    ["no chunks", () => ({ chunks: [] }), 0], ["no known page", () => ({ chunks: [chunk("https://turva.dev/no-such-page")] }), 1],
    ["malformed", () => ({}), 0], ["null", () => null, 0], ["throws", () => { throw new Error("down"); }, 1]
  ];
  const plain = await (await worker.fetch(new Request("https://turva.dev/.well-known/search?q=llms.txt"), {}, {})).text();
  assert.ok(plain.includes(KEYWORD_LINE));
  for (const [name, answer, logged] of cases) {
    const { get, calls } = setup(answer);
    const { value: r, errors } = await quiet(() => get("/.well-known/search?q=llms.txt"));
    assert.equal(r.status, 200, name);
    assert.equal(await r.text(), plain, name + ": the same bytes as without the bindings");
    assert.equal(calls.length, 1, name);
    assert.equal(errors.length, logged, name);
  }
});

test("the instance is not asked without its limiter, above the limit or for a refused query", async () => {
  const answer = () => ({ chunks: [chunk("https://turva.dev/services")] });
  const without = setup(answer, null);
  assert.ok((await (await without.get("/.well-known/search?q=audit")).text()).includes(KEYWORD_LINE));
  assert.equal(without.calls.length, 0, "no limiter, no billed query");
  const keys: string[] = [];
  const full = setup(answer, { limit: async (o: { key: string }) => { keys.push(o.key); return { success: false }; } });
  for (const ip of ["192.0.2.1", "192.0.2.2"])
    assert.ok((await (await full.get("/.well-known/search?q=audit", { headers: { "CF-Connecting-IP": ip } })).text()).includes(KEYWORD_LINE));
  assert.equal(full.calls.length, 0);
  assert.deepEqual(keys, ["site-search", "site-search"], "one key for all clients");
  const broken = setup(answer, { limit: async () => { throw new Error("limiter down"); } });
  const { value: r } = await quiet(() => broken.get("/.well-known/search?q=audit"));
  assert.ok((await r.text()).includes(KEYWORD_LINE), "a failing limiter closes the billed path");
  assert.equal(broken.calls.length, 0);
  const refused = setup(answer);
  for (const q of ["", "%20", "%21", "a".repeat(201)]) assert.equal((await refused.get("/.well-known/search?q=" + q)).status, 400);
  assert.equal((await refused.get("/.well-known/search?q=audit", { method: "POST", body: "x" })).status, 405);
  assert.equal(refused.calls.length, 0);
});

test("a search or a limiter that never answers gives way after 2,5 seconds and not before", () => withClock(async ({ tick, waiting }) => {
  const never = () => new Promise(() => {});
  for (const { get } of [setup(never), setup(() => ({ chunks: [] }), { limit: never })]) {
    let body = "";
    const pending = get("/.well-known/search?q=llms.txt").then(async (r) => { body = await r.text(); });
    await settle();
    tick(2499);
    await settle();
    assert.equal(body, "", "still waiting at 2499 ms");
    const { errors } = await quiet(async () => { tick(1); await pending; });
    assert.ok(body.includes(KEYWORD_LINE));
    assert.equal(errors.length, 1, "the time limit is logged");
  }
  await setup(() => ({ chunks: [chunk("https://turva.dev/services")] })).get("/.well-known/search?q=llms.txt");
  assert.equal(waiting(), 0, "an answer in time leaves no timer behind");
}));

test("a limiter that answers after the time limit starts no billed query", () => withClock(async ({ tick }) => {
  let allow: (answer: { success: boolean }) => void = () => {};
  const { get, calls } = setup(() => ({ chunks: [] }), { limit: () => new Promise((resolve) => { allow = resolve; }) });
  const pending = get("/.well-known/search?q=llms.txt");
  await settle();
  await quiet(async () => { tick(2500); await pending; });
  allow({ success: true });
  await settle();
  assert.equal(calls.length, 0);
}));

test("the configuration binds the instance and its limiter, and no two limiters share a namespace", () => {
  const raw = readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8");
  const config = JSON.parse(raw.replace(/^\s*\/\/.*$/gm, ""));
  assert.deepEqual(config.ai_search, [{ binding: "SITE_SEARCH", instance_name: "turva-dev-site" }]);
  const limiter = config.ratelimits.find((l: { name: string }) => l.name === "SITE_SEARCH_LIMITER");
  assert.deepEqual(limiter.simple, { limit: 5, period: 60 });
  const ids = config.ratelimits.map((l: { namespace_id: string }) => l.namespace_id);
  assert.equal(new Set(ids).size, ids.length);
  const doc = readFileSync(new URL("../../docs/endpoints.md", import.meta.url), "utf8");
  assert.ok(doc.includes("limit of about " + limiter.simple.limit + " AI Search queries a minute"), "docs/endpoints.md states the configured limit");
});

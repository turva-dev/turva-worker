import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "../src/worker.ts";
import { validatorEnv } from "../test-support/validator-env.ts";

// What Google Search Console and Bing Webmaster Tools reported about the site on 2026-12-24 (Tek-1075).
// Every test but the one on the default port fails against the source of 3.316.7.

const env = validatorEnv();
const call = (url: string, init: RequestInit = {}) => worker.fetch(new Request(url, init), env as never);

// The https ports that Cloudflare's proxy accepts besides 443.
const PORTS = [2053, 2083, 2087, 2096, 8443];

test("a request to turva.dev on another port moves to the same address without the port", async () => {
  const moves: Array<[string, string]> = [
    ["/", "/"],
    ["/blog/website-agent-readiness-567-sites", "/blog/website-agent-readiness-567-sites"],
    ["/services?a=1&b=%C3%A4", "/services?a=1&b=%C3%A4"],
    ["/Services", "/services"],
    ["/robots.txt", "/robots.txt"],
    ["/api/v1", "/api/v1"],
    ["/not-a-page", "/not-a-page"]
  ];
  for (const port of PORTS) {
    for (const [from, to] of moves) {
      // Every method moves with 301, as on www.
      for (const method of ["GET", "HEAD", "OPTIONS", "POST"]) {
        const r = await call("https://turva.dev:" + port + from, { method });
        assert.equal(r.status, 301, method + " " + port + from);
        assert.equal(r.headers.get("location"), "https://turva.dev" + to, method + " " + port + from);
      }
    }
  }
});

test("the move from another port keeps the policy of a markdown twin and of a brief", async () => {
  const twin = await call("https://turva.dev:8443/index.md");
  assert.equal(twin.status, 301);
  assert.equal(twin.headers.get("access-control-allow-origin"), "*");
  const page = await call("https://turva.dev:8443/company");
  assert.equal(page.status, 301);
  assert.equal(page.headers.get("access-control-allow-origin"), null);
  assert.equal(page.headers.get("x-robots-tag"), null);
  const brief = await call("https://turva.dev:8443/brief/abcdefgh12345678?x=1");
  assert.equal(brief.status, 301);
  assert.equal(brief.headers.get("location"), "https://turva.dev/brief/abcdefgh12345678?x=1");
  assert.equal(brief.headers.get("cache-control"), "private, no-store");
  assert.equal(brief.headers.get("x-robots-tag"), "noindex, nofollow");
});

test("the default port and a local server are answered where they are", async () => {
  // URL drops the 443 of an https address, and a development server has a port of its own.
  for (const url of ["https://turva.dev/", "https://turva.dev:443/", "http://127.0.0.1:8720/", "http://localhost:8787/"]) {
    assert.equal((await call(url)).status, 200, url);
  }
});

test("the MTA-STS policy asks search engines not to index it", async () => {
  for (const method of ["GET", "HEAD"]) {
    const r = await call("https://mta-sts.turva.dev/.well-known/mta-sts.txt", { method });
    assert.equal(r.status, 200, method);
    assert.equal(r.headers.get("x-robots-tag"), "noindex", method);
    assert.equal(r.headers.get("content-type"), "text/plain; charset=utf-8", method);
  }
});

test("every HTML page in the sitemap has a description of 100 to 160 characters, and no two are the same", async () => {
  // Bing reported 16 guides as too short, and the longest of those descriptions was 99 characters.
  const sitemap = await (await call("https://turva.dev/sitemap.xml")).text();
  const urls = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
  assert.ok(urls.length > 90, "the sitemap lists the pages (saw " + urls.length + ")");
  const plain = (s: string) => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
  const off: string[] = [];
  const without: string[] = [];
  const seen = new Map<string, string>();
  for (const url of urls) {
    const html = await (await call(url, { headers: { accept: "text/html" } })).text();
    const found = html.match(/<meta name="description" content="([^"]*)"/);
    const path = new URL(url).pathname;
    if (!found) { without.push(path); continue; }
    const text = plain(found[1]);
    if (text.length < 100 || text.length > 160) off.push(path + " " + text.length);
    if (seen.has(text)) off.push(path + " repeats " + seen.get(text));
    seen.set(text, path);
  }
  assert.deepEqual(without, ["/auth.md"], "only the markdown page has no meta description");
  assert.deepEqual(off, []);
});

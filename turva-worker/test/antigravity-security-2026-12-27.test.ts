// Fixes of the security audits of 2026-12-26: body buffers, code spans inside addresses, headers of a missing brief and of the
// validator's redirects, and what tools/verify.mts reads and fetches.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import worker from "../src/worker.ts";
import * as helpers from "../../tools/verify-helpers.mts";

const allow = { limit: async () => ({ success: true }) };
const limiters = { VALIDATOR_LIMITER: allow, VALIDATOR_HOST_LIMITER: allow };
const call = (url: string, init?: RequestInit, env: object = {}) =>
  (worker.fetch as (r: Request, e: object) => Promise<Response>)(new Request(url, init), env);

// A body that arrives in pieces of the given size, with an empty piece after every one. With wipe, a piece is overwritten once the
// reader asks for the next one.
function pieces(bytes: Uint8Array, size: number, wipe = false) {
  let at = 0, empty = false;
  let last = new Uint8Array(0);
  return new ReadableStream<Uint8Array>({
    pull(c) {
      if (wipe) last.fill(35);
      if (at >= bytes.length) { c.close(); return; }
      empty = !empty;
      if (!empty) { c.enqueue(new Uint8Array(0)); return; }
      // A view that does not start at its buffer's first byte, as a piece from the network can be.
      const part = bytes.subarray(at, at + size);
      last = new Uint8Array(part.length + 3).subarray(3);
      last.set(part);
      c.enqueue(last);
      at += size;
    },
  }, { highWaterMark: 0 });
}

async function validate(body: () => ReadableStream<Uint8Array>) {
  const real = globalThis.fetch;
  globalThis.fetch = (async (u: string | URL | Request) => String(u).endsWith("llms.txt")
    ? new Response(body(), { status: 200, headers: { "content-type": "text/plain" } })
    : new Response("", { status: 404 })) as typeof fetch;
  try {
    const r = await call("https://turva.dev/llms-txt-validator?url=example.com", { headers: { accept: "application/json" } }, limiters);
    return { status: r.status, text: await r.text() };
  } finally {
    globalThis.fetch = real;
  }
}

test("a validator answer is the same bytes however the file is cut, also inside a character and past the cap", async () => {
  const head = "# Näyte 🙂\n\n> Ääkköset ja ☂.\n\n## Docs\n\n- [Öljy](https://example.com/ö): é\n";
  for (const text of [head, head + "x".repeat(262144 - head.length - 3) + "ä".repeat(40)]) {
    const bytes = new TextEncoder().encode(text);
    const whole = await validate(() => new Response(bytes).body!);
    assert.equal(whole.status, 200);
    for (const size of bytes.length > 10000 ? [4093, 65536] : [1, 3, 7]) {
      assert.equal((await validate(() => pieces(bytes, size))).text, whole.text, "pieces of " + size);
    }
  }
});

test("a parity request body is read the same however it is cut", async () => {
  const bytes = new TextEncoder().encode(JSON.stringify({ url: "https://turva.dev/ä🙂" }));
  const post = async (body: BodyInit) => (await call("https://turva.dev/markdown-parity-check",
    { method: "POST", body, duplex: "half", headers: { "content-type": "application/json", accept: "application/json" } } as RequestInit,
    { PARITY_LIMITER: allow })).text().then((t) => t.replace(/"generatedAt": "[^"]*"/, ""));
  const whole = await post(bytes);
  assert.match(whole, /%C3%A4%F0%9F%99%82 is not one of/);
  assert.equal(await post(pieces(bytes, 1)), whole);
});

// The reader keeps no piece it has read: it copies each one, so what happens to the piece afterwards does not reach the answer.
test("the validator copies each piece of a file as it arrives", async () => {
  const file = new TextEncoder().encode("# Site\n\n> Text.\n\n## Docs\n\n- [Page](https://example.com/a): Text\n");
  const whole = await validate(() => pieces(file, file.length));
  assert.equal(whole.status, 200);
  for (const size of [1, 7, 64]) assert.equal((await validate(() => pieces(file, size, true))).text, whole.text, "pieces of " + size);
});

test("a request body is copied piece by piece as it arrives", async () => {
  const bytes = new TextEncoder().encode("grant_type=n%C3%A4yte&x=" + "a".repeat(200));
  const post = async (body: BodyInit) => {
    const r = await call("https://turva.dev/oauth/token", {
      method: "POST", duplex: "half", headers: { "content-type": "application/x-www-form-urlencoded" }, body,
    } as RequestInit);
    return [r.status, await r.text()];
  };
  const whole = await post(bytes);
  assert.equal(whole[0], 400);
  for (const size of [1, 7, 64]) assert.deepEqual(await post(pieces(bytes, size, true)), whole, "pieces of " + size);
});

const briefEnv = (md: string) => ({ BRIEFIT: { get: async (id: string) => (id === "example-brief-0001" ? { md, json: { a: 1 }, kieli: "en" } : null) } });

test("a code span inside an address ends the link and puts no tag in the href", async () => {
  const t = String.fromCharCode(96);
  const code = t + "2026-01-01" + t;
  for (const [md, href] of [
    ["See https://example.com/" + code + " now.", "https://example.com/"],
    ["See <https://example.com/" + code + "> now.", null],
    ["See <mailto:x@example.com" + code + "> now.", null],
    ["See example.com/" + code + " now.", "https://example.com/"],
  ] as const) {
    const body = await (await call("https://turva.dev/brief/example-brief-0001", undefined, briefEnv("# T\n\n" + md + "\n"))).text();
    const p = /<p>See[\s\S]*?<\/p>/.exec(body)![0];
    assert.doesNotMatch(p, /href="[^"]*</, p);
    assert.match(p, /<code><span class="nb">2026-01-01<\/span><\/code>/, p);
    assert.equal(/href="([^"]*)"/.exec(p)?.[1] ?? null, href, p);
  }
});

test("a missing brief answers markdown with the CORS and CORP headers of a brief that exists", async () => {
  const env = briefEnv("# Example brief\n");
  const read = async (path: string, accept = "*/*") => {
    const r = await call("https://turva.dev" + path, { headers: { accept, origin: "https://other.example" } }, env);
    return [r.status, r.headers.get("access-control-allow-origin"), r.headers.get("cross-origin-resource-policy")];
  };
  for (const [suffix, accept] of [[".md", "*/*"], ["", "text/markdown"]] as const) {
    assert.deepEqual(await read("/brief/example-brief-0001" + suffix, accept), [200, null, "same-origin"]);
    assert.deepEqual(await read("/brief/missing-brief-0001" + suffix, accept), [404, null, "same-origin"]);
  }
  assert.deepEqual(await read("/no-such-page.md"), [404, "*", "cross-origin"]);
});

test("a redirect that carries the validator's query is not stored", async () => {
  const q = "?url=" + encodeURIComponent("https://user:pw@example.com/?token=abc");
  for (const address of ["https://turva.dev/llms-txt-validator/", "https://turva.dev/LLMS-TXT-VALIDATOR",
    "https://www.turva.dev/llms-txt-validator", "https://turva.dev:8443/llms-txt-validator", "https://turva.dev/llms-txt-validator.md/",
    "https://turva.dev/LLMS-TXT-VALIDATOR.html.md", "https://www.turva.dev/llms-txt-validator.md"]) {
    const r = await call(address + q);
    assert.equal(r.status, 301, address);
    assert.equal(r.headers.get("cache-control"), "no-store", address);
  }
  for (const address of ["https://turva.dev/llms-txt-validator/", "https://turva.dev/services/?a=1", "https://www.turva.dev/llms-txt-validator"]) {
    const r = await call(address);
    assert.equal(r.status, 301, address);
    assert.equal(r.headers.get("cache-control"), null, address);
  }
});

test("scriptElements reads tags as the HTML tokenizer does", () => {
  const src = (html: string) => helpers.scriptElements(html).filter((s) => s.names.includes("src")).length;
  const ext = '<script src="https://cdn.example/x.js"></script>';
  // The two shapes of the audit: a character whose lower case is two characters, and a quote inside an attribute name.
  assert.equal(src("<script>window.a=1</script><p>İ</p>" + ext), 1);
  assert.equal(src("<script>window.a=1</script><script a' src=\"https://cdn.example/x.js\"></script>"), 1);
  for (const before of ["<!-- <script> -->", "<!--><p>", "<textarea><script></textarea>", "<title><script></title>",
    '<p data-x="<script>">', "<svg><script/></svg>", "<script><!--<script></script> --></script>", "<p a=b'>", "</p x='>'>"]) {
    assert.equal(src(before + ext), 1, before);
  }
  assert.equal(src("<SCRIPT/SRC=x></SCRIPT>"), 1);
  assert.equal(src('<script data-x="a>b" src="x"></script >'), 1);
  assert.equal(src("<!-- " + ext + " -->"), 0);
  assert.equal(src('<script data-src="x"></script>'), 0);
  const [one, ...rest] = helpers.scriptElements("<script type=module>a<!--<script>b</script>c</script>");
  assert.equal(one!.body, "a<!--<script>b</script>c");
  assert.equal(rest.length, 0);
});

test("scriptElements misses no script that stands after svg, math or select content", () => {
  const src = (html: string) => helpers.scriptElements(html).filter((s) => s.names.includes("src")).length;
  const ext = "<script src=x></script>";
  for (const before of ["<svg><![CDATA[ > <!-- ]]></svg>", "<svg><foreignObject><style><!--</style></foreignObject></svg>",
    "<math><mi><style><!--</style></mi></math>", "<svg><p></p><style><!--</style>", "<svg><font color=red><title><!--</title>",
    "<svg><desc><textarea><script></textarea></desc></svg>", "<select><iframe>"]) {
    assert.equal(src(before + ext), 1, before);
  }
  assert.equal(src("<svg><script src=x /></svg>"), 1);
});

test("a --live run follows a redirect only to an own origin", async () => {
  const run = async (routes: Record<string, string>, init: object = {}) => {
    const seen: string[] = [];
    const answer = await helpers.followOwn("https://turva.dev/a", init, async (url) => {
      seen.push(String(url));
      const to = routes[String(url)];
      return new Response(null, to ? { status: 301, headers: { location: to } } : { status: 200 });
    }).then((r) => r.status, (e: Error) => e.message);
    return { answer, seen };
  };
  assert.deepEqual(await run({ "https://turva.dev/a": "/b", "https://turva.dev/b": "https://mcp.turva.dev/c" }),
    { answer: 200, seen: ["https://turva.dev/a", "https://turva.dev/b", "https://mcp.turva.dev/c"] });
  for (const to of ["https://evil.example/", "http://turva.dev/", "https://127.0.0.1/", "//turva.dev.evil.example/"]) {
    const out = await run({ "https://turva.dev/a": to });
    assert.match(String(out.answer), /not followed/, to);
    assert.equal(out.seen.length, 1, to);
  }
  assert.deepEqual(await run({ "https://turva.dev/a": "https://evil.example/" }, { redirect: "manual" }), { answer: 301, seen: ["https://turva.dev/a"] });
  assert.deepEqual(await run({ "https://turva.dev/a": "https://evil.example/" }, { method: "POST" }), { answer: 301, seen: ["https://turva.dev/a"] });
  assert.match(String((await run({ "https://turva.dev/a": "/a" })).answer), /more than 5 redirects/);
  const v = readFileSync(new URL("../../tools/verify.mts", import.meta.url), "utf8");
  assert.match(v, /const timedFetch = [^;]*followOwn\(input,[\s\S]*?nativeFetch\);/);
});

test("a --live run fetches a served path or address only on the expected origin", () => {
  assert.equal(helpers.ownPath("/.well-known/x"), "https://turva.dev/.well-known/x");
  for (const bad of ["@evil.example/x", "https://evil.example/", "", 1, undefined]) assert.equal(helpers.ownPath(bad), null, String(bad));
  assert.equal(helpers.ownUrl("https://turva.dev/services"), "https://turva.dev/services");
  for (const bad of ["http://turva.dev/", "https://turva.dev:8443/", "https://u@turva.dev/", "https://127.0.0.1:8080/", "https://turva.dev.evil.example/"]) {
    assert.equal(helpers.ownUrl(bad), null, bad);
  }
});

test("a third-party link is followed one checked hop at a time", async () => {
  for (const bad of ["http://a.example/", "https://127.0.0.1/", "https://2130706433/", "https://[::1]/", "https://localhost/",
    "https://intranet/", "https://printer.local/", "https://metadata.google.internal./", "https://u:p@a.example/", "https://a.example:8443/"]) {
    assert.ok(helpers.linkHopProblem(bad), bad);
  }
  assert.equal(helpers.linkHopProblem("https://internet.nl/site/turva.dev/1/"), null);
  const run = async (routes: Record<string, string>) => {
    const seen: string[] = [];
    const result = await helpers.followLink("https://a.example/0", async (url, init) => {
      assert.equal(init.redirect, "manual");
      seen.push(url);
      const to = routes[url];
      return new Response(null, to ? { status: 302, headers: { location: to } } : { status: 200 });
    });
    return { ...result, seen };
  };
  const good = await run({ "https://a.example/0": "/1", "https://a.example/1": "https://b.example/2" });
  assert.deepEqual([good.ok, good.status, good.url], [true, 200, "https://b.example/2"]);
  const inside = await run({ "https://a.example/0": "https://169.254.169.254/latest" });
  assert.deepEqual([inside.ok, inside.problem, inside.seen.length], [false, "an IP literal", 1]);
  const loop = await run({ "https://a.example/0": "/0" });
  assert.deepEqual([loop.ok, loop.seen.length], [false, helpers.LINK_MAX_HOPS + 1]);
});

test("verify.mts sends every address it did not write itself through those checks", () => {
  const v = readFileSync(new URL("../../tools/verify.mts", import.meta.url), "utf8");
  for (const call of ["followLink(u, fetch)", "ownPath(s.url)", "ownPath(p)", "ownUrl(u)", "scriptElements(homeHtml2)"]) assert.ok(v.includes(call), call);
  assert.doesNotMatch(v, /fetch\(base \+ s\.url|fetchBytes\(p\);\s+const pub|fetch\(u, \{ ?redirect: ?'follow'/);
});

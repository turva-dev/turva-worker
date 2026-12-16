import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import worker from "../src/worker.ts";

// Regression tests for the fixes after the Antigravity reruns 5r and 3r of 2026-12-16 (Tek-1017). L1: the K22 comments on the
// x402 challenge and the A2A card interfaces say what the specifications require. L2: the /openapi.json 400 description of
// /v1/message:send names every JSON-RPC code the route answers with 400. L3: POST /oauth/token declares the form body its
// handler reads. L4: /markdown-parity-check declares the form body of its page and the 415 text names both forms. Each OpenAPI
// test reads the handler (its source or its answers) and the document, so the two cannot drift apart silently.

const limiter = { async limit() { return { success: true }; } };
const env = { PARITY_LIMITER: limiter };
const call = (path: string, init: RequestInit = {}): Promise<Response> => worker.fetch(new Request("https://turva.dev" + path, init), env as never, {} as never);
// worker.ts is CRLF; the anchors below are written with bare line feeds.
const SRC = readFileSync(new URL("../src/worker.ts", import.meta.url), "utf8").replace(/\r\n/g, "\n");

type Op = { requestBody?: { content: Record<string, { schema: { properties?: Record<string, unknown> } }> }; responses: Record<string, { description: string }> };
async function op(path: string, method: string): Promise<Op> {
  const spec = JSON.parse(await (await call("/openapi.json")).text()) as { paths: Record<string, Record<string, Op>> };
  return spec.paths[path][method];
}
function between(from: string, to: string): string {
  const a = SRC.indexOf(from);
  assert.ok(a >= 0, "anchor not found: " + from);
  const b = SRC.indexOf(to, a + from.length);
  assert.ok(b > a, "end anchor not found: " + to);
  return SRC.slice(a, b);
}

// ---------------------------------------------------------------- L1

test("L1: the x402 comment does not call maxTimeoutSeconds a v1 field and names both functions that set the v1 headers", () => {
  const comment = between("// The challenge keeps the x402 v1 fields", "function build402Body(");
  assert.ok(!/v1 fields \([^)]*maxTimeoutSeconds/.test(comment), comment);
  assert.match(comment, /maxTimeoutSeconds[^.]*v1 and v2 both require it/);
  assert.match(comment, /serve402/);
  assert.match(comment, /serveX402Root/);
  // The comment's claim about serveX402Root holds in the code.
  const root = between("function serveX402Root()", "headers.set(\"PAYMENT-REQUIRED\"");
  assert.match(root, /"accept-payment":/);
  assert.match(root, /"x-payment-required":/);
});

test("L1: the A2A card comment names what a v1.0.0 AgentInterface requires and no longer says every reader finds its field", () => {
  const comment = between("// Both interface lists name the same interface on purpose", "\"supportedInterfaces\": [");
  assert.ok(!comment.includes("A reader of either version finds its field"), comment);
  assert.match(comment, /protocolBinding/);
  assert.match(comment, /protocolVersion/);
  assert.match(comment, /Tek-28/);
});

// ---------------------------------------------------------------- L2

test("L2: every JSON-RPC code /v1/message:send answers with status 400 is named in the OpenAPI 400 description", async () => {
  const fn = between("async function serveA2AMessageSend(", "\n}\n");
  const codes = [...fn.matchAll(/a2aError\((-\d+),[^\n]*, 400\)/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(codes)].sort(), ["-32600", "-32602", "-32700"]);
  const desc = (await op("/v1/message:send", "post")).responses["400"].description;
  for (const c of codes) assert.ok(desc.includes(c), c + " missing from: " + desc);
  // The answers themselves.
  const post = (body: BodyInit) => call("/v1/message:send", { method: "POST", headers: { "content-type": "application/json" }, body, duplex: "half" } as RequestInit);
  const parse = await post("{");
  assert.equal(parse.status, 400);
  assert.equal(((await parse.json()) as { error: { code: number } }).error.code, -32700);
  const params = await post("{}");
  assert.equal(params.status, 400);
  assert.equal(((await params.json()) as { error: { code: number } }).error.code, -32602);
  const broken = new ReadableStream({ pull(c) { c.error(new Error("broken body")); } });
  const unreadable = await post(broken);
  assert.equal(unreadable.status, 400);
  assert.equal(((await unreadable.json()) as { error: { code: number } }).error.code, -32600);
});

// ---------------------------------------------------------------- L3

test("L3: POST /oauth/token declares a form body with exactly the fields its handler reads", async () => {
  const handler = between("if (pathLower === \"/oauth/token\") {", "return serveOauthClosed(grantType");
  const read = [...handler.matchAll(/\.get\("([a-z_]+)"\)/g)].map((m) => m[1]).sort();
  assert.deepEqual(read, ["grant_type"]);
  const body = (await op("/oauth/token", "post")).requestBody;
  assert.ok(body, "POST /oauth/token has no requestBody");
  const form = body.content["application/x-www-form-urlencoded"];
  assert.ok(form, JSON.stringify(body));
  assert.deepEqual(Object.keys(form.schema.properties || {}).sort(), read);
  const r = await call("/oauth/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "grant_type=client_credentials" });
  assert.equal(r.status, 400);
  assert.equal(((await r.json()) as { error: string }).error, "unsupported_grant_type");
});

// ---------------------------------------------------------------- L4

test("L4: /markdown-parity-check declares the page form's urlencoded body with the field names the handler reads", async () => {
  const parse = between("async function parityParseInput(", "\n}\n");
  const formLine = parse.split("\n").find((l) => l.includes("new URLSearchParams(text)") || l.includes("raw = { url: p.get("));
  assert.ok(formLine);
  const read = [...between("const p = new URLSearchParams(text);", "} else {").matchAll(/p\.get\("([a-z_]+)"\)/g)].map((m) => m[1]).sort();
  assert.deepEqual(read, ["front_matter", "markdown_url", "selector", "strict", "url"]);
  const o = await op("/markdown-parity-check", "post");
  assert.ok(o.requestBody && o.requestBody.content["application/json"], "the JSON body stays");
  const form = o.requestBody.content["application/x-www-form-urlencoded"];
  assert.ok(form, JSON.stringify(Object.keys(o.requestBody.content)));
  assert.deepEqual(Object.keys(form.schema.properties || {}).sort(), read);
});

test("L4: the OpenAPI 415 text and the handler's 415 message both name the JSON body and the page's form", async () => {
  const r = await call("/markdown-parity-check", { method: "POST", headers: { "content-type": "text/plain", accept: "application/json" }, body: "x" });
  assert.equal(r.status, 415);
  const served = JSON.stringify(await r.json());
  assert.match(served, /application\/json/);
  assert.match(served, /form on this page/);
  const desc = (await op("/markdown-parity-check", "post")).responses["415"].description;
  assert.match(desc, /application\/json/);
  assert.match(desc, /application\/x-www-form-urlencoded/);
  assert.match(desc, /form on this page/);
});

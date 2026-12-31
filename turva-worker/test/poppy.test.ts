import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "../src/worker.ts";

// Poppy discovery (Tek-926, Tek-1129): /.well-known/poppy.json serves the website-only form of the
// Personal Agent Protocol 1.0 document. There is no apis or agent field, because turva handles no Poppy
// Session tokens. auth.disabled says that no sign-in is offered, and the last tests read what section 3.2
// of the spec then requires. These tests pin the exact body so a field cannot be added without a decision.
const env = {};
const get = (path: string, init: RequestInit = {}) =>
  worker.fetch(new Request("https://turva.dev" + path, init), env, {});

test("GET answers 200 application/json with exactly the website-only document", async () => {
  const r = await get("/.well-known/poppy.json");
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("content-type"), "application/json; charset=utf-8");
  const doc = JSON.parse(await r.text());
  assert.deepEqual(doc, {
    protocol_version: "1.0",
    organization: { name: "turva.dev", domain: "turva.dev" },
    auth: { disabled: true },
    web: {},
  });
  assert.equal(doc.organization.domain, "turva.dev", "the organization domain is the host the request went to");
  assert.ok(!("apis" in doc) && !("agent" in doc), "no apis or agent field");
});

test("HEAD answers 200 with the same content type and an empty body", async () => {
  const r = await get("/.well-known/poppy.json", { method: "HEAD" });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("content-type"), "application/json; charset=utf-8");
  assert.equal(await r.text(), "");
});

test("the weak ETag is present and If-None-Match gives 304 without a redirect", async () => {
  const first = await get("/.well-known/poppy.json");
  const etag = first.headers.get("etag");
  assert.ok(etag && etag.startsWith("W/"), "a weak ETag is present");
  assert.ok(!first.redirected && first.status === 200, "no redirect");
  const again = await get("/.well-known/poppy.json", { headers: { "if-none-match": etag! } });
  assert.equal(again.status, 304);
});

const post = (path: string, body: string) =>
  get(path, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body });

test("Tek-1129: the issuer metadata has every field that section 3.2 of Poppy 1.0 requires", async () => {
  const doc = JSON.parse(await (await get("/.well-known/poppy.json")).text());
  const resource = JSON.parse(await (await get("/.well-known/oauth-protected-resource")).text());
  const server = JSON.parse(await (await get("/.well-known/oauth-authorization-server")).text());
  const site = "https://" + doc.organization.domain;
  assert.equal(resource.resource, site);
  assert.deepEqual(resource.authorization_servers, [server.issuer]);
  assert.ok(server.protected_resources.includes(site));
  assert.ok(server.grant_types_supported.includes("refresh_token"));
  for (const k of ["token_endpoint", "revocation_endpoint", "authorization_endpoint"]) {
    assert.ok(server[k].startsWith("https://turva.dev/oauth/"), k);
    assert.notEqual((await get(new URL(server[k]).pathname, { method: "POST" })).status, 404, k + " does not answer");
  }
});

test("Tek-1129: every refresh answers invalid_grant and issues nothing", async () => {
  for (const body of ["grant_type=refresh_token", "grant_type=refresh_token&refresh_token=x&client_id=https://example.com/c"]) {
    const r = await post("/oauth/token", body);
    assert.equal(r.status, 400);
    const answer = JSON.parse(await r.text());
    assert.equal(answer.error, "invalid_grant");
    for (const k of ["access_token", "refresh_token", "id_token"]) assert.ok(!(k in answer), k);
  }
  assert.equal(JSON.parse(await (await post("/oauth/token", "grant_type=client_credentials")).text()).error, "unsupported_grant_type");
  assert.equal(JSON.parse(await (await post("/oauth/token", "grant_type=authorization_code&code=x")).text()).error, "invalid_request");
});

test("Tek-1129: every revocation POST answers 200 without a body, and other methods do not", async () => {
  for (const body of ["token=x&token_type_hint=refresh_token", "token=y", ""]) {
    const r = await post("/oauth/revoke", body);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get("cache-control"), "no-store");
    assert.equal(r.headers.get("access-control-allow-origin"), "*");
    assert.equal(r.headers.get("set-cookie"), null);
    assert.equal(await r.text(), "");
  }
  assert.equal((await get("/oauth/revoke")).status, 400);
  assert.equal((await get("/oauth/revoke", { method: "PUT" })).status, 405);
  const preflight = await get("/oauth/revoke", { method: "OPTIONS" });
  assert.equal(preflight.status, 204);
  assert.match(preflight.headers.get("access-control-allow-methods") || "", /POST/);
});

test("Tek-1129: a refused method at the three OAuth addresses can be read by a script on another site", async () => {
  for (const path of ["/oauth/authorize", "/oauth/token", "/oauth/revoke"]) {
    const r = await get(path, { method: "PUT" });
    assert.equal(r.status, 405, path);
    assert.equal(r.headers.get("access-control-allow-origin"), "*", path);
    assert.equal(r.headers.get("cross-origin-resource-policy"), "cross-origin", path);
  }
});

test("the document is declared in the OpenAPI spec", async () => {
  const spec = JSON.parse(await (await get("/openapi.json")).text());
  assert.ok(spec.paths["/.well-known/poppy.json"]?.get, "GET /.well-known/poppy.json is declared");
});

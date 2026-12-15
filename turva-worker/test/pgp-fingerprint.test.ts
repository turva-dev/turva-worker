import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import worker from "../src/worker.ts";
import { validatorEnv } from "../test-support/validator-env.ts";

// Audit round 35, K10: the /contact page states two OpenPGP fingerprints and nothing
// checked them against the keys the Worker serves. This test computes each fingerprint
// from the served key block and requires it to appear verbatim in the markdown twin of
// /contact, and it pins both values as literals so a changed key or a changed page fails.
const env = validatorEnv();
const get = (path: string) => worker.fetch(new Request("https://turva.dev" + path), env);

const EXPECTED_V4 = "96EA E8CF 3B99 FB0E 8E28 7426 C5E6 B20F 8FF0 7FC6";
const EXPECTED_V6 = "43DA 21C6 8589 9321 BD1A 70C0 AD85 25CE B408 3B71 DF22 6EFC BE5C 737C BDDA 8DA7";

// Base64 between the armor lines; armor headers end at the first blank line and the
// CRC24 line starts with "=".
function dearmor(text: string): Buffer {
  const b64: string[] = [];
  let inArmor = false, pastHeaders = false;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (line.startsWith("-----BEGIN")) { inArmor = true; continue; }
    if (line.startsWith("-----END")) break;
    if (!inArmor) continue;
    if (!pastHeaders) { if (line === "") pastHeaders = true; continue; }
    if (line === "" || line.startsWith("=")) continue;
    b64.push(line);
  }
  return Buffer.from(b64.join(""), "base64");
}

// Walks the packets (RFC 9580 section 4.2, new and old format headers) and returns the
// body of the first primary public key packet (tag 6).
function firstPrimaryPublicKeyBody(bytes: Buffer): Buffer {
  let i = 0;
  while (i < bytes.length) {
    const first = bytes[i];
    assert.equal(first & 0x80, 0x80, "not an OpenPGP packet header");
    let tag: number, hs: number, bl: number;
    if (first & 0x40) {
      tag = first & 0x3f;
      const l = bytes[i + 1];
      if (l < 192) { bl = l; hs = 2; }
      else if (l < 224) { bl = ((l - 192) << 8) + bytes[i + 2] + 192; hs = 3; }
      else if (l === 255) { bl = bytes.readUInt32BE(i + 2); hs = 6; }
      else assert.fail("partial body lengths are not expected in a key block");
    } else {
      tag = (first >> 2) & 0x0f;
      const lt = first & 0x03;
      if (lt === 0) { bl = bytes[i + 1]; hs = 2; }
      else if (lt === 1) { bl = bytes.readUInt16BE(i + 1); hs = 3; }
      else if (lt === 2) { bl = bytes.readUInt32BE(i + 1); hs = 5; }
      else assert.fail("indeterminate length is not expected in a key block");
    }
    if (tag === 6) return bytes.subarray(i + hs, i + hs + bl);
    i += hs + bl;
  }
  return assert.fail("no primary public key packet found");
}

function groups(hex: string): string {
  return hex.toUpperCase().replace(/(.{4})(?=.)/g, "$1 ");
}

function fingerprint(body: Buffer): string {
  if (body[0] === 4) {
    // RFC 9580 section 5.5.4.1: a v4 fingerprint IS SHA-1 over 0x99, a two-byte length and the body.
    const head = Buffer.from([0x99, (body.length >> 8) & 0xff, body.length & 0xff]);
    return groups(createHash("sha1").update(head).update(body).digest("hex"));
  }
  if (body[0] === 6) {
    // RFC 9580 section 5.5.4.2: SHA-256 over 0x9B, a four-byte length and the body.
    const head = Buffer.alloc(5);
    head[0] = 0x9b;
    head.writeUInt32BE(body.length, 1);
    return groups(createHash("sha256").update(head).update(body).digest("hex"));
  }
  return assert.fail("unexpected key version " + body[0]);
}

test("PGP: both fingerprints the /contact page states match the keys served at /pgp-key.asc and /pgp-key-v6.asc", async () => {
  const keyV4 = await get("/pgp-key.asc");
  const keyV6 = await get("/pgp-key-v6.asc");
  assert.equal(keyV4.status, 200);
  assert.equal(keyV6.status, 200);
  const fp4 = fingerprint(firstPrimaryPublicKeyBody(dearmor(await keyV4.text())));
  const fp6 = fingerprint(firstPrimaryPublicKeyBody(dearmor(await keyV6.text())));
  assert.equal(fp4, EXPECTED_V4, "the version 4 key changed");
  assert.equal(fp6, EXPECTED_V6, "the version 6 key changed");
  const contact = await get("/contact.md");
  assert.equal(contact.status, 200);
  const md = await contact.text();
  assert.ok(md.includes(fp4), "/contact.md must state the version 4 fingerprint " + fp4);
  assert.ok(md.includes(fp6), "/contact.md must state the version 6 fingerprint " + fp6);
});

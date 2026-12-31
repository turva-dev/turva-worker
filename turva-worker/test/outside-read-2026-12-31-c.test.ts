import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "../src/worker.ts";
import { visibleText } from "../test-support/html-text.ts";

// The fifth outside read of 2026-12-31 (site 3.322.8). Each test fails on the text of that version.
const text = async (path: string, accept = "*/*") => (await worker.fetch(new Request("https://turva.dev" + path, { headers: { accept } }), {})).text();

// K1: the document promises only what it describes, and it has no procedure for correcting metadata.
test("/auth.md does not promise to describe corrections of metadata", async () => {
  const body = (await text("/auth.md")).replace(/\s+/g, " ");
  assert.match(body, /This document describes how an operator can register an agent identity and revoke prior correspondence\./);
  assert.doesNotMatch(body, /metadata corrections/);
});

// K2: a restore point and the session records can hold an earlier version of a client's file too, as the same pages say.
test("/legal and /services do not say that only the backups hold earlier versions of client files", async () => {
  for (const path of ["/legal", "/services"]) {
    const html = await text(path, "text/html");
    for (const [form, body] of [["Markdown", await text(path + ".md")], ["the page", visibleText(html)], ["the HTML with its structured data", html]] as const) {
      assert.doesNotMatch(body, /only inside/, path + ", " + form);
    }
  }
  assert.match(await text("/legal.md"), /Earlier versions of client files can remain in backups, restore points and session records\./);
  assert.match(await text("/services.md"), /A backup copy stays until its rotation replaces it, earlier versions of files included\./);
});

// K6: the sentence names both cases that give the warning and does not point at a warning the page has not mentioned.
test("the validator page says when the summary check gives a warning", async () => {
  for (const body of [await text("/llms-txt-validator.md"), visibleText(await text("/llms-txt-validator", "text/html"))]) {
    assert.match(body, /If the summary is missing, or comes later but before the first H2, the check warns\./);
    assert.doesNotMatch(body, /the same warning/);
  }
});

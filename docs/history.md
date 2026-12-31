# History

This page holds dated history moved out of the README and SECURITY.md of turva-worker. The current state is in the [README](../README.md) and in [SECURITY.md](../SECURITY.md).

## Closed advisories

These are the earlier advisories against `undici` and `ws` in the development tree, moved here from SECURITY.md.

An earlier set, ten
advisories in `undici` 7.29.0, cleared on 2026-10-01, when wrangler 4.145.0
brought in the patched `undici` 7.29.1. Three later advisories against that `undici` 7.29.1,
GHSA-4qv8-2p9j-2685, GHSA-f72v-6w45-q472 and GHSA-xjj6-f33q-929c, all fixed in
7.30.1, cleared on 2026-10-26, when wrangler 4.153.0 brought in `miniflare`
5.20261023.0-beta, which pinned `undici` at exactly 7.30.1.

An `overrides` entry forced `ws` to `^8.23.0` from 2026-12-02. It cleared
GHSA-37g9-w4hg-h9qr in `ws` 8.21.0, which `miniflare` pulls in through wrangler.
In the 8.x line the advisory covers 8.0.0 to 8.22.2. `ws` was in the
development tree only.
Wrangler 4.171.1 brought in `miniflare` 5.20261203.0-beta, which declares `ws`
at exactly 8.23.1, so the entry was removed on 2026-12-07.

## From JavaScript to TypeScript

Until 20 October 2026 the Worker was one JavaScript file, `src/worker.js`, with 15 798 lines. That day it was renamed to `src/worker.ts` as a byte-identical copy, in site release 3.211.2. Types were then added in steps until `tsc` passed with `strict` on 21 October 2026, in site release 3.211.3. The tests and `tools/verify.mts` moved to TypeScript in the same work. `tools/verify.mts` now fails if a JavaScript file appears in the repository.

Renaming alone did not change what the site serves. Wrangler bundled the TypeScript source to the same bytes as the JavaScript source apart from one header comment line, so the signed manifests kept their signatures. Before the move, a strict type check of the JavaScript reported 644 errors. Typing the hosted llms.txt validator found two inputs on which it could leave `undefined` in a check's detail. A real fetch never produces them. Release 3.211.3 fixed both.

The release lines of 3.211.2 and 3.211.3 are in [worker-release-history.txt](worker-release-history.txt).

# Security Policy

## Supported Versions

The site is a Cloudflare Worker, deployed by hand with Wrangler from `main` after each release. Only the
currently deployed version is supported. There are no released version branches.

| Version | Supported |
| ------- | --------- |
| Current (deployed from main) | :white_check_mark: |

## Open advisories

The deployed Worker carries third-party runtime code.
`turva-worker/package.json` declares two runtime dependencies, each pinned to
an exact version. Since 2026-09-11 the Worker imports `markdown-parity-check`
for the hosted check at `/markdown-parity-check`. Since version 3.284.0 it also
imports `css-what`, the selector parser that `markdown-parity-check` already
used through `css-select`, so that the route can count a selector's limits
before the check runs. Wrangler bundles both into the deployed script together
with the code they use from their own dependencies, such as `htmlparser2` and
the `micromark` parsers. `turva-worker/package-lock.json` resolves the
runtime tree to 69 packages, both of them included.

An advisory against a package in that tree can reach production, and it is
handled as a production issue: the pin moves to a fixed version and the Worker
is redeployed. The hosted check parses only turva.dev pages that the Worker
renders itself. It answers 403 for a well-formed public address on another
host, and 400 or 422 for an address it refuses as malformed or not public.
That narrows what input reaches the parsers. It does not make such an
advisory irrelevant.

`devDependencies` holds `wrangler` and, since 2026-10-20, the type checker
`typescript` with the type packages `@cloudflare/workers-types` and
`@types/node`. Advisories against them and their own dependencies are in the
build and test toolchain. They are still
cleared as they appear, because this repository is a reference implementation
people fork. `npm audit` finds no advisories in the runtime tree and none in
the full tree, which adds those development packages. Checked 2026-12-08: both
reported 0 vulnerabilities. The full tree had held one advisory, GHSA-37g9-w4hg-h9qr
in `ws` 8.21.0, which `miniflare` pulls in
through wrangler. The advisory covers 8.0.0 to 8.22.2 and was in the development tree only. Since wrangler
4.171.1, `miniflare` 5.20261203.0-beta declares `ws` at exactly 8.23.1, so the
`overrides` entry that had forced `ws` to `^8.23.0` was removed on 2026-12-07, and the lockfile
still resolves 8.23.1. On 2026-10-06 the full
tree reported three vulnerable packages: `wrangler`, `miniflare` and `sharp`.
All three traced to `sharp` 0.35.4 and GHSA-wq5f-xc86-pv6w, a high advisory
in the librsvg that `sharp` bundles. `miniflare` 5.20261006.0-alpha, which
wrangler 4.148.0 pulled in, pinned `sharp` at exactly 0.35.4.
`package.json` carried an `overrides` entry forcing `sharp` to `^0.35.5`, the
fixed release, until 2026-10-09, when wrangler 4.149.0 brought in `miniflare`
5.20261006.1-alpha, which pins `sharp` at exactly 0.35.5. The override and
the `allowScripts` key for 0.35.4 came out then. None of these advisories was
in the runtime tree. None reached the deployed Worker. An earlier set, ten
advisories in `undici` 7.29.0, cleared when wrangler 4.145.0 brought in the
patched `undici` 7.29.1. Three later advisories against that `undici` 7.29.1,
GHSA-4qv8-2p9j-2685, GHSA-f72v-6w45-q472 and GHSA-xjj6-f33q-929c, all fixed in
7.30.1, cleared on 2026-10-26, when wrangler 4.153.0 brought in `miniflare`
5.20261023.0-beta, which pinned `undici` at exactly 7.30.1.
Since 2026-11-21, `miniflare` pins `undici` at exactly 7.30.2; wrangler
4.171.1 brings in `miniflare` 5.20261203.0-beta, which keeps that pin.

`esbuild` is in the toolchain only as a dependency of wrangler. Wrangler
4.171.1 declares it at exactly `0.28.2`. The fix for GHSA-g7r4-m6w7-qqqr, an
arbitrary file read in the esbuild development server on Windows, landed in
`0.28.1`. `turva-worker/package-lock.json` resolves `0.28.2`, and
`turva-worker/package.json` does not override it.

## Reporting a Vulnerability

If you discover a security vulnerability, please report it privately
by emailing **info@turva.dev**. Send encrypted reports to erik@turva.dev. The OpenPGP key is at https://turva.dev/pgp-key.asc.

Please do not open a public issue for security reports.

You can expect an initial response within one business day. If the issue is
confirmed, a fix will be prioritized and you'll be kept informed of progress.

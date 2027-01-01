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
with the code they use from their own dependencies, such as `parse5` and
the `micromark` parsers. `turva-worker/package-lock.json` resolves the
runtime tree to 71 packages, both of them included.

An advisory against a package in that tree can reach production, and it is
handled as a production issue: the pin or the lockfile moves to a fixed version
and the Worker is redeployed. The hosted check parses only turva.dev pages that the Worker
renders itself. It answers 403 for a well-formed public address on another
host, and 400 or 422 for an address it refuses as malformed or not public.
That narrows what input reaches the parsers. It does not make such an
advisory irrelevant.

Six such advisories came out on 2026-12-22 against `domutils` 4.0.2 and
earlier, which `css-select` and `htmlparser2` use. Two have high severity:
GHSA-42h4-gpjh-8xhf and GHSA-67qx-9g9r-35qr. The other four have moderate
severity: GHSA-qx47-vpjg-465w, GHSA-f3vc-4w2g-4762, GHSA-5pwf-qwq7-cwxj and
GHSA-pvqx-4ghw-x6gp. All six need a document that is very wide or very deeply
nested, and they make the library slow, exhaust its memory or overflow its call
stack. The deployed Worker carried `domutils` 4.0.2 until 2026-12-23, when site
version 3.316.2 moved it to 4.1.2. The hosted check reads only turva.dev pages.
None of them is wide or deep enough to trigger one of these.

`devDependencies` holds `wrangler` and, since 2026-10-20, the type checker
`typescript` with the type packages `@cloudflare/workers-types` and
`@types/node`. Advisories against them and their own dependencies are in the
build and test toolchain. Since 2026-12-22 `devDependencies` also lists six
packages that the tests import: four Markdown parsing packages, and
`htmlparser2` and `css-select`, which the tests' stand-in for a browser uses.
All except `htmlparser2` are part of the runtime tree too,
through `markdown-parity-check`, so an advisory against one of those five is a
production issue. `htmlparser2` left the runtime tree in site version 3.319.3.
That version moved to `markdown-parity-check` 0.3.1, which uses `parse5` in its
place. The toolchain advisories are still
cleared as they appear, because this repository is a reference implementation
people fork. `npm audit` finds no advisories in the runtime tree and none in
the full tree, which adds the development packages. Checked 2027-01-01: both
reported 0 vulnerabilities. Until 2026-12-31 the lockfile held `ws` 8.23.1, which
`miniflare` pulls in through wrangler. Four advisories cover that version:
GHSA-rx28-c24h-x234 and GHSA-w7p6-25gg-jppr, fixed in 8.23.2, and
GHSA-8862-65x6-997w and GHSA-25qv-j4h4-x525, fixed in 8.23.4. All four are
denial of service by a WebSocket peer: one fills the memory of the other side,
one crashes its process and two keep it busy. `ws` is in the development tree
only. `miniflare` 5.20261217.1 declares it at exactly 8.23.1, so an `overrides`
entry in `package.json` forces `ws` to `^8.23.4` and the lockfile resolves
8.23.4. The entry comes out when `miniflare` itself declares 8.23.4 or later.
On 2026-10-06 the full
tree reported three vulnerable packages: `wrangler`, `miniflare` and `sharp`.
All three traced to `sharp` 0.35.4 and GHSA-wq5f-xc86-pv6w, a high advisory
in the librsvg that `sharp` bundles. `miniflare` 5.20261006.0-alpha, which
wrangler 4.148.0 pulled in, pinned `sharp` at exactly 0.35.4.
`package.json` carried an `overrides` entry forcing `sharp` to `^0.35.5`, the
fixed release, until 2026-10-09, when wrangler 4.149.0 brought in `miniflare`
5.20261006.1-alpha, which pins `sharp` at exactly 0.35.5. The override and
the `allowScripts` key for 0.35.4 came out then. None of the advisories in this
paragraph was in the runtime tree or reached the deployed Worker. Earlier advisories against `undici` and `ws` are recorded with their dates in [docs/history.md](docs/history.md).
Since 2026-12-12 the lockfile has held a `miniflare` that pins `undici` at
exactly 8.13.1. `miniflare` 5.20261208.0 moved the pin from 7.30.2, and
wrangler 4.177.0 brings in `miniflare` 5.20261217.1, which keeps it.

`esbuild` is in the toolchain only as a dependency of wrangler. Wrangler
4.177.0 declares it at exactly `0.28.2`. The fix for GHSA-g7r4-m6w7-qqqr, an
arbitrary file read in the esbuild development server on Windows, landed in
`0.28.1`. `turva-worker/package-lock.json` resolves `0.28.2`, and
`turva-worker/package.json` does not override it.

## Reporting a Vulnerability

If you discover a security vulnerability, please report it privately
by emailing **info@turva.dev**. Send encrypted reports to erik@turva.dev. The OpenPGP key is at https://turva.dev/pgp-key.asc.

Please do not open a public issue for security reports.

You can expect an initial response within one business day. If the issue is
confirmed, a fix will be prioritized and you'll be kept informed of progress.

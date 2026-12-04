# Third-party notices

This repository's own source is MIT licensed (see LICENSE). It also carries a small amount of
data copied from a third-party package rather than imported as a runtime dependency. This file
gives that data's own license, in full, as its own terms require.

The deployed Worker also contains third-party code that is not copied into this repository. Wrangler bundles the runtime npm packages into the script. The lockfile resolves 69 of them: 61 under the MIT license, 7 under BSD-2-Clause and 1 under ISC. The file turva-worker/package-lock.json lists each package with its license.

## character-entities

- Package: [character-entities](https://github.com/wooorm/character-entities)
- Version used: 2.0.2
- Where: `turva-worker/src/worker.ts`, the `NAMED_REFERENCE_DATA` table (the WHATWG named
  character reference list used to decode HTML entities in the llms.txt validator)
- License: MIT
- Copyright: (c) 2015 Titus Wormer <tituswormer@gmail.com>

```
(The MIT License)

Copyright (c) 2015 Titus Wormer <tituswormer@gmail.com>

Permission is hereby granted, free of charge, to any person obtaining
a copy of this software and associated documentation files (the
'Software'), to deal in the Software without restriction, including
without limitation the rights to use, copy, modify, merge, publish,
distribute, sublicense, and/or sell copies of the Software, and to
permit persons to whom the Software is furnished to do so, subject to
the following conditions:

The above copyright notice and this permission notice shall be
included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED 'AS IS', WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT.
IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY
CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT,
TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE
SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
```

## Boxicons

- Package: [boxicons](https://www.npmjs.com/package/boxicons)
- Version used: 2.0.8
- Where: `turva-worker/src/worker.ts`, the Mastodon icon in `footerHtml` (the path matches the package's
  `bxl-mastodon.svg` with three numeric differences)
- License: Creative Commons Attribution 4.0 International (CC BY 4.0) for the icon files. The
  package.json of version 2.0.8 declares `(CC-BY-4.0 OR OFL-1.1 OR MIT)`, and its README assigns the
  icon (.svg) files to CC 4.0, the font files to SIL OFL 1.1 and the other files to MIT. The README
  adds that attribution is not required but appreciated. Licence text:
  https://creativecommons.org/licenses/by/4.0/legalcode. The icon is credited here to its authors,
  the Boxicons project, and was adapted (three numeric differences in the path).

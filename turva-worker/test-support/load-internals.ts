// Loads functions that src/worker.ts does not export, for the tests that call them directly. The source is
// read from disk, its types are stripped, its two imports and its export list are taken out, and the rest is
// evaluated with new Function, which returns the named declarations. The imported names are undefined in that
// copy, so only functions that do not call into those two packages can be run through it. The caller states the
// signatures in T. Nothing checks them against the source: a name that no longer exists there throws a
// ReferenceError when the loader runs. It lives here and not in test/, because every file under test/ is run and
// counted as a test file.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypes } from "./strip-types.ts";

export function loadInternals<T>(names: readonly (keyof T & string)[]): T {
  let src = stripTypes(readFileSync(new URL("../src/worker.ts", import.meta.url), "utf8"));
  const imp = /^import \{[^}]*\} from "markdown-parity-check";(\r?)$/m;
  const cssImp = /^import \{[^}]*\} from "css-what";(\r?)$/m;
  const exp = /\nexport \{[^}]*\};?\s*$/;
  assert.ok(imp.test(src) && cssImp.test(src) && exp.test(src), "worker.ts has its two imports and its export list");
  src = src.replace(imp, "$1").replace(cssImp, "$1").replace(exp, "\n");
  return new Function('"use strict";\n' + src + "\nreturn { " + names.join(", ") + " };")() as T;
}

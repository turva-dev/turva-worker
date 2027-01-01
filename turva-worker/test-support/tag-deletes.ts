// Looks for the replace calls that CodeQL can report as js/incomplete-multi-character-sanitization, for the test tag-strip-sources.test.ts.
// turva-worker and turva-mcp each hold this file, byte for byte the same.
//
// CodeQL reads both public repositories after each push, their tests included. A replace call that deletes tags in one pass can open
// that alert, because a tag split around an inner one can survive a single pass. New tests have opened it more than once.
//
// The scan reads replace and replaceAll calls whose replacement is an empty string, or a function on one line that returns one in a form
// named above REPLACEMENT, and that hold their regular expression themselves or name a constant of the same file that holds it. It tries each expression that names the character < on the samples below. As in CodeQL's own
// query, a lookaround and a word boundary count as nothing: /<(?:a|i)(?=[\s>])[^>]*>/ never deletes <iframe>, but the query reads it as
// <i and then any characters. It is not CodeQL and does not promise its result: an expression built with new RegExp or imported from
// another file, one that fits none of the samples, a replacement written in any other way and the other kinds of the same alert are left
// to CodeQL. It also reports some calls that CodeQL accepts, such as an expression with an anchor beside the tag.
const SAMPLES = [
  ["<script", "<script>x</script>"], ["<script", '<script type="application/ld+json">x</script>'], ["<style", "<style>x</style>"], ["<iframe", "<iframe>x</iframe>"],
  ["<script", "<script/>"], ["<script", "<script />"], ["<script", '<script class="x">'], ["<script", '<script src="a"></script>'], ["<cript", "<cript>"], ["<scrip", "<scrip>"], ["<!--", "<!-- x -->"]
] as const;
const EXPRESSION = /\/((?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\[\n])+)\/([a-z]*)/.source;
const EMPTY = /(?:""|''|``)/.source;
// "", or a function that can return it: () => "", (m: string): string => "", m => keep.has(m) ? m : "", m => kept[m] || "", (m) => { n++; return ""; },
// function () { return ""; }. What stands before the "" does not run into a later replace call on the same line, which is then read itself.
const HEAD = "(?:function\\s*)?(?:\\w+|\\([^()\\n]*\\))(?:\\s*:\\s*\\w+)?\\s*(?:=>\\s*)?";
const REPLACEMENT = "(?:" + HEAD + "(?:(?:(?!\\.replace)[^\\n]){0,200}?(?:\\breturn\\s+|(?:[?:]|\\|\\||&&)\\s*))?)?" + EMPTY + "(?:\\s*:[^\\n]{0,100}?)?(?:;?\\s*\\})?";
const EMPTY_REPLACE = new RegExp("\\.replace(?:All)?\\s*\\(\\s*(?:" + EXPRESSION + "|([A-Za-z_$][\\w$]*))\\s*,\\s*" + REPLACEMENT + "\\s*,?\\s*\\)", "g");
const CONSTANT = new RegExp("\\b(?:const|let|var)\\s+([A-Za-z_$][\\w$]*)\\s*(?::\\s*RegExp\\s*)?=\\s*" + EXPRESSION, "g");
// The accepted loop is do { prev = text; text = text.replace(...); } while (text !== prev); and nothing else, so that it runs until nothing changes.
const LOOP_HEAD = /\bdo\s*\{\s*(\w+)\s*=\s*(?!\1\b)(\w+);\s*\2\s*=\s*\2$/;

/** The expression without its lookarounds and word boundaries. */
function withoutAssertions(expression: string): string {
  let out = "";
  let inClass = false;
  for (let i = 0; i < expression.length; i++) {
    const two = expression.slice(i, i + 2);
    if (two[0] === "\\") {
      if (inClass || !/[bB]/.test(two[1] ?? "")) out += two;
      i++;
    } else if (!inClass && /^\(\?<?[=!]/.test(expression.slice(i, i + 4))) {
      i = groupEnd(expression, i);
    } else {
      if (two[0] === "[") inClass = true;
      else if (two[0] === "]") inClass = false;
      out += two[0];
    }
  }
  return out;
}

/** The index of the parenthesis that closes the group opened at `start`. */
function groupEnd(expression: string, start: number): number {
  let depth = 0;
  let inClass = false;
  for (let i = start; i < expression.length; i++) {
    const c = expression[i];
    if (c === "\\") i++;
    else if (inClass) inClass = c !== "]";
    else if (c === "[") inClass = true;
    else if (c === "(") depth++;
    else if (c === ")" && --depth === 0) return i;
  }
  return expression.length;
}

/** The calls that delete the start of a sample, each with its line and whether it stands in the accepted loop. */
export function tagDeletes(source: string): { line: number; repeated: boolean }[] {
  const constants = new Map<string, [string, string]>();
  for (const held of source.matchAll(CONSTANT)) constants.set(held[1]!, [held[2]!, held[3]!]);
  return [...source.matchAll(EMPTY_REPLACE)].flatMap((call) => {
    const text = call[0];
    const [expression, letters] = call[1] !== undefined ? [call[1], call[2]!] : constants.get(call[3]!) ?? ["", ""];
    if (!expression.includes("<")) return [];
    const tried = new RegExp(withoutAssertions(expression), [...new Set(letters + "g")].join(""));
    if (!SAMPLES.some(([start, sample]) => [...("a " + sample + " b\n" + sample + "\nc").matchAll(tried)].some((m) => m[0].includes(start)))) return [];
    const end = call.index + text.length;
    const head = LOOP_HEAD.exec(source.slice(Math.max(0, call.index - 200), call.index));
    const tail = source.slice(end, end + 200).replace(/\s+/g, "");
    const repeated = head !== null && tail.startsWith(";}while(" + head[2] + "!==" + head[1] + ")");
    return [{ line: source.slice(0, call.index).split("\n").length, repeated }];
  });
}

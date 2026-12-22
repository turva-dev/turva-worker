// The visible text of an HTML page this worker rendered, for tests that compare a page with its Markdown twin.
// It lives in test-support/ and not in test/, because every file under test/ is run and counted as a test file.
//
// The script and style blocks are cut by index scans and not by a pattern. A pattern such as <script ... </script>
// misses an end tag written as </script > or </SCRIPT>, which a browser still accepts, so text after such a tag
// would be dropped or kept by accident. The scan lowercases a copy for the search, takes the end tag up to its
// closing ">", and drops the rest of the page when a block is never closed, as a browser does.

function dropBlocks(html: string, tag: string): string {
  const lower = html.toLowerCase();
  const open = "<" + tag;
  const close = "</" + tag;
  let out = "";
  let at = 0;
  for (;;) {
    const start = lower.indexOf(open, at);
    if (start < 0) { out += html.slice(at); break; }
    // "<scripted" is another element: the tag name must end here.
    const after = lower.charAt(start + open.length);
    if (after !== ">" && after !== "/" && after !== " " && after !== "\t" && after !== "\n" && after !== "\r" && after !== "\f") {
      out += html.slice(at, start + open.length);
      at = start + open.length;
      continue;
    }
    out += html.slice(at, start) + " ";
    // The end tag name must end here too: "</scripted>" inside a block does not close it.
    let end = lower.indexOf(close, start + open.length);
    while (end >= 0) {
      const next = lower.charAt(end + close.length);
      if (next === ">" || next === "/" || next === " " || next === "\t" || next === "\n" || next === "\r" || next === "\f") break;
      end = lower.indexOf(close, end + close.length);
    }
    if (end < 0) break;
    const gt = lower.indexOf(">", end + close.length);
    if (gt < 0) break;
    at = gt + 1;
  }
  return out;
}

/** The page without the spans that keep a number on one line, for a test that compares its markup. */
export const unwrapNumbers = (html: string): string => html.replace(/<span class="nb">([^<]*)<\/span>/g, "$1");

export function visibleText(html: string): string {
  return dropBlocks(dropBlocks(html, "script"), "style")
    .replace(/<[^>]+>/g, " ")
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .replace(/\s+([.,;:])/g, "$1");
}

// A small browser for the tests of the page scripts. It is built from the HTML the Worker serves and runs the scripts that HTML
// links or holds, so a renamed id, a moved block or a hidden attribute fails a test the way it fails a visitor. Earlier tests gave each
// script a table of hand-made elements, and a page that was broken for a visitor could pass every one of them (Codex round 11 J02).
// It lives in test-support/ and not in test/, because every file under test/ is run and counted as a test file.
//
// Modelled: ids, selectors and tree structure; bubbling events; focus, which a hidden element and one in a closed details refuse;
// key presses, which go to the focused field or are lost; text fields, checkboxes and radio groups with their default values; the
// line breaks and the white space that a browser takes out of the text of a one-line field and of an address field;
// the toggle event of a details element that opens or closes, which waits until the event that runs has ended; text that a script has
// made invisible, which keeps its room; a press, which begins with the pointer, and which gives the focus to the nearest element around it
// that can have it, or to the body with a caret in the text; the part of the window that an on-screen keyboard leaves while a text field has
// the focus; a link to a place on the same page;
// deferred scripts; the fragment jump and autofocus, and the jump that Chromium and WebKit make once more when the page has been read to
// its end; a step back over such a link, with the state that a script has kept in the entry; a submit that sends the form's own fields to
// the form's own action, or only moves within the page when that is the address the page has; redirects; which element the window was
// last moved to, and a window that keeps its distance from the top of the page until the page gets too short for it; the free space
// around a refused field when a script brings it into the window; a clock that moves only when a test moves it; leaving the page and
// coming back to it from the back-forward cache.
// Not modelled: layout, for which the order of the shown elements that hold something stands in, CSS other than the rules for the room of
// a control that waits for its script and for that free space, the scroll that a browser does when an element gets the focus, tab
// order, the entries of the history before this page, and what one browser does differently from another. Those are checked in a real
// browser.
import { DomUtils, parseDocument } from "htmlparser2";
import { is, selectAll, selectOne } from "css-select";
import worker from "../src/worker.ts";

type Root = ReturnType<typeof parseDocument>;
type Tag = Extract<Root["children"][number], { attribs: { [name: string]: string } }>;
type Handler = (event: any) => void;
type State = { value?: string; checked?: boolean; style?: Record<string, string> };

const ORIGIN = "https://turva.dev";
const FOCUSABLE = "a[href],button,input,select,textarea,summary,[tabindex]";
const TEXT_FIELD = 'input:not([type]),input[type="text"],input[type="url"],input[type="search"],input[type="email"],textarea';
/** Every shown element that holds something is one line, or as many as the test says, and it begins right below the one before it. An
 *  empty one takes no room, so a text that a script writes into it moves what is below, unless the script has given it a height before. */
export const LINE = 20;
/** What takes room without any text in it. */
const BOX = "input,select,textarea,img,svg,hr,br";

const limiter = (success: boolean) => ({ limit: async () => ({ success }) });
/** Bindings under which every check runs, and the same with both tools over their rate limit. */
export const OPEN = { PARITY_LIMITER: limiter(true), VALIDATOR_LIMITER: limiter(true), VALIDATOR_HOST_LIMITER: limiter(true), RATE_LIMITER: limiter(true) };
export const LIMITED = { ...OPEN, PARITY_LIMITER: limiter(false), VALIDATOR_LIMITER: limiter(false) };

export interface El {
  id: string;
  className: string;
  hidden: boolean;
  open: boolean;
  value: string;
  checked: boolean;
  textContent: string;
  readonly tagName: string;
  readonly href: string;
  /** What a script has written into the style of the element. The rules of the page are not modelled. */
  readonly style: Record<string, string>;
  /** Nothing hidden on the way up, and no closed details around it other than its own summary. */
  readonly shown: boolean;
  readonly parentNode: El | null;
  getAttribute(name: string): string | null;
  hasAttribute(name: string): boolean;
  removeAttribute(name: string): void;
  matches(selector: string): boolean;
  closest(selector: string): El | null;
  querySelector(selector: string): El | null;
  querySelectorAll(selector: string): El[];
  contains(other: unknown): boolean;
  focus(): void;
  blur(): void;
  /** Distances from the top edge of the window. */
  getBoundingClientRect(): { top: number; bottom: number; height: number };
}

export interface Page {
  res: Response;
  status: number;
  html: string;
  location: { href: string; pathname: string; search: string; hash: string };
  /** How many times a script has written the history entry the page stands on. */
  rewrites: number;
  store: Record<string, string>;
  clipboard: string[];
  $(selector: string): El | null;
  $$(selector: string): El[];
  /** The id of the element that has the focus, or its tag name when it has no id. */
  readonly active: string;
  /** The element that has the focus. */
  readonly focused: El;
  /** The id, or the tag name, of the element at the top edge of the window, which a script, the fragment or the visitor moved it to.
   *  "" when the window is at the top of the page. */
  readonly at: string;
  /** The visitor scrolls until this element is at the top edge of the window, or until the edge is this many pixels below its top. */
  scroll(target: string | El, past?: number): void;
  /** Key presses that had no field to go to. */
  lost: string;
  /** The id of the field the browser's own validation stopped a press at. */
  stopped: string;
  /** The text of an element, white space folded, or null when the page has no such element or does not show it. A text that a script has
   *  made invisible is "", like one that it has emptied: a visitor sees the room of it and no text. */
  text(selector: string): string | null;
  /** Key presses: each goes to the field that has the focus at that moment. */
  type(text: string): void;
  /** A key that writes nothing, such as Escape. It goes to the element that has the focus. The second argument is for what else the event
   *  tells of the key, such as isComposing. */
  key(name: string, more?: object): void;
  /** Everything the visitor does here comes before the toggle events of it, as when one key follows another at once. */
  atOnce(act: () => void): void;
  /** The visitor goes to a field and replaces its text. */
  fill(target: string | El, text: string): void;
  /** A click on anything but a submit button, plain text too. A checkbox and a radio button change as they do in a browser, and a link to a
   *  place on the same page moves the window and the focus there. No other link is followed. */
  click(target: string | El): void;
  /** A step in the history to another place on this page. The window goes there, and the focus stays on the element that has it. */
  step(hash: string): void;
  /** The visitor writes a place on this page into the address bar. The page stays, and the entry it leaves tells of no link. */
  address(hash: string): void;
  /** A step back over the link to a place on this page that was pressed last. The event brings what a script has kept in the entry. When
   *  the entry names a place that can have the focus, Chromium gives it the focus right after the event, WebKit right before it and
   *  Firefox not at all. The window is left where it is. */
  back(focus?: "after" | "before" | "never"): void;
  /** The step forward again after back(). The entry that is left keeps the state that a script has given it in the meantime. */
  forward(): void;
  /** A press of a submit button. Resolves to the page that answers, or to null when no request was sent: the page stopped the
   *  submit, or the form asked for the address the page has and the browser only moved to its fragment. */
  press(target: string | El, next?: Visit): Promise<Page | null>;
  /** Enter in a text field: the first submit button of its form is pressed, and the focus stays in the field. Resolves as press() does. */
  enter(next?: Visit): Promise<Page | null>;
  /** The visitor goes to another tab, to another window, or back to the page. The page gets no focus events in the meantime, and the
   *  element that has the focus gets its event when the visitor is back. */
  look(at: "page" | "tab" | "window"): void;
  /** Moves the clock and runs the timers that come due. */
  tick(ms: number): void;
  /** Lets settled promises run, such as the one of a clipboard write. */
  settle(): Promise<unknown>;
  /** The visitor goes to another page and comes back. The page was in the back-forward cache, and a field with
   *  autocomplete="off" is back at its default value, as the reactivate steps of the HTML standard say. */
  awayAndBack(): void;
  /** The text aria-describedby and aria-labelledby give for an element. */
  describedBy(e: El): string;
  labelledBy(e: El): string;
  errorOf(e: El): string;
  /** ARIA references and labels that point at an id the page does not have. */
  dangling(): string[];
}

export interface Visit {
  env?: object;
  init?: RequestInit;
  /** sessionStorage of the tab. A page opened by press() shares it with the page before. */
  store?: Record<string, string>;
  /** What the visitor does while the page itself is still on its way. All of it is here for him already. */
  reading?: (page: Page) => void;
  /** What the visitor does on the parsed page while the deferred scripts are still on their way. */
  parsed?: (page: Page) => void;
  /** What the visitor does after the scripts have run and the browser has placed the focus, before the load event. */
  placed?: (page: Page) => void;
  /** The browser places the focus before the deferred scripts run, as it does when they arrive late. */
  scriptsLate?: boolean;
  /** Scripts are switched off, on this page and on the pages opened from it. */
  noScripts?: boolean;
  /** The browser does not know the scripting media feature, so a control that waits for its script has no room yet. */
  older?: boolean;
  /** Height of the window, 800 when it is left out. */
  height?: number;
  /** Height of the on-screen keyboard, which covers the window from below while a text field has the focus. None when it is left out. */
  keyboard?: number;
  /** How many times larger the visitor has made the page with two fingers. The part of it that is in view is then as many times smaller. */
  zoom?: number;
  /** Texts that take more than one line, as large text in a narrow window does: a selector, and the number of lines. */
  rows?: Record<string, number>;
  /** The free space above a place when the window goes to it (scroll-margin-top): a selector, and the pixels. */
  margins?: Record<string, number>;
  /** How the page was opened, as the browser tells a script. A first visit when it is left out. */
  arrival?: "navigate" | "reload" | "back_forward";
}

export async function visit(path: string, options: Visit = {}): Promise<Page> {
  const env = options.env || OPEN;
  const ctx = { waitUntil() {}, passThroughOnException() {} };
  const fetchPage = (url: string, init?: RequestInit) => (worker as any).fetch(new Request(url, init), env, ctx) as Promise<Response>;
  let at = new URL(path, ORIGIN);
  const init = options.init || {};
  const headers = { accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8", "cf-connecting-ip": "203.0.113.7", ...(init.headers as Record<string, string>) };
  let res = await fetchPage(at.href, { ...init, headers });
  // The fragment of the address that was asked for stays over a redirect that names none.
  for (let hops = 0; hops < 5 && !init.method && [301, 302, 303, 307, 308].includes(res.status); hops++) {
    const next: URL = new URL(res.headers.get("location")!, at);
    if (!next.hash) next.hash = at.hash;
    at = next;
    res = await fetchPage(at.href, { headers });
  }
  const html = await res.text();
  const tree = parseDocument(html);
  const store = options.store || {};
  /** The controls that have their room on the page while they wait for a script. The styles have to hide such a control and also to give
   *  it back the display that the hidden attribute takes away. */
  const room = (!options.noScripts && !options.older && /@media screen and \(scripting:enabled\)\{((?:[^{}]*\{[^{}]*\})*)\}/.exec(html) || [])[1] || "";
  const named = (style: RegExp) => [...room.matchAll(/([^{}]*)\{([^{}]*)\}/g)].filter((rule) => style.test(rule[2])).flatMap((rule) => rule[1].split(","));
  const displayed = named(/display:(?!none)[a-z-]+!important/);
  const waiting = named(/visibility:hidden/).filter((control) => displayed.includes(control)).join(",");
  /** The space that the styles keep free above and below a refused field when it is brought into the window (scroll-margin-block). */
  const refusal = /(\.vform input\[aria-invalid="true"\])\{[^}]*scroll-margin-block:([\d.]+)rem min\(([\d.]+)rem,([\d.]+)vh\)/.exec(html);
  const around = (e: Node) => (refusal && e.matches(refusal[1]) ? [16 * +refusal[2], Math.min(16 * +refusal[3], window.innerHeight * +refusal[4] / 100)] : [0, 0]);
  const margin = (e: Node) => { for (const [s, n] of Object.entries(options.margins || {})) if (e.matches(s)) return n; return 0; };
  const wraps = new WeakMap<object, Node>();
  const states = new WeakMap<object, State>();
  const handlers = new WeakMap<object, Record<string, Handler[]>>();
  const clipboard: string[] = [];
  const window: any = {};
  let stands: Node | null = null;
  let distance = 0;
  const tall = (all: Node[]) => LINE * all.reduce((sum, e) => sum + (e.takesRoom ? e.rows : 0), 0);
  // An element comes right before everything inside it in this list, and the list is in the order of the page.
  const above = (e: Node) => { const all = $$("*"); return tall(all.slice(0, all.indexOf(e))); };
  const moveTo = (e: Node, past = 0) => { stands = e; distance = Math.max(0, above(e) + past); };
  const scrollY = () => Math.min(distance, Math.max(0, tall($$("*")) - window.innerHeight));

  const listen = (target: object, type: string, fn: Handler, how?: { once?: boolean }) => {
    const own = handlers.get(target) || {};
    let heard = false;
    (own[type] ||= []).push((event) => { if (heard && how && how.once) return; heard = true; fn(event); });
    handlers.set(target, own);
  };
  /** A details element that has opened or closed gets its toggle event when what runs now has ended, and only one for all of it. */
  const toggled = new Set<Node>();
  let running = 0;
  const atOnce = (act: () => void) => {
    running += 1;
    try { act(); } finally { running -= 1; }
    if (!running) for (const e of toggled) { toggled.delete(e); fire(e, "toggle", {}, false); }
  };
  const fire = (target: any, type: string, extra: object = {}, bubbles = true) => {
    let stopped = false;
    const event: any = { type, target, button: 0, defaultPrevented: false, preventDefault() { event.defaultPrevented = true; }, stopPropagation() { stopped = true; }, ...extra };
    atOnce(() => {
      for (let on = target; on && !stopped; on = on === window ? null : on === document ? window : on.parentNode || document) {
        event.currentTarget = on;
        for (const fn of [...((handlers.get(on) || {})[type] || [])]) fn(event);
        if (!bubbles) break;
      }
    });
    return event;
  };

  let made = 0;
  class Node implements El {
    node!: Tag;
    /** What an assertion sees of the element: it tells two elements apart, and a failure prints it. */
    readonly mark: string;
    // The tree is not enumerable, so a failed comparison of two elements does not print the page. One that did took 111 seconds and all of
    // the memory of the computer.
    constructor(node: Tag) {
      Object.defineProperty(this, "node", { value: node, enumerable: false });
      this.mark = `<${node.name}${node.attribs.id ? "#" + node.attribs.id : ""}>, element ${++made}`;
    }
    get state(): State { let s = states.get(this.node); if (!s) states.set(this.node, (s = {})); return s; }
    get tagName() { return this.node.name.toUpperCase(); }
    get id() { return this.node.attribs.id || ""; }
    set id(v: string) { this.node.attribs.id = v; }
    get className() { return this.node.attribs.class || ""; }
    set className(v: string) { this.node.attribs.class = v; }
    get classList() {
      const names = () => this.className.split(/\s+/).filter(Boolean);
      return {
        contains: (c: string) => names().includes(c),
        add: (c: string) => { if (!names().includes(c)) this.className = [...names(), c].join(" "); },
        remove: (c: string) => { this.className = names().filter((n) => n !== c).join(" "); }
      };
    }
    getAttribute(n: string): string | null { return this.node.attribs[n] ?? null; }
    hasAttribute(n: string) { return n in this.node.attribs; }
    setAttribute(n: string, v: string) { this.node.attribs[n] = String(v); }
    removeAttribute(n: string) { delete this.node.attribs[n]; }
    get hidden() { return "hidden" in this.node.attribs; }
    set hidden(v: boolean) { if (v) this.node.attribs.hidden = ""; else delete this.node.attribs.hidden; }
    get open() { return "open" in this.node.attribs; }
    set open(v: boolean) {
      if (v === this.open) return;
      if (v) this.node.attribs.open = ""; else delete this.node.attribs.open;
      atOnce(() => toggled.add(this));
    }
    get textContent(): string { return DomUtils.textContent(this.node); }
    set textContent(v: string) {
      for (const child of [...this.node.children]) DomUtils.removeElement(child);
      if (!v) return;
      const text: any = parseDocument("x").children[0];
      text.data = String(v);
      DomUtils.appendChild(this.node, text);
    }
    get type() { return this.node.attribs.type || (this.node.name === "button" ? "submit" : "text"); }
    get name() { return this.node.attribs.name || ""; }
    get defaultValue() { return this.node.attribs.value ?? ""; }
    get value(): string {
      const text = this.state.value ?? this.defaultValue;
      if (this.tagName !== "INPUT" || !this.matches(TEXT_FIELD)) return text;
      const line = text.replace(/[\r\n]/g, "");
      return this.type === "url" ? line.replace(/^[\t\f ]+|[\t\f ]+$/g, "") : line;
    }
    set value(v: string) { this.state.value = String(v); }
    get defaultChecked() { return "checked" in this.node.attribs; }
    get checked(): boolean { return this.state.checked ?? this.defaultChecked; }
    set checked(v: boolean) {
      if (v && this.type === "radio") for (const other of $$(`input[type="radio"][name="${this.name}"]`)) other.state.checked = false;
      this.state.checked = !!v;
    }
    get href() { return new URL(this.node.attribs.href || "", location.href).href; }
    set href(v: string) { this.node.attribs.href = v; }
    get hash() { return new URL(this.href).hash; }
    get parentNode(): Node | null { return wrap(this.node.parent); }
    get nextSibling(): any { return this.node.next ? wrap(this.node.next) || { node: this.node.next } : null; }
    get nextElementSibling(): Node | null { return wrap(DomUtils.nextElementSibling(this.node)); }
    get children(): Node[] { return this.node.children.map((n) => wrap(n)).filter((e) => e !== null); }
    get style() { return (this.state.style ||= {}); }
    get form(): Node | null { return this.closest("form"); }
    get isConnected() { for (let n: any = this.node; n; n = n.parent) if (n === tree) return true; return false; }
    contains(other: any) { for (let n = other && other.node; n; n = n.parent) if (n === this.node) return true; return false; }
    matches(s: string) { return is(this.node, s); }
    closest(s: string): Node | null { for (let e: Node | null = this; e; e = e.parentNode) if (is(e.node, s)) return e; return null; }
    querySelector(s: string): Node | null { return wrap(selectOne(s, this.node.children)); }
    querySelectorAll(s: string): Node[] { return selectAll(s, this.node.children).map((n) => wrap(n)!); }
    appendChild(child: Node) { DomUtils.appendChild(this.node, child.node); return child; }
    insertBefore(child: Node, before: any) { if (before && before.node) DomUtils.prepend(before.node, child.node); else DomUtils.appendChild(this.node, child.node); return child; }
    remove() { DomUtils.removeElement(this.node); }
    addEventListener(type: string, fn: Handler, how?: { once?: boolean }) { listen(this, type, fn, how); }
    // With "nearest" the window moves no more than it has to (CSSOM View): not at all for an element that is wholly in it or reaches over
    // both of its edges, and otherwise until the nearer edges of the two meet. The free space around the element counts as a part of it.
    scrollIntoView(how?: { block?: string }) {
      if (!how || how.block !== "nearest") return moveTo(this, -margin(this));
      const box = this.getBoundingClientRect(), [over, under] = around(this), room = window.innerHeight;
      const top = box.top - over, bottom = box.bottom + under;
      if (top >= 0 ? bottom > room : bottom <= room) moveTo(this, (top < 0) === (bottom - top > room) ? box.height + under - room : -over);
    }
    // An element ends after the last line inside it. One that is not shown has no box.
    getBoundingClientRect() {
      if (!this.shown) return { top: 0, bottom: 0, height: 0 };
      const height = tall([this, ...this.querySelectorAll("*")]);
      const top = above(this) - scrollY();
      return { top, bottom: top + height, height };
    }
    get rows(): number { for (const [s, n] of Object.entries(options.rows || {})) if (this.matches(s)) return n; return 1; }
    get takesRoom(): boolean { return this.stands(waiting) && !!(this.textContent.trim() || this.style.minHeight || this.matches(BOX) || this.querySelector(BOX)); }
    get shown() { return this.stands(""); }
    /** Shown, and neither it nor what is around it has been made invisible by a script. */
    get visible() {
      for (let e: Node | null = this; e; e = e.parentNode) if (e.style.visibility === "hidden") return false;
      return this.shown;
    }
    /** Not hidden, by itself or by what is around it. Hidden elements that the selector names do not count. */
    stands(but: string) {
      let inner: Node | null = null;
      for (let e: Node | null = this; e; inner = e, e = e.parentNode) {
        if (e.hidden && !(but && e.matches(but))) return false;
        if (e.tagName === "DETAILS" && !e.open && inner && inner.tagName !== "SUMMARY") return false;
      }
      return this.isConnected;
    }
    focus() {
      if (!this.visible || !this.matches(FOCUSABLE) || document.activeElement === this) return;
      const before = document.activeElement;
      document.activeElement = this;
      if (!document.hasFocus()) return;
      if (before !== document.body) fire(before, "focusout", { relatedTarget: this });
      fire(this, "focusin");
    }
    blur() {
      if (document.activeElement !== this) return;
      document.activeElement = document.body;
      fire(this, "focusout", { relatedTarget: null });
    }
    click() {
      const event = fire(this, "click");
      if (!event.defaultPrevented && this.tagName === "SUMMARY" && this.parentNode!.tagName === "DETAILS") this.parentNode!.open = !this.parentNode!.open;
      return event;
    }
  }
  function wrap(node: any): Node | null {
    if (!node || !node.attribs) return null;
    let e = wraps.get(node);
    if (!e) wraps.set(node, (e = new Node(node)));
    return e;
  }

  let looks: "page" | "tab" | "window" = "page";
  /** The place that the browser has gone to, which the selector :target finds, also when the element has no id any more. */
  let led: Node | null = null;
  const $ = (s: string): Node | null => (s === ":target" ? led : wrap(selectOne(s, tree)));
  const $$ = (s: string): Node[] => selectAll(s, tree).map((n) => wrap(n)!);
  const document = {
    readyState: "loading", hidden: false, hasFocus: () => looks === "page", body: $("body")!, documentElement: $("html")!, activeElement: $("body")!,
    getElementById: (id: string) => wrap(DomUtils.getElementById(id, tree.children, true)),
    querySelector: $, querySelectorAll: $$,
    createElement(name: string) { const e = wrap(parseDocument(`<${name}>`).children[0])!; e.remove(); return e; },
    addEventListener(type: string, fn: Handler, how?: { once?: boolean }) { listen(document, type, fn, how); }
  };
  /** The text that was pressed last, where the caret of the selection stands. */
  let caret: Node | null = null;
  const location = { href: at.href, pathname: at.pathname, search: at.search, hash: at.hash };
  const history = {
    state: null as unknown,
    replaceState(state: unknown, _title: string, url?: string) {
      page.rewrites += 1;
      history.state = state;
      if (url) { const to = new URL(url, location.href); Object.assign(location, { href: to.href, pathname: to.pathname, search: to.search, hash: to.hash }); }
    }
  };

  /** The entries of the page that links to its places have left, the address and the state of each. */
  const left: { hash: string; state: unknown }[] = [];
  /** The entries that a step back has left. The next link takes them away. */
  const ahead: { hash: string; state: unknown }[] = [];
  let now = 0;
  let lastTimer = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  const setTimer = (fn: () => void, ms = 0) => { timers.set(++lastTimer, { at: now + ms, fn }); return lastTimer; };
  const clearTimer = (id: number) => { timers.delete(id); };

  Object.assign(window, {
    innerHeight: options.height || 800, location,
    sessionStorage: { getItem: (k: string) => store[k] ?? null, setItem: (k: string, v: string) => { store[k] = String(v); }, removeItem: (k: string) => { delete store[k]; } },
    addEventListener(type: string, fn: Handler) { listen(window, type, fn); },
    // By whole pixels, as Chromium does it.
    scrollBy(_x: number, y: number) {
      distance = Math.max(0, Math.round(scrollY() + y));
      // The element whose top is nearest to the edge, by whole lines.
      let end = 0;
      stands = $$("*").find((e) => e.takesRoom && (end += LINE * e.rows) > distance + LINE / 2) || null;
    },
    getComputedStyle: (e: Node) => ({ lineHeight: LINE + "px", scrollMarginTop: margin(e) + "px" }),
    getSelection: () => ({ anchorNode: caret })
  });
  const zoom = options.zoom || 1;
  Object.defineProperty(window, "visualViewport", { get: () => ({ scale: zoom, height: (window.innerHeight - (document.activeElement.matches(TEXT_FIELD) ? options.keyboard || 0 : 0)) / zoom }) });
  for (const name of ["scrollY", "pageYOffset"]) Object.defineProperty(window, name, { get: scrollY });
  Object.defineProperty(document.documentElement, "scrollHeight", { get: () => tall($$("*")) });
  const navigator = { clipboard: { writeText: async (text: string) => { clipboard.push(text); } } };
  const jump = () => {
    const target = location.hash ? document.getElementById(decodeURIComponent(location.hash.slice(1))) : null;
    if (target) { led = target; target.scrollIntoView(); target.focus(); }
    return target;
  };

  const need = (target: string | El) => {
    const e = typeof target === "string" ? $(target) : (target as Node);
    if (!e) throw new Error("the page has no " + target);
    if (!e.shown) throw new Error("a visitor cannot reach a hidden element: " + (typeof target === "string" ? target : e.tagName + "#" + e.id));
    return e;
  };
  const refs = (e: El, attr: string) => (e.getAttribute(attr) || "").split(/\s+/).filter(Boolean).map((id) => {
    const to = document.getElementById(id);
    return to && !to.hidden ? to.textContent.replace(/\s+/g, " ").trim() : "";
  }).filter(Boolean).join(" ");

  /** What follows when a submit button is clicked, by the pointer or by Enter in a field. */
  const send = async (button: Node, next: Visit): Promise<Page | null> => {
    const form = button.form!;
    if (button.click().defaultPrevented) return null;
    const fields = form.querySelectorAll("input[name],textarea[name]").filter((f) => !f.hasAttribute("disabled"));
    if (!form.hasAttribute("novalidate")) for (const f of fields) if (f.hasAttribute("required") && !f.value) { page.stopped = f.id; f.focus(); return null; }
    if (fire(form, "submit").defaultPrevented) return null;
    const sent = new URLSearchParams();
    for (const f of fields) if ((f.type !== "checkbox" && f.type !== "radio") || f.checked) sent.append(f.name, f.type === "checkbox" && !f.hasAttribute("value") ? "on" : f.value);
    const to = new URL(form.getAttribute("action") || location.href, location.href);
    const post = (form.getAttribute("method") || "get").toLowerCase() === "post";
    if (!post) {
      to.search = sent.toString();
      // HTML standard, navigate: a GET to the address the page has, with a fragment, is a move to that fragment and not a request.
      if (to.hash && to.href.split("#")[0] === location.href.split("#")[0]) { Object.assign(location, { href: to.href, hash: to.hash }); jump(); return null; }
    }
    return visit(to.href, { env, store, noScripts: options.noScripts, ...next, init: post ? { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: sent.toString() } : {} });
  };

  const page: Page = {
    res, status: res.status, html, location, rewrites: 0, store, clipboard, $, $$, lost: "", stopped: "",
    get active() { return document.activeElement.id || document.activeElement.tagName; },
    get focused() { return document.activeElement; },
    get at() { return stands ? stands.id || stands.tagName : ""; },
    scroll(target, past) { moveTo(need(target), past); },
    text(s) { const e = $(s); return e && e.shown ? (e.visible ? e.textContent.replace(/\s+/g, " ").trim() : "") : null; },
    type(text) {
      for (const key of text) {
        const e = document.activeElement;
        if (!e.shown || !e.matches(TEXT_FIELD)) { page.lost += key; continue; }
        e.value += key;
        fire(e, "input");
      }
    },
    fill(target, text) { const e = need(target); e.focus(); e.value = text; fire(e, "input"); },
    key(name, more = {}) { fire(document.activeElement, "keydown", { key: name, ...more }); },
    atOnce,
    click(target) {
      const e = need(target);
      fire(e, "pointerdown");
      fire(e, "mousedown");
      const takes = e.closest(FOCUSABLE);
      if (takes) takes.focus(); else document.activeElement.blur();
      if (takes !== e) caret = e;
      fire(e, "pointerup");
      if (e.type === "checkbox" || e.type === "radio") { e.checked = e.type === "radio" || !e.checked; fire(e, "input"); fire(e, "change"); }
      const stopped = e.click().defaultPrevented;
      const link = e.closest("a[href]");
      if (stopped || !link || !link.hash || link.href.split("#")[0] !== location.href.split("#")[0]) return;
      left.push({ hash: location.hash, state: history.state });
      ahead.length = 0;
      Object.assign(location, { href: link.href, hash: link.hash });
      history.state = null;
      const found = jump();
      // The browsers fire this event for such a move too, and not only for a step in the history.
      fire(window, "popstate", { state: null }, false);
      // A place that cannot have the focus takes it from the link all the same, and the body has it. Chromium does that after this event and
      // before the next frame, Firefox and WebKit before the event.
      if (found) setTimer(() => {
        if (document.activeElement !== link) return;
        document.activeElement = document.body;
        fire(link, "focusout", { relatedTarget: null });
      }, 0);
    },
    step(hash) {
      Object.assign(location, { href: location.href.split("#")[0] + hash, hash });
      history.state = null;
      need(hash).scrollIntoView();
      fire(window, "popstate", { state: null }, false);
    },
    address(hash) {
      left.push({ hash: location.hash, state: history.state });
      ahead.length = 0;
      Object.assign(location, { href: location.href.split("#")[0] + hash, hash });
      history.state = null;
      jump();
      fire(window, "popstate", { state: null }, false);
    },
    back(focus = "after") {
      const entry = left.pop();
      if (!entry) throw new Error("no link has led to a place on this page");
      ahead.push({ hash: location.hash, state: history.state });
      Object.assign(location, { href: location.href.split("#")[0] + entry.hash, hash: entry.hash });
      history.state = entry.state;
      led = entry.hash ? document.getElementById(decodeURIComponent(entry.hash.slice(1))) : null;
      if (led && focus === "before") led.focus();
      fire(window, "popstate", { state: entry.state }, false);
      if (led && focus === "after") led.focus();
    },
    forward() {
      const entry = ahead.pop();
      if (!entry) throw new Error("no step back has left an entry of this page");
      left.push({ hash: location.hash, state: history.state });
      Object.assign(location, { href: location.href.split("#")[0] + entry.hash, hash: entry.hash });
      history.state = entry.state;
      need(entry.hash).scrollIntoView();
      fire(window, "popstate", { state: entry.state }, false);
    },
    press(target, next = {}) {
      const button = need(target);
      if (!button.form || button.type !== "submit") throw new Error("not a submit button of a form");
      button.focus();
      return send(button, next);
    },
    enter(next = {}) {
      const field = document.activeElement, button = field.matches(TEXT_FIELD) && field.form && field.form.querySelector('button[type="submit"]');
      if (!button) throw new Error("the focus is not in a text field of a form that has a submit button");
      return send(button, next);
    },

    look(at) {
      looks = at;
      if (document.hidden !== (at === "tab")) { document.hidden = at === "tab"; fire(document, "visibilitychange", {}, false); }
      if (at === "page" && document.activeElement !== document.body) fire(document.activeElement, "focusin");
    },
    tick(ms) {
      const end = now + ms;
      for (;;) {
        const due = [...timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0];
        if (!due) break;
        timers.delete(due[0]);
        now = due[1].at;
        due[1].fn();
      }
      now = end;
    },
    settle: () => new Promise((done) => setImmediate(done)),
    awayAndBack() {
      fire(window, "pagehide", { persisted: true }, false);
      for (const f of $$('input[autocomplete="off"]')) f.state.value = undefined;
      fire(window, "pageshow", { persisted: true }, false);
    },
    describedBy: (e) => refs(e, "aria-describedby"),
    labelledBy: (e) => refs(e, "aria-labelledby"),
    errorOf: (e) => refs(e, "aria-errormessage"),
    dangling() {
      const out: string[] = [];
      for (const attr of ["aria-describedby", "aria-labelledby", "aria-controls", "for"]) {
        for (const e of $$(`[${attr}]`)) for (const id of e.getAttribute(attr)!.split(/\s+/)) if (id && !document.getElementById(id)) out.push(attr + " -> " + id);
      }
      return out;
    }
  };

  const scripts = await Promise.all((options.noScripts ? [] : $$("script[src]")).map(async (s) => ({ late: s.hasAttribute("defer"), code: await (await fetchPage(new URL(s.getAttribute("src")!, location.href).href)).text() })));
  const performance = { getEntriesByType: (type: string) => (type === "navigation" ? [{ type: options.arrival || "navigate" }] : []) };
  const run = (code: string) => new Function("document", "window", "navigator", "location", "history", "setTimeout", "clearTimeout", "requestAnimationFrame", "performance", code)(
    document, window, navigator, location, history, setTimer, clearTimer, (fn: () => void) => setTimer(fn, 16), performance);
  // A script without defer stands in the head and runs before the body exists.
  const body = document.body.node;
  const parts = [...body.children];
  const inline = options.noScripts ? [] : $$("head script:not([src]):not([type])").map((s) => s.textContent);
  for (const part of parts) DomUtils.removeElement(part);
  for (const s of scripts) if (!s.late) run(s.code);
  for (const code of inline) run(code);
  for (const part of parts) DomUtils.appendChild(body, part);

  if (options.reading) options.reading(page);
  // The page has been read to its end. The deferred scripts can still be on their way then.
  document.readyState = "interactive";
  fire(document, "readystatechange");
  if (options.parsed) options.parsed(page);
  // A place that cannot have the focus takes it all the same from the element that has it, and then the body has it.
  const place = () => {
    const had = document.activeElement, found = jump();
    if (!found && had === document.body && $("[autofocus]")) $("[autofocus]")!.focus();
    if (!found || had === document.body || had === found || document.activeElement !== had) return;
    document.activeElement = document.body;
    fire(had, "focusout", { relatedTarget: null });
  };
  if (options.scriptsLate) place();
  for (const s of scripts) if (s.late) run(s.code);
  fire(document, "DOMContentLoaded");
  if (!options.scriptsLate) place();
  if (options.placed) options.placed(page);
  document.readyState = "complete";
  fire(document, "readystatechange");
  fire(window, "load", {}, false);
  fire(window, "pageshow", { persisted: false }, false);
  // Timers that were set to run at once have run before a visitor does anything more.
  page.tick(0);
  return page;
}

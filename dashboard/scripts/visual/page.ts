/**
 * What scripts/visual/capture.ts runs inside the page: the fixed clock, the
 * stylesheet that ends every animation at once, and the helpers that find an
 * element, say whether the page has settled, and write the DOM down.
 *
 * `installed` is a string because it is evaluated by Chrome before any of the
 * page's own scripts, on every navigation.
 */

/** The marker of what the capture itself adds to a page: never serialized. */
export const MARKER = "data-visual-capture";

export function installed(now: number): string {
  return `(() => {
  const NOW = ${now};
  const RealDate = Date;
  class FixedDate extends RealDate {
    constructor(...parts) { super(...(parts.length === 0 ? [NOW] : parts)); }
    static now() { return NOW; }
  }
  globalThis.Date = FixedDate;

  // Animations and transitions end the instant they start, the caret is not
  // drawn, and scrolling does not glide: what is left is the state they lead to.
  const style = document.createElement("style");
  style.setAttribute("${MARKER}", "");
  style.textContent = "*, *::before, *::after { animation-duration: 0s !important; animation-delay: 0s !important; animation-iteration-count: 1 !important; transition-duration: 0s !important; transition-delay: 0s !important; caret-color: transparent !important; scroll-behavior: auto !important; }";
  // At this point the document may not have its root element yet.
  const watcher = new MutationObserver(() => add());
  const add = () => {
    if (!document.documentElement) return;
    document.documentElement.appendChild(style);
    watcher.disconnect();
  };
  watcher.observe(document, { childList: true });
  add();

  const visible = (element) => {
    const box = element.getBoundingClientRect();
    return box.width > 0 && box.height > 0 && element.checkVisibility({ visibilityProperty: true });
  };
  const labelOf = (element) => (element.getAttribute("aria-label") ?? element.getAttribute("title") ?? element.innerText ?? "").trim().replace(/\\s+/g, " ");

  const frames = (count) => new Promise((done) => { const step = () => (count-- <= 0 ? done() : requestAnimationFrame(step)); step(); });

  /** The first visible element a selector matches, narrowed by its accessible words. */
  function find(selector, label) {
    const candidates = [...document.querySelectorAll(selector)].filter(visible);
    if (label === undefined || label === null) return candidates[0] ?? null;
    return candidates.find((one) => labelOf(one) === label) ?? candidates.find((one) => labelOf(one).startsWith(label)) ?? candidates.find((one) => labelOf(one).includes(label)) ?? null;
  }

  /** The centre of an element, scrolled into view first. */
  async function locate(selector, label) {
    const element = find(selector, label);
    if (element === null) {
      const seen = [...document.querySelectorAll(selector)].filter(visible).map(labelOf).slice(0, 40);
      return { error: "nothing visible matches " + selector + (label ? " labelled " + JSON.stringify(label) : "") + "; visible: " + JSON.stringify(seen) };
    }
    element.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
    await frames(2);
    const box = element.getBoundingClientRect();
    return { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
  }

  const ID = /_[A-Za-z0-9]*[rR]_[0-9a-z]+_/g;
  const ASSET = /(\\/_assets\\/[^"'\\s)?]*?)\\.[A-Za-z0-9_-]{8}\\.(js|mjs|css|woff2?)/g;

  /**
   * The document, one node per line. React's generated ids are numbered in
   * the order they appear, since their own numbering depends on how the tree
   * was mounted; a built file's content hash is left out of its name. What an
   * attribute does not say is added: a field's value, what is checked, where
   * focus is, how far a box has scrolled.
   */
  function serialize() {
    const ids = new Map();
    const clean = (value) => value.replace(ID, (id) => { if (!ids.has(id)) ids.set(id, "id-" + (ids.size + 1)); return ids.get(id); }).replace(ASSET, "$1.*.$2");
    const quote = (value) => JSON.stringify(clean(value));
    const lines = [];
    const walk = (node, depth) => {
      const pad = "  ".repeat(depth);
      if (node.nodeType === Node.TEXT_NODE) {
        const text = node.nodeValue;
        if (text.trim() !== "" || node.parentElement?.closest("pre, textarea") != null) lines.push(pad + quote(text));
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return;
      if (node.hasAttribute("${MARKER}")) return;
      const attributes = [...node.attributes].map((one) => [one.name, one.value]).sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([name, value]) => name + "=" + quote(value));
      const tag = node.tagName.toLowerCase();
      if (tag === "input" || tag === "textarea" || tag === "select") {
        attributes.push(":value=" + quote(node.type === "password" ? "*".repeat(node.value.length) : node.value));
        if (node.checked === true) attributes.push(":checked");
      }
      if (node === document.activeElement && node !== document.body) attributes.push(node.matches(":focus-visible") ? ":focus-visible" : ":focus");
      if (node.scrollTop !== 0 || node.scrollLeft !== 0) attributes.push(":scroll=" + Math.round(node.scrollLeft) + "," + Math.round(node.scrollTop));
      lines.push(pad + "<" + tag + (attributes.length === 0 ? "" : " " + attributes.join(" ")) + ">");
      if (tag === "script" || tag === "style") {
        const text = node.textContent.trim();
        if (text !== "") lines.push(pad + "  " + quote(text));
        return;
      }
      for (const child of node.childNodes) walk(child, depth + 1);
    };
    walk(document.documentElement, 0);
    return lines.join("\\n") + "\\n";
  }

  /** What two samples of a settled page have in common: fonts in, nothing moving, the same DOM. */
  async function signature() {
    await document.fonts.ready;
    await frames(2);
    const moving = document.getAnimations().filter((one) => one.playState === "running" || one.playState === "pending").length;
    const text = serialize();
    let hash = 5381;
    for (let index = 0; index < text.length; index++) hash = ((hash << 5) + hash + text.charCodeAt(index)) | 0;
    return [moving, document.fonts.status, text.length, hash, document.documentElement.scrollWidth, document.documentElement.scrollHeight, scrollX, scrollY].join(":");
  }

  function size() {
    const root = document.documentElement;
    return { width: innerWidth, height: Math.max(root.scrollHeight, innerHeight), view: innerHeight };
  }

  globalThis.__visual = { find, locate, serialize, signature, size, frames };
})()`;
}

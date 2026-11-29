#!/usr/bin/env bun
/**
 * What two built stylesheets do not share, whatever the order of their rules
 * and however each was minified: every declaration is read with the chain of
 * at-rules and the selector it sits under, a selector list one selector at a
 * time, and the two sets are compared. Vendor-prefixed declarations,
 * selectors and at-rules are left aside: which of them a minifier adds
 * depends on the browsers it was told to target, not on the page.
 *
 *   bun scripts/visual/css-diff.ts <before.css> <after.css>
 *
 * Prints what only the first holds, then what only the second holds, and
 * exits non-zero when either list is not empty. The names of the built files
 * (`/_assets/name.<hash>.woff2`) are compared without their fingerprint.
 */

/** Splits at the top level on a separator, outside strings, parentheses and brackets. */
function split(text: string, separator: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote = "";
  let start = 0;
  for (let index = 0; index < text.length; index++) {
    const char = text[index]!;
    if (quote !== "") {
      if (char === "\\") index++;
      else if (char === quote) quote = "";
    } else if (char === '"' || char === "'") quote = char;
    else if (char === "(" || char === "[") depth++;
    else if (char === ")" || char === "]") depth--;
    else if (char === separator && depth === 0) {
      parts.push(text.slice(start, index));
      start = index + 1;
    }
  }
  parts.push(text.slice(start));
  return parts;
}

const PREFIX = /(^|[\s:(,])-(webkit|moz|ms|o)-/;
const tidy = (text: string) =>
  text
    .replace(/\s+/g, " ")
    .replace(/\s*([{}:;,>+~()])\s*/g, "$1")
    .replace(/(\/_assets\/[^)"']*?)\.[A-Za-z0-9_-]{8}\.(woff2?|css|js)/g, "$1.*.$2")
    .trim();

/** Every declaration of a stylesheet, as `at-rules >> selector { property: value }`. */
function declarations(css: string): Set<string> {
  const found = new Set<string>();
  const walk = (body: string, path: string[]) => {
    let index = 0;
    while (index < body.length) {
      // The next item ends at a `;` (a declaration) or opens a block with `{`.
      let depth = 0;
      let quote = "";
      let end = index;
      let opens = false;
      for (; end < body.length; end++) {
        const char = body[end]!;
        if (quote !== "") {
          if (char === "\\") end++;
          else if (char === quote) quote = "";
        } else if (char === '"' || char === "'") quote = char;
        else if (char === "(" || char === "[") depth++;
        else if (char === ")" || char === "]") depth--;
        else if (depth === 0 && char === ";") break;
        else if (depth === 0 && char === "{") {
          opens = true;
          break;
        }
      }
      const head = tidy(body.slice(index, end));
      if (!opens) {
        if (head !== "" && !PREFIX.test(head.split(":")[0]!) && !PREFIX.test(` ${head.slice(head.indexOf(":") + 1)}`)) found.add(`${path.join(" >> ")} { ${head} }`);
        index = end + 1;
        continue;
      }
      // The matching brace of the block.
      let close = end + 1;
      for (let level = 1; close < body.length; close++) {
        const char = body[close]!;
        if (quote !== "") {
          if (char === "\\") close++;
          else if (char === quote) quote = "";
        } else if (char === '"' || char === "'") quote = char;
        else if (char === "{") level++;
        else if (char === "}" && --level === 0) break;
      }
      const inner = body.slice(end + 1, close);
      const selectors = head.startsWith("@") ? [head] : split(head, ",").map(tidy);
      for (const selector of selectors) {
        // A prefixed pseudo-element or at-rule name; an at-rule's condition may name a prefix and still hold rules for everyone.
        if (selector.startsWith("@") ? /^@-(webkit|moz|ms|o)-/.test(selector) : PREFIX.test(` ${selector}`)) continue;
        if (inner.trim() === "") found.add(`${[...path, selector].join(" >> ")} {}`);
        walk(inner, [...path, selector]);
      }
      index = close + 1;
    }
  };
  walk(css.replace(/\/\*[\s\S]*?\*\//g, ""), []);
  return found;
}

const [first, second] = process.argv.slice(2);
if (first === undefined || second === undefined) {
  console.error("usage: bun scripts/visual/css-diff.ts <before.css> <after.css>");
  process.exit(2);
}
const before = declarations(await Bun.file(first).text());
const after = declarations(await Bun.file(second).text());
const onlyBefore = [...before].filter((one) => !after.has(one)).sort();
const onlyAfter = [...after].filter((one) => !before.has(one)).sort();
console.log(`${before.size} declarations in ${first}, ${after.size} in ${second}`);
console.log(`\nonly in the first (${onlyBefore.length}):`);
for (const one of onlyBefore) console.log(`  ${one.slice(0, 400)}`);
console.log(`\nonly in the second (${onlyAfter.length}):`);
for (const one of onlyAfter) console.log(`  ${one.slice(0, 400)}`);
process.exit(onlyBefore.length + onlyAfter.length === 0 ? 0 : 1);

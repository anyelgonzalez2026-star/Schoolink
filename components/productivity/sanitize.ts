/**
 * Allowlist HTML sanitizer for rich-text documents.
 * Only known formatting tags and safe attributes are re-emitted. Unknown tags,
 * dangerous elements, event handlers and unsafe URL schemes are dropped, and
 * all remaining text and attribute values are HTML-escaped.
 */
const ALLOWED_TAGS = new Set([
  "p", "br", "div", "span", "h1", "h2", "h3", "h4", "strong", "b", "em", "i",
  "u", "s", "strike", "ul", "ol", "li", "blockquote", "a", "table", "thead",
  "tbody", "tr", "td", "th", "code", "pre", "hr", "sub", "sup",
]);

const ALLOWED_ATTRS: Record<string, string[]> = {
  a: ["href", "title"],
  td: ["colspan", "rowspan"],
  th: ["colspan", "rowspan"],
};

const DROP_CONTENT_TAGS = new Set([
  "script", "style", "iframe", "object", "embed", "noscript", "template",
  "svg", "math", "textarea", "title", "xmp", "noembed", "noframes",
]);

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", colon: ":",
  Tab: "\t", tab: "\t", NewLine: "\n", newline: "\n",
};

/** Decodes the HTML entities an editor serializes, so output is escaped exactly once. */
function decodeEntities(value: string): string {
  return value.replace(/&(?:#x([0-9a-fA-F]+);?|#(\d+);?|([a-zA-Z][a-zA-Z0-9]+);)/g, (match, hex, dec, named) => {
    if (hex) {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    }
    if (dec) {
      const code = parseInt(dec, 10);
      return Number.isFinite(code) && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    }
    return Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, named) ? NAMED_ENTITIES[named] : match;
  });
}

function escapeText(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function escapeAttr(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function safeHref(value: string): boolean {
  const raw = value.trim();
  if (!raw || /[\u0000-\u001f\u007f]/.test(raw)) return false;
  return /^(https?:\/\/|mailto:|\/(?!\/)|#)/i.test(raw);
}

function sanitizeAttributes(tag: string, source: string): string {
  const allowed = ALLOWED_ATTRS[tag];
  if (!allowed || !allowed.length) return "";
  let rest = source;
  const out: string[] = [];
  while (rest.trim().length) {
    rest = rest.replace(/^\s+/, "");
    if (!rest) break;
    if (rest[0] === "/") {
      rest = rest.slice(1);
      continue;
    }
    const match = rest.match(/^([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/);
    if (!match) break;
    const name = match[1].toLowerCase();
    const value = decodeEntities(match[2] ?? match[3] ?? match[4] ?? "");
    rest = rest.slice(match[0].length);
    if (!allowed.includes(name)) continue;
    if (name === "href" && !safeHref(value)) continue;
    if ((name === "colspan" || name === "rowspan") && !/^[1-9]\d?$/.test(value)) continue;
    if (name === "title" && /[\u0000-\u001f\u007f]/.test(value)) continue;
    out.push(` ${name}="${escapeAttr(value.slice(0, 500))}"`);
  }
  return out.join("");
}

/** Removes active content from editor HTML before it is stored or rendered. */
export function sanitizeHtml(inputHtml: string): string {
  const input = String(inputHtml || "");
  let out = "";
  let i = 0;
  while (i < input.length) {
    const lt = input.indexOf("<", i);
    if (lt === -1) {
      out += escapeText(decodeEntities(input.slice(i)));
      break;
    }
    out += escapeText(decodeEntities(input.slice(i, lt)));
    if (input.startsWith("<!--", lt)) {
      const end = input.indexOf("-->", lt + 4);
      i = end === -1 ? input.length : end + 3;
      continue;
    }
    if (input[lt + 1] === "!" || input[lt + 1] === "?") {
      const end = input.indexOf(">", lt + 2);
      i = end === -1 ? input.length : end + 1;
      continue;
    }
    let j = lt + 1;
    let quote = "";
    while (j < input.length) {
      const ch = input[j];
      if (quote) {
        if (ch === quote) quote = "";
        j++;
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        j++;
        continue;
      }
      if (ch === ">") break;
      if (ch === "<") {
        j = -1;
        break;
      }
      j++;
    }
    if (j === -1 || j >= input.length) {
      out += "&lt;";
      i = lt + 1;
      continue;
    }
    const inner = input.slice(lt + 1, j);
    const trimmed = inner.trim();
    const closing = trimmed.startsWith("/");
    const body = closing ? trimmed.slice(1).trim() : trimmed;
    const nameMatch = body.match(/^([a-zA-Z][a-zA-Z0-9-]*)/);
    if (!nameMatch) {
      out += "&lt;";
      i = lt + 1;
      continue;
    }
    const tag = nameMatch[1].toLowerCase();
    if (!ALLOWED_TAGS.has(tag)) {
      if (!closing && DROP_CONTENT_TAGS.has(tag)) {
        const closeRe = new RegExp(`</\\s*${tag}\\s*>`, "i");
        const rest = input.slice(j + 1);
        const closeMatch = closeRe.exec(rest);
        if (closeMatch) {
          i = j + 1 + closeMatch.index + closeMatch[0].length;
          continue;
        }
      }
      i = j + 1;
      continue;
    }
    if (closing) {
      if (!/^[a-zA-Z][a-zA-Z0-9-]*\s*$/.test(body)) {
        i = j + 1;
        continue;
      }
      out += `</${tag}>`;
      i = j + 1;
      continue;
    }
    out += `<${tag}${sanitizeAttributes(tag, body.slice(nameMatch[0].length))}>`;
    i = j + 1;
  }
  return out;
}

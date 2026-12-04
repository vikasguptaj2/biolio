/**
 * Robust Server-Side HTML Sanitizer
 * Closes Finding F-01 (Stored XSS on public blog and bio pages)
 *
 * Enforces an allowlist of safe typography elements, safe attributes,
 * strips event handlers (on*), blocks dangerous protocols (javascript:, data:, vbscript:),
 * and neutralizes all script/iframe/object/embed/form vectors.
 */

const ALLOWED_TAGS = new Set([
  "p",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "strong",
  "b",
  "em",
  "i",
  "u",
  "s",
  "blockquote",
  "pre",
  "code",
  "ul",
  "ol",
  "li",
  "a",
  "img",
  "hr",
  "br",
  "span",
]);

const DANGEROUS_ELEMENT_REGEX =
  /<(script|style|iframe|object|embed|applet|form|input|button|textarea|select|option|svg|math|base|link|meta)\b[^>]*>[\s\S]*?<\/\1>|<(script|style|iframe|object|embed|applet|form|input|button|textarea|select|option|svg|math|base|link|meta)\b[^>]*\/?>/gi;

const DANGEROUS_PROTOCOL_REGEX = /^\s*(javascript|vbscript|data):/i;

function decodeNumericAndBasicEntities(input: string): string {
  return input
    .replace(/&#(\d+);?/g, (_, dec) => {
      const code = Number(dec);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
    })
    .replace(/&#x([0-9a-f]+);?/gi, (_, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
    })
    .replace(/&amp;/gi, "&")
    .replace(/&colon;/gi, ":");
}

function escapeAttr(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function extractTagAttributes(rawAttrs: string): Map<string, string> {
  const map = new Map<string, string>();
  const attrRegex = /([a-z0-9:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"']+))/gi;
  let match: RegExpExecArray | null;
  while ((match = attrRegex.exec(rawAttrs)) !== null) {
    const name = match[1].toLowerCase();
    const val = (match[2] ?? match[3] ?? match[4] ?? "").trim();
    if (!map.has(name)) map.set(name, val);
  }
  return map;
}

function normalizeSafeAttrUrl(raw: string, allowedPrefixes: string[]): string | null {
  const compactControlRemoved = Array.from(decodeNumericAndBasicEntities(raw))
    .filter((ch) => (ch.codePointAt(0) ?? 0) > 32)
    .join("");
  if (!compactControlRemoved || DANGEROUS_PROTOCOL_REGEX.test(compactControlRemoved)) return null;
  const lower = compactControlRemoved.toLowerCase();
  if (!allowedPrefixes.some((prefix) => lower.startsWith(prefix))) return null;
  return raw.trim();
}

function cleanAttributes(tagName: string, rawAttrs: string): string {
  const attrsMap = extractTagAttributes(rawAttrs);

  if (tagName === "a") {
    const rawHref = attrsMap.get("href") || "";
    const safeHref = normalizeSafeAttrUrl(rawHref, ["https://", "http://", "mailto:", "/"]) ?? "#";
    const parts = [`href="${escapeAttr(safeHref)}"`, 'rel="noopener noreferrer"'];
    if (safeHref.startsWith("http://") || safeHref.startsWith("https://")) {
      parts.push('target="_blank"');
    }
    const title = attrsMap.get("title");
    if (title) parts.push(`title="${escapeAttr(title)}"`);
    return " " + parts.join(" ");
  }

  if (tagName === "img") {
    const rawSrc = attrsMap.get("src") || "";
    const safeSrc = normalizeSafeAttrUrl(rawSrc, ["https://", "/"]) ?? "";
    if (!safeSrc) return ' src="" alt="" loading="lazy"';
    const alt = attrsMap.get("alt") || "";
    return ` src="${escapeAttr(safeSrc)}" alt="${escapeAttr(alt)}" loading="lazy"`;
  }

  return "";
}

export function sanitizeHtml(rawHtml: string): string {
  if (!rawHtml || typeof rawHtml !== "string") {
    return "";
  }

  // 1. Remove dangerous executable/injection tags along with their inner contents
  let sanitized = rawHtml.replace(DANGEROUS_ELEMENT_REGEX, "");

  // 2. Remove comments
  sanitized = sanitized.replace(/<!--[\s\S]*?-->/g, "");

  // 3. Process remaining tags against allowlist
  sanitized = sanitized.replace(
    /<\/?([a-z0-9_-]+)([^>]*)>/gi,
    (match, tag, rawAttrs) => {
      const lowerTag = tag.toLowerCase();
      if (!ALLOWED_TAGS.has(lowerTag)) {
        // Disallowed tag -> strip tag markup
        return "";
      }

      // If it's a closing tag
      if (match.startsWith("</")) {
        return `</${lowerTag}>`;
      }

      // Clean attributes on opening or self-closing tag
      const cleanedAttrs = cleanAttributes(lowerTag, rawAttrs);
      const isSelfClosing = match.endsWith("/>") || lowerTag === "img" || lowerTag === "br" || lowerTag === "hr";

      return `<${lowerTag}${cleanedAttrs}${isSelfClosing ? " /" : ""}>`;
    }
  );

  return sanitized.trim();
}

/**
 * Converts basic markdown formatting into safe sanitized HTML.
 */
export function markdownToSafeHtml(markdown: string): string {
  if (!markdown || typeof markdown !== "string") return "";

  // Normalize newlines
  const text = markdown.replace(/\r\n/g, "\n");

  const lines = text.split("\n");
  const htmlLines: string[] = [];
  let inList = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    // Headings
    if (line.startsWith("### ")) {
      if (inList) { htmlLines.push("</ul>"); inList = false; }
      htmlLines.push(`<h3>${escapeHtml(line.slice(4))}</h3>`);
      continue;
    }
    if (line.startsWith("## ")) {
      if (inList) { htmlLines.push("</ul>"); inList = false; }
      htmlLines.push(`<h2>${escapeHtml(line.slice(3))}</h2>`);
      continue;
    }
    if (line.startsWith("# ")) {
      if (inList) { htmlLines.push("</ul>"); inList = false; }
      htmlLines.push(`<h1>${escapeHtml(line.slice(2))}</h1>`);
      continue;
    }

    // Blockquote
    if (line.startsWith("> ")) {
      if (inList) { htmlLines.push("</ul>"); inList = false; }
      htmlLines.push(`<blockquote><p>${escapeHtml(line.slice(2))}</p></blockquote>`);
      continue;
    }

    // Unordered List
    if (line.startsWith("- ") || line.startsWith("* ")) {
      if (!inList) {
        htmlLines.push("<ul>");
        inList = true;
      }
      htmlLines.push(`<li>${formatInline(line.slice(2))}</li>`);
      continue;
    } else if (inList) {
      htmlLines.push("</ul>");
      inList = false;
    }

    // Blank line
    if (!line.trim()) {
      continue;
    }

    // Paragraph
    htmlLines.push(`<p>${formatInline(line)}</p>`);
  }

  if (inList) {
    htmlLines.push("</ul>");
  }

  return sanitizeHtml(htmlLines.join("\n"));
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function formatInline(str: string): string {
  let s = escapeHtml(str);
  // Bold
  s = s.replace(/\*\*(.*?)\*\*/g, "<strong>$1</strong>");
  // Italic
  s = s.replace(/\*(.*?)\*/g, "<em>$1</em>");
  // Code
  s = s.replace(/`([^`]+)`/g, "<code>$1</code>");
  // Links [text](url) - strictly validate url
  s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" rel="noopener noreferrer" target="_blank">$1</a>');
  return s;
}


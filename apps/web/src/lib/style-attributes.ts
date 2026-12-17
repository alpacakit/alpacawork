/** Name of the `<meta>` tag in built `index.html` holding precomputed styled attribute names per CSS asset. */
export const STYLE_ATTRIBUTES_META = "alpacawork-style-attributes";

function isIdentChar(code: number): boolean {
  return (
    (code >= 48 && code <= 57) || // 0-9
    (code >= 65 && code <= 90) || // A-Z
    (code >= 97 && code <= 122) || // a-z
    code === 95 || // _
    code === 45 // -
  );
}

function isHexDigit(code: number): boolean {
  return (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 70) ||
    (code >= 97 && code <= 102)
  );
}

function skipComment(css: string, start: number, end: number): number {
  const close = css.indexOf("*/", start + 2);
  return close === -1 || close + 2 > end ? end : close + 2;
}

function skipString(css: string, start: number, end: number): number {
  const quote = css[start];
  let p = start + 1;
  while (p < end) {
    const ch = css[p];
    if (ch === "\\") {
      p += 2;
    } else if (ch === quote) {
      return p + 1;
    } else {
      p++;
    }
  }
  return end;
}

function skipEscape(css: string, start: number, end: number): number {
  let p = start + 1;
  if (p >= end) return end;
  if (isHexDigit(css.charCodeAt(p))) {
    let digits = 0;
    while (p < end && digits < 6 && isHexDigit(css.charCodeAt(p))) {
      p++;
      digits++;
    }
    // CSS hex escapes consume a single optional trailing whitespace character.
    if (p < end && css.charCodeAt(p) <= 32) {
      if (css[p] === "\r" && css[p + 1] === "\n") p += 2;
      else p++;
    }
    return p;
  }
  return p + 1;
}

/**
 * Extract all HTML attribute names referenced by a CSS stylesheet:
 * - attribute selectors (`[name]`, `[name=...]`) in rule selectors
 * - `attr(name ...)` references in declarations
 *
 * Skips comments, string literals, and CSS backslash escapes (such as Tailwind
 * arbitrary-value class names like `.\[overflow-wrap\:anywhere\]`).
 *
 * Single owner shared by the Vite build plugin (`transformIndexHtml`) and
 * runtime inline stylesheet inspection (`lib/motion.ts`).
 */
export function extractStyleAttributes(css: string): string[] {
  const names = new Set<string>();
  const len = css.length;
  let i = 0;
  let segmentStart = 0;

  const scanSelector = (start: number, end: number) => {
    let p = start;
    while (p < end) {
      if (css.charCodeAt(p) <= 32) {
        p++;
      } else if (css[p] === "/" && css[p + 1] === "*") {
        p = skipComment(css, p, end);
      } else {
        break;
      }
    }
    // At-rule preludes (@media, @layer, @supports, ...) are not style selectors.
    if (p < end && css[p] === "@") return;
    while (p < end) {
      const ch = css[p];
      if (ch === "/" && css[p + 1] === "*") {
        p = skipComment(css, p, end);
      } else if (ch === '"' || ch === "'") {
        p = skipString(css, p, end);
      } else if (ch === "\\") {
        p = skipEscape(css, p, end);
      } else if (ch === "[") {
        p++;
        while (p < end && css.charCodeAt(p) <= 32) p++;
        const nameStart = p;
        while (p < end && isIdentChar(css.charCodeAt(p))) p++;
        if (p > nameStart) names.add(css.slice(nameStart, p).toLowerCase());
      } else {
        p++;
      }
    }
  };

  const scanDeclaration = (start: number, end: number) => {
    let p = start;
    while (p < end) {
      const ch = css[p];
      if (ch === "/" && css[p + 1] === "*") {
        p = skipComment(css, p, end);
      } else if (ch === '"' || ch === "'") {
        p = skipString(css, p, end);
      } else if (ch === "\\") {
        p = skipEscape(css, p, end);
      } else if (
        (ch === "a" || ch === "A") &&
        (p === start || !isIdentChar(css.charCodeAt(p - 1))) &&
        css.slice(p, p + 5).toLowerCase() === "attr("
      ) {
        p += 5;
        while (p < end && css.charCodeAt(p) <= 32) p++;
        const nameStart = p;
        while (p < end && isIdentChar(css.charCodeAt(p))) p++;
        if (p > nameStart) names.add(css.slice(nameStart, p).toLowerCase());
      } else {
        p++;
      }
    }
  };

  while (i < len) {
    const ch = css[i];
    if (ch === "/" && css[i + 1] === "*") {
      i = skipComment(css, i, len);
    } else if (ch === '"' || ch === "'") {
      i = skipString(css, i, len);
    } else if (ch === "\\") {
      i = skipEscape(css, i, len);
    } else if (ch === "{") {
      scanSelector(segmentStart, i);
      i++;
      segmentStart = i;
    } else if (ch === ";" || ch === "}") {
      scanDeclaration(segmentStart, i);
      i++;
      segmentStart = i;
    } else {
      i++;
    }
  }

  return [...names].sort();
}

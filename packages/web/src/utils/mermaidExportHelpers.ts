export interface SerializeStandaloneSvgOptions {
  backgroundColor: string;
  paddingRx?: number;
}

const SAFE_SVG_BG_COLOR_RE = /^#[0-9a-fA-F]{3,8}$|^rgba?\([0-9.,\s%]+\)$/;

const STRIPPED_ROOT_STYLE_PROPS = new Set([
  "max-width",
  "max-height",
  "height",
  "flex-shrink",
]);

function sanitizeSvgBackgroundColor(rawColor: string): string {
  const trimmed = typeof rawColor === "string" ? rawColor.trim() : "";
  if (!SAFE_SVG_BG_COLOR_RE.test(trimmed)) {
    return "#FFFFFF";
  }
  return trimmed.replace(/\s+/g, " ");
}

function sanitizePaddingRx(rawRx: number | undefined): number {
  if (typeof rawRx !== "number" || !Number.isFinite(rawRx) || rawRx < 0) {
    return 12;
  }
  return rawRx;
}

/**
 * Splits an inline CSS `style` attribute value into individual declarations without
 * breaking on semicolons inside XML character entities (e.g. `&quot;` in `outerHTML`),
 * quoted font-family names, or parenthesized CSS function arguments.
 */
function splitInlineStyleDeclarations(styleValue: string): string[] {
  const declarations: string[] = [];
  let start = 0;
  let inSingle = false;
  let inDouble = false;
  let inEntityDouble = false;
  let parenDepth = 0;

  for (let i = 0; i < styleValue.length; i += 1) {
    const ch = styleValue[i];

    if (ch === "&" && !inSingle && !inDouble) {
      const semiIdx = styleValue.indexOf(";", i + 1);
      if (semiIdx !== -1 && semiIdx - i <= 10) {
        const entityBody = styleValue.slice(i + 1, semiIdx);
        if (/^(?:[A-Za-z][A-Za-z0-9]*|#[0-9]+|#x[0-9A-Fa-f]+)$/.test(entityBody)) {
          if (
            entityBody === "quot" ||
            entityBody === "#34" ||
            entityBody.toLowerCase() === "#x22"
          ) {
            inEntityDouble = !inEntityDouble;
          }
          i = semiIdx;
          continue;
        }
      }
    }

    if (ch === "'" && !inDouble && !inEntityDouble) {
      inSingle = !inSingle;
      continue;
    }
    if (ch === '"' && !inSingle && !inEntityDouble) {
      inDouble = !inDouble;
      continue;
    }
    if (!inSingle && !inDouble && !inEntityDouble) {
      if (ch === "(") {
        parenDepth += 1;
        continue;
      }
      if (ch === ")" && parenDepth > 0) {
        parenDepth -= 1;
        continue;
      }
      if (ch === ";" && parenDepth === 0) {
        const piece = styleValue.slice(start, i).trim();
        if (piece) declarations.push(piece);
        start = i + 1;
      }
    }
  }

  const tail = styleValue.slice(start).trim();
  if (tail) declarations.push(tail);
  return declarations;
}

function cleanRootSvgStyleAttribute(openTag: string): string {
  return openTag.replace(
    /\s+style\s*=\s*(?:"([^"]*)"|'([^']*)')/i,
    (_fullMatch, doubleQuoted: string | undefined, singleQuoted: string | undefined) => {
      const quote = doubleQuoted !== undefined ? '"' : "'";
      const rawStyle = doubleQuoted ?? singleQuoted ?? "";
      const declarations = splitInlineStyleDeclarations(rawStyle);
      const kept: string[] = [];

      for (const decl of declarations) {
        const colonIdx = decl.indexOf(":");
        if (colonIdx === -1) continue;
        const prop = decl.slice(0, colonIdx).trim().toLowerCase();
        const val = decl.slice(colonIdx + 1).trim().toLowerCase();
        if (STRIPPED_ROOT_STYLE_PROPS.has(prop)) continue;
        if (prop === "width" && (val === "auto" || val === "100%")) continue;
        kept.push(decl);
      }

      if (kept.length === 0) {
        return "";
      }
      return ` style=${quote}${kept.join("; ")}${quote}`;
    },
  );
}

function findRootSvgOpenTagBounds(markup: string): { start: number; end: number } | null {
  const match = /<svg\b/i.exec(markup);
  if (!match) return null;
  const start = match.index;
  let inSingle = false;
  let inDouble = false;

  for (let i = start + 4; i < markup.length; i += 1) {
    const ch = markup[i];
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
    } else if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
    } else if (ch === ">" && !inSingle && !inDouble) {
      return { start, end: i };
    }
  }
  return null;
}

/**
 * Serializes a rendered `<svg>` element's `outerHTML` into a self-contained standalone `.svg`
 * document with XML namespace, normalized root layout styles, and a crisp background `<rect>`.
 */
export function serializeStandaloneSvg(
  rawSvgMarkup: string,
  options: SerializeStandaloneSvgOptions,
): string {
  const trimmed = rawSvgMarkup.trim();
  const bounds = findRootSvgOpenTagBounds(trimmed);
  if (!bounds) {
    return trimmed;
  }

  const safeBg = sanitizeSvgBackgroundColor(options.backgroundColor);
  const safeRx = sanitizePaddingRx(options.paddingRx);

  let openTag = trimmed.slice(bounds.start, bounds.end + 1);
  const isSelfClosing = /\/>\s*$/.test(openTag);
  if (isSelfClosing) {
    openTag = openTag.replace(/\s*\/>\s*$/, ">");
  }

  // Anchor background <rect> to viewBox (vx, vy, vw, vh) when present so negative-origin
  // sequence diagrams (e.g. `viewBox="-81 -22 343 249"` with `Note left of`) are 100% covered.
  const vbMatch = /\sviewBox\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(openTag);
  const vbRaw = (vbMatch?.[1] ?? vbMatch?.[2] ?? "").trim();
  const vbNums = vbRaw ? vbRaw.split(/[\s,]+/).map(Number) : [];
  const hasValidVb =
    vbNums.length === 4 &&
    vbNums.every((n) => Number.isFinite(n)) &&
    vbNums[2] > 0 &&
    vbNums[3] > 0;

  const bgRect = hasValidVb
    ? `<rect x="${vbNums[0]}" y="${vbNums[1]}" width="${vbNums[2]}" height="${vbNums[3]}" rx="${safeRx}" fill="${safeBg}" />`
    : `<rect width="100%" height="100%" rx="${safeRx}" fill="${safeBg}" />`;

  if (!/\sxmlns\s*=/i.test(openTag)) {
    openTag = openTag.replace(/^<svg\b/i, '<svg xmlns="http://www.w3.org/2000/svg"');
  }

  openTag = cleanRootSvgStyleAttribute(openTag);

  const prefix = trimmed.slice(0, bounds.start);
  const suffix = trimmed.slice(bounds.end + 1);

  if (isSelfClosing) {
    return `${prefix}${openTag}${bgRect}</svg>${suffix}`;
  }
  return `${prefix}${openTag}${bgRect}${suffix}`;
}

export function buildMermaidSvgFilename(kind: "flowchart" | "sequence"): string {
  return kind === "sequence" ? "hando-sequence.svg" : "hando-flowchart.svg";
}

/**
 * Zero-dependency Mermaid AST parser for Hando's native React `<svg>` diagram previewer.
 *
 * Supports:
 * 1. `flowchart` / `graph` (`TD`, `TB`, `BT`, `LR`, `RL`) with subgraphs, node shapes
 *    (`rect`, `round`, `stadium`, `diamond`, `cylinder`), chained & `&`-grouped edges,
 *    arrow styles (`-->`, `---`, `-.->`, `-.-`, `==>`, `<-->`), and edge labels.
 * 2. `sequenceDiagram` with `participant` / `actor`, implicit participants, `autonumber`,
 *    `Note left of / right of / over`, flattened control blocks (`alt/else/opt/loop/par/end`),
 *    and message arrows (`->>`, `-->>`, `->`, `-->`, `-x`, `--x`, `-)`).
 *
 * Degrades cleanly to `{ kind: "unsupported" }` on unsupported diagram families or empty graphs.
 */

export type FlowchartDirection = "TB" | "TD" | "BT" | "LR" | "RL";

export type MermaidNodeShape =
  | "rect"
  | "round"
  | "stadium"
  | "diamond"
  | "cylinder";

export type MermaidEdgeLineStyle = "solid" | "dotted" | "thick";

export interface MermaidFlowNode {
  id: string;
  label: string[];
  shape: MermaidNodeShape;
  subgraphId?: string;
}

export interface MermaidSubgraph {
  id: string;
  title: string;
  nodeIds: string[];
}

export interface MermaidFlowEdge {
  from: string;
  to: string;
  label?: string;
  lineStyle: MermaidEdgeLineStyle;
  arrowStart: boolean;
  arrowEnd: boolean;
}

export interface ParsedFlowchartDiagram {
  kind: "flowchart";
  direction: FlowchartDirection;
  nodes: MermaidFlowNode[];
  edges: MermaidFlowEdge[];
  subgraphs: MermaidSubgraph[];
  truncated?: boolean;
}

export interface MermaidSequenceParticipant {
  id: string;
  label: string[];
  actor: boolean;
}

export interface MermaidSequenceMessage {
  kind: "message";
  from: string;
  to: string;
  text: string[];
  lineStyle: "solid" | "dashed";
  arrowHead: "filled" | "line" | "cross" | "async";
  number?: number;
}

export interface MermaidSequenceNote {
  kind: "note";
  placement: "left" | "right" | "over";
  participants: string[];
  text: string[];
}

export type MermaidSequenceItem = MermaidSequenceMessage | MermaidSequenceNote;

export interface ParsedSequenceDiagram {
  kind: "sequence";
  autonumber: boolean;
  participants: MermaidSequenceParticipant[];
  items: MermaidSequenceItem[];
  truncated?: boolean;
}

export interface UnsupportedMermaidDiagram {
  kind: "unsupported";
  diagramType?: string;
  reason: string;
}

export type ParsedMermaidDiagram =
  | ParsedFlowchartDiagram
  | ParsedSequenceDiagram
  | UnsupportedMermaidDiagram;

export const MAX_MERMAID_SOURCE_CHARS = 64_000;
export const MAX_FLOWCHART_NODES = 60;
export const MAX_FLOWCHART_EDGES = 120;
export const MAX_SEQUENCE_PARTICIPANTS = 20;
export const MAX_SEQUENCE_ITEMS = 80;
const MAX_INLINE_EDGE_LABEL_SCAN = 512;

function decodeMermaidEntities(text: string): string {
  return text
    .replace(/#quot;|&quot;/gi, '"')
    .replace(/#39;|&#39;|&apos;/gi, "'")
    .replace(/#amp;|&amp;/gi, "&")
    .replace(/#lt;|&lt;/gi, "<")
    .replace(/#gt;|&gt;/gi, ">");
}

function stripOuterQuotes(raw: string): string {
  const trimmed = raw.trim();
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function truncateLine(line: string, maxChars = 120): string {
  if (line.length <= maxChars) return line;
  return `${line.slice(0, maxChars - 1).trimEnd()}…`;
}

/**
 * Cleans a raw Mermaid node, edge, participant, or note label into up to 3 lines.
 */
export function cleanMermaidLabel(raw: string, fallback = ""): string[] {
  const unquoted = stripOuterQuotes(raw);
  const decoded = decodeMermaidEntities(unquoted);
  const parts = decoded
    .split(/<br\s*\/?>|\\n|\n/gi)
    .map((part) => stripOuterQuotes(part).replace(/\s+/g, " ").trim())
    .filter((part) => part.length > 0);

  if (parts.length === 0) {
    return fallback ? [truncateLine(fallback)] : [""];
  }

  if (parts.length <= 3) {
    return parts.map((p) => truncateLine(p));
  }

  return [
    truncateLine(parts[0]),
    truncateLine(parts[1]),
    truncateLine(`${parts[2]} …`),
  ];
}

/**
 * Strips YAML frontmatter (`--- ... ---`) and `%%{init: ...}%%` directives in O(N) linear time.
 */
function stripFrontmatterAndDirectives(source: string): string {
  let text = source.replace(/\r\n?/g, "\n").trim();

  if (text.startsWith("---\n")) {
    const endIdx = text.indexOf("\n---", 3);
    if (endIdx !== -1) {
      const afterDash = endIdx + 4;
      const nextNl = text.indexOf("\n", afterDash);
      text = nextNl === -1 ? "" : text.slice(nextNl + 1).trim();
    }
  }

  // Linear scan for single- or multi-line %%{ ... }%% blocks (avoids quadratic retry on unclosed %%{ runs)
  if (text.includes("%%{")) {
    let out = "";
    let cursor = 0;
    while (cursor < text.length) {
      const start = text.indexOf("%%{", cursor);
      if (start === -1) {
        out += text.slice(cursor);
        break;
      }
      const end = text.indexOf("}%%", start + 3);
      if (end === -1) {
        out += text.slice(cursor);
        break;
      }
      out += text.slice(cursor, start);
      cursor = end + 3;
    }
    text = out;
  }

  return text.trim();
}

function isIdentifierWordChar(ch: string | undefined): boolean {
  return Boolean(ch && /[A-Za-z0-9_\u4e00-\u9fff]/.test(ch));
}

interface UnclosedQuotesMemo {
  double?: boolean;
  single?: boolean;
}

function isBackslashEscapedAt(text: string, idx: number): boolean {
  let backslashes = 0;
  for (let p = idx - 1; p >= 0 && text[p] === "\\"; p--) {
    backslashes += 1;
  }
  return (backslashes & 1) === 1;
}

/**
 * Strict O(N) quote-open check across an entire scan loop:
 * 1. Rejects backslash-escaped quotes (`\"`, `\'`) at `idx`.
 * 2. Never treats an English contraction/possessive apostrophe (`User's`, `Don't`) as opening a quote.
 * 3. Remembers per-pass `unclosedQuotes` so repeated escaped/unclosed quotes never degrade to O(N^2).
 */
function canOpenQuoteAt(
  text: string,
  idx: number,
  limit = text.length,
  unclosed?: UnclosedQuotesMemo,
): boolean {
  const q = text[idx];
  if (q !== '"' && q !== "'") return false;
  if (q === '"' && unclosed?.double) return false;
  if (q === "'" && unclosed?.single) return false;
  if (idx > 0 && text[idx - 1] === "\\" && isBackslashEscapedAt(text, idx)) {
    return false;
  }
  if (q === "'" && idx > 0 && isIdentifierWordChar(text[idx - 1])) {
    return false;
  }
  for (let k = idx + 1; k < limit; k++) {
    const ch = text[k];
    if (ch === "\\" && k + 1 < limit) {
      k += 1;
      continue;
    }
    if (ch === q) return true;
  }
  if (unclosed) {
    if (q === '"') unclosed.double = true;
    else unclosed.single = true;
  }
  return false;
}

/**
 * Strips `%%` comments that appear outside quoted strings.
 */
function stripLineComment(line: string): string {
  let quote: '"' | "'" | null = null;
  const unclosed: UnclosedQuotesMemo = {};
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) {
      if (ch === "\\" && i + 1 < line.length) {
        i += 1;
        continue;
      }
      if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if ((ch === '"' || ch === "'") && canOpenQuoteAt(line, i, line.length, unclosed)) {
      quote = ch;
      continue;
    }
    if (ch === "%" && line[i + 1] === "%") {
      return line.slice(0, i).trim();
    }
  }
  return line.trim();
}

/**
 * Splits a line on top-level `;` outside quotes, brackets, and `|...|` edge labels.
 */
function splitTopLevelStatements(line: string): string[] {
  const out: string[] = [];
  let quote: '"' | "'" | null = null;
  const unclosed: UnclosedQuotesMemo = {};
  let bracketDepth = 0;
  let inPipe = false;
  let start = 0;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) {
      if (ch === "\\" && i + 1 < line.length) {
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if ((ch === '"' || ch === "'") && canOpenQuoteAt(line, i, line.length, unclosed)) {
      quote = ch;
      continue;
    }
    if (ch === "|" && bracketDepth === 0) {
      inPipe = !inPipe;
      continue;
    }
    if (inPipe) continue;
    if (ch === "[" || ch === "(" || ch === "{") {
      bracketDepth += 1;
      continue;
    }
    if (ch === "]" || ch === ")" || ch === "}") {
      bracketDepth = Math.max(0, bracketDepth - 1);
      continue;
    }
    if (ch === ";" && bracketDepth === 0) {
      const seg = line.slice(start, i).trim();
      if (seg) out.push(seg);
      start = i + 1;
    }
  }

  const tail = line.slice(start).trim();
  if (tail) out.push(tail);
  return out;
}

interface RawEdgeOperator {
  consumed: number;
  lineStyle: MermaidEdgeLineStyle;
  arrowStart: boolean;
  arrowEnd: boolean;
  label?: string;
}

function readTrailingPipeLabel(
  text: string,
  offset: number,
): { consumed: number; label: string } | null {
  let idx = offset;
  while (idx < text.length && (text[idx] === " " || text[idx] === "\t")) {
    idx += 1;
  }
  if (text[idx] !== "|") return null;

  let quote: '"' | "'" | null = null;
  const unclosed: UnclosedQuotesMemo = {};
  for (let j = idx + 1; j < text.length; j++) {
    const ch = text[j];
    if (quote) {
      if (ch === "\\" && j + 1 < text.length) {
        j += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if ((ch === '"' || ch === "'") && canOpenQuoteAt(text, j, text.length, unclosed)) {
      quote = ch;
      continue;
    }
    if (ch === "|") {
      const rawInner = text.slice(idx + 1, j);
      const cleaned = cleanMermaidLabel(rawInner).join(" ").trim();
      return {
        consumed: j + 1 - offset,
        label: cleaned,
      };
    }
  }
  return null;
}

function scanInlineLabeledEdge(
  slice: string,
  prefixLen: number,
  requireSpaceAroundLabel: boolean,
  matchClosingAt: (
    s: string,
    idx: number,
  ) => { closingLen: number; arrowEnd: boolean } | null,
): { consumed: number; label?: string; arrowEnd: boolean } | null {
  if (requireSpaceAroundLabel) {
    const firstAfter = slice[prefixLen];
    if (firstAfter !== " " && firstAfter !== "\t") return null;
  }

  let labelStart = prefixLen;
  while (
    labelStart < slice.length &&
    (slice[labelStart] === " " || slice[labelStart] === "\t")
  ) {
    labelStart += 1;
  }
  if (labelStart >= slice.length) return null;

  const scanLimit = Math.min(slice.length, labelStart + MAX_INLINE_EDGE_LABEL_SCAN);
  let quote: '"' | "'" | null = null;
  const unclosed: UnclosedQuotesMemo = {};

  for (let j = labelStart; j < scanLimit; j++) {
    const ch = slice[j];
    if (quote) {
      if (ch === "\\" && j + 1 < scanLimit) {
        j += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if ((ch === '"' || ch === "'") && canOpenQuoteAt(slice, j, scanLimit, unclosed)) {
      quote = ch;
      continue;
    }

    if (j > labelStart) {
      if (requireSpaceAroundLabel) {
        const prev = slice[j - 1];
        if (prev !== " " && prev !== "\t") continue;
      }
      const closing = matchClosingAt(slice, j);
      if (closing) {
        const rawLabel = slice.slice(labelStart, j).trim();
        if (!rawLabel) return null;
        return {
          consumed: j + closing.closingLen,
          label: cleanMermaidLabel(rawLabel).join(" ").trim() || undefined,
          arrowEnd: closing.arrowEnd,
        };
      }
    }
  }

  return null;
}

function matchBiSolidClosingAt(
  s: string,
  idx: number,
): { closingLen: number; arrowEnd: boolean } | null {
  if (s[idx] !== "-" || s[idx + 1] !== "-") return null;
  let k = idx + 2;
  while (k < s.length && s[k] === "-") k += 1;
  if (s[k] === ">") {
    return { closingLen: k + 1 - idx, arrowEnd: true };
  }
  return null;
}

function matchDottedClosingAt(
  s: string,
  idx: number,
): { closingLen: number; arrowEnd: boolean } | null {
  if (s[idx] !== ".") return null;
  let k = idx + 1;
  while (k < s.length && s[k] === ".") k += 1;
  if (s[k] !== "-") return null;
  if (s[k + 1] === ">") {
    return { closingLen: k + 2 - idx, arrowEnd: true };
  }
  return { closingLen: k + 1 - idx, arrowEnd: false };
}

function matchThickClosingAt(
  s: string,
  idx: number,
): { closingLen: number; arrowEnd: boolean } | null {
  if (s[idx] !== "=" || s[idx + 1] !== "=") return null;
  let k = idx + 2;
  while (k < s.length && s[k] === "=") k += 1;
  if (s[k] === ">") {
    return { closingLen: k + 1 - idx, arrowEnd: true };
  }
  if (k - idx >= 3) {
    return { closingLen: k - idx, arrowEnd: false };
  }
  return null;
}

function matchSolidClosingAt(
  s: string,
  idx: number,
): { closingLen: number; arrowEnd: boolean } | null {
  if (s[idx] !== "-" || s[idx + 1] !== "-") return null;
  let k = idx + 2;
  while (k < s.length && s[k] === "-") k += 1;
  const term = s[k];
  if (term === ">" || term === "x" || term === "o") {
    return { closingLen: k + 1 - idx, arrowEnd: true };
  }
  if (k - idx >= 3) {
    return { closingLen: k - idx, arrowEnd: false };
  }
  return null;
}

function tryMatchFlowchartEdgeAt(stmt: string, pos: number): RawEdgeOperator | null {
  const slice = stmt.slice(pos);

  // 1. Bidirectional arrows (<-->, <-.->, <==>, <-- label -->)
  if (slice.startsWith("<")) {
    const biDirectDotted = /^<-\.+->/.exec(slice);
    if (biDirectDotted) {
      const pipe = readTrailingPipeLabel(stmt, pos + biDirectDotted[0].length);
      return {
        consumed: biDirectDotted[0].length + (pipe?.consumed ?? 0),
        lineStyle: "dotted",
        arrowStart: true,
        arrowEnd: true,
        label: pipe?.label || undefined,
      };
    }

    const biDirectThick = /^<=+>/.exec(slice);
    if (biDirectThick) {
      const pipe = readTrailingPipeLabel(stmt, pos + biDirectThick[0].length);
      return {
        consumed: biDirectThick[0].length + (pipe?.consumed ?? 0),
        lineStyle: "thick",
        arrowStart: true,
        arrowEnd: true,
        label: pipe?.label || undefined,
      };
    }

    const biDirectSolid = /^<--+>/.exec(slice);
    if (biDirectSolid) {
      const pipe = readTrailingPipeLabel(stmt, pos + biDirectSolid[0].length);
      return {
        consumed: biDirectSolid[0].length + (pipe?.consumed ?? 0),
        lineStyle: "solid",
        arrowStart: true,
        arrowEnd: true,
        label: pipe?.label || undefined,
      };
    }

    if (slice.startsWith("<--")) {
      const biLabeled = scanInlineLabeledEdge(slice, 3, true, matchBiSolidClosingAt);
      if (biLabeled) {
        return {
          consumed: biLabeled.consumed,
          lineStyle: "solid",
          arrowStart: true,
          arrowEnd: true,
          label: biLabeled.label,
        };
      }
    }
    return null;
  }

  // 2. Dotted arrows & lines (-.->, -.-, -. label .->, -. label .-)
  if (slice.startsWith("-.")) {
    const dottedArrow = /^-\.+->/.exec(slice);
    if (dottedArrow) {
      const pipe = readTrailingPipeLabel(stmt, pos + dottedArrow[0].length);
      return {
        consumed: dottedArrow[0].length + (pipe?.consumed ?? 0),
        lineStyle: "dotted",
        arrowStart: false,
        arrowEnd: true,
        label: pipe?.label || undefined,
      };
    }

    const dottedLine = /^-\.+-(?!>)/.exec(slice);
    if (dottedLine) {
      const pipe = readTrailingPipeLabel(stmt, pos + dottedLine[0].length);
      return {
        consumed: dottedLine[0].length + (pipe?.consumed ?? 0),
        lineStyle: "dotted",
        arrowStart: false,
        arrowEnd: false,
        label: pipe?.label || undefined,
      };
    }

    const dottedLabeled = scanInlineLabeledEdge(slice, 2, false, matchDottedClosingAt);
    if (dottedLabeled) {
      return {
        consumed: dottedLabeled.consumed,
        lineStyle: "dotted",
        arrowStart: false,
        arrowEnd: dottedLabeled.arrowEnd,
        label: dottedLabeled.label,
      };
    }
    return null;
  }

  // 3. Thick arrows & lines (==>, ===, == label ==>, == label ===)
  if (slice.startsWith("==")) {
    const thickArrow = /^==+>/.exec(slice);
    if (thickArrow) {
      const pipe = readTrailingPipeLabel(stmt, pos + thickArrow[0].length);
      return {
        consumed: thickArrow[0].length + (pipe?.consumed ?? 0),
        lineStyle: "thick",
        arrowStart: false,
        arrowEnd: true,
        label: pipe?.label || undefined,
      };
    }

    const thickLine = /^===+(?!>)/.exec(slice);
    if (thickLine) {
      const pipe = readTrailingPipeLabel(stmt, pos + thickLine[0].length);
      return {
        consumed: thickLine[0].length + (pipe?.consumed ?? 0),
        lineStyle: "thick",
        arrowStart: false,
        arrowEnd: false,
        label: pipe?.label || undefined,
      };
    }

    const thickLabeled = scanInlineLabeledEdge(slice, 2, false, matchThickClosingAt);
    if (thickLabeled) {
      return {
        consumed: thickLabeled.consumed,
        lineStyle: "thick",
        arrowStart: false,
        arrowEnd: thickLabeled.arrowEnd,
        label: thickLabeled.label,
      };
    }
    return null;
  }

  // 4. Solid arrows & lines (-->, ---, --x, --o, -- label -->, -- label ---)
  if (slice.startsWith("--")) {
    const solidArrow = /^--+[>xo]/.exec(slice);
    if (solidArrow) {
      const pipe = readTrailingPipeLabel(stmt, pos + solidArrow[0].length);
      return {
        consumed: solidArrow[0].length + (pipe?.consumed ?? 0),
        lineStyle: "solid",
        arrowStart: false,
        arrowEnd: true,
        label: pipe?.label || undefined,
      };
    }

    const solidLine = /^---+(?![>xo])/.exec(slice);
    if (solidLine) {
      const pipe = readTrailingPipeLabel(stmt, pos + solidLine[0].length);
      return {
        consumed: solidLine[0].length + (pipe?.consumed ?? 0),
        lineStyle: "solid",
        arrowStart: false,
        arrowEnd: false,
        label: pipe?.label || undefined,
      };
    }

    const solidLabeled = scanInlineLabeledEdge(slice, 2, true, matchSolidClosingAt);
    if (solidLabeled) {
      return {
        consumed: solidLabeled.consumed,
        lineStyle: "solid",
        arrowStart: false,
        arrowEnd: solidLabeled.arrowEnd,
        label: solidLabeled.label,
      };
    }
  }

  return null;
}

function scanFlowchartChain(stmt: string): {
  nodeSegments: string[];
  operators: Omit<RawEdgeOperator, "consumed">[];
} {
  const nodeSegments: string[] = [];
  const operators: Omit<RawEdgeOperator, "consumed">[] = [];
  let quote: '"' | "'" | null = null;
  const unclosed: UnclosedQuotesMemo = {};
  let bracketDepth = 0;
  let segStart = 0;

  for (let i = 0; i < stmt.length; i++) {
    const ch = stmt[i];
    if (quote) {
      if (ch === "\\" && i + 1 < stmt.length) {
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if ((ch === '"' || ch === "'") && canOpenQuoteAt(stmt, i, stmt.length, unclosed)) {
      quote = ch;
      continue;
    }
    if (ch === "[" || ch === "(" || ch === "{") {
      bracketDepth += 1;
      continue;
    }
    if (ch === "]" || ch === ")" || ch === "}") {
      bracketDepth = Math.max(0, bracketDepth - 1);
      continue;
    }

    if (bracketDepth === 0 && i > segStart) {
      if (ch === "<" || ch === "-" || ch === "=") {
        const lhs = stmt.slice(segStart, i).trim();
        if (lhs) {
          const matched = tryMatchFlowchartEdgeAt(stmt, i);
          if (matched) {
            nodeSegments.push(lhs);
            operators.push({
              lineStyle: matched.lineStyle,
              arrowStart: matched.arrowStart,
              arrowEnd: matched.arrowEnd,
              label: matched.label,
            });
            i += matched.consumed - 1;
            segStart = i + 1;
          }
        }
      }
    }
  }

  const tail = stmt.slice(segStart).trim();
  if (tail) {
    nodeSegments.push(tail);
  }
  return { nodeSegments, operators };
}

function splitTopLevelAmpersand(segment: string): string[] {
  const parts: string[] = [];
  let quote: '"' | "'" | null = null;
  const unclosed: UnclosedQuotesMemo = {};
  let bracketDepth = 0;
  let start = 0;

  for (let i = 0; i < segment.length; i++) {
    const ch = segment[i];
    if (quote) {
      if (ch === "\\" && i + 1 < segment.length) {
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if ((ch === '"' || ch === "'") && canOpenQuoteAt(segment, i, segment.length, unclosed)) {
      quote = ch;
      continue;
    }
    if (ch === "[" || ch === "(" || ch === "{") {
      bracketDepth += 1;
      continue;
    }
    if (ch === "]" || ch === ")" || ch === "}") {
      bracketDepth = Math.max(0, bracketDepth - 1);
      continue;
    }
    if (ch === "&" && bracketDepth === 0) {
      const item = segment.slice(start, i).trim();
      if (item) parts.push(item);
      start = i + 1;
    }
  }

  const tail = segment.slice(start).trim();
  if (tail) parts.push(tail);
  return parts;
}

interface ParsedNodeToken {
  id: string;
  label?: string[];
  shape?: MermaidNodeShape;
  explicitShape: boolean;
}

function parseFlowNodeToken(rawToken: string): ParsedNodeToken | null {
  // Strip trailing :::className styling suffix
  const token = rawToken.trim().replace(/:::[A-Za-z0-9_-]+\s*$/, "").trim();
  if (!token) return null;

  const idMatch = /^([A-Za-z0-9_.\-\u4e00-\u9fff]+)/.exec(token);
  if (!idMatch) return null;

  const id = idMatch[1];
  const rest = token.slice(id.length).trim();

  if (!rest) {
    return { id, explicitShape: false };
  }

  // Stadium: (["..."]) or ([...]) or (("..."))
  if (
    (rest.startsWith("([") && rest.endsWith("])")) ||
    (rest.startsWith("((") && rest.endsWith("))"))
  ) {
    const inner = rest.slice(2, -2);
    return {
      id,
      label: cleanMermaidLabel(inner, id),
      shape: "stadium",
      explicitShape: true,
    };
  }

  // Cylinder / Database: [("...")] or [(...)]
  if (rest.startsWith("[(") && rest.endsWith(")]")) {
    const inner = rest.slice(2, -2);
    return {
      id,
      label: cleanMermaidLabel(inner, id),
      shape: "cylinder",
      explicitShape: true,
    };
  }

  // Double-brace hexagon / diamond: {{...}} or {...}
  if (rest.startsWith("{{") && rest.endsWith("}}")) {
    const inner = rest.slice(2, -2);
    return {
      id,
      label: cleanMermaidLabel(inner, id),
      shape: "diamond",
      explicitShape: true,
    };
  }
  if (rest.startsWith("{") && rest.endsWith("}")) {
    const inner = rest.slice(1, -1);
    return {
      id,
      label: cleanMermaidLabel(inner, id),
      shape: "diamond",
      explicitShape: true,
    };
  }

  // Subroutine [[...]] or asymmetric >...] or standard rect [...]
  if (rest.startsWith("[[") && rest.endsWith("]]")) {
    const inner = rest.slice(2, -2);
    return {
      id,
      label: cleanMermaidLabel(inner, id),
      shape: "rect",
      explicitShape: true,
    };
  }
  if (rest.startsWith("[") && rest.endsWith("]")) {
    let inner = rest.slice(1, -1);
    // Parallelogram / trapezoid [/.../] or [\...\]
    if (
      inner.length >= 2 &&
      ((inner.startsWith("/") && (inner.endsWith("/") || inner.endsWith("\\"))) ||
        (inner.startsWith("\\") && (inner.endsWith("\\") || inner.endsWith("/"))))
    ) {
      inner = inner.slice(1, -1);
    }
    return {
      id,
      label: cleanMermaidLabel(inner, id),
      shape: "rect",
      explicitShape: true,
    };
  }
  if (rest.startsWith(">") && rest.endsWith("]")) {
    const inner = rest.slice(1, -1);
    return {
      id,
      label: cleanMermaidLabel(inner, id),
      shape: "round",
      explicitShape: true,
    };
  }

  // Round rect (...)
  if (rest.startsWith("(") && rest.endsWith(")")) {
    const inner = rest.slice(1, -1);
    return {
      id,
      label: cleanMermaidLabel(inner, id),
      shape: "round",
      explicitShape: true,
    };
  }

  return null;
}

function parseSubgraphHeader(
  rawAfterKeyword: string,
  autoIndex: number,
): { id: string; title: string } {
  const rest = rawAfterKeyword.trim();
  if (!rest) {
    const fallbackId = `subgraph_${autoIndex}`;
    return { id: fallbackId, title: fallbackId };
  }

  // Form 1: subgraph Web["Web Workbench (...)"] or subgraph Web [Title]
  const idBracketMatch = /^([A-Za-z0-9_.\-\u4e00-\u9fff]+)\s*\[([\s\S]+)\]$/.exec(rest);
  if (idBracketMatch) {
    const id = idBracketMatch[1];
    const title = cleanMermaidLabel(idBracketMatch[2], id).join(" ");
    return { id, title };
  }

  // Form 2: subgraph "Quoted Title"
  if (
    (rest.startsWith('"') && rest.endsWith('"')) ||
    (rest.startsWith("'") && rest.endsWith("'"))
  ) {
    const title = cleanMermaidLabel(rest, `subgraph_${autoIndex}`).join(" ");
    return { id: `subgraph_${autoIndex}`, title };
  }

  // Form 3: single bare identifier -> serves as both id and title
  if (/^[A-Za-z0-9_.\-\u4e00-\u9fff]+$/.test(rest)) {
    return { id: rest, title: rest };
  }

  // Form 4: unquoted multi-word title
  return {
    id: `subgraph_${autoIndex}`,
    title: cleanMermaidLabel(rest, `subgraph_${autoIndex}`).join(" "),
  };
}

const FLOWCHART_IGNORED_DIRECTIVES =
  /^(?:style|classDef|class|click|linkStyle|accTitle|accDescr)\b/i;

function parseFlowchart(
  direction: FlowchartDirection,
  statements: string[],
): ParsedMermaidDiagram {
  const nodesById = new Map<string, MermaidFlowNode>();
  const subgraphsById = new Map<string, MermaidSubgraph>();
  const subgraphsOrder: MermaidSubgraph[] = [];
  const subgraphStack: string[] = [];
  const edges: MermaidFlowEdge[] = [];
  let effectiveDirection = direction;
  let truncated = false;
  let autoSubgraphIdx = 1;

  // Pass 1: Pre-register all declared `subgraph` headers so forward references
  // (`Web --> Daemon` before `subgraph Web`, or `UI --> Server` inside `subgraph Client`
  // before `subgraph Server`) resolve to the subgraph container instead of creating phantom nodes.
  let preAutoSubgraphIdx = 1;
  const subgraphHeaderQueue: Array<{ id: string; title: string }> = [];
  for (const stmt of statements) {
    if (!stmt || FLOWCHART_IGNORED_DIRECTIVES.test(stmt)) continue;
    const subgraphMatch = /^subgraph\b(.*)$/i.exec(stmt);
    if (subgraphMatch) {
      const header = parseSubgraphHeader(subgraphMatch[1], preAutoSubgraphIdx++);
      subgraphHeaderQueue.push(header);
      if (!subgraphsById.has(header.id)) {
        const sg: MermaidSubgraph = { id: header.id, title: header.title, nodeIds: [] };
        subgraphsById.set(sg.id, sg);
        subgraphsOrder.push(sg);
      }
    }
  }

  function registerNode(parsed: ParsedNodeToken): string | null {
    // If identifier matches a declared subgraph (forward or backward), treat it as a subgraph endpoint
    // and never insert a duplicate node with the same ID into `nodesById` or a parent subgraph's `nodeIds`.
    const declaredSubgraph = subgraphsById.get(parsed.id);
    if (declaredSubgraph) {
      if (
        parsed.explicitShape &&
        parsed.label &&
        declaredSubgraph.title === declaredSubgraph.id
      ) {
        declaredSubgraph.title = parsed.label.join(" ");
      }
      return declaredSubgraph.id;
    }

    const currentSubgraphId =
      subgraphStack.length > 0 ? subgraphStack[subgraphStack.length - 1] : undefined;

    const existing = nodesById.get(parsed.id);
    if (existing) {
      if (parsed.explicitShape && parsed.label && parsed.shape) {
        existing.label = parsed.label;
        existing.shape = parsed.shape;
      }
      if (!existing.subgraphId && currentSubgraphId) {
        existing.subgraphId = currentSubgraphId;
        const sg = subgraphsById.get(currentSubgraphId);
        if (sg && !sg.nodeIds.includes(existing.id)) {
          sg.nodeIds.push(existing.id);
        }
      }
      return existing.id;
    }

    if (nodesById.size >= MAX_FLOWCHART_NODES) {
      truncated = true;
      return null;
    }

    const created: MermaidFlowNode = {
      id: parsed.id,
      label: parsed.label ?? [parsed.id],
      shape: parsed.shape ?? "rect",
      subgraphId: currentSubgraphId,
    };
    nodesById.set(created.id, created);

    if (currentSubgraphId) {
      const sg = subgraphsById.get(currentSubgraphId);
      if (sg && !sg.nodeIds.includes(created.id)) {
        sg.nodeIds.push(created.id);
      }
    }
    return created.id;
  }

  let subgraphHeaderCursor = 0;

  for (const stmt of statements) {
    if (!stmt || FLOWCHART_IGNORED_DIRECTIVES.test(stmt)) {
      continue;
    }

    if (nodesById.size >= MAX_FLOWCHART_NODES && edges.length >= MAX_FLOWCHART_EDGES) {
      truncated = true;
      break;
    }

    const dirMatch = /^direction\s+(TB|TD|BT|LR|RL)$/i.exec(stmt);
    if (dirMatch) {
      if (subgraphStack.length === 0 && nodesById.size === 0) {
        effectiveDirection = dirMatch[1].toUpperCase() as FlowchartDirection;
      }
      continue;
    }

    const subgraphMatch = /^subgraph\b(.*)$/i.exec(stmt);
    if (subgraphMatch) {
      const { id, title } =
        subgraphHeaderQueue[subgraphHeaderCursor++] ??
        parseSubgraphHeader(subgraphMatch[1], autoSubgraphIdx++);
      let sg = subgraphsById.get(id);
      if (!sg) {
        sg = { id, title, nodeIds: [] };
        subgraphsById.set(id, sg);
        subgraphsOrder.push(sg);
      }
      subgraphStack.push(sg.id);
      continue;
    }

    if (/^end$/i.test(stmt)) {
      if (subgraphStack.length > 0) {
        subgraphStack.pop();
      }
      continue;
    }

    const { nodeSegments, operators } = scanFlowchartChain(stmt);
    if (nodeSegments.length === 0) continue;

    if (operators.length === 0) {
      for (const part of splitTopLevelAmpersand(nodeSegments[0])) {
        const parsedNode = parseFlowNodeToken(part);
        if (parsedNode) {
          registerNode(parsedNode);
        }
      }
      continue;
    }

    const resolvedGroups: string[][] = [];
    for (const seg of nodeSegments) {
      const ids: string[] = [];
      for (const part of splitTopLevelAmpersand(seg)) {
        const parsedNode = parseFlowNodeToken(part);
        if (parsedNode) {
          const registeredId = registerNode(parsedNode);
          if (registeredId) ids.push(registeredId);
        }
      }
      resolvedGroups.push(ids);
    }

    for (let k = 0; k < operators.length; k++) {
      const lhsIds = resolvedGroups[k] ?? [];
      const rhsIds = resolvedGroups[k + 1] ?? [];
      const op = operators[k];
      for (const fromId of lhsIds) {
        for (const toId of rhsIds) {
          if (edges.length >= MAX_FLOWCHART_EDGES) {
            truncated = true;
            break;
          }
          edges.push({
            from: fromId,
            to: toId,
            label: op.label,
            lineStyle: op.lineStyle,
            arrowStart: op.arrowStart,
            arrowEnd: op.arrowEnd,
          });
        }
      }
    }
  }

  // If an empty subgraph (0 child nodes) was referenced by an edge, promote it to a regular node
  for (const sg of subgraphsOrder) {
    if (sg.nodeIds.length === 0 && !nodesById.has(sg.id) && nodesById.size < MAX_FLOWCHART_NODES) {
      const referenced = edges.some((e) => e.from === sg.id || e.to === sg.id);
      if (referenced) {
        nodesById.set(sg.id, {
          id: sg.id,
          label: cleanMermaidLabel(sg.title, sg.id),
          shape: "rect",
        });
      }
    }
  }

  const nodes = Array.from(nodesById.values());
  const nonEmptySubgraphs = subgraphsOrder.filter((sg) => sg.nodeIds.length > 0);

  if (nodes.length === 0) {
    return {
      kind: "unsupported",
      diagramType: "flowchart",
      reason: "Flowchart contains no parseable nodes",
    };
  }

  return {
    kind: "flowchart",
    direction: effectiveDirection,
    nodes,
    edges,
    subgraphs: nonEmptySubgraphs,
    ...(truncated ? { truncated: true } : {}),
  };
}

const SEQUENCE_CONTROL_BLOCK_RE =
  /^(?:alt|else|opt|loop|par|and|critical|option|break|rect|box|end|activate|deactivate|destroy|title|accTitle|accDescr|links|link|properties)\b/i;

const SEQUENCE_ARROWS = [
  "<<-->>",
  "<<->>",
  "-->>",
  "->>",
  "-->",
  "->",
  "--x",
  "-x",
  "--)",
  "-)",
] as const;

const SEQ_ID_TOKEN_RE = /^[A-Za-z0-9_.\u4e00-\u9fff][A-Za-z0-9_.\-\u4e00-\u9fff]*$/;

function isValidSequenceActorToken(token: string): boolean {
  if (!token) return false;
  if (
    token.length >= 2 &&
    ((token.startsWith('"') && token.endsWith('"') && !token.slice(1, -1).includes('"')) ||
      (token.startsWith("'") && token.endsWith("'") && !token.slice(1, -1).includes("'")))
  ) {
    return true;
  }
  return SEQ_ID_TOKEN_RE.test(token);
}

/**
 * O(L) bounded sequence message parser replacing backtracking regexes on hyphenated `-x` payloads.
 */
function parseSequenceMessageStatement(
  stmt: string,
  knownParticipants?: ReadonlyMap<string, MermaidSequenceParticipant>,
): { from: string; arrow: string; to: string; msgText: string } | null {
  let quote: '"' | "'" | null = null;
  const unclosed: UnclosedQuotesMemo = {};
  let colonIdx = -1;
  for (let i = 0; i < stmt.length; i++) {
    const ch = stmt[i];
    if (quote) {
      if (ch === "\\" && i + 1 < stmt.length) {
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if ((ch === '"' || ch === "'") && canOpenQuoteAt(stmt, i, stmt.length, unclosed)) {
      quote = ch;
      continue;
    }
    if (ch === ":") {
      colonIdx = i;
      break;
    }
  }

  const head = (colonIdx === -1 ? stmt : stmt.slice(0, colonIdx)).trim();
  if (!head || head.length > 512) return null;
  const msgText = colonIdx === -1 ? "" : stmt.slice(colonIdx + 1).trim();

  let searchStart = 1;
  if (head[0] === '"' || head[0] === "'") {
    const q = head[0];
    const closeIdx = head.indexOf(q, 1);
    if (closeIdx === -1) return null;
    searchStart = closeIdx + 1;
  }

  let firstCandidate: { from: string; arrow: string; to: string; msgText: string } | null = null;

  for (let i = searchStart; i < head.length; i++) {
    const ch = head[i];
    if (ch !== "-" && ch !== "<") continue;
    for (const arrow of SEQUENCE_ARROWS) {
      if (!head.startsWith(arrow, i)) continue;
      const lhs = head.slice(0, i).trim();
      if (!isValidSequenceActorToken(lhs)) continue;

      let afterArrow = i + arrow.length;
      if (head[afterArrow] === "+" || head[afterArrow] === "-") {
        afterArrow += 1;
      }
      const rhs = head.slice(afterArrow).trim();
      if (!isValidSequenceActorToken(rhs)) continue;

      const candidate = { from: lhs, arrow, to: rhs, msgText };
      if (arrow !== "-x") {
        return candidate;
      }
      if (knownParticipants?.has(normalizeParticipantId(lhs))) {
        return candidate;
      }
      if (!firstCandidate) {
        firstCandidate = candidate;
      }
    }
  }

  return firstCandidate;
}

function normalizeParticipantId(raw: string): string {
  return stripOuterQuotes(raw.trim());
}

function parseSequence(statements: string[]): ParsedMermaidDiagram {
  const participantsById = new Map<string, MermaidSequenceParticipant>();
  const items: MermaidSequenceItem[] = [];
  let autonumber = false;
  let messageSeq = 0;
  let truncated = false;

  function ensureParticipant(
    rawId: string,
    explicitLabel?: string[],
    isActor?: boolean,
  ): MermaidSequenceParticipant | null {
    const id = normalizeParticipantId(rawId);
    if (!id) return null;
    const existing = participantsById.get(id);
    if (existing) {
      if (explicitLabel) existing.label = explicitLabel;
      if (isActor !== undefined) existing.actor = isActor;
      return existing;
    }
    if (participantsById.size >= MAX_SEQUENCE_PARTICIPANTS) {
      truncated = true;
      return null;
    }
    const created: MermaidSequenceParticipant = {
      id,
      label: explicitLabel ?? cleanMermaidLabel(id, id),
      actor: Boolean(isActor),
    };
    participantsById.set(id, created);
    return created;
  }

  for (let i = 0; i < statements.length; i++) {
    let stmt = statements[i];
    if (!stmt) continue;

    if (/^autonumber\b/i.test(stmt)) {
      autonumber = true;
      continue;
    }

    // Handle `create participant X` / `create actor X`
    const createMatch = /^create\s+((?:participant|actor)\b[\s\S]+)$/i.exec(stmt);
    if (createMatch) {
      stmt = createMatch[1].trim();
    }

    // `participant ID as Label` or `actor ID as Label`
    const partMatch = /^(participant|actor)\s+([\s\S]+)$/i.exec(stmt);
    if (partMatch) {
      const isActor = partMatch[1].toLowerCase() === "actor";
      const body = partMatch[2].trim();
      const asMatch = /^("[^"]+"|'[^']+'|\S+)\s+as\s+([\s\S]+)$/i.exec(body);
      if (asMatch) {
        const id = normalizeParticipantId(asMatch[1]);
        const label = cleanMermaidLabel(asMatch[2], id);
        ensureParticipant(id, label, isActor);
      } else {
        const id = normalizeParticipantId(body);
        ensureParticipant(id, cleanMermaidLabel(id, id), isActor);
      }
      continue;
    }

    // Single-line Note: `Note left of / right of / over A,B: text` (disjoint \s+ and [^\s:] prevents O(L^2) backtracking)
    const noteColonIdx = stmt.indexOf(":");
    const noteSingleMatch =
      noteColonIdx > 5 && noteColonIdx <= 320
        ? /^Note\s+(left of|right of|over)\s+([^\s:][^:]*):\s*([\s\S]+)$/i.exec(stmt)
        : null;
    if (noteSingleMatch) {
      if (items.length >= MAX_SEQUENCE_ITEMS) {
        truncated = true;
        continue;
      }
      const rawPlace = noteSingleMatch[1].toLowerCase();
      const placement: "left" | "right" | "over" = rawPlace.startsWith("left")
        ? "left"
        : rawPlace.startsWith("right")
          ? "right"
          : "over";
      const targetIds = noteSingleMatch[2]
        .split(",")
        .map((p) => normalizeParticipantId(p))
        .filter(Boolean)
        .slice(0, 2);
      const validTargets: string[] = [];
      for (const tid of targetIds) {
        if (ensureParticipant(tid)) validTargets.push(tid);
      }
      if (validTargets.length > 0) {
        items.push({
          kind: "note",
          placement,
          participants: validTargets,
          text: cleanMermaidLabel(noteSingleMatch[3]),
        });
      }
      continue;
    }

    // Multi-line Note: `Note over A,B` ... `end note`
    const noteMultiStart =
      stmt.length <= 320 && !stmt.includes(":")
        ? /^Note\s+(left of|right of|over)\s+([^\s:][^:]*)$/i.exec(stmt)
        : null;
    if (noteMultiStart) {
      const noteLines: string[] = [];
      while (i + 1 < statements.length) {
        i += 1;
        if (/^end\s+note$/i.test(statements[i])) break;
        noteLines.push(statements[i]);
      }
      if (items.length >= MAX_SEQUENCE_ITEMS) {
        truncated = true;
        continue;
      }
      const rawPlace = noteMultiStart[1].toLowerCase();
      const placement: "left" | "right" | "over" = rawPlace.startsWith("left")
        ? "left"
        : rawPlace.startsWith("right")
          ? "right"
          : "over";
      const targetIds = noteMultiStart[2]
        .split(",")
        .map((p) => normalizeParticipantId(p))
        .filter(Boolean)
        .slice(0, 2);
      const validTargets: string[] = [];
      for (const tid of targetIds) {
        if (ensureParticipant(tid)) validTargets.push(tid);
      }
      if (validTargets.length > 0) {
        items.push({
          kind: "note",
          placement,
          participants: validTargets,
          text: cleanMermaidLabel(noteLines.join("<br/>")),
        });
      }
      continue;
    }

    if (SEQUENCE_CONTROL_BLOCK_RE.test(stmt)) {
      continue;
    }

    // Sequence message arrows: ->>, -->>, ->, -->, -x, --x, -), --) with optional +/- activation
    const msgMatch = parseSequenceMessageStatement(stmt, participantsById);
    if (msgMatch) {
      if (items.length >= MAX_SEQUENCE_ITEMS) {
        truncated = true;
        continue;
      }
      const fromPart = ensureParticipant(msgMatch.from);
      const rawArrow = msgMatch.arrow;
      const toPart = ensureParticipant(msgMatch.to);
      if (!fromPart || !toPart) continue;

      const isDashed = rawArrow.includes("--");
      const arrowHead: MermaidSequenceMessage["arrowHead"] = rawArrow.endsWith("x")
        ? "cross"
        : rawArrow.endsWith(")")
          ? "async"
          : rawArrow.endsWith(">>")
            ? "filled"
            : "line";

      messageSeq += 1;
      const msgText = msgMatch.msgText ? cleanMermaidLabel(msgMatch.msgText) : [""];

      items.push({
        kind: "message",
        from: fromPart.id,
        to: toPart.id,
        text: msgText,
        lineStyle: isDashed ? "dashed" : "solid",
        arrowHead,
        ...(autonumber ? { number: messageSeq } : {}),
      });
    }
  }

  const hasMessages = items.some((item) => item.kind === "message");
  if (!hasMessages || participantsById.size === 0) {
    return {
      kind: "unsupported",
      diagramType: "sequenceDiagram",
      reason: "Sequence diagram contains no parseable messages",
    };
  }

  return {
    kind: "sequence",
    autonumber,
    participants: Array.from(participantsById.values()),
    items,
    ...(truncated ? { truncated: true } : {}),
  };
}

/**
 * Parses Mermaid diagram source into a deterministic flowchart or sequence AST,
 * returning `{ kind: "unsupported" }` cleanly on unsupported or empty inputs.
 */
export function parseMermaidDiagram(source: string): ParsedMermaidDiagram {
  if (!source || typeof source !== "string") {
    return { kind: "unsupported", reason: "Empty Mermaid source" };
  }

  if (source.length > MAX_MERMAID_SOURCE_CHARS) {
    return {
      kind: "unsupported",
      reason: `Mermaid source exceeds ${MAX_MERMAID_SOURCE_CHARS} characters`,
    };
  }

  const cleaned = stripFrontmatterAndDirectives(source);
  if (!cleaned) {
    return { kind: "unsupported", reason: "Empty Mermaid source" };
  }

  const statements: string[] = [];
  for (const rawLine of cleaned.split("\n")) {
    const withoutComment = stripLineComment(rawLine);
    if (!withoutComment) continue;
    for (const seg of splitTopLevelStatements(withoutComment)) {
      if (seg) statements.push(seg);
    }
  }

  if (statements.length === 0) {
    return { kind: "unsupported", reason: "No Mermaid statements found" };
  }

  const header = statements[0];

  const flowHeaderMatch = /^(?:flowchart|graph)(?:\s+(TB|TD|BT|LR|RL))?$/i.exec(header);
  if (flowHeaderMatch) {
    const dir = (flowHeaderMatch[1]?.toUpperCase() as FlowchartDirection | undefined) ?? "TD";
    return parseFlowchart(dir, statements.slice(1));
  }

  if (/^sequenceDiagram$/i.test(header)) {
    return parseSequence(statements.slice(1));
  }

  const firstToken = /^([A-Za-z0-9_-]+)/.exec(header)?.[1];
  return {
    kind: "unsupported",
    diagramType: firstToken,
    reason: `Unsupported Mermaid diagram type: ${firstToken ?? "unknown"}`,
  };
}

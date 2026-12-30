/**
 * Deterministic zero-DOM layout engine for Hando's native `<svg>` Mermaid previewer.
 * Computes cycle-safe topological ranks, barycenter ordering, CJK-aware box dimensions,
 * hierarchical subgraph containers, cubic Bezier edges, and sequence lifeline layouts.
 */

import type {
  FlowchartDirection,
  MermaidEdgeLineStyle,
  MermaidFlowEdge,
  MermaidFlowNode,
  MermaidNodeShape,
  ParsedFlowchartDiagram,
  ParsedSequenceDiagram,
} from "./mermaidParser.js";

function isWideCodePoint(code: number): boolean {
  return (
    (code >= 0x1100 && code <= 0x115f) ||
    (code >= 0x2e80 && code <= 0xa4cf && code !== 0x303f) ||
    (code >= 0xac00 && code <= 0xd7a3) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xfe10 && code <= 0xfe6f) ||
    (code >= 0xff00 && code <= 0xff60) ||
    (code >= 0xffe0 && code <= 0xffe6) ||
    code >= 0x1f300
  );
}

export function measureVisualTextWidth(text: string, fontSize: number): number {
  let width = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if (isWideCodePoint(code)) {
      width += fontSize * 1.02;
    } else if ("iltfjr.,;:|!'()[]".includes(ch)) {
      width += fontSize * 0.36;
    } else if (ch === " ") {
      width += fontSize * 0.33;
    } else if (ch >= "A" && ch <= "Z") {
      width += fontSize * 0.65;
    } else if (ch === "m" || ch === "w" || ch === "@" || ch === "%") {
      width += fontSize * 0.82;
    } else {
      width += fontSize * 0.57;
    }
  }
  return width;
}

function charUnits(ch: string): number {
  return isWideCodePoint(ch.codePointAt(0) ?? 0) ? 1.85 : 1;
}

export function wrapVisualLines(
  inputLines: string[],
  maxUnitsPerLine = 36,
  maxLines = 3,
): string[] {
  const out: string[] = [];

  for (const rawLine of inputLines) {
    const line = rawLine.trim();
    if (!line) continue;

    let totalUnits = 0;
    for (const ch of line) totalUnits += charUnits(ch);

    if (totalUnits <= maxUnitsPerLine) {
      out.push(line);
      continue;
    }

    let remaining = line;
    while (remaining.length > 0) {
      let acc = 0;
      let splitIdx = -1;
      let lastNaturalBreak = -1;
      const chars = Array.from(remaining);

      for (let i = 0; i < chars.length; i++) {
        const ch = chars[i];
        acc += charUnits(ch);
        if (
          ch === " " ||
          ch === "·" ||
          ch === ":" ||
          ch === "：" ||
          ch === "/" ||
          ch === "-" ||
          isWideCodePoint(ch.codePointAt(0) ?? 0)
        ) {
          lastNaturalBreak = i + 1;
        }
        if (acc > maxUnitsPerLine) {
          splitIdx = lastNaturalBreak > 4 ? lastNaturalBreak : Math.max(1, i);
          break;
        }
      }

      if (splitIdx === -1) {
        out.push(remaining.trim());
        break;
      }

      const head = chars.slice(0, splitIdx).join("").trim();
      const tail = chars.slice(splitIdx).join("").trim();
      if (head) out.push(head);
      remaining = tail;

      if (out.length >= maxLines && remaining.length > 0) {
        const last = out[maxLines - 1];
        out[maxLines - 1] = last.endsWith("…") ? last : `${last.slice(0, -1).trimEnd()}…`;
        return out.slice(0, maxLines);
      }
    }
  }

  if (out.length === 0) return [""];
  if (out.length > maxLines) {
    const clipped = out.slice(0, maxLines);
    const last = clipped[maxLines - 1];
    clipped[maxLines - 1] = last.endsWith("…") ? last : `${last}…`;
    return clipped;
  }
  return out;
}

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

function evalCubicBezier(
  x0: number,
  y0: number,
  cx1: number,
  cy1: number,
  cx2: number,
  cy2: number,
  x3: number,
  y3: number,
  t: number,
): { x: number; y: number } {
  const mt = 1 - t;
  const w0 = mt * mt * mt;
  const w1 = 3 * mt * mt * t;
  const w2 = 3 * mt * t * t;
  const w3 = t * t * t;
  return {
    x: w0 * x0 + w1 * cx1 + w2 * cx2 + w3 * x3,
    y: w0 * y0 + w1 * cy1 + w2 * cy2 + w3 * y3,
  };
}

function pointToSegmentDistance(
  px: number,
  py: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): number {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-6) {
    return Math.hypot(px - x0, py - y0);
  }
  const t = clamp(((px - x0) * dx + (py - y0) * dy) / lenSq, 0, 1);
  return Math.hypot(px - (x0 + t * dx), py - (y0 + t * dy));
}

function segmentsProperlyOrTouchIntersect(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  dx: number,
  dy: number,
): boolean {
  const orient = (px: number, py: number, qx: number, qy: number, rx: number, ry: number) =>
    (qx - px) * (ry - py) - (qy - py) * (rx - px);
  const onSeg = (px: number, py: number, qx: number, qy: number, rx: number, ry: number) =>
    rx >= Math.min(px, qx) - 1e-6 &&
    rx <= Math.max(px, qx) + 1e-6 &&
    ry >= Math.min(py, qy) - 1e-6 &&
    ry <= Math.max(py, qy) + 1e-6;

  const o1 = orient(ax, ay, bx, by, cx, cy);
  const o2 = orient(ax, ay, bx, by, dx, dy);
  const o3 = orient(cx, cy, dx, dy, ax, ay);
  const o4 = orient(cx, cy, dx, dy, bx, by);

  if (((o1 > 0 && o2 < 0) || (o1 < 0 && o2 > 0)) && ((o3 > 0 && o4 < 0) || (o3 < 0 && o4 > 0))) {
    return true;
  }
  if (Math.abs(o1) <= 1e-6 && onSeg(ax, ay, bx, by, cx, cy)) return true;
  if (Math.abs(o2) <= 1e-6 && onSeg(ax, ay, bx, by, dx, dy)) return true;
  if (Math.abs(o3) <= 1e-6 && onSeg(cx, cy, dx, dy, ax, ay)) return true;
  if (Math.abs(o4) <= 1e-6 && onSeg(cx, cy, dx, dy, bx, by)) return true;
  return false;
}

function segmentToRectDistance(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  rect: PlacedRect,
): number {
  const rx0 = rect.x;
  const ry0 = rect.y;
  const rx1 = rect.x + rect.w;
  const ry1 = rect.y + rect.h;

  if (
    (x0 >= rx0 && x0 <= rx1 && y0 >= ry0 && y0 <= ry1) ||
    (x1 >= rx0 && x1 <= rx1 && y1 >= ry0 && y1 <= ry1)
  ) {
    return 0;
  }

  if (
    segmentsProperlyOrTouchIntersect(x0, y0, x1, y1, rx0, ry0, rx1, ry0) ||
    segmentsProperlyOrTouchIntersect(x0, y0, x1, y1, rx1, ry0, rx1, ry1) ||
    segmentsProperlyOrTouchIntersect(x0, y0, x1, y1, rx1, ry1, rx0, ry1) ||
    segmentsProperlyOrTouchIntersect(x0, y0, x1, y1, rx0, ry1, rx0, ry0)
  ) {
    return 0;
  }

  const ptRectDist = (px: number, py: number) => {
    const cx = clamp(px, rx0, rx1);
    const cy = clamp(py, ry0, ry1);
    return Math.hypot(px - cx, py - cy);
  };

  return Math.min(
    ptRectDist(x0, y0),
    ptRectDist(x1, y1),
    pointToSegmentDistance(rx0, ry0, x0, y0, x1, y1),
    pointToSegmentDistance(rx1, ry0, x0, y0, x1, y1),
    pointToSegmentDistance(rx1, ry1, x0, y0, x1, y1),
    pointToSegmentDistance(rx0, ry1, x0, y0, x1, y1),
  );
}

// ============================================================================
// Flowchart Layout Engine
// ============================================================================

interface LayoutUnit {
  id: string;
  w: number;
  h: number;
  order: number;
}

interface UnitEdge {
  from: string;
  to: string;
  labelWidth: number;
}

export interface PlacedRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

function layoutLayeredUnits(
  units: LayoutUnit[],
  rawEdges: UnitEdge[],
  direction: FlowchartDirection,
  packDisconnectedGrid: boolean,
): {
  positions: Map<string, PlacedRect>;
  layerIndex: Map<string, number>;
  layerCount: number;
  width: number;
  height: number;
} {
  const positions = new Map<string, PlacedRect>();
  const emptyLayers = new Map<string, number>();
  if (units.length === 0) {
    return { positions, layerIndex: emptyLayers, layerCount: 0, width: 0, height: 0 };
  }

  const isHorizontal = direction === "LR" || direction === "RL";
  const isReversed = direction === "BT" || direction === "RL";

  const unitById = new Map<string, LayoutUnit>();
  for (const u of units) unitById.set(u.id, u);

  const validEdges = rawEdges.filter(
    (e) => e.from !== e.to && unitById.has(e.from) && unitById.has(e.to),
  );

  // Pack completely unconnected sibling nodes inside a subgraph into a balanced grid
  if (packDisconnectedGrid && validEdges.length === 0 && units.length >= 2) {
    const avgW = units.reduce((acc, u) => acc + u.w, 0) / units.length;
    const cols = isHorizontal
      ? Math.min(2, units.length)
      : avgW <= 140
        ? Math.min(units.length, 5)
        : avgW <= 215
          ? Math.min(units.length, 3)
          : 2;

    const colGap = 16;
    const rowGap = 14;
    const rows: LayoutUnit[][] = [];
    for (let i = 0; i < units.length; i += cols) {
      rows.push(units.slice(i, i + cols));
    }

    const rowWidths = rows.map(
      (r) => r.reduce((acc, u) => acc + u.w, 0) + (r.length - 1) * colGap,
    );
    const rowHeights = rows.map((r) => Math.max(...r.map((u) => u.h)));
    const totalW = Math.max(...rowWidths);

    let curY = 0;
    const gridLayerIndex = new Map<string, number>();
    for (let rIdx = 0; rIdx < rows.length; rIdx++) {
      const row = rows[rIdx];
      const rw = rowWidths[rIdx];
      const rh = rowHeights[rIdx];
      let curX = (totalW - rw) / 2;
      for (let cIdx = 0; cIdx < row.length; cIdx++) {
        const u = row[cIdx];
        gridLayerIndex.set(u.id, isHorizontal ? cIdx : rIdx);
        positions.set(u.id, {
          x: Math.round(curX),
          y: Math.round(curY + (rh - u.h) / 2),
          w: u.w,
          h: u.h,
        });
        curX += u.w + colGap;
      }
      curY += rh + (rIdx < rows.length - 1 ? rowGap : 0);
    }

    return {
      positions,
      layerIndex: gridLayerIndex,
      layerCount: isHorizontal ? cols : rows.length,
      width: Math.round(totalW),
      height: Math.round(curY),
    };
  }

  // 1. Cycle-safe DFS to detect and exclude back-edges during rank assignment
  const outgoing = new Map<string, UnitEdge[]>();
  const inDegree = new Map<string, number>();
  for (const u of units) {
    outgoing.set(u.id, []);
    inDegree.set(u.id, 0);
  }
  for (const e of validEdges) {
    outgoing.get(e.from)!.push(e);
    inDegree.set(e.to, (inDegree.get(e.to) ?? 0) + 1);
  }

  const backEdges = new Set<UnitEdge>();
  const visitState = new Map<string, 0 | 1 | 2>();
  for (const u of units) visitState.set(u.id, 0);

  function dfs(uid: string): void {
    visitState.set(uid, 1);
    for (const edge of outgoing.get(uid) ?? []) {
      const st = visitState.get(edge.to) ?? 0;
      if (st === 1) {
        backEdges.add(edge);
      } else if (st === 0) {
        dfs(edge.to);
      }
    }
    visitState.set(uid, 2);
  }

  const roots = units.filter((u) => (inDegree.get(u.id) ?? 0) === 0);
  for (const r of roots) {
    if (visitState.get(r.id) === 0) dfs(r.id);
  }
  for (const u of units) {
    if (visitState.get(u.id) === 0) dfs(u.id);
  }

  const dagEdges = validEdges.filter((e) => !backEdges.has(e));

  // 2. Longest-path rank assignment on DAG
  const rank = new Map<string, number>();
  for (const u of units) rank.set(u.id, 0);

  for (let pass = 0; pass < units.length; pass++) {
    let changed = false;
    for (const e of dagEdges) {
      const ru = rank.get(e.from) ?? 0;
      const rv = rank.get(e.to) ?? 0;
      if (ru + 1 > rv) {
        rank.set(e.to, ru + 1);
        changed = true;
      }
    }
    if (!changed) break;
  }

  let maxRank = 0;
  for (const r of rank.values()) {
    if (r > maxRank) maxRank = r;
  }

  const layers: LayoutUnit[][] = Array.from({ length: maxRank + 1 }, () => []);
  for (const u of units) {
    layers[rank.get(u.id) ?? 0].push(u);
  }

  // 3. Barycenter sweeps to minimize edge crossings within layers
  const neighborsPrev = new Map<string, string[]>();
  const neighborsNext = new Map<string, string[]>();
  for (const u of units) {
    neighborsPrev.set(u.id, []);
    neighborsNext.set(u.id, []);
  }
  for (const e of dagEdges) {
    const ru = rank.get(e.from) ?? 0;
    const rv = rank.get(e.to) ?? 0;
    if (ru < rv) {
      neighborsPrev.get(e.to)!.push(e.from);
      neighborsNext.get(e.from)!.push(e.to);
    }
  }

  const posIndex = new Map<string, number>();
  function syncLayerPositions(): void {
    for (const layer of layers) {
      layer.forEach((u, idx) => posIndex.set(u.id, idx));
    }
  }
  syncLayerPositions();

  for (let sweep = 0; sweep < 3; sweep++) {
    for (let l = 1; l <= maxRank; l++) {
      layers[l].sort((a, b) => {
        const pa = neighborsPrev.get(a.id)!;
        const pb = neighborsPrev.get(b.id)!;
        const ba =
          pa.length > 0
            ? pa.reduce((s, id) => s + (posIndex.get(id) ?? 0), 0) / pa.length
            : posIndex.get(a.id) ?? a.order;
        const bb =
          pb.length > 0
            ? pb.reduce((s, id) => s + (posIndex.get(id) ?? 0), 0) / pb.length
            : posIndex.get(b.id) ?? b.order;
        return ba !== bb ? ba - bb : a.order - b.order;
      });
      syncLayerPositions();
    }
    for (let l = maxRank - 1; l >= 0; l--) {
      layers[l].sort((a, b) => {
        const na = neighborsNext.get(a.id)!;
        const nb = neighborsNext.get(b.id)!;
        const ba =
          na.length > 0
            ? na.reduce((s, id) => s + (posIndex.get(id) ?? 0), 0) / na.length
            : posIndex.get(a.id) ?? a.order;
        const bb =
          nb.length > 0
            ? nb.reduce((s, id) => s + (posIndex.get(id) ?? 0), 0) / nb.length
            : posIndex.get(b.id) ?? b.order;
        return ba !== bb ? ba - bb : a.order - b.order;
      });
      syncLayerPositions();
    }
  }

  if (isReversed) {
    layers.reverse();
  }

  const orderedLayerIdx = new Map<string, number>();
  layers.forEach((layer, idx) => {
    for (const u of layer) orderedLayerIdx.set(u.id, idx);
  });

  // 4. Adaptive primary & secondary coordinates
  const siblingGap = isHorizontal ? 20 : 24;
  const layerPrimarySpan = layers.map((layer) =>
    Math.max(...layer.map((u) => (isHorizontal ? u.w : u.h)), 40),
  );
  const layerSecondarySpan = layers.map(
    (layer) =>
      layer.reduce((acc, u) => acc + (isHorizontal ? u.h : u.w), 0) +
      Math.max(0, layer.length - 1) * siblingGap,
  );
  const maxSecondarySpan = Math.max(...layerSecondarySpan, 40);

  const gapAfterLayer: number[] = [];
  for (let l = 0; l < layers.length - 1; l++) {
    let maxLabelW = 0;
    for (const e of validEdges) {
      const la = orderedLayerIdx.get(e.from) ?? 0;
      const lb = orderedLayerIdx.get(e.to) ?? 0;
      if ((la === l && lb === l + 1) || (lb === l && la === l + 1)) {
        if (e.labelWidth > maxLabelW) maxLabelW = e.labelWidth;
      }
    }
    if (isHorizontal) {
      gapAfterLayer.push(
        maxLabelW > 0 ? clamp(Math.round(maxLabelW + 38), 76, 210) : 64,
      );
    } else {
      gapAfterLayer.push(maxLabelW > 0 ? 74 : 52);
    }
  }

  let curPrimary = 0;
  for (let l = 0; l < layers.length; l++) {
    const layer = layers[l];
    const pSpan = layerPrimarySpan[l];
    const sSpan = layerSecondarySpan[l];
    let curSecondary = (maxSecondarySpan - sSpan) / 2;

    for (const u of layer) {
      if (isHorizontal) {
        positions.set(u.id, {
          x: Math.round(curPrimary + (pSpan - u.w) / 2),
          y: Math.round(curSecondary),
          w: u.w,
          h: u.h,
        });
        curSecondary += u.h + siblingGap;
      } else {
        positions.set(u.id, {
          x: Math.round(curSecondary),
          y: Math.round(curPrimary + (pSpan - u.h) / 2),
          w: u.w,
          h: u.h,
        });
        curSecondary += u.w + siblingGap;
      }
    }

    curPrimary += pSpan + (l < layers.length - 1 ? gapAfterLayer[l] : 0);
  }

  return {
    positions,
    layerIndex: orderedLayerIdx,
    layerCount: layers.length,
    width: Math.round(isHorizontal ? curPrimary : maxSecondarySpan),
    height: Math.round(isHorizontal ? maxSecondarySpan : curPrimary),
  };
}

export interface FlowchartNodeRender extends PlacedRect {
  id: string;
  shape: MermaidNodeShape;
  lines: string[];
}

export interface FlowchartSubgraphRender extends PlacedRect {
  id: string;
  title: string;
}

export interface FlowchartEdgeRender {
  key: string;
  path: string;
  lineStyle: MermaidEdgeLineStyle;
  arrowStart: boolean;
  arrowEnd: boolean;
  label?: string;
  labelX: number;
  labelY: number;
  labelW: number;
  labelH: number;
}

export interface FlowchartLayoutResult {
  viewBox: string;
  width: number;
  height: number;
  subgraphs: FlowchartSubgraphRender[];
  nodes: FlowchartNodeRender[];
  edges: FlowchartEdgeRender[];
}

function measureFlowNodeBox(node: MermaidFlowNode): {
  w: number;
  h: number;
  lines: string[];
} {
  const lines = wrapVisualLines(node.label, 36, 3);
  const fontSize = 12.5;
  const lineH = 17.5;
  const maxLineW = Math.max(...lines.map((l) => measureVisualTextWidth(l, fontSize)), 24);
  const textH = lines.length * lineH;

  switch (node.shape) {
    case "diamond":
      return {
        w: clamp(Math.round((maxLineW + 24) * 1.42), 98, 324),
        h: clamp(Math.round((textH + 16) * 1.5), 58, 136),
        lines,
      };
    case "cylinder":
      return {
        w: clamp(Math.round(maxLineW + 30), 86, 304),
        h: Math.round(textH + 30),
        lines,
      };
    case "stadium":
      return {
        w: clamp(Math.round(maxLineW + 34), 84, 304),
        h: Math.round(textH + 20),
        lines,
      };
    case "round":
    case "rect":
    default:
      return {
        w: clamp(Math.round(maxLineW + 28), 80, 304),
        h: Math.round(textH + 20),
        lines,
      };
  }
}

export function buildFlowchartLayout(diagram: ParsedFlowchartDiagram): FlowchartLayoutResult {
  const nodeMeasured = new Map<
    string,
    { node: MermaidFlowNode; w: number; h: number; lines: string[]; order: number }
  >();
  diagram.nodes.forEach((node, idx) => {
    const m = measureFlowNodeBox(node);
    nodeMeasured.set(node.id, { node, ...m, order: idx });
  });

  // 1. Lay out each subgraph internally first so subgraph containers stay cohesive & overlap-free
  const subgraphLocalLayouts = new Map<
    string,
    {
      title: string;
      w: number;
      h: number;
      childOffsets: Map<string, PlacedRect>;
      childLayerIndex: Map<string, number>;
      childLayerCount: number;
      order: number;
    }
  >();

  diagram.subgraphs.forEach((sg, sgIdx) => {
    const childIds = new Set(sg.nodeIds.filter((id) => nodeMeasured.has(id)));
    if (childIds.size === 0) return;

    const childUnits: LayoutUnit[] = Array.from(childIds).map((id) => {
      const m = nodeMeasured.get(id)!;
      return { id, w: m.w, h: m.h, order: m.order };
    });

    const internalEdges: UnitEdge[] = diagram.edges
      .filter((e) => childIds.has(e.from) && childIds.has(e.to))
      .map((e) => ({
        from: e.from,
        to: e.to,
        labelWidth: e.label ? measureVisualTextWidth(e.label, 11.5) + 18 : 0,
      }));

    const local = layoutLayeredUnits(childUnits, internalEdges, diagram.direction, true);
    const padX = 18;
    const padTop = 38;
    const padBottom = 16;
    const titleText = wrapVisualLines([sg.title], 54, 1)[0];
    const minTitleW = Math.round(measureVisualTextWidth(titleText, 12) + 38);
    const innerW = Math.max(local.width, minTitleW - padX * 2);
    const shiftX = (innerW - local.width) / 2;

    const childOffsets = new Map<string, PlacedRect>();
    for (const [cid, rect] of local.positions) {
      childOffsets.set(cid, {
        x: Math.round(padX + shiftX + rect.x),
        y: Math.round(padTop + rect.y),
        w: rect.w,
        h: rect.h,
      });
    }

    subgraphLocalLayouts.set(sg.id, {
      title: titleText,
      w: Math.round(innerW + padX * 2),
      h: Math.round(local.height + padTop + padBottom),
      childOffsets,
      childLayerIndex: local.layerIndex,
      childLayerCount: local.layerCount,
      order: sgIdx,
    });
  });

  // 2. Top-level units (each subgraph super-node + standalone nodes, strictly deduplicated by ID)
  const topUnits: LayoutUnit[] = [];
  const seenTopUnitIds = new Set<string>();
  let topOrder = 0;

  for (const sg of diagram.subgraphs) {
    const sgLocal = subgraphLocalLayouts.get(sg.id);
    if (sgLocal && !seenTopUnitIds.has(sg.id)) {
      seenTopUnitIds.add(sg.id);
      topUnits.push({ id: sg.id, w: sgLocal.w, h: sgLocal.h, order: topOrder++ });
    }
  }
  for (const node of diagram.nodes) {
    if (seenTopUnitIds.has(node.id)) continue;
    if (!node.subgraphId || !subgraphLocalLayouts.has(node.subgraphId)) {
      const m = nodeMeasured.get(node.id)!;
      seenTopUnitIds.add(node.id);
      topUnits.push({ id: node.id, w: m.w, h: m.h, order: topOrder++ });
    }
  }

  function resolveTopUnitId(endpointId: string): string | null {
    if (subgraphLocalLayouts.has(endpointId)) return endpointId;
    const m = nodeMeasured.get(endpointId);
    if (!m) return null;
    if (m.node.subgraphId && subgraphLocalLayouts.has(m.node.subgraphId)) {
      return m.node.subgraphId;
    }
    return endpointId;
  }

  const topEdges: UnitEdge[] = [];
  for (const e of diagram.edges) {
    const uFrom = resolveTopUnitId(e.from);
    const uTo = resolveTopUnitId(e.to);
    if (uFrom && uTo && uFrom !== uTo) {
      topEdges.push({
        from: uFrom,
        to: uTo,
        labelWidth: e.label ? measureVisualTextWidth(e.label, 11.5) + 18 : 0,
      });
    }
  }

  const topLayout = layoutLayeredUnits(topUnits, topEdges, diagram.direction, false);

  // 3. Materialize absolute node & subgraph boxes
  const subgraphBoxes = new Map<string, FlowchartSubgraphRender>();
  const nodeBoxes = new Map<string, FlowchartNodeRender>();

  for (const [sgId, sgLocal] of subgraphLocalLayouts) {
    const pos = topLayout.positions.get(sgId);
    if (!pos) continue;
    subgraphBoxes.set(sgId, {
      id: sgId,
      title: sgLocal.title,
      x: pos.x,
      y: pos.y,
      w: pos.w,
      h: pos.h,
    });
    for (const [cid, offset] of sgLocal.childOffsets) {
      const m = nodeMeasured.get(cid)!;
      nodeBoxes.set(cid, {
        id: cid,
        shape: m.node.shape,
        lines: m.lines,
        x: pos.x + offset.x,
        y: pos.y + offset.y,
        w: offset.w,
        h: offset.h,
      });
    }
  }

  for (const node of diagram.nodes) {
    if (nodeBoxes.has(node.id)) continue;
    const pos = topLayout.positions.get(node.id);
    const m = nodeMeasured.get(node.id)!;
    if (!pos) continue;
    nodeBoxes.set(node.id, {
      id: node.id,
      shape: node.shape,
      lines: m.lines,
      x: pos.x,
      y: pos.y,
      w: pos.w,
      h: pos.h,
    });
  }

  // Compute unified flow-axis effective rank for multi-rank skip-edge detection
  const effectiveRank = new Map<string, number>();
  const topLayerSubRankSpan = Array.from({ length: Math.max(1, topLayout.layerCount) }, () => 1);
  for (const [sgId, sgLocal] of subgraphLocalLayouts) {
    const tl = topLayout.layerIndex.get(sgId);
    if (tl !== undefined && sgLocal.childLayerCount > topLayerSubRankSpan[tl]) {
      topLayerSubRankSpan[tl] = sgLocal.childLayerCount;
    }
  }
  const topLayerRankOffset: number[] = [];
  let accRank = 0;
  for (let l = 0; l < topLayerSubRankSpan.length; l++) {
    topLayerRankOffset.push(accRank);
    accRank += topLayerSubRankSpan[l];
  }
  for (const u of topUnits) {
    const tl = topLayout.layerIndex.get(u.id) ?? 0;
    const base = topLayerRankOffset[tl] ?? 0;
    effectiveRank.set(u.id, base);
    const sgLocal = subgraphLocalLayouts.get(u.id);
    if (sgLocal) {
      for (const cid of sgLocal.childOffsets.keys()) {
        effectiveRank.set(cid, base + (sgLocal.childLayerIndex.get(cid) ?? 0));
      }
    }
  }

  const nodeParentSubgraph = new Map<string, string>();
  for (const node of diagram.nodes) {
    if (node.subgraphId && subgraphBoxes.has(node.subgraphId)) {
      nodeParentSubgraph.set(node.id, node.subgraphId);
    }
  }

  // Track dynamic bounds across boxes, Bezier curves, and edge label pills
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  function includePoint(px: number, py: number, pad = 0): void {
    if (px - pad < minX) minX = px - pad;
    if (py - pad < minY) minY = py - pad;
    if (px + pad > maxX) maxX = px + pad;
    if (py + pad > maxY) maxY = py + pad;
  }

  for (const b of subgraphBoxes.values()) {
    includePoint(b.x, b.y);
    includePoint(b.x + b.w, b.y + b.h);
  }
  for (const b of nodeBoxes.values()) {
    includePoint(b.x, b.y);
    includePoint(b.x + b.w, b.y + b.h);
  }
  if (!Number.isFinite(minX) || !Number.isFinite(minY)) {
    minX = 0;
    minY = 0;
    maxX = Math.max(topLayout.width, 100);
    maxY = Math.max(topLayout.height, 60);
  }

  // 4. Route cubic Bezier edges with multi-rank skip-edge obstacle avoidance
  const isHorizontal = diagram.direction === "LR" || diagram.direction === "RL";
  const isReversed = diagram.direction === "BT" || diagram.direction === "RL";
  const pairCounts = new Map<string, number>();

  // Pre-detect primary-axis spans of back-edges so forward skip-edges bow on the opposite side
  const backEdgePrimarySpans: Array<{ minP: number; maxP: number }> = [];
  for (const edge of diagram.edges) {
    if (edge.from === edge.to) continue;
    const src = nodeBoxes.get(edge.from) ?? subgraphBoxes.get(edge.from);
    const dst = nodeBoxes.get(edge.to) ?? subgraphBoxes.get(edge.to);
    if (!src || !dst) continue;
    const srcCx = src.x + src.w / 2;
    const srcCy = src.y + src.h / 2;
    const dstCx = dst.x + dst.w / 2;
    const dstCy = dst.y + dst.h / 2;
    if (isHorizontal) {
      const goingForward = isReversed ? dstCx <= srcCx - 12 : dstCx >= srcCx + 12;
      if (!goingForward && Math.abs(dstCx - srcCx) >= 24) {
        backEdgePrimarySpans.push({
          minP: Math.min(srcCx, dstCx),
          maxP: Math.max(srcCx, dstCx),
        });
      }
    } else {
      const goingForward = isReversed ? dstCy <= srcCy - 12 : dstCy >= srcCy + 12;
      if (!goingForward && Math.abs(dstCy - srcCy) >= 24) {
        backEdgePrimarySpans.push({
          minP: Math.min(srcCy, dstCy),
          maxP: Math.max(srcCy, dstCy),
        });
      }
    }
  }

  const placedSkipArcs: Array<{ minP: number; maxP: number; side: "neg" | "pos" }> = [];

  interface RawCubicEdge {
    key: string;
    x0: number;
    y0: number;
    cx1: number;
    cy1: number;
    cx2: number;
    cy2: number;
    x3: number;
    y3: number;
    lineStyle: MermaidEdgeLineStyle;
    arrowStart: boolean;
    arrowEnd: boolean;
    label?: string;
    labelX: number;
    labelY: number;
    labelW: number;
    labelH: number;
  }

  const rawCubicEdges: RawCubicEdge[] = [];

  diagram.edges.forEach((edge: MermaidFlowEdge, idx: number) => {
    const src = nodeBoxes.get(edge.from) ?? subgraphBoxes.get(edge.from);
    const dst = nodeBoxes.get(edge.to) ?? subgraphBoxes.get(edge.to);
    if (!src || !dst) return;

    const cleanLabel = edge.label ? wrapVisualLines([edge.label], 40, 1)[0] : undefined;
    const labelW = cleanLabel ? Math.round(measureVisualTextWidth(cleanLabel, 11) + 16) : 0;
    const labelH = cleanLabel ? 20 : 0;

    const pairKey = [edge.from, edge.to].sort().join("::");
    const seenIdx = pairCounts.get(pairKey) ?? 0;
    pairCounts.set(pairKey, seenIdx + 1);
    const parallelShift =
      seenIdx === 0 ? 0 : (seenIdx % 2 === 1 ? 1 : -1) * 16 * Math.ceil(seenIdx / 2);

    const srcCx = src.x + src.w / 2;
    const srcCy = src.y + src.h / 2;
    const dstCx = dst.x + dst.w / 2;
    const dstCy = dst.y + dst.h / 2;

    const fromRank = effectiveRank.get(edge.from);
    const toRank = effectiveRank.get(edge.to);
    const rankSpan =
      fromRank !== undefined && toRank !== undefined ? Math.abs(toRank - fromRank) : 0;

    const fromParentSg = nodeParentSubgraph.get(edge.from);
    const toParentSg = nodeParentSubgraph.get(edge.to);
    const eligibleObstacles: Array<PlacedRect & { id: string }> = [];
    for (const n of nodeBoxes.values()) {
      if (n.id === edge.from || n.id === edge.to) continue;
      const pSg = nodeParentSubgraph.get(n.id);
      if (pSg && (pSg === edge.from || pSg === edge.to)) continue;
      eligibleObstacles.push(n);
    }
    for (const sg of subgraphBoxes.values()) {
      if (
        sg.id === edge.from ||
        sg.id === edge.to ||
        sg.id === fromParentSg ||
        sg.id === toParentSg
      ) {
        continue;
      }
      eligibleObstacles.push(sg);
    }

    let x0 = srcCx;
    let y0 = srcCy;
    let cx1 = srcCx;
    let cy1 = srcCy;
    let cx2 = dstCx;
    let cy2 = dstCy;
    let x3 = dstCx;
    let y3 = dstCy;

    if (edge.from === edge.to) {
      x0 = src.x + src.w;
      y0 = srcCy - 8;
      x3 = src.x + src.w;
      y3 = srcCy + 8;
      const loopSpan = Math.max(46, cleanLabel ? Math.ceil((labelW / 2 + 12) / 0.75) : 46);
      const loopX = x0 + loopSpan;
      const loopTopY = src.y - 22;
      cx1 = loopX;
      cy1 = loopTopY;
      cx2 = loopX;
      cy2 = y3 + 18;
    } else if (isHorizontal) {
      const goingForward = isReversed ? dstCx <= srcCx - 12 : dstCx >= srcCx + 12;
      if (goingForward) {
        const rawX0 = isReversed ? src.x : src.x + src.w;
        const rawY0 = srcCy + parallelShift * 0.4;
        const rawX3 = isReversed ? dst.x + dst.w : dst.x;
        const rawY3 = dstCy + parallelShift * 0.4;
        const corridorMinX = Math.min(rawX0, rawX3);
        const corridorMaxX = Math.max(rawX0, rawX3);

        const corridorObstacles = eligibleObstacles.filter((obs) => {
          const obsRank = effectiveRank.get(obs.id);
          if (
            fromRank !== undefined &&
            toRank !== undefined &&
            obsRank !== undefined &&
            (obsRank === fromRank || obsRank === toRank)
          ) {
            return false;
          }
          const ocx = obs.x + obs.w / 2;
          return ocx > corridorMinX + 4 && ocx < corridorMaxX - 4;
        });

        const blockingObstacles = corridorObstacles.filter(
          (obs) => segmentToRectDistance(rawX0, rawY0, rawX3, rawY3, obs) <= 28,
        );

        if ((rankSpan > 1 || corridorObstacles.length > 0) && blockingObstacles.length > 0) {
          const baseClearance = Math.max(28, cleanLabel ? Math.ceil(labelH / 2) + 18 : 28);
          const rawMidY = (rawY0 + rawY3) / 2;

          let minTop = Math.min(...blockingObstacles.map((o) => o.y));
          for (let pass = 0; pass < corridorObstacles.length; pass++) {
            let expanded = false;
            for (const obs of corridorObstacles) {
              if (
                obs.y < minTop &&
                obs.y + obs.h >= minTop - baseClearance - 10 &&
                obs.y <= Math.max(rawY0, rawY3)
              ) {
                minTop = obs.y;
                expanded = true;
              }
            }
            if (!expanded) break;
          }

          let maxBottom = Math.max(...blockingObstacles.map((o) => o.y + o.h));
          for (let pass = 0; pass < corridorObstacles.length; pass++) {
            let expanded = false;
            for (const obs of corridorObstacles) {
              if (
                obs.y + obs.h > maxBottom &&
                obs.y <= maxBottom + baseClearance + 10 &&
                obs.y + obs.h >= Math.min(rawY0, rawY3)
              ) {
                maxBottom = obs.y + obs.h;
                expanded = true;
              }
            }
            if (!expanded) break;
          }

          const hasBackEdgeOverlap = backEdgePrimarySpans.some(
            (b) => b.maxP > corridorMinX && b.minP < corridorMaxX,
          );
          const side: "neg" | "pos" =
            !hasBackEdgeOverlap && rawMidY - minTop > maxBottom - rawMidY + 48
              ? "pos"
              : "neg";

          const staggerIdx = placedSkipArcs.filter(
            (a) => a.side === side && a.maxP > corridorMinX + 8 && a.minP < corridorMaxX - 8,
          ).length;
          placedSkipArcs.push({ minP: corridorMinX, maxP: corridorMaxX, side });

          const apexClearance = baseClearance + staggerIdx * 24;
          x0 = rawX0;
          x3 = rawX3;
          const dx = Math.sign(x3 - x0) * Math.min(36, Math.abs(x3 - x0) * 0.12);
          cx1 = x0 + dx;
          cx2 = x3 - dx;

          if (side === "neg") {
            y0 = Math.max(src.y + 6, srcCy - Math.min(8, src.h * 0.22));
            y3 = Math.max(dst.y + 6, dstCy - Math.min(8, dst.h * 0.22));
            const midY = (y0 + y3) / 2;
            const targetApexY = minTop - apexClearance;
            let bowY = Math.min(
              minTop - 44 - staggerIdx * 24,
              (targetApexY - 0.25 * midY) / 0.75,
            );
            for (let push = 0; push < 8; push++) {
              let collides = false;
              for (let s = 1; s <= 15 && !collides; s++) {
                const pt = evalCubicBezier(x0, y0, cx1, bowY, cx2, bowY, x3, y3, s / 16);
                for (const obs of corridorObstacles) {
                  if (
                    pt.x >= obs.x - 10 &&
                    pt.x <= obs.x + obs.w + 10 &&
                    pt.y >= obs.y - 12 &&
                    pt.y <= obs.y + obs.h + 12
                  ) {
                    collides = true;
                    break;
                  }
                }
              }
              if (!collides) break;
              bowY -= 30;
            }
            cy1 = bowY;
            cy2 = bowY;
          } else {
            y0 = Math.min(src.y + src.h - 6, srcCy + Math.min(8, src.h * 0.22));
            y3 = Math.min(dst.y + dst.h - 6, dstCy + Math.min(8, dst.h * 0.22));
            const midY = (y0 + y3) / 2;
            const targetApexY = maxBottom + apexClearance;
            let bowY = Math.max(
              maxBottom + 44 + staggerIdx * 24,
              (targetApexY - 0.25 * midY) / 0.75,
            );
            for (let push = 0; push < 8; push++) {
              let collides = false;
              for (let s = 1; s <= 15 && !collides; s++) {
                const pt = evalCubicBezier(x0, y0, cx1, bowY, cx2, bowY, x3, y3, s / 16);
                for (const obs of corridorObstacles) {
                  if (
                    pt.x >= obs.x - 10 &&
                    pt.x <= obs.x + obs.w + 10 &&
                    pt.y >= obs.y - 12 &&
                    pt.y <= obs.y + obs.h + 12
                  ) {
                    collides = true;
                    break;
                  }
                }
              }
              if (!collides) break;
              bowY += 30;
            }
            cy1 = bowY;
            cy2 = bowY;
          }
        } else {
          x0 = rawX0;
          y0 = rawY0;
          x3 = rawX3;
          y3 = rawY3;
          const dx = (x3 - x0) * 0.48;
          cx1 = x0 + dx;
          cy1 = y0 + parallelShift;
          cx2 = x3 - dx;
          cy2 = y3 + parallelShift;
        }
      } else if (Math.abs(dstCx - srcCx) < 24) {
        const down = dstCy >= srcCy;
        x0 = srcCx + parallelShift;
        y0 = down ? src.y + src.h : src.y;
        x3 = dstCx + parallelShift;
        y3 = down ? dst.y : dst.y + dst.h;
        const sideOffset = cleanLabel ? Math.max(24, Math.ceil((labelW / 2 + 12) / 0.75)) : 22;
        cx1 = x0 + sideOffset;
        cy1 = (y0 + y3) / 2;
        cx2 = x3 + sideOffset;
        cy2 = (y0 + y3) / 2;
      } else {
        x0 = srcCx;
        y0 = src.y + src.h;
        x3 = dstCx;
        y3 = dst.y + dst.h;
        const spanMinX = Math.min(x0, x3);
        const spanMaxX = Math.max(x0, x3);
        let maxBottom = Math.max(y0, y3);
        for (const obs of eligibleObstacles) {
          if (obs.x + obs.w > spanMinX + 4 && obs.x < spanMaxX - 4) {
            if (obs.y + obs.h > maxBottom) maxBottom = obs.y + obs.h;
          }
        }
        const midY = (y0 + y3) / 2;
        const apexClearance =
          Math.max(26, cleanLabel ? Math.ceil(labelH / 2) + 16 : 26) + Math.abs(parallelShift);
        const targetApexY = maxBottom + apexClearance;
        const bowY = Math.max(
          maxBottom + 44 + Math.abs(parallelShift),
          (targetApexY - 0.25 * midY) / 0.75,
        );
        cx1 = x0;
        cy1 = bowY;
        cx2 = x3;
        cy2 = bowY;
      }
    } else {
      const goingForward = isReversed ? dstCy <= srcCy - 12 : dstCy >= srcCy + 12;
      if (goingForward) {
        const rawX0 = srcCx + parallelShift * 0.4;
        const rawY0 = isReversed ? src.y : src.y + src.h;
        const rawX3 = dstCx + parallelShift * 0.4;
        const rawY3 = isReversed ? dst.y + dst.h : dst.y;
        const corridorMinY = Math.min(rawY0, rawY3);
        const corridorMaxY = Math.max(rawY0, rawY3);

        const corridorObstacles = eligibleObstacles.filter((obs) => {
          const obsRank = effectiveRank.get(obs.id);
          if (
            fromRank !== undefined &&
            toRank !== undefined &&
            obsRank !== undefined &&
            (obsRank === fromRank || obsRank === toRank)
          ) {
            return false;
          }
          const ocy = obs.y + obs.h / 2;
          return ocy > corridorMinY + 4 && ocy < corridorMaxY - 4;
        });

        const blockingObstacles = corridorObstacles.filter(
          (obs) => segmentToRectDistance(rawX0, rawY0, rawX3, rawY3, obs) <= 28,
        );

        if ((rankSpan > 1 || corridorObstacles.length > 0) && blockingObstacles.length > 0) {
          const baseClearance = Math.max(30, cleanLabel ? Math.ceil(labelW / 2) + 14 : 30);
          const rawMidX = (rawX0 + rawX3) / 2;

          let minLeft = Math.min(...blockingObstacles.map((o) => o.x));
          for (let pass = 0; pass < corridorObstacles.length; pass++) {
            let expanded = false;
            for (const obs of corridorObstacles) {
              if (
                obs.x < minLeft &&
                obs.x + obs.w >= minLeft - baseClearance - 10 &&
                obs.x <= Math.max(rawX0, rawX3)
              ) {
                minLeft = obs.x;
                expanded = true;
              }
            }
            if (!expanded) break;
          }

          let maxRight = Math.max(...blockingObstacles.map((o) => o.x + o.w));
          for (let pass = 0; pass < corridorObstacles.length; pass++) {
            let expanded = false;
            for (const obs of corridorObstacles) {
              if (
                obs.x + obs.w > maxRight &&
                obs.x <= maxRight + baseClearance + 10 &&
                obs.x + obs.w >= Math.min(rawX0, rawX3)
              ) {
                maxRight = obs.x + obs.w;
                expanded = true;
              }
            }
            if (!expanded) break;
          }

          const hasBackEdgeOverlap = backEdgePrimarySpans.some(
            (b) => b.maxP > corridorMinY && b.minP < corridorMaxY,
          );
          const side: "neg" | "pos" =
            !hasBackEdgeOverlap && rawMidX - minLeft > maxRight - rawMidX + 60
              ? "pos"
              : "neg";

          const staggerIdx = placedSkipArcs.filter(
            (a) => a.side === side && a.maxP > corridorMinY + 8 && a.minP < corridorMaxY - 8,
          ).length;
          placedSkipArcs.push({ minP: corridorMinY, maxP: corridorMaxY, side });

          const apexClearance = baseClearance + staggerIdx * 26;
          y0 = rawY0;
          y3 = rawY3;
          const dy = Math.sign(y3 - y0) * Math.min(36, Math.abs(y3 - y0) * 0.12);
          cy1 = y0 + dy;
          cy2 = y3 - dy;

          if (side === "neg") {
            x0 = Math.max(src.x + 8, srcCx - Math.min(10, src.w * 0.2));
            x3 = Math.max(dst.x + 8, dstCx - Math.min(10, dst.w * 0.2));
            const midX = (x0 + x3) / 2;
            const targetApexX = minLeft - apexClearance;
            let bowX = Math.min(
              minLeft - 48 - staggerIdx * 26,
              (targetApexX - 0.25 * midX) / 0.75,
            );
            for (let push = 0; push < 8; push++) {
              let collides = false;
              for (let s = 1; s <= 15 && !collides; s++) {
                const pt = evalCubicBezier(x0, y0, bowX, cy1, bowX, cy2, x3, y3, s / 16);
                for (const obs of corridorObstacles) {
                  if (
                    pt.x >= obs.x - 12 &&
                    pt.x <= obs.x + obs.w + 12 &&
                    pt.y >= obs.y - 10 &&
                    pt.y <= obs.y + obs.h + 10
                  ) {
                    collides = true;
                    break;
                  }
                }
              }
              if (!collides) break;
              bowX -= 30;
            }
            cx1 = bowX;
            cx2 = bowX;
          } else {
            x0 = Math.min(src.x + src.w - 8, srcCx + Math.min(10, src.w * 0.2));
            x3 = Math.min(dst.x + dst.w - 8, dstCx + Math.min(10, dst.w * 0.2));
            const midX = (x0 + x3) / 2;
            const targetApexX = maxRight + apexClearance;
            let bowX = Math.max(
              maxRight + 48 + staggerIdx * 26,
              (targetApexX - 0.25 * midX) / 0.75,
            );
            for (let push = 0; push < 8; push++) {
              let collides = false;
              for (let s = 1; s <= 15 && !collides; s++) {
                const pt = evalCubicBezier(x0, y0, bowX, cy1, bowX, cy2, x3, y3, s / 16);
                for (const obs of corridorObstacles) {
                  if (
                    pt.x >= obs.x - 12 &&
                    pt.x <= obs.x + obs.w + 12 &&
                    pt.y >= obs.y - 10 &&
                    pt.y <= obs.y + obs.h + 10
                  ) {
                    collides = true;
                    break;
                  }
                }
              }
              if (!collides) break;
              bowX += 30;
            }
            cx1 = bowX;
            cx2 = bowX;
          }
        } else {
          x0 = rawX0;
          y0 = rawY0;
          x3 = rawX3;
          y3 = rawY3;
          const dy = (y3 - y0) * 0.48;
          cx1 = x0 + parallelShift;
          cy1 = y0 + dy;
          cx2 = x3 + parallelShift;
          cy2 = y3 - dy;
        }
      } else if (Math.abs(dstCy - srcCy) < 24) {
        const right = dstCx >= srcCx;
        x0 = right ? src.x + src.w : src.x;
        y0 = srcCy + parallelShift;
        x3 = right ? dst.x : dst.x + dst.w;
        y3 = dstCy + parallelShift;
        cx1 = (x0 + x3) / 2;
        cy1 = y0 - 22;
        cx2 = (x0 + x3) / 2;
        cy2 = y3 - 22;
      } else {
        x0 = src.x + src.w;
        y0 = srcCy;
        x3 = dst.x + dst.w;
        y3 = dstCy;
        const spanMinY = Math.min(y0, y3);
        const spanMaxY = Math.max(y0, y3);
        let maxRight = Math.max(x0, x3);
        for (const obs of eligibleObstacles) {
          if (obs.y + obs.h > spanMinY + 4 && obs.y < spanMaxY - 4) {
            if (obs.x + obs.w > maxRight) maxRight = obs.x + obs.w;
          }
        }
        const midX = (x0 + x3) / 2;
        const apexClearance =
          Math.max(30, cleanLabel ? Math.ceil(labelW / 2) + 14 : 30) + Math.abs(parallelShift);
        const targetApexX = maxRight + apexClearance;
        const bowX = Math.max(
          maxRight + 48 + Math.abs(parallelShift),
          (targetApexX - 0.25 * midX) / 0.75,
        );
        cx1 = bowX;
        cy1 = y0;
        cx2 = bowX;
        cy2 = y3;
      }
    }

    // Exact cubic Bezier t = 0.5 midpoint: 0.125 * (p0 + p3) + 0.375 * (c1 + c2)
    const apex = evalCubicBezier(x0, y0, cx1, cy1, cx2, cy2, x3, y3, 0.5);
    const labelX = apex.x;
    const labelY = apex.y;

    for (const sampleT of [0, 0.25, 0.5, 0.75, 1]) {
      const pt = evalCubicBezier(x0, y0, cx1, cy1, cx2, cy2, x3, y3, sampleT);
      includePoint(pt.x, pt.y, 4);
    }

    if (cleanLabel) {
      includePoint(labelX - labelW / 2, labelY - labelH / 2, 6);
      includePoint(labelX + labelW / 2, labelY + labelH / 2, 6);
    }

    rawCubicEdges.push({
      key: `edge_${idx}_${edge.from}_${edge.to}`,
      x0,
      y0,
      cx1,
      cy1,
      cx2,
      cy2,
      x3,
      y3,
      lineStyle: edge.lineStyle,
      arrowStart: edge.arrowStart,
      arrowEnd: edge.arrowEnd,
      label: cleanLabel,
      labelX,
      labelY,
      labelW,
      labelH,
    });
  });

  // 5. Normalize all coordinates into [0..vw] × [0..vh] so arched skip-edges & back-edges are never clipped
  const pad = 24;
  const shiftX = pad - Math.floor(minX);
  const shiftY = pad - Math.floor(minY);
  const vw = Math.max(100, Math.ceil(maxX - Math.floor(minX) + pad * 2));
  const vh = Math.max(60, Math.ceil(maxY - Math.floor(minY) + pad * 2));

  const shiftedSubgraphs: FlowchartSubgraphRender[] = Array.from(subgraphBoxes.values()).map(
    (sg) => ({
      ...sg,
      x: sg.x + shiftX,
      y: sg.y + shiftY,
    }),
  );

  const shiftedNodes: FlowchartNodeRender[] = Array.from(nodeBoxes.values()).map((node) => ({
    ...node,
    x: node.x + shiftX,
    y: node.y + shiftY,
  }));

  const fmt = (val: number) => Math.round(val * 10) / 10;
  const renderedEdges: FlowchartEdgeRender[] = rawCubicEdges.map((e) => ({
    key: e.key,
    path: `M ${fmt(e.x0 + shiftX)} ${fmt(e.y0 + shiftY)} C ${fmt(e.cx1 + shiftX)} ${fmt(e.cy1 + shiftY)}, ${fmt(e.cx2 + shiftX)} ${fmt(e.cy2 + shiftY)}, ${fmt(e.x3 + shiftX)} ${fmt(e.y3 + shiftY)}`,
    lineStyle: e.lineStyle,
    arrowStart: e.arrowStart,
    arrowEnd: e.arrowEnd,
    label: e.label,
    labelX: Math.round(e.labelX + shiftX),
    labelY: Math.round(e.labelY + shiftY),
    labelW: e.labelW,
    labelH: e.labelH,
  }));

  return {
    viewBox: `0 0 ${vw} ${vh}`,
    width: vw,
    height: vh,
    subgraphs: shiftedSubgraphs,
    nodes: shiftedNodes,
    edges: renderedEdges,
  };
}

// ============================================================================
// Sequence Diagram Layout Engine
// ============================================================================

export interface SequenceParticipantRender {
  id: string;
  lines: string[];
  actor: boolean;
  cx: number;
  w: number;
  h: number;
}

export interface SequenceMessageRender {
  kind: "message";
  key: string;
  fromX: number;
  toX: number;
  y: number;
  isSelf: boolean;
  lines: string[];
  labelW: number;
  lineStyle: "solid" | "dashed";
  arrowHead: "filled" | "line" | "cross" | "async";
  number?: number;
}

export interface SequenceNoteRender {
  kind: "note";
  key: string;
  x: number;
  y: number;
  w: number;
  h: number;
  lines: string[];
}

export interface SequenceLayoutResult {
  viewBox: string;
  width: number;
  height: number;
  headerY: number;
  headerH: number;
  lifelineTop: number;
  lifelineBottom: number;
  footerY: number;
  participants: SequenceParticipantRender[];
  rows: (SequenceMessageRender | SequenceNoteRender)[];
}

export function buildSequenceLayout(diagram: ParsedSequenceDiagram): SequenceLayoutResult {
  const partIndex = new Map<string, number>();
  const measuredParts = diagram.participants.map((p, idx) => {
    partIndex.set(p.id, idx);
    const lines = wrapVisualLines(p.label, 22, 2);
    const maxW = Math.max(...lines.map((l) => measureVisualTextWidth(l, 12.5)), 36);
    const actorExtra = p.actor ? 18 : 0;
    return {
      id: p.id,
      lines,
      actor: p.actor,
      w: clamp(Math.round(maxW + 28 + actorExtra), 102, 210),
      h: Math.round(lines.length * 17 + 20),
    };
  });

  const headerH = Math.max(...measuredParts.map((p) => p.h), 38);
  const gaps = Array.from({ length: Math.max(0, measuredParts.length - 1) }, (_, i) => {
    const halfSum = (measuredParts[i].w + measuredParts[i + 1].w) / 2;
    return Math.round(halfSum + 36);
  });

  for (const item of diagram.items) {
    if (item.kind !== "message") continue;
    const iFrom = partIndex.get(item.from);
    const iTo = partIndex.get(item.to);
    if (iFrom === undefined || iTo === undefined) continue;

    const wrapped = wrapVisualLines(item.text, 38, 3);
    const numExtra = item.number !== undefined ? 24 : 0;
    const msgW = Math.max(...wrapped.map((l) => measureVisualTextWidth(l, 11.5)), 0) + numExtra;

    if (iFrom === iTo) {
      if (iFrom < gaps.length) {
        gaps[iFrom] = Math.max(gaps[iFrom], Math.round(msgW + 84));
      }
    } else {
      const lo = Math.min(iFrom, iTo);
      const hi = Math.max(iFrom, iTo);
      const needed = Math.round(msgW + 46);
      const currentSpan = gaps.slice(lo, hi).reduce((a, b) => a + b, 0);
      if (currentSpan < needed) {
        const addPerGap = Math.ceil((needed - currentSpan) / (hi - lo));
        for (let g = lo; g < hi; g++) gaps[g] += addPerGap;
      }
    }
  }

  const centers: number[] = [];
  let accX = Math.round(measuredParts[0].w / 2);
  centers.push(accX);
  for (let i = 0; i < gaps.length; i++) {
    accX += gaps[i];
    centers.push(accX);
  }

  const headerY = 0;
  const lifelineTop = headerY + headerH;
  let curY = lifelineTop + 26;

  let minX = 0;
  let maxX =
    centers[centers.length - 1] + Math.round(measuredParts[measuredParts.length - 1].w / 2);

  const rows: (SequenceMessageRender | SequenceNoteRender)[] = [];

  diagram.items.forEach((item, idx) => {
    if (item.kind === "message") {
      const iFrom = partIndex.get(item.from) ?? 0;
      const iTo = partIndex.get(item.to) ?? 0;
      const fromX = centers[iFrom];
      const toX = centers[iTo];
      const isSelf = iFrom === iTo;
      const lines = item.text[0] ? wrapVisualLines(item.text, 38, 3) : [];
      const numExtra = item.number !== undefined ? 22 : 0;
      const labelW =
        lines.length > 0
          ? Math.round(
              Math.max(...lines.map((l) => measureVisualTextWidth(l, 11.5))) + numExtra + 14,
            )
          : numExtra;
      const textBlockH = lines.length * 16;

      if (isSelf) {
        const arrowY = curY + 8;
        const rightEdge = fromX + 54 + labelW;
        if (rightEdge > maxX) maxX = rightEdge;
        rows.push({
          kind: "message",
          key: `seq_msg_${idx}`,
          fromX,
          toX,
          y: arrowY,
          isSelf: true,
          lines,
          labelW,
          lineStyle: item.lineStyle,
          arrowHead: item.arrowHead,
          number: item.number,
        });
        curY += Math.max(46, textBlockH + 26);
      } else {
        const arrowY = curY + textBlockH + 8;
        rows.push({
          kind: "message",
          key: `seq_msg_${idx}`,
          fromX,
          toX,
          y: arrowY,
          isSelf: false,
          lines,
          labelW,
          lineStyle: item.lineStyle,
          arrowHead: item.arrowHead,
          number: item.number,
        });
        curY += textBlockH + 28;
      }
    } else {
      const lines = wrapVisualLines(item.text, 34, 3);
      const textW = Math.max(...lines.map((l) => measureVisualTextWidth(l, 11.5)), 48);
      const boxH = Math.round(lines.length * 16.5 + 16);
      const pIndices = item.participants
        .map((id) => partIndex.get(id))
        .filter((v): v is number => v !== undefined);
      const pMin = pIndices.length > 0 ? Math.min(...pIndices) : 0;
      const pMax = pIndices.length > 0 ? Math.max(...pIndices) : 0;

      let noteW = clamp(Math.round(textW + 26), 96, 300);
      let noteX = centers[pMin] - noteW / 2;

      if (item.placement === "left") {
        noteX = Math.round(centers[pMin] - noteW - 14);
      } else if (item.placement === "right") {
        noteX = Math.round(centers[pMax] + 14);
      } else if (pMin !== pMax) {
        const span = centers[pMax] - centers[pMin];
        noteW = Math.max(noteW, Math.round(span + 56));
        noteX = Math.round((centers[pMin] + centers[pMax]) / 2 - noteW / 2);
      } else {
        noteX = Math.round(centers[pMin] - noteW / 2);
      }

      if (noteX < minX) minX = noteX;
      if (noteX + noteW > maxX) maxX = noteX + noteW;

      rows.push({
        kind: "note",
        key: `seq_note_${idx}`,
        x: noteX,
        y: curY,
        w: noteW,
        h: boxH,
        lines,
      });
      curY += boxH + 18;
    }
  });

  const lifelineBottom = curY + 8;
  const footerY = lifelineBottom;
  const totalBottom = footerY + headerH;

  const participants: SequenceParticipantRender[] = measuredParts.map((p, idx) => ({
    ...p,
    h: headerH,
    cx: centers[idx],
  }));

  const pad = 22;
  const vx = Math.floor(minX - pad);
  const vy = Math.floor(-pad);
  const vw = Math.ceil(maxX - minX + pad * 2);
  const vh = Math.ceil(totalBottom + pad * 2);

  return {
    viewBox: `${vx} ${vy} ${vw} ${vh}`,
    width: vw,
    height: vh,
    headerY,
    headerH,
    lifelineTop,
    lifelineBottom,
    footerY,
    participants,
    rows,
  };
}

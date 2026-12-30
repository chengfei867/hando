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
): { positions: Map<string, PlacedRect>; width: number; height: number } {
  const positions = new Map<string, PlacedRect>();
  if (units.length === 0) {
    return { positions, width: 0, height: 0 };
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
    for (let rIdx = 0; rIdx < rows.length; rIdx++) {
      const row = rows[rIdx];
      const rw = rowWidths[rIdx];
      const rh = rowHeights[rIdx];
      let curX = (totalW - rw) / 2;
      for (const u of row) {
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

    return { positions, width: Math.round(totalW), height: Math.round(curY) };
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
      order: sgIdx,
    });
  });

  // 2. Top-level units (each subgraph super-node + standalone nodes)
  const topUnits: LayoutUnit[] = [];
  let topOrder = 0;

  for (const sg of diagram.subgraphs) {
    const sgLocal = subgraphLocalLayouts.get(sg.id);
    if (sgLocal) {
      topUnits.push({ id: sg.id, w: sgLocal.w, h: sgLocal.h, order: topOrder++ });
    }
  }
  for (const node of diagram.nodes) {
    if (!node.subgraphId || !subgraphLocalLayouts.has(node.subgraphId)) {
      const m = nodeMeasured.get(node.id)!;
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

  // Track dynamic bounds across boxes, curves, and edge label pills
  let minX = 0;
  let minY = 0;
  let maxX = Math.max(topLayout.width, 100);
  let maxY = Math.max(topLayout.height, 60);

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

  // 4. Route cubic Bezier edges cleanly
  const isHorizontal = diagram.direction === "LR" || diagram.direction === "RL";
  const isReversed = diagram.direction === "BT" || diagram.direction === "RL";
  const pairCounts = new Map<string, number>();
  const renderedEdges: FlowchartEdgeRender[] = [];

  diagram.edges.forEach((edge: MermaidFlowEdge, idx: number) => {
    const src = nodeBoxes.get(edge.from) ?? subgraphBoxes.get(edge.from);
    const dst = nodeBoxes.get(edge.to) ?? subgraphBoxes.get(edge.to);
    if (!src || !dst) return;

    const pairKey = [edge.from, edge.to].sort().join("::");
    const seenIdx = pairCounts.get(pairKey) ?? 0;
    pairCounts.set(pairKey, seenIdx + 1);
    const parallelShift =
      seenIdx === 0 ? 0 : (seenIdx % 2 === 1 ? 1 : -1) * 16 * Math.ceil(seenIdx / 2);

    const srcCx = src.x + src.w / 2;
    const srcCy = src.y + src.h / 2;
    const dstCx = dst.x + dst.w / 2;
    const dstCy = dst.y + dst.h / 2;

    let path = "";
    let labelX = (srcCx + dstCx) / 2;
    let labelY = (srcCy + dstCy) / 2;

    if (edge.from === edge.to) {
      const x0 = src.x + src.w;
      const y0 = srcCy - 8;
      const y1 = srcCy + 8;
      const loopX = x0 + 44;
      const loopTopY = src.y - 22;
      path = `M ${x0} ${y0} C ${loopX} ${loopTopY}, ${loopX} ${y1 + 18}, ${x0} ${y1}`;
      labelX = loopX + 4;
      labelY = srcCy - 10;
      includePoint(loopX, loopTopY, 16);
    } else if (isHorizontal) {
      const goingForward = isReversed ? dstCx <= srcCx - 12 : dstCx >= srcCx + 12;
      if (goingForward) {
        const x1 = isReversed ? src.x : src.x + src.w;
        const y1 = srcCy + parallelShift * 0.4;
        const x2 = isReversed ? dst.x + dst.w : dst.x;
        const y2 = dstCy + parallelShift * 0.4;
        const dx = (x2 - x1) * 0.48;
        const cx1 = x1 + dx;
        const cy1 = y1 + parallelShift;
        const cx2 = x2 - dx;
        const cy2 = y2 + parallelShift;
        path = `M ${x1} ${y1} C ${cx1} ${cy1}, ${cx2} ${cy2}, ${x2} ${y2}`;
        labelX = 0.125 * x1 + 0.375 * cx1 + 0.375 * cx2 + 0.125 * x2;
        labelY = 0.125 * y1 + 0.375 * cy1 + 0.375 * cy2 + 0.125 * y2;
      } else if (Math.abs(dstCx - srcCx) < 24) {
        const down = dstCy >= srcCy;
        const x1 = srcCx + parallelShift;
        const y1 = down ? src.y + src.h : src.y;
        const x2 = dstCx + parallelShift;
        const y2 = down ? dst.y : dst.y + dst.h;
        path = `M ${x1} ${y1} C ${x1 + 22} ${(y1 + y2) / 2}, ${x2 + 22} ${(y1 + y2) / 2}, ${x2} ${y2}`;
        labelX = Math.max(x1, x2) + 18;
        labelY = (y1 + y2) / 2;
      } else {
        const x1 = srcCx;
        const y1 = src.y + src.h;
        const x2 = dstCx;
        const y2 = dst.y + dst.h;
        const bowY = Math.max(y1, y2) + 44 + Math.abs(parallelShift);
        path = `M ${x1} ${y1} C ${x1} ${bowY}, ${x2} ${bowY}, ${x2} ${y2}`;
        labelX = (x1 + x2) / 2;
        labelY = bowY - 8;
        includePoint(labelX, bowY, 16);
      }
    } else {
      const goingForward = isReversed ? dstCy <= srcCy - 12 : dstCy >= srcCy + 12;
      if (goingForward) {
        const x1 = srcCx + parallelShift * 0.4;
        const y1 = isReversed ? src.y : src.y + src.h;
        const x2 = dstCx + parallelShift * 0.4;
        const y2 = isReversed ? dst.y + dst.h : dst.y;
        const dy = (y2 - y1) * 0.48;
        const cx1 = x1 + parallelShift;
        const cy1 = y1 + dy;
        const cx2 = x2 + parallelShift;
        const cy2 = y2 - dy;
        path = `M ${x1} ${y1} C ${cx1} ${cy1}, ${cx2} ${cy2}, ${x2} ${y2}`;
        labelX = 0.125 * x1 + 0.375 * cx1 + 0.375 * cx2 + 0.125 * x2;
        labelY = 0.125 * y1 + 0.375 * cy1 + 0.375 * cy2 + 0.125 * y2;
      } else if (Math.abs(dstCy - srcCy) < 24) {
        const right = dstCx >= srcCx;
        const x1 = right ? src.x + src.w : src.x;
        const y1 = srcCy + parallelShift;
        const x2 = right ? dst.x : dst.x + dst.w;
        const y2 = dstCy + parallelShift;
        path = `M ${x1} ${y1} C ${(x1 + x2) / 2} ${y1 - 20}, ${(x1 + x2) / 2} ${y2 - 20}, ${x2} ${y2}`;
        labelX = (x1 + x2) / 2;
        labelY = Math.min(y1, y2) - 16;
      } else {
        const x1 = src.x + src.w;
        const y1 = srcCy;
        const x2 = dst.x + dst.w;
        const y2 = dstCy;
        const bowX = Math.max(x1, x2) + 48 + Math.abs(parallelShift);
        path = `M ${x1} ${y1} C ${bowX} ${y1}, ${bowX} ${y2}, ${x2} ${y2}`;
        labelX = bowX - 10;
        labelY = (y1 + y2) / 2;
        includePoint(bowX, labelY, 16);
      }
    }

    const cleanLabel = edge.label ? wrapVisualLines([edge.label], 40, 1)[0] : undefined;
    const labelW = cleanLabel ? Math.round(measureVisualTextWidth(cleanLabel, 11) + 16) : 0;
    const labelH = cleanLabel ? 20 : 0;

    if (cleanLabel) {
      includePoint(labelX - labelW / 2, labelY - labelH / 2, 6);
      includePoint(labelX + labelW / 2, labelY + labelH / 2, 6);
    }

    renderedEdges.push({
      key: `edge_${idx}_${edge.from}_${edge.to}`,
      path,
      lineStyle: edge.lineStyle,
      arrowStart: edge.arrowStart,
      arrowEnd: edge.arrowEnd,
      label: cleanLabel,
      labelX: Math.round(labelX),
      labelY: Math.round(labelY),
      labelW,
      labelH,
    });
  });

  const pad = 24;
  const vx = Math.floor(minX - pad);
  const vy = Math.floor(minY - pad);
  const vw = Math.ceil(maxX - minX + pad * 2);
  const vh = Math.ceil(maxY - minY + pad * 2);

  return {
    viewBox: `${vx} ${vy} ${vw} ${vh}`,
    width: vw,
    height: vh,
    subgraphs: Array.from(subgraphBoxes.values()),
    nodes: Array.from(nodeBoxes.values()),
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

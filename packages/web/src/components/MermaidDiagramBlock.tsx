import { memo, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  Box,
  Button,
  Dialog,
  IconButton,
  type PaperProps,
  Stack,
  Tooltip,
  Typography,
  useTheme,
} from "@mui/material";
import AccountTreeOutlinedIcon from "@mui/icons-material/AccountTreeOutlined";
import AddRoundedIcon from "@mui/icons-material/AddRounded";
import CheckRoundedIcon from "@mui/icons-material/CheckRounded";
import CloseRoundedIcon from "@mui/icons-material/CloseRounded";
import CodeRoundedIcon from "@mui/icons-material/CodeRounded";
import ContentCopyRoundedIcon from "@mui/icons-material/ContentCopyRounded";
import FileDownloadOutlinedIcon from "@mui/icons-material/FileDownloadOutlined";
import OpenInFullRoundedIcon from "@mui/icons-material/OpenInFullRounded";
import RemoveRoundedIcon from "@mui/icons-material/RemoveRounded";
import {
  buildMermaidSvgFilename,
  serializeStandaloneSvg,
} from "../utils/mermaidExportHelpers.js";
import { parseMermaidDiagram } from "../utils/mermaidParser.js";
import {
  buildFlowchartLayout,
  buildSequenceLayout,
  type FlowchartLayoutResult,
  type SequenceLayoutResult,
  type SequenceMessageRender,
  type SequenceParticipantRender,
} from "../utils/mermaidLayout.js";

export interface MermaidDiagramBlockProps {
  code: string;
  onCopy?: (text: string) => void;
  isZh?: boolean;
}

const ZOOM_MIN = 60;
const ZOOM_MAX = 160;
const ZOOM_STEP = 20;

const LIGHTBOX_ZOOM_MIN = 50;
const LIGHTBOX_ZOOM_MAX = 250;
const LIGHTBOX_ZOOM_STEP = 25;

const DIAGRAM_FONT_FAMILY =
  '"Plus Jakarta Sans", "PingFang SC", "Noto Sans SC", -apple-system, BlinkMacSystemFont, sans-serif';

interface DiagramPalette {
  canvasBg: string;
  nodeFill: string;
  nodeStroke: string;
  nodeText: string;
  diamondFill: string;
  diamondStroke: string;
  diamondText: string;
  stadiumFill: string;
  stadiumStroke: string;
  stadiumText: string;
  cylinderFill: string;
  cylinderStroke: string;
  cylinderCapFill: string;
  cylinderText: string;
  subgraphFill: string;
  subgraphStroke: string;
  subgraphTitle: string;
  edgeStroke: string;
  edgeThickStroke: string;
  edgeLabelBg: string;
  edgeLabelBorder: string;
  edgeLabelText: string;
  lifelineStroke: string;
  participantFill: string;
  participantStroke: string;
  noteFill: string;
  noteStroke: string;
  noteText: string;
}

function getDiagramPalette(isDark: boolean): DiagramPalette {
  if (isDark) {
    return {
      canvasBg: "#12151C",
      nodeFill: "#1C212C",
      nodeStroke: "rgba(148, 163, 184, 0.36)",
      nodeText: "#ECEEF2",
      diamondFill: "rgba(59, 130, 246, 0.15)",
      diamondStroke: "rgba(138, 180, 248, 0.54)",
      diamondText: "#DBEAFE",
      stadiumFill: "rgba(16, 185, 129, 0.14)",
      stadiumStroke: "rgba(109, 213, 140, 0.50)",
      stadiumText: "#D1FAE5",
      cylinderFill: "rgba(139, 92, 246, 0.15)",
      cylinderStroke: "rgba(196, 181, 253, 0.50)",
      cylinderCapFill: "rgba(139, 92, 246, 0.24)",
      cylinderText: "#EDE9FE",
      subgraphFill: "rgba(138, 180, 248, 0.045)",
      subgraphStroke: "rgba(138, 180, 248, 0.28)",
      subgraphTitle: "#8AB4F8",
      edgeStroke: "#94A3B8",
      edgeThickStroke: "#8AB4F8",
      edgeLabelBg: "#1D2330",
      edgeLabelBorder: "rgba(148, 163, 184, 0.34)",
      edgeLabelText: "#E2E8F0",
      lifelineStroke: "rgba(148, 163, 184, 0.38)",
      participantFill: "#1D2330",
      participantStroke: "rgba(138, 180, 248, 0.40)",
      noteFill: "rgba(245, 158, 11, 0.14)",
      noteStroke: "rgba(251, 191, 36, 0.42)",
      noteText: "#FDE68A",
    };
  }
  return {
    canvasBg: "#F8FAFD",
    nodeFill: "#FFFFFF",
    nodeStroke: "#CBD5E1",
    nodeText: "#1E293B",
    diamondFill: "#EEF4FF",
    diamondStroke: "#60A5FA",
    diamondText: "#1E3A8A",
    stadiumFill: "#ECFDF5",
    stadiumStroke: "#34D399",
    stadiumText: "#065F46",
    cylinderFill: "#F5F3FF",
    cylinderStroke: "#A78BFA",
    cylinderCapFill: "#EDE9FE",
    cylinderText: "#4C1D95",
    subgraphFill: "rgba(26, 115, 232, 0.038)",
    subgraphStroke: "rgba(26, 115, 232, 0.26)",
    subgraphTitle: "#1967D2",
    edgeStroke: "#475569",
    edgeThickStroke: "#1A73E8",
    edgeLabelBg: "#FFFFFF",
    edgeLabelBorder: "#CBD5E1",
    edgeLabelText: "#334155",
    lifelineStroke: "#94A3B8",
    participantFill: "#FFFFFF",
    participantStroke: "#93C5FD",
    noteFill: "#FFFBEB",
    noteStroke: "#F59E0B",
    noteText: "#92400E",
  };
}

function FlowchartSvg({
  layout,
  palette,
  markerPrefix,
  zoom,
}: {
  layout: FlowchartLayoutResult;
  palette: DiagramPalette;
  markerPrefix: string;
  zoom: number;
}) {
  const scaledW = Math.round(layout.width * (zoom / 100));
  const scaledH = Math.round(layout.height * (zoom / 100));

  const svgStyle: React.CSSProperties =
    zoom <= 100
      ? {
          display: "block",
          maxWidth: `${zoom}%`,
          height: "auto",
          fontFamily: DIAGRAM_FONT_FAMILY,
        }
      : {
          display: "block",
          flexShrink: 0,
          fontFamily: DIAGRAM_FONT_FAMILY,
        };

  return (
    <svg
      role="img"
      aria-label="Mermaid Flowchart"
      width={scaledW}
      height={scaledH}
      viewBox={layout.viewBox}
      style={svgStyle}
    >
      <defs>
        <marker
          id={`${markerPrefix}_arrow_end`}
          viewBox="0 0 10 10"
          refX="8.6"
          refY="5"
          markerWidth="7"
          markerHeight="7"
          orient="auto"
        >
          <path d="M 1 1.5 L 9 5 L 1 8.5 z" fill={palette.edgeStroke} />
        </marker>
        <marker
          id={`${markerPrefix}_arrow_start`}
          viewBox="0 0 10 10"
          refX="1.4"
          refY="5"
          markerWidth="7"
          markerHeight="7"
          orient="auto"
        >
          <path d="M 9 1.5 L 1 5 L 9 8.5 z" fill={palette.edgeStroke} />
        </marker>
        <marker
          id={`${markerPrefix}_thick_end`}
          viewBox="0 0 10 10"
          refX="8.6"
          refY="5"
          markerWidth="7"
          markerHeight="7"
          orient="auto"
        >
          <path d="M 1 1.5 L 9 5 L 1 8.5 z" fill={palette.edgeThickStroke} />
        </marker>
        <marker
          id={`${markerPrefix}_thick_start`}
          viewBox="0 0 10 10"
          refX="1.4"
          refY="5"
          markerWidth="7"
          markerHeight="7"
          orient="auto"
        >
          <path d="M 9 1.5 L 1 5 L 9 8.5 z" fill={palette.edgeThickStroke} />
        </marker>
      </defs>

      {/* Subgraph group containers */}
      {layout.subgraphs.map((sg) => (
        <g key={`sg_${sg.id}`}>
          <rect
            x={sg.x}
            y={sg.y}
            width={sg.w}
            height={sg.h}
            rx={12}
            ry={12}
            fill={palette.subgraphFill}
            stroke={palette.subgraphStroke}
            strokeWidth={1.3}
            strokeDasharray="5,4"
          />
          <text
            x={sg.x + 14}
            y={sg.y + 21}
            fill={palette.subgraphTitle}
            fontSize={12}
            fontWeight={650}
          >
            {sg.title}
          </text>
        </g>
      ))}

      {/* Cubic Bezier edges */}
      {layout.edges.map((edge) => {
        const isThick = edge.lineStyle === "thick";
        const stroke = isThick ? palette.edgeThickStroke : palette.edgeStroke;
        const markerEnd = edge.arrowEnd
          ? `url(#${markerPrefix}_${isThick ? "thick_end" : "arrow_end"})`
          : undefined;
        const markerStart = edge.arrowStart
          ? `url(#${markerPrefix}_${isThick ? "thick_start" : "arrow_start"})`
          : undefined;

        return (
          <path
            key={edge.key}
            d={edge.path}
            fill="none"
            stroke={stroke}
            strokeWidth={isThick ? 2.25 : 1.5}
            strokeDasharray={edge.lineStyle === "dotted" ? "5,4" : undefined}
            strokeLinecap="round"
            markerStart={markerStart}
            markerEnd={markerEnd}
          />
        );
      })}

      {/* Nodes */}
      {layout.nodes.map((node) => {
        const cx = node.x + node.w / 2;
        const cy = node.y + node.h / 2;
        const lineH = 17.5;
        const textStartY =
          cy - ((node.lines.length - 1) * lineH) / 2 + (node.shape === "cylinder" ? 3 : 0);

        let shapeEl: React.ReactNode;
        let textColor = palette.nodeText;

        if (node.shape === "diamond") {
          textColor = palette.diamondText;
          const pts = `${cx},${node.y} ${node.x + node.w},${cy} ${cx},${node.y + node.h} ${node.x},${cy}`;
          shapeEl = (
            <polygon
              points={pts}
              fill={palette.diamondFill}
              stroke={palette.diamondStroke}
              strokeWidth={1.35}
              strokeLinejoin="round"
            />
          );
        } else if (node.shape === "stadium") {
          textColor = palette.stadiumText;
          shapeEl = (
            <rect
              x={node.x}
              y={node.y}
              width={node.w}
              height={node.h}
              rx={node.h / 2}
              ry={node.h / 2}
              fill={palette.stadiumFill}
              stroke={palette.stadiumStroke}
              strokeWidth={1.35}
            />
          );
        } else if (node.shape === "cylinder") {
          textColor = palette.cylinderText;
          const ry = 6.5;
          const rx = node.w / 2;
          const topY = node.y + ry;
          const botY = node.y + node.h - ry;
          const bodyD = `M ${node.x} ${topY} L ${node.x} ${botY} A ${rx} ${ry} 0 0 0 ${node.x + node.w} ${botY} L ${node.x + node.w} ${topY} Z`;
          shapeEl = (
            <>
              <path
                d={bodyD}
                fill={palette.cylinderFill}
                stroke={palette.cylinderStroke}
                strokeWidth={1.35}
              />
              <ellipse
                cx={cx}
                cy={topY}
                rx={rx}
                ry={ry}
                fill={palette.cylinderCapFill}
                stroke={palette.cylinderStroke}
                strokeWidth={1.35}
              />
            </>
          );
        } else {
          const radius = node.shape === "round" ? 14 : 8;
          shapeEl = (
            <rect
              x={node.x}
              y={node.y}
              width={node.w}
              height={node.h}
              rx={radius}
              ry={radius}
              fill={palette.nodeFill}
              stroke={palette.nodeStroke}
              strokeWidth={1.3}
            />
          );
        }

        return (
          <g key={`node_${node.id}`}>
            {shapeEl}
            <text
              x={cx}
              y={textStartY}
              textAnchor="middle"
              dominantBaseline="central"
              fill={textColor}
              fontSize={12.5}
              fontWeight={530}
            >
              {node.lines.map((line, lIdx) => (
                <tspan key={lIdx} x={cx} dy={lIdx === 0 ? 0 : lineH}>
                  {line}
                </tspan>
              ))}
            </text>
          </g>
        );
      })}

      {/* Pill-backed edge labels */}
      {layout.edges.map((edge) =>
        edge.label ? (
          <g key={`${edge.key}_lbl`}>
            <rect
              x={edge.labelX - edge.labelW / 2}
              y={edge.labelY - edge.labelH / 2}
              width={edge.labelW}
              height={edge.labelH}
              rx={10}
              ry={10}
              fill={palette.edgeLabelBg}
              stroke={palette.edgeLabelBorder}
              strokeWidth={1}
            />
            <text
              x={edge.labelX}
              y={edge.labelY}
              textAnchor="middle"
              dominantBaseline="central"
              fill={palette.edgeLabelText}
              fontSize={11}
              fontWeight={550}
            >
              {edge.label}
            </text>
          </g>
        ) : null,
      )}
    </svg>
  );
}

function SequenceParticipantBox({
  part,
  y,
  palette,
}: {
  part: SequenceParticipantRender;
  y: number;
  palette: DiagramPalette;
}) {
  const x = part.cx - part.w / 2;
  const cy = y + part.h / 2;
  const lineH = 16.5;
  const textX = part.actor ? part.cx + 7 : part.cx;
  const startY = cy - ((part.lines.length - 1) * lineH) / 2;

  return (
    <g>
      <rect
        x={x}
        y={y}
        width={part.w}
        height={part.h}
        rx={part.actor ? part.h / 2 : 9}
        ry={part.actor ? part.h / 2 : 9}
        fill={palette.participantFill}
        stroke={palette.participantStroke}
        strokeWidth={1.35}
      />
      {part.actor && (
        <g transform={`translate(${x + 16}, ${cy})`}>
          <circle cx={0} cy={-4} r={3.5} fill="none" stroke={palette.subgraphTitle} strokeWidth={1.4} />
          <path
            d="M -6 6.5 C -6 2.5, 6 2.5, 6 6.5"
            fill="none"
            stroke={palette.subgraphTitle}
            strokeWidth={1.4}
            strokeLinecap="round"
          />
        </g>
      )}
      <text
        x={textX}
        y={startY}
        textAnchor="middle"
        dominantBaseline="central"
        fill={palette.nodeText}
        fontSize={12.5}
        fontWeight={600}
      >
        {part.lines.map((line, idx) => (
          <tspan key={idx} x={textX} dy={idx === 0 ? 0 : lineH}>
            {line}
          </tspan>
        ))}
      </text>
    </g>
  );
}

function SequenceSvg({
  layout,
  palette,
  markerPrefix,
  zoom,
}: {
  layout: SequenceLayoutResult;
  palette: DiagramPalette;
  markerPrefix: string;
  zoom: number;
}) {
  const scaledW = Math.round(layout.width * (zoom / 100));
  const scaledH = Math.round(layout.height * (zoom / 100));

  function markerUrlFor(head: SequenceMessageRender["arrowHead"]): string {
    return `url(#${markerPrefix}_seq_${head})`;
  }

  const svgStyle: React.CSSProperties =
    zoom <= 100
      ? {
          display: "block",
          maxWidth: `${zoom}%`,
          height: "auto",
          fontFamily: DIAGRAM_FONT_FAMILY,
        }
      : {
          display: "block",
          flexShrink: 0,
          fontFamily: DIAGRAM_FONT_FAMILY,
        };

  return (
    <svg
      role="img"
      aria-label="Mermaid Sequence Diagram"
      width={scaledW}
      height={scaledH}
      viewBox={layout.viewBox}
      style={svgStyle}
    >
      <defs>
        <marker
          id={`${markerPrefix}_seq_filled`}
          viewBox="0 0 10 10"
          refX="8.8"
          refY="5"
          markerWidth="7"
          markerHeight="7"
          orient="auto"
        >
          <path d="M 1 1.5 L 9 5 L 1 8.5 z" fill={palette.edgeStroke} />
        </marker>
        <marker
          id={`${markerPrefix}_seq_line`}
          viewBox="0 0 10 10"
          refX="8.5"
          refY="5"
          markerWidth="7"
          markerHeight="7"
          orient="auto"
        >
          <path
            d="M 1.5 1.8 L 8.5 5 L 1.5 8.2"
            fill="none"
            stroke={palette.edgeStroke}
            strokeWidth={1.6}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </marker>
        <marker
          id={`${markerPrefix}_seq_async`}
          viewBox="0 0 10 10"
          refX="8.5"
          refY="5"
          markerWidth="7"
          markerHeight="7"
          orient="auto"
        >
          <path
            d="M 1.5 1.8 L 8.5 5"
            fill="none"
            stroke={palette.edgeStroke}
            strokeWidth={1.6}
            strokeLinecap="round"
          />
        </marker>
        <marker
          id={`${markerPrefix}_seq_cross`}
          viewBox="0 0 10 10"
          refX="6"
          refY="5"
          markerWidth="7"
          markerHeight="7"
          orient="auto"
        >
          <path
            d="M 2 2 L 8 8 M 8 2 L 2 8"
            fill="none"
            stroke={palette.edgeStroke}
            strokeWidth={1.6}
            strokeLinecap="round"
          />
        </marker>
      </defs>

      {/* Vertical dashed lifelines */}
      {layout.participants.map((p) => (
        <line
          key={`life_${p.id}`}
          x1={p.cx}
          y1={layout.lifelineTop}
          x2={p.cx}
          y2={layout.lifelineBottom}
          stroke={palette.lifelineStroke}
          strokeWidth={1.25}
          strokeDasharray="5,5"
        />
      ))}

      {/* Header & Footer participant boxes */}
      {layout.participants.map((p) => (
        <SequenceParticipantBox
          key={`head_${p.id}`}
          part={p}
          y={layout.headerY}
          palette={palette}
        />
      ))}
      {layout.participants.map((p) => (
        <SequenceParticipantBox
          key={`foot_${p.id}`}
          part={p}
          y={layout.footerY}
          palette={palette}
        />
      ))}

      {/* Messages & Notes */}
      {layout.rows.map((row) => {
        if (row.kind === "note") {
          const fold = 9;
          const foldPath = `M ${row.x + row.w - fold} ${row.y} L ${row.x + row.w - fold} ${row.y + fold} L ${row.x + row.w} ${row.y + fold}`;
          const cy = row.y + row.h / 2;
          const lineH = 16.5;
          const startY = cy - ((row.lines.length - 1) * lineH) / 2;

          return (
            <g key={row.key}>
              <rect
                x={row.x}
                y={row.y}
                width={row.w}
                height={row.h}
                rx={7}
                ry={7}
                fill={palette.noteFill}
                stroke={palette.noteStroke}
                strokeWidth={1.2}
              />
              <path
                d={foldPath}
                fill="none"
                stroke={palette.noteStroke}
                strokeWidth={1}
                opacity={0.7}
              />
              <text
                x={row.x + row.w / 2}
                y={startY}
                textAnchor="middle"
                dominantBaseline="central"
                fill={palette.noteText}
                fontSize={11.5}
                fontWeight={540}
              >
                {row.lines.map((line, lIdx) => (
                  <tspan key={lIdx} x={row.x + row.w / 2} dy={lIdx === 0 ? 0 : lineH}>
                    {line}
                  </tspan>
                ))}
              </text>
            </g>
          );
        }

        const dash = row.lineStyle === "dashed" ? "5,4" : undefined;

        if (row.isSelf) {
          const loopW = 42;
          const loopH = 24;
          const d = `M ${row.fromX} ${row.y} L ${row.fromX + loopW - 7} ${row.y} Q ${row.fromX + loopW} ${row.y} ${row.fromX + loopW} ${row.y + 7} L ${row.fromX + loopW} ${row.y + loopH - 7} Q ${row.fromX + loopW} ${row.y + loopH} ${row.fromX + loopW - 7} ${row.y + loopH} L ${row.fromX + 3} ${row.y + loopH}`;
          const textX = row.fromX + loopW + 10;
          const lineH = 15.5;
          const firstLine =
            row.number !== undefined
              ? `${row.number}. ${row.lines[0] ?? ""}`.trim()
              : (row.lines[0] ?? "");
          const displayLines =
            row.lines.length > 0
              ? [firstLine, ...row.lines.slice(1)]
              : row.number !== undefined
                ? [`${row.number}.`]
                : [];

          return (
            <g key={row.key}>
              <path
                d={d}
                fill="none"
                stroke={palette.edgeStroke}
                strokeWidth={1.5}
                strokeDasharray={dash}
                markerEnd={markerUrlFor(row.arrowHead)}
              />
              {displayLines.length > 0 && (
                <text
                  x={textX}
                  y={row.y + loopH / 2 - ((displayLines.length - 1) * lineH) / 2}
                  textAnchor="start"
                  dominantBaseline="central"
                  fill={palette.nodeText}
                  fontSize={11.5}
                  fontWeight={530}
                >
                  {displayLines.map((line, idx) => (
                    <tspan key={idx} x={textX} dy={idx === 0 ? 0 : lineH}>
                      {line}
                    </tspan>
                  ))}
                </text>
              )}
            </g>
          );
        }

        const midX = (row.fromX + row.toX) / 2;
        const lineH = 15.5;
        const firstLine =
          row.number !== undefined
            ? `${row.number}. ${row.lines[0] ?? ""}`.trim()
            : (row.lines[0] ?? "");
        const displayLines =
          row.lines.length > 0
            ? [firstLine, ...row.lines.slice(1)]
            : row.number !== undefined
              ? [`${row.number}.`]
              : [];
        const textBottomY = row.y - 7;
        const textStartY = textBottomY - (displayLines.length - 1) * lineH;
        const haloH = displayLines.length * lineH + 4;

        return (
          <g key={row.key}>
            {displayLines.length > 0 && row.labelW > 0 && (
              <rect
                x={midX - row.labelW / 2}
                y={textStartY - 9}
                width={row.labelW}
                height={haloH}
                rx={6}
                ry={6}
                fill={palette.canvasBg}
                opacity={0.92}
              />
            )}
            {displayLines.length > 0 && (
              <text
                x={midX}
                y={textStartY}
                textAnchor="middle"
                dominantBaseline="central"
                fill={palette.nodeText}
                fontSize={11.5}
                fontWeight={540}
              >
                {displayLines.map((line, idx) => (
                  <tspan key={idx} x={midX} dy={idx === 0 ? 0 : lineH}>
                    {line}
                  </tspan>
                ))}
              </text>
            )}
            <line
              x1={row.fromX}
              y1={row.y}
              x2={row.toX}
              y2={row.y}
              stroke={palette.edgeStroke}
              strokeWidth={1.5}
              strokeDasharray={dash}
              markerEnd={markerUrlFor(row.arrowHead)}
            />
          </g>
        );
      })}
    </svg>
  );
}

export const MermaidDiagramBlock = memo(function MermaidDiagramBlock({
  code,
  onCopy,
  isZh = true,
}: MermaidDiagramBlockProps) {
  const theme = useTheme();
  const isDark = theme.palette.mode === "dark";
  const rawUid = useId();
  const markerPrefix = useMemo(
    () => `hando_mmd_${rawUid.replace(/[^A-Za-z0-9_]/g, "_")}`,
    [rawUid],
  );

  const [tab, setTab] = useState<"diagram" | "source">("diagram");
  const [zoom, setZoom] = useState<number>(100);
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [lightboxZoom, setLightboxZoom] = useState<number>(100);
  const [copied, setCopied] = useState(false);

  const svgContainerRef = useRef<HTMLDivElement | null>(null);
  const lightboxSvgContainerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1600);
    return () => window.clearTimeout(timer);
  }, [copied]);

  const handleCopy = useCallback(() => {
    if (onCopy) {
      onCopy(code);
    } else if (typeof navigator !== "undefined" && navigator.clipboard) {
      void navigator.clipboard.writeText(code);
    }
    setCopied(true);
  }, [code, onCopy]);

  const handleOpenLightbox = useCallback(() => {
    setLightboxZoom(100);
    setLightboxOpen(true);
  }, []);

  const rendered = useMemo(() => {
    try {
      const parsed = parseMermaidDiagram(code);
      if (parsed.kind === "flowchart") {
        return { kind: "flowchart" as const, parsed, layout: buildFlowchartLayout(parsed) };
      }
      if (parsed.kind === "sequence") {
        return { kind: "sequence" as const, parsed, layout: buildSequenceLayout(parsed) };
      }
      return { kind: "unsupported" as const };
    } catch {
      return { kind: "unsupported" as const };
    }
  }, [code]);

  const handleExportSvg = useCallback(
    (source: "card" | "lightbox") => {
      if (rendered.kind === "unsupported") return;
      const container =
        source === "lightbox"
          ? (lightboxSvgContainerRef.current ?? svgContainerRef.current)
          : svgContainerRef.current;
      const rawOuterHtml = container?.querySelector("svg")?.outerHTML;
      if (!rawOuterHtml) return;

      const standaloneSvg = serializeStandaloneSvg(rawOuterHtml, {
        backgroundColor: isDark ? "#12151E" : "#FFFFFF",
        paddingRx: 12,
      });
      const blob = new Blob([standaloneSvg], { type: "image/svg+xml;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = buildMermaidSvgFilename(rendered.kind);
      anchor.style.display = "none";
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      window.setTimeout(() => URL.revokeObjectURL(url), 1200);
    },
    [isDark, rendered.kind],
  );

  // Graceful fallback: render standard Mermaid code block without broken graphics
  if (rendered.kind === "unsupported") {
    return (
      <Box
        sx={{
          my: 1.5,
          borderRadius: "10px",
          overflow: "hidden",
          border: "1px solid",
          borderColor: "divider",
          bgcolor: isDark ? "#0D1016" : "#161922",
          color: "#E8EAED",
        }}
      >
        <Box
          sx={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            px: 1.5,
            py: 0.5,
            bgcolor: "rgba(255,255,255,0.05)",
            borderBottom: "1px solid rgba(255,255,255,0.08)",
          }}
        >
          <Typography
            variant="caption"
            sx={{
              fontFamily: '"JetBrains Mono", monospace',
              color: "rgba(232,234,237,0.68)",
              fontSize: 11.5,
            }}
          >
            mermaid
          </Typography>
          <Tooltip title={isZh ? "复制源码" : "Copy code"}>
            <IconButton
              size="small"
              onClick={handleCopy}
              sx={{ color: "rgba(232,234,237,0.7)", p: 0.35 }}
            >
              {copied ? (
                <CheckRoundedIcon sx={{ fontSize: 14, color: "#6DD58C" }} />
              ) : (
                <ContentCopyRoundedIcon sx={{ fontSize: 14 }} />
              )}
            </IconButton>
          </Tooltip>
        </Box>
        <Box
          component="pre"
          sx={{
            m: 0,
            p: 1.5,
            overflowX: "auto",
            fontFamily: '"JetBrains Mono", "SF Mono", Menlo, monospace',
            fontSize: 12.5,
            lineHeight: 1.6,
          }}
        >
          <code>{code}</code>
        </Box>
      </Box>
    );
  }

  const palette = getDiagramPalette(isDark);

  return (
    <Box
      data-hando-mermaid-card="true"
      sx={{
        my: 1.5,
        borderRadius: "12px",
        overflow: "hidden",
        border: "1px solid",
        borderColor: "divider",
        bgcolor: palette.canvasBg,
      }}
    >
      {/* Card Top Toolbar */}
      <Stack
        direction="row"
        alignItems="center"
        justifyContent="space-between"
        useFlexGap
        sx={{
          px: 1.25,
          py: 0.65,
          columnGap: 1,
          rowGap: 0.5,
          flexWrap: "wrap",
          bgcolor: isDark ? "rgba(255,255,255,0.035)" : "#EFF3FA",
          borderBottom: "1px solid",
          borderColor: "divider",
        }}
      >
        {/* Diagram vs Source toggle pills */}
        <Stack
          direction="row"
          spacing={0.4}
          alignItems="center"
          sx={{
            p: 0.3,
            borderRadius: "999px",
            bgcolor: isDark ? "rgba(0,0,0,0.28)" : "rgba(15,23,42,0.055)",
          }}
        >
          <Button
            size="small"
            data-hando-mermaid-tab="diagram"
            onClick={() => setTab("diagram")}
            startIcon={<AccountTreeOutlinedIcon sx={{ fontSize: "13.5px !important" }} />}
            sx={{
              minWidth: 0,
              height: 24,
              px: 1.05,
              borderRadius: "999px",
              fontSize: 11.5,
              fontWeight: tab === "diagram" ? 650 : 500,
              whiteSpace: "nowrap",
              color: tab === "diagram" ? "primary.main" : "text.secondary",
              bgcolor: tab === "diagram" ? "background.paper" : "transparent",
              boxShadow:
                tab === "diagram"
                  ? isDark
                    ? "0 1px 3px rgba(0,0,0,0.4)"
                    : "0 1px 2px rgba(15,23,42,0.08)"
                  : "none",
              "&:hover": {
                bgcolor: tab === "diagram" ? "background.paper" : "action.hover",
              },
            }}
          >
            {isZh ? "图表预览" : "Diagram"}
          </Button>
          <Button
            size="small"
            data-hando-mermaid-tab="source"
            onClick={() => setTab("source")}
            startIcon={<CodeRoundedIcon sx={{ fontSize: "13.5px !important" }} />}
            sx={{
              minWidth: 0,
              height: 24,
              px: 1.05,
              borderRadius: "999px",
              fontSize: 11.5,
              fontWeight: tab === "source" ? 650 : 500,
              whiteSpace: "nowrap",
              color: tab === "source" ? "primary.main" : "text.secondary",
              bgcolor: tab === "source" ? "background.paper" : "transparent",
              boxShadow:
                tab === "source"
                  ? isDark
                    ? "0 1px 3px rgba(0,0,0,0.4)"
                    : "0 1px 2px rgba(15,23,42,0.08)"
                  : "none",
              "&:hover": {
                bgcolor: tab === "source" ? "background.paper" : "action.hover",
              },
            }}
          >
            {isZh ? "源码" : "Source"}
          </Button>
        </Stack>

        <Stack
          direction="row"
          alignItems="center"
          useFlexGap
          sx={{
            ml: "auto",
            columnGap: 0.5,
            rowGap: 0.4,
            flexWrap: "wrap",
          }}
        >
          {tab === "diagram" && (
            <>
              <Stack
                direction="row"
                spacing={0.2}
                alignItems="center"
                sx={{
                  px: 0.35,
                  py: 0.15,
                  borderRadius: "999px",
                  border: "1px solid",
                  borderColor: "divider",
                  bgcolor: "background.paper",
                }}
              >
                <Tooltip title={isZh ? "缩小" : "Zoom out"}>
                  <span>
                    <IconButton
                      size="small"
                      disabled={zoom <= ZOOM_MIN}
                      aria-label={isZh ? "缩小图表" : "Zoom out"}
                      onClick={() => setZoom((z) => Math.max(ZOOM_MIN, z - ZOOM_STEP))}
                      sx={{ p: 0.25 }}
                    >
                      <RemoveRoundedIcon sx={{ fontSize: 14 }} />
                    </IconButton>
                  </span>
                </Tooltip>

                <Tooltip title={isZh ? "重置为 100%" : "Reset to 100%"}>
                  <Button
                    size="small"
                    onClick={() => setZoom(100)}
                    sx={{
                      minWidth: 42,
                      height: 20,
                      px: 0.5,
                      fontSize: 11,
                      fontFamily: '"JetBrains Mono", monospace',
                      color: "text.secondary",
                      borderRadius: "6px",
                    }}
                  >
                    {zoom}%
                  </Button>
                </Tooltip>

                <Tooltip title={isZh ? "放大" : "Zoom in"}>
                  <span>
                    <IconButton
                      size="small"
                      disabled={zoom >= ZOOM_MAX}
                      aria-label={isZh ? "放大图表" : "Zoom in"}
                      onClick={() => setZoom((z) => Math.min(ZOOM_MAX, z + ZOOM_STEP))}
                      sx={{ p: 0.25 }}
                    >
                      <AddRoundedIcon sx={{ fontSize: 14 }} />
                    </IconButton>
                  </span>
                </Tooltip>
              </Stack>

              <Tooltip title={isZh ? "导出 SVG 矢量图" : "Export SVG"}>
                <IconButton
                  size="small"
                  data-hando-mermaid-export="svg"
                  aria-label={isZh ? "导出 SVG 矢量图" : "Export SVG"}
                  onClick={() => handleExportSvg("card")}
                  sx={{
                    width: 24,
                    height: 24,
                    p: 0.35,
                    color: "text.secondary",
                    border: "1px solid",
                    borderColor: "divider",
                    bgcolor: "background.paper",
                    "&:hover": {
                      color: "primary.main",
                      borderColor: "primary.main",
                      bgcolor: "background.paper",
                    },
                  }}
                >
                  <FileDownloadOutlinedIcon sx={{ fontSize: 15 }} />
                </IconButton>
              </Tooltip>

              <Tooltip title={isZh ? "全屏放大查看" : "Fullscreen view"}>
                <IconButton
                  size="small"
                  data-hando-mermaid-fullscreen="open"
                  aria-label={isZh ? "全屏放大查看" : "Fullscreen view"}
                  onClick={handleOpenLightbox}
                  sx={{
                    width: 24,
                    height: 24,
                    p: 0.35,
                    color: "text.secondary",
                    border: "1px solid",
                    borderColor: "divider",
                    bgcolor: "background.paper",
                    "&:hover": {
                      color: "primary.main",
                      borderColor: "primary.main",
                      bgcolor: "background.paper",
                    },
                  }}
                >
                  <OpenInFullRoundedIcon sx={{ fontSize: 14.5 }} />
                </IconButton>
              </Tooltip>
            </>
          )}

          <Tooltip title={copied ? (isZh ? "已复制" : "Copied") : isZh ? "复制源码" : "Copy code"}>
            <Button
              size="small"
              color="inherit"
              onClick={handleCopy}
              startIcon={
                copied ? (
                  <CheckRoundedIcon sx={{ fontSize: "13.5px !important", color: "success.main" }} />
                ) : (
                  <ContentCopyRoundedIcon sx={{ fontSize: "13.5px !important" }} />
                )
              }
              sx={{
                minWidth: 0,
                height: 24,
                px: 0.9,
                fontSize: 11.5,
                borderRadius: "999px",
                color: copied ? "success.main" : "text.secondary",
                whiteSpace: "nowrap",
              }}
            >
              {copied ? (isZh ? "已复制" : "Copied") : isZh ? "复制源码" : "Copy code"}
            </Button>
          </Tooltip>
        </Stack>
      </Stack>

      {/* Card Content */}
      {tab === "diagram" ? (
        <Box
          ref={svgContainerRef}
          onDoubleClick={handleOpenLightbox}
          sx={{
            p: 1.5,
            overflow: "auto",
            maxHeight: 560,
            display: "flex",
            justifyContent: "safe center",
            alignItems: "flex-start",
            cursor: "zoom-in",
          }}
        >
          {rendered.kind === "flowchart" ? (
            <FlowchartSvg
              layout={rendered.layout}
              palette={palette}
              markerPrefix={markerPrefix}
              zoom={zoom}
            />
          ) : (
            <SequenceSvg
              layout={rendered.layout}
              palette={palette}
              markerPrefix={markerPrefix}
              zoom={zoom}
            />
          )}
        </Box>
      ) : (
        <Box
          component="pre"
          sx={{
            m: 0,
            p: 1.5,
            overflowX: "auto",
            bgcolor: isDark ? "#0D1016" : "#161922",
            color: "#E8EAED",
            fontFamily: '"JetBrains Mono", "SF Mono", Menlo, monospace',
            fontSize: 12.5,
            lineHeight: 1.6,
          }}
        >
          <code>{code}</code>
        </Box>
      )}

      {/* Fullscreen Lightbox Modal */}
      <Dialog
        open={lightboxOpen}
        onClose={() => setLightboxOpen(false)}
        maxWidth={false}
        PaperProps={
          {
            "data-hando-mermaid-lightbox": "true",
            sx: {
              width: "min(94vw, 1480px)",
              height: "min(88vh, 940px)",
              borderRadius: "16px",
              display: "flex",
              flexDirection: "column",
              overflow: "hidden",
              bgcolor: palette.canvasBg,
              backgroundImage: "none",
              border: "1px solid",
              borderColor: "divider",
            },
          } as PaperProps
        }
      >
        {/* Lightbox Top Bar */}
        <Stack
          direction="row"
          alignItems="center"
          justifyContent="space-between"
          useFlexGap
          sx={{
            px: 2,
            py: 1.1,
            columnGap: 1.25,
            rowGap: 0.75,
            flexWrap: "wrap",
            bgcolor: isDark ? "rgba(255,255,255,0.035)" : "#EFF3FA",
            borderBottom: "1px solid",
            borderColor: "divider",
            flexShrink: 0,
          }}
        >
          <Stack direction="row" spacing={1} alignItems="center">
            <Box
              sx={{
                width: 28,
                height: 28,
                borderRadius: "8px",
                display: "grid",
                placeItems: "center",
                bgcolor: isDark ? "rgba(138,180,248,0.14)" : "rgba(26,115,232,0.09)",
                color: "primary.main",
                flexShrink: 0,
              }}
            >
              <AccountTreeOutlinedIcon sx={{ fontSize: 16 }} />
            </Box>
            <Typography
              variant="subtitle2"
              sx={{
                fontWeight: 650,
                fontSize: 13.5,
                color: "text.primary",
                whiteSpace: "nowrap",
              }}
            >
              {rendered.kind === "flowchart"
                ? isZh
                  ? "架构流程图 · 全屏检视"
                  : "Flowchart · Fullscreen"
                : isZh
                  ? "交互时序图 · 全屏检视"
                  : "Sequence Diagram · Fullscreen"}
            </Typography>
          </Stack>

          <Stack
            direction="row"
            alignItems="center"
            useFlexGap
            sx={{
              ml: "auto",
              columnGap: 0.85,
              rowGap: 0.5,
              flexWrap: "wrap",
            }}
          >
            {/* Lightbox Zoom Pill (50% .. 250%, step 25%) */}
            <Stack
              direction="row"
              spacing={0.25}
              alignItems="center"
              sx={{
                px: 0.45,
                py: 0.2,
                borderRadius: "999px",
                border: "1px solid",
                borderColor: "divider",
                bgcolor: "background.paper",
              }}
            >
              <Tooltip title={isZh ? "缩小" : "Zoom out"}>
                <span>
                  <IconButton
                    size="small"
                    disabled={lightboxZoom <= LIGHTBOX_ZOOM_MIN}
                    aria-label={isZh ? "缩小图表" : "Zoom out"}
                    onClick={() =>
                      setLightboxZoom((z) => Math.max(LIGHTBOX_ZOOM_MIN, z - LIGHTBOX_ZOOM_STEP))
                    }
                    sx={{ p: 0.35 }}
                  >
                    <RemoveRoundedIcon sx={{ fontSize: 15 }} />
                  </IconButton>
                </span>
              </Tooltip>

              <Tooltip title={isZh ? "重置为 100%" : "Reset to 100%"}>
                <Button
                  size="small"
                  onClick={() => setLightboxZoom(100)}
                  sx={{
                    minWidth: 46,
                    height: 22,
                    px: 0.6,
                    fontSize: 11.5,
                    fontFamily: '"JetBrains Mono", monospace',
                    color: "text.secondary",
                    borderRadius: "6px",
                  }}
                >
                  {lightboxZoom}%
                </Button>
              </Tooltip>

              <Tooltip title={isZh ? "放大" : "Zoom in"}>
                <span>
                  <IconButton
                    size="small"
                    disabled={lightboxZoom >= LIGHTBOX_ZOOM_MAX}
                    aria-label={isZh ? "放大图表" : "Zoom in"}
                    onClick={() =>
                      setLightboxZoom((z) => Math.min(LIGHTBOX_ZOOM_MAX, z + LIGHTBOX_ZOOM_STEP))
                    }
                    sx={{ p: 0.35 }}
                  >
                    <AddRoundedIcon sx={{ fontSize: 15 }} />
                  </IconButton>
                </span>
              </Tooltip>
            </Stack>

            {/* Lightbox Export SVG Button */}
            <Button
              size="small"
              variant="outlined"
              color="inherit"
              data-hando-mermaid-lightbox-export="svg"
              onClick={() => handleExportSvg("lightbox")}
              startIcon={<FileDownloadOutlinedIcon sx={{ fontSize: "15px !important" }} />}
              sx={{
                minWidth: 0,
                height: 28,
                px: 1.15,
                fontSize: 12,
                fontWeight: 550,
                borderRadius: "999px",
                borderColor: "divider",
                bgcolor: "background.paper",
                color: "text.primary",
                whiteSpace: "nowrap",
                "&:hover": {
                  borderColor: "primary.main",
                  color: "primary.main",
                  bgcolor: "background.paper",
                },
              }}
            >
              {isZh ? "导出 SVG" : "Export SVG"}
            </Button>

            {/* Lightbox Copy Source Button */}
            <Button
              size="small"
              variant="outlined"
              color="inherit"
              onClick={handleCopy}
              startIcon={
                copied ? (
                  <CheckRoundedIcon sx={{ fontSize: "14px !important", color: "success.main" }} />
                ) : (
                  <ContentCopyRoundedIcon sx={{ fontSize: "14px !important" }} />
                )
              }
              sx={{
                minWidth: 0,
                height: 28,
                px: 1.15,
                fontSize: 12,
                fontWeight: 550,
                borderRadius: "999px",
                borderColor: "divider",
                bgcolor: "background.paper",
                color: copied ? "success.main" : "text.secondary",
                whiteSpace: "nowrap",
              }}
            >
              {copied ? (isZh ? "已复制" : "Copied") : isZh ? "复制源码" : "Copy code"}
            </Button>

            {/* Lightbox Close Button */}
            <Tooltip title={isZh ? "关闭 (Esc)" : "Close (Esc)"}>
              <IconButton
                size="small"
                data-hando-mermaid-lightbox-close="true"
                aria-label={isZh ? "关闭全屏检视" : "Close fullscreen view"}
                onClick={() => setLightboxOpen(false)}
                sx={{
                  width: 28,
                  height: 28,
                  color: "text.secondary",
                  "&:hover": {
                    color: "text.primary",
                    bgcolor: "action.hover",
                  },
                }}
              >
                <CloseRoundedIcon sx={{ fontSize: 18 }} />
              </IconButton>
            </Tooltip>
          </Stack>
        </Stack>

        {/* Lightbox Centered Scrollable Vector Canvas */}
        <Box
          ref={lightboxSvgContainerRef}
          sx={{
            flex: 1,
            minHeight: 0,
            overflow: "auto",
            p: 3,
            display: "flex",
            justifyContent: "safe center",
            alignItems: "safe center",
            bgcolor: palette.canvasBg,
          }}
        >
          {rendered.kind === "flowchart" ? (
            <FlowchartSvg
              layout={rendered.layout}
              palette={palette}
              markerPrefix={`${markerPrefix}_lb`}
              zoom={lightboxZoom}
            />
          ) : (
            <SequenceSvg
              layout={rendered.layout}
              palette={palette}
              markerPrefix={`${markerPrefix}_lb`}
              zoom={lightboxZoom}
            />
          )}
        </Box>
      </Dialog>
    </Box>
  );
});

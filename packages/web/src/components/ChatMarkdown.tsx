import { Component, Suspense, createContext, lazy, memo, useContext, useMemo, type ReactNode } from "react";
import { Box, IconButton, Tooltip, Typography } from "@mui/material";
import ContentCopyRoundedIcon from "@mui/icons-material/ContentCopyRounded";
import DescriptionOutlinedIcon from "@mui/icons-material/DescriptionOutlined";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  useFileLinkContext,
  type OpenCommitShaHandler,
  type OpenFileLinkHandler,
} from "../utils/fileLinkContext.js";
import { parseInlineCommitShaReference } from "../utils/gitCommitHelpers.js";
import {
  allowSafeAndFileUrlTransform,
  parseFileLinkHref,
  parseInlineCodeFileReference,
} from "../utils/workspaceFileHelpers.js";

export { allowSafeAndFileUrlTransform };

const REMARK_PLUGINS = [remarkGfm];
const InsideMarkdownLinkContext = createContext(false);
const InsideMarkdownPreContext = createContext(false);

const LazyMermaidDiagramBlock = lazy(() =>
  import("./MermaidDiagramBlock.js").then((m) => ({
    default: m.MermaidDiagramBlock,
  })),
);

function StandardCodeBlock({
  language,
  rawText,
  onCopy,
  isZh,
}: {
  language: string;
  rawText: string;
  onCopy?: (text: string) => void;
  isZh: boolean;
}) {
  return (
    <Box
      sx={{
        my: 1.5,
        borderRadius: "10px",
        overflow: "hidden",
        border: "1px solid",
        borderColor: "divider",
        bgcolor: (t) => (t.palette.mode === "dark" ? "#0D1016" : "#161922"),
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
          {language}
        </Typography>
        {onCopy && (
          <Tooltip title={isZh ? "复制代码" : "Copy code"}>
            <IconButton
              size="small"
              onClick={() => onCopy(rawText)}
              sx={{ color: "rgba(232,234,237,0.7)", p: 0.35 }}
            >
              <ContentCopyRoundedIcon sx={{ fontSize: 14 }} />
            </IconButton>
          </Tooltip>
        )}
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
        <code>{rawText}</code>
      </Box>
    </Box>
  );
}

class MermaidBlockSafeBoundary extends Component<
  { fallback: ReactNode; children: ReactNode },
  { hasError: boolean }
> {
  state = { hasError: false };

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  render() {
    if (this.state.hasError) {
      return this.props.fallback;
    }
    return this.props.children;
  }
}

function MarkdownCodeRenderer({
  className,
  children,
  codeProps,
  isZh,
  onCopy,
  onOpenFileLink,
  onOpenCommitSha,
}: {
  className?: string;
  children: ReactNode;
  codeProps: React.HTMLAttributes<HTMLElement>;
  isZh: boolean;
  onCopy?: (text: string) => void;
  onOpenFileLink?: OpenFileLinkHandler;
  onOpenCommitSha?: OpenCommitShaHandler;
}) {
  const isInsidePre = useContext(InsideMarkdownPreContext);
  const match = /language-([A-Za-z0-9_-]+)/.exec(className || "");
  const rawString = flattenTextChildren(children);
  const rawText = rawString.replace(/\n$/, "");
  const isBlock = isInsidePre || Boolean(match) || rawString.includes("\n");

  if (!isBlock) {
    return (
      <InlineCodeToken
        rawText={rawText}
        isZh={isZh}
        onOpenFileLink={onOpenFileLink}
        onOpenCommitSha={onOpenCommitSha}
        codeProps={codeProps}
      >
        {children}
      </InlineCodeToken>
    );
  }

  const language = match ? match[1] : "code";
  const fallbackCodeBlock = (
    <StandardCodeBlock
      language={language}
      rawText={rawText}
      onCopy={onCopy}
      isZh={isZh}
    />
  );

  if (match?.[1]?.toLowerCase() === "mermaid") {
    return (
      <MermaidBlockSafeBoundary fallback={fallbackCodeBlock}>
        <Suspense fallback={fallbackCodeBlock}>
          <LazyMermaidDiagramBlock
            code={rawText}
            onCopy={onCopy}
            isZh={isZh}
          />
        </Suspense>
      </MermaidBlockSafeBoundary>
    );
  }

  return fallbackCodeBlock;
}

interface ChatMarkdownProps {
  content: string;
  onCopy?: (text: string) => void;
  isZh?: boolean;
  subtle?: boolean;
}

function flattenTextChildren(children: React.ReactNode): string {
  if (typeof children === "string" || typeof children === "number") {
    return String(children);
  }
  if (Array.isArray(children)) {
    return children.map(flattenTextChildren).join("");
  }
  return "";
}

function InlineCodeToken({
  rawText,
  isZh,
  onOpenFileLink,
  onOpenCommitSha,
  children,
  codeProps,
}: {
  rawText: string;
  isZh: boolean;
  onOpenFileLink?: OpenFileLinkHandler;
  onOpenCommitSha?: OpenCommitShaHandler;
  children: React.ReactNode;
  codeProps: React.HTMLAttributes<HTMLElement>;
}) {
  const isInsideLink = useContext(InsideMarkdownLinkContext);
  const inlineFileRef =
    onOpenFileLink && !isInsideLink ? parseInlineCodeFileReference(rawText) : null;

  if (inlineFileRef && onOpenFileLink) {
    const tooltipTitle = isZh
      ? `点击在右侧「代码浏览」打开${inlineFileRef.lineLabel ? ` (${inlineFileRef.lineLabel})` : ""}`
      : `Click to open in Code Browser${inlineFileRef.lineLabel ? ` (${inlineFileRef.lineLabel})` : ""}`;

    return (
      <Tooltip
        title={<Box sx={{ whiteSpace: "pre-line", fontSize: 11.5 }}>{tooltipTitle}</Box>}
        enterDelay={300}
      >
        <Box
          component="code"
          data-hando-inline-file="true"
          role="button"
          tabIndex={0}
          onClick={(e: React.MouseEvent<HTMLElement>) => {
            const sel =
              typeof window !== "undefined" ? window.getSelection()?.toString() : "";
            if (sel) return;
            e.preventDefault();
            e.stopPropagation();
            onOpenFileLink(
              inlineFileRef.path,
              inlineFileRef.startLine,
              inlineFileRef.endLine,
            );
          }}
          onKeyDown={(e: React.KeyboardEvent<HTMLElement>) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              e.stopPropagation();
              onOpenFileLink(
                inlineFileRef.path,
                inlineFileRef.startLine,
                inlineFileRef.endLine,
              );
            }
          }}
          sx={{
            fontFamily: '"JetBrains Mono", "SF Mono", Menlo, monospace',
            fontSize: "0.86em",
            px: 0.75,
            py: 0.15,
            borderRadius: "6px",
            cursor: "pointer",
            color: (t) => (t.palette.mode === "dark" ? "#93C5FD" : "#1967D2"),
            border: "1px solid",
            borderColor: (t) =>
              t.palette.mode === "dark"
                ? "rgba(138, 180, 248, 0.26)"
                : "rgba(26, 115, 232, 0.22)",
            bgcolor: (t) =>
              t.palette.mode === "dark"
                ? "rgba(138, 180, 248, 0.10)"
                : "rgba(26, 115, 232, 0.055)",
            textDecoration: "underline",
            textDecorationColor: (t) =>
              t.palette.mode === "dark"
                ? "rgba(138, 180, 248, 0.34)"
                : "rgba(26, 115, 232, 0.28)",
            textUnderlineOffset: "2.5px",
            transition:
              "background-color 140ms ease, border-color 140ms ease, text-decoration-color 140ms ease",
            "&:hover": {
              borderColor: "primary.main",
              textDecorationColor: "primary.main",
              bgcolor: (t) =>
                t.palette.mode === "dark"
                  ? "rgba(138, 180, 248, 0.19)"
                  : "rgba(26, 115, 232, 0.115)",
            },
          }}
          {...codeProps}
        >
          {children}
        </Box>
      </Tooltip>
    );
  }

  const commitSha =
    !isInsideLink && !inlineFileRef && onOpenCommitSha
      ? parseInlineCommitShaReference(rawText)
      : null;

  if (commitSha && onOpenCommitSha) {
    const tooltipTitle = isZh
      ? "点击在右侧「代码变更 · 最近提交」审阅此提交"
      : "Click to inspect commit in Recent Commits";

    return (
      <Tooltip
        title={<Box sx={{ whiteSpace: "pre-line", fontSize: 11.5 }}>{tooltipTitle}</Box>}
        enterDelay={300}
      >
        <Box
          component="code"
          data-hando-inline-commit="true"
          role="button"
          tabIndex={0}
          onClick={(e: React.MouseEvent<HTMLElement>) => {
            const sel =
              typeof window !== "undefined" ? window.getSelection()?.toString() : "";
            if (sel) return;
            e.preventDefault();
            e.stopPropagation();
            onOpenCommitSha(commitSha);
          }}
          onKeyDown={(e: React.KeyboardEvent<HTMLElement>) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              e.stopPropagation();
              onOpenCommitSha(commitSha);
            }
          }}
          sx={{
            fontFamily: '"JetBrains Mono", "SF Mono", Menlo, monospace',
            fontSize: "0.86em",
            px: 0.75,
            py: 0.15,
            borderRadius: "6px",
            cursor: "pointer",
            color: (t) => (t.palette.mode === "dark" ? "#C4B5FD" : "#5B21B6"),
            border: "1px solid",
            borderColor: (t) =>
              t.palette.mode === "dark"
                ? "rgba(196, 181, 253, 0.28)"
                : "rgba(109, 40, 217, 0.22)",
            bgcolor: (t) =>
              t.palette.mode === "dark"
                ? "rgba(139, 92, 246, 0.11)"
                : "rgba(109, 40, 217, 0.055)",
            textDecoration: "underline",
            textDecorationColor: (t) =>
              t.palette.mode === "dark"
                ? "rgba(196, 181, 253, 0.36)"
                : "rgba(109, 40, 217, 0.28)",
            textUnderlineOffset: "2.5px",
            transition:
              "background-color 140ms ease, border-color 140ms ease, text-decoration-color 140ms ease",
            "&:hover": {
              borderColor: (t) =>
                t.palette.mode === "dark" ? "#A78BFA" : "#7C3AED",
              textDecorationColor: (t) =>
                t.palette.mode === "dark" ? "#A78BFA" : "#7C3AED",
              bgcolor: (t) =>
                t.palette.mode === "dark"
                  ? "rgba(139, 92, 246, 0.20)"
                  : "rgba(109, 40, 217, 0.115)",
            },
          }}
          {...codeProps}
        >
          {children}
        </Box>
      </Tooltip>
    );
  }

  return (
    <Box
      component="code"
      sx={{
        fontFamily: '"JetBrains Mono", "SF Mono", Menlo, monospace',
        fontSize: "0.86em",
        px: 0.75,
        py: 0.15,
        borderRadius: "6px",
        bgcolor: (t) =>
          t.palette.mode === "dark"
            ? "rgba(255,255,255,0.09)"
            : "rgba(15,23,42,0.06)",
      }}
      {...codeProps}
    >
      {children}
    </Box>
  );
}

export const ChatMarkdown = memo(function ChatMarkdown({
  content,
  onCopy,
  isZh = true,
  subtle = false,
}: ChatMarkdownProps) {
  const { onOpenFileLink, onOpenCommitSha } = useFileLinkContext();

  const components = useMemo<Components>(
    () => ({
      a({ children, href, ...props }) {
        const parsedFile = href ? parseFileLinkHref(href) : null;
        if (parsedFile) {
          const visibleText = flattenTextChildren(children);
          const alreadyHasLineHint =
            !parsedFile.lineLabel ||
            (parsedFile.startLine !== undefined &&
              new RegExp(`(?:#L?|[:\\s(]L?)${parsedFile.startLine}\\b`, "i").test(
                visibleText,
              ));

          const tooltipTitle = isZh
            ? `点击在右侧「代码浏览」打开${parsedFile.lineLabel ? ` (${parsedFile.lineLabel})` : ""}\n${parsedFile.path}`
            : `Click to open in Code Browser${parsedFile.lineLabel ? ` (${parsedFile.lineLabel})` : ""}\n${parsedFile.path}`;

          return (
            <InsideMarkdownLinkContext.Provider value={true}>
              <Tooltip
                title={<Box sx={{ whiteSpace: "pre-line", fontSize: 11.5 }}>{tooltipTitle}</Box>}
                enterDelay={350}
              >
                <Box
                  component="a"
                  href={href}
                  data-hando-file-link="true"
                  onClick={(e: React.MouseEvent<HTMLAnchorElement>) => {
                    e.preventDefault();
                    e.stopPropagation();
                    onOpenFileLink?.(
                      parsedFile.path,
                      parsedFile.startLine,
                      parsedFile.endLine,
                    );
                  }}
                  sx={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 0.4,
                    px: 0.7,
                    py: "1px",
                    mx: "1px",
                    borderRadius: "6px",
                    fontFamily: '"JetBrains Mono", "SF Mono", Menlo, monospace',
                    fontSize: "0.86em",
                    fontWeight: 500,
                    lineHeight: 1.45,
                    verticalAlign: "baseline",
                    textDecoration: "none !important",
                    cursor: "pointer",
                    color: "primary.main",
                    border: "1px solid",
                    borderColor: (t) =>
                      t.palette.mode === "dark"
                        ? "rgba(138, 180, 248, 0.28)"
                        : "rgba(26, 115, 232, 0.22)",
                    bgcolor: (t) =>
                      t.palette.mode === "dark"
                        ? "rgba(138, 180, 248, 0.11)"
                        : "rgba(26, 115, 232, 0.065)",
                    transition:
                      "background-color 140ms ease, border-color 140ms ease",
                    "&:hover": {
                      textDecoration: "none !important",
                      borderColor: "primary.main",
                      bgcolor: (t) =>
                        t.palette.mode === "dark"
                          ? "rgba(138, 180, 248, 0.20)"
                          : "rgba(26, 115, 232, 0.12)",
                    },
                  }}
                >
                  <DescriptionOutlinedIcon
                    sx={{ fontSize: "1.02em", opacity: 0.85, flexShrink: 0 }}
                  />
                  <span>{children}</span>
                  {!alreadyHasLineHint && parsedFile.lineLabel && (
                    <Box
                      component="span"
                      sx={{
                        fontSize: "0.88em",
                        fontWeight: 600,
                        opacity: 0.78,
                      }}
                    >
                      #{parsedFile.lineLabel}
                    </Box>
                  )}
                </Box>
              </Tooltip>
            </InsideMarkdownLinkContext.Provider>
          );
        }

        return (
          <InsideMarkdownLinkContext.Provider value={true}>
            <a href={href} target="_blank" rel="noopener noreferrer" {...props}>
              {children}
            </a>
          </InsideMarkdownLinkContext.Provider>
        );
      },
      table({ children, ...props }) {
        return (
          <Box sx={{ overflowX: "auto", my: 1.5 }}>
            <table {...props}>{children}</table>
          </Box>
        );
      },
      pre({ children }) {
        return (
          <InsideMarkdownPreContext.Provider value={true}>
            {children}
          </InsideMarkdownPreContext.Provider>
        );
      },
      code({ className, children, ...props }) {
        return (
          <MarkdownCodeRenderer
            className={className}
            codeProps={props}
            isZh={isZh}
            onCopy={onCopy}
            onOpenFileLink={onOpenFileLink}
            onOpenCommitSha={onOpenCommitSha}
          >
            {children}
          </MarkdownCodeRenderer>
        );
      },
    }),
    [onCopy, isZh, onOpenFileLink, onOpenCommitSha],
  );

  return (
    <Box
      sx={{
        fontSize: subtle ? 13 : 14.5,
        lineHeight: subtle ? 1.65 : 1.75,
        color: subtle ? "text.secondary" : "text.primary",
        wordBreak: "break-word",
        overflowWrap: "anywhere",
        "& > *:first-of-type": { mt: 0 },
        "& > *:last-child": { mb: 0 },
        "& p": { my: subtle ? 0.55 : 1 },
        "& strong": {
          fontWeight: 600,
          color: subtle ? "text.primary" : undefined,
        },
        "& h1, & h2, & h3": {
          mt: 2,
          mb: 1,
          fontWeight: 650,
          letterSpacing: "-0.015em",
        },
        "& h1": { fontSize: "1.2rem" },
        "& h2": { fontSize: "1.08rem" },
        "& h3": { fontSize: "0.98rem" },
        "& ul, & ol": { pl: 2.75, my: 1 },
        "& li": { my: 0.4 },
        "& blockquote": {
          m: 0,
          my: 1.25,
          pl: 2,
          borderLeft: "3px solid",
          borderColor: "primary.main",
          color: "text.secondary",
        },
        "& table": {
          width: "100%",
          borderCollapse: "collapse",
          my: 0,
          fontSize: 13,
        },
        "& th, & td": {
          border: "1px solid",
          borderColor: "divider",
          px: 1.25,
          py: 0.75,
          textAlign: "left",
        },
        "& th": {
          bgcolor: "action.hover",
          fontWeight: 600,
        },
        "& a": {
          color: "primary.main",
          textDecoration: "none",
          "&:hover": { textDecoration: "underline" },
        },
      }}
    >
      <ReactMarkdown
        remarkPlugins={REMARK_PLUGINS}
        urlTransform={allowSafeAndFileUrlTransform}
        components={components}
      >
        {content}
      </ReactMarkdown>
    </Box>
  );
});

import { memo, useMemo } from "react";
import { Box, IconButton, Tooltip, Typography } from "@mui/material";
import ContentCopyRoundedIcon from "@mui/icons-material/ContentCopyRounded";
import DescriptionOutlinedIcon from "@mui/icons-material/DescriptionOutlined";
import ReactMarkdown, { defaultUrlTransform, type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { useFileLinkContext } from "../utils/fileLinkContext.js";
import { parseFileLinkHref } from "../utils/workspaceFileHelpers.js";

const REMARK_PLUGINS = [remarkGfm];

function allowSafeAndFileUrlTransform(url: string): string {
  const trimmed = url.trim();
  if (/^file:\/\//i.test(trimmed)) {
    return trimmed;
  }
  return defaultUrlTransform(url);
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

export const ChatMarkdown = memo(function ChatMarkdown({
  content,
  onCopy,
  isZh = true,
  subtle = false,
}: ChatMarkdownProps) {
  const { onOpenFileLink } = useFileLinkContext();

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
          );
        }

        return (
          <a href={href} target="_blank" rel="noopener noreferrer" {...props}>
            {children}
          </a>
        );
      },
      table({ children, ...props }) {
        return (
          <Box sx={{ overflowX: "auto", my: 1.5 }}>
            <table {...props}>{children}</table>
          </Box>
        );
      },
      code({ className, children, ...props }) {
        const match = /language-(\w+)/.exec(className || "");
        const rawText = String(children).replace(/\n$/, "");
        const isBlock = Boolean(match) || rawText.includes("\n");

        if (!isBlock) {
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
              {...props}
            >
              {children}
            </Box>
          );
        }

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
                {match ? match[1] : "code"}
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
      },
    }),
    [onCopy, isZh, onOpenFileLink],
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

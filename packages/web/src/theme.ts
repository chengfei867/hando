import { createTheme, type PaletteMode } from "@mui/material/styles";
import type { HarnessId } from "@hando/protocol";

export const HARNESS_ACCENTS: Record<HarnessId, { bg: string; fg: string; short: string }> = {
  "claude-code": { bg: "#D97757", fg: "#FFFFFF", short: "CC" },
  ducc: { bg: "#2932E1", fg: "#FFFFFF", short: "DU" },
  codex: { bg: "#10A37F", fg: "#FFFFFF", short: "CX" },
  agy: { bg: "#1A73E8", fg: "#FFFFFF", short: "AG" },
  dsh: { bg: "#4D6BFE", fg: "#FFFFFF", short: "DS" },
  opencode: { bg: "#6366F1", fg: "#FFFFFF", short: "OC" },
  custom: { bg: "#64748B", fg: "#FFFFFF", short: "AI" },
};

export function createHandoTheme(mode: PaletteMode) {
  const isDark = mode === "dark";

  return createTheme({
    palette: {
      mode,
      primary: {
        main: isDark ? "#8AB4F8" : "#1A73E8",
        dark: isDark ? "#669DF6" : "#1557B0",
        light: isDark ? "#AECBFA" : "#E8F0FE",
        contrastText: isDark ? "#0B1F44" : "#FFFFFF",
      },
      secondary: {
        main: isDark ? "#7FCFB6" : "#0F766E",
      },
      success: {
        main: isDark ? "#6DD58C" : "#188038",
      },
      warning: {
        main: isDark ? "#FDD663" : "#B06000",
      },
      error: {
        main: isDark ? "#F28B82" : "#D93025",
      },
      background: {
        default: isDark ? "#0F1115" : "#F4F6FA",
        paper: isDark ? "#17191E" : "#FFFFFF",
      },
      text: {
        primary: isDark ? "#ECEEF2" : "#1F2329",
        secondary: isDark ? "#9CA3AF" : "#5F6368",
      },
      divider: isDark ? "rgba(255,255,255,0.08)" : "rgba(15,23,42,0.08)",
    },
    shape: {
      borderRadius: 8,
    },
    typography: {
      fontFamily: [
        '"Plus Jakarta Sans"',
        '"PingFang SC"',
        '"Noto Sans SC"',
        '"Hiragino Sans GB"',
        '"Microsoft YaHei"',
        "sans-serif",
      ].join(","),
      button: {
        textTransform: "none",
        fontWeight: 500,
      },
    },
    components: {
      MuiCssBaseline: {
        styleOverrides: {
          "html, body, #root": {
            height: "100%",
            margin: 0,
            overflow: "hidden",
            WebkitFontSmoothing: "antialiased",
          },
          "::-webkit-scrollbar": {
            width: 6,
            height: 6,
          },
          "::-webkit-scrollbar-track": {
            background: "transparent",
          },
          "::-webkit-scrollbar-thumb": {
            borderRadius: 999,
            backgroundColor: isDark ? "rgba(255,255,255,0.16)" : "rgba(15,23,42,0.15)",
          },
          "::-webkit-scrollbar-thumb:hover": {
            backgroundColor: isDark ? "rgba(255,255,255,0.28)" : "rgba(15,23,42,0.26)",
          },
        },
      },
      MuiButton: {
        styleOverrides: {
          root: {
            borderRadius: "10px",
            boxShadow: "none",
            transition: "all 180ms cubic-bezier(0.22, 1, 0.36, 1)",
            "&:hover": { boxShadow: "none" },
          },
        },
      },
      MuiDialog: {
        styleOverrides: {
          paper: {
            borderRadius: "20px",
            backgroundImage: "none",
            outline: "none",
            "&:focus": { outline: "none" },
            "&:focus-visible": { outline: "none" },
            boxShadow: isDark
              ? "0 24px 64px rgba(0,0,0,0.65)"
              : "0 24px 64px rgba(15,23,42,0.14)",
          },
        },
      },
      MuiPaper: {
        styleOverrides: {
          root: {
            backgroundImage: "none",
          },
        },
      },
      MuiChip: {
        styleOverrides: {
          root: {
            borderRadius: "999px",
            fontWeight: 500,
          },
        },
      },
      MuiTooltip: {
        defaultProps: {
          arrow: true,
          disableInteractive: true,
          enterDelay: 320,
        },
      },
    },
  });
}

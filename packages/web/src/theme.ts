import { createTheme, type PaletteMode } from "@mui/material/styles";

export function createHandoTheme(mode: PaletteMode) {
  const isDark = mode === "dark";

  return createTheme({
    palette: {
      mode,
      primary: {
        main: isDark ? "#A8C7FA" : "#0B57D0",
        contrastText: isDark ? "#062E6F" : "#FFFFFF",
      },
      secondary: {
        main: isDark ? "#7FCFB6" : "#006A6A",
      },
      success: {
        main: isDark ? "#6DD58C" : "#146C2E",
      },
      warning: {
        main: isDark ? "#FDD663" : "#B06000",
      },
      error: {
        main: isDark ? "#F2B8B5" : "#B3261E",
      },
      background: {
        default: isDark ? "#131314" : "#F0F4F9",
        paper: isDark ? "#1E1F20" : "#FFFFFF",
      },
      text: {
        primary: isDark ? "#E3E3E3" : "#1F1F1F",
        secondary: isDark ? "#A8ABB0" : "#5F6368",
      },
      divider: isDark ? "rgba(255,255,255,0.08)" : "rgba(31,31,31,0.08)",
    },
    shape: {
      borderRadius: 14,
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
          },
          "::-webkit-scrollbar": {
            width: 6,
            height: 6,
          },
          "::-webkit-scrollbar-thumb": {
            borderRadius: 999,
            backgroundColor: isDark ? "rgba(255,255,255,0.16)" : "rgba(0,0,0,0.16)",
          },
        },
      },
      MuiButton: {
        styleOverrides: {
          root: {
            borderRadius: 999,
            boxShadow: "none",
            "&:hover": { boxShadow: "none" },
          },
        },
      },
      MuiDialog: {
        styleOverrides: {
          paper: {
            borderRadius: 24,
            backgroundImage: "none",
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
            borderRadius: 999,
            fontWeight: 500,
          },
        },
      },
    },
  });
}

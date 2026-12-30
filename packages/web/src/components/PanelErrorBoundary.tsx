import { Component, Fragment, type ErrorInfo, type ReactNode } from "react";
import { Box, Button, Drawer, Paper, Stack, Typography } from "@mui/material";
import ErrorOutlineRoundedIcon from "@mui/icons-material/ErrorOutlineRounded";
import RefreshRoundedIcon from "@mui/icons-material/RefreshRounded";
import CloseRoundedIcon from "@mui/icons-material/CloseRounded";

export interface PanelErrorBoundaryProps {
  panelNameZh: string;
  panelNameEn: string;
  isZh: boolean;
  resetKey?: string | number | null;
  variant?: "inline" | "drawer";
  onReset?: () => void;
  onClose?: () => void;
  children: ReactNode;
}

interface PanelErrorBoundaryState {
  error: Error | null;
  retryNonce: number;
}

export class PanelErrorBoundary extends Component<
  PanelErrorBoundaryProps,
  PanelErrorBoundaryState
> {
  override state: PanelErrorBoundaryState = {
    error: null,
    retryNonce: 0,
  };

  static getDerivedStateFromError(rawError: unknown): Partial<PanelErrorBoundaryState> {
    const error =
      rawError instanceof Error
        ? rawError
        : new Error(typeof rawError === "string" ? rawError : "Unexpected render exception");
    return { error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error(
      `[Hando PanelErrorBoundary: ${this.props.panelNameEn}]`,
      error,
      info.componentStack,
    );
  }

  override componentDidUpdate(prevProps: PanelErrorBoundaryProps): void {
    if (this.state.error && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ error: null });
    }
  }

  private handleReload = (): void => {
    this.setState((prev) => ({
      error: null,
      retryNonce: prev.retryNonce + 1,
    }));
    this.props.onReset?.();
  };

  private renderRecoveryCard(): ReactNode {
    const { panelNameZh, panelNameEn, isZh, onClose } = this.props;
    const errMsg =
      this.state.error?.message?.trim() ||
      (isZh ? "组件渲染发生未知错误" : "An unexpected component error occurred");

    return (
      <Box
        sx={{
          flex: 1,
          minHeight: 180,
          width: "100%",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          p: 2.5,
        }}
      >
        <Paper
          variant="outlined"
          sx={{
            maxWidth: 440,
            width: "100%",
            p: 2.5,
            borderRadius: "16px",
            borderColor: (t) =>
              t.palette.mode === "dark"
                ? "rgba(242, 139, 130, 0.28)"
                : "rgba(217, 48, 37, 0.22)",
            bgcolor: (t) =>
              t.palette.mode === "dark"
                ? "rgba(255, 255, 255, 0.025)"
                : "rgba(250, 251, 253, 0.96)",
          }}
        >
          <Stack spacing={1.5} alignItems="flex-start">
            <Stack direction="row" spacing={1.1} alignItems="center">
              <Box
                sx={{
                  width: 32,
                  height: 32,
                  borderRadius: "9px",
                  display: "grid",
                  placeItems: "center",
                  flexShrink: 0,
                  bgcolor: (t) =>
                    t.palette.mode === "dark"
                      ? "rgba(242, 139, 130, 0.14)"
                      : "rgba(217, 48, 37, 0.08)",
                  color: "error.main",
                }}
              >
                <ErrorOutlineRoundedIcon sx={{ fontSize: 18 }} />
              </Box>
              <Box minWidth={0}>
                <Typography variant="subtitle2" fontWeight={700} lineHeight={1.3}>
                  {isZh
                    ? `${panelNameZh}加载异常`
                    : `${panelNameEn} encountered an error`}
                </Typography>
                <Typography variant="caption" color="text.secondary">
                  {isZh
                    ? "该面板异常已被安全隔离，主会话与工作台不受影响"
                    : "Isolated safely — your active session and workbench remain intact"}
                </Typography>
              </Box>
            </Stack>

            <Box
              component="pre"
              sx={{
                m: 0,
                p: 1.15,
                width: "100%",
                maxHeight: 110,
                overflowY: "auto",
                borderRadius: "9px",
                bgcolor: "action.hover",
                border: "1px solid",
                borderColor: "divider",
                fontFamily: '"JetBrains Mono", monospace',
                fontSize: 11.5,
                whiteSpace: "pre-wrap",
                wordBreak: "break-word",
                color: "text.secondary",
              }}
            >
              {errMsg}
            </Box>

            <Stack direction="row" spacing={1} alignItems="center">
              <Button
                size="small"
                variant="contained"
                disableElevation
                startIcon={<RefreshRoundedIcon sx={{ fontSize: "15px !important" }} />}
                onClick={this.handleReload}
                sx={{ borderRadius: "999px", px: 1.85, fontWeight: 600, fontSize: 12 }}
              >
                {isZh ? "重新加载面板" : "Reload Panel"}
              </Button>
              {onClose && (
                <Button
                  size="small"
                  variant="outlined"
                  startIcon={<CloseRoundedIcon sx={{ fontSize: "15px !important" }} />}
                  onClick={onClose}
                  sx={{
                    borderRadius: "999px",
                    px: 1.5,
                    fontSize: 12,
                    borderColor: "divider",
                    color: "text.secondary",
                  }}
                >
                  {isZh ? "关闭" : "Close"}
                </Button>
              )}
            </Stack>
          </Stack>
        </Paper>
      </Box>
    );
  }

  override render(): ReactNode {
    if (this.state.error) {
      if (this.props.variant === "drawer") {
        return (
          <Drawer
            anchor="right"
            open
            onClose={this.props.onClose}
            slotProps={{
              paper: {
                sx: {
                  width: { xs: "100vw", sm: 480, md: 540 },
                  maxWidth: "100vw",
                  display: "flex",
                  bgcolor: "background.paper",
                },
              },
            }}
          >
            {this.renderRecoveryCard()}
          </Drawer>
        );
      }
      return this.renderRecoveryCard();
    }

    return <Fragment key={this.state.retryNonce}>{this.props.children}</Fragment>;
  }
}

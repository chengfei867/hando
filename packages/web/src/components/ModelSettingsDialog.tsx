import { useEffect, useRef, useState } from "react";
import {
  Alert,
  Avatar,
  Box,
  Button,
  Chip,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  InputBase,
  Paper,
  Stack,
  Typography,
} from "@mui/material";
import RefreshRoundedIcon from "@mui/icons-material/RefreshRounded";
import CheckRoundedIcon from "@mui/icons-material/CheckRounded";
import ArrowUpwardRoundedIcon from "@mui/icons-material/ArrowUpwardRounded";
import type { HarnessDetectionResult, HarnessId, HarnessModelConfig } from "@hando/protocol";
import { HARNESS_ACCENTS } from "../theme.js";

interface ModelSettingsDialogProps {
  open: boolean;
  harnesses: HarnessDetectionResult[];
  harnessModels: HarnessModelConfig;
  refreshing: boolean;
  onRefreshModels: () => void;
  upgradingHarnessIds?: Record<string, boolean>;
  onUpgradeHarness?: (harnessId: HarnessId) => void | Promise<void>;
  onClose: () => void;
  onSave: (next: HarnessModelConfig) => Promise<void>;
  isZh: boolean;
}

export function ModelSettingsDialog({
  open,
  harnesses,
  harnessModels,
  refreshing,
  onRefreshModels,
  upgradingHarnessIds,
  onUpgradeHarness,
  onClose,
  onSave,
  isZh,
}: ModelSettingsDialogProps) {
  const [draft, setDraft] = useState<HarnessModelConfig>({});
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const wasOpenRef = useRef(false);

  const installedHarnesses = harnesses.filter((h) => h.installed);

  // Only initialize draft when open transitions false -> true so background rescans never wipe edits
  useEffect(() => {
    if (open && !wasOpenRef.current) {
      setDraft({ ...harnessModels });
      setSaveError(null);
    }
    wasOpenRef.current = open;
  }, [open, harnessModels]);

  async function handleSave() {
    setSaving(true);
    setSaveError(null);
    try {
      await onSave(draft);
      onClose();
    } catch (err) {
      setSaveError(
        err instanceof Error && err.message
          ? err.message
          : isZh
            ? "保存模型配置失败，请检查守护进程连接。"
            : "Failed to save model settings. Please check daemon connection.",
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onClose={saving ? undefined : onClose} fullWidth maxWidth="sm">
      <DialogTitle
        component="div"
        sx={{
          pb: 1,
          display: "flex",
          alignItems: "flex-start",
          justifyContent: "space-between",
          gap: 2,
        }}
      >
        <Box>
          <Typography variant="h6" fontWeight={700} fontSize={18}>
            {isZh ? "各 Agent 模型配置" : "Agent Model Settings"}
          </Typography>
          <Typography variant="body2" color="text.secondary" sx={{ mt: 0.25 }}>
            {isZh
              ? "以下模型均实时探测自本机已接入的 Harness，点选标签即可切换。"
              : "Models are discovered live from each installed harness."}
          </Typography>
        </Box>
        <Button
          size="small"
          variant="outlined"
          startIcon={<RefreshRoundedIcon />}
          disabled={refreshing}
          onClick={onRefreshModels}
          sx={{ flexShrink: 0, height: 32 }}
        >
          {refreshing ? (isZh ? "探测中…" : "Scanning…") : isZh ? "重新探测" : "Rescan"}
        </Button>
      </DialogTitle>

      <DialogContent sx={{ pt: 1.5 }}>
        <Stack spacing={2}>
          {saveError && (
            <Alert severity="error" variant="outlined" sx={{ borderRadius: "10px", fontSize: 12.5 }}>
              {saveError}
            </Alert>
          )}

          {installedHarnesses.map((h) => {
            const acc = HARNESS_ACCENTS[h.id] ?? HARNESS_ACCENTS.custom;
            const selectedVal = draft[h.id]?.trim() || "";
            const options = h.discoveredModels ?? [];

            return (
              <Paper
                key={h.id}
                variant="outlined"
                sx={{
                  p: 2,
                  borderRadius: "14px",
                  bgcolor: (t) =>
                    t.palette.mode === "dark" ? "rgba(255,255,255,0.025)" : "#FAFBFD",
                }}
              >
                <Stack
                  direction="row"
                  alignItems="center"
                  justifyContent="space-between"
                  spacing={1.5}
                  sx={{ mb: 1.25 }}
                >
                  <Stack direction="row" spacing={1.25} alignItems="center" minWidth={0}>
                    <Avatar
                      sx={{
                        width: 28,
                        height: 28,
                        bgcolor: acc.bg,
                        color: acc.fg,
                        fontSize: 11,
                        fontWeight: 700,
                      }}
                    >
                      {acc.short}
                    </Avatar>
                    <Box minWidth={0}>
                      <Stack direction="row" spacing={0.75} alignItems="center">
                        <Typography variant="subtitle2" fontWeight={650}>
                          {h.descriptor.displayName}
                        </Typography>
                        {h.version && (
                          <Typography
                            variant="caption"
                            color="text.disabled"
                            noWrap
                            sx={{ fontSize: 11, fontFamily: '"JetBrains Mono", monospace' }}
                          >
                            {h.version}
                          </Typography>
                        )}
                      </Stack>
                      {h.modelSource && (
                        <Typography variant="caption" color="text.secondary" noWrap>
                          {h.modelSource}
                        </Typography>
                      )}
                    </Box>
                  </Stack>

                  <Stack direction="row" spacing={0.75} alignItems="center" flexShrink={0}>
                    {onUpgradeHarness && (
                      <Button
                        size="small"
                        variant="outlined"
                        disabled={Boolean(upgradingHarnessIds?.[h.id])}
                        startIcon={
                          upgradingHarnessIds?.[h.id] ? (
                            <CircularProgress size={11} thickness={5} />
                          ) : (
                            <ArrowUpwardRoundedIcon sx={{ fontSize: "13px !important" }} />
                          )
                        }
                        onClick={() => void onUpgradeHarness(h.id)}
                        sx={{
                          height: 24,
                          px: 0.95,
                          fontSize: 11,
                          borderRadius: "999px",
                          borderColor: "divider",
                        }}
                      >
                        {upgradingHarnessIds?.[h.id]
                          ? isZh
                            ? "升级中…"
                            : "Upgrading…"
                          : isZh
                            ? "升级 CLI"
                            : "Upgrade"}
                      </Button>
                    )}

                    <Chip
                      size="small"
                      label={
                        selectedVal
                          ? selectedVal
                          : h.defaultModel
                            ? `${isZh ? "默认" : "Default"} · ${h.defaultModel}`
                            : isZh
                              ? "跟随默认"
                              : "Default"
                      }
                      color={selectedVal ? "primary" : "default"}
                      variant={selectedVal ? "filled" : "outlined"}
                      sx={{
                        height: 24,
                        maxWidth: 200,
                        fontSize: 11.5,
                        fontFamily: '"JetBrains Mono", monospace',
                      }}
                    />
                  </Stack>
                </Stack>

                {/* Clickable Real Discovered Model Pills */}
                <Stack direction="row" spacing={0.75} flexWrap="wrap" useFlexGap sx={{ mb: 1.25 }}>
                  <Chip
                    size="small"
                    label={isZh ? "跟随 CLI 默认" : "CLI Default"}
                    icon={!selectedVal ? <CheckRoundedIcon sx={{ fontSize: 14 }} /> : undefined}
                    onClick={() => setDraft((prev) => ({ ...prev, [h.id as HarnessId]: "" }))}
                    color={!selectedVal ? "primary" : "default"}
                    variant={!selectedVal ? "filled" : "outlined"}
                    sx={{ height: 27, fontSize: 12 }}
                  />
                  {options.map((modelName) => {
                    const active = selectedVal === modelName;
                    return (
                      <Chip
                        key={modelName}
                        size="small"
                        label={modelName}
                        icon={active ? <CheckRoundedIcon sx={{ fontSize: 14 }} /> : undefined}
                        onClick={() =>
                          setDraft((prev) => ({ ...prev, [h.id as HarnessId]: modelName }))
                        }
                        color={active ? "primary" : "default"}
                        variant={active ? "filled" : "outlined"}
                        sx={{
                          height: 27,
                          fontSize: 11.5,
                          fontFamily: '"JetBrains Mono", monospace',
                        }}
                      />
                    );
                  })}
                </Stack>

                {/* Subtle custom model override input */}
                <Box
                  sx={{
                    display: "flex",
                    alignItems: "center",
                    px: 1.25,
                    py: 0.35,
                    borderRadius: "8px",
                    border: "1px solid",
                    borderColor: "divider",
                    bgcolor: "background.paper",
                  }}
                >
                  <InputBase
                    fullWidth
                    value={selectedVal}
                    onChange={(e) =>
                      setDraft((prev) => ({ ...prev, [h.id as HarnessId]: e.target.value }))
                    }
                    placeholder={
                      isZh
                        ? "或手动输入其他模型 ID（留空则沿用默认）…"
                        : "Or type a custom model ID…"
                    }
                    sx={{ fontSize: 12.5, fontFamily: '"JetBrains Mono", monospace' }}
                  />
                </Box>
              </Paper>
            );
          })}
        </Stack>
      </DialogContent>

      <DialogActions sx={{ px: 3, pb: 2.5, pt: 1 }}>
        <Button onClick={() => setDraft({})} color="inherit" disabled={saving} sx={{ mr: "auto" }}>
          {isZh ? "全部恢复默认" : "Reset All"}
        </Button>
        <Button onClick={onClose} color="inherit" disabled={saving}>
          {isZh ? "取消" : "Cancel"}
        </Button>
        <Button variant="contained" disabled={saving} onClick={() => void handleSave()} sx={{ px: 2.5 }}>
          {saving ? (isZh ? "保存中…" : "Saving…") : isZh ? "保存配置" : "Save"}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

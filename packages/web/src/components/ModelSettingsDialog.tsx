import { useEffect, useState } from "react";
import {
  Autocomplete,
  Avatar,
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Stack,
  TextField,
  Typography,
} from "@mui/material";
import RefreshRoundedIcon from "@mui/icons-material/RefreshRounded";
import type { HarnessDetectionResult, HarnessId, HarnessModelConfig } from "@hando/protocol";
import { HARNESS_ACCENTS } from "../theme.js";

interface ModelSettingsDialogProps {
  open: boolean;
  harnesses: HarnessDetectionResult[];
  harnessModels: HarnessModelConfig;
  refreshing: boolean;
  onRefreshModels: () => void;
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
  onClose,
  onSave,
  isZh,
}: ModelSettingsDialogProps) {
  const [draft, setDraft] = useState<HarnessModelConfig>({});
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open) {
      setDraft({ ...harnessModels });
    }
  }, [open, harnessModels]);

  async function handleSave() {
    setSaving(true);
    try {
      await onSave(draft);
      onClose();
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onClose={onClose} fullWidth maxWidth="sm">
      <DialogTitle
        sx={{
          fontWeight: 600,
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
        }}
      >
        <span>{isZh ? "各 Agent 真实模型型号配置" : "Per-Harness Model Settings"}</span>
        <Button
          size="small"
          startIcon={<RefreshRoundedIcon />}
          disabled={refreshing}
          onClick={onRefreshModels}
        >
          {refreshing ? (isZh ? "探测中…" : "Scanning…") : isZh ? "重新探测" : "Rescan"}
        </Button>
      </DialogTitle>
      <DialogContent>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 2.5 }}>
          {isZh
            ? "下方候选项均直接从你本机各 Harness 的真实配置、缓存或会话记录动态读取（也可手动输入任意模型名）；留空则沿用各工具自身的默认模型。"
            : "Options are discovered live from each harness's local config/cache/CLI. Leave blank to use the CLI default."}
        </Typography>

        <Stack spacing={2.5}>
          {harnesses.map((h) => {
            const acc = HARNESS_ACCENTS[h.id] ?? HARNESS_ACCENTS.custom;
            const value = draft[h.id] ?? "";
            const options = h.discoveredModels ?? [];
            const helperParts: string[] = [];
            if (h.defaultModel) {
              helperParts.push(
                isZh ? `CLI 当前默认：${h.defaultModel}` : `CLI default: ${h.defaultModel}`,
              );
            }
            if (h.modelSource) {
              helperParts.push(isZh ? `来源：${h.modelSource}` : `Source: ${h.modelSource}`);
            } else if (!h.installed) {
              helperParts.push(isZh ? "本机未安装该 Harness" : "Not installed locally");
            } else {
              helperParts.push(
                isZh ? "未扫描到预设列表，可直接输入模型 ID" : "No cached models; type any model ID",
              );
            }

            return (
              <Box key={h.id} sx={{ display: "flex", alignItems: "flex-start", gap: 1.5 }}>
                <Avatar
                  sx={{
                    width: 34,
                    height: 34,
                    mt: 0.4,
                    bgcolor: acc.bg,
                    color: acc.fg,
                    fontSize: 12,
                    fontWeight: 700,
                    flexShrink: 0,
                  }}
                >
                  {acc.short}
                </Avatar>

                <Autocomplete<string, false, false, true>
                  freeSolo
                  fullWidth
                  size="small"
                  options={options}
                  value={value}
                  onInputChange={(_, newInput) => {
                    setDraft((prev) => ({ ...prev, [h.id as HarnessId]: newInput }));
                  }}
                  onChange={(_, newVal) => {
                    setDraft((prev) => ({
                      ...prev,
                      [h.id as HarnessId]: typeof newVal === "string" ? newVal : "",
                    }));
                  }}
                  renderInput={(params) => (
                    <TextField
                      {...params}
                      label={`${h.descriptor.displayName} (${options.length > 0 ? (isZh ? `已探测 ${options.length} 个模型` : `${options.length} detected`) : h.descriptor.vendor})`}
                      placeholder={
                        h.defaultModel
                          ? isZh
                            ? `沿用默认 (${h.defaultModel}) 或下拉选择…`
                            : `Default (${h.defaultModel}) or select…`
                          : isZh
                            ? "沿用本地 CLI 默认或输入模型名…"
                            : "Default or type model ID…"
                      }
                      helperText={helperParts.join(" · ")}
                    />
                  )}
                />
              </Box>
            );
          })}
        </Stack>
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2.5 }}>
        <Button onClick={() => setDraft({})} color="inherit" sx={{ mr: "auto" }}>
          {isZh ? "全部恢复默认" : "Reset All"}
        </Button>
        <Button onClick={onClose} color="inherit">
          {isZh ? "取消" : "Cancel"}
        </Button>
        <Button variant="contained" disabled={saving} onClick={() => void handleSave()}>
          {saving ? (isZh ? "保存中…" : "Saving…") : isZh ? "保存配置" : "Save"}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

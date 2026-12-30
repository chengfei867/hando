import { useCallback, useEffect, useState } from "react";
import {
  Box,
  Button,
  Chip,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  IconButton,
  InputBase,
  List,
  ListItemButton,
  ListItemIcon,
  ListItemText,
  Paper,
  Stack,
  Typography,
} from "@mui/material";
import FolderOutlinedIcon from "@mui/icons-material/FolderOutlined";
import ArrowUpwardRoundedIcon from "@mui/icons-material/ArrowUpwardRounded";
import SearchRoundedIcon from "@mui/icons-material/SearchRounded";
import CheckCircleOutlineRoundedIcon from "@mui/icons-material/CheckCircleOutlineRounded";
import AccountTreeOutlinedIcon from "@mui/icons-material/AccountTreeOutlined";
import { localizeQuickRootLabel } from "../i18n.js";

interface FsListResponse {
  currentPath: string;
  parentPath: string | null;
  isGitRepo: boolean;
  directories: Array<{ name: string; path: string; isGitRepo: boolean }>;
  quickRoots: Array<{ label: string; path: string }>;
}

interface DirectoryPickerDialogProps {
  open: boolean;
  initialPath: string;
  recentWorkspaces: string[];
  onClose: () => void;
  onSelect: (path: string) => void;
  isZh: boolean;
}

function baseName(p: string): string {
  const parts = p.replace(/\/+$/, "").split("/");
  return parts[parts.length - 1] || p;
}

function parentPathOf(p: string): string | null {
  const cleaned = p.replace(/\/+$/, "");
  if (!cleaned || cleaned === "/") return null;
  const idx = cleaned.lastIndexOf("/");
  if (idx <= 0) return "/";
  return cleaned.slice(0, idx);
}

export function DirectoryPickerDialog({
  open,
  initialPath,
  recentWorkspaces,
  onClose,
  onSelect,
  isZh,
}: DirectoryPickerDialogProps) {
  const [data, setData] = useState<FsListResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [filter, setFilter] = useState("");
  const [errorKind, setErrorKind] = useState<"unreadable" | "offline" | null>(null);

  const browse = useCallback(async (targetPath?: string) => {
    setLoading(true);
    setErrorKind(null);
    setFilter("");
    try {
      const qs = targetPath ? `?path=${encodeURIComponent(targetPath)}` : "";
      const res = await fetch(`/api/fs/list${qs}`);
      if (!res.ok) {
        let candidateParent = targetPath ? parentPathOf(targetPath) : null;
        let hops = 0;
        while (candidateParent && hops < 4) {
          const parentRes = await fetch(
            `/api/fs/list?path=${encodeURIComponent(candidateParent)}`,
          );
          if (parentRes.ok) {
            setData((await parentRes.json()) as FsListResponse);
            return;
          }
          candidateParent = parentPathOf(candidateParent);
          hops += 1;
        }
        const fallback = await fetch("/api/fs/list");
        if (fallback.ok) {
          setData((await fallback.json()) as FsListResponse);
          return;
        }
        setErrorKind("unreadable");
        return;
      }
      setData((await res.json()) as FsListResponse);
    } catch {
      setErrorKind("offline");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (open) {
      void browse(initialPath);
    }
  }, [open, initialPath, browse]);

  const filteredDirs = (data?.directories ?? []).filter((d) =>
    filter.trim() ? d.name.toLowerCase().includes(filter.trim().toLowerCase()) : true,
  );

  const errorText =
    errorKind === "unreadable"
      ? isZh
        ? "无法读取该目录，请检查路径是否存在或是否有访问权限。"
        : "Unable to read directory. Please check permissions or path."
      : errorKind === "offline"
        ? isZh
          ? "加载目录列表失败，请确认本地守护进程正在运行。"
          : "Failed to load directory list. Please check daemon connection."
        : null;

  return (
    <Dialog open={open} onClose={onClose} fullWidth maxWidth="sm">
      <DialogTitle sx={{ fontWeight: 600, pb: 1 }}>
        {isZh ? "选择本地工作区目录" : "Select Workspace Directory"}
      </DialogTitle>

      <DialogContent sx={{ pt: 1 }}>
        <Stack spacing={1.75}>
          {/* Quick jumps: existing workspaces + common roots */}
          <Stack direction="row" spacing={0.75} flexWrap="wrap" useFlexGap>
            {data?.quickRoots.map((root) => (
              <Chip
                key={root.path}
                size="small"
                label={localizeQuickRootLabel(root.label, isZh)}
                variant={data.currentPath === root.path ? "filled" : "outlined"}
                color={data.currentPath === root.path ? "primary" : "default"}
                onClick={() => void browse(root.path)}
              />
            ))}
            {recentWorkspaces
              .filter((p) => !data?.quickRoots.some((r) => r.path === p))
              .slice(0, 5)
              .map((p) => (
                <Chip
                  key={p}
                  size="small"
                  icon={<FolderOutlinedIcon sx={{ fontSize: 14 }} />}
                  label={baseName(p)}
                  variant={data?.currentPath === p ? "filled" : "outlined"}
                  color={data?.currentPath === p ? "primary" : "default"}
                  onClick={() => void browse(p)}
                />
              ))}
          </Stack>

          {/* Current path + Up button + filter */}
          <Paper
            variant="outlined"
            sx={{
              display: "flex",
              alignItems: "center",
              gap: 1,
              px: 1,
              py: 0.5,
              borderRadius: "10px",
              bgcolor: "action.hover",
            }}
          >
            <IconButton
              size="small"
              disabled={!data?.parentPath || loading}
              onClick={() => data?.parentPath && void browse(data.parentPath)}
              title={isZh ? "返回上一级" : "Parent directory"}
            >
              <ArrowUpwardRoundedIcon fontSize="small" />
            </IconButton>

            <Typography
              variant="body2"
              noWrap
              sx={{
                flex: 1,
                fontFamily: '"JetBrains Mono", monospace',
                fontSize: 12.5,
                color: "text.primary",
              }}
            >
              {data?.currentPath ?? initialPath}
            </Typography>

            {data?.isGitRepo && (
              <Chip
                size="small"
                icon={<AccountTreeOutlinedIcon sx={{ fontSize: 13 }} />}
                label="Git"
                color="success"
                variant="outlined"
                sx={{ height: 22, fontSize: 11 }}
              />
            )}
          </Paper>

          <Box
            sx={{
              display: "flex",
              alignItems: "center",
              gap: 0.75,
              px: 1.25,
              py: 0.4,
              borderRadius: "10px",
              border: "1px solid",
              borderColor: "divider",
            }}
          >
            <SearchRoundedIcon sx={{ fontSize: 16, color: "text.secondary" }} />
            <InputBase
              fullWidth
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder={isZh ? "搜索当前目录下的文件夹…" : "Filter folders…"}
              sx={{ fontSize: 13 }}
            />
          </Box>

          <Paper
            variant="outlined"
            sx={{
              height: 260,
              overflowY: "auto",
              borderRadius: "12px",
            }}
          >
            {loading ? (
              <Stack alignItems="center" justifyContent="center" sx={{ height: "100%" }}>
                <CircularProgress size={24} />
              </Stack>
            ) : errorText ? (
              <Typography variant="body2" color="error" sx={{ p: 2 }}>
                {errorText}
              </Typography>
            ) : filteredDirs.length === 0 ? (
              <Typography variant="body2" color="text.secondary" sx={{ p: 3, textAlign: "center" }}>
                {isZh ? "当前目录下没有子文件夹，可直接点下方「选择当前目录」。" : "No subdirectories."}
              </Typography>
            ) : (
              <List dense disablePadding>
                {filteredDirs.map((dir) => (
                  <ListItemButton
                    key={dir.path}
                    onClick={() => void browse(dir.path)}
                    sx={{ py: 0.75, px: 1.5 }}
                  >
                    <ListItemIcon sx={{ minWidth: 32 }}>
                      <FolderOutlinedIcon
                        fontSize="small"
                        color={dir.isGitRepo ? "primary" : "action"}
                      />
                    </ListItemIcon>
                    <ListItemText
                      primary={dir.name}
                      primaryTypographyProps={{ fontSize: 13.5, fontWeight: dir.isGitRepo ? 600 : 400 }}
                    />
                    {dir.isGitRepo && (
                      <Chip
                        size="small"
                        label="Git"
                        variant="outlined"
                        sx={{ height: 20, fontSize: 10.5 }}
                      />
                    )}
                  </ListItemButton>
                ))}
              </List>
            )}
          </Paper>
        </Stack>
      </DialogContent>

      <DialogActions sx={{ px: 3, pb: 2.25, pt: 1 }}>
        <Button onClick={onClose} color="inherit">
          {isZh ? "取消" : "Cancel"}
        </Button>
        <Button
          variant="contained"
          startIcon={<CheckCircleOutlineRoundedIcon />}
          disabled={!data?.currentPath}
          onClick={() => {
            if (data?.currentPath) {
              onSelect(data.currentPath);
              onClose();
            }
          }}
        >
          {isZh ? "选择当前目录" : "Select This Folder"}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

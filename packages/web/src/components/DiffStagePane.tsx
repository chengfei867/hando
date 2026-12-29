import { Box, Chip, IconButton, Paper, Stack, Tooltip, Typography } from "@mui/material";
import RefreshRoundedIcon from "@mui/icons-material/RefreshRounded";
import AccountTreeRoundedIcon from "@mui/icons-material/AccountTreeRounded";

export interface GitSnapshotData {
  repoPath: string;
  branch?: string;
  headCommit?: string;
  changedFiles: string[];
  diffStat?: string;
  diffPreview?: string;
}

interface DiffStagePaneProps {
  git: GitSnapshotData | null;
  worktreePath?: string;
  onRefresh: () => void;
  isZh: boolean;
}

export function DiffStagePane({ git, worktreePath, onRefresh, isZh }: DiffStagePaneProps) {
  const diffLines = git?.diffPreview ? git.diffPreview.split("\n") : [];

  return (
    <Box sx={{ display: "flex", flexDirection: "column", height: "100%", gap: 1.5, overflow: "auto" }}>
      <Stack direction="row" alignItems="center" justifyContent="space-between" spacing={1}>
        <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap" useFlexGap>
          <Chip
            size="small"
            icon={<AccountTreeRoundedIcon />}
            label={git?.branch ?? "main"}
            variant="outlined"
          />
          {git?.headCommit && (
            <Chip
              size="small"
              label={git.headCommit}
              sx={{ fontFamily: '"JetBrains Mono", monospace' }}
            />
          )}
          {worktreePath && (
            <Chip
              size="small"
              color="primary"
              variant="outlined"
              label={isZh ? "独立 Worktree" : "Worktree"}
            />
          )}
        </Stack>
        <Tooltip title={isZh ? "刷新 Git 变更" : "Refresh git status"}>
          <IconButton size="small" onClick={onRefresh}>
            <RefreshRoundedIcon fontSize="small" />
          </IconButton>
        </Tooltip>
      </Stack>

      <Paper variant="outlined" sx={{ p: 2, borderRadius: "12px" }}>
        <Typography variant="subtitle2" gutterBottom>
          {isZh
            ? `未提交变更文件 (${git?.changedFiles.length ?? 0})`
            : `Changed Files (${git?.changedFiles.length ?? 0})`}
        </Typography>
        {git && git.changedFiles.length > 0 ? (
          <Stack spacing={0.75}>
            {git.changedFiles.map((file) => (
              <Typography
                key={file}
                variant="body2"
                sx={{
                  fontFamily: '"JetBrains Mono", monospace',
                  fontSize: 12,
                  px: 1.25,
                  py: 0.5,
                  borderRadius: 1.5,
                  bgcolor: "action.hover",
                }}
              >
                {file}
              </Typography>
            ))}
          </Stack>
        ) : (
          <Typography variant="body2" color="text.secondary">
            {isZh ? "当前工作树干净，暂无未提交改动。" : "Working tree is clean."}
          </Typography>
        )}
      </Paper>

      {diffLines.length > 0 && (
        <Paper
          variant="outlined"
          sx={{
            p: 1.5,
            borderRadius: "12px",
            flex: 1,
            overflow: "auto",
            bgcolor: (theme) => (theme.palette.mode === "dark" ? "#111318" : "#FAFBFD"),
          }}
        >
          <Box
            component="pre"
            sx={{
              m: 0,
              fontFamily: '"JetBrains Mono", monospace',
              fontSize: 11.5,
              lineHeight: 1.55,
              whiteSpace: "pre-wrap",
              wordBreak: "break-word",
            }}
          >
            {diffLines.map((line, i) => {
              const isAdd = line.startsWith("+") && !line.startsWith("+++");
              const isDel = line.startsWith("-") && !line.startsWith("---");
              const isHunk = line.startsWith("@@");
              return (
                <Box
                  key={i}
                  component="div"
                  sx={{
                    px: 0.75,
                    bgcolor: isAdd
                      ? "rgba(20, 108, 46, 0.14)"
                      : isDel
                        ? "rgba(179, 38, 30, 0.14)"
                        : isHunk
                          ? "rgba(11, 87, 208, 0.10)"
                          : "transparent",
                    color: isAdd
                      ? "success.main"
                      : isDel
                        ? "error.main"
                        : isHunk
                          ? "primary.main"
                          : "text.primary",
                  }}
                >
                  {line || " "}
                </Box>
              );
            })}
          </Box>
        </Paper>
      )}
    </Box>
  );
}

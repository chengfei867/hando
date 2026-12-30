export interface PromptTemplateVariables {
  branch?: string;
  workspace?: string;
  changedFiles?: readonly string[];
  isZh?: boolean;
}

/**
 * Extract leading `/command` token when text starts with `/` on a single line
 * and the caret (or entire string) is on that leading command token.
 *
 * Returns `null` immediately if the token after the leading `/` contains another `/`
 * (e.g. `/Users/chengfei08/foo.ts`, `/etc/hosts`, or `//comment`), so pasting Unix file
 * paths never triggers the `/` template menu.
 */
export function detectSlashToken(
  text: string,
  caretPos: number | null | undefined,
): { token: string; remainder: string } | null {
  if (!text.startsWith("/") || text.includes("\n")) return null;
  const firstSpace = text.indexOf(" ");
  let token: string;
  let remainder: string;

  if (firstSpace === -1) {
    token = text.slice(1);
    remainder = "";
  } else {
    const pos = caretPos ?? text.length;
    if (pos > firstSpace) {
      return null;
    }
    token = text.slice(1, firstSpace);
    remainder = text.slice(firstSpace + 1);
  }

  if (token.includes("/")) {
    return null;
  }

  return { token, remainder };
}

/**
 * Replaces lightweight dynamic placeholders `{{branch}}`, `{{workspace}}`,
 * and `{{changed_files}}` when applying a prompt template.
 */
export function interpolatePromptTemplate(
  templateContent: string,
  vars: PromptTemplateVariables = {},
): string {
  if (!templateContent || !templateContent.includes("{{")) {
    return templateContent;
  }

  const branchVal = vars.branch?.trim() || "main";
  const workspaceVal = vars.workspace?.trim() || ".";
  const files = (vars.changedFiles ?? []).map((f) => f.trim()).filter(Boolean);
  const changedFilesVal =
    files.length > 0
      ? files.join(", ")
      : vars.isZh
        ? "(无未提交变更)"
        : "(no uncommitted changes)";

  return templateContent.replace(
    /\{\{\s*(branch|workspace|changed_files)\s*\}\}/g,
    (_match, key: string) => {
      if (key === "branch") return branchVal;
      if (key === "workspace") return workspaceVal;
      if (key === "changed_files") return changedFilesVal;
      return _match;
    },
  );
}

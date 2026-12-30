import { createContext, useContext } from "react";

export type OpenFileLinkHandler = (
  targetPath: string,
  startLine?: number,
  endLine?: number,
) => void;

export type OpenCommitShaHandler = (sha: string) => void;

export interface FileLinkContextValue {
  onOpenFileLink?: OpenFileLinkHandler;
  onOpenCommitSha?: OpenCommitShaHandler;
}

export const FileLinkContext = createContext<FileLinkContextValue>({});

export function useFileLinkContext(): FileLinkContextValue {
  return useContext(FileLinkContext);
}

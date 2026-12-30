import { createContext, useContext } from "react";

export type OpenFileLinkHandler = (
  targetPath: string,
  startLine?: number,
  endLine?: number,
) => void;

export interface FileLinkContextValue {
  onOpenFileLink?: OpenFileLinkHandler;
}

export const FileLinkContext = createContext<FileLinkContextValue>({});

export function useFileLinkContext(): FileLinkContextValue {
  return useContext(FileLinkContext);
}

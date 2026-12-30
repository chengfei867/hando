export interface ImeKeyEventLike {
  isComposing?: boolean;
  keyCode?: number;
  nativeEvent?: {
    isComposing?: boolean;
    keyCode?: number;
  };
}

/**
 * Cross-browser CJK IME composition check (including Safari where `keyCode === 229`
 * can remain set on the composition-confirming keydown event even if `isComposing` flipped false).
 */
export function isImeComposing(e: ImeKeyEventLike): boolean {
  return Boolean(
    e.nativeEvent?.isComposing ||
      e.nativeEvent?.keyCode === 229 ||
      e.isComposing ||
      e.keyCode === 229,
  );
}

export function isMacPlatform(nav?: {
  platform?: string;
  userAgent?: string;
}): boolean {
  const target =
    nav ?? (typeof navigator !== "undefined" ? navigator : undefined);
  if (!target) return false;
  const platform = target.platform ?? "";
  const ua = target.userAgent ?? "";
  return /Mac|iPhone|iPod|iPad/i.test(platform) || /Macintosh|Mac OS X/i.test(ua);
}

export function isEditableElement(target: EventTarget | null): boolean {
  if (!target || typeof Element === "undefined" || !(target instanceof Element)) {
    return false;
  }
  if (
    target.closest(
      'input, textarea, select, [contenteditable="true"], [contenteditable=""], .xterm',
    )
  ) {
    return true;
  }
  if ("isContentEditable" in target && (target as HTMLElement).isContentEditable) {
    return true;
  }
  return false;
}

export interface FindKeyEventLike {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  target: EventTarget | null;
}

/**
 * Platform-aware `⌘F` (macOS) / `Ctrl+F` (Windows/Linux) check that never hijacks
 * macOS Cocoa `Ctrl+F` (caret forward 1 char inside editable text fields) or `Cmd+Ctrl+F` (macOS fullscreen).
 */
export function isFindKeyShortcut(
  e: FindKeyEventLike,
  nav?: { platform?: string; userAgent?: string },
): boolean {
  if (e.shiftKey || e.altKey || e.key.toLowerCase() !== "f") {
    return false;
  }
  const isMac = isMacPlatform(nav);
  const inEditable = isEditableElement(e.target);
  return (
    (e.metaKey && !e.ctrlKey) ||
    (e.ctrlKey && !e.metaKey && !(isMac && inEditable))
  );
}

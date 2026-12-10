import * as React from "react";
import * as Schema from "effect/Schema";
import {
  COMPOSER_CONTEXT_CLIPBOARD_MIME,
  encodeComposerContextClipboardHtml,
} from "@t3tools/shared/composerContextClipboard";
import { focusedThreadPopoutWindow } from "../threadPopoutStore";

export class ClipboardApiUnavailableError extends Schema.TaggedError<ClipboardApiUnavailableError>()(
  "ClipboardApiUnavailableError",
  {
    target: Schema.String,
  },
) {
  override get message(): string {
    return `Clipboard API is unavailable while copying ${this.target}.`;
  }
}

export class ClipboardWriteError extends Schema.TaggedError<ClipboardWriteError>()(
  "ClipboardWriteError",
  {
    target: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to copy ${this.target} to the clipboard.`;
  }
}

export class ClipboardReadUnavailableError extends Schema.TaggedError<ClipboardReadUnavailableError>()(
  "ClipboardReadUnavailableError",
  {
    target: Schema.String,
  },
) {
  override get message(): string {
    return `Clipboard API is unavailable while reading ${this.target}.`;
  }
}

export class ClipboardReadError extends Schema.TaggedError<ClipboardReadError>()(
  "ClipboardReadError",
  {
    target: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to read ${this.target} from the clipboard.`;
  }
}

function clipboardOwnerWindow(): Window | null {
  return focusedThreadPopoutWindow() ?? (typeof window === "undefined" ? null : window);
}

function isBlobConstructor(value: unknown): value is typeof Blob {
  return typeof value === "function";
}

function isClipboardItemConstructor(value: unknown): value is typeof ClipboardItem {
  return typeof value === "function";
}

/** Copy fallback for remote web pages served over plain HTTP. */
function writeTextWithExecCommand(
  ownerWindow: Window,
  value: string,
  extraFlavors?: Readonly<Record<string, string>>,
): boolean {
  const document = ownerWindow.document;
  if (typeof document.execCommand !== "function") return false;

  const textarea = document.createElement("textarea");
  textarea.value = value;
  textarea.setAttribute("readonly", "");
  textarea.setAttribute("aria-hidden", "true");
  textarea.style.position = "fixed";
  textarea.style.top = "0";
  textarea.style.left = "0";
  textarea.style.opacity = "0";
  textarea.style.fontSize = "16px";

  const previouslyFocused = document.activeElement;
  const copy = (event: ClipboardEvent) => {
    if (!extraFlavors || !event.clipboardData) return;
    event.clipboardData.setData("text/plain", value);
    for (const [type, data] of Object.entries(extraFlavors))
      event.clipboardData.setData(type, data);
    event.preventDefault();
  };
  document.body.appendChild(textarea);
  textarea.addEventListener("copy", copy);
  try {
    textarea.focus({ preventScroll: true });
    textarea.select();
    textarea.setSelectionRange(0, value.length);
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    textarea.removeEventListener("copy", copy);
    textarea.remove();
    const restoreFocus = (previouslyFocused as { focus?: unknown } | null)?.focus;
    if (typeof restoreFocus === "function") {
      restoreFocus.call(previouslyFocused);
    }
  }
}

export async function writeTextToClipboard(
  value: string,
  target = "text",
  extraFlavors?: Readonly<Record<string, string>>,
) {
  const ownerWindow = clipboardOwnerWindow();
  if (!ownerWindow) {
    throw new ClipboardApiUnavailableError({
      target,
    });
  }

  if (!value) return false;
  if (extraFlavors) {
    extraFlavors = Object.fromEntries(
      Object.entries(extraFlavors).filter(([type]) => type !== "text/plain"),
    );
  }
  const contextFragment = extraFlavors?.[COMPOSER_CONTEXT_CLIPBOARD_MIME];
  if (contextFragment)
    extraFlavors = {
      ...extraFlavors,
      // A caller that already built rich HTML keeps it; the escaped `<pre>` is only a fallback.
      "text/html": encodeComposerContextClipboardHtml(
        value,
        contextFragment,
        extraFlavors?.["text/html"],
      ),
    };

  const clipboard = ownerWindow.navigator.clipboard;
  if (!clipboard?.writeText) {
    if (writeTextWithExecCommand(ownerWindow, value, extraFlavors)) return true;
    throw new ClipboardApiUnavailableError({
      target,
    });
  }

  try {
    // Custom flavors need ClipboardItem; when it is missing or refuses the type, plain text
    // still lands so the copy never silently fails.
    const clipboardItemValue: unknown = Reflect.get(ownerWindow, "ClipboardItem");
    const blobValue: unknown = Reflect.get(ownerWindow, "Blob");
    const ClipboardItemConstructor = isClipboardItemConstructor(clipboardItemValue)
      ? clipboardItemValue
      : null;
    const BlobConstructor = isBlobConstructor(blobValue) ? blobValue : null;
    if (extraFlavors && ClipboardItemConstructor && BlobConstructor && clipboard.write) {
      try {
        await clipboard.write([
          new ClipboardItemConstructor({
            "text/plain": new BlobConstructor([value], { type: "text/plain" }),
            ...Object.fromEntries(
              Object.entries(extraFlavors).map(([type, data]) => [
                type,
                new BlobConstructor([data], { type }),
              ]),
            ),
          }),
        ]);
        return true;
      } catch {
        // Safari/native bridges may accept HTML but reject Chromium's custom web flavor.
        const html = extraFlavors["text/html"];
        if (html) {
          try {
            await clipboard.write([
              new ClipboardItemConstructor({
                "text/plain": new BlobConstructor([value], { type: "text/plain" }),
                "text/html": new BlobConstructor([html], { type: "text/html" }),
              }),
            ]);
            return true;
          } catch {
            // Plain text still makes unavailable references visible to the receiver.
          }
        }
      }
    }
    await clipboard.writeText(value);
    return true;
  } catch (cause) {
    throw new ClipboardWriteError({
      target,
      cause,
    });
  }
}

export async function readTextFromClipboard(target = "text"): Promise<string> {
  const ownerWindow = clipboardOwnerWindow();
  const clipboard = ownerWindow?.navigator.clipboard;
  if (!clipboard?.readText) {
    throw new ClipboardReadUnavailableError({
      target,
    });
  }

  try {
    return await clipboard.readText();
  } catch (cause) {
    throw new ClipboardReadError({
      target,
      cause,
    });
  }
}

export function useCopyToClipboard<TContext = void>({
  timeout = 2000,
  target = "text",
  onCopy,
  onError,
  extraFlavors,
}: {
  timeout?: number;
  target?: string;
  onCopy?: (ctx: TContext) => void;
  onError?: (error: Error, ctx: TContext) => void;
  extraFlavors?: Readonly<Record<string, string>>;
} = {}): { copyToClipboard: (value: string, ctx: TContext) => void; isCopied: boolean } {
  const [isCopied, setIsCopied] = React.useState(false);
  const timeoutIdRef = React.useRef<NodeJS.Timeout | null>(null);
  const onCopyRef = React.useRef(onCopy);
  const onErrorRef = React.useRef(onError);
  const targetRef = React.useRef(target);
  const timeoutRef = React.useRef(timeout);

  onCopyRef.current = onCopy;
  onErrorRef.current = onError;
  const extraFlavorsRef = React.useRef(extraFlavors);
  targetRef.current = target;
  timeoutRef.current = timeout;
  extraFlavorsRef.current = extraFlavors;

  const copyToClipboard = React.useCallback((value: string, ctx: TContext): void => {
    void writeTextToClipboard(value, targetRef.current, extraFlavorsRef.current).then(
      (didCopy) => {
        if (!didCopy) return;
        if (timeoutIdRef.current) {
          clearTimeout(timeoutIdRef.current);
        }
        setIsCopied(true);

        onCopyRef.current?.(ctx);

        if (timeoutRef.current !== 0) {
          timeoutIdRef.current = setTimeout(() => {
            setIsCopied(false);
            timeoutIdRef.current = null;
          }, timeoutRef.current);
        }
      },
      (error) => {
        console.error(error);
        onErrorRef.current?.(error, ctx);
      },
    );
  }, []);

  // Cleanup timeout on unmount
  React.useEffect(() => {
    return (): void => {
      if (timeoutIdRef.current) {
        clearTimeout(timeoutIdRef.current);
      }
    };
  }, []);

  return { copyToClipboard, isCopied };
}

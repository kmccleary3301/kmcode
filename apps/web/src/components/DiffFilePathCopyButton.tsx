import { formatFilePathForClipboard } from "@t3tools/client-runtime/media-actions";
import { useGT } from "gt-react";
import { Check, Copy } from "lucide";
import { useRef } from "react";
import { MorphIcon } from "./MorphIcon";
import { useCopyToClipboard } from "../hooks/useCopyToClipboard";
import { ANCHORED_COPY_TOAST_TIMEOUT_MS, showAnchoredCopyErrorToast } from "./ui/anchoredCopyToast";
import { Button } from "./ui/button";
import { SharedTooltipTrigger } from "./ui/shared-tooltip";

export function DiffFilePathCopyButton({
  filePath,
  workspaceRoot,
}: {
  filePath: string;
  workspaceRoot: string | undefined;
}) {
  const gt = useGT();
  const ref = useRef<HTMLButtonElement>(null);
  const { copyToClipboard, isCopied } = useCopyToClipboard<void>({
    onError: (error) => showAnchoredCopyErrorToast(ref, error),
    timeout: ANCHORED_COPY_TOAST_TIMEOUT_MS,
  });

  return (
    <SharedTooltipTrigger
      render={
        <Button
          ref={ref}
          size="icon-micro"
          variant="ghost-muted"
          aria-label={gt`Copy file path`}
          onClick={() =>
            copyToClipboard(formatFilePathForClipboard(filePath, workspaceRoot), undefined)
          }
        />
      }
      label={
        <>
          <p>{isCopied ? gt`Copied` : gt`Copy path`}</p>
        </>
      }
    >
      <MorphIcon
        className={isCopied ? "size-3 text-success" : "size-3"}
        icon={isCopied ? Check : Copy}
      />
    </SharedTooltipTrigger>
  );
}

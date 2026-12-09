import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ResolvedKeybindingsConfig } from "@t3tools/contracts";
import type { KeyboardEvent } from "react";

import { isProjectPinShortcut } from "../components/ProjectPinButton";
import { toastManager } from "../components/ui/toast";
import { environmentCatalog } from "../connection/catalog";
import { useAtomCommand } from "../state/use-atom-command";

export function isPinnedSectionBoundary<T>(
  items: ReadonlyArray<T>,
  index: number,
  isPinned: (item: T) => boolean,
): boolean {
  if (index <= 0 || isPinned(items[index]!)) return false;
  for (let i = 0; i < index; i += 1) {
    if (!isPinned(items[i]!)) return false;
  }
  return true;
}

export function handleHighlightedPinKeyDown<T>(
  event: KeyboardEvent<HTMLElement>,
  keybindings: ResolvedKeybindingsConfig,
  items: ReadonlyArray<T>,
  getId: (item: T) => string,
  onToggle: (item: T) => void,
): void {
  if (!isProjectPinShortcut(event, keybindings)) return;
  const highlighted = event.currentTarget.querySelector<HTMLElement>(
    "[data-highlighted][data-pin-item-id]",
  );
  const itemId = highlighted?.dataset.pinItemId;
  const item = itemId ? items.find((candidate) => getId(candidate) === itemId) : undefined;
  if (!item) return;
  event.preventDefault();
  event.stopPropagation();
  onToggle(item);
}

export function useSetEnvironmentPinned() {
  const setPinned = useAtomCommand(environmentCatalog.setPinned, { reportFailure: false });
  return (environmentId: EnvironmentId, pinned: boolean) => {
    void setPinned({ environmentId, pinned }).then((result) => {
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: pinned ? "Could not pin environment" : "Could not unpin environment",
          description:
            error instanceof Error
              ? error.message
              : pinned
                ? "Failed to pin the environment."
                : "Failed to unpin the environment.",
        });
      }
    });
  };
}

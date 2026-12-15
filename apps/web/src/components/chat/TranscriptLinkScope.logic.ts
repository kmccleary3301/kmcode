import { normalizePinnedThreadUrl } from "@t3tools/contracts";

import type { ResolvedPinnedThreadLink } from "~/pinnedThreadLinks";

export interface TranscriptLinkPermissions {
  readonly links: ReadonlyArray<ResolvedPinnedThreadLink>;
  readonly canPersistToServer: boolean;
  readonly canEdit: boolean;
}

export type TranscriptPinAction = "pin-link" | "unpin-link";

export function transcriptPinAction(
  context: TranscriptLinkPermissions | null,
  href: string | null | undefined,
): TranscriptPinAction | null {
  const url = normalizePinnedThreadUrl(href);
  if (context === null || url === null) return null;
  const existing = context.links.find((link) => link.url === url);
  if (existing === undefined) return context.canEdit ? "pin-link" : null;
  return existing.storage === "local" || context.canPersistToServer ? "unpin-link" : null;
}

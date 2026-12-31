import type { AssetResource, EnvironmentId } from "@t3tools/contracts";
import { use, useState } from "react";

import { useAssetUrlRefresh, useAssetUrlState } from "~/assets/assetUrls";
import { observeIntersection } from "~/lib/observeIntersection";

import { WorkspaceMutationIdContext } from "../chat/ChatMarkdownMedia";

import { AudioPreview } from "./AudioPreview";
import { useVoiceSource } from "./voiceWaveform";

export function InlineAudioPreview(props: {
  readonly name: string;
  readonly environmentId?: EnvironmentId | undefined;
  readonly resource?: AssetResource | undefined;
  readonly voiceDuration?: number | null;
  readonly file?: File | null;
  readonly onRemove?: (() => void) | undefined;
  readonly src?: string | undefined;
  readonly copyMarkdown?: string;
  readonly onOpen?: (() => void) | undefined;
  readonly variant?: "chip" | "bubble";
  readonly workspaceMutationId?: string | null | undefined;
}) {
  const [visible, setVisible] = useState(typeof IntersectionObserver === "undefined");
  const threadWorkspaceMutationId = use(WorkspaceMutationIdContext);
  const workspaceMutationId = props.workspaceMutationId ?? threadWorkspaceMutationId;
  const resource = props.resource;
  const refresh = useAssetUrlRefresh(props.environmentId ?? null, resource ?? null);
  const asset = useAssetUrlState(
    visible ? (props.environmentId ?? null) : null,
    visible ? (resource ?? null) : null,
    // Its own revision, so opening the file preview still re-mints and the chip sees a file
    // replaced outside a turn.
    workspaceMutationId !== undefined &&
      (resource?._tag === "media-file" ||
        resource?._tag === "workspace-file" ||
        resource?._tag === "draft-workspace-file")
      ? JSON.stringify(["inline-audio", workspaceMutationId])
      : undefined,
  );
  const fileRevision = asset._tag === "Success" ? asset.fileRevision : undefined;
  // A replaced file gets a new revision; it goes in the URL since two mints in the same
  // millisecond sign identical URLs.
  const src = !visible
    ? undefined
    : asset._tag !== "Success"
      ? props.src
      : fileRevision === undefined
        ? asset.url
        : `${asset.url}${asset.url.includes("?") ? "&" : "?"}file-revision=${encodeURIComponent(fileRevision)}`;
  const source = useVoiceSource(props.name, props.voiceDuration, props.file, src);
  const failed = asset._tag === "Failure" && !source.url;

  const observe = (element: HTMLSpanElement) => {
    if (visible) return;
    return observeIntersection(element, (entry) => {
      if (entry.isIntersecting) setVisible(true);
    });
  };

  return (
    <span
      ref={observe}
      data-markdown-copy={props.copyMarkdown}
      className="inline-flex max-w-full align-middle"
    >
      <AudioPreview
        compact
        voice={
          props.voiceDuration
            ? { duration: props.voiceDuration, peaks: source.peaks, remove: props.onRemove }
            : undefined
        }
        variant={props.variant ?? "chip"}
        name={props.name}
        src={source.url ?? ""}
        revision={
          props.resource
            ? JSON.stringify([props.environmentId, props.resource, fileRevision ?? null])
            : (props.src ?? null)
        }
        failed={failed}
        onOpen={props.onOpen}
        onRetry={resource ? refresh : undefined}
      />
    </span>
  );
}

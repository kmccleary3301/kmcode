import {
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  type EnvironmentId,
  type ThreadId,
} from "@t3tools/contracts";
import { create } from "zustand";
import { type ComposerThreadTarget, DraftId, useComposerDraftStore } from "./composerDraftStore";
import { releaseDraftAttachments } from "./lib/attachmentUploadQueue";

export function questionAttachmentDraftPrefix(
  environmentId: EnvironmentId,
  threadId: ThreadId,
): string {
  return `${encodeURIComponent(JSON.stringify(environmentId))}:question-${encodeURIComponent(JSON.stringify(threadId))}-`;
}

export function questionAttachmentDraftId(
  environmentId: EnvironmentId,
  threadId: ThreadId,
  requestId: string,
  questionId: string,
): DraftId {
  return DraftId.make(
    `${questionAttachmentDraftPrefix(environmentId, threadId)}${encodeURIComponent(JSON.stringify([requestId, questionId]))}`,
  );
}

export const useQuestionAttachmentPreparation = create<{ counts: Record<string, number> }>(() => ({
  counts: {},
}));

/** Count both staged files and in-flight preparation against the shared question limit. */
export function countQuestionAttachments(keys: ReadonlyArray<DraftId>): number {
  const store = useComposerDraftStore.getState();
  const { counts } = useQuestionAttachmentPreparation.getState();
  return keys.reduce((total, key) => {
    const draft = store.getComposerDraft(key);
    return total + (draft?.images.length ?? 0) + (draft?.files.length ?? 0) + (counts[key] ?? 0);
  }, 0);
}

export function changeQuestionAttachmentPreparation(key: DraftId, delta: number): void {
  useQuestionAttachmentPreparation.setState((state) =>
    delta < 0 && !(key in state.counts)
      ? state
      : {
          counts: { ...state.counts, [key]: Math.max(0, (state.counts[key] ?? 0) + delta) },
        },
  );
}

export function clearQuestionAttachmentDraft(key: DraftId): void {
  const store = useComposerDraftStore.getState();
  const draft = store.getComposerDraft(key);
  if (draft) {
    releaseDraftAttachments([...draft.images, ...draft.files]);
    for (const image of draft.images) {
      if (image.previewUrl.startsWith("blob:")) URL.revokeObjectURL(image.previewUrl);
    }
  }
  store.clearComposerContent(key);
  useQuestionAttachmentPreparation.setState(({ counts }) => {
    const next = { ...counts };
    delete next[key];
    return { counts: next };
  });
}

function countDraftAttachments(draft: ComposerThreadTarget): number {
  const current = useComposerDraftStore.getState().getComposerDraft(draft);
  const preparing =
    typeof draft === "string"
      ? (useQuestionAttachmentPreparation.getState().counts[draft] ?? 0)
      : 0;
  return (current?.images.length ?? 0) + (current?.files.length ?? 0) + preparing;
}

/**
 * Moves a draft's files and images (only `ids`, when given) to another draft and returns the
 * ids that arrived. One the destination has no room for, or already holds a copy of, is
 * released. Thread chips stay behind: an answer restored later still references them.
 */
export function moveDraftAttachments(
  from: ComposerThreadTarget,
  to: ComposerThreadTarget,
  ids?: ReadonlySet<string>,
): string[] {
  const store = useComposerDraftStore.getState();
  const draft = store.getComposerDraft(from);
  const wanted = ({ id }: { readonly id: string }) => ids === undefined || ids.has(id);
  const images = draft?.images.filter(wanted) ?? [];
  const files = draft?.files.filter(wanted) ?? [];
  const attachments = [...images, ...files];
  if (!draft || attachments.length === 0) return [];
  store.addImages(to, images);
  store.addFiles(to, files);
  const destination = useComposerDraftStore.getState().getComposerDraft(to);
  const arrived = new Set(
    [...(destination?.images ?? []), ...(destination?.files ?? [])].map(({ id }) => id),
  );
  // Only a mounted composer re-serializes images, so carry their saved copies for a reload.
  const destinationPersistedIds = new Set(
    (destination?.persistedAttachments ?? []).map((attachment) => attachment.id),
  );
  const carriedPersisted = draft.persistedAttachments.filter(
    (attachment) => arrived.has(attachment.id) && !destinationPersistedIds.has(attachment.id),
  );
  if (carriedPersisted.length > 0 && destination) {
    void store.syncPersistedAttachments(to, [
      ...destination.persistedAttachments,
      ...carriedPersisted,
    ]);
  }
  releaseDraftAttachments(attachments.filter(({ id }) => !arrived.has(id)));
  store.removeMovedAttachments(from, new Set(attachments.map(({ id }) => id)));
  return attachments.filter(({ id }) => arrived.has(id)).map(({ id }) => id);
}

/**
 * An option replaced the question's custom answer, which can be attachments alone, so they
 * leave the question for `target`; left behind, they would be sent with the option. A
 * destination without room for all of them would release the rest, so nothing moves: null.
 */
export function setQuestionAttachmentsAside(
  key: DraftId,
  target: ComposerThreadTarget,
): string[] | null {
  const moving = countDraftAttachments(key);
  if (countDraftAttachments(target) + moving > PROVIDER_SEND_TURN_MAX_ATTACHMENTS) {
    return null;
  }
  // Downloads/compressions in flight hold this slot too; without it they no longer land on the question.
  useQuestionAttachmentPreparation.setState(({ counts }) => {
    const next = { ...counts };
    delete next[key];
    return { counts: next };
  });
  return moveDraftAttachments(key, target);
}

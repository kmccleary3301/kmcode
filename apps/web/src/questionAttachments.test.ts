import {
  ApprovalRequestId,
  EnvironmentId,
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  ThreadId,
} from "@t3tools/contracts";
import { beforeEach, expect, it, vi } from "vite-plus/test";
import { useComposerDraftStore } from "./composerDraftStore";
import {
  questionAttachmentDraftId,
  countQuestionAttachments,
  questionAttachmentDraftPrefix,
  changeQuestionAttachmentPreparation,
  clearQuestionAttachmentDraft,
  moveDraftAttachments,
  setQuestionAttachmentsAside,
  useQuestionAttachmentPreparation,
} from "./questionAttachments";

const release = vi.hoisted(() => vi.fn());
vi.mock("./lib/attachmentUploadQueue", () => ({ releaseDraftAttachments: release }));
const environmentId = EnvironmentId.make("environment-1");
const threadId = ThreadId.make("thread-1");
const requestId = ApprovalRequestId.make("request-1");
beforeEach(() => {
  useComposerDraftStore.setState({ draftsByThreadKey: {}, draftThreadsByThreadKey: {} });
  useQuestionAttachmentPreparation.setState({ counts: {} });
  release.mockClear();
});
it("keeps question files separate from the normal draft and other questions", () => {
  const revoke = vi.spyOn(URL, "revokeObjectURL");
  const store = useComposerDraftStore.getState();
  const first = questionAttachmentDraftId(environmentId, threadId, requestId, "first");
  const second = questionAttachmentDraftId(environmentId, threadId, requestId, "second");
  store.setPrompt({ environmentId, threadId }, "Unsent prompt");
  const image = {
    type: "image" as const,
    id: "image-1",
    name: "image.png",
    mimeType: "image/png",
    sizeBytes: 5,
    previewUrl: "blob:question-image",
    file: new File(["image"], "image.png", { type: "image/png" }),
  };
  store.addImages(first, [image]);
  store.addFiles(second, [
    {
      type: "file",
      id: "file-1",
      name: "spec.txt",
      mimeType: "text/plain",
      sizeBytes: 4,
      file: new File(["spec"], "spec.txt", { type: "text/plain" }),
    },
  ]);
  changeQuestionAttachmentPreparation(first, 1);
  expect(store.getComposerDraft(first)?.images).toHaveLength(1);
  expect(store.getComposerDraft(second)?.files).toHaveLength(1);
  clearQuestionAttachmentDraft(first);
  expect(store.getComposerDraft(first)).toBeNull();
  expect(store.getComposerDraft(second)?.files).toHaveLength(1);
  expect(store.getComposerDraft({ environmentId, threadId })?.prompt).toBe("Unsent prompt");
  expect(useQuestionAttachmentPreparation.getState().counts[first]).toBeUndefined();
  expect(release).toHaveBeenCalledWith([image]);
  expect(revoke).toHaveBeenCalledWith(image.previewUrl);
  revoke.mockRestore();
});
it("scopes provider request ids to their environment and thread", () => {
  const keys = [
    questionAttachmentDraftId(environmentId, threadId, requestId, "q"),
    questionAttachmentDraftId(EnvironmentId.make("environment-2"), threadId, requestId, "q"),
    questionAttachmentDraftId(environmentId, ThreadId.make("thread-2"), requestId, "q"),
  ];
  expect(new Set(keys).size).toBe(3);
});
it("does not match drafts belonging to threads with a shared id prefix", () => {
  const prefix = questionAttachmentDraftPrefix(environmentId, threadId);
  expect(
    questionAttachmentDraftId(environmentId, threadId, requestId, "q").startsWith(prefix),
  ).toBe(true);
  for (const suffix of ["-extra", ":extra", "/extra", "%extra"]) {
    expect(
      questionAttachmentDraftId(
        environmentId,
        ThreadId.make(`${threadId}${suffix}`),
        requestId,
        "q",
      ).startsWith(prefix),
    ).toBe(false);
  }
});

it("does not clear another environment whose id contains a question prefix", () => {
  const otherEnvironment = EnvironmentId.make(
    `${environmentId}:question-${encodeURIComponent(JSON.stringify(threadId))}-nested`,
  );
  const otherKey = questionAttachmentDraftId(otherEnvironment, threadId, requestId, "q");
  const ownKey = questionAttachmentDraftId(environmentId, threadId, requestId, "q");
  const store = useComposerDraftStore.getState();
  store.setPrompt(otherKey, "Keep this answer");
  store.setPrompt(ownKey, "Discard this answer");
  const prefix = questionAttachmentDraftPrefix(environmentId, threadId);
  for (const key of [ownKey, otherKey]) {
    if (key.startsWith(prefix)) clearQuestionAttachmentDraft(key);
  }
  expect(store.getComposerDraft(ownKey)).toBeNull();
  expect(store.getComposerDraft(otherKey)?.prompt).toBe("Keep this answer");
});

it("counts files, images, and pending preparation across the shared question budget", () => {
  const first = questionAttachmentDraftId(environmentId, threadId, requestId, "first");
  const second = questionAttachmentDraftId(environmentId, threadId, requestId, "second");
  const other = questionAttachmentDraftId(
    EnvironmentId.make("other"),
    threadId,
    requestId,
    "first",
  );
  const store = useComposerDraftStore.getState();
  store.addFiles(
    second,
    Array.from({ length: 6 }, (_, index) => ({
      type: "file" as const,
      id: `file-${index}`,
      name: `spec-${index}.txt`,
      mimeType: "text/plain",
      sizeBytes: 4,
      file: new File(["spec"], `spec-${index}.txt`),
    })),
  );
  store.addImages(first, [
    {
      type: "image",
      id: "image",
      name: "image.png",
      mimeType: "image/png",
      sizeBytes: 5,
      previewUrl: "blob:count-test",
      file: new File(["image"], "image.png"),
    },
  ]);
  changeQuestionAttachmentPreparation(second, 1);
  changeQuestionAttachmentPreparation(other, 8);
  expect(countQuestionAttachments([first, second])).toBe(8);
  expect(countQuestionAttachments([second])).toBe(7);
  changeQuestionAttachmentPreparation(second, -1);
  expect(countQuestionAttachments([first, second])).toBe(7);
});

it("sets question attachments aside into the thread draft without revoking blob previews", () => {
  const revoke = vi.spyOn(URL, "revokeObjectURL");
  const store = useComposerDraftStore.getState();
  const threadTarget = { environmentId, threadId };
  const questionKey = questionAttachmentDraftId(environmentId, threadId, requestId, "q1");
  const image = {
    type: "image" as const,
    id: "q-img-1",
    name: "shot.png",
    mimeType: "image/png",
    sizeBytes: 5,
    previewUrl: "blob:q-img-1",
    file: new File(["image"], "shot.png", { type: "image/png" }),
  };
  const file = {
    type: "file" as const,
    id: "q-file-1",
    name: "notes.txt",
    mimeType: "text/plain",
    sizeBytes: 4,
    file: new File(["note"], "notes.txt", { type: "text/plain" }),
  };
  store.addImages(questionKey, [image]);
  store.addFiles(questionKey, [file]);

  const moved = setQuestionAttachmentsAside(questionKey, threadTarget);
  expect(moved).toEqual(["q-img-1", "q-file-1"]);
  expect(store.getComposerDraft(questionKey)).toBeNull();
  expect(store.getComposerDraft(threadTarget)?.images.map((img) => img.id)).toEqual(["q-img-1"]);
  expect(store.getComposerDraft(threadTarget)?.files.map((f) => f.id)).toEqual(["q-file-1"]);
  expect(revoke).not.toHaveBeenCalled();

  const restored = moveDraftAttachments(threadTarget, questionKey, new Set(["q-img-1"]));
  expect(restored).toEqual(["q-img-1"]);
  expect(store.getComposerDraft(questionKey)?.images.map((img) => img.id)).toEqual(["q-img-1"]);
  expect(store.getComposerDraft(threadTarget)?.images).toEqual([]);
  expect(store.getComposerDraft(threadTarget)?.files.map((f) => f.id)).toEqual(["q-file-1"]);
  revoke.mockRestore();
});

it("refuses to set question attachments aside when the destination lacks room", () => {
  const store = useComposerDraftStore.getState();
  const threadTarget = { environmentId, threadId };
  const questionKey = questionAttachmentDraftId(environmentId, threadId, requestId, "q-full");
  store.addFiles(
    threadTarget,
    Array.from({ length: PROVIDER_SEND_TURN_MAX_ATTACHMENTS }, (_, index) => ({
      type: "file" as const,
      id: `existing-${index}`,
      name: `existing-${index}.txt`,
      mimeType: "text/plain",
      sizeBytes: 4,
      file: new File(["x"], `existing-${index}.txt`),
    })),
  );
  store.addFiles(questionKey, [
    {
      type: "file",
      id: "extra-1",
      name: "extra.txt",
      mimeType: "text/plain",
      sizeBytes: 4,
      file: new File(["x"], "extra.txt"),
    },
  ]);

  expect(setQuestionAttachmentsAside(questionKey, threadTarget)).toBeNull();
  expect(store.getComposerDraft(questionKey)?.files.map((f) => f.id)).toEqual(["extra-1"]);
  expect(store.getComposerDraft(threadTarget)?.files).toHaveLength(
    PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  );
});

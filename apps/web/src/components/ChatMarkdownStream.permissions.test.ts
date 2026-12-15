import { EnvironmentId } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import {
  canUseMarkdownFileHostActions,
  markdownFileContextMenuActions,
} from "./chat/MarkdownFileLink.logic";
import { transcriptPinAction } from "./chat/TranscriptLinkScope.logic";
import {
  externalLinkContextMenuItems,
  showExternalLinkContextMenu,
  threadLinkContextMenuAction,
  updateThreadLinkIfAuthorized,
} from "./chat/externalLinkContextMenu";

const environmentId = EnvironmentId.make("selected");
const reviewUrl = "https://github.com/example/repo/pull/42";

it("keeps file preview and copy actions while removing host actions after revocation", () => {
  const allowed = canUseMarkdownFileHostActions(true, environmentId, "local-exec", true);
  const revoked = canUseMarkdownFileHostActions(false, environmentId, "local-exec", true);

  expect(allowed).toBe(true);
  expect(
    markdownFileContextMenuActions({
      canOpenMedia: true,
      canOpen: allowed,
      canOpenInBrowser: false,
      canReveal: allowed,
      canDownload: true,
    }),
  ).toEqual(["preview-media", "open", "reveal", "download", "copy-relative", "copy-full"]);
  expect(
    markdownFileContextMenuActions({
      canOpenMedia: true,
      canOpen: revoked,
      canOpenInBrowser: false,
      canReveal: revoked,
      canDownload: true,
    }),
  ).toEqual(["preview-media", "download", "copy-relative", "copy-full"]);
});

it("keeps external link actions while withholding unauthorized thread-link actions", () => {
  const deniedThreadAction = threadLinkContextMenuAction({
    canOperateHost: false,
    isLinked: false,
    canLink: true,
  });

  expect(deniedThreadAction).toBeUndefined();
  expect(
    externalLinkContextMenuItems({
      canOpenInPreview: false,
      threadLinkAction: deniedThreadAction,
    }).map(({ id }) => id),
  ).toEqual(["open-external", "copy-link"]);
  expect(
    threadLinkContextMenuAction({ canOperateHost: true, isLinked: false, canLink: true }),
  ).toBe("link-to-thread");
  expect(
    threadLinkContextMenuAction({ canOperateHost: true, isLinked: true, canLink: false }),
  ).toBe("unlink-from-thread");
  expect(
    externalLinkContextMenuItems({
      canOpenInPreview: true,
      threadLinkAction: "unlink-from-thread",
    }).map(({ id }) => id),
  ).toEqual(["unlink-from-thread", "open-in-preview", "open-external", "copy-link"]);
});

it("offers pinning only in an editable transcript context", () => {
  const editable = { links: [], canPersistToServer: false, canEdit: true };
  const readOnly = { links: [], canPersistToServer: false, canEdit: false };
  const canPin = transcriptPinAction(editable, reviewUrl);

  expect(canPin).toBe("pin-link");
  expect(transcriptPinAction(readOnly, reviewUrl)).toBeNull();
  expect(
    externalLinkContextMenuItems({
      canOpenInPreview: false,
      pinAction: canPin,
    }).map(({ id }) => id),
  ).toEqual(["open-external", "copy-link", "pin-link"]);
});

it("rechecks thread authorization after the native context menu returns", async () => {
  let canOperateHost = true;
  const selection = Promise.withResolvers<"link-to-thread" | null>();
  const updates: boolean[] = [];
  const menu = showExternalLinkContextMenu({
    href: reviewUrl,
    position: { x: 10, y: 10 },
    canOpenInPreview: false,
    threadLinkAction: "link-to-thread",
    showContextMenu: () => selection.promise,
    openExternal: async () => {},
    copyLink: async () => {},
    updateThreadLink: async (_href, linked) => {
      await updateThreadLinkIfAuthorized(
        () => canOperateHost,
        async () => {
          updates.push(linked);
        },
      );
    },
    reportFailure: () => {},
  });

  canOperateHost = false;
  selection.resolve("link-to-thread");
  await menu;
  expect(updates).toEqual([]);

  canOperateHost = true;
  await updateThreadLinkIfAuthorized(
    () => canOperateHost,
    async () => {
      updates.push(true);
    },
  );
  expect(updates).toEqual([true]);
});

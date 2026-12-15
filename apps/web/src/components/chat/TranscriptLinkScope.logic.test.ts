import { expect, it } from "vite-plus/test";

import type { ResolvedPinnedThreadLink } from "~/pinnedThreadLinks";

import { transcriptPinAction } from "./TranscriptLinkScope.logic";

const LINK_URL = "https://example.test/docs";

function pinnedLink(url: string, storage: ResolvedPinnedThreadLink["storage"]) {
  return {
    url,
    title: null,
    source: "user",
    pinnedAt: null,
    storage,
  } satisfies ResolvedPinnedThreadLink;
}

it("only offers pinning for normalized web links in an editable transcript scope", () => {
  const editable = { links: [], canPersistToServer: false, canEdit: true };

  expect(transcriptPinAction(null, LINK_URL)).toBeNull();
  expect(transcriptPinAction(editable, "/docs")).toBeNull();
  expect(transcriptPinAction(editable, LINK_URL)).toBe("pin-link");
  expect(transcriptPinAction({ ...editable, canEdit: false }, LINK_URL)).toBeNull();
});

it("allows unpinning local links and only writable server links", () => {
  const serverLink = pinnedLink(LINK_URL, "server");
  const localLink = pinnedLink(LINK_URL, "local");

  expect(
    transcriptPinAction(
      { links: [serverLink], canPersistToServer: false, canEdit: true },
      LINK_URL,
    ),
  ).toBeNull();
  expect(
    transcriptPinAction({ links: [serverLink], canPersistToServer: true, canEdit: true }, LINK_URL),
  ).toBe("unpin-link");
  expect(
    transcriptPinAction(
      { links: [localLink], canPersistToServer: false, canEdit: false },
      LINK_URL,
    ),
  ).toBe("unpin-link");
});

import { describe, expect, it } from "vite-plus/test";

import {
  inlineQueueCaption,
  resolveThreadQueueRowControls,
} from "./threadQueueControlPresentation";

describe("threadQueueControlPresentation", () => {
  it.each([
    { busy: false, isEditing: false, expected: true },
    { busy: true, isEditing: false, expected: false },
  ])(
    "gates sending a stopped thread's queued message with $busy busy and $isEditing editing",
    ({ busy, isEditing, expected }) => {
      const controls = resolveThreadQueueRowControls({
        busy,
        isEditing,
        canPromoteToSteer: false,
        canSendNow: true,
        text: "Queued message",
      });

      expect(controls.canSend).toBe(expected);
    },
  );

  it("keeps the row already open in the composer from being reopened or steered", () => {
    const editing = resolveThreadQueueRowControls({
      busy: false,
      canPromoteToSteer: true,
      canSendNow: false,
      isEditing: true,
      text: "Being edited",
    });

    expect(editing.isEditing).toBe(true);
    expect(editing.canEdit).toBe(false);
    expect(editing.canSend).toBe(false);
    expect(editing.canDismiss).toBe(true);
  });

  it("lets the owner cancel a guest's queued message but not rewrite it", () => {
    const guest = resolveThreadQueueRowControls({
      busy: false,
      canPromoteToSteer: true,
      canSendNow: false,
      isGuestMessage: true,
      text: "Why?",
    });

    expect(guest.canEdit).toBe(false);
    expect(guest.canDismiss).toBe(true);
  });
});

it("keeps photo captions readable when the server replaces the queued draft", () => {
  const first = "![870.png](t3-context://v1/image/1fafd42d-560d-4bad-91ab-4d03cb9ece16)";
  const second = "![871.png](t3-context://v1/image/e6354c62-cbda-4307-a63f-c2cbf90f9cc5)";
  expect(inlineQueueCaption("Same two photos " + first + " " + second, true)).toBe(
    "Same two photos",
  );
  expect(inlineQueueCaption(first, true)).toBe("");
  expect(inlineQueueCaption(first, false)).toBe("870.png");
});

import { useLayoutEffect, useRef } from "react";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { useTallEnoughToFold } from "./useTallEnoughToFold";

function Message({ text }: { text: string }) {
  const { ref, tallEnough } = useTallEnoughToFold(text);
  return (
    <div data-folded={tallEnough} style={tallEnough ? { maxHeight: 176, overflow: "hidden" } : {}}>
      <div ref={ref} style={{ whiteSpace: "pre", lineHeight: "22px" }}>
        {text}
      </div>
    </div>
  );
}

/** Reads its row as it mounts, as the list does. */
function Row({ text, read }: { text: string; read: (height: number) => void }) {
  const row = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => read(row.current!.offsetHeight), [read]);
  return (
    <div ref={row}>
      <Message text={text} />
    </div>
  );
}

const lines = (count: number) =>
  Array.from({ length: count }, (_, line) => `Line ${line}`).join("\n");

it("folds a long message in the first height the list reads", async () => {
  const read = vi.fn();
  await using _ = await render(<Row text={lines(40)} read={read} />);
  expect(read.mock.calls).toEqual([[176]]);
});

it("mounts a message again the way it last stood, also when its text does not tell", async () => {
  const text = lines(18);
  const read = vi.fn();
  {
    await using screen = await render(<Row text={text} read={read} />);
    await vi.waitFor(() =>
      expect(screen.container.querySelector("[data-folded=true]")).not.toBeNull(),
    );
  }
  await using _ = await render(<Row text={text} read={read} />);
  expect(read.mock.calls).toEqual([[18 * 22], [176]]);
});

it("opens what only looked long from its text", async () => {
  await using screen = await render(<Row text={"\u200b".repeat(4000)} read={() => {}} />);
  await vi.waitFor(() =>
    expect(screen.container.querySelector("[data-folded=false]")).not.toBeNull(),
  );
});

import "~/index.css";

import { useLayoutEffect, useRef } from "react";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { useTallEnoughToFold } from "./useTallEnoughToFold";

function Message({ text }: { text: string }) {
  const { ref, tallEnough, mayFold } = useTallEnoughToFold(text);
  return (
    <div data-fold data-tall={tallEnough || undefined}>
      <div className="in-data-tall:max-h-44 in-data-tall:overflow-hidden">
        <div
          ref={ref}
          style={{ whiteSpace: "pre-wrap", wordBreak: "break-all", lineHeight: "22px" }}
        >
          {text}
        </div>
      </div>
      {mayFold ? <div className="hidden h-7 in-data-tall:block" /> : null}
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

it.each([
  ["many lines", lines(40), 176 + 28],
  ["lines just over the limit", lines(16), 176 + 28],
  ["one long word", "Mm".repeat(680), 176 + 28],
  ["lines just under the limit", lines(15), 15 * 22],
  ["what only looks long from its text", "\u200b".repeat(4000), 22],
])("tells the list the height a message keeps, with %s", async (_name, text, height) => {
  const read = vi.fn();
  await using screen = await render(<Row text={text} read={read} />);
  expect(read.mock.calls).toEqual([[height]]);
  expect(screen.container.querySelector("[data-tall]") !== null).toBe(height === 176 + 28);
});

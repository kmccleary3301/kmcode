import { expect, it } from "vite-plus/test";

import { render } from "../../../test/render";
import { RollingText } from "./RollingText";
import { TranscriptStyleCtx } from "./transcriptStyle";

it("shows one number after a change where nothing can roll", async () => {
  const line = (text: string) => (
    <TranscriptStyleCtx value="minimal">
      <RollingText text={text} />
    </TranscriptStyleCtx>
  );
  await using screen = await render(line("Read 8 files"));
  await screen.rerender(line("Read 9 files"));
  expect(screen.container.textContent).toBe("Read 9 files");
});

it("rolls a new digit in when a count gains one", async () => {
  const line = (text: string) => (
    <TranscriptStyleCtx value="minimal">
      <RollingText text={text} />
    </TranscriptStyleCtx>
  );
  await import("~/index.css");
  await using screen = await render(line("Working for 9s"));
  await screen.rerender(line("Working for 10s"));
  const columns = screen.container.querySelectorAll(".digit-roll");
  expect(columns).toHaveLength(2);
  const { left, right } = columns[0]!.getBoundingClientRect();
  expect(right - left).toBeGreaterThan(4);
  expect(screen.container.querySelector(".sr-only")?.textContent).toBe("10");
});

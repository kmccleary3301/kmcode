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

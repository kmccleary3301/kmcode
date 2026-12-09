import { describe, expect, it } from "vite-plus/test";

import { formatCompactElapsedSeconds } from "./AgentElapsed";
import { formatCompactDiffCount } from "./DiffStatLabel";

describe("web-chat-22 compact number formatting", () => {
  it("rounds exact half-step diff counts up and formats decimals with locale separators", () => {
    const en = new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 });
    const de = new Intl.NumberFormat("de-DE", { maximumFractionDigits: 1 });
    expect(formatCompactDiffCount(1050, en)).toBe("1.1k");
    expect(formatCompactDiffCount(1550, en)).toBe("1.6k");
    expect(formatCompactDiffCount(1050, de)).toBe("1,1k");
    expect(formatCompactDiffCount(1_250_000, de)).toBe("1,3m");
    expect(formatCompactDiffCount(1_250_000_000, de)).toBe("1,3b");
    expect(formatCompactDiffCount(10_400, en)).toBe("10k");
  });

  it("formats compact agent elapsed hours with locale decimal separator", () => {
    const en = new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 });
    const de = new Intl.NumberFormat("de-DE", { maximumFractionDigits: 1 });
    expect(formatCompactElapsedSeconds(90 * 60, en)).toBe("1.5h");
    expect(formatCompactElapsedSeconds(90 * 60, de)).toBe("1,5h");
    expect(formatCompactElapsedSeconds(12 * 3600, de)).toBe("12h");
  });
});

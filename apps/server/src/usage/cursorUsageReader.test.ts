import { assert, describe, it } from "@effect/vitest";

import { CursorKeychainTimeoutError } from "../provider/cursorKeychainToken.ts";
import { readCursorAccountUsage } from "./cursorUsageReader.ts";

describe("readCursorAccountUsage", () => {
  it("asks for Keychain approval when the prompt goes unanswered", async () => {
    const result = await readCursorAccountUsage(
      { kind: "keychain" },
      0,
      1,
      () => Promise.reject(new Error("no network expected")),
      () => Promise.reject(new CursorKeychainTimeoutError()),
    );
    assert.deepStrictEqual(result, {
      accountKey: null,
      records: [],
      missing: false,
      error: "Allow Keychain access on the Mac running KM Code, then refresh.",
    });
  });

  it("sends whole-millisecond dates for a narrowed retry window", async () => {
    const accessToken = `header.${Buffer.from(
      JSON.stringify({ sub: "auth|demo", exp: 4102444800 }),
    ).toString("base64url")}.signature`;
    const result = await readCursorAccountUsage(
      { kind: "keychain" },
      1792495338040.5,
      1796383338041.2,
      async (_url, init) => {
        const parsed: unknown = JSON.parse(String(init.body));
        const startDate =
          typeof parsed === "object" && parsed !== null && "startDate" in parsed
            ? String(parsed.startDate)
            : "";
        const endDate =
          typeof parsed === "object" && parsed !== null && "endDate" in parsed
            ? String(parsed.endDate)
            : "";
        // Cursor decodes both dates as BigInt and rejects anything fractional.
        return /^\d+$/.test(startDate) &&
          /^\d+$/.test(endDate) &&
          startDate === "1792495338040" &&
          endDate === "1796383338042"
          ? Response.json({})
          : Response.json({ code: "invalid_argument" }, { status: 400 });
      },
      async () => accessToken,
    );
    assert.isNull(result.error);
  });
});

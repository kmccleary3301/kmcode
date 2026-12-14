import * as Effect from "effect/Effect";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { expect, vi } from "vite-plus/test";
import { it } from "@effect/vitest";

const safeStorage = vi.hoisted(() => ({
  isAsyncEncryptionAvailable: vi.fn(() => Promise.resolve(true)),
  isEncryptionAvailable: vi.fn(() => true),
  encryptStringAsync: vi.fn((value: string) => Promise.resolve(Buffer.from(value))),
  encryptString: vi.fn((value: string) => Buffer.from(value)),
  decryptStringAsync: vi.fn((value: Uint8Array) =>
    Promise.resolve({ result: Buffer.from(value).toString() }),
  ),
  decryptString: vi.fn((value: Uint8Array) => Buffer.from(value).toString()),
}));
vi.mock("electron", () => ({ safeStorage }));

import * as ElectronSafeStorage from "./ElectronSafeStorage.ts";

it.effect("uses Electron's asynchronous safe-storage APIs", () =>
  Effect.gen(function* () {
    const storage = yield* ElectronSafeStorage.make.pipe(
      Effect.provideService(HostProcess.Platform, "darwin"),
    );
    const plaintext = "saved connection secret";

    expect(yield* storage.isEncryptionAvailable).toBe(true);
    const encrypted = yield* storage.encryptString(plaintext);
    expect(encrypted).toEqual(Buffer.from(plaintext));
    expect(yield* storage.decryptString(encrypted)).toBe(plaintext);

    expect(safeStorage.isAsyncEncryptionAvailable).toHaveBeenCalledTimes(1);
    expect(safeStorage.encryptStringAsync).toHaveBeenCalledWith(plaintext);
    expect(safeStorage.decryptStringAsync).toHaveBeenCalledWith(Buffer.from(plaintext));
    expect(safeStorage.isEncryptionAvailable).not.toHaveBeenCalled();
    expect(safeStorage.encryptString).not.toHaveBeenCalled();
    expect(safeStorage.decryptString).not.toHaveBeenCalled();
  }),
);

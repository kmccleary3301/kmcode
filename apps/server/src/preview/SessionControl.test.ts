import { describe, expect, it } from "vite-plus/test";

import {
  BrowserControlInterrupted,
  BrowserSensitiveLockError,
  SessionControl,
} from "./SessionControl.ts";

describe("SessionControl", () => {
  it.each(["human", "system", "modifiers"] as const)(
    "does not merge waiting hover work across a %s action",
    async (barrier) => {
      const control = new SessionControl("agent");
      await control.take("viewer");
      const finish = Promise.withResolvers<void>();
      const events: string[] = [];
      const running = control.human("viewer", () => finish.promise);
      const before = control.humanLatest("viewer", "hover:0", undefined, async () => {
        events.push("before");
      });
      const recordBarrier = async () => {
        events.push("barrier");
      };
      const between =
        barrier === "modifiers"
          ? control.humanLatest("viewer", "hover:2", undefined, recordBarrier)
          : barrier === "system"
            ? control.system(recordBarrier)
            : control.human("viewer", recordBarrier);
      const after = control.humanLatest("viewer", "hover:0", undefined, async () => {
        events.push("after");
      });
      finish.resolve();
      await Promise.all([running, before, between, after]);
      expect(events).toEqual(["before", "barrier", "after"]);
    },
  );

  it("returns an action result before tracked navigation but drains it before already queued actions", async () => {
    const control = new SessionControl("agent");
    const committed = Promise.withResolvers<void>();
    const events: string[] = [];
    const navigation = control.agent("agent", async () => {
      control.track(committed.promise.then(() => events.push("navigation committed")));
      return "started";
    });
    const next = control.agent("agent", async () => events.push("next action"));
    await expect(navigation).resolves.toBe("started");
    expect(events).toEqual([]);
    committed.resolve();
    await next;
    expect(events).toEqual(["navigation committed", "next action"]);
  });

  it("handles tracked navigation failures without poisoning the next action", async () => {
    const control = new SessionControl("agent");
    const committed = Promise.withResolvers<void>();
    await control.agent("agent", async () => control.track(committed.promise));
    committed.reject(new Error("navigation failed"));
    await expect(control.agent("agent", async () => "resumed")).resolves.toBe("resumed");
  });

  it("only lets the assigned agent act and restores that agent after human control", async () => {
    const control = new SessionControl("agent-a");
    await expect(control.agent("agent-b", async () => "wrong agent")).rejects.toThrow(
      BrowserControlInterrupted,
    );
    await expect(control.agent("agent-a", async () => "first")).resolves.toBe("first");
    await control.take("viewer-a");
    await expect(control.agent("agent-a", async () => "racing")).rejects.toThrow(
      BrowserControlInterrupted,
    );
    await expect(control.human("viewer-a", async () => "typed")).resolves.toBe("typed");
    await control.release("viewer-a");
    await expect(control.agent("agent-a", async () => "resumed")).resolves.toBe("resumed");
    await expect(control.agent("agent-b", async () => "wrong agent")).rejects.toThrow(
      BrowserControlInterrupted,
    );
  });

  it("drains running work before takeover and cancels previously queued agent actions", async () => {
    const control = new SessionControl("agent");
    const started = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    const events: string[] = [];
    const running = control.agent("agent", async () => {
      events.push("agent started");
      started.resolve();
      await finish.promise;
      events.push("agent finished");
    });
    await started.promise;
    const queued = expect(
      control.agent("agent", async () => events.push("stale agent action")),
    ).rejects.toThrow(BrowserControlInterrupted);
    const takeover = control.take("viewer");
    const typing = control.human("viewer", async () => events.push("human typed"));
    await expect(control.agent("agent", async () => "late action")).rejects.toThrow(
      BrowserControlInterrupted,
    );
    expect(events).toEqual(["agent started"]);
    finish.resolve();
    await Promise.all([running, queued, takeover, typing]);
    expect(events).toEqual(["agent started", "agent finished", "human typed"]);
  });

  it("does not let a second viewer steal, type, release, or disconnect the owner", async () => {
    const control = new SessionControl("agent");
    const takeover = control.take("viewer-a");
    await expect(control.take("viewer-b")).rejects.toThrow("Another viewer");
    await takeover;
    await expect(control.human("viewer-b", async () => "wrong viewer")).rejects.toThrow(
      BrowserControlInterrupted,
    );
    await expect(control.release("viewer-b")).rejects.toThrow("Only the controlling viewer");
    await control.disconnect("viewer-b");
    expect(control.controller).toBe("viewer-a");
    await expect(control.human("viewer-a", async () => "still controlled")).resolves.toBe(
      "still controlled",
    );
  });

  it("invalidates queued human actions and refs when a viewer disconnects", async () => {
    let invalidations = 0;
    const control = new SessionControl("agent", () => invalidations++);
    await control.take("viewer");
    const started = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    const events: string[] = [];
    const running = control.human("viewer", async () => {
      started.resolve();
      await finish.promise;
      events.push("human finished");
    });
    await started.promise;
    const queued = expect(
      control.human("viewer", async () => events.push("stale human action")),
    ).rejects.toThrow(BrowserControlInterrupted);
    const disconnected = control.disconnect("viewer");
    const resumed = control.agent("agent", async () => events.push("agent resumed"));
    expect(control.generation).toBe(2);
    expect(invalidations).toBe(2);
    finish.resolve();
    await Promise.all([running, queued, disconnected, resumed]);
    expect(events).toEqual(["human finished", "agent resumed"]);
  });

  it("allows observe during ordinary takeover but blocks it during private sensitive takeover", async () => {
    const control = new SessionControl("agent");
    await control.take("viewer");
    await expect(control.observe(async () => "visible", "snapshot")).resolves.toBe("visible");
    const generationBeforePrivate = control.generation;

    await control.take("viewer", { sensitive: true });
    expect(control.generation).toBe(generationBeforePrivate);
    expect(control.isSensitiveLocked).toBe(true);
    expect(control.sensitiveLock).toMatchObject({
      active: true,
      reasons: ["privateTakeover"],
      primaryReason: "privateTakeover",
      documentEpoch: 0,
    });
    let ran = false;
    await expect(
      control.observe(async () => {
        ran = true;
        return "leaked";
      }, "snapshot"),
    ).rejects.toThrow(BrowserSensitiveLockError);
    expect(ran).toBe(false);

    // Document navigation during human private takeover advances documentEpoch without dropping privateTakeover.
    control.onDocumentNavigated();
    expect(control.currentDocumentEpoch).toBe(1);
    expect(control.generation).toBe(generationBeforePrivate);
    expect(control.isSensitiveLocked).toBe(true);

    // Releasing private takeover drains human work before lifting the lock.
    const handoff = Promise.withResolvers<void>();
    control.trackUntilHandoff(handoff.promise);
    const releasing = control.release("viewer");
    await expect(control.observe(async () => "during-drain", "status")).rejects.toThrow(
      BrowserSensitiveLockError,
    );
    handoff.resolve();
    await releasing;
    expect(control.isSensitiveLocked).toBe(false);
    await expect(control.observe(async () => "restored", "snapshot")).resolves.toBe("restored");
  });

  it("tracks secret taint per document epoch without bumping controlGeneration and lifts on navigation or clear", async () => {
    const notifications: Array<boolean> = [];
    const control = new SessionControl(
      "agent",
      () => {},
      (state) => notifications.push(state.active),
    );
    const initialGeneration = control.generation;
    control.markSecretTaint("input[autocomplete='cc-number']");
    expect(control.generation).toBe(initialGeneration);
    expect(control.sensitiveLock).toEqual({
      active: true,
      reasons: ["secretTaint"],
      primaryReason: "secretTaint",
      documentEpoch: 0,
      taintedFields: ["input[autocomplete='cc-number']"],
    });
    await expect(control.observe(async () => "leaked", "evaluate")).rejects.toThrow(
      BrowserSensitiveLockError,
    );

    control.onDocumentNavigated();
    expect(control.isSensitiveLocked).toBe(false);
    expect(control.currentDocumentEpoch).toBe(1);
    expect(control.sensitiveLock.taintedFields).toEqual([]);
    expect(control.generation).toBe(initialGeneration);
    await expect(control.observe(async () => "ok", "snapshot")).resolves.toBe("ok");

    control.markSecretTaint("input[autocomplete='one-time-code']");
    control.clearSensitiveLock();
    expect(control.isSensitiveLocked).toBe(false);
    expect(notifications).toEqual([true, false, true, false]);
  });

  it("rejects an in-flight observation if a sensitive interval begins mid-read", async () => {
    const control = new SessionControl("agent");
    const gate = Promise.withResolvers<void>();
    const pending = control.observe(async () => {
      await gate.promise;
      return "secret-snapshot";
    }, "snapshot");
    control.enterSensitiveInterval("secretTaint", { field: "#otp" });
    control.clearSensitiveLock();
    gate.resolve();
    await expect(pending).rejects.toThrow(BrowserSensitiveLockError);
  });
});

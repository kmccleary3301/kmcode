import { act, type ReactNode } from "react";
import { create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import LargeTextViewer from "./LargeTextViewer";

vi.mock("~/hooks/useSettings", () => ({
  useClientSettings: (select: (current: { readonly wordWrap: boolean }) => boolean) =>
    select({ wordWrap: true }),
}));

vi.mock("./fileSurfaceChrome", () => ({
  FileSurfaceFailure: ({ message }: { message: string }) => <div role="alert">{message}</div>,
  FileSurfaceLoading: () => <div role="status">Loading</div>,
  FileSurfaceNotice: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));

vi.mock("./VirtualTablePreview", () => ({
  default: ({ name, count, columns }: { name: string; count: number; columns: number }) => (
    <div data-name={name} data-count={count} data-columns={columns} />
  ),
}));

class FakeWorker {
  static instances: FakeWorker[] = [];
  private readonly listeners = new Map<string, Array<(event: MessageEvent) => void>>();
  readonly posted: unknown[] = [];
  terminated = false;

  constructor() {
    FakeWorker.instances.push(this);
  }

  addEventListener(type: string, listener: (event: MessageEvent) => void) {
    const existing = this.listeners.get(type) ?? [];
    existing.push(listener);
    this.listeners.set(type, existing);
  }

  postMessage(message: unknown) {
    this.posted.push(message);
  }

  emitMessage(data: unknown) {
    for (const listener of this.listeners.get("message") ?? []) {
      listener({ data } as MessageEvent);
    }
  }

  terminate() {
    this.terminated = true;
  }
}

describe("LargeTextViewer", () => {
  let renderer: ReactTestRenderer | null = null;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    FakeWorker.instances = [];
    vi.stubGlobal("Worker", FakeWorker);
  });

  afterEach(async () => {
    if (renderer) {
      await act(() => {
        renderer?.unmount();
      });
      renderer = null;
    }
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("aborts a stalled first-screen range request after 1s and starts the worker once", async () => {
    const src = "https://environment.test/events.csv";
    const signals: AbortSignal[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        const signal = init?.signal;
        if (!signal) throw new Error("expected abort signal");
        signals.push(signal);
        return new Response(
          new ReadableStream({
            start(controller) {
              signal.addEventListener("abort", () => controller.error(signal.reason));
            },
          }),
          {
            status: 206,
            headers: {
              "content-length": "16384",
              "content-range": "bytes 0-16383/1130014",
            },
          },
        );
      }),
    );

    await act(async () => {
      renderer = create(<LargeTextViewer src={src} name="events.csv" delimiter="," />);
    });

    expect(signals).toHaveLength(1);
    expect(signals[0]?.aborted).toBe(false);
    expect(FakeWorker.instances).toHaveLength(0);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });

    // The stalled range request releases its connection and the worker starts exactly once.
    expect(signals[0]?.aborted).toBe(true);
    expect(FakeWorker.instances).toHaveLength(1);
    expect(FakeWorker.instances[0]?.posted).toEqual([
      {
        type: "open",
        src,
        text: undefined,
        sizeBytes: undefined,
        delimiter: ",",
      },
    ]);

    await act(async () => {
      FakeWorker.instances[0]?.emitMessage({
        type: "meta",
        count: 5001,
        columns: 2,
        complete: true,
        sizeBytes: 1130014,
      });
      FakeWorker.instances[0]?.emitMessage({
        type: "page",
        index: 0,
        rows: [
          ["Event", "Details"],
          ["Build finished", "ok"],
        ],
      });
    });

    const status = renderer?.root.findByProps({ role: "status" });
    expect(status?.children.join("")).toContain("5,000 rows · 2 columns");
  });

  it("aborts an in-flight prefix request on unmount without starting a worker", async () => {
    const signals: AbortSignal[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (_input: RequestInfo | URL, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            if (init?.signal) {
              signals.push(init.signal);
              init.signal.addEventListener("abort", () => reject(init.signal?.reason));
            }
          }),
      ),
    );

    await act(async () => {
      renderer = create(
        <LargeTextViewer
          src="https://environment.test/huge.log"
          name="huge.log"
          delimiter={null}
        />,
      );
    });

    expect(signals).toHaveLength(1);
    await act(() => {
      renderer?.unmount();
      renderer = null;
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });

    expect(signals[0]?.aborted).toBe(true);
    expect(FakeWorker.instances).toHaveLength(0);
  });
});

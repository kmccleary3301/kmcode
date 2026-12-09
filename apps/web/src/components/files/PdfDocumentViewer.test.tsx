// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const { getDocumentMock, themeState } = vi.hoisted(() => ({
  getDocumentMock: vi.fn(),
  themeState: { resolvedTheme: "dark" as "light" | "dark" },
}));

vi.mock("~/hooks/useTheme", () => ({
  useTheme: () => ({
    resolvedTheme: themeState.resolvedTheme,
  }),
}));

vi.mock("pdfjs-dist/build/pdf.worker.min.mjs?url", () => ({
  default: "/assets/pdf.worker.min.mjs",
}));

vi.mock("pdfjs-dist", () => {
  class MockRenderingCancelledException extends Error {
    constructor() {
      super("Cancelled");
    }
  }
  class MockPasswordException extends Error {
    readonly code: number;
    constructor(message: string, code: number) {
      super(message);
      this.code = code;
    }
  }
  class MockTextLayer {
    private readonly container: HTMLElement;
    private readonly textContentSource: {
      readonly items: ReadonlyArray<{ readonly str?: string }>;
    };
    constructor(params: {
      readonly container: HTMLElement;
      readonly textContentSource: { readonly items: ReadonlyArray<{ readonly str?: string }> };
    }) {
      this.container = params.container;
      this.textContentSource = params.textContentSource;
    }
    async render() {
      for (const item of this.textContentSource.items) {
        if (!item.str) continue;
        const span = document.createElement("span");
        span.textContent = item.str;
        this.container.appendChild(span);
      }
    }
    cancel() {}
  }

  return {
    GlobalWorkerOptions: { workerSrc: "" },
    PasswordException: MockPasswordException,
    PasswordResponses: { NEED_PASSWORD: 1, INCORRECT_PASSWORD: 2 },
    RenderingCancelledException: MockRenderingCancelledException,
    TextLayer: MockTextLayer,
    getDocument: getDocumentMock,
  };
});

import PdfDocumentViewer, { type PdfDocumentLoadResult } from "./PdfDocumentViewer";

function makeMockPdf(pages: ReadonlyArray<string>, outline: ReadonlyArray<unknown> = []) {
  const destroy = vi.fn(async () => undefined);
  const proxy = {
    numPages: pages.length,
    getPage: vi.fn(async (pageNumber: number) => ({
      rotate: 0,
      getViewport: ({ scale }: { readonly scale: number }) => ({
        width: 612 * scale,
        height: 792 * scale,
        scale,
        convertToViewportPoint: (x: number, y: number) => [x * scale, y * scale],
      }),
      render: () => ({
        promise: Promise.resolve(),
        cancel: () => undefined,
      }),
      getTextContent: async () => ({
        items: [{ str: pages[pageNumber - 1] ?? "" }],
      }),
      getAnnotations: async () => [],
      cleanup: () => true,
    })),
    getOutline: async () => outline,
    getDestination: async () => null,
    getPageIndex: async () => 0,
  };
  return { promise: Promise.resolve(proxy), destroy };
}

describe("PdfDocumentViewer", () => {
  let root: Root;
  let container: HTMLDivElement;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    window.localStorage.clear();
    themeState.resolvedTheme = "dark";
    getDocumentMock.mockReset();

    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
      drawImage: vi.fn(),
    } as never);
    Element.prototype.scrollIntoView = vi.fn();

    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("defaults to dark ink pages in dark mode and lets the user toggle back to original paper", async () => {
    getDocumentMock.mockReturnValue(makeMockPdf(["Hello dark PDF", "Second page"]));

    await act(async () => {
      root.render(<PdfDocumentViewer src="https://env.test/spec.pdf" title="spec.pdf" />);
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const viewer = container.querySelector<HTMLElement>("[data-pdf-viewer='true']");
    expect(viewer?.dataset.pdfDark).toBe("true");
    expect(container.querySelectorAll("[data-pdf-slot='page']")).toHaveLength(2);

    const toggleButton = container.querySelector<HTMLButtonElement>(
      "button[aria-label='Switch to original paper (light pages)']",
    );
    expect(toggleButton).not.toBeNull();

    await act(async () => {
      if (toggleButton === null) throw new Error("PDF appearance toggle was not rendered.");
      toggleButton.click();
    });
    expect(viewer?.dataset.pdfDark).toBe("false");

    const backToDark = container.querySelector<HTMLButtonElement>(
      "button[aria-label='Switch to dark ink pages']",
    );
    expect(backToDark).not.toBeNull();
  });

  it("matches painted dark class from appearance runtime even if resolvedTheme lags", async () => {
    themeState.resolvedTheme = "light";
    document.documentElement.classList.add("dark");
    try {
      getDocumentMock.mockReturnValue(makeMockPdf(["Painted dark"]));

      await act(async () => {
        root.render(<PdfDocumentViewer src="https://env.test/painted.pdf" title="painted.pdf" />);
      });
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      const viewer = container.querySelector<HTMLElement>("[data-pdf-viewer='true']");
      expect(viewer?.dataset.pdfDark).toBe("true");
    } finally {
      document.documentElement.classList.remove("dark");
    }
  });

  it("opens the navigation rail with pages and outline tabs", async () => {
    getDocumentMock.mockReturnValue(
      makeMockPdf(["Chapter 1", "Chapter 2"], [{ title: "Introduction", dest: [0], items: [] }]),
    );

    await act(async () => {
      root.render(<PdfDocumentViewer src="https://env.test/book.pdf" title="book.pdf" />);
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const railToggle = container.querySelector<HTMLButtonElement>(
      "button[aria-label='Show pages & outline']",
    );
    expect(railToggle).not.toBeNull();

    await act(async () => {
      if (railToggle === null) throw new Error("PDF navigation toggle was not rendered.");
      railToggle.click();
    });

    expect(container.querySelector("aside[aria-label='Document navigation']")).not.toBeNull();
    const outlineTab = Array.from(container.querySelectorAll("button")).find(
      (btn) => btn.textContent === "Outline",
    );
    expect(outlineTab).toBeDefined();

    await act(async () => {
      if (outlineTab === undefined) throw new Error("PDF outline tab was not rendered.");
      outlineTab.click();
    });
    expect(container.textContent).toContain("Introduction");
  });

  it("loads PDF bytes via custom loadData and notifies onNotPdf for HTML fallbacks", async () => {
    const sampleBytes = new TextEncoder().encode("%PDF-1.7");
    getDocumentMock.mockReturnValue(makeMockPdf(["Fetched via desktop session"]));
    const loadData = vi.fn(async () => ({ kind: "pdf" as const, data: sampleBytes }));

    await act(async () => {
      root.render(
        <PdfDocumentViewer
          src="https://preview.example.com/docs/report.pdf"
          title="context_ablation.pdf"
          loadData={loadData}
        />,
      );
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(loadData).toHaveBeenCalledTimes(1);
    expect(getDocumentMock).toHaveBeenCalledWith(expect.objectContaining({ data: sampleBytes }));

    const onNotPdf = vi.fn();
    const htmlFallbackLoader = vi.fn(async () => ({ kind: "not-pdf" as const }));
    await act(async () => {
      root.render(
        <PdfDocumentViewer
          src="https://protected.example.com/login.pdf"
          title="login.pdf"
          loadData={htmlFallbackLoader}
          onNotPdf={onNotPdf}
        />,
      );
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(onNotPdf).toHaveBeenCalledTimes(1);
  });
  it("shows refresh failures even while the previous PDF remains loaded", async () => {
    const sampleBytes = new TextEncoder().encode("%PDF-1.7");
    getDocumentMock.mockReturnValue(makeMockPdf(["Previously loaded document"]));
    const initialLoadData = vi.fn(async (): Promise<PdfDocumentLoadResult> => ({
      kind: "pdf",
      data: sampleBytes,
    }));

    await act(async () => {
      root.render(
        <PdfDocumentViewer
          src="https://preview.example.com/docs/current.pdf"
          title="current.pdf"
          loadData={initialLoadData}
        />,
      );
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(container.querySelector("[data-pdf-viewer='true']")).not.toBeNull();

    const failingLoadData = vi.fn(async (): Promise<PdfDocumentLoadResult> => {
      throw new Error("Refresh failed.");
    });
    await act(async () => {
      root.render(
        <PdfDocumentViewer
          src="https://preview.example.com/docs/refreshed.pdf"
          title="refreshed.pdf"
          loadData={failingLoadData}
        />,
      );
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const failure = container.querySelector("[role='alert']");
    expect(failure?.textContent).toContain("Unable to display PDF: Refresh failed.");
    expect(container.querySelector("[data-pdf-viewer='true']")).toBeNull();
  });
});

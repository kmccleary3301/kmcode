import DOMPurify from "dompurify";
import { T, useGT } from "gt-react";

export function svgViewBoxSize(viewBox: string | null) {
  const values = viewBox
    ?.trim()
    .split(/[\s,]+/u)
    .map(Number);
  if (values?.length !== 4 || !values.every(Number.isFinite)) return null;
  const [, , width, height] = values;
  if (width === undefined || height === undefined || width <= 0 || height <= 0) return null;
  return { width, height };
}

/** Give the expanded image its intrinsic size and the current theme background. */
export function standaloneSvgImageUrl(svg: string): string {
  const element = new DOMParser().parseFromString(svg, "image/svg+xml").documentElement;
  const size = svgViewBoxSize(element.getAttribute("viewBox"));
  if (size) {
    element.setAttribute("width", String(size.width));
    element.setAttribute("height", String(size.height));
  }
  element.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  element.style.maxWidth = "none";
  element.style.backgroundColor = getComputedStyle(document.body).backgroundColor;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(element))}`;
}

type SvgGraphicResult =
  | { readonly status: "rendered"; readonly svg: string; readonly title: string | undefined }
  | { readonly status: "incomplete" | "empty" };

/** Never mount model-authored SVG in the app DOM. Image documents disable script and external loads. */
function prepareSvgGraphic(source: string): SvgGraphicResult {
  // HTML sanitization closes unfinished tags, so check the original XML first.
  const parser = new DOMParser();
  const authored = parser.parseFromString(source, "image/svg+xml");
  if (authored.documentElement.localName !== "svg" || authored.querySelector("parsererror")) {
    return { status: "incomplete" };
  }
  const sanitized = DOMPurify.sanitize(source, {
    USE_PROFILES: { svg: true, svgFilters: true },
    FORBID_TAGS: ["foreignObject"],
  });
  const parsed = parser.parseFromString(sanitized, "image/svg+xml");
  const root = parsed.documentElement;
  if (root.localName !== "svg" || parsed.querySelector("parsererror")) {
    return { status: "empty" };
  }
  root.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  return {
    status: "rendered",
    svg: new XMLSerializer().serializeToString(root),
    title: parsed.querySelector("title")?.textContent?.trim(),
  };
}

export function SvgGraphic({
  source,
  onExpand,
}: {
  source: string;
  onExpand: (imageUrl: string) => void;
}) {
  const gt = useGT();
  const result = prepareSvgGraphic(source.trim());
  if (result.status !== "rendered") {
    return (
      <div>
        <p className="m-0 text-xs text-destructive">
          {result.status === "incomplete" ? (
            <T>Unable to render graphic: The source is not a complete SVG document.</T>
          ) : (
            <T>Unable to render graphic: The SVG has no renderable content.</T>
          )}
        </p>
        <pre className="mt-2 mb-0 overflow-auto font-mono text-xs whitespace-pre-wrap">
          {source}
        </pre>
      </div>
    );
  }
  return (
    <div className="overflow-x-auto">
      <button
        type="button"
        aria-label={gt`Expand graphic`}
        className="flex w-full cursor-zoom-in justify-center rounded-md focus-visible:outline-2 focus-visible:outline-ring"
        onClick={() => onExpand(standaloneSvgImageUrl(result.svg))}
      >
        <img
          className="h-auto max-w-full"
          src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(result.svg)}`}
          alt={result.title || gt`SVG graphic`}
        />
      </button>
    </div>
  );
}

import type { ParsedActivityDetail } from "@t3tools/client-runtime/activity-details";
import {
  IMAGE_DIMENSIONS_HEADER_BYTES,
  readImageDimensions,
} from "@t3tools/shared/imageDimensions";
import { useGT } from "gt-react";
import { useState } from "react";

import { base64Bytes } from "~/lib/base64";
import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";

import type { ExpandedImagePreview } from "../ExpandedImagePreview";
import {
  GALLERY_TILE_CLASS_NAME,
  MOST_RATIO,
  galleryRatios,
  layoutGallery,
} from "../mediaGalleryLayout";

/** Four base64 characters hold three bytes, so a whole number of groups stays valid. */
const HEADER_CHARACTERS = Math.ceil(IMAGE_DIMENSIONS_HEADER_BYTES / 3) * 4;

function dataUrlRatio(source: string): number | null {
  const start = source.indexOf(",") + 1;
  try {
    const size = readImageDimensions(base64Bytes(source.slice(start, start + HEADER_CHARACTERS)));
    return size && size.width > 0 && size.height > 0 ? size.width / size.height : null;
  } catch {
    // A tool can print anything and call it an image.
    return null;
  }
}

function printedPictures(detail: ParsedActivityDetail) {
  return detail.sections
    .filter(({ title }) => title === "Result")
    .flatMap(({ blocks }) => blocks)
    .flatMap((block) =>
      block.kind === "image"
        ? [{ src: block.source, name: block.alt, ratio: dataUrlRatio(block.source) }]
        : [],
    );
}

/** The pictures a tool printed, laid out like the ones a step opens. */
export function OmpPanePictures({
  detail,
  onImageExpand,
}: {
  detail: ParsedActivityDetail;
  onImageExpand?: ((preview: ExpandedImagePreview) => void) | undefined;
}) {
  const gt = useGT();
  const [width, setWidth] = useState(0);
  const pictures = printedPictures(detail);
  if (pictures.length === 0) return null;
  const ratios = galleryRatios(pictures.map(({ ratio }) => ratio));
  const { boxes, height } = layoutGallery(width, ratios);
  const measure = (element: HTMLDivElement | null) => {
    if (!element) return;
    setWidth(element.clientWidth);
    return observeResize(element, () => setWidth(element.clientWidth));
  };
  return (
    <div className="omp-pane-pictures">
      <div ref={measure} className="relative" style={{ height }}>
        {width === 0
          ? null
          : pictures.map(({ src, name, ratio }, index) => {
              const image = (
                <img
                  src={src}
                  alt={name}
                  className={cn(
                    "size-full",
                    ratio !== null && ratio <= MOST_RATIO
                      ? "object-cover object-top"
                      : "object-contain",
                  )}
                />
              );
              return (
                // oxlint-disable-next-line react/no-array-index-key -- a finished call's pictures never move, and two can be equal
                <div key={index} className={GALLERY_TILE_CLASS_NAME} style={boxes[index]}>
                  {onImageExpand ? (
                    <button
                      type="button"
                      aria-label={gt`Expand ${{ alt: name }}`}
                      className="size-full cursor-zoom-in focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
                      onClick={() =>
                        onImageExpand({
                          images: pictures.map((picture) => ({
                            src: picture.src,
                            name: picture.name,
                          })),
                          index,
                        })
                      }
                    >
                      {image}
                    </button>
                  ) : (
                    image
                  )}
                </div>
              );
            })}
      </div>
    </div>
  );
}

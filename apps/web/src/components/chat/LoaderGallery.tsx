import { T, useGT } from "gt-react";

import { AsciiLoader } from "../ui/ascii-loader";
import { FaviconStack } from "../ui/favicon-stack";
import { SpinningGlobe } from "../ui/spinning-globe";
import { TerminalSpinner, ThinkingPulse } from "../ui/terminal-spinner";
import { WaitClockGlyph } from "./NativeWaitingPane";

const GALLERY_SEARCH_SOURCES: ReadonlyArray<{ readonly url: string; readonly domain: string }> = [
  { url: "https://github.com", domain: "github.com" },
  { url: "https://developer.mozilla.org", domain: "developer.mozilla.org" },
  { url: "https://wikipedia.org", domain: "wikipedia.org" },
  { url: "https://npmjs.com", domain: "npmjs.com" },
  { url: "https://stackoverflow.com", domain: "stackoverflow.com" },
  { url: "https://www.rust-lang.org", domain: "rust-lang.org" },
];

/** A small live preview of the glyphs used by the transcript. */
export function LoaderGallery({ className }: { readonly className?: string | undefined }) {
  const gt = useGT();

  return (
    <section className={className} aria-label={gt`Loader gallery`}>
      <div className="loader-gallery-grid">
        <div className="loader-gallery-item">
          <span className="loader-gallery-label">
            <T>Running step · braille</T>
          </span>
          <div className="loader-gallery-preview text-sm">
            <AsciiLoader />
          </div>
        </div>
        <div className="loader-gallery-item">
          <span className="loader-gallery-label">
            <T>Web search · globe</T>
          </span>
          <div className="loader-gallery-preview loader-gallery-globe-preview">
            <SpinningGlobe className="size-3.5" />
            <SpinningGlobe className="size-7" />
          </div>
        </div>
        <div className="loader-gallery-item">
          <span className="loader-gallery-label">
            <T>Web search · favicons</T>
          </span>
          <div className="loader-gallery-preview">
            <FaviconStack sources={GALLERY_SEARCH_SOURCES} active max={4} />
          </div>
        </div>
        <div className="loader-gallery-item">
          <span className="loader-gallery-label">
            <T>Waiting · clock</T>
          </span>
          <div className="loader-gallery-preview">
            <WaitClockGlyph className="size-4" />
          </div>
        </div>
        <div className="loader-gallery-item">
          <span className="loader-gallery-label">
            <T>Terminal spinner</T>
          </span>
          <div className="loader-gallery-preview text-base">
            <TerminalSpinner />
          </div>
        </div>
        <div className="loader-gallery-item">
          <span className="loader-gallery-label">
            <T>Thinking pulse</T>
          </span>
          <div className="loader-gallery-preview text-base">
            <ThinkingPulse />
          </div>
        </div>
      </div>
    </section>
  );
}

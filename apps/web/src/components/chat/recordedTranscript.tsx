import type { RunId } from "@t3tools/contracts";
import { T } from "gt-react";
import { createContext, type ReactNode } from "react";

export interface RecordedRun {
  /** Stands on the run's fold line, where a session says how long it worked. */
  readonly label: string;
  /** Drawn beside the run's first row. */
  readonly aside?: ReactNode;
}

/**
 * Set while the timeline shows a recording of somebody's agent rather than a session of ours. A
 * recording has no clock, so no row names a time, and it may be evidence, so a reply shows exactly
 * the characters it had.
 */
export const RecordedTranscriptCtx = createContext<ReadonlyMap<RunId, RecordedRun> | null>(null);

const CODE = /(```[\s\S]*?(?:```|$)|`[^`\n]+`)/;

/** Text as it was written, with its code set apart and nothing else read into it. */
export function WrittenText({
  text,
  cut = false,
}: {
  readonly text: string;
  /** The writer was cut off at its end. */
  readonly cut?: boolean;
}) {
  const parts = text.split(CODE);
  const isBlock = (index: number) => parts[index]?.startsWith("```") === true;
  return (
    <div className="whitespace-pre-wrap text-sm leading-relaxed text-foreground wrap-anywhere">
      {parts.map((part, index) =>
        index % 2 === 0 ? (
          // A block already stands on lines of its own.
          part.slice(
            isBlock(index - 1) && part.startsWith("\n") ? 1 : 0,
            isBlock(index + 1) && part.length > 1 && part.endsWith("\n") ? -1 : undefined,
          )
        ) : (
          <code
            // The parts of one text never move.
            // oxlint-disable-next-line react/no-array-index-key
            key={index}
            className={
              part.startsWith("```")
                ? "my-1 block rounded-lg bg-secondary px-3 py-2 font-mono text-xs dark:bg-input/32"
                : "rounded-sm bg-secondary px-1 font-mono text-xs dark:bg-input/32"
            }
          >
            {part}
          </code>
        ),
      )}
      {cut ? (
        <span className="ms-1.5 rounded-sm bg-warning/12 px-1 text-warning text-xs">
          <T>Cut off here</T>
        </span>
      ) : null}
    </div>
  );
}

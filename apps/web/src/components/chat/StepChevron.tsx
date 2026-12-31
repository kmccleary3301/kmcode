import { ChevronRightIcon } from "lucide-react";

import { cn } from "~/lib/utils";

/**
 * Says a line opens, right after its words: on hover, and for as long as it is open. A line that
 * stands for others (a group, a count) always shows it.
 */
export function StepChevron(props: {
  readonly open: boolean;
  readonly always?: boolean;
  readonly className?: string | undefined;
}) {
  return (
    <span
      aria-hidden
      className={cn("step-chevron", props.className)}
      data-shown={props.open || props.always || undefined}
    >
      <ChevronRightIcon className={cn("motion-chevron size-3", props.open && "rotate-90")} />
    </span>
  );
}

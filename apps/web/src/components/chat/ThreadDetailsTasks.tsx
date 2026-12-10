import type { OrchestrationV2PlanStep } from "@t3tools/contracts";
import { formatDuration } from "@t3tools/shared/orchestrationTiming";
import { CheckIcon, ChevronDownIcon, CircleDotIcon, CircleIcon } from "lucide-react";
import { useState } from "react";

import { useClientSettings, useUpdateClientSettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import type { TaskListPlan } from "../../session-logic";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { ThreadDetailsSection } from "./ThreadDetailsSection";

const STATUS_LABEL = {
  pending: "Pending",
  running: "Running",
  completed: "Completed",
} satisfies Record<OrchestrationV2PlanStep["status"], string>;

/** The latest task list; collapsed, or in a short card, it keeps only the current step. */
export function ThreadDetailsTasks({
  plan,
  compact,
}: {
  readonly plan: TaskListPlan;
  readonly compact: boolean;
}) {
  const tasksVisible = useClientSettings((settings) => settings.threadDetailsTasksVisible);
  const updateSettings = useUpdateClientSettings();
  const tasksToggle = (
    <Switch
      aria-label="Agent tasks"
      checked={tasksVisible}
      className={compact ? "ml-auto" : undefined}
      onCheckedChange={(visible) => void updateSettings({ threadDetailsTasksVisible: visible })}
      size="sm"
    />
  );
  const [expanded, setExpanded] = useState(false);
  const done = plan.steps.filter((step) => step.status === "completed").length;
  const current =
    plan.steps.find((step) => step.status === "running") ??
    plan.steps.find((step) => step.status === "pending");
  const count = (
    <span
      className={cn(
        "text-2xs font-medium tabular-nums",
        done === plan.steps.length ? "text-success-foreground" : "text-muted-foreground",
      )}
    >
      {done}/{plan.steps.length}
    </span>
  );

  if (compact) {
    return (
      <ThreadDetailsSection
        headingId="thread-details-tasks-heading"
        title="Agent tasks"
        showHeading={false}
      >
        <div className="flex h-6 min-w-0 items-center gap-2 px-2.5 text-xs">
          <span className="shrink-0 text-muted-foreground">Agent tasks</span>
          {tasksVisible ? (
            <>
              <span className="min-w-0 flex-1 truncate text-foreground/80">
                {current?.text ?? "All done"}
              </span>
              {count}
            </>
          ) : null}
          {tasksToggle}
        </div>
      </ThreadDetailsSection>
    );
  }

  return (
    <ThreadDetailsSection
      headingId="thread-details-tasks-heading"
      title="Agent tasks"
      actions={
        <>
          {tasksToggle}
          {tasksVisible ? (
            <Button
              variant="ghost-muted"
              size="micro"
              aria-expanded={expanded}
              aria-label={
                expanded
                  ? `Collapse tasks, ${done} of ${plan.steps.length} completed`
                  : `Expand tasks, ${done} of ${plan.steps.length} completed`
              }
              onClick={() => setExpanded((value) => !value)}
            >
              {count}
              <ChevronDownIcon
                aria-hidden
                className={cn("size-3 shrink-0 transition-transform", !expanded && "-rotate-90")}
              />
            </Button>
          ) : null}
        </>
      }
    >
      {tasksVisible ? (
        <ul
          data-thread-details-task-list
          className="flex max-h-48 flex-col overflow-y-auto text-xs"
        >
          {!expanded && !current ? (
            <li className="px-2.5 py-1 text-muted-foreground/60">All done</li>
          ) : null}
          {(expanded ? plan.steps : current ? [current] : []).map((step) => (
            <li key={step.id} className="flex min-w-0 items-start gap-2 px-2.5 py-1">
              <span
                aria-hidden
                className={cn(
                  "flex h-4 shrink-0 items-center [&>svg]:size-3.5",
                  step.status === "completed"
                    ? "text-success"
                    : step.status === "running"
                      ? "text-primary"
                      : "text-muted-foreground/40",
                )}
              >
                {step.status === "completed" ? (
                  <CheckIcon />
                ) : step.status === "running" ? (
                  <CircleDotIcon />
                ) : (
                  <CircleIcon />
                )}
              </span>
              <span
                className={cn(
                  "min-w-0 flex-1 wrap-anywhere",
                  step.status === "completed"
                    ? "text-muted-foreground/60"
                    : step.status === "running"
                      ? "text-foreground/90"
                      : "text-muted-foreground",
                )}
              >
                <span className="sr-only">{STATUS_LABEL[step.status]}: </span>
                {step.text}
              </span>
              {step.durationMs !== undefined ? (
                <span className="shrink-0 text-3xs/4 text-muted-foreground/50 tabular-nums">
                  {formatDuration(step.durationMs)}
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </ThreadDetailsSection>
  );
}

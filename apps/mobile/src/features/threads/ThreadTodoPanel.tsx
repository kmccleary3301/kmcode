import {
  nativeTodoPlanTasks,
  todoPageAround,
  type NativeTodoPlan,
  type NativeTodoTask,
  type PromptPlan,
} from "@t3tools/client-runtime/work-log/thread-feed";
import { useGT } from "gt-react-native";
import { type ComponentProps, useLayoutEffect, useState, useSyncExternalStore } from "react";
import { type ColorValue, View } from "react-native";
import Svg, { Circle } from "react-native-svg";
import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { useMobileMotion } from "../../components/ui/Motion";

import { InkPressable, RowPressable } from "../../components/ui/RowPressable";
import type { SendPresentation } from "./send-presentation";
import { StepRail, TranscriptBody, TranscriptCaret } from "./work-log-layout";

export function useTodoProgress(tasks: readonly NativeTodoTask[]) {
  const gt = useGT();
  const completed = tasks.filter((task) => task.status === "completed").length;
  const current =
    tasks.find((task) => task.status === "current") ??
    tasks.find((task) => task.status === "pending");
  const total = tasks.length;
  const label =
    total === 1
      ? gt`${{ completed }} of ${{ total }} to-do`
      : gt`${{ completed }} of ${{ total }} to-dos`;
  return { completed, current, label };
}

function TodoRows({ tasks, live }: { tasks: readonly NativeTodoTask[]; live: boolean }) {
  const { reduced } = useMobileMotion();
  const gt = useGT();
  const statuses = {
    current: gt`In progress`,
    pending: gt`Pending`,
    completed: gt`Completed`,
    blocked: gt`Blocked`,
    abandoned: gt`Dropped`,
  };
  const marks = {
    current: live && !reduced ? "agent.working" : "circle.fill",
    pending: "circle",
    completed: "checkmark.circle",
    blocked: "exclamationmark.circle.fill",
    abandoned: "xmark.circle",
  } as const;
  const occurrences = new Map<string, number>();
  return (
    <View className="gap-1.5">
      {tasks.map((task) => {
        const count = occurrences.get(task.content) ?? 0;
        occurrences.set(task.content, count + 1);
        return (
          <View key={JSON.stringify([task.content, count])} className="flex-row gap-2">
            <View className="h-[20px] justify-center">
              <SymbolView
                name={marks[task.status]}
                size={14}
                tintColorClassName={
                  task.status === "blocked"
                    ? "accent-warning-foreground"
                    : "accent-foreground-muted"
                }
              />
            </View>
            <View className="min-w-0 flex-1">
              <Text
                selectable
                accessibilityLabel={statuses[task.status] + ", " + task.content}
                className={
                  task.status === "current"
                    ? "text-xs text-foreground"
                    : "text-xs text-foreground-muted"
                }
                style={
                  task.status === "completed" ? { textDecorationLine: "line-through" } : undefined
                }
              >
                {task.content}
              </Text>
              {task.status === "blocked" && task.blocker ? (
                <Text selectable className="text-xs text-foreground-muted">
                  {task.blocker}
                </Text>
              ) : null}
            </View>
          </View>
        );
      })}
    </View>
  );
}

function Phase({ phase, live }: { phase: NativeTodoPlan["phases"][number]; live: boolean }) {
  const [choice, choose] = useState<boolean>();
  const open = choice ?? phase.tasks.some((task) => task.status === "current");
  return (
    <View>
      <InkPressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        onPress={() => choose(!open)}
        contentClassName="min-h-[44px] flex-row items-center gap-2"
      >
        <TranscriptCaret expanded={open} right />
        <Text className="flex-1 font-t3-medium text-sm">{phase.name}</Text>
        <Text className="text-xs tabular-nums text-foreground-muted">
          {phase.tasks.filter((task) => task.status === "completed").length} / {phase.tasks.length}
        </Text>
      </InkPressable>
      <TranscriptBody open={open}>
        <TodoRows tasks={phase.tasks} live={live} />
      </TranscriptBody>
    </View>
  );
}

function finishedStart(tasks: readonly NativeTodoTask[]) {
  const open = tasks.findIndex((task) => task.status !== "completed");
  return open >= 2 ? open : 0;
}

/** The finished start of a list as one line that opens to it. */
function FinishedTodos({ tasks }: { tasks: readonly NativeTodoTask[] }) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  return (
    <View>
      <InkPressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen(!open)}
        hitSlop={8}
        contentClassName="min-h-[28px] flex-row items-center gap-2"
      >
        <SymbolView
          name="checkmark.circle"
          size={14}
          tintColorClassName="accent-foreground-muted"
        />
        <Text className="text-xs tabular-nums text-foreground-muted">
          {gt`${{ count: tasks.length }} completed`}
        </Text>
        <TranscriptCaret expanded={open} right />
      </InkPressable>
      <TranscriptBody open={open}>
        <View className="pt-1 pb-1.5">
          <StepRail>
            <TodoRows tasks={tasks} live={false} />
          </StepRail>
        </View>
      </TranscriptBody>
    </View>
  );
}

export function TodoDetails({ plan, live }: PromptPlan) {
  // Work that finishes while the list is up stays in its place.
  const [finishedAtMount] = useState(() => finishedStart(plan.tasks));
  const finished = Math.min(finishedAtMount, finishedStart(plan.tasks));
  return (
    <View className="gap-1.5">
      {plan.explanation ? (
        <Text selectable className="text-xs text-foreground-secondary">
          {plan.explanation}
        </Text>
      ) : null}
      {plan.kind === "flat" ? (
        <>
          {finished > 0 ? <FinishedTodos tasks={plan.tasks.slice(0, finished)} /> : null}
          <TodoRows tasks={plan.tasks.slice(finished)} live={live} />
        </>
      ) : (
        plan.phases.map((phase, i) => (
          <Phase
            key={JSON.stringify([
              phase.name,
              plan.phases.slice(0, i).filter((p) => p.name === phase.name).length,
            ])}
            phase={phase}
            live={live}
          />
        ))
      )}
    </View>
  );
}

/** A list that joins a message sent from here opens under it once the bubble has landed. */
export function SentTodos({
  sends,
  id,
  ...panel
}: ComponentProps<typeof ThreadTodoPanel> & { sends: SendPresentation; id: string }) {
  const landed = useSyncExternalStore(
    sends.subscribe,
    () => (sends.get(id)?.phase ?? "open") === "open",
  );
  const [open, setOpen] = useState(() => !sends.get(id) || sends.todos.has(id));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The list opens from one closed commit, and only the first time it is seen.
  useLayoutEffect(() => {
    if (!landed) return;
    sends.todos.add(id);
    // oxlint-disable-next-line react/set-state-in-effect -- Start from the committed closed state.
    setOpen(true);
  }, [landed, sends, id]);
  return (
    <TranscriptBody open={open}>
      <ThreadTodoPanel {...panel} />
    </TranscriptBody>
  );
}

function ThreadTodoPanel({
  plan,
  live,
  open,
  onToggle,
  width,
  ink,
}: PromptPlan & { open: boolean; onToggle: () => void; width: number; ink: ColorValue }) {
  const tasks = nativeTodoPlanTasks(plan);
  const { completed, current, label } = useTodoProgress(tasks);
  const [all, setAll] = useState(false);
  const gt = useGT();

  if (!tasks.length) return null;
  const page = all || plan.kind === "phased" ? null : todoPageAround(tasks);
  return (
    <View
      className="mt-[6px] overflow-hidden rounded-[14px] border border-border bg-card/70"
      style={{ width: width < 480 ? width : Math.min(432, width * 0.8) }}
    >
      <RowPressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        onPress={onToggle}
        interactionClassName="bg-subtle"
        className="min-h-[44px] flex-row items-center gap-2 px-[12px]"
      >
        {completed === tasks.length ? (
          <SymbolView name="checkmark.circle" size={16} tintColor={ink} />
        ) : (
          <Svg width={16} height={16} viewBox="0 0 16 16">
            <Circle cx={8} cy={8} r={6} fill="none" stroke={ink} strokeWidth={1.5} opacity={0.32} />
            {completed > 0 ? (
              <Circle
                cx={8}
                cy={8}
                r={6}
                fill="none"
                stroke={ink}
                strokeWidth={1.5}
                strokeDasharray={[(12 * Math.PI * completed) / tasks.length, 12 * Math.PI]}
                transform="rotate(-90 8 8)"
              />
            ) : null}
          </Svg>
        )}
        <Text className="shrink font-t3-medium text-xs tabular-nums text-foreground-secondary">
          {label}
        </Text>
        <Text numberOfLines={1} className="min-w-0 flex-1 text-xs text-foreground-muted">
          {open ? null : current?.content}
        </Text>
        <TranscriptCaret expanded={open} />
      </RowPressable>
      <TranscriptBody open={open}>
        <View className="px-[12px] pb-[12px]">
          {page && page.start > 0 ? (
            <InkPressable
              accessibilityRole="button"
              onPress={() => setAll(true)}
              contentClassName="min-h-[44px] justify-center"
            >
              <Text className="text-xs text-foreground-muted">{gt`${{ count: page.start }} earlier`}</Text>
            </InkPressable>
          ) : null}
          {plan.kind === "phased" ? (
            <TodoDetails plan={plan} live={live} />
          ) : (
            <TodoRows live={live} tasks={page ? tasks.slice(page.start, page.end) : tasks} />
          )}
          {page && page.end < tasks.length ? (
            <InkPressable
              accessibilityRole="button"
              onPress={() => setAll(true)}
              contentClassName="min-h-[44px] justify-center"
            >
              <Text className="text-xs text-foreground-muted">{gt`${{ count: tasks.length - page.end }} more`}</Text>
            </InkPressable>
          ) : null}
        </View>
      </TranscriptBody>
    </View>
  );
}

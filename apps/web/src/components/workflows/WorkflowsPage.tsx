import { useAtomCommand } from "~/state/use-atom-command";
import {
  EnvironmentId,
  type WorkflowDefinitionFiles,
  type WorkflowQuestion,
  type WorkflowRunDetail as WorkflowRunDetailData,
} from "@t3tools/contracts";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { useEffect, useState, type ChangeEvent } from "react";

import {
  allWorkflowRunNodes,
  defaultWorkflowListTab,
  defaultWorkflowRunId,
  groupWorkflowRuns,
  readWorkflowQuestion,
  workflowQuestionKinds,
  workflowRunAsksKind,
  workflowRunLists,
  workflowRunNow,
  workflowRunState,
  type WorkflowListTab,
  type WorkflowRunNode,
} from "@t3tools/client-runtime/workflows";
import { isMacPlatform } from "../../lib/utils";
import { useEnvironments, usePrimaryEnvironmentId } from "../../state/environments";
import { useEnvironmentQuery, type EnvironmentQueryView } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { Button } from "../ui/button";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import {
  useWorkflowEnvironmentIds,
  useWorkflowSnapshots,
  useWorkflowsStarting,
} from "./useWorkflowEnvironmentIds";
import { isSaveChord, workflowDefinitionDiskChange } from "./workflowDefinitionDraft.logic";

export interface WorkflowsSearch {
  readonly env?: string | undefined;
  readonly run?: string | undefined;
  readonly tab?: WorkflowListTab;
  readonly kind?: string;
  readonly definitions?: boolean;
  readonly file?: string | undefined;
}

interface QuestionDraft {
  readonly choice?: string;
  readonly reason: string;
}

const questionDraftKey = (environmentId: EnvironmentId, question: WorkflowQuestion) =>
  `${environmentId}:${question.runId}:${question.name}`;

function containsWorkflowRun(nodes: ReadonlyArray<WorkflowRunNode>, runId: string): boolean {
  return nodes.some(
    (node) => node.run.runId === runId || containsWorkflowRun(node.children, runId),
  );
}

const tabs: ReadonlyArray<{ readonly value: WorkflowListTab; readonly label: string }> = [
  { value: "needs-you", label: "Needs you" },
  { value: "running", label: "Running" },
  { value: "all", label: "All" },
];

export function WorkflowsPage() {
  const search = useSearch({ from: "/_chat/workflows" });
  const navigate = useNavigate();
  const environments = useEnvironments().environments;
  const primaryId = usePrimaryEnvironmentId();
  const enabledIds = useWorkflowEnvironmentIds();
  const snapshots = useWorkflowSnapshots();
  const askedEnvironmentId = search.env !== undefined ? EnvironmentId.make(search.env) : null;
  const starting = useWorkflowsStarting(askedEnvironmentId);
  const [questionDrafts, setQuestionDrafts] = useState<Readonly<Record<string, QuestionDraft>>>(
    () => ({}),
  );
  const environmentId =
    enabledIds.find((id) => id === search.env) ??
    (search.env === undefined
      ? (enabledIds.find((id) => id === primaryId) ?? enabledIds[0])
      : undefined) ??
    null;
  const snapshot = snapshots.find((entry) => entry.environmentId === environmentId);
  const current = snapshot?.result._tag === "Success" ? snapshot.result.value : null;
  const groups =
    current === null ? null : groupWorkflowRuns(current.workflows, current.runs, current.questions);
  const tab = search.tab ?? (groups === null ? "needs-you" : defaultWorkflowListTab(groups));
  const selectedQuestionKind =
    search.kind === undefined
      ? undefined
      : search.kind === "other"
        ? ""
        : search.kind.startsWith("kind:")
          ? search.kind.slice(5)
          : search.kind;
  const selectedQuestionFilter =
    selectedQuestionKind === undefined
      ? "all"
      : selectedQuestionKind === ""
        ? "other"
        : `kind:${selectedQuestionKind}`;
  const questionKinds = workflowQuestionKinds(
    snapshots.flatMap(({ result }) =>
      result._tag === "Success"
        ? [
            {
              workflows: result.value.workflows,
              nodes: groupWorkflowRuns(
                result.value.workflows,
                result.value.runs,
                result.value.questions,
              ).needsYou,
            },
          ]
        : [],
    ),
    selectedQuestionKind ?? null,
  );
  const listed = groups === null ? [] : workflowRunLists(groups)[tab];
  const filtered =
    tab === "needs-you" && selectedQuestionKind !== undefined
      ? listed.filter((node) =>
          workflowRunAsksKind(current?.workflows ?? [], node, selectedQuestionKind),
        )
      : listed;
  const selectedRunId = search.run ?? (groups === null ? null : defaultWorkflowRunId(groups));
  const runQuery = useEnvironmentQuery(
    environmentId === null || selectedRunId === null
      ? null
      : serverEnvironment.workflowRun({ environmentId, input: { runId: selectedRunId } }),
  );
  const definitionQuery = useEnvironmentQuery(
    environmentId === null || search.definitions !== true
      ? null
      : serverEnvironment.workflowDefinition({ environmentId, input: {} }),
  );
  const snapshotSelectedNode =
    groups === null
      ? null
      : (allWorkflowRunNodes(groups).find((node) => node.run.runId === selectedRunId) ?? null);
  const selectedNode: WorkflowRunNode | null =
    snapshotSelectedNode ??
    (runQuery.data !== null && runQuery.data.run.runId === selectedRunId
      ? {
          run: runQuery.data.run,
          children: (runQuery.data.children ?? []).map((child) => ({
            run: child,
            children: [],
            questions: [],
          })),
          questions: [],
        }
      : null);
  const visible =
    selectedNode !== null && !containsWorkflowRun(filtered, selectedNode.run.runId)
      ? [selectedNode, ...filtered]
      : filtered;
  const move = (next: WorkflowsSearch) => void navigate({ to: "/workflows", search: next });
  const chooseEnvironment = (event: ChangeEvent<HTMLSelectElement>) => {
    const next = enabledIds.find((id) => id === event.currentTarget.value);
    if (next !== undefined)
      move({ env: next, ...(search.definitions ? { definitions: true } : {}) });
  };
  const environmentLabel =
    environments.find((entry) => entry.environmentId === environmentId)?.label ?? environmentId;

  const updateQuestionDraft = (key: string, next: QuestionDraft | null) => {
    setQuestionDrafts((previous) => {
      if (next === null) {
        if (!(key in previous)) return previous;
        const { [key]: _removed, ...rest } = previous;
        return rest;
      }
      return { ...previous, [key]: next };
    });
  };

  return (
    <div className="flex h-dvh min-h-0 flex-col overflow-hidden">
      <WorkspacePageHeader className="border-b">
        <h1 className="min-w-0 flex-1 truncate text-sm font-semibold">Workflows</h1>
        {enabledIds.length > 1 ? (
          <select
            aria-label="Workflow environment"
            value={environmentId ?? ""}
            onChange={chooseEnvironment}
          >
            {enabledIds.map((id) => (
              <option key={id} value={id}>
                {environments.find((entry) => entry.environmentId === id)?.label ?? id}
              </option>
            ))}
          </select>
        ) : environmentId !== null ? (
          <span className="truncate text-xs text-muted-foreground">{environmentLabel}</span>
        ) : null}
        <Button
          size="sm"
          variant={search.definitions ? "secondary" : "ghost"}
          onClick={() =>
            move({
              ...(environmentId === null ? {} : { env: environmentId }),
              ...(selectedRunId === null ? {} : { run: selectedRunId }),
              ...(search.definitions ? {} : { definitions: true }),
            })
          }
        >
          {search.definitions ? "Runs" : "Definitions"}
        </Button>
      </WorkspacePageHeader>

      {search.definitions ? (
        <WorkflowDefinitions
          environmentId={environmentId}
          starting={starting}
          query={definitionQuery}
          selectedFile={search.file ?? null}
          onSelect={(file) =>
            move({
              ...(environmentId === null ? {} : { env: environmentId }),
              definitions: true,
              ...(file === null ? {} : { file }),
            })
          }
        />
      ) : environmentId === null ? (
        starting ? (
          <div className="m-auto max-w-lg p-8 text-center">
            <p className="text-sm text-muted-foreground" role="status">
              Loading workflow runs…
            </p>
          </div>
        ) : (
          <div className="m-auto max-w-lg p-8 text-center">
            <h2 className="text-lg font-semibold">Workflows are unavailable</h2>
            <p className="mt-2 text-sm text-muted-foreground">
              Connect to a server with workflows enabled in Settings → Labs.
            </p>
            <Link className="mt-4 inline-block text-sm text-primary underline" to="/settings">
              Open settings
            </Link>
          </div>
        )
      ) : (
        <div className="flex min-h-0 flex-1">
          <section className="flex min-h-0 w-full max-w-md flex-col border-r md:w-[min(42vw,30rem)]">
            <div className="flex items-center gap-1 border-b p-2">
              {tabs.map((item) => (
                <Button
                  key={item.value}
                  size="sm"
                  variant={tab === item.value ? "secondary" : "ghost"}
                  onClick={() =>
                    move({
                      env: environmentId,
                      tab: item.value,
                      ...(selectedRunId === null ? {} : { run: selectedRunId }),
                    })
                  }
                >
                  {item.label}
                </Button>
              ))}
            </div>
            {tab === "needs-you" && questionKinds.length > 0 ? (
              <label className="flex items-center gap-2 border-b px-3 py-2 text-xs text-muted-foreground">
                Question kind
                <select
                  aria-label="Filter by question kind"
                  className="min-w-0 flex-1 rounded-md border bg-background px-2 py-1 text-foreground"
                  value={selectedQuestionFilter}
                  onChange={(event) =>
                    move({
                      env: environmentId,
                      tab,
                      ...(event.currentTarget.value === "all"
                        ? {}
                        : { kind: event.currentTarget.value }),
                    })
                  }
                >
                  <option value="all">All kinds</option>
                  {questionKinds.map(({ kind, label, count }) => (
                    <option key={kind} value={kind === "" ? "other" : `kind:${kind}`}>
                      {label ?? "Other"} ({count})
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
            <div className="min-h-0 flex-1 overflow-y-auto p-2">
              {visible.length === 0 ? (
                <p className="p-4 text-sm text-muted-foreground">
                  {tab === "needs-you"
                    ? "No workflow questions need your attention."
                    : "No workflow runs to show."}
                </p>
              ) : (
                visible.map((node) => (
                  <WorkflowRunTree
                    key={node.run.runId}
                    node={node}
                    selectedRunId={selectedRunId}
                    onSelect={(runId) => move({ env: environmentId, tab, run: runId })}
                  />
                ))
              )}
            </div>
          </section>
          <WorkflowRunDetail
            environmentId={environmentId}
            node={selectedNode}
            detail={runQuery.data}
            error={runQuery.error}
            questionDrafts={questionDrafts}
            onUpdateQuestionDraft={updateQuestionDraft}
            onSelectRun={(runId) => move({ env: environmentId, tab, run: runId })}
            onAnswered={(runId) =>
              move({
                env: environmentId,
                tab: tab === "needs-you" ? "all" : tab,
                run: runId,
              })
            }
          />
        </div>
      )}
    </div>
  );
}

function WorkflowRunTree({
  node,
  selectedRunId,
  onSelect,
}: {
  readonly node: WorkflowRunNode;
  readonly selectedRunId: string | null;
  readonly onSelect: (runId: string) => void;
}) {
  const state = workflowRunState(node);
  return (
    <div className="mb-1">
      <button
        type="button"
        aria-current={selectedRunId === node.run.runId ? "page" : undefined}
        className="flex w-full min-w-0 items-start gap-2 rounded-md p-2 text-left hover:bg-muted/60 aria-[current=page]:bg-muted"
        onClick={() => onSelect(node.run.runId)}
      >
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium">
            {node.run.title || node.run.workflow}
          </span>
          <span className="mt-0.5 block truncate text-xs text-muted-foreground">
            {workflowRunNow(node)}
          </span>
        </span>
        <span className="shrink-0 text-xs text-muted-foreground">{state.word}</span>
      </button>
      {node.children.length > 0 ? (
        <div className="ml-4 border-l pl-1">
          {node.children.map((child) => (
            <WorkflowRunTree
              key={child.run.runId}
              node={child}
              selectedRunId={selectedRunId}
              onSelect={onSelect}
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}

function WorkflowRunDetail({
  environmentId,
  node,
  detail,
  error,
  questionDrafts,
  onUpdateQuestionDraft,
  onSelectRun,
  onAnswered,
}: {
  readonly environmentId: EnvironmentId;
  readonly node: WorkflowRunNode | null;
  readonly detail: WorkflowRunDetailData | null;
  readonly error: string | null;
  readonly questionDrafts: Readonly<Record<string, QuestionDraft>>;
  readonly onUpdateQuestionDraft: (key: string, next: QuestionDraft | null) => void;
  readonly onSelectRun: (runId: string) => void;
  readonly onAnswered: (runId: string) => void;
}) {
  const resume = useAtomCommand(serverEnvironment.resumeWorkflowRun);
  const cancel = useAtomCommand(serverEnvironment.cancelWorkflowRun);
  const runId = detail?.run.runId ?? node?.run.runId ?? null;
  const parentRunId = detail?.run.parentRunId ?? node?.run.parentRunId ?? null;
  const childRuns = detail?.children ?? [];
  const questions = node?.questions ?? [];
  if (runId === null)
    return (
      <section className="hidden min-w-0 flex-1 p-8 text-sm text-muted-foreground md:block">
        Choose a workflow run to see its steps.
      </section>
    );
  return (
    <section className="min-h-0 min-w-0 flex-1 overflow-y-auto p-4 md:p-6">
      {error ? (
        <p role="alert" className="mb-3 text-sm text-destructive">
          {error}
        </p>
      ) : null}
      <header className="flex flex-wrap items-start justify-between gap-3 border-b pb-4">
        <div className="min-w-0">
          <h2 className="truncate text-lg font-semibold">
            {detail?.run.title ?? node?.run.title ?? "Workflow run"}
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            {detail?.run.workflow ?? node?.run.workflow} · {detail?.run.status ?? node?.run.status}
          </p>
          {parentRunId ? (
            <button
              type="button"
              className="mt-1 text-xs text-primary underline"
              onClick={() => onSelectRun(parentRunId)}
            >
              Open parent run
            </button>
          ) : null}
        </div>
        <div className="flex gap-2">
          {(detail?.run.status ?? node?.run.status) === "paused" ? (
            <Button size="sm" onClick={() => void resume({ environmentId, input: { runId } })}>
              Resume
            </Button>
          ) : null}
          {(detail?.run.endedAt ?? node?.run.endedAt) === null ? (
            <Button
              size="sm"
              variant="outline"
              onClick={() => void cancel({ environmentId, input: { runId } })}
            >
              Cancel run
            </Button>
          ) : null}
        </div>
      </header>
      {questions.map((question) => {
        const draftKey = questionDraftKey(environmentId, question);
        return (
          <WorkflowQuestionCard
            key={draftKey}
            environmentId={environmentId}
            question={question}
            draft={questionDrafts[draftKey]}
            onDraftChange={(next) => onUpdateQuestionDraft(draftKey, next)}
            onAnswered={() => onAnswered(question.runId)}
          />
        );
      })}
      <ol className="mt-5 space-y-3">
        {detail?.steps.map((step) => (
          <li key={`${step.name}:${step.startedAt}`} className="rounded-lg border p-3">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h3 className="text-sm font-medium">{step.name}</h3>
              <span className="text-xs text-muted-foreground">
                {step.kind} · {step.status}
                {step.attempts > 1 ? ` · try ${step.attempts}` : ""}
              </span>
            </div>
            {step.detail ? (
              <p className="mt-2 whitespace-pre-wrap text-sm text-muted-foreground">
                {step.detail}
              </p>
            ) : null}
            {step.said ? <p className="mt-2 whitespace-pre-wrap text-sm">{step.said}</p> : null}
            {step.threadId ? (
              <Link
                className="mt-2 inline-block text-xs text-primary underline"
                to="/$environmentId/$threadId"
                params={{
                  environmentId: step.environmentId ?? environmentId,
                  threadId: step.threadId,
                }}
              >
                Open agent thread
              </Link>
            ) : null}
          </li>
        ))}
      </ol>
      {childRuns.length > 0 ? (
        <section className="mt-5 border-t pt-4">
          <h3 className="text-sm font-medium">Invoked runs</h3>
          <ul className="mt-2 space-y-1 text-sm">
            {childRuns.map((child) => (
              <li key={child.runId} className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  className="truncate text-left text-primary underline"
                  onClick={() => onSelectRun(child.runId)}
                >
                  {child.title || child.workflow}
                </button>
                <span className="shrink-0 text-xs text-muted-foreground">{child.status}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {detail?.references.length ? (
        <section className="mt-5 border-t pt-4">
          <h3 className="text-sm font-medium">References</h3>
          <ul className="mt-2 space-y-1 text-sm">
            {detail.references.map((reference) => (
              <li key={`${reference.kind}:${reference.key}`}>
                {reference.url ? (
                  <a
                    className="text-primary underline"
                    href={reference.url}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {reference.title || reference.url}
                  </a>
                ) : (
                  <span>{reference.title || reference.key}</span>
                )}
                {reference.state ? (
                  <span className="ml-2 text-xs text-muted-foreground">{reference.state}</span>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </section>
  );
}

function WorkflowQuestionCard({
  environmentId,
  question,
  draft,
  onDraftChange,
  onAnswered,
}: {
  readonly environmentId: EnvironmentId;
  readonly question: WorkflowQuestion;
  readonly draft: QuestionDraft | undefined;
  readonly onDraftChange: (next: QuestionDraft | null) => void;
  readonly onAnswered: () => void;
}) {
  const answer = useAtomCommand(serverEnvironment.answerWorkflowQuestion);
  const withdraw = useAtomCommand(serverEnvironment.withdrawWorkflowQuestion);
  const [reasonFocused, setReasonFocused] = useState(false);
  const view = readWorkflowQuestion(question);
  const choice = draft?.choice ?? view.choices[0]?.value ?? "";
  const reason = draft?.reason ?? "";
  const choiceInfo = view.choices.find((entry) => entry.value === choice);
  const needsReason = choiceInfo?.requireReason === true;
  const canSubmit = choice !== "" && !(needsReason && reason.trim() === "");
  const mac = typeof navigator !== "undefined" && isMacPlatform(navigator.platform);
  const submitAnswer = () => {
    if (!canSubmit) return;
    void answer({
      environmentId,
      input: {
        runId: question.runId,
        name: question.name,
        choice,
        ...(reason.trim() === "" ? {} : { reason: reason.trim() }),
      },
    }).then((result) => {
      if (result._tag === "Success") {
        onDraftChange(null);
        onAnswered();
      }
    });
  };
  return (
    <form
      className="my-4 rounded-lg border border-primary/30 bg-primary/5 p-4"
      onSubmit={(event) => {
        event.preventDefault();
        submitAnswer();
      }}
    >
      <h3 className="font-medium">{view.title}</h3>
      {view.body ? <p className="mt-2 whitespace-pre-wrap text-sm">{view.body}</p> : null}
      {view.links.map((link) => (
        <a
          key={link.url}
          className="mr-3 mt-2 inline-block text-sm text-primary underline"
          href={link.url}
          target="_blank"
          rel="noreferrer"
        >
          {link.label}
        </a>
      ))}
      <label className="mt-3 block text-xs font-medium">
        Answer
        <select
          className="mt-1 block w-full rounded-md border bg-background px-2 py-1.5 text-sm"
          value={choice}
          onChange={(event) => onDraftChange({ choice: event.currentTarget.value, reason })}
        >
          <option value="">Choose an answer</option>
          {view.choices.map((item) => (
            <option key={item.value} value={item.value}>
              {item.value}
            </option>
          ))}
        </select>
      </label>
      {choiceInfo?.description ? (
        <p className="mt-1 text-xs text-muted-foreground">{choiceInfo.description}</p>
      ) : null}
      <label className="mt-3 block text-xs font-medium">
        Reason{needsReason ? " (required)" : ""}
        <textarea
          className="mt-1 block min-h-16 w-full rounded-md border bg-background p-2 text-sm"
          value={reason}
          onFocus={() => setReasonFocused(true)}
          onBlur={() => setReasonFocused(false)}
          onChange={(event) => onDraftChange({ choice, reason: event.currentTarget.value })}
          onKeyDown={(event) => {
            if (
              !event.defaultPrevented &&
              !event.nativeEvent.isComposing &&
              (mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey) &&
              event.key === "Enter"
            ) {
              event.preventDefault();
              submitAnswer();
            }
          }}
        />
      </label>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Button size="sm" type="submit" disabled={!canSubmit}>
          Answer
        </Button>
        <Button
          size="sm"
          type="button"
          variant="outline"
          onClick={() =>
            void withdraw({
              environmentId,
              input: { runId: question.runId, name: question.name },
            }).then((result) => {
              if (result._tag === "Success") onDraftChange(null);
            })
          }
        >
          Withdraw question
        </Button>
        {reasonFocused || needsReason ? (
          <span className="text-xs text-muted-foreground">
            {mac ? "⌘ Enter" : "Ctrl Enter"} to confirm
          </span>
        ) : null}
      </div>
    </form>
  );
}

function WorkflowDefinitions({
  environmentId,
  starting,
  query,
  selectedFile,
  onSelect,
}: {
  readonly environmentId: EnvironmentId | null;
  readonly starting: boolean;
  readonly query: EnvironmentQueryView<WorkflowDefinitionFiles>;
  readonly selectedFile: string | null;
  readonly onSelect: (file: string | null) => void;
}) {
  const [source, setSource] = useState("");
  const [baseline, setBaseline] = useState("");
  const [loadedFile, setLoadedFile] = useState<string | null>(null);
  const [staleSource, setStaleSource] = useState<string | null>(null);
  const [newName, setNewName] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const save = useAtomCommand(serverEnvironment.saveWorkflowDefinition);
  const remove = useAtomCommand(serverEnvironment.deleteWorkflowDefinition);
  const file = query.data?.files.find((entry) => entry.name === selectedFile);
  useEffect(() => {
    if (selectedFile !== loadedFile) {
      const nextSource = file?.source ?? "";
      setLoadedFile(selectedFile);
      setSource(nextSource);
      setBaseline(nextSource);
      setStaleSource(null);
      setMessage(null);
      return;
    }
    if (file === undefined) return;
    switch (workflowDefinitionDiskChange({ baseline, edited: source, disk: file.source })) {
      case "unchanged":
        setStaleSource(null);
        return;
      case "follow":
        setSource(file.source);
        setBaseline(file.source);
        setStaleSource(null);
        setMessage(null);
        return;
      case "conflict":
        setStaleSource(file.source);
        return;
    }
  }, [baseline, file?.source, loadedFile, selectedFile, source]);
  if (environmentId === null)
    return (
      <p
        className="m-auto p-8 text-sm text-muted-foreground"
        role={starting ? "status" : undefined}
      >
        {starting ? "Loading the workflow files…" : "No connected workflow environment."}
      </p>
    );
  const canSave = selectedFile !== null && source !== baseline && staleSource === null;
  const saveDefinition = () => {
    if (!canSave || selectedFile === null) return;
    const submittedSource = source;
    void save({
      environmentId,
      input: { name: selectedFile, source: submittedSource },
    }).then((result) => {
      const accepted =
        result._tag === "Success" && (result.value.changed || result.value.problems.length === 0);
      if (accepted) {
        setBaseline(submittedSource);
        setStaleSource(null);
      }
      setMessage(
        result._tag === "Success"
          ? result.value.problems.map((problem) => problem.message).join("\n") || "Saved."
          : "Could not save definition.",
      );
      query.refresh();
    });
  };
  return (
    <div className="flex min-h-0 flex-1">
      <aside className="w-64 shrink-0 overflow-y-auto border-r p-3">
        <h2 className="mb-2 text-sm font-semibold">Definition files</h2>
        {query.error ? (
          <p role="alert" className="text-xs text-destructive">
            {query.error}
          </p>
        ) : null}
        {query.data?.files.map((entry) => (
          <button
            key={entry.name}
            type="button"
            className="block w-full truncate rounded px-2 py-1.5 text-left text-sm hover:bg-muted"
            aria-current={selectedFile === entry.name ? "page" : undefined}
            onClick={() => onSelect(entry.name)}
          >
            {entry.name}
          </button>
        ))}
        {!query.data?.single ? (
          <form
            className="mt-3 border-t pt-3"
            onSubmit={(event) => {
              event.preventDefault();
              if (newName.trim() !== "") {
                onSelect(newName.trim());
                setNewName("");
                setSource("");
              }
            }}
          >
            <label className="text-xs font-medium">
              New file name
              <input
                className="mt-1 w-full rounded-md border bg-background px-2 py-1 text-sm"
                value={newName}
                onChange={(event) => setNewName(event.currentTarget.value)}
              />
            </label>
            <Button className="mt-2" size="sm" type="submit" variant="outline">
              Create
            </Button>
          </form>
        ) : null}
        <p className="mt-3 break-all text-xs text-muted-foreground">{query.data?.directory}</p>
      </aside>
      <section className="flex min-w-0 flex-1 flex-col p-3">
        {selectedFile === null ? (
          <p className="m-auto text-sm text-muted-foreground">Choose a workflow file to edit.</p>
        ) : (
          <>
            <div className="mb-2 flex items-center justify-between gap-2">
              <h2 className="truncate text-sm font-semibold">{selectedFile}</h2>
              <div className="flex gap-2">
                {file ? (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      const files = query.data?.files ?? [];
                      const deletedIndex = files.findIndex((entry) => entry.name === selectedFile);
                      const nextFile = files[deletedIndex + 1] ?? files[deletedIndex - 1] ?? null;
                      void remove({ environmentId, input: { name: selectedFile } }).then(
                        (result) => {
                          const deleted = result._tag === "Success" && result.value.changed;
                          setMessage(
                            result._tag === "Success"
                              ? result.value.problems
                                  .map((problem) => problem.message)
                                  .join("\n") ||
                                  (deleted ? "File deleted." : "File was not deleted.")
                              : "Could not delete file.",
                          );
                          if (deleted) onSelect(nextFile?.name ?? null);
                          query.refresh();
                        },
                      );
                    }}
                  >
                    Delete
                  </Button>
                ) : null}
                <Button size="sm" disabled={!canSave} onClick={saveDefinition}>
                  Save
                </Button>
              </div>
            </div>
            {message ? (
              <p role="status" className="mb-2 whitespace-pre-wrap text-xs text-muted-foreground">
                {message}
              </p>
            ) : null}
            {staleSource !== null ? (
              <div className="mb-2 rounded-md border border-warning/30 bg-warning/5 p-3 text-xs">
                <p>This file changed on the server while you were editing.</p>
                <div className="mt-2 flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    type="button"
                    variant="outline"
                    onClick={() => {
                      setSource(staleSource);
                      setBaseline(staleSource);
                      setStaleSource(null);
                    }}
                  >
                    Use server version
                  </Button>
                  <Button
                    size="sm"
                    type="button"
                    variant="outline"
                    onClick={() => {
                      setBaseline(staleSource);
                      setStaleSource(null);
                    }}
                  >
                    Overwrite with my edits
                  </Button>
                </div>
              </div>
            ) : null}
            <textarea
              aria-label={`Workflow definition ${selectedFile}`}
              className="min-h-0 flex-1 resize-none rounded-md border bg-background p-3 font-mono text-xs"
              spellCheck={false}
              value={source}
              onChange={(event) => {
                setSource(event.currentTarget.value);
                setMessage(null);
              }}
              onKeyDown={(event) => {
                if (
                  event.defaultPrevented ||
                  event.nativeEvent.isComposing ||
                  event.repeat ||
                  !isSaveChord(
                    event,
                    typeof navigator !== "undefined" && isMacPlatform(navigator.platform),
                  )
                ) {
                  return;
                }
                event.preventDefault();
                saveDefinition();
              }}
            />
          </>
        )}
      </section>
    </div>
  );
}

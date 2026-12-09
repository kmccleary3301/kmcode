import {
  foldSearchQuery,
  projectSearchPathTerm,
  rankSearchGroups,
  scoreSearchTerms,
  scoreThreadSearch,
  type ThreadSearchSubject,
} from "@t3tools/shared/paletteSearch";
import {
  filterSearchableThreads,
  threadSearchSubject,
} from "@t3tools/client-runtime/state/thread-search";
import type {
  CommandPaletteLinkedThreads,
  WorkspaceFolderPickerTarget,
} from "../commandPaletteBus";
import {
  type EnvironmentId,
  type ProjectId,
  type FilesystemBrowseEntry,
  type KeybindingCommand,
  THREAD_JUMP_KEYBINDING_COMMANDS,
} from "@t3tools/contracts";
import { filterFilesystemBrowseEntries } from "@t3tools/client-runtime/state/filesystem";
import type { SidebarThreadSortOrder } from "@t3tools/contracts/settings";
import type { AppearanceCommand, AppearanceSnapshot } from "@t3tools/client-runtime/appearance";
import { type ReactNode } from "react";
import { sortThreads } from "../lib/threadSort";
import { formatRelativeTimeLabel } from "../timestampFormat";
import { type Project, type SidebarThreadSummary, type Thread } from "../types";
import type { DraftId } from "../composerDraftStore";
import { isSidebarSubagentThread } from "./Sidebar.logic";

export const RECENT_THREAD_LIMIT = 12;
export const ITEM_ICON_CLASS = "size-4 text-icon-muted";
export const ADDON_ICON_CLASS = "size-4";

export function isImeCompositionKey(isComposing: boolean, keyCode: number): boolean {
  return isComposing || keyCode === 229;
}

/** A PR's relations include archived threads that normal palette search omits. */
export function buildLinkedThreadActionItems(
  input: CommandPaletteLinkedThreads & {
    query: string;
    icon: ReactNode;
    runThread: (thread: Pick<SidebarThreadSummary, "environmentId" | "id">) => Promise<void>;
  },
): CommandPaletteActionItem[] {
  return input.threads.map((thread) => ({
    kind: "action",
    value: `thread:${input.environmentId}:${thread.id}`,
    title: thread.title || "Untitled thread",
    description: thread.archivedAt === null ? "Linked thread" : "Archived thread",
    searchTerms: [input.query, thread.title],
    icon: input.icon,
    run: () => input.runThread({ environmentId: input.environmentId, id: thread.id }),
  }));
}

export function browseInputEndPaddingClass(input: {
  readonly willCreateProjectPath: boolean;
  readonly hasHighlightedBrowseItem: boolean;
}): string {
  if (input.willCreateProjectPath) {
    return "*:data-[slot=autocomplete-input]:pe-38!";
  }
  if (input.hasHighlightedBrowseItem) {
    return "*:data-[slot=autocomplete-input]:pe-30!";
  }
  return "*:data-[slot=autocomplete-input]:pe-24!";
}

/**
 * The global search overlay hosts three mutually exclusive surfaces: the
 * command palette (⌘K), the project file picker (⌘P), and project content
 * search (⇧⌘F). One reducer owns open/mode state so the surfaces can never
 * stack and re-triggering a mode's shortcut toggles it closed.
 */
export type SearchOverlayMode = "command" | "files" | "content";

export type CommandPaletteOpenIntent =
  | { readonly kind: "add-project"; readonly draftId?: DraftId }
  | { readonly kind: "new-thread-in" | "change-theme" }
  | { readonly kind: "change-workspace-folder"; readonly target: WorkspaceFolderPickerTarget }
  | {
      readonly kind: "search";
      readonly query: string;
      readonly linkedThreads?: CommandPaletteLinkedThreads;
    };

export interface CommandPaletteUiState {
  readonly open: boolean;
  readonly mode: SearchOverlayMode;
  readonly openIntent: CommandPaletteOpenIntent | null;
}

export type CommandPaletteUiAction =
  | { readonly _tag: "SetOpen"; readonly open: boolean }
  | { readonly _tag: "ToggleMode"; readonly mode: SearchOverlayMode }
  | {
      readonly _tag: "OpenSearch";
      readonly query: string;
      readonly linkedThreads?: CommandPaletteLinkedThreads;
    }
  | { readonly _tag: "OpenAddProject"; readonly draftId?: DraftId }
  | { readonly _tag: "OpenNewThreadIn" }
  | { readonly _tag: "OpenWorkspaceFolder"; readonly target: WorkspaceFolderPickerTarget }
  | { readonly _tag: "OpenChangeTheme" }
  | { readonly _tag: "ClearOpenIntent" };

export function reduceCommandPaletteUiState(
  state: CommandPaletteUiState,
  action: CommandPaletteUiAction,
): CommandPaletteUiState {
  switch (action._tag) {
    case "SetOpen":
      return action.open
        ? { open: true, mode: "command", openIntent: state.openIntent }
        : { ...state, open: false, openIntent: null };
    case "ToggleMode":
      return state.open && state.mode === action.mode
        ? { ...state, open: false, openIntent: null }
        : { open: true, mode: action.mode, openIntent: null };
    case "OpenSearch":
      return {
        open: true,
        mode: "command",
        openIntent: {
          kind: "search",
          query: action.query,
          ...(action.linkedThreads ? { linkedThreads: action.linkedThreads } : {}),
        },
      };
    case "OpenAddProject":
      return {
        open: true,
        mode: "command",
        openIntent: {
          kind: "add-project",
          ...(action.draftId !== undefined ? { draftId: action.draftId } : {}),
        },
      };
    case "OpenNewThreadIn":
      return { open: true, mode: "command", openIntent: { kind: "new-thread-in" } };
    case "OpenWorkspaceFolder":
      return {
        open: true,
        mode: "command",
        openIntent: { kind: "change-workspace-folder", target: action.target },
      };
    case "OpenChangeTheme":
      return { open: true, mode: "command", openIntent: { kind: "change-theme" } };
    case "ClearOpenIntent":
      return state.openIntent ? { ...state, openIntent: null } : state;
  }
}

export interface CommandPaletteThreadContentMatch {
  readonly source: "user" | "assistant";
  readonly snippet: string;
  readonly query: string;
}

export interface CommandPaletteItem {
  readonly kind: "action" | "submenu";
  readonly value: string;
  readonly searchTerms: ReadonlyArray<string>;
  readonly title: ReactNode;
  readonly description?: ReactNode;
  readonly threadContentMatch?: CommandPaletteThreadContentMatch;
  readonly threadSearch?: ThreadSearchSubject;
  readonly timestamp?: string;
  readonly icon: ReactNode;
  readonly disabled?: boolean;
  /** Optional content rendered inline before the title text. */
  readonly titleLeadingContent?: ReactNode;
  /** Optional content rendered inline after the title text (before the timestamp). */
  readonly titleTrailingContent?: ReactNode;
  readonly shortcutCommand?: KeybindingCommand;
  /** Sorts after every other match in its group; see `SettingsSearchItem.secondary`. */
  readonly secondary?: boolean;
}

export interface CommandPaletteActionItem extends CommandPaletteItem {
  readonly kind: "action";
  readonly keepOpen?: boolean;
  readonly pin?: {
    readonly name: string;
    readonly pinned: boolean;
    readonly toggle: () => void;
  };
  readonly run: () => Promise<void>;
}

export interface CommandPaletteSubmenuItem extends CommandPaletteItem {
  readonly kind: "submenu";
  readonly addonIcon: ReactNode;
  readonly groups: ReadonlyArray<CommandPaletteGroup>;
  readonly initialQuery?: string;
}

export interface CommandPaletteGroup {
  readonly value: string;
  readonly label: string;
  readonly items: ReadonlyArray<CommandPaletteActionItem | CommandPaletteSubmenuItem>;
}

export interface CommandPaletteView {
  readonly addonIcon: ReactNode;
  readonly groups: ReadonlyArray<CommandPaletteGroup>;
  readonly initialQuery?: string;
}

export type CommandPaletteRow =
  | {
      readonly kind: "label";
      readonly key: string;
      readonly label: string;
      readonly first: boolean;
    }
  | {
      readonly kind: "item";
      readonly key: string;
      readonly item: CommandPaletteActionItem | CommandPaletteSubmenuItem;
      /** Position among enabled items, or null for disabled rows the keyboard skips. */
      readonly itemIndex: number | null;
    };

/**
 * Flattens groups into the rows a virtualized list renders. `itemValues` is the
 * highlightable item order Base UI navigates; `rowIndexByItemIndex` maps a
 * highlight back to its row for scrolling.
 */
export function buildCommandPaletteRows(groups: ReadonlyArray<CommandPaletteGroup>) {
  const rows: CommandPaletteRow[] = [];
  const itemValues: string[] = [];
  const rowIndexByItemIndex: number[] = [];
  for (const group of groups) {
    if (group.label) {
      rows.push({
        kind: "label",
        key: `group:${group.value}`,
        label: group.label,
        first: rows.length === 0,
      });
    }
    for (const item of group.items) {
      const itemIndex = item.disabled ? null : itemValues.length;
      if (itemIndex !== null) {
        itemValues.push(item.value);
        rowIndexByItemIndex.push(rows.length);
      }
      rows.push({ kind: "item", key: `${group.value}:${item.value}`, item, itemIndex });
    }
  }
  return { rows, itemValues, rowIndexByItemIndex };
}

/** The enabled item Enter should run for a highlight, whether or not its row is mounted. */
export function findHighlightedCommandPaletteItem(
  groups: ReadonlyArray<CommandPaletteGroup>,
  highlightedItemValue: string | null,
): CommandPaletteActionItem | CommandPaletteSubmenuItem | null {
  if (highlightedItemValue === null) return null;
  for (const group of groups) {
    for (const item of group.items) {
      if (item.value === highlightedItemValue && !item.disabled) return item;
    }
  }
  return null;
}

export function enumerateCommandPaletteItems(
  items: ReadonlyArray<CommandPaletteActionItem>,
): CommandPaletteActionItem[] {
  return items.map((item, index) => {
    const shortcutCommand = THREAD_JUMP_KEYBINDING_COMMANDS[index];
    if (shortcutCommand) return { ...item, shortcutCommand };

    const { shortcutCommand: _shortcutCommand, ...itemWithoutShortcut } = item;
    return itemWithoutShortcut;
  });
}

export type CommandPaletteMode = "root" | "root-browse" | "submenu" | "submenu-browse";

// A project as the palette shows it. `displayName` is the grouped label (for
// example "owner/repo" when projects are merged across machines). Keep `title`
// as the real project title: the automatic project icon is derived from it, and
// every other surface uses the real title, so overriding it desyncs the icon.
export type CommandPaletteProject = Project & { readonly displayName: string };

export function buildCommandPaletteProjectMetadata(input: {
  readonly projects: ReadonlyArray<Pick<Project, "environmentId" | "title" | "workspaceRoot">>;
  readonly locationByEnvironmentId: ReadonlyMap<EnvironmentId, { readonly label: string }>;
}) {
  const searchTerms: string[] = [];
  const environmentLabels = new Set<string>();

  for (const project of input.projects) {
    const label = input.locationByEnvironmentId.get(project.environmentId)?.label ?? "Remote";
    const pathTerm = projectSearchPathTerm(project.workspaceRoot);
    searchTerms.push(project.title, ...(pathTerm ? [pathTerm] : []), label);
    environmentLabels.add(label);
  }

  return { searchTerms, environmentLabels: [...environmentLabels] };
}

export function buildProjectActionItems(input: {
  projects: ReadonlyArray<CommandPaletteProject>;
  valuePrefix: string;
  icon: (project: CommandPaletteProject) => ReactNode;
  runProject: (project: CommandPaletteProject) => Promise<void>;
  searchTerms?: (project: CommandPaletteProject) => ReadonlyArray<string>;
  renderDescription?: (project: CommandPaletteProject) => ReactNode;
  shortcutCommand?: KeybindingCommand;
}): CommandPaletteActionItem[] {
  return input.projects.map((project) => {
    const pathTerm = projectSearchPathTerm(project.workspaceRoot);
    return {
      kind: "action",
      value: `${input.valuePrefix}:${project.environmentId}:${project.id}`,
      searchTerms: [
        project.displayName,
        project.title,
        ...(pathTerm ? [pathTerm] : []),
        ...(input.searchTerms?.(project) ?? []),
      ],
      title: project.displayName,
      description: input.renderDescription?.(project) ?? project.workspaceRoot,
      icon: input.icon(project),
      ...(input.shortcutCommand !== undefined ? { shortcutCommand: input.shortcutCommand } : {}),
      run: async () => {
        await input.runProject(project);
      },
    };
  });
}

export type BuildThreadActionItemsThread = Pick<
  SidebarThreadSummary,
  | "archivedAt"
  | "branch"
  | "createdAt"
  | "environmentId"
  | "id"
  | "lineage"
  | "modelSelection"
  | "projectId"
  | "runtime"
  | "title"
  | "worktreePath"
> &
  Partial<
    Pick<
      SidebarThreadSummary,
      | "delegatedFrom"
      | "handoff"
      | "latestUserAuthoredMessageAt"
      | "lastVisitedAt"
      | "opens"
      | "pinnedAt"
      | "settledOverride"
    >
  > & {
    pullRequests?: SidebarThreadSummary["pullRequests"];
    updatedAt: string;
    latestUserMessageAt?: string | null;
  };

export function buildThreadActionItems<TThread extends BuildThreadActionItemsThread>(input: {
  threads: ReadonlyArray<TThread>;
  activeThread?: Pick<Thread, "environmentId" | "id">;
  projectByKey: ReadonlyMap<string, Pick<Project, "title"> & { readonly isScratch?: boolean }>;
  sortOrder: SidebarThreadSortOrder;
  icon: ReactNode;
  renderLeadingContent?: (thread: TThread) => ReactNode;
  renderTrailingContent?: (thread: TThread) => ReactNode;
  renderDescription?: (thread: TThread, meta: { projectTitle: string | undefined }) => ReactNode;
  environmentLabelOf?: (thread: TThread) => string | null;
  runThread: (thread: TThread) => Promise<void>;
  limit?: number;
}): CommandPaletteActionItem[] {
  const sortedThreads = sortThreads(
    filterSearchableThreads(input.threads).filter((thread) => !isSidebarSubagentThread(thread)),
    input.sortOrder,
  );
  const visibleThreads =
    input.limit === undefined ? sortedThreads : sortedThreads.slice(0, input.limit);

  return visibleThreads.map((thread) => {
    const project = resolveCommandPaletteProject(
      input.projectByKey,
      thread.environmentId,
      thread.projectId,
    );
    const projectTitle = project?.title;
    const searchableProjectTitle = project?.isScratch ? null : projectTitle;
    const descriptionParts: string[] = [];

    if (projectTitle) {
      descriptionParts.push(projectTitle);
    }
    if (thread.branch) {
      descriptionParts.push(`#${thread.branch}`);
    }
    const isCurrent =
      input.activeThread !== undefined &&
      thread.id === input.activeThread.id &&
      thread.environmentId === input.activeThread.environmentId;
    if (isCurrent) {
      descriptionParts.push("Current thread");
    }

    const leadingContent = input.renderLeadingContent?.(thread);
    const trailingContent = input.renderTrailingContent?.(thread);
    const description = input.renderDescription
      ? input.renderDescription(thread, { projectTitle })
      : descriptionParts.join(` · `);

    return Object.assign(
      {
        kind: "action" as const,
        value: `thread:${thread.environmentId}:${thread.id}`,
        searchTerms: [thread.title],
        threadSearch: threadSearchSubject(
          {
            ...thread,
            latestUserMessageAt: thread.latestUserMessageAt ?? null,
            latestUserAuthoredMessageAt: thread.latestUserAuthoredMessageAt ?? null,
            opens: thread.opens ?? null,
          },
          searchableProjectTitle,
          input.environmentLabelOf?.(thread),
        ),
        title: thread.title,
        description,
        timestamp: formatRelativeTimeLabel(
          thread.latestUserMessageAt ?? thread.updatedAt ?? thread.createdAt,
        ),
        icon: input.icon,
        ...(isCurrent ? { secondary: true } : {}),
      },
      leadingContent ? { titleLeadingContent: leadingContent } : {},
      trailingContent ? { titleTrailingContent: trailingContent } : {},
      {
        run: async () => {
          await input.runThread(thread);
        },
      },
    );
  });
}

export function filterCommandPaletteGroups(input: {
  activeGroups: ReadonlyArray<CommandPaletteGroup>;
  query: string;
  isInSubmenu: boolean;
  projectSearchItems: ReadonlyArray<CommandPaletteActionItem>;
  settingsSearchItems?: ReadonlyArray<CommandPaletteActionItem>;
  threadSearchItems: ReadonlyArray<CommandPaletteActionItem>;
  threadMessageItems?: ReadonlyArray<CommandPaletteActionItem>;
  now?: number;
}): CommandPaletteGroup[] {
  const isActionsFilter = input.query.startsWith(">");
  const searchQuery = isActionsFilter ? input.query.slice(1) : input.query;
  const normalizedQuery = foldSearchQuery(searchQuery);

  if (normalizedQuery.length === 0) {
    if (isActionsFilter) {
      return input.activeGroups.filter((group) => group.value === "actions");
    }
    return [...input.activeGroups];
  }

  let baseGroups = [...input.activeGroups];
  if (isActionsFilter) {
    baseGroups = baseGroups.filter((group) => group.value === "actions");
  } else if (!input.isInSubmenu) {
    baseGroups = baseGroups.filter((group) => group.value !== "recent-threads");
  }

  const searchableGroups = [...baseGroups];
  const searchesEverything = !input.isInSubmenu && !isActionsFilter;
  if (searchesEverything) {
    if (input.projectSearchItems.length > 0) {
      searchableGroups.push({
        value: "projects-search",
        label: "Projects",
        items: input.projectSearchItems,
      });
    }
    if (input.settingsSearchItems && input.settingsSearchItems.length > 0) {
      searchableGroups.push({
        value: "settings-search",
        label: "Settings",
        items: input.settingsSearchItems,
      });
    }
    if (input.threadSearchItems.length > 0) {
      searchableGroups.push({
        value: "threads-search",
        label: "Threads",
        items: input.threadSearchItems,
      });
    }
  }

  const now = input.now ?? Date.now();
  const ranked = rankSearchGroups(
    searchableGroups.map((group) => ({ group, items: group.items })),
    (item, options) => {
      const match = item.threadSearch
        ? scoreThreadSearch(normalizedQuery, item.threadSearch, now, options)
        : scoreSearchTerms(normalizedQuery, item.searchTerms, options);
      if (match === null) return null;
      return match;
    },
  );
  const groups = ranked.map(({ group, ranked: entries }) => ({
    value: group.value,
    label: group.label,
    items: entries
      .map(({ item }) => item)
      .sort((left, right) => Number(left.secondary === true) - Number(right.secondary === true)),
  }));

  if (!searchesEverything || !input.threadMessageItems?.length) return groups;
  const listed = new Set(groups.flatMap((group) => group.items.map((item) => item.value)));
  const messageItems = input.threadMessageItems.filter((item) => !listed.has(item.value));
  return messageItems.length === 0
    ? groups
    : [...groups, { value: "threads-messages", label: "In messages", items: messageItems }];
}

export function buildBrowseGroups(input: {
  browseEntries: ReadonlyArray<FilesystemBrowseEntry>;
  browseQuery: string;
  canBrowseUp: boolean;
  upIcon: ReactNode;
  directoryIcon: ReactNode;
  browseUp: () => void | Promise<void>;
  browseTo: (name: string) => void | Promise<void>;
}): CommandPaletteGroup[] {
  const items: CommandPaletteActionItem[] = [];

  if (input.canBrowseUp) {
    items.push({
      kind: "action",
      value: "browse:up",
      searchTerms: [input.browseQuery, ".."],
      title: "..",
      icon: input.upIcon,
      keepOpen: true,
      run: async () => {
        await input.browseUp();
      },
    });
  }

  for (const entry of input.browseEntries) {
    items.push({
      kind: "action",
      value: `browse:${entry.fullPath}`,
      searchTerms: [input.browseQuery, entry.fullPath, entry.name],
      title: entry.name,
      icon: input.directoryIcon,
      keepOpen: true,
      run: async () => {
        await input.browseTo(entry.name);
      },
    });
  }

  return [{ value: "directories", label: "Directories", items }];
}

export function filterPinnedBrowseEntries(input: {
  browseEntries: ReadonlyArray<FilesystemBrowseEntry>;
  filterQuery: string;
  pinnedDirectoryName: string;
  caseSensitive: boolean;
}): ReturnType<typeof filterFilesystemBrowseEntries> {
  const namesMatch = (left: string, right: string) =>
    input.caseSensitive ? left === right : left.toLowerCase() === right.toLowerCase();
  const visibleFilterQuery = namesMatch(input.filterQuery, input.pinnedDirectoryName)
    ? ""
    : input.filterQuery;
  const { visibleEntries } = filterFilesystemBrowseEntries(input.browseEntries, visibleFilterQuery);
  const exactEntry =
    input.filterQuery.length > 0
      ? (input.browseEntries.find((entry) => namesMatch(entry.name, input.filterQuery)) ?? null)
      : null;
  return { visibleEntries, exactEntry };
}

export function buildAppearanceCommandPaletteItem(input: {
  readonly snapshot: AppearanceSnapshot | null;
  readonly icon: ReactNode;
  readonly addonIcon: ReactNode;
  readonly run: (command: AppearanceCommand) => Promise<void>;
  readonly openSettings: () => Promise<void>;
  readonly openAppearanceFolder: (() => Promise<void>) | null;
}): CommandPaletteSubmenuItem {
  const actions: CommandPaletteActionItem[] = [
    {
      kind: "action",
      value: "appearance:settings",
      searchTerms: ["appearance", "settings", "customizations", "packages", "snippets"],
      title: "Open appearance settings",
      description: "Manage packages, variants, snippets, and recovery",
      icon: input.icon,
      run: input.openSettings,
    },
    {
      kind: "action",
      value: "appearance:reload",
      searchTerms: ["appearance", "reload", "refresh", "reconcile"],
      title: "Reload appearance",
      description:
        input.snapshot === null ? "Appearance runtime is still loading" : "Refresh active styles",
      icon: input.icon,
      disabled: input.snapshot === null,
      run: () => input.run({ type: "refresh" }),
    },
    {
      kind: "action",
      value: "appearance:safe-mode",
      searchTerms: ["appearance", "safe mode", "recovery", "disable customizations"],
      title:
        input.snapshot?.safeMode === true
          ? "Reset appearance to leave safe mode"
          : "Enter appearance safe mode",
      description:
        input.snapshot?.safeMode === true
          ? "Clear customizations and keep a recovery copy"
          : "Bypass package CSS and snippets",
      icon: input.icon,
      run: () =>
        input.run(
          input.snapshot?.safeMode === true
            ? { type: "reset" }
            : { type: "safe-mode", enabled: true },
        ),
    },
    {
      kind: "action",
      value: "appearance:reset",
      searchTerms: ["appearance", "reset", "recovery", "defaults"],
      title: "Reset appearance customizations",
      description: "Keep a recovery copy where supported",
      icon: input.icon,
      run: () => input.run({ type: "reset" }),
    },
    input.openAppearanceFolder === null
      ? {
          kind: "action",
          value: "appearance:folder",
          searchTerms: ["appearance", "folder", "open", "reveal"],
          title: "Open appearance folder",
          description: "Only available in the desktop app",
          icon: input.icon,
          disabled: true,
          run: async () => undefined,
        }
      : {
          kind: "action",
          value: "appearance:folder",
          searchTerms: ["appearance", "folder", "open", "reveal"],
          title: "Open appearance folder",
          description: "Reveal local package files",
          icon: input.icon,
          run: input.openAppearanceFolder,
        },
  ];

  if (input.snapshot !== null) {
    for (const id of input.snapshot.order) {
      const packageValue = input.snapshot.packages[id];
      if (packageValue === undefined) continue;
      const defaultVariant =
        packageValue.profile.variants.find(
          (variant) => variant.id === packageValue.profile.defaultVariant,
        ) ?? packageValue.profile.variants[0];
      if (defaultVariant === undefined) continue;
      const packageName = packageValue.profile.metadata.name;
      actions.push({
        kind: "action",
        value: `appearance:profile:${id}`,
        searchTerms: [packageName, id, "profile", "package", "theme", "appearance"],
        title: `Use ${packageName}`,
        description: packageValue.enabled
          ? `Profile · ${defaultVariant.label}`
          : "Disabled package · activating also enables it",
        icon: input.icon,
        run: () =>
          input.run({
            type: "preference",
            preference: {
              ...input.snapshot!.preference,
              mode: defaultVariant.appearance,
              packageId: id,
              variantId: defaultVariant.id,
            },
          }),
      });
      for (const variant of packageValue.profile.variants) {
        actions.push({
          kind: "action",
          value: `appearance:variant:${id}:${variant.id}`,
          searchTerms: [packageName, variant.label, variant.appearance, "variant", "appearance"],
          title: `${packageName}: ${variant.label}`,
          description: `${variant.appearance} variant${packageValue.enabled ? "" : " · package will be enabled"}`,
          icon: input.icon,
          run: () =>
            input.run({
              type: "preference",
              preference: {
                ...input.snapshot!.preference,
                mode: variant.appearance,
                packageId: id,
                variantId: variant.id,
              },
            }),
        });
      }
    }
    for (const snippet of input.snapshot.snippets) {
      const diagnostic = input.snapshot.diagnostics.some(
        (entry) => entry.file?.includes(snippet.id) === true,
      );
      actions.push({
        kind: "action",
        value: `appearance:snippet:${snippet.id}`,
        searchTerms: [snippet.id, "snippet", "css", snippet.enabled ? "disable" : "enable"],
        title: `${snippet.enabled ? "Disable" : "Enable"} snippet: ${snippet.id}`,
        description: diagnostic
          ? "Error · edit or disable in appearance settings"
          : snippet.advanced
            ? "Advanced CSS snippet"
            : "CSS snippet",
        icon: input.icon,
        run: () => input.run({ type: "snippet-enable", id: snippet.id, enabled: !snippet.enabled }),
      });
    }
  }

  return {
    kind: "submenu",
    value: "action:appearance",
    searchTerms: ["appearance", "theme", "profile", "variant", "snippet", "recovery"],
    title: "Appearance",
    description:
      input.snapshot === null
        ? "Appearance runtime is loading"
        : input.snapshot.safeMode
          ? "Safe mode active"
          : "Profiles, variants, snippets, and recovery",
    icon: input.icon,
    addonIcon: input.addonIcon,
    groups: [
      { value: "appearance-actions", label: "Appearance", items: actions.slice(0, 5) },
      {
        value: "appearance-profiles",
        label: "Profiles and variants",
        items: actions.filter(
          (item) =>
            item.value.startsWith("appearance:profile:") ||
            item.value.startsWith("appearance:variant:"),
        ),
      },
      {
        value: "appearance-snippets",
        label: "Snippets",
        items: actions.filter((item) => item.value.startsWith("appearance:snippet:")),
      },
    ],
  };
}

export function getCommandPaletteMode(input: {
  currentView: CommandPaletteView | null;
  isBrowsing: boolean;
}): CommandPaletteMode {
  if (input.currentView) {
    return input.isBrowsing ? "submenu-browse" : "submenu";
  }
  return input.isBrowsing ? "root-browse" : "root";
}

export function buildRootGroups(input: {
  actionItems: ReadonlyArray<CommandPaletteActionItem | CommandPaletteSubmenuItem>;
  recentThreadItems: ReadonlyArray<CommandPaletteActionItem>;
}): CommandPaletteGroup[] {
  const groups: CommandPaletteGroup[] = [];
  if (input.actionItems.length > 0) {
    groups.push({ value: "actions", label: "Actions", items: input.actionItems });
  }
  if (input.recentThreadItems.length > 0) {
    groups.push({
      value: "recent-threads",
      label: "Recent Threads",
      items: input.recentThreadItems,
    });
  }
  return groups;
}

export function getCommandPaletteInputPlaceholder(mode: CommandPaletteMode): string {
  switch (mode) {
    case "root":
      return "Search commands, projects, and threads...";
    case "root-browse":
      return "Enter project path (e.g. ~/projects/my-app)";
    case "submenu":
      return "Search...";
    case "submenu-browse":
      return "Enter path (e.g. ~/projects/my-app)";
  }
}

export function resolveCommandPaletteProject<TProject>(
  projects: ReadonlyMap<string, TProject>,
  environmentId: EnvironmentId | null,
  projectId: ProjectId | null,
): TProject | undefined {
  if (environmentId === null || projectId === null) return undefined;
  return projects.get(`${environmentId}:${projectId}`);
}

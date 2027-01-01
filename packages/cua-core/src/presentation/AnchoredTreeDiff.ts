/**
 * Stage 3 Anchored, Reconstructable AX/DOM Tree Diffs.
 * Preserves raw Unicode (including U+200E LRM), emits parent/sibling anchors,
 * guarantees 100% lossless round-trip reconstruction, and tracks per-observer cursors.
 */

export interface AxNodeBounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface AxNode {
  readonly id: string;
  readonly parentId: string | null;
  readonly siblingIndex: number;
  readonly role: string;
  readonly name: string;
  readonly value?: string | undefined;
  readonly states?: ReadonlyArray<string> | undefined;
  readonly actions?: ReadonlyArray<string> | undefined;
  readonly domId?: string | undefined;
  readonly domClasses?: ReadonlyArray<string> | undefined;
  readonly bounds?: AxNodeBounds | undefined;
}

export interface AxTreeSnapshot {
  readonly targetId: string;
  readonly rootId: string;
  readonly revision: number;
  readonly isFrontmost: boolean;
  readonly focusedId?: string | undefined;
  readonly nodes: ReadonlyArray<AxNode>;
}

export type AxOptionalField = "actions" | "bounds" | "domClasses" | "domId" | "states" | "value";

export interface AxNodeUpdate {
  readonly id: string;
  readonly parentId: string | null;
  readonly siblingIndex: number;
  readonly moved?: boolean | undefined;
  readonly role?: string | undefined;
  readonly name?: string | undefined;
  readonly value?: string | undefined;
  readonly states?: ReadonlyArray<string> | undefined;
  readonly actions?: ReadonlyArray<string> | undefined;
  readonly domId?: string | undefined;
  readonly domClasses?: ReadonlyArray<string> | undefined;
  readonly bounds?: AxNodeBounds | undefined;
  readonly clearedFields?: ReadonlyArray<AxOptionalField> | undefined;
}

export interface AnchoredTreeDelta {
  readonly targetId: string;
  readonly baseRevision: number;
  readonly revision: number;
  readonly prevRootId: string;
  readonly rootId: string;
  readonly rootChanged: boolean;
  readonly prevIsFrontmost: boolean;
  readonly isFrontmost: boolean;
  readonly prevFocusedId?: string | undefined;
  readonly focusedId?: string | undefined;
  readonly focusChanged: boolean;
  readonly removedIds: ReadonlyArray<string>;
  readonly added: ReadonlyArray<AxNode>;
  readonly updated: ReadonlyArray<AxNodeUpdate>;
  readonly nodeOrder?: ReadonlyArray<string> | undefined;
}

export type AxDiffFallbackReason = "base_evicted" | "forced_full" | "initial" | "revision_reset";

export type AxTreeObservationResult =
  | {
      readonly mode: "full";
      readonly fallbackReason: AxDiffFallbackReason;
      readonly snapshot: AxTreeSnapshot;
      readonly text: string;
    }
  | {
      readonly mode: "diff";
      readonly baseSnapshot: AxTreeSnapshot;
      readonly snapshot: AxTreeSnapshot;
      readonly delta: AnchoredTreeDelta;
      readonly text: string;
    };

export interface AxTreeDiffStoreOptions {
  readonly maxSnapshotsPerTarget?: number | undefined;
}

export interface ObserveTreeOptions {
  readonly forceFull?: boolean | undefined;
  readonly advanceCursor?: boolean | undefined;
}

function arraysEqual(
  a: ReadonlyArray<string> | undefined,
  b: ReadonlyArray<string> | undefined,
): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined) return false;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function boundsEqual(a: AxNodeBounds | undefined, b: AxNodeBounds | undefined): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined) return false;
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

function cloneNode(node: AxNode): AxNode {
  return {
    id: node.id,
    parentId: node.parentId,
    siblingIndex: node.siblingIndex,
    role: node.role,
    name: node.name,
    ...(node.value !== undefined ? { value: node.value } : {}),
    ...(node.states !== undefined ? { states: [...node.states] } : {}),
    ...(node.actions !== undefined ? { actions: [...node.actions] } : {}),
    ...(node.domId !== undefined ? { domId: node.domId } : {}),
    ...(node.domClasses !== undefined ? { domClasses: [...node.domClasses] } : {}),
    ...(node.bounds !== undefined ? { bounds: { ...node.bounds } } : {}),
  };
}

function canonicalTreePreOrder(nodes: ReadonlyMap<string, AxNode>): AxNode[] {
  const childrenByParent = new Map<string | null, AxNode[]>();
  for (const node of nodes.values()) {
    const parentKey = node.parentId !== null && nodes.has(node.parentId) ? node.parentId : null;
    let list = childrenByParent.get(parentKey);
    if (list === undefined) {
      list = [];
      childrenByParent.set(parentKey, list);
    }
    list.push(node);
  }

  for (const list of childrenByParent.values()) {
    list.sort((a, b) => {
      if (a.siblingIndex !== b.siblingIndex) return a.siblingIndex - b.siblingIndex;
      return a.id.localeCompare(b.id);
    });
  }

  const ordered: AxNode[] = [];
  const visited = new Set<string>();

  const visit = (node: AxNode): void => {
    if (visited.has(node.id)) return;
    visited.add(node.id);
    ordered.push(node);
    const children = childrenByParent.get(node.id);
    if (children !== undefined) {
      for (const child of children) {
        visit(child);
      }
    }
  };

  const roots = childrenByParent.get(null);
  if (roots !== undefined) {
    for (const root of roots) {
      visit(root);
    }
  }

  if (visited.size < nodes.size) {
    const remaining: AxNode[] = [];
    for (const node of nodes.values()) {
      if (!visited.has(node.id)) {
        remaining.push(node);
      }
    }
    remaining.sort((a, b) => {
      if (a.siblingIndex !== b.siblingIndex) return a.siblingIndex - b.siblingIndex;
      return a.id.localeCompare(b.id);
    });
    for (const node of remaining) {
      visit(node);
    }
  }

  return ordered;
}

function matchesCanonicalOrder(
  nextNodes: ReadonlyArray<AxNode>,
  canonical: ReadonlyArray<AxNode>,
): boolean {
  if (nextNodes.length !== canonical.length) return false;
  for (let i = 0; i < nextNodes.length; i += 1) {
    if (nextNodes[i]?.id !== canonical[i]?.id) return false;
  }
  return true;
}

function computeNodeUpdate(prev: AxNode, next: AxNode): AxNodeUpdate | undefined {
  const moved = prev.parentId !== next.parentId || prev.siblingIndex !== next.siblingIndex;
  const roleChanged = prev.role !== next.role;
  const nameChanged = prev.name !== next.name;
  const valueChanged = prev.value !== next.value;
  const statesChanged = !arraysEqual(prev.states, next.states);
  const actionsChanged = !arraysEqual(prev.actions, next.actions);
  const domIdChanged = prev.domId !== next.domId;
  const domClassesChanged = !arraysEqual(prev.domClasses, next.domClasses);
  const boundsChanged = !boundsEqual(prev.bounds, next.bounds);

  if (
    !moved &&
    !roleChanged &&
    !nameChanged &&
    !valueChanged &&
    !statesChanged &&
    !actionsChanged &&
    !domIdChanged &&
    !domClassesChanged &&
    !boundsChanged
  ) {
    return undefined;
  }

  const clearedFields: AxOptionalField[] = [];
  if (valueChanged && next.value === undefined) clearedFields.push("value");
  if (statesChanged && next.states === undefined) clearedFields.push("states");
  if (actionsChanged && next.actions === undefined) clearedFields.push("actions");
  if (domIdChanged && next.domId === undefined) clearedFields.push("domId");
  if (domClassesChanged && next.domClasses === undefined) clearedFields.push("domClasses");
  if (boundsChanged && next.bounds === undefined) clearedFields.push("bounds");

  return {
    id: next.id,
    parentId: next.parentId,
    siblingIndex: next.siblingIndex,
    ...(moved ? { moved: true } : {}),
    ...(roleChanged ? { role: next.role } : {}),
    ...(nameChanged ? { name: next.name } : {}),
    ...(valueChanged && next.value !== undefined ? { value: next.value } : {}),
    ...(statesChanged && next.states !== undefined ? { states: [...next.states] } : {}),
    ...(actionsChanged && next.actions !== undefined ? { actions: [...next.actions] } : {}),
    ...(domIdChanged && next.domId !== undefined ? { domId: next.domId } : {}),
    ...(domClassesChanged && next.domClasses !== undefined
      ? { domClasses: [...next.domClasses] }
      : {}),
    ...(boundsChanged && next.bounds !== undefined ? { bounds: { ...next.bounds } } : {}),
    ...(clearedFields.length > 0 ? { clearedFields } : {}),
  };
}

export function computeAnchoredDiff(prev: AxTreeSnapshot, next: AxTreeSnapshot): AnchoredTreeDelta {
  const prevById = new Map<string, AxNode>();
  for (const node of prev.nodes) {
    prevById.set(node.id, node);
  }

  const nextById = new Map<string, AxNode>();
  for (const node of next.nodes) {
    nextById.set(node.id, node);
  }

  const removedIds: string[] = [];
  for (const prevNode of prev.nodes) {
    if (!nextById.has(prevNode.id)) {
      removedIds.push(prevNode.id);
    }
  }

  const added: AxNode[] = [];
  const updated: AxNodeUpdate[] = [];
  for (const nextNode of next.nodes) {
    const prevNode = prevById.get(nextNode.id);
    if (prevNode === undefined) {
      added.push(cloneNode(nextNode));
      continue;
    }
    const update = computeNodeUpdate(prevNode, nextNode);
    if (update !== undefined) {
      updated.push(update);
    }
  }

  const canonical = canonicalTreePreOrder(nextById);
  const customOrder = matchesCanonicalOrder(next.nodes, canonical)
    ? undefined
    : next.nodes.map((node) => node.id);

  return {
    targetId: next.targetId,
    baseRevision: prev.revision,
    revision: next.revision,
    prevRootId: prev.rootId,
    rootId: next.rootId,
    rootChanged: prev.rootId !== next.rootId,
    prevIsFrontmost: prev.isFrontmost,
    isFrontmost: next.isFrontmost,
    ...(prev.focusedId !== undefined ? { prevFocusedId: prev.focusedId } : {}),
    ...(next.focusedId !== undefined ? { focusedId: next.focusedId } : {}),
    focusChanged: prev.focusedId !== next.focusedId,
    removedIds,
    added,
    updated,
    ...(customOrder !== undefined ? { nodeOrder: customOrder } : {}),
  };
}

export function applyAnchoredDiff(prev: AxTreeSnapshot, delta: AnchoredTreeDelta): AxTreeSnapshot {
  if (prev.revision !== delta.baseRevision) {
    throw new Error(
      `Cannot apply anchored diff: snapshot revision ${prev.revision} does not match delta baseRevision ${delta.baseRevision}`,
    );
  }

  const nodeMap = new Map<string, AxNode>();
  for (const node of prev.nodes) {
    nodeMap.set(node.id, cloneNode(node));
  }

  for (const removedId of delta.removedIds) {
    nodeMap.delete(removedId);
  }

  for (const update of delta.updated) {
    const existing = nodeMap.get(update.id);
    if (existing === undefined) {
      throw new Error(`Cannot apply anchored diff: updated node "${update.id}" missing from base`);
    }
    const cleared = new Set<AxOptionalField>(update.clearedFields ?? []);
    const nextValue = cleared.has("value") ? undefined : (update.value ?? existing.value);
    const nextStates = cleared.has("states")
      ? undefined
      : update.states !== undefined
        ? [...update.states]
        : existing.states !== undefined
          ? [...existing.states]
          : undefined;
    const nextActions = cleared.has("actions")
      ? undefined
      : update.actions !== undefined
        ? [...update.actions]
        : existing.actions !== undefined
          ? [...existing.actions]
          : undefined;
    const nextDomId = cleared.has("domId") ? undefined : (update.domId ?? existing.domId);
    const nextDomClasses = cleared.has("domClasses")
      ? undefined
      : update.domClasses !== undefined
        ? [...update.domClasses]
        : existing.domClasses !== undefined
          ? [...existing.domClasses]
          : undefined;
    const nextBounds = cleared.has("bounds")
      ? undefined
      : update.bounds !== undefined
        ? { ...update.bounds }
        : existing.bounds !== undefined
          ? { ...existing.bounds }
          : undefined;

    nodeMap.set(update.id, {
      id: existing.id,
      parentId: update.parentId,
      siblingIndex: update.siblingIndex,
      role: update.role ?? existing.role,
      name: update.name ?? existing.name,
      ...(nextValue !== undefined ? { value: nextValue } : {}),
      ...(nextStates !== undefined ? { states: nextStates } : {}),
      ...(nextActions !== undefined ? { actions: nextActions } : {}),
      ...(nextDomId !== undefined ? { domId: nextDomId } : {}),
      ...(nextDomClasses !== undefined ? { domClasses: nextDomClasses } : {}),
      ...(nextBounds !== undefined ? { bounds: nextBounds } : {}),
    });
  }

  for (const addedNode of delta.added) {
    nodeMap.set(addedNode.id, cloneNode(addedNode));
  }

  let nodes: AxNode[];
  if (delta.nodeOrder !== undefined) {
    nodes = [];
    for (const id of delta.nodeOrder) {
      const found = nodeMap.get(id);
      if (found !== undefined) {
        nodes.push(found);
      }
    }
  } else {
    nodes = canonicalTreePreOrder(nodeMap);
  }

  return {
    targetId: delta.targetId,
    rootId: delta.rootId,
    revision: delta.revision,
    isFrontmost: delta.isFrontmost,
    ...(delta.focusedId !== undefined ? { focusedId: delta.focusedId } : {}),
    nodes,
  };
}

function formatNodeExtras(node: {
  readonly value?: string | undefined;
  readonly states?: ReadonlyArray<string> | undefined;
  readonly actions?: ReadonlyArray<string> | undefined;
  readonly domId?: string | undefined;
  readonly domClasses?: ReadonlyArray<string> | undefined;
  readonly bounds?: AxNodeBounds | undefined;
}): string {
  const parts: string[] = [];
  if (node.value !== undefined) parts.push(`val=${JSON.stringify(node.value)}`);
  if (node.states !== undefined && node.states.length > 0) {
    parts.push(`[${node.states.join(",")}]`);
  }
  if (node.actions !== undefined && node.actions.length > 0) {
    parts.push(`act=[${node.actions.join(",")}]`);
  }
  if (node.domId !== undefined) parts.push(`#${node.domId}`);
  if (node.domClasses !== undefined && node.domClasses.length > 0) {
    parts.push(`.${node.domClasses.join(".")}`);
  }
  if (node.bounds !== undefined) {
    parts.push(`@${node.bounds.x},${node.bounds.y},${node.bounds.width}x${node.bounds.height}`);
  }
  return parts.length > 0 ? ` ${parts.join(" ")}` : "";
}

export function renderFullTreeText(
  snapshot: AxTreeSnapshot,
  fallbackReason?: AxDiffFallbackReason,
): string {
  const reasonSuffix = fallbackReason !== undefined ? ` reason=${fallbackReason}` : "";
  const lines: string[] = [
    `AX FULL target=${snapshot.targetId} rev=${snapshot.revision} root=${snapshot.rootId} frontmost=${String(snapshot.isFrontmost)} focus=${snapshot.focusedId ?? "none"}${reasonSuffix}`,
  ];
  for (const node of snapshot.nodes) {
    const parentLabel = node.parentId ?? "root";
    const namePart = node.name.length > 0 ? ` ${node.name}` : "";
    lines.push(
      `[under ${parentLabel}, idx ${node.siblingIndex}] ${node.id} ${node.role}${namePart}${formatNodeExtras(node)}`,
    );
  }
  return lines.join("\n");
}

export function renderAnchoredDiffText(delta: AnchoredTreeDelta): string {
  const rootPart = delta.rootChanged
    ? `root=${delta.rootId} (was ${delta.prevRootId})`
    : `root=${delta.rootId}`;
  const focusPart = delta.focusChanged
    ? `focus=${delta.focusedId ?? "none"} (was ${delta.prevFocusedId ?? "none"})`
    : `focus=${delta.focusedId ?? "none"}`;
  const lines: string[] = [
    `AX DIFF target=${delta.targetId} rev=${delta.baseRevision} → ${delta.revision} ${rootPart} frontmost=${String(delta.isFrontmost)} ${focusPart}`,
  ];

  for (const removedId of delta.removedIds) {
    lines.push(`- ${removedId}`);
  }

  for (const added of delta.added) {
    const parentLabel = added.parentId ?? "root";
    const namePart = added.name.length > 0 ? ` ${added.name}` : "";
    lines.push(
      `+ [under ${parentLabel}, idx ${added.siblingIndex}] ${added.id} ${added.role}${namePart}${formatNodeExtras(added)}`,
    );
  }

  for (const update of delta.updated) {
    const parentLabel = update.parentId ?? "root";
    const changes: string[] = [];
    if (update.moved) changes.push("moved");
    if (update.role !== undefined) changes.push(`role=${update.role}`);
    if (update.name !== undefined) changes.push(`name=${update.name}`);
    const extras = formatNodeExtras(update).trim();
    if (extras.length > 0) changes.push(extras);
    if (update.clearedFields !== undefined && update.clearedFields.length > 0) {
      changes.push(`cleared=[${update.clearedFields.join(",")}]`);
    }
    lines.push(
      `~ [under ${parentLabel}, idx ${update.siblingIndex}] ${update.id} ${changes.join(" ")}`,
    );
  }

  if (
    delta.removedIds.length === 0 &&
    delta.added.length === 0 &&
    delta.updated.length === 0 &&
    !delta.rootChanged &&
    !delta.focusChanged &&
    delta.prevIsFrontmost === delta.isFrontmost
  ) {
    lines.push("(no changes)");
  }

  return lines.join("\n");
}

export class AxTreeDiffStore {
  private readonly maxSnapshotsPerTarget: number;
  private readonly historyByTarget = new Map<string, AxTreeSnapshot[]>();
  private readonly lastRevisionByObserver = new Map<string, number>();

  constructor(options?: AxTreeDiffStoreOptions) {
    const max = options?.maxSnapshotsPerTarget ?? 16;
    if (!Number.isInteger(max) || max < 1) {
      throw new Error(`maxSnapshotsPerTarget must be a positive integer, got ${String(max)}`);
    }
    this.maxSnapshotsPerTarget = max;
  }

  recordSnapshot(snapshot: AxTreeSnapshot): void {
    let buffer = this.historyByTarget.get(snapshot.targetId);
    if (buffer === undefined) {
      buffer = [];
      this.historyByTarget.set(snapshot.targetId, buffer);
    }
    const cloned: AxTreeSnapshot = {
      targetId: snapshot.targetId,
      rootId: snapshot.rootId,
      revision: snapshot.revision,
      isFrontmost: snapshot.isFrontmost,
      ...(snapshot.focusedId !== undefined ? { focusedId: snapshot.focusedId } : {}),
      nodes: snapshot.nodes.map(cloneNode),
    };
    const existingIdx = buffer.findIndex((item) => item.revision === snapshot.revision);
    if (existingIdx !== -1) {
      buffer[existingIdx] = cloned;
    } else {
      buffer.push(cloned);
    }
    while (buffer.length > this.maxSnapshotsPerTarget) {
      buffer.shift();
    }
  }

  observeForObserver(
    targetId: string,
    observerId: string,
    options?: ObserveTreeOptions,
  ): AxTreeObservationResult | undefined {
    const buffer = this.historyByTarget.get(targetId);
    if (buffer === undefined || buffer.length === 0) {
      return undefined;
    }
    const latest = buffer[buffer.length - 1]!;
    const cursorKey = this.observerCursorKey(targetId, observerId);
    const prevRevision = this.lastRevisionByObserver.get(cursorKey);
    const advanceCursor = options?.advanceCursor !== false;

    if (options?.forceFull === true) {
      if (advanceCursor) {
        this.lastRevisionByObserver.set(cursorKey, latest.revision);
      }
      return {
        mode: "full",
        fallbackReason: "forced_full",
        snapshot: latest,
        text: renderFullTreeText(latest, "forced_full"),
      };
    }

    if (prevRevision === undefined) {
      if (advanceCursor) {
        this.lastRevisionByObserver.set(cursorKey, latest.revision);
      }
      return {
        mode: "full",
        fallbackReason: "initial",
        snapshot: latest,
        text: renderFullTreeText(latest, "initial"),
      };
    }

    if (latest.revision < prevRevision) {
      if (advanceCursor) {
        this.lastRevisionByObserver.set(cursorKey, latest.revision);
      }
      return {
        mode: "full",
        fallbackReason: "revision_reset",
        snapshot: latest,
        text: renderFullTreeText(latest, "revision_reset"),
      };
    }

    const baseSnapshot = buffer.find((item) => item.revision === prevRevision);
    if (baseSnapshot === undefined) {
      if (advanceCursor) {
        this.lastRevisionByObserver.set(cursorKey, latest.revision);
      }
      return {
        mode: "full",
        fallbackReason: "base_evicted",
        snapshot: latest,
        text: renderFullTreeText(latest, "base_evicted"),
      };
    }

    const delta = computeAnchoredDiff(baseSnapshot, latest);
    if (advanceCursor) {
      this.lastRevisionByObserver.set(cursorKey, latest.revision);
    }

    return {
      mode: "diff",
      baseSnapshot,
      snapshot: latest,
      delta,
      text: renderAnchoredDiffText(delta),
    };
  }

  recordAndObserve(
    snapshot: AxTreeSnapshot,
    observerId: string,
    options?: ObserveTreeOptions,
  ): AxTreeObservationResult {
    this.recordSnapshot(snapshot);
    return this.observeForObserver(snapshot.targetId, observerId, options)!;
  }

  getObserverRevision(targetId: string, observerId: string): number | undefined {
    return this.lastRevisionByObserver.get(this.observerCursorKey(targetId, observerId));
  }

  resetObserver(targetId: string, observerId: string): void {
    this.lastRevisionByObserver.delete(this.observerCursorKey(targetId, observerId));
  }

  getBufferedRevisions(targetId: string): ReadonlyArray<number> {
    const buffer = this.historyByTarget.get(targetId);
    if (buffer === undefined) return [];
    return buffer.map((item) => item.revision);
  }

  private observerCursorKey(targetId: string, observerId: string): string {
    return `${targetId}\u0000${observerId}`;
  }
}

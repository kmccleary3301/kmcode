import type { CDPSession, Locator, Page } from "playwright-core";

import { assertChromiumPage, requireTargetLocator, type TargetInput } from "./target.ts";

export const CSS_PSEUDO_STATES = [
  "hover",
  "focus",
  "focus-visible",
  "focus-within",
  "active",
  "visited",
] as const;

export type CssPseudoState = (typeof CSS_PSEUDO_STATES)[number];

export interface InspectCssRulesOptions {
  readonly target: TargetInput;
  readonly pseudoState?: ReadonlyArray<CssPseudoState> | undefined;
  readonly includeInherited?: boolean | undefined;
  readonly includeUserAgent?: boolean | undefined;
  readonly properties?: ReadonlyArray<string> | undefined;
  readonly cdpSession?: CDPSession | undefined;
  readonly timeoutMs?: number | undefined;
}

export interface CssDeclarationInfo {
  readonly name: string;
  readonly value: string;
  readonly important: boolean;
  readonly overridden: boolean;
}

export interface CssRuleInfo {
  readonly selector: string;
  readonly specificity: readonly [number, number, number];
  readonly source: string;
  readonly line: number;
  readonly contexts: ReadonlyArray<string>;
  readonly origin: string;
  readonly declarations: ReadonlyArray<CssDeclarationInfo>;
}

export interface CssPseudoElementInfo {
  readonly pseudo: string;
  readonly selector: string;
  readonly rules: ReadonlyArray<CssRuleInfo>;
  readonly computed: Readonly<Record<string, string>>;
}

export interface CssInheritedRulesInfo {
  readonly ancestor: string;
  readonly inlineDeclarations: ReadonlyArray<CssDeclarationInfo>;
  readonly rules: ReadonlyArray<CssRuleInfo>;
}

export interface CssRulesResult {
  readonly text: string;
  readonly inlineDeclarations: ReadonlyArray<CssDeclarationInfo>;
  readonly matchedRules: ReadonlyArray<CssRuleInfo>;
  readonly pseudoElements: ReadonlyArray<CssPseudoElementInfo>;
  readonly inherited: ReadonlyArray<CssInheritedRulesInfo>;
  readonly computed: Readonly<Record<string, string>>;
}

interface CdpSourceRange {
  readonly startLine: number;
  readonly startColumn: number;
}

interface CdpCssProperty {
  readonly name: string;
  readonly value: string;
  readonly important?: boolean | undefined;
  readonly disabled?: boolean | undefined;
  readonly parsedOk?: boolean | undefined;
  readonly range?: CdpSourceRange | undefined;
}

interface CdpCssStyle {
  readonly cssProperties: ReadonlyArray<CdpCssProperty>;
  readonly range?: CdpSourceRange | undefined;
}

interface CdpSelectorValue {
  readonly text: string;
  readonly specificity?: { readonly a: number; readonly b: number; readonly c: number } | undefined;
}

interface CdpCssRule {
  readonly styleSheetId?: string | undefined;
  readonly selectorList: {
    readonly selectors: ReadonlyArray<CdpSelectorValue>;
    readonly text: string;
  };
  readonly origin: "injected" | "user-agent" | "inspector" | "regular";
  readonly style: CdpCssStyle;
  readonly media?: ReadonlyArray<{ readonly text: string }> | undefined;
  readonly supports?: ReadonlyArray<{ readonly text: string }> | undefined;
  readonly layers?: ReadonlyArray<{ readonly text: string }> | undefined;
  readonly containerQueries?:
    | ReadonlyArray<{
        readonly name?: string | undefined;
        readonly text: string;
        readonly conditionText?: string | undefined;
      }>
    | undefined;
  readonly scopes?: ReadonlyArray<{ readonly text: string }> | undefined;
}

interface CdpRuleMatch {
  readonly rule: CdpCssRule;
  readonly matchingSelectors: ReadonlyArray<number>;
}

interface CdpStyleSheetHeader {
  readonly styleSheetId: string;
  readonly sourceURL: string;
  readonly isInline: boolean;
  readonly startLine: number;
}

interface CdpCssLayerData {
  readonly name: string;
  readonly subLayers?: ReadonlyArray<CdpCssLayerData> | undefined;
  readonly order: number;
}

interface RuleRecord {
  readonly match: CdpRuleMatch;
  readonly selector: string;
  readonly specificity: readonly [number, number, number];
  readonly source: string;
  readonly line: number;
  readonly contexts: ReadonlyArray<string>;
  readonly sheetOrder: number;
  readonly sourceLine: number;
  readonly sourceColumn: number;
  readonly matchOrder: number;
  readonly layerOrder: ReadonlyArray<number>;
}

interface StyleSource {
  readonly style: CdpCssStyle;
  readonly isInline: boolean;
  readonly origin: CdpCssRule["origin"];
  readonly specificity: readonly [number, number, number];
  readonly layered: boolean;
  readonly layerOrder: ReadonlyArray<number>;
  readonly sheetOrder: number;
  readonly sourceLine: number;
  readonly sourceColumn: number;
  readonly declarationOrder: number;
  readonly rule?: RuleRecord | undefined;
}

interface CascadeCandidate {
  readonly declaration: CdpCssProperty;
  readonly source: StyleSource;
}

let nextNodeProbeCounter = 0;

function normalizeProperty(name: string): string {
  return name.startsWith("--") ? name : name.toLowerCase();
}

// CDP lists authored declarations (with a source range) plus parsed duplicates and shorthand
// longhands without one. Prefer authored declarations when present; otherwise (e.g. CSSOM rules)
// keep the last declaration per normalized property.
function visibleDeclarations(
  style: CdpCssStyle,
  properties?: ReadonlySet<string>,
): ReadonlyArray<CdpCssProperty> {
  const usable = style.cssProperties.filter(
    (declaration) => !declaration.disabled && declaration.parsedOk !== false,
  );
  let declarations = usable.filter((declaration) => declaration.range !== undefined);
  if (declarations.length === 0) {
    const byName = new Map<string, CdpCssProperty>();
    for (const declaration of usable) {
      byName.set(normalizeProperty(declaration.name), declaration);
    }
    declarations = [...byName.values()];
  }
  return properties
    ? declarations.filter((declaration) => properties.has(normalizeProperty(declaration.name)))
    : declarations;
}

function specificityFor(
  rule: CdpCssRule,
  matchingSelectors: ReadonlyArray<number>,
): [number, number, number] {
  let best: [number, number, number] = [0, 0, 0];
  for (const index of matchingSelectors) {
    const specificity = rule.selectorList.selectors[index]?.specificity;
    if (!specificity) continue;
    const current: [number, number, number] = [specificity.a, specificity.b, specificity.c];
    if (
      current[0] > best[0] ||
      (current[0] === best[0] && current[1] > best[1]) ||
      (current[0] === best[0] && current[1] === best[1] && current[2] > best[2])
    ) {
      best = current;
    }
  }
  return best;
}

function ruleContexts(rule: CdpCssRule): string[] {
  return [
    ...(rule.media ?? []).map((media) => `@media ${media.text}`),
    ...(rule.supports ?? []).map((supports) => `@supports ${supports.text}`),
    ...(rule.layers ?? []).map((layer) => `@layer ${layer.text || "<anonymous>"}`),
    ...(rule.containerQueries ?? []).map(
      (query) =>
        `@container ${[query.name, query.conditionText ?? query.text].filter(Boolean).join(" ")}`,
    ),
    ...(rule.scopes ?? []).map((scope) => `@scope ${scope.text}`),
  ];
}

function makeLayerOrderMap(rootLayer: CdpCssLayerData | undefined): Map<string, number[]> {
  const orders = new Map<string, number[]>();
  if (!rootLayer) return orders;
  const visit = (
    layer: CdpCssLayerData,
    parentNames: ReadonlyArray<string>,
    parentOrders: ReadonlyArray<number>,
  ) => {
    const names = layer.name ? [...parentNames, layer.name] : [...parentNames];
    const layerOrder = layer.name ? [...parentOrders, layer.order] : [...parentOrders];
    if (names.length > 0) {
      orders.set(names.join("."), layerOrder);
    }
    for (const subLayer of layer.subLayers ?? []) {
      visit(subLayer, names, layerOrder);
    }
  };
  for (const subLayer of rootLayer.subLayers ?? []) {
    visit(subLayer, [], []);
  }
  if ((rootLayer.subLayers?.length ?? 0) === 0 && rootLayer.name) {
    visit(rootLayer, [], []);
  }
  return orders;
}

function layerOrderFor(
  rule: CdpCssRule,
  layerOrders: ReadonlyMap<string, ReadonlyArray<number>>,
): ReadonlyArray<number> {
  let path: string[] = [];
  let order: ReadonlyArray<number> = [];
  for (const layer of [...(rule.layers ?? [])].reverse()) {
    const name = layer.text.trim();
    if (!name) continue;
    path = name.includes(".") ? name.split(".") : [...path, name];
    const currentOrder = layerOrders.get(path.join("."));
    if (currentOrder) {
      order = currentOrder;
    }
  }
  return order;
}

function makeRuleRecords(
  matches: ReadonlyArray<CdpRuleMatch>,
  styleSheets: ReadonlyMap<
    string,
    { readonly header: CdpStyleSheetHeader; readonly order: number }
  >,
  includeUserAgent: boolean,
  layerOrders: ReadonlyMap<string, ReadonlyArray<number>>,
): RuleRecord[] {
  const records: RuleRecord[] = [];
  for (let matchOrder = 0; matchOrder < matches.length; matchOrder++) {
    const match = matches[matchOrder];
    if (!match) continue;
    const rule = match.rule;
    if (!includeUserAgent && rule.origin === "user-agent") continue;

    const matchingSelectors = match.matchingSelectors;
    const selectors = matchingSelectors
      .map((index) => rule.selectorList.selectors[index]?.text)
      .filter((selector): selector is string => Boolean(selector));
    const range = rule.style.range;
    const sourceLine = range?.startLine ?? 0;
    const sourceColumn = range?.startColumn ?? 0;
    const styleSheet = rule.styleSheetId ? styleSheets.get(rule.styleSheetId) : undefined;
    const header = styleSheet?.header;
    const source =
      rule.origin === "user-agent"
        ? "user agent stylesheet"
        : rule.origin === "inspector"
          ? "inspector stylesheet"
          : header?.isInline
            ? "inline <style>"
            : header?.sourceURL || "inline <style>";

    records.push({
      match,
      selector: selectors.length > 0 ? selectors.join(", ") : rule.selectorList.text,
      specificity: specificityFor(rule, matchingSelectors),
      source,
      line: sourceLine + (header?.isInline ? header.startLine : 0) + 1,
      contexts: ruleContexts(rule),
      sheetOrder: styleSheet?.order ?? matchOrder,
      sourceLine,
      sourceColumn,
      matchOrder,
      layerOrder: layerOrderFor(rule, layerOrders),
    });
  }
  return records;
}

function sourceForRule(record: RuleRecord): StyleSource {
  const rule = record.match.rule;
  return {
    style: rule.style,
    isInline: false,
    origin: rule.origin,
    specificity: record.specificity,
    layered: Boolean(rule.layers?.length),
    layerOrder: record.layerOrder,
    sheetOrder: record.sheetOrder,
    sourceLine: record.sourceLine,
    sourceColumn: record.sourceColumn,
    declarationOrder: record.matchOrder,
    rule: record,
  };
}

function compareSourceOrder(a: StyleSource, b: StyleSource): number {
  return (
    a.sheetOrder - b.sheetOrder ||
    a.sourceLine - b.sourceLine ||
    a.sourceColumn - b.sourceColumn ||
    a.declarationOrder - b.declarationOrder
  );
}

function compareLayerPriority(a: StyleSource, b: StyleSource, important: boolean): number {
  if (a.layered !== b.layered) {
    return important
      ? Number(a.layered) - Number(b.layered)
      : Number(b.layered) - Number(a.layered);
  }
  if (!a.layered) return 0;

  const depth = Math.max(a.layerOrder.length, b.layerOrder.length);
  for (let index = 0; index < depth; index++) {
    const aOrder = a.layerOrder[index] ?? Number.MAX_SAFE_INTEGER;
    const bOrder = b.layerOrder[index] ?? Number.MAX_SAFE_INTEGER;
    if (aOrder !== bOrder) {
      return important ? bOrder - aOrder : aOrder - bOrder;
    }
  }
  return 0;
}

function originPriority(origin: CdpCssRule["origin"], important: boolean): number {
  if (origin === "user-agent") return important ? 3 : 0;
  if (origin === "inspector") return important ? 2 : 3;
  return important ? 1 : 2;
}

function compareCascadePriority(a: CascadeCandidate, b: CascadeCandidate): number {
  const aImportant = Boolean(a.declaration.important);
  const bImportant = Boolean(b.declaration.important);
  if (aImportant !== bImportant) {
    return Number(aImportant) - Number(bImportant);
  }

  const originDifference =
    originPriority(a.source.origin, aImportant) - originPriority(b.source.origin, bImportant);
  if (originDifference !== 0) return originDifference;

  const layerDifference = compareLayerPriority(a.source, b.source, aImportant);
  if (layerDifference !== 0) return layerDifference;

  if (a.source.isInline !== b.source.isInline) {
    return Number(a.source.isInline) - Number(b.source.isInline);
  }

  for (let index = 0; index < 3; index++) {
    const aSpec = a.source.specificity[index] ?? 0;
    const bSpec = b.source.specificity[index] ?? 0;
    if (aSpec !== bSpec) return aSpec - bSpec;
  }
  return compareSourceOrder(a.source, b.source);
}

function candidatesForSources(
  sources: ReadonlyArray<StyleSource>,
  properties?: ReadonlySet<string>,
): CascadeCandidate[] {
  const candidates: CascadeCandidate[] = [];
  for (const source of sources) {
    for (const declaration of visibleDeclarations(source.style, properties)) {
      candidates.push({ declaration, source });
    }
  }
  return candidates;
}

function winningDeclarations(candidates: ReadonlyArray<CascadeCandidate>): Set<CdpCssProperty> {
  const sorted = [...candidates].sort((a, b) => compareCascadePriority(b, a));
  const seen = new Set<string>();
  const winners = new Set<CdpCssProperty>();
  for (const candidate of sorted) {
    const property = normalizeProperty(candidate.declaration.name);
    if (seen.has(property)) continue;
    seen.add(property);
    winners.add(candidate.declaration);
  }
  return winners;
}

// Chrome returns matched rules in ascending cascade order; print highest priority first like DevTools.
function sortedRules(records: ReadonlyArray<RuleRecord>): RuleRecord[] {
  return [...records].sort((a, b) => b.matchOrder - a.matchOrder);
}

function safeComment(value: string): string {
  return value.replace(/\*\//g, "* /").replace(/[\r\n]+/g, " ");
}

function toDeclarationInfos(
  style: CdpCssStyle,
  winners: ReadonlySet<CdpCssProperty>,
  properties?: ReadonlySet<string>,
): CssDeclarationInfo[] {
  return visibleDeclarations(style, properties).map((declaration) => ({
    name: declaration.name,
    value: declaration.value.replace(/\s*!important\s*$/i, ""),
    important: Boolean(declaration.important),
    overridden: !winners.has(declaration),
  }));
}

function appendStyleBlock(
  output: string[],
  selector: string,
  declarations: ReadonlyArray<CssDeclarationInfo>,
): void {
  if (declarations.length === 0) return;
  output.push(`${selector} {`);
  for (const declaration of declarations) {
    const important = declaration.important ? " !important" : "";
    const overridden = declaration.overridden ? " /* overridden */" : "";
    output.push(`  ${declaration.name}: ${declaration.value}${important};${overridden}`);
  }
  output.push("}");
}

function appendRule(
  output: string[],
  record: RuleRecord,
  winners: ReadonlySet<CdpCssProperty>,
  properties?: ReadonlySet<string>,
): CssRuleInfo | undefined {
  const declarations = toDeclarationInfos(record.match.rule.style, winners, properties);
  if (declarations.length === 0) return undefined;
  output.push(`/* ${safeComment(record.source)}:${record.line} */`);
  if (record.contexts.length > 0) {
    output.push(`/* ${record.contexts.map(safeComment).join("; ")} */`);
  }
  appendStyleBlock(output, record.selector, declarations);
  return {
    selector: record.selector,
    specificity: record.specificity,
    source: record.source,
    line: record.line,
    contexts: record.contexts,
    origin: record.match.rule.origin,
    declarations,
  };
}

function ancestorDescriptions(locator: Locator): Promise<string[]> {
  return locator.evaluate((element) => {
    const ancestors: string[] = [];
    for (let parent = element.parentElement; parent; parent = parent.parentElement) {
      const tag = parent.tagName.toLowerCase();
      const id = parent.id ? `#${parent.id}` : "";
      const classes = Array.from(parent.classList, (name) => `.${name}`).join("");
      ancestors.push(`${tag}${id}${classes}`);
    }
    return ancestors;
  });
}

async function resolveNodeId(session: CDPSession, locator: Locator): Promise<number> {
  const key = `__cua_css_rules_${++nextNodeProbeCounter}`;
  const objectGroup = key;
  await locator.evaluate((element, property) => {
    Object.defineProperty(window, property, { value: element, configurable: true });
  }, key);

  try {
    // DOM.requestNode only succeeds after the document has been requested on this CDP session.
    await session.send("DOM.getDocument", { depth: 0 });
    const evaluated = await session.send("Runtime.evaluate", {
      expression: `window[${JSON.stringify(key)}]`,
      objectGroup,
      silent: true,
    });
    if (evaluated.exceptionDetails || !evaluated.result.objectId) {
      throw new Error("no CDP object was returned for the target");
    }
    const requested = await session.send("DOM.requestNode", {
      objectId: evaluated.result.objectId,
    });
    if (!requested.nodeId) {
      throw new Error("no CDP node was returned for the target");
    }
    return requested.nodeId;
  } catch (error) {
    throw new Error(
      `Could not resolve the target to a CDP node (${error instanceof Error ? error.message : String(error)}). Targets inside out-of-process iframes are not supported.`,
      { cause: error },
    );
  } finally {
    await session
      .send("Runtime.evaluate", {
        expression: `delete window[${JSON.stringify(key)}]`,
        silent: true,
      })
      .catch(() => {});
    await locator
      .evaluate((_element, property) => {
        Reflect.deleteProperty(window, property);
      }, key)
      .catch(() => {});
    await session.send("Runtime.releaseObjectGroup", { objectGroup }).catch(() => {});
  }
}

async function readComputedStyle(
  locator: Locator,
  properties: ReadonlyArray<string>,
  pseudo?: string,
): Promise<Map<string, string>> {
  const values = await locator.evaluate(
    (element, args) => {
      const style = window.getComputedStyle(element, args.pseudo);
      return args.properties.map(
        (property) => [property, style.getPropertyValue(property)] as [string, string],
      );
    },
    { properties: [...properties], pseudo },
  );
  return new Map(values);
}

export async function inspectCssRules(
  page: Page,
  options: InspectCssRulesOptions,
): Promise<CssRulesResult> {
  assertChromiumPage(page, "inspectCssRules");
  const { locator } = await requireTargetLocator(page, options.target, {
    timeoutMs: options.timeoutMs,
  });

  const ownsSession = !options.cdpSession;
  const session = options.cdpSession ?? (await page.context().newCDPSession(page));
  const styleSheets = new Map<
    string,
    { readonly header: CdpStyleSheetHeader; readonly order: number }
  >();
  let nextSheetOrder = 0;
  const onStyleSheetAdded = (event: { readonly header: CdpStyleSheetHeader }) => {
    styleSheets.set(event.header.styleSheetId, {
      header: event.header,
      order: nextSheetOrder++,
    });
  };
  session.on("CSS.styleSheetAdded", onStyleSheetAdded);

  const includeInherited = options.includeInherited === true;
  const includeUserAgent = options.includeUserAgent === true;
  let forcedPseudoState = false;
  let forcedNodeId: number | undefined;

  try {
    await session.send("Runtime.enable");
    await session.send("DOM.enable");
    await session.send("CSS.enable");

    const nodeId = await resolveNodeId(session, locator);
    forcedNodeId = nodeId;
    if (options.pseudoState !== undefined) {
      forcedPseudoState = true;
      await session.send("CSS.forcePseudoState", {
        nodeId,
        forcedPseudoClasses: [...options.pseudoState],
      });
    }

    const [matched, computed, layers] = await Promise.all([
      session.send("CSS.getMatchedStylesForNode", { nodeId }),
      session.send("CSS.getComputedStyleForNode", { nodeId }),
      session.send("CSS.getLayersForNode", { nodeId }).catch(() => ({ rootLayer: undefined })),
    ]);

    const layerOrders = makeLayerOrderMap(layers.rootLayer);
    const propertyFilter =
      options.properties === undefined
        ? undefined
        : new Set(options.properties.map(normalizeProperty));
    const baseRules = makeRuleRecords(
      matched.matchedCSSRules ?? [],
      styleSheets,
      includeUserAgent,
      layerOrders,
    );
    const inlineSource: StyleSource | undefined = matched.inlineStyle
      ? {
          style: matched.inlineStyle,
          isInline: true,
          origin: "regular",
          specificity: [0, 0, 0],
          layered: false,
          layerOrder: [],
          sheetOrder: Number.MAX_SAFE_INTEGER,
          sourceLine: 0,
          sourceColumn: 0,
          declarationOrder: 0,
        }
      : undefined;

    const baseSources = [...(inlineSource ? [inlineSource] : []), ...baseRules.map(sourceForRule)];
    const baseCandidates = candidatesForSources(baseSources, propertyFilter);
    const baseWinners = winningDeclarations(baseCandidates);
    const baseProperties = new Set(baseCandidates.map((candidate) => candidate.declaration.name));

    const output: string[] = [];
    const inlineDeclarations = inlineSource
      ? toDeclarationInfos(inlineSource.style, baseWinners, propertyFilter)
      : [];
    appendStyleBlock(output, "element.style", inlineDeclarations);

    const matchedRuleInfos: CssRuleInfo[] = [];
    for (const record of sortedRules(baseRules)) {
      const info = appendRule(output, record, baseWinners, propertyFilter);
      if (info) matchedRuleInfos.push(info);
    }

    const pseudoDrafts: Array<{
      readonly pseudo: string;
      readonly selector: string;
      readonly properties: string[];
      readonly rules: CssRuleInfo[];
    }> = [];
    for (const pseudo of matched.pseudoElements ?? []) {
      const pseudoLabel = `::${pseudo.pseudoType}${pseudo.pseudoIdentifier ? `(${pseudo.pseudoIdentifier})` : ""}`;
      const records = makeRuleRecords(pseudo.matches, styleSheets, includeUserAgent, layerOrders);
      const sources = records.map(sourceForRule);
      const candidates = candidatesForSources(sources, propertyFilter);
      if (candidates.length === 0) continue;
      const winners = winningDeclarations(candidates);
      output.push(`/* pseudo-element ${safeComment(pseudoLabel)} */`);
      const rules: CssRuleInfo[] = [];
      for (const record of sortedRules(records)) {
        const info = appendRule(output, record, winners, propertyFilter);
        if (info) rules.push(info);
      }
      pseudoDrafts.push({
        pseudo: pseudoLabel,
        selector: records[0]?.selector ?? `element${pseudoLabel}`,
        properties: [...new Set(candidates.map((candidate) => candidate.declaration.name))],
        rules,
      });
    }

    const inheritedInfos: CssInheritedRulesInfo[] = [];
    if (includeInherited) {
      const inheritedEntries = matched.inherited ?? [];
      const ancestors = await ancestorDescriptions(locator);
      const alreadySpecified = new Set(
        baseCandidates.map((candidate) => normalizeProperty(candidate.declaration.name)),
      );

      for (let index = 0; index < inheritedEntries.length; index++) {
        const inherited = inheritedEntries[index];
        if (!inherited) continue;
        const records = makeRuleRecords(
          inherited.matchedCSSRules ?? [],
          styleSheets,
          includeUserAgent,
          layerOrders,
        );
        const inlineInherited: StyleSource | undefined = inherited.inlineStyle
          ? {
              style: inherited.inlineStyle,
              isInline: true,
              origin: "regular",
              specificity: [0, 0, 0],
              layered: false,
              layerOrder: [],
              sheetOrder: Number.MAX_SAFE_INTEGER,
              sourceLine: 0,
              sourceColumn: 0,
              declarationOrder: 0,
            }
          : undefined;
        const sources = [
          ...(inlineInherited ? [inlineInherited] : []),
          ...records.map(sourceForRule),
        ];
        const candidates = candidatesForSources(sources, propertyFilter);
        if (candidates.length === 0) continue;

        const levelWinners = winningDeclarations(candidates);
        const visibleWinners = new Set(
          [...levelWinners].filter(
            (declaration) => !alreadySpecified.has(normalizeProperty(declaration.name)),
          ),
        );
        const ancestor = safeComment(ancestors[index] ?? "ancestor");
        output.push(`/* inherited from ${ancestor} */`);
        const inheritedInlineDecls = inlineInherited
          ? toDeclarationInfos(inlineInherited.style, visibleWinners, propertyFilter)
          : [];
        appendStyleBlock(output, "element.style", inheritedInlineDecls);

        const inheritedRuleInfos: CssRuleInfo[] = [];
        for (const record of sortedRules(records)) {
          const info = appendRule(output, record, visibleWinners, propertyFilter);
          if (info) inheritedRuleInfos.push(info);
        }
        inheritedInfos.push({
          ancestor,
          inlineDeclarations: inheritedInlineDecls,
          rules: inheritedRuleInfos,
        });

        for (const candidate of candidates) {
          alreadySpecified.add(normalizeProperty(candidate.declaration.name));
          baseProperties.add(candidate.declaration.name);
        }
      }
    }

    const pseudoElementInfos: CssPseudoElementInfo[] = [];
    for (const pseudo of pseudoDrafts) {
      const names = [...pseudo.properties].sort((a, b) => a.localeCompare(b));
      const pseudoIndex = pseudo.selector.lastIndexOf("::");
      const pseudoElement = pseudoIndex >= 0 ? pseudo.selector.slice(pseudoIndex) : pseudo.pseudo;
      const values = await readComputedStyle(locator, names, pseudoElement);
      const computedRecord: Record<string, string> = {};
      for (const name of names) {
        computedRecord[name] = values.get(name) ?? "";
      }
      pseudoElementInfos.push({
        pseudo: pseudo.pseudo,
        selector: pseudo.selector,
        rules: pseudo.rules,
        computed: computedRecord,
      });
    }

    const computedValues = new Map(
      computed.computedStyle.map((property) => [property.name, property.value] as const),
    );
    const baseNames = [...baseProperties].sort((a, b) => a.localeCompare(b));
    const fallbackValues = await readComputedStyle(locator, baseNames);
    const computedRecord: Record<string, string> = {};
    output.push("/* computed */");
    output.push("element {");
    for (const name of baseNames) {
      const value = computedValues.get(name) ?? fallbackValues.get(name) ?? "";
      computedRecord[name] = value;
      output.push(`  ${name}: ${value};`);
    }
    output.push("}");

    for (const pseudo of pseudoElementInfos) {
      output.push(`${pseudo.selector} {`);
      for (const [name, value] of Object.entries(pseudo.computed)) {
        output.push(`  ${name}: ${value};`);
      }
      output.push("}");
    }

    return {
      text: output.join("\n"),
      inlineDeclarations,
      matchedRules: matchedRuleInfos,
      pseudoElements: pseudoElementInfos,
      inherited: inheritedInfos,
      computed: computedRecord,
    };
  } finally {
    if (forcedPseudoState && forcedNodeId !== undefined) {
      await session
        .send("CSS.forcePseudoState", { nodeId: forcedNodeId, forcedPseudoClasses: [] })
        .catch(() => {});
    }
    session.off("CSS.styleSheetAdded", onStyleSheetAdded);
    if (ownsSession) {
      await session.detach().catch(() => {});
    }
  }
}

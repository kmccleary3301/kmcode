import { DEFAULT_CLIENT_SETTINGS, type ClientSettings } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { RESERVED_THEME_IDS, THEME_COLOR_ROLES } from "@t3tools/shared/themePalettes";

import {
  CUSTOM_THEMES_STORAGE_KEY,
  KM_APPEARANCE_IMPORT_MARKER_KEY,
  THEME_APPEARANCE_MODE_STORAGE_KEY,
  THEME_STORAGE_KEY,
} from "./LegacyAppearanceConstants.ts";

const STORAGE_SCHEMA = "t3.appearance/storage/v1";
const PARCHMENT_THEME_ID = "parchment";
const THEME_COLOR_ROLE_SET = new Set<string>(THEME_COLOR_ROLES);

const JsonRecordSchema = Schema.Record(Schema.String, Schema.Unknown);
type JsonRecord = typeof JsonRecordSchema.Type;
type ThemeAppearance = "light" | "dark";
const decodeJsonRecord = Schema.decodeUnknownSync(JsonRecordSchema);

function parseJsonRecord(value: unknown): JsonRecord | null {
  try {
    return decodeJsonRecord(value);
  } catch {
    return null;
  }
}

const BUNDLED_THEME_IDS = new Set([...RESERVED_THEME_IDS, PARCHMENT_THEME_ID]);

export type LegacyAppearanceTypographyPreference = Readonly<{
  sans?: string;
  code?: string;
  composer?: string;
  terminal?: string;
  sizeInterface?: number;
  sizePrompt?: number;
  sizeCode?: number;
  sizeTerminal?: number;
  smoothing?: boolean;
}>;

export type LegacyAppearanceImport = Readonly<{
  localStorageItems: Readonly<Record<string, string>>;
  typographyPreference?: LegacyAppearanceTypographyPreference;
  complete: boolean;
}>;

const isThemeAppearance = (value: unknown): value is ThemeAppearance =>
  value === "light" || value === "dark";

function parseTypographyPreference(value: unknown): LegacyAppearanceTypographyPreference | undefined {
  const preference = parseJsonRecord(value);
  if (preference === null) return undefined;

  const font = (key: string): string | undefined => {
    const candidate = preference[key];
    return typeof candidate === "string" && candidate.length <= 200 ? candidate : undefined;
  };
  const size = (key: string, minimum: number, maximum: number): number | undefined => {
    const candidate = preference[key];
    return typeof candidate === "number" &&
      Number.isInteger(candidate) &&
      candidate >= minimum &&
      candidate <= maximum
      ? candidate
      : undefined;
  };
  const sans = font("sans");
  const code = font("code");
  const composer = font("composer");
  const terminal = font("terminal");
  const sizeInterface = size("sizeInterface", 12, 20);
  const sizePrompt = size("sizePrompt", 12, 20);
  const sizeCode = size("sizeCode", 10, 18);
  const sizeTerminal = size("sizeTerminal", 8, 20);

  return {
    ...(sans !== undefined ? { sans } : {}),
    ...(code !== undefined ? { code } : {}),
    ...(composer !== undefined ? { composer } : {}),
    ...(terminal !== undefined ? { terminal } : {}),
    ...(sizeInterface !== undefined ? { sizeInterface } : {}),
    ...(sizePrompt !== undefined ? { sizePrompt } : {}),
    ...(sizeCode !== undefined ? { sizeCode } : {}),
    ...(sizeTerminal !== undefined ? { sizeTerminal } : {}),
    ...(typeof preference.smoothing === "boolean" ? { smoothing: preference.smoothing } : {}),
  };
}

function parseColors(value: unknown): Readonly<Record<string, string>> | null {
  const colorsObject = parseJsonRecord(value);
  if (colorsObject === null) return null;
  const colors: Record<string, string> = {};
  for (const [role, color] of Object.entries(colorsObject)) {
    if (!THEME_COLOR_ROLE_SET.has(role)) continue;
    if (typeof color !== "string" || color.trim().length === 0) return null;
    colors[role] = color;
  }
  return Object.keys(colors).length > 0 ? colors : null;
}

function hasOnlyColorCapability(manifest: JsonRecord): boolean {
  const capabilities = manifest.capabilities;
  if (!Array.isArray(capabilities) || capabilities.length !== 1 || capabilities[0] !== "colors") {
    return false;
  }
  if (
    manifest.assets !== undefined &&
    (!Array.isArray(manifest.assets) || manifest.assets.length > 0)
  ) {
    return false;
  }
  if (manifest.styles !== undefined) {
    const styles = parseJsonRecord(manifest.styles);
    if (styles === null || Object.keys(styles).length > 0) return false;
  }
  return true;
}

function parsePackageTheme(
  packageId: string,
  value: JsonRecord,
): Readonly<{ theme: JsonRecord; id: string }> | null {
  const manifest = parseJsonRecord(value.manifest);
  if (manifest === null || !hasOnlyColorCapability(manifest)) return null;
  const metadata = parseJsonRecord(manifest.metadata);
  if (metadata === null || metadata.id !== packageId) return null;
  const label = metadata.name;
  if (typeof label !== "string" || label.trim().length === 0 || label.length > 128) return null;
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(packageId) || BUNDLED_THEME_IDS.has(packageId)) {
    return null;
  }
  if (!Array.isArray(manifest.variants) || manifest.variants.length === 0) return null;

  const variants: Array<{
    id: string;
    appearance: ThemeAppearance;
    colors: Readonly<Record<string, string>>;
  }> = [];
  const seenAppearances = new Set<ThemeAppearance>();
  for (const variantValue of manifest.variants) {
    const variant = parseJsonRecord(variantValue);
    if (variant === null) return null;
    const id = variant.id;
    const appearance = variant.appearance;
    const colors = parseColors(variant.colors);
    if (
      typeof id !== "string" ||
      id.length === 0 ||
      !isThemeAppearance(appearance) ||
      colors === null ||
      seenAppearances.has(appearance)
    ) {
      return null;
    }
    seenAppearances.add(appearance);
    variants.push({ id, appearance, colors });
  }

  const defaultVariant = manifest.defaultVariant;
  const baseVariant =
    (typeof defaultVariant === "string" &&
      variants.find((variant) => variant.id === defaultVariant)) ||
    variants[0];
  if (!baseVariant) return null;

  const alternateColors: Partial<Record<ThemeAppearance, Readonly<Record<string, string>>>> = {};
  for (const variant of variants) {
    if (variant.appearance !== baseVariant.appearance) {
      alternateColors[variant.appearance] = variant.colors;
    }
  }

  const theme: JsonRecord = {
    id: packageId,
    label: label.trim(),
    appearance: baseVariant.appearance,
    colors: baseVariant.colors,
    ...(Object.keys(alternateColors).length > 0 ? { variants: alternateColors } : {}),
  };
  return { theme, id: packageId };
}

function packageIdsInOrder(packages: JsonRecord, order: unknown): string[] {
  const ids: string[] = [];
  const seen = new Set<string>();
  if (Array.isArray(order)) {
    for (const candidate of order) {
      if (
        typeof candidate === "string" &&
        Object.prototype.hasOwnProperty.call(packages, candidate) &&
        !seen.has(candidate)
      ) {
        ids.push(candidate);
        seen.add(candidate);
      }
    }
  }
  for (const [id] of Object.entries(packages)) {
    if (!seen.has(id)) ids.push(id);
  }
  return ids;
}

function hasNoUnsupportedState(state: JsonRecord): boolean {
  const emptyArray = (value: unknown): boolean =>
    value === undefined || value === null || (Array.isArray(value) && value.length === 0);
  const accessibility = parseJsonRecord(state.accessibility);
  const emptyAccessibility =
    state.accessibility === undefined ||
    state.accessibility === null ||
    (accessibility !== null && Object.keys(accessibility).length === 0);
  const customCssIsEmpty =
    state.customCss === undefined ||
    state.customCss === null ||
    (typeof state.customCss === "string" && state.customCss.length === 0);
  const customCSSIsEmpty =
    state.customCSS === undefined ||
    state.customCSS === null ||
    (typeof state.customCSS === "string" && state.customCSS.length === 0);

  return (
    emptyArray(state.snippets) &&
    emptyArray(state.environmentPackages) &&
    emptyArray(state.diagnostics) &&
    emptyAccessibility &&
    customCssIsEmpty &&
    customCSSIsEmpty &&
    (state.safeMode === undefined || state.safeMode === null || state.safeMode === false)
  );
}

export function parseLegacyAppearanceImport(raw: string): LegacyAppearanceImport | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  const envelope = parseJsonRecord(parsed);
  if (envelope === null || envelope.schema !== STORAGE_SCHEMA) return null;
  const state = parseJsonRecord(envelope.state);
  if (state === null) return null;
  const packages = parseJsonRecord(state.packages);
  if (packages === null) return null;

  const themes: JsonRecord[] = [];
  const knownThemeIds = new Set<string>(BUNDLED_THEME_IDS);
  let complete = hasNoUnsupportedState(state);
  for (const id of packageIdsInOrder(packages, state.order)) {
    if (BUNDLED_THEME_IDS.has(id)) continue;
    const packageValue = parseJsonRecord(packages[id]);
    if (packageValue === null) {
      complete = false;
      continue;
    }
    if (packageValue.enabled === false) continue;
    const imported = parsePackageTheme(id, packageValue);
    if (!imported) {
      complete = false;
      continue;
    }
    themes.push(imported.theme);
    knownThemeIds.add(imported.id);
  }

  const localStorageItems: Record<string, string> = {};
  if (themes.length > 0) {
    localStorageItems[CUSTOM_THEMES_STORAGE_KEY] = JSON.stringify(themes);
  }
  const preference = parseJsonRecord(state.preference);
  if (preference !== null) {
    if (typeof preference.packageId === "string" && knownThemeIds.has(preference.packageId)) {
      localStorageItems[THEME_STORAGE_KEY] = preference.packageId;
    }
    if (
      preference.mode === "system" ||
      preference.mode === "light" ||
      preference.mode === "dark"
    ) {
      localStorageItems[THEME_APPEARANCE_MODE_STORAGE_KEY] = preference.mode;
    }
  }
  if (complete) localStorageItems[KM_APPEARANCE_IMPORT_MARKER_KEY] = "1";
  const typographyPreference = parseTypographyPreference(state.typographyPreference);

  return {
    localStorageItems,
    ...(typographyPreference !== undefined ? { typographyPreference } : {}),
    complete,
  };
}

export function mergeLegacyAppearanceTypography(
  settings: ClientSettings,
  typography: LegacyAppearanceTypographyPreference | undefined,
): Readonly<{ settings: ClientSettings; changed: boolean }> {
  if (!typography) return { settings, changed: false };
  let next = settings;
  const defaults = DEFAULT_CLIENT_SETTINGS;

  if (next.fontFamilySans === defaults.fontFamilySans && typography.sans) {
    next = { ...next, fontFamilySans: typography.sans };
  }
  if (next.fontFamilyCode === defaults.fontFamilyCode && typography.code) {
    next = { ...next, fontFamilyCode: typography.code };
  }
  if (next.fontFamilyComposer === defaults.fontFamilyComposer && typography.composer) {
    next = { ...next, fontFamilyComposer: typography.composer };
  }
  if (next.fontFamilyTerminal === defaults.fontFamilyTerminal && typography.terminal) {
    next = { ...next, fontFamilyTerminal: typography.terminal };
  }
  if (
    next.fontSizeInterface === defaults.fontSizeInterface &&
    typography.sizeInterface !== undefined &&
    typography.sizeInterface !== defaults.fontSizeInterface
  ) {
    next = { ...next, fontSizeInterface: typography.sizeInterface };
  }
  if (
    next.fontSizePrompt === defaults.fontSizePrompt &&
    typography.sizePrompt !== undefined &&
    typography.sizePrompt !== defaults.fontSizePrompt
  ) {
    next = { ...next, fontSizePrompt: typography.sizePrompt };
  }
  if (
    next.fontSizeCode === defaults.fontSizeCode &&
    typography.sizeCode !== undefined &&
    typography.sizeCode !== defaults.fontSizeCode
  ) {
    next = { ...next, fontSizeCode: typography.sizeCode };
  }
  if (
    next.fontSizeTerminal === defaults.fontSizeTerminal &&
    typography.sizeTerminal !== undefined &&
    typography.sizeTerminal !== defaults.fontSizeTerminal
  ) {
    next = { ...next, fontSizeTerminal: typography.sizeTerminal };
  }
  if (
    next.fontSmoothing === defaults.fontSmoothing &&
    typography.smoothing !== undefined &&
    typography.smoothing !== defaults.fontSmoothing
  ) {
    next = { ...next, fontSmoothing: typography.smoothing };
  }

  return { settings: next, changed: next !== settings };
}

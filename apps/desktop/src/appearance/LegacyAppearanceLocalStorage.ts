import { mergeLegacyLocalStorage } from "../legacyLocalStorageMerge.ts";
import {
  CUSTOM_THEMES_STORAGE_KEY,
  KM_APPEARANCE_IMPORT_MARKER_KEY,
} from "./LegacyAppearanceConstants.ts";

interface MergeStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function parseThemeLibrary(raw: string | null): ReadonlyArray<unknown> | null {
  if (raw === null) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function storedThemeId(value: unknown): string | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value) || !("id" in value)) {
    return undefined;
  }
  return typeof value.id === "string" ? value.id : undefined;
}

function mergeThemeLibrary(storage: MergeStorage, importedRaw: string | undefined): boolean {
  if (importedRaw === undefined) return true;
  const importedThemes = parseThemeLibrary(importedRaw);
  if (importedThemes === null) return false;
  const currentRaw = storage.getItem(CUSTOM_THEMES_STORAGE_KEY);
  if (currentRaw === null) {
    try {
      storage.setItem(CUSTOM_THEMES_STORAGE_KEY, importedRaw);
      return true;
    } catch {
      return false;
    }
  }
  const currentThemes = parseThemeLibrary(currentRaw);
  if (currentThemes === null) return false;

  const merged = [...currentThemes];
  const existingIds = new Set<string>();
  for (const theme of currentThemes) {
    const id = storedThemeId(theme);
    if (id !== undefined) existingIds.add(id);
  }
  for (const theme of importedThemes) {
    const id = storedThemeId(theme);
    if (id === undefined || existingIds.has(id)) continue;
    merged.push(theme);
    existingIds.add(id);
  }
  if (merged.length === currentThemes.length) return true;
  try {
    storage.setItem(CUSTOM_THEMES_STORAGE_KEY, JSON.stringify(merged));
    return true;
  } catch {
    return false;
  }
}

export function mergeLegacyAppearanceLocalStorage(
  storage: MergeStorage,
  legacyItems: unknown,
): boolean {
  // preload.ts imports this; sandboxed preloads can only require `electron`, so no effect imports.
  if (typeof legacyItems !== "object" || legacyItems === null || Array.isArray(legacyItems)) {
    return false;
  }
  const items: Record<string, string> = {};
  for (const [key, value] of Object.entries(legacyItems)) {
    if (typeof value !== "string") return false;
    items[key] = value;
  }
  if (storage.getItem(KM_APPEARANCE_IMPORT_MARKER_KEY) !== null) return true;

  const themeLibraryComplete = mergeThemeLibrary(storage, items[CUSTOM_THEMES_STORAGE_KEY]);
  const otherItems: Record<string, string> = {};
  for (const [key, value] of Object.entries(items)) {
    if (key !== CUSTOM_THEMES_STORAGE_KEY && key !== KM_APPEARANCE_IMPORT_MARKER_KEY) {
      otherItems[key] = value;
    }
  }
  const otherItemsComplete = mergeLegacyLocalStorage(storage, otherItems);
  const marker = items[KM_APPEARANCE_IMPORT_MARKER_KEY];
  if (marker !== undefined && themeLibraryComplete && otherItemsComplete) {
    try {
      storage.setItem(KM_APPEARANCE_IMPORT_MARKER_KEY, marker);
      return true;
    } catch {
      return false;
    }
  }
  return themeLibraryComplete && otherItemsComplete;
}

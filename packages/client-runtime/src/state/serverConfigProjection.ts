import {
  applyServerProviderCheckStamps,
  applyServerProviderDeltas,
  applyServerSettingsWirePatch,
  applyUsageLimitSourceCheckStamps,
  expandCompactServerConfig,
  expandProviderModelCapabilities,
  type ServerConfig,
  type ServerConfigStreamEvent,
} from "@t3tools/contracts";
import { mergeWithDefaultKeybindings } from "@t3tools/shared/keybindings";
import * as Equal from "effect/Equal";
import * as Option from "effect/Option";

export interface ServerConfigProjection {
  readonly config: ServerConfig;
  readonly latestEvent: ServerConfigStreamEvent;
  readonly source: "cache" | "live";
}

/**
 * Published themes, usage-limit sources, and host pressure are live machine
 * state, so a cache could restore values the environment no longer reports.
 * Each stream sends the authoritative value on subscribe.
 */
export function withoutEnvironmentThemes(config: ServerConfig): ServerConfig {
  if (
    config.environmentThemes === undefined &&
    config.usageLimitSources === undefined &&
    config.hostPressure === undefined
  ) {
    return config;
  }
  const {
    environmentThemes: _themes,
    usageLimitSources: _sources,
    hostPressure: _pressure,
    ...rest
  } = config;
  return rest;
}

/**
 * Reuses subtrees from `previous` wherever `next` is structurally equal, so
 * atom subscribers reading unchanged slices do not re-render on reconnect or
 * partial config updates.
 */
export function reuseUnchanged<T>(previous: unknown, next: T): T {
  if (Object.is(previous, next)) return next;
  if (
    typeof previous !== "object" ||
    typeof next !== "object" ||
    previous === null ||
    next === null ||
    Array.isArray(previous) !== Array.isArray(next)
  ) {
    return next;
  }
  if (Array.isArray(next)) {
    const before = previous as ReadonlyArray<unknown>;
    let same = before.length === next.length;
    const merged = next.map((item, index) => {
      const reused = reuseUnchanged(before[index], item);
      if (reused !== before[index]) same = false;
      return reused;
    });
    return (same ? previous : merged) as T;
  }
  // Decoded settings carry Durations, which are fresh instances on every push.
  if (Equal.isEqual(next)) return (Equal.equals(previous, next) ? previous : next) as T;
  if (Object.getPrototypeOf(next) !== Object.prototype) return next;
  const before = previous as Record<string, unknown>;
  const after = next as Record<string, unknown>;
  const keys = Object.keys(after);
  let same = keys.length === Object.keys(before).length;
  const merged: Record<string, unknown> = {};
  for (const key of keys) {
    const reused = reuseUnchanged(before[key], after[key]);
    if (reused !== before[key] || !(key in before)) same = false;
    merged[key] = reused;
  }
  return (same ? previous : merged) as T;
}

/** Expands compact snapshots, keybinding overrides, capability profiles, and settings patches. */
export function expandServerConfigStreamEvent(
  event: ServerConfigStreamEvent,
  currentConfig?: Pick<ServerConfig, "settings">,
): ServerConfigStreamEvent {
  switch (event.type) {
    case "compactSnapshot": {
      const expanded = expandCompactServerConfig(event.config);
      return {
        version: 1,
        type: "snapshot",
        config:
          event.config.keybindingsOverridesOnly === true
            ? { ...expanded, keybindings: mergeWithDefaultKeybindings(expanded.keybindings) }
            : expanded,
      };
    }
    case "keybindingsUpdated":
      return event.payload.overridesOnly === true
        ? {
            version: 1,
            type: "keybindingsUpdated",
            payload: {
              keybindings: mergeWithDefaultKeybindings(event.payload.keybindings),
              issues: event.payload.issues,
            },
          }
        : event;
    case "providerStatuses": {
      const { providers, modelCapabilityProfiles: profiles } = event.payload;
      return profiles === undefined
        ? event
        : {
            ...event,
            payload: { providers: expandProviderModelCapabilities(providers, profiles) },
          };
    }
    case "providerStatusDeltas": {
      const { providers, modelCapabilityProfiles: profiles } = event.payload;
      return profiles === undefined
        ? event
        : {
            ...event,
            payload: { providers: expandProviderModelCapabilities(providers, profiles) },
          };
    }
    case "settingsPatched":
      return currentConfig === undefined
        ? event
        : {
            version: 1,
            type: "settingsUpdated",
            payload: {
              settings: applyServerSettingsWirePatch(currentConfig.settings, event.payload),
            },
          };
    default:
      return event;
  }
}

export function applyServerConfigProjection(
  current: Option.Option<ServerConfigProjection>,
  rawEvent: ServerConfigStreamEvent,
): Option.Option<ServerConfigProjection> {
  const event = expandServerConfigStreamEvent(rawEvent, Option.getOrUndefined(current)?.config);
  switch (event.type) {
    case "snapshot": {
      // Wire snapshots never contain published themes. Keep the previous set
      // until a capable server sends its authoritative theme event. A legacy
      // server cannot send a later removal, so a downgrade must clear the set.
      const capabilities = event.config.environment.capabilities;
      const carriedThemes =
        capabilities.environmentThemes === true && Option.isSome(current)
          ? current.value.config.environmentThemes
          : undefined;
      const carriedSources =
        capabilities.usageLimitSources === true && Option.isSome(current)
          ? current.value.config.usageLimitSources
          : undefined;
      const carriedPressure =
        capabilities.hostPressure === true && Option.isSome(current)
          ? current.value.config.hostPressure
          : undefined;
      const config: ServerConfig = {
        ...event.config,
        ...(carriedThemes === undefined ? {} : { environmentThemes: carriedThemes }),
        ...(carriedSources === undefined ? {} : { usageLimitSources: carriedSources }),
        ...(carriedPressure === undefined ? {} : { hostPressure: carriedPressure }),
      };
      return Option.some({
        config: Option.isSome(current) ? reuseUnchanged(current.value.config, config) : config,
        latestEvent: event,
        source: "live" as const,
      });
    }
    case "keybindingsUpdated":
      return Option.map(current, (projection) => ({
        config: {
          ...projection.config,
          keybindings: reuseUnchanged(projection.config.keybindings, event.payload.keybindings),
          issues: event.payload.issues,
        },
        latestEvent: event,
        source: "live",
      }));
    case "providerStatuses":
    case "providerStatusDeltas":
      return Option.map(current, (projection) => {
        const previous = projection.config.providers;
        const providers =
          event.type === "providerStatuses"
            ? event.payload.providers
            : applyServerProviderDeltas(previous, event.payload.providers);
        return {
          config: {
            ...projection.config,
            providers: reuseUnchanged(previous, providers),
          },
          latestEvent: event,
          source: "live",
        };
      });
    case "settingsUpdated":
      return Option.map(current, (projection) => {
        const settings = reuseUnchanged(projection.config.settings, event.payload.settings);
        return {
          config:
            settings === projection.config.settings
              ? projection.config
              : { ...projection.config, settings },
          latestEvent: event,
          source: "live",
        };
      });
    case "environmentThemesUpdated":
      return Option.map(current, (projection) => ({
        config: {
          ...projection.config,
          environmentThemes: event.payload.themes.length > 0 ? event.payload.themes : undefined,
        },
        latestEvent: event,
        source: "live",
      }));
    case "usageLimitSourcesUpdated":
      return Option.map(current, (projection) => ({
        config: {
          ...projection.config,
          usageLimitSources: event.payload.sources.length > 0 ? event.payload.sources : undefined,
        },
        latestEvent: event,
        source: "live",
      }));
    case "hostPressureUpdated":
      return Option.map(current, (projection) => ({
        config: {
          ...projection.config,
          hostPressure: reuseUnchanged(projection.config.hostPressure, event.payload),
        },
        latestEvent: event,
        source: "live",
      }));
    // Callers expand compact wire events first.
    case "compactSnapshot":
    case "settingsPatched":
      return current;
    case "discoveryUpdated":
      return Option.map(current, (projection) => {
        const { payload } = event;
        let next = projection.config;
        if (payload.availableEditors !== undefined) {
          const {
            availableEditors: _editors,
            shellRevealInFileManager: _reveal,
            shellRevealInFileManagerKind: _revealKind,
            ...rest
          } = next;
          next = {
            ...rest,
            availableEditors: reuseUnchanged(
              projection.config.availableEditors,
              payload.availableEditors,
            ),
            ...(payload.shellRevealInFileManager === undefined
              ? {}
              : { shellRevealInFileManager: payload.shellRevealInFileManager }),
            ...(payload.shellRevealInFileManagerKind === undefined
              ? {}
              : { shellRevealInFileManagerKind: payload.shellRevealInFileManagerKind }),
          };
        }
        if (payload.remoteOpenTargets !== undefined) {
          next = {
            ...next,
            remoteOpenTargets: reuseUnchanged(
              projection.config.remoteOpenTargets,
              payload.remoteOpenTargets,
            ),
          };
        }
        if (payload.directEndpoints !== undefined) {
          next = {
            ...next,
            directEndpoints: reuseUnchanged(
              projection.config.directEndpoints,
              payload.directEndpoints,
            ),
          };
        }
        return {
          config: reuseUnchanged(projection.config, next),
          latestEvent: event,
          source: "live",
        };
      });
    case "checkStampsUpdated":
      return Option.map(current, (projection) => {
        const { payload } = event;
        let next = projection.config;
        if (payload.providers !== undefined && payload.providers.length > 0) {
          const providers = applyServerProviderCheckStamps(next.providers, payload.providers);
          if (providers !== next.providers) {
            next = { ...next, providers };
          }
        }
        if (
          payload.usageLimitSources !== undefined &&
          payload.usageLimitSources.length > 0 &&
          next.usageLimitSources !== undefined
        ) {
          const usageLimitSources = applyUsageLimitSourceCheckStamps(
            next.usageLimitSources,
            payload.usageLimitSources,
          );
          if (usageLimitSources !== next.usageLimitSources) {
            next = { ...next, usageLimitSources };
          }
        }
        return {
          config: next,
          latestEvent: event,
          source: "live",
        };
      });
  }
}

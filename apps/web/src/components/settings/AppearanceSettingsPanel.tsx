import { SegmentIndicator } from "../ui/toggle-group";
import type { CSSProperties } from "react";
import { lazy, Suspense, useId, useRef, useState } from "react";
import { msg, T, useGT, useMessages, type Msg } from "gt-react";
import { InfoIcon } from "lucide-react";
import {
  DEFAULT_ENVIRONMENT_IDENTIFICATION_MODE,
  DEFAULT_UNIFIED_SETTINGS,
  type ChatWidth,
  type HtmlPreviewWidth,
  type EffortDisplay,
  type EnvironmentIdentificationMode,
  MAX_LIVE_STEPS_KEPT_OPEN,
  MAX_APPEARANCE_CONTRAST,
  MAX_GLASS_OPACITY,
  MAX_PAGE_SPEED,
  MAX_PANEL_ANIMATION_DURATION_MS,
  MIN_LIVE_STEPS_KEPT_OPEN,
  MIN_APPEARANCE_CONTRAST,
  MIN_GLASS_OPACITY,
  MIN_PAGE_SPEED,
  MIN_PANEL_ANIMATION_DURATION_MS,
  SHIMMER_FRAME_RATES,
} from "@t3tools/contracts/settings";
import {
  resolveSidebarStageBackdropVariant,
  type SidebarStageBackdropVariant,
  useEnvironmentStageLabel,
} from "../SidebarStageBackdrop";
import { useCustomThemes } from "../../hooks/useCustomThemes";
import { useEnvironmentIdentificationMode } from "../../hooks/useSettings";
import { motionPreference } from "../../lib/motion";
import { cn } from "../../lib/utils";
import { swapPages } from "../../lib/pageTransitions";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { useTheme } from "../../hooks/useTheme";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { ThemeLibrary } from "./ThemeSettings";
import {
  SettingResetButton,
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
} from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { AdvancedSettings } from "./AdvancedSettings";
import { PanelAnimationsPreview } from "./PanelAnimationsPreview";
import { TypographySection } from "./TypographySettings";
import { ThreadDetailsItemsRow } from "./ThreadDetailsItemsRow";
import { SidebarRowLayoutRow } from "./SidebarRowLayoutRow";
import { AppearanceCustomizationManager } from "./AppearanceCustomizationManager";

import { DiffColorsSettingsRow } from "./SettingsPanels";
import { LoaderGallery } from "../chat/LoaderGallery";
import { WidgetThemeGallery } from "./WidgetThemeGallery";
import { embedHost } from "../../embed/host";
import { TRANSCRIPT_STYLE_OPTIONS } from "../chat/transcriptStyle";

// The preview renders a real transcript; load it with the Appearance page only when shown.
const TranscriptStylePicker = lazy(() =>
  import("./TranscriptStylePreview").then((module) => ({
    default: module.TranscriptStylePicker,
  })),
);

const ENVIRONMENT_IDENTIFICATION_LABELS: Record<EnvironmentIdentificationMode, string> = {
  artwork: msg("Artwork"),
  "nightly-artwork": msg("Nightly artwork"),
  "dev-artwork": msg("Dev artwork"),
  pill: msg("Version pill"),
  none: msg("None"),
};

// The default "artwork" follows the running channel, so it is labeled as that channel's art,
// or as "None" on Latest. The other channel's art is offered as a fixed choice.
function environmentIdentificationOptions(
  stageVariant: SidebarStageBackdropVariant | null,
): ReadonlyArray<readonly [EnvironmentIdentificationMode, string]> {
  if (stageVariant === "dev") {
    return [
      ["artwork", msg("Dev artwork")],
      ["nightly-artwork", msg("Nightly artwork")],
      ["pill", msg("Version pill")],
      ["none", msg("None")],
    ];
  }
  if (stageVariant === "nightly") {
    return [
      ["artwork", msg("Nightly artwork")],
      ["dev-artwork", msg("Dev artwork")],
      ["pill", msg("Version pill")],
      ["none", msg("None")],
    ];
  }
  return [
    ["artwork", msg("None")],
    ["nightly-artwork", msg("Nightly artwork")],
    ["dev-artwork", msg("Dev artwork")],
  ];
}

type SliderStyle = CSSProperties & {
  "--settings-slider-progress": string;
  "--settings-slider-fill-offset": string;
};

/** `part` of the way from the lowest value to the highest. */
const sliderStyle = (part: number): SliderStyle => ({
  "--settings-slider-progress": `${part * 100}%`,
  "--settings-slider-fill-offset": `${0.5 - part}rem`,
});

const CHAT_WIDTH_LABELS: Record<ChatWidth, string | Msg> = {
  comfortable: msg("Comfortable"),
  wide: msg("Wide"),
  full: msg({ context: "chat width" })`Full`,
};

const HTML_PREVIEW_WIDTH_LABELS: Record<HtmlPreviewWidth, string | Msg> = {
  chat: msg({ context: "HTML preview width" })`Match chat`,
  wide: CHAT_WIDTH_LABELS.wide,
  full: CHAT_WIDTH_LABELS.full,
};

const EFFORT_DISPLAY_LABELS: Record<EffortDisplay, string | Msg> = {
  label: msg({ context: "show effort as a word" })`Word`,
  bars: msg({ context: "show effort as bars" })`Bars`,
};

/** One preview for a run of arrow keys. Each would start the one before it over. */
const KEYS_REST_MS = 250;

function PageTransitionsRow() {
  const gt = useGT();
  const id = useId();
  const searchableSetting = useSearchableSetting();
  const { pageTransitions, pageSpeed } = useScopedSettings();
  const update = useUpdateScopedSettings();
  const reduced = useMediaQuery("(prefers-reduced-motion: reduce)");
  const [second, setSecond] = useState(false);
  const preview = useRef<HTMLDivElement>(null);
  const later = useRef<ReturnType<typeof setTimeout>>(undefined);
  const smooth = pageTransitions === "smooth";
  const pages = [gt`General`, gt`Appearance`];
  const show = () => {
    setSecond(!second);
    const panes = preview.current?.children;
    if (!smooth || !preview.current || motionPreference(preview.current) !== "full") return;
    const [from, to] = [panes![Number(second)], panes![Number(!second)]] as HTMLElement[];
    swapPages(from!, to!);
  };
  const showSoon = () => {
    clearTimeout(later.current);
    later.current = setTimeout(show, KEYS_REST_MS);
  };
  return (
    <SettingsRow
      {...searchableSetting("page-transitions")}
      devicePreference
      description={
        reduced
          ? gt`Reduced motion is on. Pages switch instantly.`
          : pageTransitions === "instant"
            ? gt`Pages and sheets switch at once.`
            : gt`Smooth softens page changes and slides sheets into place.`
      }
      resetAction={
        pageTransitions !== DEFAULT_UNIFIED_SETTINGS.pageTransitions ||
        pageSpeed !== DEFAULT_UNIFIED_SETTINGS.pageSpeed ? (
          <SettingResetButton
            ariaLabel={gt`Reset page transitions to default`}
            onClick={() =>
              update({
                pageTransitions: DEFAULT_UNIFIED_SETTINGS.pageTransitions,
                pageSpeed: DEFAULT_UNIFIED_SETTINGS.pageSpeed,
              })
            }
          />
        ) : null
      }
      control={
        <div className="flex w-60 max-w-full flex-col gap-2">
          <div className="flex flex-wrap items-center justify-between gap-1">
            <div
              role="radiogroup"
              aria-label={gt`Page transitions`}
              className="relative isolate flex gap-0.5 rounded-lg bg-input/40 p-0.5"
            >
              <SegmentIndicator />
              {(["smooth", "instant"] as const).map((choice) => (
                <label
                  key={choice}
                  data-segment-selected={choice === pageTransitions || undefined}
                  className="cursor-pointer rounded-md px-2.5 py-1 text-xs font-medium text-muted-foreground hover:text-foreground has-checked:text-foreground has-focus-visible:ring-2 has-focus-visible:ring-inset has-focus-visible:ring-ring"
                >
                  <input
                    className="sr-only"
                    type="radio"
                    name={id}
                    value={choice}
                    checked={pageTransitions === choice}
                    onChange={() => update({ pageTransitions: choice })}
                  />
                  {choice === "smooth" ? gt`Smooth` : gt`Instant`}
                </label>
              ))}
            </div>
            <Button size="xs" variant="outline" onClick={show}>
              <T>Preview</T>
            </Button>
          </div>
          <label
            className={cn(
              "flex items-center gap-3 text-xs text-muted-foreground transition-opacity",
              !smooth && "opacity-40",
            )}
          >
            <T>Speed</T>
            <input
              className="settings-slider min-w-0 flex-1"
              disabled={!smooth}
              max={MAX_PAGE_SPEED}
              min={MIN_PAGE_SPEED}
              onChange={(event) => update({ pageSpeed: Number(event.currentTarget.value) })}
              onKeyUp={(event) => {
                if (event.key.startsWith("Arrow")) showSoon();
              }}
              onPointerUp={show}
              step={10}
              style={sliderStyle((pageSpeed - MIN_PAGE_SPEED) / (MAX_PAGE_SPEED - MIN_PAGE_SPEED))}
              type="range"
              value={pageSpeed}
              aria-valuetext={`${(pageSpeed / 100).toFixed(1)}×`}
            />
            <output className="w-7 text-end tabular-nums text-foreground">
              {(pageSpeed / 100).toFixed(1)}×
            </output>
          </label>
          <div
            aria-hidden
            className="grid h-26 grid-cols-[42%_1fr] overflow-hidden rounded-lg border bg-background text-3xs"
          >
            <div className="border-e bg-sidebar p-2 text-sidebar-foreground">
              <div className="relative isolate">
                <div
                  className={cn(
                    "absolute inset-x-0 top-0 -z-1 h-1/2 rounded bg-sidebar-row-active",
                    smooth && "transition-[translate] duration-480 ease-disclosure",
                    second && "translate-y-full",
                  )}
                />
                {pages.map((page) => (
                  <div key={page} className="truncate px-1.5 py-1">
                    {page}
                  </div>
                ))}
              </div>
            </div>
            <div ref={preview} className="grid min-w-0">
              {pages.map((page, index) => (
                <div
                  key={page}
                  className={cn(
                    "col-start-1 row-start-1 min-w-0",
                    index !== Number(second) && "opacity-0",
                  )}
                >
                  <div className="truncate border-b px-3 py-2 font-medium">{page}</div>
                  <div className="space-y-2 p-3">
                    <div
                      className={cn("h-1.5 rounded bg-foreground/40", index ? "w-2/3" : "w-4/5")}
                    />
                    <div className="h-1.5 rounded bg-foreground/15" />
                    <div
                      className={cn("h-1.5 rounded bg-foreground/15", index ? "w-4/5" : "w-1/2")}
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      }
    />
  );
}

export function AppearanceSettingsPanel() {
  const searchableSetting = useSearchableSetting();
  const {
    appearanceMode,
    refreshTheme,
    resolvedTheme,
    setAppearanceMode,
    setTheme,
    setThemeHalf,
    theme,
    themeHalves,
  } = useTheme();
  const gt = useGT();
  const m = useMessages();
  const customThemes = useCustomThemes();
  const [isImportThemeOpen, setIsImportThemeOpen] = useState(false);
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const environmentStageLabel = useEnvironmentStageLabel();
  const environmentStageVariant = resolveSidebarStageBackdropVariant(environmentStageLabel);
  const environmentIdentificationOptionList =
    environmentIdentificationOptions(environmentStageVariant);
  const environmentIdentificationLabel = m(
    environmentIdentificationOptionList.find(
      ([value]) => value === settings.environmentIdentificationMode,
    )?.[1] ?? ENVIRONMENT_IDENTIFICATION_LABELS[settings.environmentIdentificationMode],
  );
  const effectiveEnvironmentIdentificationMode = useEnvironmentIdentificationMode();
  const themeHidesEnvironmentArtwork =
    effectiveEnvironmentIdentificationMode === "pill" &&
    resolveSidebarStageBackdropVariant(
      environmentStageLabel,
      settings.environmentIdentificationMode,
    ) !== null;
  const environmentIdentificationDescription = themeHidesEnvironmentArtwork
    ? environmentStageVariant
      ? gt`Only built-in themes show artwork, so this theme shows the version pill.`
      : gt`Only built-in themes show artwork.`
    : environmentStageVariant
      ? gt`Choose how Dev and Nightly environments are identified.`
      : gt`Show Dev or Nightly artwork in the sidebar header.`;
  const glassOpacityRatio =
    (settings.glassOpacity - MIN_GLASS_OPACITY) / (MAX_GLASS_OPACITY - MIN_GLASS_OPACITY);
  const glassOpacitySliderStyle = sliderStyle(glassOpacityRatio);
  const appearanceContrastRatio =
    (settings.appearanceContrast - MIN_APPEARANCE_CONTRAST) /
    (MAX_APPEARANCE_CONTRAST - MIN_APPEARANCE_CONTRAST);
  const appearanceContrastSliderStyle = sliderStyle(appearanceContrastRatio);
  const panelAnimationDurationRatio =
    (settings.panelGlideMs - MIN_PANEL_ANIMATION_DURATION_MS) /
    (MAX_PANEL_ANIMATION_DURATION_MS - MIN_PANEL_ANIMATION_DURATION_MS);
  const panelAnimationDurationSliderStyle = sliderStyle(panelAnimationDurationRatio);

  return (
    <SettingsPageContainer>
      {/* A page around the app has themes of its own, and the app wears them. */}
      {embedHost() === undefined ? (
        <SettingsSection id="appearance" title={gt`Colors & themes`} variant="plain" hideTitle>
          <div id={searchableSetting("theme").id}>
            <ThemeLibrary
              appearanceMode={appearanceMode}
              customThemes={customThemes}
              initialAppearance={resolvedTheme}
              refreshTheme={refreshTheme}
              isImportOpen={isImportThemeOpen}
              setAppearanceMode={setAppearanceMode}
              setTheme={setTheme}
              setThemeHalf={setThemeHalf}
              theme={theme}
              themeHalves={themeHalves}
              onImportOpenChange={setIsImportThemeOpen}
            />
          </div>
          <AppearanceCustomizationManager />
        </SettingsSection>
      ) : null}

      <SettingsSection id="appearance-interface" title={gt`Interface`}>
        <SettingsRow
          {...searchableSetting("setting-appearance-contrast")}
          description={gt`Adjust the contrast of colors and borders across the interface.`}
          resetAction={
            settings.appearanceContrast !== DEFAULT_UNIFIED_SETTINGS.appearanceContrast ? (
              <SettingResetButton
                ariaLabel={gt`Reset contrast to default`}
                onClick={() =>
                  updateSettings({
                    appearanceContrast: DEFAULT_UNIFIED_SETTINGS.appearanceContrast,
                  })
                }
              />
            ) : null
          }
          control={
            <div className="flex w-full items-center gap-3 sm:w-52">
              <output
                className="min-w-12 rounded-md bg-muted px-2 py-1 text-center font-mono text-xs font-medium tabular-nums text-foreground"
                htmlFor="appearance-contrast"
              >
                {settings.appearanceContrast}%
              </output>
              <input
                aria-label={gt`Contrast`}
                className="settings-slider min-w-0 flex-1"
                id="appearance-contrast"
                data-t3-part="slider"
                max={MAX_APPEARANCE_CONTRAST}
                min={MIN_APPEARANCE_CONTRAST}
                onChange={(event) => {
                  const appearanceContrast = Number(event.currentTarget.value);
                  if (
                    Number.isInteger(appearanceContrast) &&
                    appearanceContrast >= MIN_APPEARANCE_CONTRAST &&
                    appearanceContrast <= MAX_APPEARANCE_CONTRAST
                  ) {
                    updateSettings({ appearanceContrast });
                  }
                }}
                step={5}
                style={appearanceContrastSliderStyle}
                type="range"
                value={settings.appearanceContrast}
              />
            </div>
          }
        />
        <SettingsRow
          {...searchableSetting("setting-glass-opacity")}
          description={gt`Higher values make menus, dialogs, and the composer more solid.`}
          resetAction={
            settings.glassOpacity !== DEFAULT_UNIFIED_SETTINGS.glassOpacity ? (
              <SettingResetButton
                ariaLabel={gt`Reset glass opacity to default`}
                onClick={() =>
                  updateSettings({ glassOpacity: DEFAULT_UNIFIED_SETTINGS.glassOpacity })
                }
              />
            ) : null
          }
          control={
            <div className="flex w-full items-center gap-3 sm:w-52">
              <output
                className="min-w-12 rounded-md bg-muted px-2 py-1 text-center font-mono text-xs font-medium tabular-nums text-foreground"
                htmlFor="glass-opacity"
              >
                {settings.glassOpacity}%
              </output>
              <input
                aria-label={gt`Glass opacity`}
                className="settings-slider min-w-0 flex-1"
                id="glass-opacity"
                data-t3-part="slider"
                max={MAX_GLASS_OPACITY}
                min={MIN_GLASS_OPACITY}
                onChange={(event) => {
                  const glassOpacity = Number(event.currentTarget.value);
                  if (
                    Number.isInteger(glassOpacity) &&
                    glassOpacity >= MIN_GLASS_OPACITY &&
                    glassOpacity <= MAX_GLASS_OPACITY
                  ) {
                    updateSettings({ glassOpacity });
                  }
                }}
                step={5}
                style={glassOpacitySliderStyle}
                type="range"
                value={settings.glassOpacity}
              />
            </div>
          }
        />
        <SettingsRow
          {...searchableSetting("environment-identification")}
          description={environmentIdentificationDescription}
          resetAction={
            settings.environmentIdentificationMode !== DEFAULT_ENVIRONMENT_IDENTIFICATION_MODE ? (
              <SettingResetButton
                ariaLabel={gt`Reset environment identification to default`}
                onClick={() =>
                  updateSettings({
                    environmentIdentificationMode: DEFAULT_ENVIRONMENT_IDENTIFICATION_MODE,
                  })
                }
              />
            ) : null
          }
          control={
            <Select
              value={settings.environmentIdentificationMode}
              onValueChange={(value) => {
                const option = environmentIdentificationOptionList.find(
                  ([optionValue]) => optionValue === value,
                );
                if (option) updateSettings({ environmentIdentificationMode: option[0] });
              }}
            >
              <SelectTrigger
                size="sm"
                className="w-full sm:w-40"
                aria-label={gt`Environment identification`}
              >
                <SelectValue>{environmentIdentificationLabel}</SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                {environmentIdentificationOptionList.map(([value, label]) => (
                  <SelectItem hideIndicator key={value} value={value}>
                    {m(label)}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          }
        />
        <SettingsRow
          {...searchableSetting("code-theme")}
          description={gt`Choose syntax and editor colors for files, diffs, and code blocks without changing the app theme.`}
          resetAction={
            settings.codeTheme !== DEFAULT_UNIFIED_SETTINGS.codeTheme ? (
              <SettingResetButton
                ariaLabel={gt`Reset code theme to default`}
                onClick={() => updateSettings({ codeTheme: DEFAULT_UNIFIED_SETTINGS.codeTheme })}
              />
            ) : null
          }
          control={
            <Select
              value={settings.codeTheme}
              onValueChange={(value) => {
                if (value === "app" || value === "vscode-default-high-contrast") {
                  updateSettings({ codeTheme: value });
                }
              }}
            >
              <SelectTrigger size="sm" className="w-full sm:w-auto" aria-label={gt`Code theme`}>
                <SelectValue>
                  {settings.codeTheme === "app"
                    ? gt`Follow app theme`
                    : gt`VS Code Default High Contrast`}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                <SelectItem value="app">{gt`Follow app theme`}</SelectItem>
                <SelectItem value="vscode-default-high-contrast">
                  {gt`VS Code Default High Contrast`}
                </SelectItem>
              </SelectPopup>
            </Select>
          }
        />
        <DiffColorsSettingsRow />
        <SettingsRow
          {...searchableSetting("composer-context")}
          description={gt`Keep branch and worktree controls below the composer after a thread starts.`}
          resetAction={
            settings.persistComposerContextStrip !==
            DEFAULT_UNIFIED_SETTINGS.persistComposerContextStrip ? (
              <SettingResetButton
                ariaLabel={gt`Reset composer context to default`}
                onClick={() =>
                  updateSettings({
                    persistComposerContextStrip:
                      DEFAULT_UNIFIED_SETTINGS.persistComposerContextStrip,
                  })
                }
              />
            ) : null
          }
          control={
            <Switch
              checked={settings.persistComposerContextStrip}
              onCheckedChange={(checked) =>
                updateSettings({ persistComposerContextStrip: Boolean(checked) })
              }
              aria-label={gt`Keep composer context visible in active threads`}
            />
          }
        />
        <SettingsRow
          {...searchableSetting("chat-width")}
          description={gt`Set how wide messages and the composer can grow on large screens.`}
          resetAction={
            settings.chatWidth !== DEFAULT_UNIFIED_SETTINGS.chatWidth ? (
              <SettingResetButton
                ariaLabel={gt`Reset chat width to default`}
                onClick={() => updateSettings({ chatWidth: DEFAULT_UNIFIED_SETTINGS.chatWidth })}
              />
            ) : null
          }
          control={
            <div className="w-full sm:w-40">
              <Select
                value={settings.chatWidth}
                onValueChange={(value) => {
                  if (value === "comfortable" || value === "wide" || value === "full")
                    updateSettings({ chatWidth: value });
                }}
              >
                <SelectTrigger size="sm" className="w-full min-w-0" aria-label={gt`Chat width`}>
                  <SelectValue>{m(CHAT_WIDTH_LABELS[settings.chatWidth])}</SelectValue>
                </SelectTrigger>
                <SelectPopup align="end" alignItemWithTrigger={false}>
                  <SelectItem value="comfortable">{gt`Comfortable (default)`}</SelectItem>
                  <SelectItem value="wide">{m(CHAT_WIDTH_LABELS.wide)}</SelectItem>
                  <SelectItem value="full">{m(CHAT_WIDTH_LABELS.full)}</SelectItem>
                </SelectPopup>
              </Select>
            </div>
          }
        />
        <SidebarRowLayoutRow />
        <SettingsRow
          {...searchableSetting("transcript-style")}
          description={m(TRANSCRIPT_STYLE_OPTIONS[settings.transcriptStyle].description)}
          resetAction={
            settings.transcriptStyle !== DEFAULT_UNIFIED_SETTINGS.transcriptStyle ? (
              <SettingResetButton
                ariaLabel={gt`Reset transcript style to default`}
                onClick={() =>
                  updateSettings({ transcriptStyle: DEFAULT_UNIFIED_SETTINGS.transcriptStyle })
                }
              />
            ) : null
          }
        >
          <Suspense fallback={<div className="h-120" />}>
            <TranscriptStylePicker
              value={settings.transcriptStyle}
              onChange={(transcriptStyle) => updateSettings({ transcriptStyle })}
            />
          </Suspense>
        </SettingsRow>
        {embedHost() === undefined ? <WidgetThemeGallery /> : null}
        <SettingsRow
          {...searchableSetting("live-steps-kept-open")}
          description={gt`Minimal+ keeps this many of a running turn's latest edits, commands and subagents open; older ones fold as work continues, and all fold when the turn ends.`}
          resetAction={
            settings.liveStepsKeptOpen !== DEFAULT_UNIFIED_SETTINGS.liveStepsKeptOpen ? (
              <SettingResetButton
                ariaLabel={gt`Reset live steps kept open to default`}
                onClick={() =>
                  updateSettings({
                    liveStepsKeptOpen: DEFAULT_UNIFIED_SETTINGS.liveStepsKeptOpen,
                  })
                }
              />
            ) : null
          }
          control={
            <div className="w-full sm:w-40">
              <Select
                value={String(settings.liveStepsKeptOpen)}
                disabled={settings.transcriptStyle !== "minimal-plus"}
                onValueChange={(value) => {
                  const liveStepsKeptOpen = Number(value);
                  if (
                    Number.isInteger(liveStepsKeptOpen) &&
                    liveStepsKeptOpen >= MIN_LIVE_STEPS_KEPT_OPEN &&
                    liveStepsKeptOpen <= MAX_LIVE_STEPS_KEPT_OPEN
                  ) {
                    updateSettings({ liveStepsKeptOpen });
                  }
                }}
              >
                <SelectTrigger
                  size="sm"
                  className="w-full min-w-0"
                  aria-label={gt`Steps kept open`}
                >
                  <SelectValue>
                    {settings.liveStepsKeptOpen === 0
                      ? gt`Running only`
                      : gt`Latest ${{ count: settings.liveStepsKeptOpen }}`}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup align="end" alignItemWithTrigger={false}>
                  {Array.from(
                    { length: MAX_LIVE_STEPS_KEPT_OPEN - MIN_LIVE_STEPS_KEPT_OPEN + 1 },
                    (_, index) => MIN_LIVE_STEPS_KEPT_OPEN + index,
                  ).map((count) => (
                    <SelectItem key={count} value={String(count)}>
                      {count === 0
                        ? gt`Running only`
                        : count === DEFAULT_UNIFIED_SETTINGS.liveStepsKeptOpen
                          ? gt`Latest ${{ count }} (default)`
                          : gt`Latest ${{ count }}`}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>
          }
        />
        <SettingsRow
          id={searchableSetting("shimmer-frame-rate").id}
          title={
            <span className="inline-flex items-center gap-1.5">
              {searchableSetting("shimmer-frame-rate").title}
              <Tooltip>
                <TooltipTrigger
                  delay={200}
                  render={
                    <Button
                      size="icon-micro"
                      variant="ghost-muted"
                      aria-label={gt`Why shimmer has a frame rate`}
                    >
                      <InfoIcon className="size-3.5" />
                    </Button>
                  }
                />
                <TooltipPopup side="top">
                  <T>
                    Each shimmer frame is a GPU redraw, and a busy view can have several labels
                    shimmering at once. A lower rate uses less GPU and CPU; a higher one looks
                    smoother. Only labels on screen in a visible window shimmer.
                  </T>
                </TooltipPopup>
              </Tooltip>
            </span>
          }
          description={gt`How many times a second live labels redraw their shimmer.`}
          resetAction={
            settings.shimmerFrameRate !== DEFAULT_UNIFIED_SETTINGS.shimmerFrameRate ? (
              <SettingResetButton
                ariaLabel={gt`Reset shimmer frame rate to default`}
                onClick={() =>
                  updateSettings({
                    shimmerFrameRate: DEFAULT_UNIFIED_SETTINGS.shimmerFrameRate,
                  })
                }
              />
            ) : null
          }
          control={
            <div className="w-full sm:w-40">
              <Select
                value={String(settings.shimmerFrameRate)}
                onValueChange={(value) => {
                  const shimmerFrameRate = SHIMMER_FRAME_RATES.find(
                    (rate) => String(rate) === value,
                  );
                  if (shimmerFrameRate !== undefined) updateSettings({ shimmerFrameRate });
                }}
              >
                <SelectTrigger
                  size="sm"
                  className="w-full min-w-0"
                  aria-label={gt`Shimmer frame rate`}
                >
                  <SelectValue>{gt`${settings.shimmerFrameRate} fps`}</SelectValue>
                </SelectTrigger>
                <SelectPopup align="end" alignItemWithTrigger={false}>
                  {SHIMMER_FRAME_RATES.map((rate) => (
                    <SelectItem key={rate} value={String(rate)}>
                      {rate === DEFAULT_UNIFIED_SETTINGS.shimmerFrameRate
                        ? gt`${rate} fps (default)`
                        : gt`${rate} fps`}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>
          }
        />
        <SettingsRow
          {...searchableSetting("transcript-loaders")}
          description={gt`Every working indicator the transcript uses, running live.`}
        >
          <LoaderGallery />
        </SettingsRow>
        <AdvancedSettings
          targetIds={[
            searchableSetting("html-preview-width").id,
            searchableSetting("thread-details-items").id,
            searchableSetting("effort-display").id,
            searchableSetting("math-rendering").id,
          ]}
        >
          <SettingsRow
            {...searchableSetting("html-preview-width")}
            description={gt`Let HTML previews in a chat grow wider than its messages, which stay centered.`}
            resetAction={
              settings.htmlPreviewWidth !== DEFAULT_UNIFIED_SETTINGS.htmlPreviewWidth ? (
                <SettingResetButton
                  ariaLabel={gt`Reset HTML preview width to default`}
                  onClick={() =>
                    updateSettings({ htmlPreviewWidth: DEFAULT_UNIFIED_SETTINGS.htmlPreviewWidth })
                  }
                />
              ) : null
            }
            control={
              <div className="w-full sm:w-40">
                <Select
                  value={settings.htmlPreviewWidth}
                  onValueChange={(value) => {
                    if (value === "chat" || value === "wide" || value === "full")
                      updateSettings({ htmlPreviewWidth: value });
                  }}
                >
                  <SelectTrigger
                    size="sm"
                    className="w-full min-w-0"
                    aria-label={gt`HTML preview width`}
                  >
                    <SelectValue>
                      {m(HTML_PREVIEW_WIDTH_LABELS[settings.htmlPreviewWidth])}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup align="end" alignItemWithTrigger={false}>
                    <SelectItem value="chat">{gt`Match chat (default)`}</SelectItem>
                    <SelectItem value="wide">{m(HTML_PREVIEW_WIDTH_LABELS.wide)}</SelectItem>
                    <SelectItem value="full">{m(HTML_PREVIEW_WIDTH_LABELS.full)}</SelectItem>
                  </SelectPopup>
                </Select>
              </div>
            }
          />
          <ThreadDetailsItemsRow />
          <SettingsRow
            {...searchableSetting("effort-display")}
            description={gt`Show reasoning effort in the composer as its name, such as High, or as bars.`}
            resetAction={
              settings.effortDisplay !== DEFAULT_UNIFIED_SETTINGS.effortDisplay ? (
                <SettingResetButton
                  ariaLabel={gt`Reset effort display to default`}
                  onClick={() =>
                    updateSettings({ effortDisplay: DEFAULT_UNIFIED_SETTINGS.effortDisplay })
                  }
                />
              ) : null
            }
            control={
              <div className="w-full sm:w-40">
                <Select
                  value={settings.effortDisplay}
                  onValueChange={(value) => {
                    if (value === "bars" || value === "label")
                      updateSettings({ effortDisplay: value });
                  }}
                >
                  <SelectTrigger
                    size="sm"
                    className="w-full min-w-0"
                    aria-label={gt`Effort display`}
                  >
                    <SelectValue>{m(EFFORT_DISPLAY_LABELS[settings.effortDisplay])}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup align="end" alignItemWithTrigger={false}>
                    <SelectItem value="label">{gt`Word (default)`}</SelectItem>
                    <SelectItem value="bars">{m(EFFORT_DISPLAY_LABELS.bars)}</SelectItem>
                  </SelectPopup>
                </Select>
              </div>
            }
          />
          <SettingsRow
            {...searchableSetting("math-rendering")}
            description={gt`Typeset LaTeX math, such as $x^2$ or \\[x^2\\], in messages and Markdown previews. The composer keeps TeX source editable.`}
            resetAction={
              settings.mathRenderingEnabled !== DEFAULT_UNIFIED_SETTINGS.mathRenderingEnabled ? (
                <SettingResetButton
                  ariaLabel={gt`Reset math rendering to default`}
                  onClick={() =>
                    updateSettings({
                      mathRenderingEnabled: DEFAULT_UNIFIED_SETTINGS.mathRenderingEnabled,
                    })
                  }
                />
              ) : null
            }
            control={
              <Switch
                checked={settings.mathRenderingEnabled}
                onCheckedChange={(checked) =>
                  updateSettings({ mathRenderingEnabled: Boolean(checked) })
                }
                aria-label={gt`Render math`}
              />
            }
          />
        </AdvancedSettings>
      </SettingsSection>

      <SettingsSection id="motion" title={gt`Motion`}>
        <PageTransitionsRow />
        <SettingsRow
          {...searchableSetting("panel-animations")}
          description={gt`Set how fast panels open and close.`}
          control={
            <div className="grid w-full grid-cols-[5rem_minmax(0,1fr)] items-center gap-3 sm:w-auto sm:grid-cols-[7rem_13rem] sm:gap-4">
              <PanelAnimationsPreview durationMs={settings.panelGlideMs} />
              <div className="flex w-full items-center gap-3">
                <output
                  className="min-w-16 rounded-md bg-muted px-2 py-1 text-center font-mono text-xs font-medium tabular-nums text-foreground"
                  htmlFor="panel-animation-duration"
                >
                  {settings.panelGlideMs} ms
                </output>
                <input
                  aria-label={gt`Panel animation duration`}
                  className="settings-slider min-w-0 flex-1"
                  id="panel-animation-duration"
                  max={MAX_PANEL_ANIMATION_DURATION_MS}
                  min={MIN_PANEL_ANIMATION_DURATION_MS}
                  onChange={(event) => {
                    const panelAnimationDurationMs = Number(event.currentTarget.value);
                    if (
                      Number.isInteger(panelAnimationDurationMs) &&
                      panelAnimationDurationMs >= MIN_PANEL_ANIMATION_DURATION_MS &&
                      panelAnimationDurationMs <= MAX_PANEL_ANIMATION_DURATION_MS
                    ) {
                      updateSettings({ panelGlideMs: panelAnimationDurationMs });
                    }
                  }}
                  step={25}
                  style={panelAnimationDurationSliderStyle}
                  type="range"
                  value={settings.panelGlideMs}
                />
              </div>
            </div>
          }
          resetAction={
            settings.panelGlideMs !== DEFAULT_UNIFIED_SETTINGS.panelGlideMs ? (
              <SettingResetButton
                ariaLabel={gt`Reset panel animations to default`}
                onClick={() =>
                  updateSettings({
                    panelGlideMs: DEFAULT_UNIFIED_SETTINGS.panelGlideMs,
                  })
                }
              />
            ) : null
          }
        />
      </SettingsSection>

      <TypographySection />
    </SettingsPageContainer>
  );
}

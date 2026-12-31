import { Toolbar } from "@base-ui/react/toolbar";
import { type ProviderInstanceId } from "@t3tools/contracts";
import {
  Fragment,
  memo,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { msg, T, useMessages } from "gt-react";
import { HistoryIcon, PlusIcon, StarIcon, TagsIcon } from "lucide-react";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { cn } from "~/lib/utils";
import type { MessageResolver } from "../../i18n/messages";
import {
  isProviderInstancePickerReady,
  shouldShowInstanceBadge,
  type ProviderInstanceEntry,
} from "../../providerInstances";

function describeUnavailableInstance(
  entry: ProviderInstanceEntry,
  resolve: MessageResolver,
): string {
  const label = entry.displayName;
  // An unavailable instance (a driver this build lacks or the policy leaves out) says why instead.
  if ((!entry.enabled && entry.isAvailable) || entry.status === "disabled") {
    return resolve(msg`${{ label }}: Disabled in settings.`);
  }
  if (entry.status === "ready" && entry.isAvailable) {
    return label;
  }
  const message = entry.snapshot.message?.trim();
  if (message) {
    return resolve(
      entry.status === "error"
        ? msg`${{ label }}: Unavailable. ${{ message }}`
        : entry.status === "warning"
          ? msg`${{ label }}: Limited. ${{ message }}`
          : msg`${{ label }}: Not ready. ${{ message }}`,
    );
  }
  return resolve(
    entry.status === "error"
      ? msg`${{ label }}: Unavailable.`
      : entry.status === "warning"
        ? msg`${{ label }}: Limited.`
        : msg`${{ label }}: Not ready.`,
  );
}

const PICKER_TOOLTIP_SIDE = "left" as const;
const PICKER_TOOLTIP_SIDE_OFFSET = 8;
const RAIL_BUTTON_CLASS_NAME =
  "relative isolate flex w-full cursor-pointer aspect-square items-center justify-center rounded-md transition-colors hover:bg-foreground/10 focus-visible:bg-foreground/10 focus-visible:outline-none";

const ModelPickerSidebarItem = memo(function ModelPickerSidebarItem(props: {
  entry: ProviderInstanceEntry;
  instanceEntries: ReadonlyArray<ProviderInstanceEntry>;
  selected: boolean;
  hovered: boolean;
  disabledInstanceIds: ReadonlySet<ProviderInstanceId> | undefined;
  selectableUnavailableInstanceIds: ReadonlySet<ProviderInstanceId> | undefined;
  getDisabledInstanceTooltip: ((entry: ProviderInstanceEntry) => string) | undefined;
  messageResolver: MessageResolver;
  onSelectInstance: (instanceId: ModelPickerRailSelection) => void;
  setHoveredInstanceId: Dispatch<SetStateAction<ProviderInstanceId | null>>;
}) {
  const isUnavailable = !isProviderInstancePickerReady(props.entry);
  const isContextDisabled = props.disabledInstanceIds?.has(props.entry.instanceId) ?? false;
  const unavailableSelectionIsReachable =
    props.selectableUnavailableInstanceIds?.has(props.entry.instanceId) ?? false;
  const isDisabled = (isUnavailable && !unavailableSelectionIsReachable) || isContextDisabled;
  const showInstanceBadge = shouldShowInstanceBadge(props.entry, props.instanceEntries);
  const tooltip = isUnavailable
    ? describeUnavailableInstance(props.entry, props.messageResolver)
    : isContextDisabled
      ? (props.getDisabledInstanceTooltip?.(props.entry) ?? props.entry.displayName)
      : props.entry.displayName;

  const button = (
    <Toolbar.Button
      className={cn(
        RAIL_BUTTON_CLASS_NAME,
        isDisabled && "opacity-50 cursor-not-allowed hover:bg-transparent",
      )}
      data-provider-accent-color={props.entry.accentColor}
      onClick={() => !isDisabled && props.onSelectInstance(props.entry.instanceId)}
      onMouseEnter={() => props.setHoveredInstanceId(props.entry.instanceId)}
      onMouseLeave={() =>
        props.setHoveredInstanceId((current) =>
          current === props.entry.instanceId ? null : current,
        )
      }
      onFocus={() => props.setHoveredInstanceId(props.entry.instanceId)}
      onBlur={() =>
        props.setHoveredInstanceId((current) =>
          current === props.entry.instanceId ? null : current,
        )
      }
      disabled={isDisabled}
      focusableWhenDisabled={!isDisabled}
      aria-pressed={props.selected}
      type="button"
      aria-label={isUnavailable || isContextDisabled ? tooltip : props.entry.displayName}
    >
      <ProviderInstanceIcon
        driverKind={props.entry.driverKind}
        displayName={props.entry.displayName}
        accentColor={props.entry.accentColor}
        acpRegistryAgentId={props.entry.acpRegistryAgentId}
        acpRegistryIconUrl={props.entry.acpRegistryIconUrl}
        showBadge={showInstanceBadge}
        className="size-6 z-30"
        iconClassName="size-5"
        indicatorBackground={
          props.hovered && !isDisabled
            ? "var(--muted)"
            : props.selected
              ? "var(--background)"
              : "color-mix(in oklab, var(--muted) 30%, transparent)"
        }
        {...(props.entry.accentColor ? { badgeClassName: "h-3 min-w-3 px-0.5 text-5xs" } : {})}
      />
    </Toolbar.Button>
  );

  const trigger = isDisabled ? <span className="relative block w-full">{button}</span> : button;

  return (
    <div className="relative w-full" data-model-picker-provider={props.entry.instanceId}>
      <Tooltip>
        <TooltipTrigger render={trigger} />
        <TooltipPopup
          side={PICKER_TOOLTIP_SIDE}
          sideOffset={PICKER_TOOLTIP_SIDE_OFFSET}
          align="center"
        >
          {tooltip}
        </TooltipPopup>
      </Tooltip>
    </div>
  );
});

function ModelPickerRailViewButton(props: {
  readonly railKey: string;
  readonly label: string;
  readonly icon: ReactNode;
  readonly pressed: boolean;
  readonly onSelect: () => void;
}) {
  return (
    <div className="relative w-full" data-model-picker-provider={props.railKey}>
      <Tooltip>
        <TooltipTrigger
          render={
            <Toolbar.Button
              className={RAIL_BUTTON_CLASS_NAME}
              onClick={props.onSelect}
              type="button"
              aria-label={props.label}
              aria-pressed={props.pressed}
            >
              {props.icon}
            </Toolbar.Button>
          }
        />
        <TooltipPopup
          side={PICKER_TOOLTIP_SIDE}
          sideOffset={PICKER_TOOLTIP_SIDE_OFFSET}
          align="center"
        >
          {props.label}
        </TooltipPopup>
      </Tooltip>
    </div>
  );
}

export type ModelPickerRailSelection = ProviderInstanceId | "favorites" | "recent";

export const ModelPickerSidebar = memo(function ModelPickerSidebar(props: {
  selectedInstanceId: ModelPickerRailSelection;
  onSelectInstance: (instanceId: ModelPickerRailSelection) => void;
  onFocusSearch: () => void;
  instanceEntries: ReadonlyArray<ProviderInstanceEntry>;
  showFavorites?: boolean;
  showRecent?: boolean;
  rolesInstanceIds?: ReadonlyArray<ProviderInstanceId>;
  selectedRolesInstanceId?: ProviderInstanceId | null;
  onSelectRoles?: (instanceId: ProviderInstanceId) => void;
  disabledInstanceIds?: ReadonlySet<ProviderInstanceId>;
  selectableUnavailableInstanceIds?: ReadonlySet<ProviderInstanceId>;
  getDisabledInstanceTooltip?: (entry: ProviderInstanceEntry) => string;
  onAddProvider?: () => void;
}) {
  const m = useMessages();
  const showFavorites = props.showFavorites ?? true;
  const showRecent = props.showRecent ?? false;
  const [hoveredInstanceId, setHoveredInstanceId] = useState<ProviderInstanceId | null>(null);
  const sidebarContentRef = useRef<HTMLDivElement>(null);
  const selectedRailKey =
    props.selectedRolesInstanceId != null
      ? `roles:${props.selectedRolesInstanceId}`
      : props.selectedInstanceId;
  const [selectedIndicatorTop, setSelectedIndicatorTop] = useState<number | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the selected rail item's DOM offset to position the selection indicator
  useLayoutEffect(() => {
    const content = sidebarContentRef.current;
    if (!content) {
      return;
    }
    const selectedItem = Array.from(
      content.querySelectorAll<HTMLElement>("[data-model-picker-provider]"),
    ).find((item) => item.dataset.modelPickerProvider === selectedRailKey);
    if (!selectedItem) {
      setSelectedIndicatorTop(null);
      return;
    }
    setSelectedIndicatorTop(selectedItem.offsetTop + selectedItem.offsetHeight / 2 - 10);
  }, [selectedRailKey]);

  return (
    <Toolbar.Root
      className="flex w-11 shrink-0 flex-col overflow-hidden bg-muted/30"
      data-model-picker-sidebar="true"
      aria-label={m(msg("Providers"))}
      orientation="vertical"
      onKeyDown={(event) => {
        if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        if (event.key === "ArrowRight") {
          event.preventDefault();
          props.onFocusSearch();
        }
      }}
    >
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        <div ref={sidebarContentRef} className="relative flex min-h-full flex-col gap-1 p-1">
          {selectedIndicatorTop !== null ? (
            <div
              data-model-picker-selected-indicator="true"
              className="pointer-events-none absolute top-0 right-1 z-10 h-5 w-0.75 rounded-full bg-primary transition-[translate] duration-(--motion-move) ease-move forced-colors:bg-[Highlight] motion-reduce:transition-none"
              style={{ translate: `0 ${selectedIndicatorTop}px` }}
            />
          ) : null}
          {showRecent ? (
            <ModelPickerRailViewButton
              railKey="recent"
              label={m(msg("Recent"))}
              icon={<HistoryIcon className="size-5 shrink-0" aria-hidden />}
              pressed={selectedRailKey === "recent"}
              onSelect={() => props.onSelectInstance("recent")}
            />
          ) : null}
          {showFavorites ? (
            <ModelPickerRailViewButton
              railKey="favorites"
              label={m(msg("Favorites"))}
              icon={<StarIcon className="size-5 fill-current shrink-0" aria-hidden />}
              pressed={selectedRailKey === "favorites"}
              onSelect={() => props.onSelectInstance("favorites")}
            />
          ) : null}
          {showFavorites || showRecent ? (
            <div className="border-b border-border/70" aria-hidden="true" />
          ) : null}
          {props.instanceEntries.map((entry) => (
            <Fragment key={entry.instanceId}>
              <ModelPickerSidebarItem
                entry={entry}
                instanceEntries={props.instanceEntries}
                selected={props.selectedInstanceId === entry.instanceId}
                hovered={hoveredInstanceId === entry.instanceId}
                disabledInstanceIds={props.disabledInstanceIds}
                selectableUnavailableInstanceIds={props.selectableUnavailableInstanceIds}
                getDisabledInstanceTooltip={props.getDisabledInstanceTooltip}
                messageResolver={m}
                onSelectInstance={props.onSelectInstance}
                setHoveredInstanceId={setHoveredInstanceId}
              />
              {props.onSelectRoles && props.rolesInstanceIds?.includes(entry.instanceId) ? (
                <ModelPickerRailViewButton
                  railKey={`roles:${entry.instanceId}`}
                  label={m(msg`${{ displayName: entry.displayName }} roles`)}
                  icon={<TagsIcon className="size-4 shrink-0" aria-hidden />}
                  pressed={selectedRailKey === `roles:${entry.instanceId}`}
                  onSelect={() => props.onSelectRoles?.(entry.instanceId)}
                />
              ) : null}
            </Fragment>
          ))}
        </div>
      </div>
      {props.onAddProvider ? (
        <div className="shrink-0 p-1 pt-0">
          <Tooltip>
            <TooltipTrigger
              render={
                <Toolbar.Button
                  className={cn(
                    RAIL_BUTTON_CLASS_NAME,
                    "text-muted-foreground hover:text-foreground focus-visible:text-foreground",
                  )}
                  onClick={props.onAddProvider}
                  type="button"
                  aria-label={m(msg("Add provider"))}
                >
                  <PlusIcon className="size-5 shrink-0" aria-hidden />
                </Toolbar.Button>
              }
            />
            <TooltipPopup
              side={PICKER_TOOLTIP_SIDE}
              sideOffset={PICKER_TOOLTIP_SIDE_OFFSET}
              align="center"
            >
              <T>Add provider</T>
            </TooltipPopup>
          </Tooltip>
        </div>
      ) : null}
    </Toolbar.Root>
  );
});

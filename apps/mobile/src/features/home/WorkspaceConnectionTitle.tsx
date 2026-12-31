import { createContext, use, useEffect, useState, type ReactNode } from "react";
import { Animated, Platform, Pressable, View } from "react-native";
import { useAtomValue } from "@effect/atom-react";
import { useGT, useMessages } from "gt-react-native";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { MotionSwap } from "../../components/ui/Motion";
import { useAndroidControlSizing } from "../../components/ui/useAndroidControlSizing";
import { cn } from "../../lib/cn";
import { useDeadlinePassed } from "../../lib/clock";
import { syncingThreadsEnvironmentIdsAtom } from "../../state/threads";
import { useWorkspaceState } from "../../state/workspace";
import {
  workspaceConnectionStatusPresentation,
  type WorkspaceConnectionStatusPresentation,
} from "./workspace-connection-status";

const STATUS_SHOW_DELAY_MS = 800;
const FADE_IN_MS = 250;
/** A connection comes up a moment before its threads start to sync. The title waits that out. */
const STATUS_GAP_MS = 300;

type ConnectionStatus = WorkspaceConnectionStatusPresentation & {
  /** Only while the status first appears. A header that shows it later shows it at once. */
  readonly fadeIn: boolean;
};

interface StatusRun {
  readonly since: number;
  readonly last: WorkspaceConnectionStatusPresentation;
  readonly syncs: boolean;
  readonly endedAt: number | null;
}

const ConnectionStatusContext = createContext<ConnectionStatus | null>(null);

/**
 * The delay hides brief reconnects, so it is the workspace's, not each header's: every header
 * shows the status from the same moment. Headers read it from context instead of subscribing
 * themselves, because a hidden Android tab drops its subscriptions and showed a stale status for
 * a moment when it came back, while context still reaches it.
 */
export function WorkspaceConnectionStatusProvider(props: { readonly children: ReactNode }) {
  const { state } = useWorkspaceState();
  const m = useMessages();
  // The syncing set is already delayed, so it shows without the delay below.
  const syncingRows = useAtomValue(syncingThreadsEnvironmentIdsAtom).size > 0;
  const presentation = workspaceConnectionStatusPresentation(state, m, syncingRows);
  const syncs =
    state.networkStatus !== "offline" &&
    state.hasReadyEnvironment &&
    state.hasSyncingConnectedEnvironment &&
    state.hasLoadedShellSnapshot;
  // When the current status run began, and when it ended; a longer gap restarts the delay.
  const [run, setRun] = useState<StatusRun | null>(() =>
    presentation === null ? null : { since: Date.now(), last: presentation, syncs, endedAt: null },
  );
  const gapOver = useDeadlinePassed(
    run === null || run.endedAt === null ? null : run.endedAt + STATUS_GAP_MS,
  );
  // oxlint-disable react/purity -- Reads the clock only in the render-phase adjustments that run when the status appears or goes.
  if (presentation === null) {
    if (run?.endedAt === null) setRun({ ...run, endedAt: Date.now() });
    else if (run !== null && gapOver) setRun(null);
  } else if (run === null || run.endedAt !== null || run.last.title !== presentation.title) {
    setRun({ since: run?.since ?? Date.now(), last: presentation, syncs, endedAt: null });
  }
  // oxlint-enable react/purity
  const since = run?.since ?? null;
  const present = presentation ?? run?.last ?? null;
  const fadeStarted = useDeadlinePassed(since === null ? null : since + STATUS_SHOW_DELAY_MS);
  const fadeEnded = useDeadlinePassed(
    since === null ? null : since + STATUS_SHOW_DELAY_MS + FADE_IN_MS,
  );

  const status =
    present === null
      ? null
      : present.syncing
        ? { ...present, fadeIn: false }
        : since === null || !fadeStarted
          ? null
          : {
              ...present,
              // The same words, said before the syncing set has them, look the same as well.
              syncing: presentation === null ? run?.syncs === true : syncs,
              fadeIn: !fadeEnded,
            };
  return <ConnectionStatusContext value={status}>{props.children}</ConnectionStatusContext>;
}

/** Native-driver animation blanks views re-hosted in RNSScreenStackHeaderSubview; use the JS style path. */
function StatusFadeIn(props: {
  readonly children: ReactNode;
  readonly animate: boolean;
  readonly grow?: boolean;
  readonly maxWidth?: number;
}) {
  const { animate } = props;
  const [opacity] = useState(() => new Animated.Value(0));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- runs the Animated opacity fade-in and stops it on cleanup
  useEffect(() => {
    if (!animate) return;
    const animation = Animated.timing(opacity, {
      duration: FADE_IN_MS,
      toValue: 1,
      useNativeDriver: false,
    });
    animation.start();
    return () => animation.stop();
  }, [animate, opacity]);

  return (
    <Animated.View
      style={[
        {
          alignItems: "center",
          flexDirection: "row",
          maxWidth: props.maxWidth,
          // A hidden tab never runs the fade, so its value would still be 0 when the tab returns.
          opacity: animate ? opacity : 1,
        },
        props.grow ? { flex: 1, minWidth: 0 } : null,
      ]}
    >
      {props.children}
    </Animated.View>
  );
}

export function WorkspaceConnectionTitle(props: {
  readonly brand: ReactNode;
  readonly onPress?: () => void;
  readonly grow?: boolean;
  readonly size?: "navbar" | "pageTitle";
  readonly statusOffset?: number;
  readonly maxWidth?: number;
}) {
  const status = use(ConnectionStatusContext);
  const gt = useGT();
  const size = props.size ?? "navbar";
  const { scale } = useAndroidControlSizing();

  const icon = Math.round((size === "pageTitle" ? 17 : 15) * scale);
  const shown =
    status === null ? (
      props.brand
    ) : (
      // Syncing clears by itself, so it is a status, not a button.
      <Pressable
        accessibilityHint={status.syncing ? undefined : gt`Opens environment settings`}
        accessibilityLabel={status.label}
        accessibilityLiveRegion={status.syncing ? "polite" : undefined}
        accessibilityRole={status.syncing ? "text" : "button"}
        disabled={props.onPress === undefined}
        hitSlop={8}
        onPress={status.syncing ? undefined : props.onPress}
        className="flex-row items-center gap-2"
        style={[
          { flexShrink: 1, marginLeft: props.statusOffset ?? 0 },
          Platform.OS === "android" && { gap: 7 * scale },
        ]}
      >
        {status.syncing ? (
          <SymbolView
            name="connection.syncing"
            size={icon}
            tintColorClassName="accent-primary-text"
            type="monochrome"
          />
        ) : status.showsProgress && Platform.OS !== "android" ? (
          <AppActivityIndicator colorClassName="accent-icon-muted" size="small" />
        ) : (
          <SymbolView
            name={status.showsProgress ? "connection.waiting" : "wifi.slash"}
            size={icon}
            tintColorClassName="accent-icon-muted"
            type="monochrome"
          />
        )}
        <Text
          className={cn(
            "font-t3-bold",
            status.syncing ? "text-primary-text" : "text-foreground-muted",
          )}
          numberOfLines={1}
          style={{ flexShrink: 1, fontSize: (size === "pageTitle" ? 20 : 16) * scale }}
        >
          {status.title}
        </Text>
      </Pressable>
    );

  if (Platform.OS === "android")
    return (
      <MotionSwap
        value={status?.title ?? ""}
        pressable
        className="justify-center"
        style={[{ maxWidth: props.maxWidth }, props.grow && { flex: 1, minWidth: 0 }]}
      >
        {() => <View className="flex-row items-center">{shown}</View>}
      </MotionSwap>
    );
  if (status !== null)
    return (
      <StatusFadeIn animate={status.fadeIn} grow={props.grow} maxWidth={props.maxWidth}>
        {shown}
      </StatusFadeIn>
    );
  return props.grow ? (
    <View style={{ alignItems: "center", flex: 1, flexDirection: "row", minWidth: 0 }}>
      {shown}
    </View>
  ) : (
    shown
  );
}

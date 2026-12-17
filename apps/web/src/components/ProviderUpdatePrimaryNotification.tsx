import { useNavigate } from "@tanstack/react-router";
import { useAtomValue } from "@effect/atom-react";
import { DownloadIcon } from "lucide-react";
import { msg, useGT } from "gt-react";
import { useEffect, useRef } from "react";
import {
  AuthProvidersManageScope,
  type ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import { m } from "../i18n/messages";

import { usePrimaryEnvironment } from "../state/environments";
import { primaryServerProvidersAtom, serverEnvironment } from "../state/server";
import { readEnvironmentScope, useEnvironmentScope } from "../state/session";
import { useAtomCommand } from "../state/use-atom-command";
import { useDismissedProviderUpdateNotificationKeys } from "../providerUpdateDismissal";
import { ProviderInstanceIcon } from "./chat/ProviderInstanceIcon";
import {
  canOneClickUpdateProviderCandidate,
  collectProviderUpdateCandidates,
  collectUpdatedProviderSnapshots,
  firstFailedProviderUpdateMessage,
  getProviderUpdateInitialToastView,
  getProviderUpdateProgressToastView,
  getProviderUpdateRejectedToastView,
  providerUpdateNotificationKey,
  shouldShowPrimaryProviderUpdateToast,
  type ProviderUpdateToastView,
} from "./ProviderUpdateLaunchNotification.logic";
import { hiddenToastActionProps, stackedThreadToast } from "./ui/toastHelpers";
import { toastManager } from "./ui/toast";

const seenProviderUpdateNotificationKeys = new Set<string>();
type ProviderUpdateToastId = ReturnType<typeof toastManager.add>;

type ActiveProviderUpdateToast =
  | {
      readonly kind: "prompt";
      readonly key: string;
      readonly toastId: ProviderUpdateToastId;
      readonly canManageProviders: boolean;
    }
  | {
      readonly kind: "update";
      readonly key: string;
      readonly providerInstanceIds: ReadonlySet<ProviderInstanceId>;
      readonly providerCount: number;
    };

function ProviderUpdateToastIcon({ provider }: { readonly provider: ServerProvider }) {
  return (
    <span className="relative inline-flex size-4 shrink-0 items-center justify-center">
      <ProviderInstanceIcon
        driverKind={provider.driver}
        displayName={provider.displayName ?? provider.driver}
        acpRegistryIconUrl={provider.iconUrl}
        iconClassName="size-4"
      />
      <span className="absolute -right-1 -bottom-1 inline-flex size-3 items-center justify-center rounded-full bg-popover">
        <DownloadIcon aria-hidden="true" className="size-2.5 text-success" strokeWidth={2.5} />
      </span>
    </span>
  );
}

function addProviderUpdateToast(input: {
  readonly view: ProviderUpdateToastView;
  readonly openSettings: (toastId?: ProviderUpdateToastId) => void;
}): ProviderUpdateToastId | undefined {
  if (input.view.type === "loading" || input.view.type === "success") {
    return toastManager.add({
      type: input.view.type,
      title: input.view.title,
      description: input.view.description,
      timeout: 0,
      actionProps: hiddenToastActionProps,
      data: {
        hideCopyButton: true,
        ...(input.view.dismissAfterVisibleMs !== undefined
          ? { dismissAfterVisibleMs: input.view.dismissAfterVisibleMs }
          : {}),
      },
    });
  }

  let toastId: ProviderUpdateToastId | undefined;
  toastId = toastManager.add(
    stackedThreadToast({
      type: input.view.type,
      title: input.view.title,
      description: input.view.description,
      timeout: 0,
      actionProps: {
        children: m(msg("Settings")),
        onClick: () => input.openSettings(toastId),
      },
      actionVariant: "outline",
      data: { hideCopyButton: true },
    }),
  );
  return toastId;
}

export function ProviderUpdatePrimaryNotification() {
  const navigate = useNavigate();
  const gt = useGT();
  const providers = useAtomValue(primaryServerProvidersAtom);
  const primaryEnvironment = usePrimaryEnvironment();
  const canManageProviders = useEnvironmentScope(
    primaryEnvironment?.environmentId ?? null,
    AuthProvidersManageScope,
  );
  const updateProvider = useAtomCommand(serverEnvironment.updateProvider, {
    reportFailure: false,
  });
  const activeToastRef = useRef<ActiveProviderUpdateToast | null>(null);
  const { dismissedNotificationKeys, dismissNotificationKey } =
    useDismissedProviderUpdateNotificationKeys();

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- closes the imperative prompt toast when this coordinator unmounts.
  useEffect(() => {
    return () => {
      const activeToast = activeToastRef.current;
      if (activeToast?.kind === "prompt") toastManager.close(activeToast.toastId);
      activeToastRef.current = null;
    };
  }, []);

  const updateProviders = collectProviderUpdateCandidates(providers);
  const notificationKey = providerUpdateNotificationKey(updateProviders);
  const oneClickProviders = updateProviders.filter((provider) =>
    canOneClickUpdateProviderCandidate(provider, providers),
  );

  const openProviderSettings = (toastId?: ProviderUpdateToastId) => {
    const activeToast = activeToastRef.current;
    if (toastId !== undefined) toastManager.close(toastId);
    else if (activeToast?.kind === "prompt") toastManager.close(activeToast.toastId);
    if (
      activeToast &&
      (toastId === undefined || (activeToast.kind === "prompt" && activeToast.toastId === toastId))
    ) {
      activeToastRef.current = null;
    }
    void navigate({ to: "/settings/providers" });
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- updates the imperative provider-update toast from provider command results.
  useEffect(() => {
    const activeToast = activeToastRef.current;
    if (activeToast?.kind !== "update") return;

    const activeProviders = providers.filter((provider) =>
      activeToast.providerInstanceIds.has(provider.instanceId),
    );
    const view = getProviderUpdateProgressToastView({
      providers: activeProviders,
      providerCount: activeToast.providerCount,
    });
    if (!shouldShowPrimaryProviderUpdateToast(view)) return;

    addProviderUpdateToast({ view, openSettings: openProviderSettings });
    activeToastRef.current = null;
  }, [providers, openProviderSettings]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers and updates the imperative provider-update prompt toast.
  useEffect(() => {
    const activeToast = activeToastRef.current;
    if (activeToast?.kind === "prompt" && activeToast.key !== notificationKey) {
      toastManager.close(activeToast.toastId);
      activeToastRef.current = null;
    }

    const updateExistingPrompt =
      activeToast?.kind === "prompt" &&
      activeToast.key === notificationKey &&
      activeToast.canManageProviders !== canManageProviders;
    if (
      !notificationKey ||
      dismissedNotificationKeys.has(notificationKey) ||
      (seenProviderUpdateNotificationKeys.has(notificationKey) && !updateExistingPrompt) ||
      (activeToastRef.current && !updateExistingPrompt)
    ) {
      return;
    }

    seenProviderUpdateNotificationKeys.add(notificationKey);
    const initialView = getProviderUpdateInitialToastView({ updateProviders, oneClickProviders });
    const leadingProvider = updateProviders.length === 1 ? updateProviders[0] : undefined;
    let toastId: ProviderUpdateToastId | undefined;
    let updateStarted = false;
    const openSettings = () => openProviderSettings(toastId);
    const dismissPrompt = () => dismissNotificationKey(notificationKey);

    const runUpdates = () => {
      if (
        updateStarted ||
        oneClickProviders.length === 0 ||
        !primaryEnvironment ||
        !readEnvironmentScope(primaryEnvironment.environmentId, AuthProvidersManageScope)
      ) {
        return;
      }
      updateStarted = true;

      const providerCount = oneClickProviders.length;
      const providerInstanceIds = new Set(oneClickProviders.map((provider) => provider.instanceId));
      const activeUpdate: ActiveProviderUpdateToast = {
        kind: "update",
        key: notificationKey,
        providerInstanceIds,
        providerCount,
      };
      activeToastRef.current = activeUpdate;
      if (toastId !== undefined) toastManager.close(toastId);

      void (async () => {
        const results: Array<Awaited<ReturnType<typeof updateProvider>>> = [];
        for (const provider of oneClickProviders) {
          if (!readEnvironmentScope(primaryEnvironment.environmentId, AuthProvidersManageScope)) {
            if (activeToastRef.current === activeUpdate) {
              addProviderUpdateToast({
                view: getProviderUpdateRejectedToastView(
                  providerCount,
                  m(msg("This connection cannot manage provider accounts.")),
                ),
                openSettings: openProviderSettings,
              });
              activeToastRef.current = null;
            }
            return;
          }
          results.push(
            await updateProvider({
              environmentId: primaryEnvironment.environmentId,
              input: { provider: provider.driver, instanceId: provider.instanceId },
            }),
          );
        }

        if (activeToastRef.current !== activeUpdate) return;
        const failedMessage = firstFailedProviderUpdateMessage(results);
        if (failedMessage) {
          addProviderUpdateToast({
            view: getProviderUpdateRejectedToastView(providerCount, failedMessage),
            openSettings: openProviderSettings,
          });
          activeToastRef.current = null;
          return;
        }

        const updatedProviderSnapshots = collectUpdatedProviderSnapshots({
          results,
          providerInstanceIds,
        });
        const view = getProviderUpdateProgressToastView({
          providers: updatedProviderSnapshots,
          providerCount,
        });
        if (shouldShowPrimaryProviderUpdateToast(view)) {
          addProviderUpdateToast({ view, openSettings: openProviderSettings });
          activeToastRef.current = null;
        }
      })();
    };

    const toastOptions = stackedThreadToast({
      type: initialView.type,
      title: initialView.title,
      description: canManageProviders
        ? initialView.description
        : m(
            msg(
              "This connection cannot manage provider accounts. View provider settings for update details.",
            ),
          ),
      timeout: 0,
      actionProps:
        oneClickProviders.length > 0
          ? { children: gt`Update`, disabled: !canManageProviders, onClick: runUpdates }
          : { children: gt`Settings`, onClick: openSettings },
      actionVariant: "outline",
      data: {
        ...(leadingProvider
          ? { leadingIcon: <ProviderUpdateToastIcon provider={leadingProvider} /> }
          : {}),
        hideCopyButton: true,
        onClose: dismissPrompt,
        ...(oneClickProviders.length > 0
          ? {
              secondaryActionProps: { children: gt`Settings`, onClick: openSettings },
              secondaryActionVariant: "outline" as const,
            }
          : {}),
      },
    });

    if (updateExistingPrompt && activeToast?.kind === "prompt") {
      toastId = activeToast.toastId;
      toastManager.update(toastId, toastOptions);
    } else {
      toastId = toastManager.add(toastOptions);
    }
    if (toastId === undefined) return;
    activeToastRef.current = {
      kind: "prompt",
      key: notificationKey,
      toastId,
      canManageProviders,
    };
  }, [
    canManageProviders,
    dismissNotificationKey,
    dismissedNotificationKeys,
    gt,
    notificationKey,
    oneClickProviders,
    openProviderSettings,
    primaryEnvironment,
    updateProvider,
    updateProviders,
  ]);

  return null;
}

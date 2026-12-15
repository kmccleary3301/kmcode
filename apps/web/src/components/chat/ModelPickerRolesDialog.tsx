import type {
  EnvironmentId,
  ProviderModelRoleBinding,
  ProviderModelRolesResult,
  ServerProviderModel,
} from "@t3tools/contracts";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { useGT } from "gt-react";
import { LoaderCircleIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";

import type { ProviderInstanceEntry } from "../../providerInstances";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { thinkingLevelsForModel } from "./ompModelRoles";

const NO_MODEL = "__omp_model_default__";
const MODEL_DEFAULT_THINKING = "__omp_model_default_thinking__";

function abbreviateHome(path: string): string {
  return path.replace(/^\/(?:Users|home)\/[^/]+(?=\/)/u, "~");
}

function RoleRow(props: {
  readonly binding: ProviderModelRoleBinding;
  readonly model: ServerProviderModel | undefined;
  readonly models: ReadonlyArray<ServerProviderModel>;
  readonly busy: boolean;
  readonly onSelectModel: (model: string | null) => void;
  readonly onSelectThinking: (level: string | null) => void;
  readonly onClear: () => void;
}) {
  const gt = useGT();
  const { binding } = props;
  const levels = thinkingLevelsForModel(props.model);
  const thinkingLevels =
    binding.thinkingLevel !== null && !levels.includes(binding.thinkingLevel)
      ? [...levels, binding.thinkingLevel]
      : levels;
  const modelLabel =
    props.model?.name ??
    binding.model ??
    (binding.aliasOf ? gt`Same as ${{ role: binding.aliasOf }}` : gt`Use OMP default`);

  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2 rounded-md px-2 py-2 hover:bg-accent">
      <div className="min-w-24 flex-1">
        <div className="truncate text-xs font-medium">{binding.role}</div>
        {binding.selector !== null ? (
          <div className="truncate font-mono text-3xs text-muted-foreground">
            {binding.selector}
          </div>
        ) : null}
      </div>
      <Select
        value={binding.model ?? NO_MODEL}
        disabled={props.busy}
        onValueChange={(value) => {
          if (typeof value !== "string") return;
          props.onSelectModel(value === NO_MODEL ? null : value);
        }}
      >
        <SelectTrigger
          size="sm"
          className="min-w-40 flex-1"
          aria-label={gt`Model for ${{ role: binding.role }}`}
        >
          <SelectValue>{modelLabel}</SelectValue>
        </SelectTrigger>
        <SelectPopup alignItemWithTrigger={false}>
          <SelectItem value={NO_MODEL}>{gt`Use OMP default`}</SelectItem>
          {props.models.map((model) => (
            <SelectItem key={model.slug} value={model.slug}>
              <span className="truncate">{model.name}</span>
              <span className="ms-auto ps-3 font-mono text-2xs text-muted-foreground">
                {model.slug}
              </span>
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
      {binding.model !== null ? (
        <Select
          value={binding.thinkingLevel ?? MODEL_DEFAULT_THINKING}
          disabled={props.busy}
          onValueChange={(value) => {
            if (typeof value !== "string") return;
            props.onSelectThinking(value === MODEL_DEFAULT_THINKING ? null : value);
          }}
        >
          <SelectTrigger
            size="sm"
            className="w-auto min-w-24"
            aria-label={gt`Thinking level for ${{ role: binding.role }}`}
          >
            <SelectValue>
              {binding.thinkingLevel ?? (
                <span className="text-muted-foreground">{gt`Default`}</span>
              )}
            </SelectValue>
          </SelectTrigger>
          <SelectPopup align="end" alignItemWithTrigger={false}>
            <SelectItem value={MODEL_DEFAULT_THINKING}>{gt`Model default`}</SelectItem>
            {thinkingLevels.map((level) => (
              <SelectItem key={level} value={level}>
                {level}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      ) : null}
      {props.busy ? (
        <LoaderCircleIcon
          className="size-4 animate-spin text-muted-foreground"
          aria-label={gt`Saving`}
        />
      ) : binding.selector !== null ? (
        <Button
          size="icon-xs"
          variant="ghost-muted"
          aria-label={gt`Clear ${{ role: binding.role }} binding`}
          onClick={props.onClear}
        >
          <Trash2Icon className="size-3.5" />
        </Button>
      ) : null}
    </div>
  );
}

export function ModelPickerRolesDialog(props: {
  readonly environmentId: EnvironmentId;
  readonly entry: ProviderInstanceEntry;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const gt = useGT();
  const rolesQuery = useEnvironmentQuery(
    serverEnvironment.modelRoles({
      environmentId: props.environmentId,
      input: { providerInstanceId: props.entry.instanceId },
    }),
  );
  const setModelRole = useAtomCommand(serverEnvironment.setModelRole, {
    reportFailure: false,
  });
  const [rolesOverride, setRolesOverride] = useState<{
    readonly dataUpdatedAt: number;
    readonly roles: ProviderModelRolesResult;
  } | null>(null);
  const [busyRole, setBusyRole] = useState<string | null>(null);
  const [roleError, setRoleError] = useState<string | null>(null);
  const modelsBySlug = new Map(props.entry.models.map((model) => [model.slug, model]));
  const roles =
    rolesOverride?.dataUpdatedAt === rolesQuery.dataUpdatedAt
      ? rolesOverride.roles
      : rolesQuery.data;

  const writeRole = async (
    binding: ProviderModelRoleBinding,
    model: string | null,
    thinkingLevel: string | null,
  ) => {
    setBusyRole(binding.role);
    setRoleError(null);
    const result = await setModelRole({
      environmentId: props.environmentId,
      input: {
        providerInstanceId: props.entry.instanceId,
        role: binding.role,
        model,
        ...(thinkingLevel === null ? {} : { thinkingLevel }),
      },
    });
    setBusyRole(null);
    if (result._tag === "Success") {
      setRolesOverride({ dataUpdatedAt: rolesQuery.dataUpdatedAt, roles: result.value });
      return;
    }
    if (isAtomCommandInterrupted(result)) return;
    const error = squashAtomCommandFailure(result);
    setRoleError(error instanceof Error ? error.message : gt`Couldn't update this role.`);
  };

  const renderRole = (binding: ProviderModelRoleBinding) => {
    const model = binding.model === null ? undefined : modelsBySlug.get(binding.model);
    return (
      <RoleRow
        key={binding.role}
        binding={binding}
        model={model}
        models={props.entry.models}
        busy={busyRole === binding.role}
        onSelectModel={(nextModel) => void writeRole(binding, nextModel, binding.thinkingLevel)}
        onSelectThinking={(level) => void writeRole(binding, binding.model, level)}
        onClear={() => void writeRole(binding, null, null)}
      />
    );
  };
  const customRoles = roles?.roles.filter((binding) => !binding.builtIn) ?? [];

  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogPopup className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{gt`OMP model roles`}</DialogTitle>
          <DialogDescription>
            {gt`Choose the models OMP uses for built-in and custom roles in new sessions.`}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel className="max-h-[min(70dvh,36rem)] overflow-y-auto">
          <div className="space-y-2">
            {roleError ? (
              <div
                className="rounded-md bg-destructive/8 px-3 py-2 text-xs text-destructive-foreground"
                role="alert"
              >
                {roleError}
              </div>
            ) : null}
            {rolesQuery.error ? (
              <div
                className="flex items-center gap-2 rounded-md bg-destructive/8 px-3 py-2 text-xs text-destructive-foreground"
                role="alert"
              >
                <span className="min-w-0 flex-1">{rolesQuery.error}</span>
                <Button size="sm" variant="ghost" onClick={rolesQuery.refresh}>
                  {gt`Retry`}
                </Button>
              </div>
            ) : null}
            {roles === null && rolesQuery.error === null ? (
              <div
                className="flex min-h-32 items-center justify-center gap-2 text-xs text-muted-foreground"
                role="status"
              >
                <LoaderCircleIcon className="size-4 animate-spin" />
                {gt`Reading OMP model roles…`}
              </div>
            ) : null}
            {roles !== null ? (
              <>
                <div className="flex items-center justify-between gap-3 px-2 text-2xs text-muted-foreground">
                  <span className="font-medium text-foreground">{props.entry.displayName}</span>
                  <Tooltip>
                    <TooltipTrigger render={<span className="truncate" />}>
                      {abbreviateHome(roles.configPath)}
                    </TooltipTrigger>
                    <TooltipPopup variant="path">{roles.configPath}</TooltipPopup>
                  </Tooltip>
                </div>
                <div className="space-y-1" data-model-picker-roles="true">
                  {roles.roles.filter((binding) => binding.builtIn).map(renderRole)}
                  {customRoles.length > 0 ? (
                    <div className="px-2 pt-3 text-2xs font-medium text-muted-foreground">
                      {gt`Custom roles`}
                    </div>
                  ) : null}
                  {customRoles.map(renderRole)}
                </div>
              </>
            ) : null}
          </div>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

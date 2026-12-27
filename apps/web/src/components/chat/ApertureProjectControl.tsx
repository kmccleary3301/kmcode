import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  type ApertureProjectRef,
  type EnvironmentId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { parseApertureProjectRef } from "@t3tools/shared/agentTools";
import { useGT } from "gt-react";
import { ApertureIcon } from "lucide-react";

import { useComposerDraftStore } from "~/composerDraftStore";
import { m } from "~/i18n/messages";
import { apertureEnvironment } from "~/state/aperture";
import { useQuietThreadShell } from "~/state/entities";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { threadEnvironment } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuRadioGroup, MenuRadioItem, MenuTrigger } from "../ui/menu";
import { toastManager } from "../ui/toast";

const DEFAULT_VALUE = "";
const valueOf = ({ entity, project }: ApertureProjectRef) => `${entity}/${project}`;

function ProjectChoices(props: {
  readonly environmentId: EnvironmentId;
  readonly attached: ApertureProjectRef | undefined;
  readonly onPick: (project: ApertureProjectRef | null) => void;
}) {
  const gt = useGT();
  const { data, failure } = useEnvironmentQuery(
    apertureEnvironment.projects({ environmentId: props.environmentId, input: {} }),
  );
  const current = props.attached === undefined ? DEFAULT_VALUE : valueOf(props.attached);
  const listed = (data?.projects ?? []).map(valueOf);
  // The attached project stays a choice when the list is missing or no longer holds it.
  const choices =
    current === DEFAULT_VALUE || listed.includes(current) ? listed : [current, ...listed];
  return (
    <MenuRadioGroup
      value={current}
      onValueChange={(value: string) => {
        if (value !== current) props.onPick(parseApertureProjectRef(value));
      }}
    >
      <MenuRadioItem closeOnClick value={DEFAULT_VALUE}>{gt`Default project`}</MenuRadioItem>
      {choices.map((choice) => (
        <MenuRadioItem closeOnClick key={choice} value={choice}>
          {choice}
        </MenuRadioItem>
      ))}
      {data === null ? (
        <MenuItem disabled>
          {failure === null ? gt`Loading…` : gt`Aperture is unreachable from KM Code.`}
        </MenuItem>
      ) : null}
    </MenuRadioGroup>
  );
}

/** Shows and changes the Aperture project a thread, or a draft before it is sent, is attached to. */
export function ApertureProjectControl({
  threadRef,
  setProjectCommand = threadEnvironment.setApertureProject,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly setProjectCommand?: typeof threadEnvironment.setApertureProject;
}) {
  const gt = useGT();
  const { environmentId, threadId } = threadRef;
  const enabled =
    useAtomValue(serverEnvironment.settingsValueAtom(environmentId))?.aperture.enabled === true;
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const thread = useQuietThreadShell(threadRef);
  const draftProject = useComposerDraftStore(
    (store) => store.getDraftSessionByRef(threadRef)?.aperture,
  );
  const setApertureProject = useAtomCommand(setProjectCommand, { reportFailure: false });
  if (!enabled) return null;
  const attached = thread === null ? draftProject : thread.toolOverrides?.aperture;
  if (!canOperate && attached === undefined) return null;

  const pick = (aperture: ApertureProjectRef | null) => {
    if (thread === null) {
      useComposerDraftStore.getState().setDraftThreadContext(threadRef, { aperture });
      return;
    }
    void setApertureProject({ environmentId, input: { threadId, aperture } }).then((result) => {
      if (result._tag === "Success" || isAtomCommandInterrupted(result)) return;
      toastManager.add({
        type: "error",
        title: gt`Failed to change the Aperture project`,
        description:
          thrownErrorMessage(squashAtomCommandFailure(result), m) ?? gt`An error occurred.`,
      });
    });
  };
  const name = attached === undefined ? gt`Default project` : valueOf(attached);
  return (
    <Menu>
      <MenuTrigger
        disabled={!canOperate}
        render={
          <Button
            size="xs"
            variant="ghost-muted"
            aria-label={`${gt`Aperture`}: ${name}`}
            title={name}
          />
        }
      >
        <ApertureIcon aria-hidden />
        {attached === undefined ? null : (
          <span className="max-w-32 truncate">{attached.project}</span>
        )}
      </MenuTrigger>
      <MenuPopup align="end">
        <ProjectChoices environmentId={environmentId} attached={attached} onPick={pick} />
      </MenuPopup>
    </Menu>
  );
}

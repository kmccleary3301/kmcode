import {
  isSecretReference,
  type EnvironmentId,
  type SecretReference,
  type SettingsSecretValue,
} from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { ExternalLinkIcon } from "lucide-react";
import { useState } from "react";

import { useEnvironmentSettings } from "../../hooks/useSettings";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button, InlineButton } from "../ui/button";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { SecretSourceInput, useSecretSources, type SecretSource } from "./SecretSourceInput";

type CredentialMethod = "access-token" | "api-token";
type CredentialDraft = string | SecretReference;
type BitbucketCredentials = {
  readonly accessToken: SettingsSecretValue;
  readonly email: string;
  readonly apiToken: SettingsSecretValue;
};

const METHODS: Record<
  CredentialMethod,
  {
    readonly link: string;
    readonly linkLabel: "learn-more" | "create-api-token";
  }
> = {
  "access-token": {
    link: "https://support.atlassian.com/bitbucket-cloud/docs/access-tokens/",
    linkLabel: "learn-more",
  },
  "api-token": {
    link: "https://id.atlassian.com/manage-profile/security/api-tokens",
    linkLabel: "create-api-token",
  },
};

function readSecret(value: unknown): SettingsSecretValue {
  return typeof value === "string" || isSecretReference(value) ? value : "";
}

function hasSecret(value: SettingsSecretValue): boolean {
  return isSecretReference(value) || value.length > 0;
}

function savedMethod(saved: BitbucketCredentials): CredentialMethod | null {
  if (hasSecret(saved.accessToken)) return "access-token";
  if (saved.email.length > 0 && hasSecret(saved.apiToken)) return "api-token";
  return null;
}

function tokenForSave(
  draft: CredentialDraft | undefined,
  saved: SettingsSecretValue,
): SettingsSecretValue {
  if (draft === undefined || draft === "") return saved;
  return typeof draft === "string" ? draft.trim() || saved : draft;
}

function TokenInput({
  id,
  environmentId,
  label,
  saved,
  draft,
  configured,
  sources,
  onChange,
  onSecretChange,
}: {
  readonly id: string;
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly saved: SettingsSecretValue;
  readonly draft: CredentialDraft | undefined;
  readonly configured: boolean;
  readonly sources: ReadonlyArray<SecretSource>;
  readonly onChange: (value: string) => void;
  readonly onSecretChange: (secret: SecretReference | undefined) => void;
}) {
  const value = draft ?? (isSecretReference(saved) ? saved : "");
  const gt = useGT();
  return (
    <SecretSourceInput
      id={id}
      size="sm"
      aria-label={label}
      placeholder={configured ? gt`Stored secret, enter a new value to replace` : gt`Not set`}
      environmentId={environmentId}
      configured={configured && !isSecretReference(saved)}
      value={value}
      sources={sources}
      onChange={(event) => onChange(event.target.value)}
      onSecretChange={onSecretChange}
    />
  );
}

/** Bitbucket accepts a repository-scoped access token or an Atlassian account/API-token pair. */
export function BitbucketCredentialsSettings({
  environmentId,
  onSaved,
}: {
  readonly environmentId: EnvironmentId;
  readonly onSaved: () => void;
}) {
  const gt = useGT();
  const saved = useEnvironmentSettings(
    environmentId,
    (settings) => settings.sourceControlHosts.bitbucket,
  );
  const savedAccessToken = readSecret(saved?.accessToken);
  const savedEmail = typeof saved?.email === "string" ? saved.email : "";
  const savedApiToken = readSecret(saved?.apiToken);
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, {
    label: "save Bitbucket credentials",
  });
  const sources = useSecretSources(environmentId);
  const [methodChoice, setMethodChoice] = useState<CredentialMethod | null>(null);
  const [accessTokenDraft, setAccessTokenDraft] = useState<CredentialDraft>();
  const [emailDraft, setEmailDraft] = useState<string | null>(null);
  const [apiTokenDraft, setApiTokenDraft] = useState<CredentialDraft>();
  const [saving, setSaving] = useState(false);
  const current = savedMethod({
    accessToken: savedAccessToken,
    email: savedEmail,
    apiToken: savedApiToken,
  });
  const method = methodChoice ?? current ?? "access-token";
  const methodIsSaved = current === method;
  const email = (emailDraft ?? savedEmail).trim();
  const newAccessToken = tokenForSave(accessTokenDraft, "");
  const newApiToken = tokenForSave(apiTokenDraft, "");
  const effectiveApiToken = tokenForSave(apiTokenDraft, savedApiToken);
  const patch: BitbucketCredentials | null =
    method === "access-token"
      ? hasSecret(newAccessToken)
        ? { accessToken: newAccessToken, email: "", apiToken: "" }
        : null
      : email && hasSecret(effectiveApiToken)
        ? { accessToken: "", email, apiToken: effectiveApiToken }
        : null;
  const canSave =
    patch !== null &&
    (method === "access-token" || !methodIsSaved || hasSecret(newApiToken) || email !== savedEmail);
  const info = METHODS[method];

  const save = async (next: BitbucketCredentials) => {
    setSaving(true);
    const result = await updateSettings({
      environmentId,
      input: { patch: { sourceControlHosts: { bitbucket: next } } },
    });
    setSaving(false);
    if (result._tag === "Success") {
      setAccessTokenDraft(undefined);
      setApiTokenDraft(undefined);
      setEmailDraft(null);
      onSaved();
    }
  };

  return (
    <form
      className="grid gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (canSave && patch) void save(patch);
      }}
    >
      <fieldset disabled={saving} className="contents">
        <ToggleGroup
          aria-label={gt`Bitbucket sign-in method`}
          variant="segmented"
          value={[method]}
          onValueChange={(next) => {
            const value = next[0];
            if (value === "access-token" || value === "api-token") setMethodChoice(value);
          }}
        >
          <Toggle value="access-token">
            <T>Access token</T>
          </Toggle>
          <Toggle value="api-token">
            <T>API token</T>
          </Toggle>
        </ToggleGroup>
        <p className="max-w-2xl text-xs leading-relaxed text-muted-foreground">
          {method === "access-token" ? (
            <T>
              Scoped to one repository, project, or workspace. Create it in that item's Bitbucket
              settings.
            </T>
          ) : (
            <T>
              Uses your Atlassian account, so it reaches every repository you can. Give it read and
              write access to repositories and pull requests, and read:user:bitbucket.
            </T>
          )}{" "}
          <InlineButton render={<a href={info.link} target="_blank" rel="noreferrer noopener" />}>
            {info.linkLabel === "learn-more" ? <T>Learn more</T> : <T>Create an API token</T>}
            <ExternalLinkIcon aria-hidden className="size-3" />
          </InlineButton>
        </p>
        {method === "access-token" ? (
          <div className="grid gap-1.5">
            <Label htmlFor={`bitbucket-access-token-${environmentId}`}>
              <T>Access token</T>
            </Label>
            <TokenInput
              id={`bitbucket-access-token-${environmentId}`}
              environmentId={environmentId}
              label={gt`Bitbucket access token`}
              saved={savedAccessToken}
              draft={accessTokenDraft}
              configured={methodIsSaved && hasSecret(savedAccessToken)}
              sources={sources}
              onChange={setAccessTokenDraft}
              onSecretChange={(secret) => setAccessTokenDraft(secret)}
            />
          </div>
        ) : (
          <>
            <div className="grid gap-1.5">
              <Label htmlFor={`bitbucket-email-${environmentId}`}>
                <T>Atlassian account email</T>
              </Label>
              <Input
                id={`bitbucket-email-${environmentId}`}
                type="email"
                autoComplete="off"
                size="sm"
                placeholder="you@example.com"
                value={emailDraft ?? savedEmail}
                onChange={(event) => setEmailDraft(event.target.value)}
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor={`bitbucket-api-token-${environmentId}`}>
                <T>API token</T>
              </Label>
              <TokenInput
                id={`bitbucket-api-token-${environmentId}`}
                environmentId={environmentId}
                label={gt`Bitbucket API token`}
                saved={savedApiToken}
                draft={apiTokenDraft}
                configured={methodIsSaved && hasSecret(savedApiToken)}
                sources={sources}
                onChange={setApiTokenDraft}
                onSecretChange={(secret) => setApiTokenDraft(secret)}
              />
            </div>
          </>
        )}
        <div className="flex items-center justify-between gap-3">
          <p className="text-xs text-muted-foreground">
            {current === null ? (
              <T>
                Without a saved token, the server falls back to its T3CODE_BITBUCKET_* environment
                variables.
              </T>
            ) : methodIsSaved ? null : current === "access-token" ? (
              <T>Saving replaces your access token.</T>
            ) : (
              <T>Saving replaces your API token.</T>
            )}
          </p>
          <div className="flex shrink-0 gap-2">
            {current !== null ? (
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={saving}
                onClick={() => void save({ accessToken: "", email: "", apiToken: "" })}
              >
                <T>Remove</T>
              </Button>
            ) : null}
            <Button type="submit" size="xs" disabled={!canSave || saving}>
              {saving ? <T>Saving…</T> : <T>Save</T>}
            </Button>
          </div>
        </div>
      </fieldset>
    </form>
  );
}

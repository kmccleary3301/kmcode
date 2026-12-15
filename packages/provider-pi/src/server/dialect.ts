import { ProviderDriverKind } from "@t3tools/contracts";

export interface PiDialect {
  readonly driverKind: ProviderDriverKind;
  readonly binary: "pi" | "omp";
  readonly displayName: string;
  readonly minimumVersion: string;
  readonly npmPackage: string;
  readonly agentDir: string;
  readonly defaultSessionDir: string;
}

export const PI_DIALECT: PiDialect = {
  driverKind: ProviderDriverKind.make("pi"),
  binary: "pi",
  displayName: "Pi",
  minimumVersion: "0.80.5",
  npmPackage: "@earendil-works/pi-coding-agent",
  agentDir: "~/.pi/agent",
  defaultSessionDir: "~/.pi/agent/sessions",
};

export const OMP_DIALECT: PiDialect = {
  driverKind: ProviderDriverKind.make("omp"),
  binary: "omp",
  displayName: "Oh My Pi",
  minimumVersion: "18.8.3",
  npmPackage: "@oh-my-pi/pi-coding-agent",
  agentDir: "~/.omp/agent",
  defaultSessionDir: "~/.omp/agent/sessions",
};

export function parseOmpVersion(text: string): string | null {
  const match = /^(?:omp\/)?v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)$/.exec(
    text.trim(),
  );
  return match?.[1] ?? null;
}

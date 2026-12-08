// A static JSON import: rolldown drops the manifest's named exports from the shared chunk when
// bin.ts reads `.default` off a dynamic `import("../package.json")`, breaking the bundle.
import packageJson from "../package.json" with { type: "json" };

const SAFE_PACKAGE_NAME = /^(?:@[a-z0-9._~-]+\/)?[a-z0-9._~-]+$/u;
const PI_OMP_BINARY_NAME = "t3-pi-omp";
const UPSTREAM_BINARY_NAME = "t3";

export function resolveCliVersionBinaryName(
  env: Readonly<Record<string, string | undefined>> = process.env,
  argv: ReadonlyArray<string> = process.argv,
): string {
  const configuredProfile = env.T3_PRODUCT_PROFILE?.trim();
  if (configuredProfile === "pi-omp") return PI_OMP_BINARY_NAME;
  if (configuredProfile === "upstream") return UPSTREAM_BINARY_NAME;

  const configuredPackageName = env.T3_PRODUCT_PACKAGE_NAME?.trim();
  if (configuredPackageName !== undefined && SAFE_PACKAGE_NAME.test(configuredPackageName)) {
    return configuredPackageName === PI_OMP_BINARY_NAME
      ? PI_OMP_BINARY_NAME
      : UPSTREAM_BINARY_NAME;
  }

  const entryPath = argv[1]?.replaceAll("\\", "/");
  const entryName = entryPath?.slice(entryPath.lastIndexOf("/") + 1).replace(/\.cmd$/iu, "");
  if (entryName === PI_OMP_BINARY_NAME) return PI_OMP_BINARY_NAME;

  const packageMatch = entryPath?.match(/\/node_modules\/((?:@[^/]+\/)?[^/]+)\/dist\/bin\.mjs$/u);
  if (packageMatch?.[1] === PI_OMP_BINARY_NAME) return PI_OMP_BINARY_NAME;

  return UPSTREAM_BINARY_NAME;
}

export function formatCliVersion(options?: {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly argv?: ReadonlyArray<string>;
  readonly isTTY?: boolean;
  readonly version?: string;
}): string {
  const env = options?.env ?? process.env;
  const { NO_COLOR, FORCE_COLOR, TERM } = env;
  const color =
    TERM !== "dumb" &&
    !NO_COLOR &&
    ((Boolean(FORCE_COLOR) && FORCE_COLOR !== "0" && FORCE_COLOR?.toLowerCase() !== "false") ||
      (options?.isTTY ?? process.stdout.isTTY) === true);
  const binaryName = resolveCliVersionBinaryName(env, options?.argv ?? process.argv);
  const version = options?.version ?? packageJson.version;
  return color
    ? `\x1b[1m${binaryName}\x1b[0m \x1b[2mv\x1b[0m\x1b[1m${version}\x1b[0m\n`
    : `${binaryName} v${version}\n`;
}

/** Prints what Effect's `Command.run` prints for `--version`, without loading Effect's CLI. */
export function printCliVersion(): void {
  process.stdout.write(formatCliVersion());
}

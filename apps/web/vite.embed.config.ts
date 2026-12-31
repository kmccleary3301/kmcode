import { defineConfig, type UserConfig } from "vite-plus";

// The app inside another page has no server of its own, as on the hosted site.
process.env.VITE_HOSTED_APP_CHANNEL = "latest";
process.env.T3CODE_WEB_SOURCEMAP ??= "0";

const { default: appConfig } = await import("./vite.config");
const { embedFilesPlugin, embedRootPlugin } = await import("./vite/embed");

/** Builds src/embed as a module another page imports: `mount({ sidebar, main, settings, theme })`. */
export default defineConfig(async (env) => {
  const base = (await (appConfig as (input: typeof env) => UserConfig)(env)) as UserConfig;
  return {
    ...base,
    base: "./",
    publicDir: false,
    plugins: [
      embedRootPlugin(import.meta.dirname),
      ...(base.plugins ?? []),
      embedFilesPlugin(`${import.meta.dirname}/../..`),
    ],
    build: {
      ...base.build,
      outDir: process.env.T3CODE_EMBED_OUT_DIR ?? "dist-embed",
      manifest: false,
      cssCodeSplit: false,
      rolldownOptions: {
        ...base.build?.rolldownOptions,
        input: { embed: "src/embed/index.ts" },
        preserveEntrySignatures: "strict",
        output: {
          entryFileNames: "embed.js",
          chunkFileNames: "assets/[name]-[hash].js",
          assetFileNames: (asset) =>
            asset.names.some((name) => name.endsWith(".css"))
              ? "embed.css"
              : "assets/[name]-[hash][extname]",
        },
      },
    },
  };
});

export const kmAppearanceStateFixture: unknown = {
  schema: "t3.appearance/storage/v1",
  sha256: "0000000000000000000000000000000000000000000000000000000000000000",
  state: {
    revision: 8,
    packages: {
      parchment: {
        enabled: true,
        manifest: {
          schema: "t3.appearance/v2",
          version: 2,
          metadata: { id: "parchment", name: "Parchment", version: "1.0.0" },
          capabilities: ["colors"],
          defaultVariant: "light",
          variants: [
            {
              id: "light",
              appearance: "light",
              colors: { canvas: "oklch(0.93 0.01 90)", text: "oklch(0.34 0.02 90)" },
            },
            {
              id: "dark",
              appearance: "dark",
              colors: { canvas: "oklch(0.21 0.01 90)", text: "oklch(0.9 0.01 90)" },
            },
          ],
          styles: {},
          assets: [],
        },
      },
      "km-code": {
        enabled: true,
        manifest: {
          schema: "t3.appearance/v2",
          version: 2,
          metadata: { id: "km-code", name: "KM Code", version: "1.0.0" },
          capabilities: ["colors"],
          defaultVariant: "dark",
          variants: [
            {
              id: "light",
              appearance: "light",
              colors: { canvas: "#fcfcfc", text: "#27272a" },
            },
            {
              id: "dark",
              appearance: "dark",
              colors: { canvas: "#18181b", text: "#f4f4f5" },
            },
          ],
          styles: {},
          assets: [],
        },
      },
    },
    order: ["parchment", "km-code"],
    preference: { mode: "light", packageId: "parchment", variantId: "light" },
    typographyPreference: {
      sans: "",
      code: "Andale Mono",
      composer: "",
      terminal: "",
      sizeInterface: 16,
      sizePrompt: 14,
      sizeCode: 13,
      sizeTerminal: 12,
      smoothing: true,
    },
    accessibility: {},
    environmentPackages: [],
    snippets: [],
    diagnostics: [],
    safeMode: false,
    migration: { completed: true, sourceVersion: 1 },
  },
};

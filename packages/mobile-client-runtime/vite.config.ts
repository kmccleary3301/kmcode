import "vite-plus/test/config";
import { defineConfig } from "vite-plus";

export default defineConfig({
  run: {
    tasks: {
      test: {
        command: "vp test run",
        cache: {
          // Vitest reads and rewrites these caches while running otherwise unchanged tests.
          input: [{ auto: true }, "!**/node_modules/.vite/**", "!**/node_modules/.vitest-cache/**"],
          output: [],
          untrackedEnv: ["GITHUB_ACTIONS", "GITHUB_STEP_SUMMARY"],
        },
      },
    },
  },
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
    setupFiles: [
      "../mobile-shared/src/testing/i18n.ts",
      "../mobile-shared/src/testing/longTempDir.ts",
      "../mobile-shared/src/testing/providerEnv.ts",
      "../mobile-shared/src/testing/gitEnv.ts",
    ],
  },
});

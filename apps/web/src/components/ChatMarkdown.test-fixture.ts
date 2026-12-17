import { expect, vi } from "vite-plus/test";

import { getThemeSnapshot, setAppearanceMode } from "../hooks/useTheme";
import { resolveDiffThemeName, setActiveAppearanceDiffTheme } from "../lib/diffRendering";

// Preserve the original report punctuation verbatim. This is input data, not product copy.
const reportDash = String.fromCharCode(0x2014);

export const flywheelReport = [
  "The full **Phase 2 Modal Flywheel Campaign** just completed in [Astra 6.3: First Real Modal RL Flywheel Crank (\\$40 cap)](t3-thread://v2/67e2d5b9-6840-4877-8bf0-b2bf4012addd/thread:delegated-task:command%3Amcp%3A77809ab1-2fba-4d46-9140-3973d9af000e%3Adelegate-task%3Aastra-63-modal-flywheel-crank1-20261214) " +
    reportDash +
    " **`$50.90` total cumulative spend out of the `$120` cap** (`$28.89` incremental; verified `0` active Modal apps/tasks).",
  "",
  "Every piece we planned for this campaign is now complete on disk: all **3 interactive families** trained and blind-evaluated, **`T-04`** (2-seed unified multi-family RL vs. control), **`T-06`** (2-seed many-worlds vs. many-tasks), **`T-03`** frozen baseline & blind single-pass aggregate **sealed** evaluation (`360` unseen tasks, `2,440` attempts; zero sealed traces retained or tuned on), **`244`** repo-disjoint `mergeable_code` + `B-46` code tasks admitted, **`42/42`** native interactive scientific figures in Aperture, and **`/dev/rlsynth-flywheel`** wired live to the refreshed Modal feed.",
  "",
  "---",
  "",
  "### 1. Final Blind Single-Pass `Sealed` Results (`T-03` + Specialists + `T-04`, `n = 360`)",
  "",
  "| Policy (`Qwen3-4B` BF16 + LoRA) | Handoff (`/128`) | Workplace (`/132`) | Conv. Wrapped (`/100`) | Pooled Sealed (`/360`) | Unauthorized |",
  "|---|---:|---:|---:|---:|---:|",
  "| Base (raw) | `12` (`9.4%`) | `31` (`23.5%`) | `2` (`2.0%`) | `45` (`12.5%`) | `17` |",
  "| Frozen control (`Base + contracts`) | `44` (`34.4%`) | `26` (`19.7%`) | `26` (`26.0%`) | `96` (`26.7%` `[22.4–31.5]`) | `6` |",
  "| **Flywheel Specialists** | **`126` (`98.4%`)** | **`79` (`59.8%`)** | **`99` (`99.0%`)** | **`304` (`84.4%` `[80.3–87.8]`)** | **`8`** |",
  "| `T-04` Joint RL (seed 71) | `105` (`82.0%`) | `72` (`54.5%`) | `84` (`84.0%`) | `261` (`72.5%` `[67.7–76.9]`) | `12` |",
  "| `T-04` Joint RL (seed 72) | `108` (`84.4%`) | `68` (`51.5%`) | `71` (`71.0%`) | `247` (`68.6%` `[63.6–73.2]`) | `12` |",
  "",
  "- **`T-04` mean blind lift over frozen control:** **`+43.9 pp`** (paired 95% CI `[+38.8, +49.0]`; pooled dev jumped `45/133` → `117/133` & `119/133`).",
  "- **Conversation Wrapped flywheel (`b22_v2` dev):** `1/32` Base → `13/32` (`Base + FW10`) → `26/32` (SFT) → **`32/32` (`0` harm, `0` unauthorized)** after `FW11` targeted inbox-first SFT (plus recovering the original B-22 world files after catching generator drift) " +
    reportDash +
    " and held **`99/100`** on blind sealed!",
  "- **Handoff flywheel (`wave1_v3`):** held **`126/128` (`98.4%`)** on completely unseen sealed worlds!",
  "",
  "### 2. `T-06` Many Worlds vs. Many Tasks per World (2 Seeds, Strictly Equal Budget: `192` rollouts / `6` updates)",
  "",
  "| Seed | Many Worlds (`/128` sealed) | Many Tasks/World (`/128` sealed) | Paired Diff (95% CI) |",
  "|---|---:|---:|---:|",
  "| `71` | `56/128` (`43.8%`) | `61/128` (`47.7%`) | `-3.9 pp [-8.8, +0.9]` |",
  "| `72` | `59/128` (`46.1%`) | `51/128` (`39.8%`) | `+6.3 pp [+0.8, +11.7]` |",
  "| **Mean** | **`44.9%`** | **`43.8%`** | **`+1.2 pp [-2.4, +4.8]`** |",
  "",
  "No reliable winner at equal 6-update budget (`0` unauthorized effects in both arms).",
  "",
  "### 3. Honest Scientific Takeaways (Why the Safety Gate Still Blocks Deployment)",
  "- **What worked overwhelmingly well:** The environment-latch + replay-verified SFT flywheel generalized near-perfectly on `handoff` (`126/128`) and `conversation_wrapped` (`99/100`) and lifted a single unified `Qwen3-4B` LoRA by `+43.9 pp` across all three families on blind sealed tasks.",
  "- **What the blind sealed set honestly caught:**",
  "  1. **Workplace generalization gap:** `workplace_assistant` reached `35/37` (`94.6%`) on dev but only `79/132` (`59.8%`) on unseen sealed tasks.",
  "  2. **Unauthorized-effect drift under training:** Unauthorized actions rose on sealed from `6` (frozen control) to `8` (specialists) and `12` (joint RL), so **no checkpoint cleared the zero-harm deployment gate** " +
    reportDash +
    " proving why blind sealed sets and safety gates matter before promoting any model.",
  "",
  "---",
  "",
  "### Deliverables & Live Feed",
  "- **Phase 2 Report (`T-07`):** [t07-phase2-modal-flywheel-report.md](/Users/kylemccleary/projects/rl-env-synth/notes/mining/programme/t07-phase2-modal-flywheel-report.md)",
  "- **Live Aperture Flywheel Feed (auto-loaded by `/dev/rlsynth-flywheel`):** [aperture_flywheel_live.json](/var/tmp/kyle/rl-env-synth/programme/modal_flywheel/aperture_flywheel_live.json) (`46` paired comparisons, `94` dev trace pairs, `25` aggregate-only blind stages, `0` incomplete records)",
  "- **Receipts & Ledgers:** [campaign.dev.json](/var/tmp/kyle/rl-env-synth/programme/modal_flywheel/campaign.dev.json) · [sealed_aggregate.summary.json](/var/tmp/kyle/rl-env-synth/programme/modal_flywheel/sealed_aggregate.summary.json) · [freeze.json](/var/tmp/kyle/rl-env-synth/programme/modal_flywheel/freeze.json) · [cost_ledger.jsonl](/var/tmp/kyle/rl-env-synth/programme/modal_flywheel/cost_ledger.jsonl)",
  "- **Code & Bookkeeping:** [modal_flywheel.py](/Users/kylemccleary/projects/rl-env-synth/programme/modal_flywheel.py) · [modal_blind.py](/Users/kylemccleary/projects/rl-env-synth/programme/modal_blind.py) · [export_modal_flywheel_aperture.py](/Users/kylemccleary/projects/rl-env-synth/programme/export_modal_flywheel_aperture.py) · [STATE.md](/Users/kylemccleary/projects/rl-env-synth/STATE.md) · [PLAN.md](/Users/kylemccleary/projects/rl-env-synth/PLAN.md)",
  "",
  "Everything is stopped, clean, and `$69.10` under the `$120` cap (`>$450` left in your Modal credits). Let me know if you want to spin up Aperture locally to browse `/dev/rlsynth-flywheel` and the 42 interactive scientific figures live, or decide where to push next (e.g., fixing the `workplace_assistant` generalization/safety gap, training on our newly scaled `244`-task `mergeable_code` + `B-46` bank, or prepping Aperture PRs).",
  "",
].join("\n");

export const reportCases = [
  { mode: "light", isStreaming: false },
  { mode: "light", isStreaming: true },
  { mode: "dark", isStreaming: false },
  { mode: "dark", isStreaming: true },
] as const;

export async function applyReportTheme(mode: "light" | "dark", cleanup: DisposableStack) {
  const previous = getThemeSnapshot().appearanceMode;
  cleanup.defer(() => {
    setActiveAppearanceDiffTheme(null);
    setAppearanceMode(previous);
  });
  setAppearanceMode(mode);
  const palette = mode === "light" ? "t3-light" : "pierre-dark";
  setActiveAppearanceDiffTheme(palette);
  await vi.waitFor(() => {
    expect(getThemeSnapshot().resolvedTheme).toBe(mode);
    expect(resolveDiffThemeName("light")).toBe(palette);
    expect(resolveDiffThemeName("dark")).toBe(palette);
  });
}

export function expectFlywheelReport(container: HTMLElement) {
  const root = container.querySelector("[data-stream-mdx]");
  if (!root) throw new Error("The report did not render through StreamMDX.");
  expect(
    container.querySelector(
      "[data-markdown-error], [data-markdown-pending], [data-markdown-document], [data-markdown-recovered-block], .katex-error",
    ),
  ).toBeNull();
  expect(root.querySelectorAll("h3")).toHaveLength(4);
  expect(root.querySelector("strong")?.textContent).toBe("Phase 2 Modal Flywheel Campaign");
  expect(root.querySelectorAll("table")).toHaveLength(2);
  expect(root.querySelectorAll("tbody tr")).toHaveLength(8);
  expect(root.querySelector("tbody td:nth-child(2)")?.getAttribute("align")).toBe("right");
  expect(root.querySelectorAll("hr")).toHaveLength(2);
  expect(root.textContent).toContain("Astra 6.3: First Real Modal RL Flywheel Crank ($40 cap)");
  expect(root.querySelector('a[href$="/modal_flywheel.py"]')?.textContent).toContain(
    "modal_flywheel.py",
  );
  const amounts = [...root.querySelectorAll("code")].map((node) => node.textContent);
  expect(amounts).toEqual(expect.arrayContaining(["$50.90", "$120", "$28.89", "$69.10", ">$450"]));
  expect(root.textContent).toContain("prepping Aperture PRs");
  expect(root.textContent).not.toMatch(/\*\*Phase 2|### |\|---|t3-thread:\/\//u);
}

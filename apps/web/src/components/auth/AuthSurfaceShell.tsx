import type { ReactNode } from "react";

import { APP_DISPLAY_NAME, APP_STAGE_LABEL } from "../../branding";
import { resolveSidebarStageBackdropVariant, StageBackdropArt } from "../SidebarStageBackdrop";
import { StandalonePage } from "../ui/standalone-page";

/** Branded masthead for auth pages that live outside the app shell. */
export function AuthSurfaceShell({ children }: { readonly children: ReactNode }) {
  const stageVariant = resolveSidebarStageBackdropVariant(APP_STAGE_LABEL);

  return (
    <div className="h-full" data-t3-surface="auth">
      <StandalonePage
        tone="brand"
        masthead={
          <header
            className="relative h-24 overflow-hidden text-white"
            style={{ backgroundImage: "linear-gradient(135deg,#1e61de,#17348e)" }}
          >
            {stageVariant ? (
              <div aria-hidden className="absolute inset-0">
                <StageBackdropArt variant={stageVariant} />
              </div>
            ) : (
              <div
                aria-hidden
                className="absolute inset-0"
                style={{
                  backgroundImage:
                    "radial-gradient(circle at 75% 25%, rgba(136,204,255,0.5), transparent 38%), linear-gradient(135deg,#2468df,#172f82)",
                }}
              />
            )}
            <div
              className="absolute inset-0"
              style={{
                backgroundImage:
                  "linear-gradient(to bottom, transparent 20%, rgba(7,18,55,0.46) 100%)",
              }}
            />
            <div className="relative h-full p-5 sm:p-6">
              <p className="text-3xs font-semibold tracking-widest text-white/80 uppercase">
                {APP_DISPLAY_NAME}
              </p>
            </div>
          </header>
        }
      >
        {children}
      </StandalonePage>
    </div>
  );
}

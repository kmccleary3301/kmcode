import {
  type DesktopAppBranding,
  parseProductProfile,
  resolveProductIdentity,
  resolveProductUpdateRepository,
} from "@t3tools/contracts";
import {
  formatAppDisplayName,
  resolveHostedAppChannelLabel,
  resolveWebAppStageLabel,
} from "./branding.logic";

declare const __T3CODE_BUILD_PRODUCT_PROFILE__: string | undefined;

function readInjectedDesktopAppBranding(): DesktopAppBranding | null {
  if (typeof window === "undefined") {
    return null;
  }

  return window.desktopBridge?.getAppBranding() ?? null;
}

const injectedDesktopAppBranding = readInjectedDesktopAppBranding();
const buildProductProfile = parseProductProfile(__T3CODE_BUILD_PRODUCT_PROFILE__);

export const APP_DESKTOP_UPDATE_REPOSITORY = resolveProductUpdateRepository(buildProductProfile, {
  T3CODE_DESKTOP_UPDATE_REPOSITORY: import.meta.env.T3CODE_DESKTOP_UPDATE_REPOSITORY,
});

const hostedAppChannel = import.meta.env.VITE_HOSTED_APP_CHANNEL?.trim().toLowerCase();

export const HOSTED_APP_CHANNEL =
  hostedAppChannel === "latest" || hostedAppChannel === "nightly" ? hostedAppChannel : null;
export const HOSTED_APP_CHANNEL_LABEL = resolveHostedAppChannelLabel(HOSTED_APP_CHANNEL);
export const APP_BASE_NAME =
  injectedDesktopAppBranding?.baseName ?? resolveProductIdentity(buildProductProfile).baseName;
export const APP_STAGE_LABEL =
  injectedDesktopAppBranding?.stageLabel ??
  resolveWebAppStageLabel({
    hostedAppChannel: HOSTED_APP_CHANNEL,
    development: import.meta.env.DEV,
  });
export const APP_DISPLAY_NAME =
  injectedDesktopAppBranding?.displayName ??
  formatAppDisplayName({ baseName: APP_BASE_NAME, stageLabel: APP_STAGE_LABEL });
export const APP_VERSION = import.meta.env.APP_VERSION || "0.0.0";
export const DESKTOP_DOWNLOAD_URL = "https://t3.codes/download";
// Redirects to the App Store or Google Play to match the phone that opens it.
export const MOBILE_APP_URL = "https://t3.codes/mobile";

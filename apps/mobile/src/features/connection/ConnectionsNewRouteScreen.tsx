import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { useMessages, T, useGT } from "gt-react-native";
import { Button } from "../../components/ui/Button";
import { RaisedSurface } from "../../components/ui/RaisedSurface";
import { ListRow } from "../../components/ui/ListRow";
import * as Dialog from "../../components/ui/Dialog";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { useAuth } from "@clerk/expo";
import { CameraView, useCameraPermissions } from "expo-camera";
import * as Haptics from "expo-haptics";
import {
  StackActions,
  useIsFocused,
  useNavigation,
  type StaticScreenProps,
} from "@react-navigation/native";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useAtomValue } from "@effect/atom-react";
import { useEffect, useRef, useState } from "react";
import { Linking, Pressable, StyleSheet, View } from "react-native";
import Svg, { Path } from "react-native-svg";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { cn } from "../../lib/cn";
import { useUniwindTheme } from "../../lib/useUniwindTheme";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { AppText as Text, AppTextInput, type AppTextInputProps } from "../../components/ui/AppText";
import { FrostedCutout } from "../../components/ui/FrostedCutout";
import { buildPairingUrl, extractPairingUrlFromQrPayload, parsePairingUrl } from "./pairing";
import { useRemoteConnections } from "../../state/use-remote-environment-registry";
import { SymbolView } from "../../components/ui/AppSymbol";
import { hasCloudPublicConfig } from "../cloud/publicConfig";
import { CloudEnvironmentRows } from "./CloudEnvironmentRows";
import {
  autoConnectReport,
  devAutoConnectAttemptAtom,
  pairingLinksAllowed,
} from "./devAutoConnect";
import { linkedEnvironmentPrefillAtom } from "./linkedEnvironmentPrefill";
import { splitEnvironmentSections } from "./environmentSections";
import { leaveSettingsPage } from "../settings/settings-navigation";
import { workspaceHasColumns } from "../layout/workspace/workspace-selection-store";
import { openAccount } from "../layout/account-presentation";

type ConnectionsNewRouteParams = {
  readonly mode?: string;
  readonly pairingUrl?: string;
  readonly autoConnect?: string;
  readonly routeFor?: EnvironmentId;
  /** A linked machine this app chose to pair with; its details come from app state, never the link. */
  readonly linked?: string;
};

export function ConnectionsNewRouteScreen({
  route,
}: StaticScreenProps<ConnectionsNewRouteParams | undefined>) {
  const params = route.params ?? {};
  // Store builds ignore the prefill so a link can never supply an attacker-chosen host and token.
  const routePairingUrl = pairingLinksAllowed() ? (params.pairingUrl?.trim() ?? "") : "";
  const known = useAtomValue(linkedEnvironmentPrefillAtom);
  const linked = known !== null && known.environmentId === params.linked ? known : null;
  const Form = hasCloudPublicConfig() && params.mode !== "direct" ? CloudPairingForm : PairingForm;
  // A new prefill link replaces whatever the form held.
  return (
    <Form
      key={`${routePairingUrl}:${linked?.environmentId ?? ""}`}
      routePairingUrl={routePairingUrl}
      routeFor={params.routeFor ?? linked?.environmentId}
      linked={linked}
    />
  );
}

type PairingFormProps = {
  readonly routePairingUrl: string;
  readonly routeFor: EnvironmentId | undefined;
  readonly linked: { readonly label: string; readonly host: string | null } | null;
};

function CloudPairingForm(props: PairingFormProps) {
  const { isLoaded, isSignedIn } = useAuth({ treatPendingAsSignedOut: false });
  return (
    <PairingForm
      {...props}
      account={isSignedIn ? "signed-in" : isLoaded ? "signed-out" : "loading"}
    />
  );
}

function PairingForm({
  routePairingUrl,
  routeFor,
  linked,
  account,
}: PairingFormProps & { readonly account?: "loading" | "signed-in" | "signed-out" }) {
  const m = useMessages();
  const gt = useGT();
  const { connectionPairingUrl, onChangeConnectionPairingUrl, onConnectPress } =
    useRemoteConnections();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const [initialPairing] = useState(() => parsePairingUrl(routePairingUrl || connectionPairingUrl));
  const [hostInput, setHostInput] = useState(linked?.host ?? initialPairing.host);
  const [codeInput, setCodeInput] = useState(initialPairing.code);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  // The user's own edit or submit dismisses the dev auto-connect report.
  const [ownAttempt, setOwnAttempt] = useState(false);
  const autoConnect = autoConnectReport(
    useAtomValue(devAutoConnectAttemptAtom),
    routePairingUrl,
    ownAttempt,
  );
  const connecting = isSubmitting || autoConnect.connecting;
  const pairingConnectionError = submitError ?? autoConnect.error;
  const [cameraPermission, requestCameraPermission] = useCameraPermissions();
  const screenFocused = useIsFocused();
  const mountedRef = useRef(true);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- records unmount so a pairing that settles after this form is gone does not update or navigate
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const [scannerLocked, setScannerLocked] = useState(false);
  const showSignIn = account === "signed-out" || account === "loading";
  const signInFirst = showSignIn && !routeFor && !routePairingUrl;
  // Wait for a tap when sign-in comes first, and park the camera after a good scan.
  const [scannerPaused, setScannerPaused] = useState(signInFirst);
  const cameraActive = cameraPermission?.granted === true && screenFocused && !scannerPaused;

  const headerIconColor = useUniwindTheme()["--color-icon"];

  const connectDisabled = connecting || hostInput.trim().length === 0;

  const clearError = () => {
    setSubmitError(null);
    setOwnAttempt(true);
  };

  const handleHostChange = (value: string) => {
    const pairing = parsePairingUrl(value);
    if (pairing.code) {
      setHostInput(pairing.host);
      setCodeInput(pairing.code);
    } else {
      setHostInput(value);
    }
    clearError();
  };

  const handleCodeChange = (value: string) => {
    setCodeInput(value);
    clearError();
  };

  const handleScanPress = async () => {
    const permission = await requestCameraPermission();
    if (permission.granted) {
      setScannerPaused(false);
      return;
    }
    if (permission.canAskAgain) return;
    Dialog.alert(
      gt`Camera access needed`,
      gt`Camera access was denied for this app. Open Settings to enable it.`,
      [
        { text: gt`Cancel`, style: "cancel" },
        { text: gt`Open Settings`, onPress: () => void Linking.openSettings() },
      ],
    );
  };

  const handleQrScan = ({ data }: { readonly data: string }) => {
    if (scannerLocked) {
      return;
    }

    setScannerLocked(true);

    try {
      const pairingUrl = extractPairingUrlFromQrPayload(data);
      const { host, code } = parsePairingUrl(pairingUrl);
      setHostInput(host);
      setCodeInput(code);
      onChangeConnectionPairingUrl(pairingUrl);
      setScannerPaused(true);
      setScannerLocked(false);
    } catch (error) {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      Dialog.alert(
        gt`Invalid QR code`,
        error instanceof Error
          ? (errorDisplayMessage(error, m) ?? error.message)
          : gt`Scanned QR code was not recognized.`,
      );
      setTimeout(() => {
        setScannerLocked(false);
      }, 600);
    }
  };

  const handleSubmit = async () => {
    const pairingUrl = buildPairingUrl(hostInput, codeInput);
    setOwnAttempt(true);
    setSubmitError(null);
    setIsSubmitting(true);
    onChangeConnectionPairingUrl(pairingUrl);
    const outcome = await onConnectPress(pairingUrl, routeFor);
    if (!mountedRef.current) return;
    setIsSubmitting(false);
    setSubmitError(outcome.error);
    if (!navigation.isFocused()) return;
    void Haptics.notificationAsync(
      outcome.ok
        ? Haptics.NotificationFeedbackType.Success
        : Haptics.NotificationFeedbackType.Error,
    );
    if (outcome.ok) {
      // Replacing with Home would nest it inside any sheet below; return to the opener.
      if (!navigation.canGoBack()) {
        navigation.dispatch(StackActions.replace("Home"));
      } else {
        // Added from the Settings list, the new environment shows on Environments.
        leaveSettingsPage(navigation, workspaceHasColumns(), "SettingsEnvironments");
      }
    }
  };

  const signIn = showSignIn ? (
    <View className="gap-2">
      <Button
        fullWidth
        tone="primary"
        label={gt`Sign in to ${{ product: "T3 Connect" }}`}
        disabled={account === "loading"}
        onPress={openAccount}
      />
      <Text className="px-2 text-center text-sm leading-normal text-foreground-muted">
        {gt`Connect to all your computers automatically.`}
      </Text>
    </View>
  ) : null;

  return (
    <SettingsScreen
      title={linked ? gt`Connect to ${{ environment: linked.label }}` : gt`Add environment`}
      actions={[
        {
          accessibilityLabel: connecting
            ? gt({ context: "connection status" })`Connecting`
            : gt`Add environment`,
          loading: connecting,
          icon: "checkmark",
          tintColor: headerIconColor,
          disabled: connectDisabled,
          onPress: () => {
            void handleSubmit();
          },
        },
      ]}
    >
      <ScrollView
        nestedScrollEnabled
        contentInsetAdjustmentBehavior="automatic"
        automaticallyAdjustKeyboardInsets
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerStyle={{
          paddingHorizontal: 16,
          paddingTop: signInFirst ? 16 : 4,
          paddingBottom: Math.max(insets.bottom, 18) + 18,
        }}
      >
        <View collapsable={false} className="gap-6.5">
          {signInFirst ? signIn : null}
          <PairingScanCard
            compact={signInFirst}
            cameraActive={cameraActive}
            onScan={handleQrScan}
            onScanPress={() => void handleScanPress()}
          />

          <View collapsable={false} className="gap-2">
            <Text className="px-4 text-sm font-t3-medium text-foreground-muted">
              {gt`Or enter the address and code`}
            </Text>
            <RaisedSurface
              collapsable={false}
              className={cn(
                "overflow-hidden",
                pairingConnectionError && "border-danger-foreground",
              )}
            >
              <PairingInputRow
                label={gt`Address`}
                keyboardType="url"
                placeholder="192.168.1.100:3773"
                value={hostInput}
                onChangeText={handleHostChange}
              />
              <View className="ml-4 border-t-hairline border-border-subtle" />
              <PairingInputRow
                label={gt({ context: "pairing code field" })`Code`}
                monospace
                placeholder={gt`Pairing code`}
                returnKeyType="go"
                value={codeInput}
                onChangeText={handleCodeChange}
                onSubmitEditing={() => {
                  if (!connectDisabled) void handleSubmit();
                }}
              />
            </RaisedSurface>
            <Text
              accessibilityLiveRegion="polite"
              className={cn(
                "px-4 text-sm leading-normal",
                pairingConnectionError ? "text-danger-foreground" : "text-foreground-muted",
              )}
            >
              {pairingConnectionError ??
                (linked
                  ? gt`Create a pairing code on ${{ environment: linked.label }}, in its Settings → Sharing & access or with \`t3 auth pairing create\`, and enter it here.`
                  : gt`For machines on your local network or tailnet. The machine keeps its own provider credentials.`)}
            </Text>
          </View>

          {account === "signed-in" ? <T3ConnectSection /> : null}
          {!signInFirst ? signIn : null}
        </View>
      </ScrollView>
    </SettingsScreen>
  );
}

const SCAN_CARD_HEIGHT = 250;
const SCAN_RETICLE_SIZE = 150;
const SCAN_RETICLE_TOP = 36;
const SCAN_RETICLE_RADIUS = 28;

function PairingScanCard(props: {
  readonly compact: boolean;
  readonly cameraActive: boolean;
  readonly onScan: (result: { readonly data: string }) => void;
  readonly onScanPress: () => void;
}) {
  const gt = useGT();
  const { themeAppearance, themeVariables } = useAppearancePreferences();
  const light = themeAppearance === "light";
  const hint = gt`On desktop, open Sharing & access or run ${{ command: "t3 pair" }}.`;
  if (props.compact && !props.cameraActive) {
    return (
      <RaisedSurface className="overflow-hidden">
        <ListRow
          icon="qrcode.viewfinder"
          label={gt`Scan QR code`}
          description={hint}
          onPress={props.onScanPress}
        />
      </RaisedSurface>
    );
  }
  // The camera needs a fixed tone over a live picture. At rest the card is an ordinary surface.
  const overCamera = light ? "text-black/70" : "text-white/80";
  return (
    <RaisedSurface>
      <Pressable
        accessibilityRole={props.cameraActive ? undefined : "button"}
        accessibilityLabel={props.cameraActive ? undefined : gt`Scan QR code`}
        disabled={props.cameraActive}
        onPress={props.onScanPress}
        className="overflow-hidden rounded-[20px] active:opacity-70"
        style={{ height: SCAN_CARD_HEIGHT }}
      >
        {props.cameraActive ? (
          <>
            <CameraView
              active
              barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
              onBarcodeScanned={props.onScan}
              style={StyleSheet.absoluteFill}
            />
            <FrostedCutout
              cutoutTop={SCAN_RETICLE_TOP}
              cutoutWidth={SCAN_RETICLE_SIZE}
              cutoutHeight={SCAN_RETICLE_SIZE}
              cutoutRadius={SCAN_RETICLE_RADIUS}
              appearance={light ? "light" : "dark"}
            />
          </>
        ) : null}

        <View
          pointerEvents="none"
          className="absolute inset-x-0 items-center gap-3.5"
          style={{ top: SCAN_RETICLE_TOP }}
        >
          <View
            className="items-center justify-center gap-2"
            style={{ height: SCAN_RETICLE_SIZE, width: SCAN_RETICLE_SIZE }}
          >
            <ScanReticle
              color={
                props.cameraActive
                  ? light
                    ? "rgba(0, 0, 0, 0.7)"
                    : "rgba(255, 255, 255, 0.8)"
                  : themeVariables["--color-primary"]
              }
            />
            {props.cameraActive ? null : (
              <>
                <SymbolView
                  name="qrcode.viewfinder"
                  size={40}
                  tintColorClassName="accent-icon"
                  type="monochrome"
                  weight="light"
                />
                <Text className="font-t3-medium text-sm text-foreground">
                  <T>Tap to scan</T>
                </Text>
              </>
            )}
          </View>
          <Text
            className={cn(
              "px-4 text-center text-sm",
              props.cameraActive ? overCamera : "text-foreground-muted",
            )}
          >
            {hint}
          </Text>
        </View>
      </Pressable>
    </RaisedSurface>
  );
}

/** A viewfinder's four corners, drawn on the same radius as the clear part of the camera view. */
function ScanReticle(props: { readonly color: string }) {
  const size = SCAN_RETICLE_SIZE;
  const edge = 1.5;
  const radius = SCAN_RETICLE_RADIUS - edge;
  const reach = SCAN_RETICLE_RADIUS + 12;
  const far = size - edge;
  const arc = `A${radius} ${radius} 0 0 1`;
  return (
    <Svg
      accessibilityElementsHidden
      width={size}
      height={size}
      style={{ position: "absolute", left: 0, top: 0 }}
    >
      <Path
        d={[
          `M${edge} ${reach}V${SCAN_RETICLE_RADIUS}${arc} ${SCAN_RETICLE_RADIUS} ${edge}H${reach}`,
          `M${size - reach} ${edge}H${size - SCAN_RETICLE_RADIUS}${arc} ${far} ${SCAN_RETICLE_RADIUS}V${reach}`,
          `M${far} ${size - reach}V${size - SCAN_RETICLE_RADIUS}${arc} ${size - SCAN_RETICLE_RADIUS} ${far}H${size - reach}`,
          `M${reach} ${far}H${SCAN_RETICLE_RADIUS}${arc} ${edge} ${size - SCAN_RETICLE_RADIUS}V${size - reach}`,
        ].join("")}
        fill="none"
        stroke={props.color}
        strokeLinecap="round"
        strokeWidth={3}
      />
    </Svg>
  );
}

function T3ConnectSection() {
  const { connectedEnvironments, onSetEnvironmentEnabled, onRemoveEnvironmentPress } =
    useRemoteConnections();
  const { connectedCloudEnvironments } = splitEnvironmentSections({
    connectedEnvironments,
    cloudEnvironments: null,
  });

  return (
    <View collapsable={false} className="gap-2">
      <Text className="px-4 text-sm font-t3-medium text-foreground-muted">
        <T>Or use the managed relay</T>
      </Text>
      <CloudEnvironmentRows
        connectedCloudEnvironments={connectedCloudEnvironments}
        onSetEnvironmentEnabled={onSetEnvironmentEnabled}
        onRemoveEnvironment={onRemoveEnvironmentPress}
        showHeader={false}
      />
    </View>
  );
}

function PairingInputRow({
  label,
  monospace = false,
  ...inputProps
}: Omit<AppTextInputProps, "accessibilityLabel" | "className"> & {
  readonly label: string;
  readonly monospace?: boolean;
}) {
  return (
    <View collapsable={false} className="min-h-[48px] flex-row items-center gap-3 px-4">
      <Text
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        className="min-w-24 shrink-0 text-base leading-[23px] text-foreground"
      >
        {label}
      </Text>
      <AppTextInput
        {...inputProps}
        accessibilityLabel={label}
        autoCapitalize="none"
        autoCorrect={false}
        lineBreakModeIOS="middle"
        textAlignVertical="center"
        className={cn(
          "min-h-[48px] flex-1 self-stretch rounded-none border-0 bg-transparent p-0 text-base leading-[23px]",
          monospace && "font-mono tabular-nums tracking-[0.08em]",
        )}
      />
    </View>
  );
}

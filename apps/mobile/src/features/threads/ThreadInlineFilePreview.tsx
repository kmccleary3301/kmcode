import { RaisedSurface } from "../../components/ui/RaisedSurface";
import { RegistryContext, useAtomMount } from "@effect/atom-react";
import { useIsFocused } from "@react-navigation/native";
import { formatAttachmentSize } from "@t3tools/client-runtime/state/attachments";
import { useFormattingLocale } from "../../i18n/formattingLocale";
import { AudioTransport } from "../../components/AudioTransport";
import { useMediaPreview } from "../../lib/useMediaPreview";
import { useShownValue } from "../../lib/useShownValue";
import { useGT, useMessages } from "gt-react-native";
import { useContext, useState } from "react";
import { Pressable, View } from "react-native";
import type { FilePreviewSource } from "../../components/ui/FilePreviewModal";
import * as Effect from "effect/Effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { localAttachmentPreviewAtom } from "../../lib/localAttachmentPreview";
import { filePreviewKey } from "../../lib/filePreviewGallery";
import { PierreEntryIcon } from "../../components/PierreEntryIcon";
import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { useImageAssetUrlState, useRefreshAssetUrlSuccess } from "../../state/assets";
import { ThreadMediaRetainContext, ThreadMediaVisibleContext } from "./ThreadMarkdownVideo";
import { usePlaybackAudioPlayer } from "../voice-input/usePlaybackAudioPlayer";

type PreviewProps = {
  readonly source: FilePreviewSource;
  readonly sizeBytes?: number;
  readonly voiceDuration?: number | null;
  readonly draft?: boolean;
  readonly visible?: boolean;
  readonly onOpen?: () => void;
  readonly onPlaybackStart?: () => void;
  readonly onLongPress?: () => void;
};

function FileCardHeader(props: PreviewProps) {
  const gt = useGT();
  const messages = useMessages();
  const locale = useFormattingLocale();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={gt`Open ${{ name: props.source.name }}`}
      onPress={props.onOpen}
      onLongPress={props.onLongPress}
      className="h-14 flex-row items-center gap-2 px-3 pt-2 active:bg-subtle"
    >
      <View className="size-10 shrink-0 items-center justify-center rounded-lg bg-subtle">
        <PierreEntryIcon path={props.source.name ?? "file"} kind="file" size={22} />
      </View>
      <View className="min-w-0 flex-1">
        <Text className="text-sm font-t3-medium text-foreground" numberOfLines={1}>
          {props.source.name}
        </Text>
        <Text className="text-xs text-foreground-muted" numberOfLines={1}>
          {props.sizeBytes !== undefined
            ? gt`Audio · ${{ size: formatAttachmentSize(props.sizeBytes, messages, locale) }}`
            : gt`Audio`}
        </Text>
      </View>
      <SymbolView name="chevron.right" size={12} tintColorClassName="accent-foreground-muted" />
    </Pressable>
  );
}

function VisibleFilePreview(
  props: PreviewProps & { readonly onPlaybackActivityChange?: (active: boolean) => void },
) {
  // Each mounted preview owns its source; feed streaming must not restart a fetch or player.
  const [source] = useState(props.source);
  const resource = "resource" in source ? source.resource : null;
  const environmentId = "environmentId" in source ? source.environmentId : null;
  const refresh = useRefreshAssetUrlSuccess(environmentId, resource);
  const asset = useImageAssetUrlState(environmentId, resource);
  const preview = useShownValue(
    filePreviewKey(source),
    useMediaPreview(resource && asset._tag === "Success" ? asset.url : null, "audio"),
  );
  const registry = useContext(RegistryContext);
  const local = localAttachmentPreviewAtom("attachment" in source ? source.attachment : null);
  useAtomMount(local);
  const resolveUri = () => {
    if ("attachment" in source) {
      return Effect.runPromise(
        AtomRegistry.getResult(registry, local, { suspendOnWaiting: true }),
      ).then(({ uri }) => ({ url: uri }));
    }
    return "uri" in source ? Promise.resolve({ url: source.uri }) : refresh();
  };
  const revisioned =
    resource?._tag === "media-file" ||
    resource?._tag === "workspace-file" ||
    resource?._tag === "draft-workspace-file";
  const playback = usePlaybackAudioPlayer({
    resolveUri,
    revisioned,
    onPlaybackStart: props.onPlaybackStart,
    onPlaybackActivityChange: props.onPlaybackActivityChange,
  });
  const open = () => {
    playback.pause();
    props.onOpen?.();
  };
  const voice = props.voiceDuration != null;
  return (
    <>
      {!voice ? <FileCardHeader {...props} onOpen={open} /> : null}
      <AudioTransport
        playback={playback}
        duration={preview?.duration ?? props.voiceDuration ?? 0}
        peaks={preview?.peaks}
        onOpen={voice && props.onOpen ? open : undefined}
        onLongPress={props.onLongPress}
      />
    </>
  );
}

export function ThreadInlineFilePreview(props: PreviewProps) {
  const visible = useContext(ThreadMediaVisibleContext);
  const focused = useIsFocused();
  const retainRow = useContext(ThreadMediaRetainContext);
  // Unmounting disposes the native player, so a started player stays mounted off-screen
  // (and its feed row out of recycling) until it finishes or fails. Leaving the screen
  // disposes it, so the latch resets too; the feed drops its row pin on blur itself.
  const [playbackActive, setPlaybackActive] = useState(false);
  if (!focused && playbackActive) setPlaybackActive(false);
  const onPlaybackActivityChange = (active: boolean) => {
    setPlaybackActive(active);
    retainRow(active);
  };
  const player =
    focused && (props.draft || props.visible || visible || playbackActive) ? (
      <VisibleFilePreview
        key={filePreviewKey(props.source)}
        {...props}
        onPlaybackActivityChange={onPlaybackActivityChange}
      />
    ) : null;
  const voice = props.voiceDuration != null;
  return (
    <RaisedSurface
      className={
        voice ? "self-start overflow-hidden rounded-[24px]" : "my-1 overflow-hidden rounded-2xl"
      }
      style={{ width: voice ? (props.draft ? 238 : 264) : 280, maxWidth: "100%" }}
    >
      {player ?? (
        <>
          {!voice ? <FileCardHeader {...props} /> : null}
          <View className="h-16" />
        </>
      )}
    </RaisedSurface>
  );
}

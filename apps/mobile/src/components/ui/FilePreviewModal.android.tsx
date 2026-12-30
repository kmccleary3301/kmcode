import { T, useGT } from "gt-react-native";

import { Button } from "./Button";
import * as Dialog from "./Dialog";
import { useEffect, useEffectEvent } from "react";
import { Modal, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { openAttachmentInViewer } from "../../lib/attachmentDownload";
import { useRefreshAssetUrl } from "../../state/assets";
import { useMediaActions } from "../../state/mediaActions";
import type {
  FilePreviewImage,
  FilePreviewModalProps,
  FilePreviewViewerProps,
  ResolvedFilePreviewDocument,
} from "./FilePreviewModal.types";
import { FilePreviewSession } from "./FilePreviewSession";
import { ImageViewer } from "./ImageViewer";
import { MediaPreviewHeader } from "../MediaPreviewHeader";

export type {
  FilePreviewItem,
  FilePreviewSource,
  ResolvedFilePreviewSource,
} from "./FilePreviewModal.types";
import { PdfPreview } from "../PdfPreview";
import { SheetHeader } from "./SheetHeader";
import { AppText as Text } from "./AppText";

function PdfDocumentPreview(props: {
  readonly source: ResolvedFilePreviewDocument;
  readonly onRequestClose: () => void;
  readonly onOpenError?: (error: unknown) => void;
  readonly onAttachFile?: FilePreviewViewerProps["onAttachFile"];
}) {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const media = useMediaActions(props.source.actionsSource, props.onRequestClose, {
    onAttachFile: props.onAttachFile,
  });
  const remote =
    props.source.actionsSource && "resource" in props.source.actionsSource
      ? props.source.actionsSource
      : null;
  const refreshAssetUrl = useRefreshAssetUrl(
    remote?.environmentId ?? null,
    remote?.resource ?? null,
  );
  const save = media.actions.find((action) => action.id === "save");
  const addToChat = media.actions.find((action) => action.id === "add-to-chat");
  return (
    <Modal
      animationType="slide"
      onRequestClose={props.onRequestClose}
      statusBarTranslucent
      navigationBarTranslucent
    >
      <View
        className="flex-1 bg-card"
        style={{ paddingTop: insets.top, paddingBottom: insets.bottom }}
      >
        <SheetHeader
          presentation="inline"
          title={props.source.name ?? gt`PDF`}
          onClose={props.onRequestClose}
          actions={[
            ...(addToChat
              ? [
                  {
                    accessibilityLabel: addToChat.title,
                    icon: "plus.bubble" as const,
                    disabled: addToChat.disabled,
                    onPress: addToChat.run,
                  },
                ]
              : []),
            ...(save
              ? [
                  {
                    accessibilityLabel: gt`Save or share`,
                    icon: "square.and.arrow.up" as const,
                    disabled: save.disabled,
                    loading: media.sharing,
                    onPress: () => void save.run(),
                  },
                ]
              : []),
          ]}
        />
        <PdfPreview
          uri={props.source.uri}
          {...(remote
            ? {
                refreshUri: async () => {
                  const url = await refreshAssetUrl();
                  return url ? url + (props.source.srcFragment ?? "") : null;
                },
              }
            : {})}
          onNotPdf={
            props.source.webLink
              ? (error) => {
                  props.onOpenError?.(error);
                  props.onRequestClose();
                }
              : undefined
          }
        />
      </View>
    </Modal>
  );
}

function DocumentPreview(props: {
  readonly source: ResolvedFilePreviewDocument;
  readonly onRequestClose: () => void;
  readonly onOpenError?: (error: unknown) => void;
}) {
  const gt = useGT();
  const { uri, name } = props.source;
  const onRequestClose = useEffectEvent(props.onRequestClose);
  const onOpenError = useEffectEvent((error: unknown) => {
    if (props.onOpenError) props.onOpenError(error);
    else
      Dialog.alert(
        gt`Could not open document`,
        gt`A compatible viewer must be installed. Check your connection and try again.`,
      );
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opens the attachment in an external viewer and aborts the open on cleanup
  useEffect(() => {
    const controller = new AbortController();
    const input = {
      uri,
      attachment: {
        name: name ?? "Document",
        mimeType:
          props.source.mimeType ??
          (props.source.kind === "pdf" ? "application/pdf" : "application/octet-stream"),
      },
      signal: controller.signal,
      webLink: props.source.webLink,
    };
    const opened = openAttachmentInViewer(input);
    void opened
      .catch((error: unknown) => {
        if (!controller.signal.aborted) onOpenError(error);
      })
      .finally(() => {
        if (!controller.signal.aborted) onRequestClose();
      });
    return () => controller.abort();
  }, [uri, name, props.source.mimeType, props.source.kind, props.source.webLink]);
  return (
    <Modal transparent animationType="fade" onRequestClose={props.onRequestClose}>
      <View className="flex-1 items-center justify-center bg-backdrop p-6">
        <View className="w-full max-w-sm gap-4 rounded-2xl bg-sheet-solid p-6">
          <Text className="font-t3-medium text-foreground">
            <T>Opening document…</T>
          </Text>
          <Text className="text-foreground-muted" numberOfLines={2}>
            {name ?? gt`Document`}
          </Text>
          <View className="items-end">
            <Button label={gt`Cancel`} tone="text" onPress={props.onRequestClose} />
          </View>
        </View>
      </View>
    </Modal>
  );
}

function ImagePreviewHeader(
  props: Pick<FilePreviewViewerProps, "onAttachFile" | "onRequestClose"> & {
    readonly image: FilePreviewImage | undefined;
    /** The picture the reader swiped away from. Its name leaves before this one's shows. */
    readonly lastImage: FilePreviewImage | undefined;
  },
) {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const mediaActions = useMediaActions(props.image?.actionsSource, props.onRequestClose, {
    keepSavingAfterClose: true,
    onAttachFile: props.onAttachFile,
  });
  return (
    <View className="bg-black/85" style={{ paddingTop: insets.top }}>
      <MediaPreviewHeader
        title={props.image?.name ?? gt`Image`}
        lastTitle={props.lastImage?.name}
        media={mediaActions}
        showsSave
        closeAccessibilityLabel={gt`Close image`}
        onClose={props.onRequestClose}
      />
    </View>
  );
}

function AndroidFilePreview(props: FilePreviewViewerProps) {
  const { source } = props;
  if (source.kind === "pdf") return <PdfDocumentPreview {...props} source={source} />;
  if (source.kind !== "image") return <DocumentPreview {...props} source={source} />;
  return (
    <ImageViewer
      images={source.images}
      initialIndex={source.selectedIndex}
      onRequestClose={props.onRequestClose}
      renderHeader={(index, close, last) => (
        // Keyed by page so swiping away clears the busy state and aborts pending share preparation.
        <ImagePreviewHeader
          key={index}
          image={source.images[index]}
          lastImage={last === undefined ? undefined : source.images[last]}
          onRequestClose={close}
          onAttachFile={props.onAttachFile}
        />
      )}
    />
  );
}

/** Shows images, PDFs and documents full screen. */
export function FilePreviewModal(props: FilePreviewModalProps) {
  return <FilePreviewSession {...props} Viewer={AndroidFilePreview} />;
}

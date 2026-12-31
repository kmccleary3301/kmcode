import { Image as ExpoImage } from "expo-image";
import { useGT } from "gt-react-native";
import { useEffect, useState, type ReactNode } from "react";
import { StyleSheet } from "react-native";

import { assetImageSource } from "../../lib/assetImageSource";
import { MOBILE_MOTION } from "../../lib/designTokens";
import { nativeSvgPreviewUri } from "../../lib/svgDataUrl";
import { useAssetUrlState } from "../../state/assets";
import { AppText as Text } from "./AppText";
import type { FilePreviewImage } from "./FilePreviewModal.types";
import { MediaViewer, ViewerFrame, type Size, type ViewerPageProps } from "./MediaViewer";

function ViewerPicture(props: {
  readonly uri: string;
  readonly image: FilePreviewImage;
  readonly fileRevision: string | undefined;
  readonly sharp: boolean;
  readonly eases: boolean;
  readonly onSize: (size: Size) => void;
  readonly onShown: () => void;
  readonly onError: () => void;
}) {
  const { asset } = props.image;
  const uri = nativeSvgPreviewUri(props.uri);
  const source = asset
    ? assetImageSource(asset.environmentId, asset.resource, uri, props.fileRevision)
    : { uri };
  return (
    <>
      <ExpoImage
        source={source}
        cachePolicy="memory-disk"
        contentFit="contain"
        transition={props.eases ? MOBILE_MOTION.adjust : 0}
        style={StyleSheet.absoluteFill}
        accessibilityLabel={props.image.name}
        onLoad={(event) => props.onSize(event.source)}
        onDisplay={props.onShown}
        onError={props.onError}
      />
      {props.sharp ? (
        <ExpoImage
          source={source}
          cachePolicy="disk"
          allowDownscaling={false}
          contentFit="contain"
          style={StyleSheet.absoluteFill}
        />
      ) : null}
    </>
  );
}

function PicturePage(props: { readonly image: FilePreviewImage; readonly page: ViewerPageProps }) {
  const gt = useGT();
  const { image, page } = props;
  const { index, twin, onReady } = page;
  // The page already loads this picture, so its address and its pixels are on the phone.
  const known = useAssetUrlState(image.asset?.environmentId ?? null, image.asset?.resource ?? null);
  const knownUri = image.asset && known._tag === "Success" ? known.url : undefined;
  const [failed, setFailed] = useState<readonly string[]>([]);
  const uri = [knownUri, image.uri].find((next) => next !== undefined && !failed.includes(next));
  const [loadedSize, setSize] = useState<Size | null>(null);
  const [loaded, setShown] = useState(false);
  const size = twin ?? loadedSize;
  const shown = loaded || twin !== null;
  const missing = image.failed === true || (image.uri !== undefined && uri === undefined);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the flight starts once the picture is drawn in its final box, which React commits first
  useEffect(() => {
    if (missing || (shown && size)) onReady(index, size);
  }, [index, missing, onReady, shown, size]);

  return (
    <ViewerFrame
      page={page}
      size={size}
      drawn={uri !== undefined || twin !== null}
      shown={shown}
      missing={
        missing ? (
          <Text className="px-8 text-center text-base text-white/70">
            {gt`This image could not be loaded`}
          </Text>
        ) : undefined
      }
    >
      {uri === undefined ? null : (
        <ViewerPicture
          uri={uri}
          image={image}
          fileRevision={known._tag === "Success" ? known.fileRevision : undefined}
          sharp={page.sharp}
          // The page is already open, or its small copy is, so there is something to fade from.
          eases={page.late || twin !== null}
          onSize={(next) => setSize((current) => current ?? next)}
          onShown={() => setShown(true)}
          onError={() => setFailed((current) => [...current, uri])}
        />
      )}
    </ViewerFrame>
  );
}

export function ImageViewer(props: {
  readonly images: readonly FilePreviewImage[];
  readonly initialIndex: number;
  readonly renderHeader: (index: number, close: () => void, last: number | undefined) => ReactNode;
  readonly onRequestClose: () => void;
}) {
  const { images } = props;
  return (
    <MediaViewer
      items={images}
      initialIndex={props.initialIndex}
      renderPage={(page) => {
        const image = images[page.index];
        return image ? <PicturePage image={image} page={page} /> : null;
      }}
      renderHeader={props.renderHeader}
      onRequestClose={props.onRequestClose}
    />
  );
}

import { DMSans_400Regular } from "@expo-google-fonts/dm-sans/400Regular";
import { DMSans_700Bold } from "@expo-google-fonts/dm-sans/700Bold";
import { Asset } from "expo-asset";
import { File } from "expo-file-system";

async function readFace(moduleId: number) {
  const asset = await Asset.fromModule(moduleId).downloadAsync();
  if (!asset.localUri) throw new Error(`Missing bundled font: ${asset.name}`);
  return new File(asset.localUri).base64();
}

// The preview imports this module on demand. Share the reads across WebViews.
export const dmSansFaces = Promise.all([
  readFace(DMSans_400Regular),
  readFace(DMSans_700Bold),
]).then(([regular, bold]) => ({ regular, bold }));

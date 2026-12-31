const { withMainApplication } = require("expo/config-plugins");

// React Native resolves a view manager from the first package that has it, so the replacement
// `<Text>` manager in T3TextPackage must come before MainReactPackage.
const IMPORT = "import expo.modules.t3nativecontrols.T3TextPackage";
const IMPORT_ANCHOR = "import com.facebook.react.ReactHost\n";
const PACKAGES_ANCHOR = "PackageList(this).packages.apply {\n";

function insertAfter(contents, anchor, insertion) {
  const index = contents.indexOf(anchor);
  if (index === -1) {
    throw new Error(
      `withAndroidTextTypeface: could not find "${anchor.trim()}" in MainApplication — the Expo template changed; update the plugin anchors.`,
    );
  }
  const end = index + anchor.length;
  return contents.slice(0, end) + insertion + contents.slice(end);
}

function addTextPackage(contents) {
  if (contents.includes(IMPORT)) return contents;
  return insertAfter(
    insertAfter(contents, IMPORT_ANCHOR, `${IMPORT}\n`),
    PACKAGES_ANCHOR,
    "          // Added by withAndroidTextTypeface; must stay first.\n          add(0, T3TextPackage())\n",
  );
}

module.exports = function withAndroidTextTypeface(config) {
  return withMainApplication(config, (nextConfig) => {
    nextConfig.modResults.contents = addTextPackage(nextConfig.modResults.contents);
    return nextConfig;
  });
};
module.exports.addTextPackage = addTextPackage;

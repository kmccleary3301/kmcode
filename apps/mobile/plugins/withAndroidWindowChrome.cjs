const fs = require("node:fs");
const path = require("node:path");
const { withAndroidStyles, withDangerousMod } = require("expo/config-plugins");

// AppCompat draws a square 4dp slab against the edge of the screen. This one is round and thinner,
// stands clear of the edge, and reads on both light and dark themes.
const thumb = (inset) => `<?xml version="1.0" encoding="utf-8"?>
<inset xmlns:android="http://schemas.android.com/apk/res/android" android:${inset}="2dp">
  <shape android:shape="rectangle">
    <solid android:color="#80808080" />
    <corners android:radius="1.5dp" />
  </shape>
</inset>
`;

// The framework keeps its horizontal scroll view style private, so both start from the base widget.
const SCROLL_VIEWS = [
  {
    themeItem: "android:scrollViewStyle",
    style: "AppScrollView",
    thumbItem: "android:scrollbarThumbVertical",
    drawable: "scrollbar_thumb_vertical",
    scrollbars: "vertical",
    inset: "insetRight",
  },
  {
    themeItem: "android:horizontalScrollViewStyle",
    style: "AppHorizontalScrollView",
    thumbItem: "android:scrollbarThumbHorizontal",
    drawable: "scrollbar_thumb_horizontal",
    scrollbars: "horizontal",
    inset: "insetBottom",
  },
];

// Sheets are dialogs with their own window. With three-button navigation, Android would paint a
// band in the dialog's background color over the bottom of each one.
const CONTRAST_ITEM = "android:enforceNavigationBarContrast";

module.exports = function withAndroidWindowChrome(config) {
  config = withAndroidStyles(config, (config) => {
    const resources = config.modResults.resources;
    const others = (resources.style ?? []).filter(
      (style) => !SCROLL_VIEWS.some((view) => view.style === style.$?.name),
    );
    const theme = others.find((style) => style.$?.name === "AppTheme");
    if (theme) {
      const items = [
        ...SCROLL_VIEWS.map((view) => ({
          _: `@style/${view.style}`,
          $: { name: view.themeItem },
        })),
        { _: "false", $: { name: CONTRAST_ITEM } },
      ];
      theme.item = [
        ...(theme.item ?? []).filter(
          (item) => !items.some((added) => added.$.name === item.$?.name),
        ),
        ...items,
      ];
    }
    resources.style = [
      ...others,
      ...SCROLL_VIEWS.map((view) => ({
        $: { name: view.style, parent: "android:Widget" },
        item: [
          { _: view.scrollbars, $: { name: "android:scrollbars" } },
          { _: "5dp", $: { name: "android:scrollbarSize" } },
          { _: `@drawable/${view.drawable}`, $: { name: view.thumbItem } },
        ],
      })),
    ];
    return config;
  });

  return withDangerousMod(config, [
    "android",
    (config) => {
      const directory = path.join(
        config.modRequest.platformProjectRoot,
        "app/src/main/res/drawable",
      );
      fs.mkdirSync(directory, { recursive: true });
      for (const view of SCROLL_VIEWS) {
        fs.writeFileSync(path.join(directory, `${view.drawable}.xml`), thumb(view.inset));
      }
      return config;
    },
  ]);
};

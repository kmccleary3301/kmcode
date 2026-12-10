import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";

import { ModelPickerSidebar } from "./ModelPickerSidebar";

function renderSidebar(onAddProvider?: () => void) {
  return renderToStaticMarkup(
    <ModelPickerSidebar
      selectedInstanceId="favorites"
      onSelectInstance={() => {}}
      onFocusSearch={() => {}}
      instanceEntries={[]}
      showFavorites={false}
      showRecent={false}
      {...(onAddProvider === undefined ? {} : { onAddProvider })}
    />,
  );
}

describe("ModelPickerSidebar", () => {
  it("shows the add-provider action when the caller allows provider management", () => {
    expect(renderSidebar(() => {})).toContain('aria-label="Add provider"');
    expect(renderSidebar()).not.toContain('aria-label="Add provider"');
  });
});

import { ArrowDownIcon, ArrowUpIcon } from "lucide-react";

import { useClientSettings, useUpdateClientSettings } from "../../hooks/useSettings";
import {
  DEFAULT_SIDEBAR_ROW_LAYOUT,
  isDefaultSidebarRowLayout,
  moveSidebarRowItem,
  moveSidebarRowItemWithinLine,
  resolveSidebarRowLayout,
  SIDEBAR_ROW_ITEMS,
  SIDEBAR_ROW_LINES,
  storedSidebarRowLayout,
  type SidebarRowItemId,
  type SidebarRowLayout,
  type SidebarRowLine,
} from "../sidebar/sidebarRowLayout";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  DialogTrigger,
} from "../ui/dialog";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SettingResetButton, SettingsRow } from "./settingsLayout";
import { searchableSetting } from "./settingsSearch";

const LINE_LABELS: Record<SidebarRowLine, string> = {
  top: "Top line",
  middle: "Middle line",
  bottom: "Bottom line",
  hidden: "Hidden",
};

function itemLabel(id: SidebarRowItemId): string {
  return SIDEBAR_ROW_ITEMS.find((item) => item.id === id)?.label ?? "Sidebar item";
}

export function SidebarRowLayoutRow() {
  const updateClientSettings = useUpdateClientSettings();
  const layout = resolveSidebarRowLayout(
    useClientSettings((settings) => settings.sidebarRowLayout),
  );
  const isDefault = isDefaultSidebarRowLayout(layout);
  const reset = () =>
    void updateClientSettings({
      sidebarRowLayout: storedSidebarRowLayout(DEFAULT_SIDEBAR_ROW_LAYOUT),
    });
  const save = (next: SidebarRowLayout) =>
    void updateClientSettings({ sidebarRowLayout: storedSidebarRowLayout(next) });
  const setting = searchableSetting("sidebar-row-layout");

  return (
    <SettingsRow
      {...setting}
      description="Choose which details appear on each active thread card and where."
      resetAction={
        isDefault ? null : <SettingResetButton label="sidebar thread rows" onClick={reset} />
      }
      control={
        <Dialog>
          <DialogTrigger
            render={<Button type="button" variant="outline" size="sm" className="w-full sm:w-40" />}
          >
            Customize
          </DialogTrigger>
          <DialogPopup className="max-w-2xl">
            <DialogHeader>
              <DialogTitle>Sidebar thread rows</DialogTitle>
              <DialogDescription>
                Move details between lines, change their order, or hide them. Thread titles stay
                visible.
              </DialogDescription>
            </DialogHeader>
            <DialogPanel>
              <div className="space-y-5">
                {SIDEBAR_ROW_LINES.map((line) => (
                  <section key={line} aria-label={LINE_LABELS[line]}>
                    <h3 className="mb-2 text-xs font-semibold text-muted-foreground">
                      {LINE_LABELS[line]}
                    </h3>
                    <div className="space-y-1">
                      {layout[line].length === 0 ? (
                        <p className="rounded-md border border-dashed px-3 py-2 text-xs text-muted-foreground">
                          No items
                        </p>
                      ) : (
                        layout[line].map((id, index) => (
                          <div
                            key={id}
                            className="flex min-w-0 items-center gap-2 rounded-md border bg-card px-2 py-1.5"
                          >
                            <span className="min-w-0 flex-1 truncate text-sm">{itemLabel(id)}</span>
                            <div className="flex shrink-0 items-center gap-1">
                              <Button
                                type="button"
                                size="icon-xs"
                                variant="ghost"
                                aria-label={`Move ${itemLabel(id)} up`}
                                disabled={index === 0}
                                onClick={() => save(moveSidebarRowItemWithinLine(layout, id, -1))}
                              >
                                <ArrowUpIcon aria-hidden className="size-3.5" />
                              </Button>
                              <Button
                                type="button"
                                size="icon-xs"
                                variant="ghost"
                                aria-label={`Move ${itemLabel(id)} down`}
                                disabled={index === layout[line].length - 1}
                                onClick={() => save(moveSidebarRowItemWithinLine(layout, id, 1))}
                              >
                                <ArrowDownIcon aria-hidden className="size-3.5" />
                              </Button>
                              <Select
                                value={line}
                                data-layout-item={id}
                                onValueChange={(value) => {
                                  const destination = SIDEBAR_ROW_LINES.find(
                                    (line) => line === value,
                                  );
                                  if (!destination) return;
                                  save(
                                    moveSidebarRowItem(
                                      layout,
                                      id,
                                      destination,
                                      layout[destination].length,
                                    ),
                                  );
                                }}
                              >
                                <SelectTrigger
                                  size="sm"
                                  className="w-32"
                                  aria-label={`${itemLabel(id)} line`}
                                >
                                  <SelectValue>{LINE_LABELS[line]}</SelectValue>
                                </SelectTrigger>
                                <SelectPopup align="end" alignItemWithTrigger={false}>
                                  {SIDEBAR_ROW_LINES.map((option) => (
                                    <SelectItem
                                      key={option}
                                      value={option}
                                      disabled={id === "title" && option === "hidden"}
                                    >
                                      {LINE_LABELS[option]}
                                    </SelectItem>
                                  ))}
                                </SelectPopup>
                              </Select>
                            </div>
                          </div>
                        ))
                      )}
                    </div>
                  </section>
                ))}
              </div>
            </DialogPanel>
            <DialogFooter variant="bare">
              <Button type="button" variant="ghost" disabled={isDefault} onClick={reset}>
                Reset
              </Button>
              <DialogClose render={<Button type="button" />}>Done</DialogClose>
            </DialogFooter>
          </DialogPopup>
        </Dialog>
      }
    />
  );
}

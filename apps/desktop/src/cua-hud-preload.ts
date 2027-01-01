import { ipcRenderer } from "electron";
import { CUA_HUD_ACTION_CHANNEL, CUA_HUD_STATE_CHANNEL } from "./ipc/channels.ts";

interface CuaHudStatePayload {
  readonly phase?: string | undefined;
  readonly label?: string | undefined;
  readonly target?: string | undefined;
  readonly color?: string | undefined;
  readonly pulsing?: boolean | undefined;
  readonly canTakeOver?: boolean | undefined;
  readonly canStop?: boolean | undefined;
}

let latestState: CuaHudStatePayload | undefined;

const applyState = (state: CuaHudStatePayload) => {
  if (typeof state.phase === "string" && document.documentElement) {
    document.documentElement.dataset.phase = state.phase;
  }

  const dot = document.getElementById("dot");
  if (dot) {
    if (typeof state.phase === "string") dot.dataset.phase = state.phase;
    dot.dataset.pulsing = state.pulsing === true ? "true" : "false";
    if (typeof state.color === "string" && state.color.length > 0) {
      dot.style.backgroundColor = state.color;
    }
  }

  const status = document.getElementById("status");
  if (status && typeof state.label === "string") {
    status.textContent = state.label;
  }

  const target = document.getElementById("target");
  if (target) {
    const targetText = typeof state.target === "string" ? state.target.trim() : "";
    target.textContent = targetText;
    target.hidden = targetText.length === 0;
  }

  const takeover = document.getElementById("takeover") as HTMLButtonElement | null;
  if (takeover) {
    const disabled = state.canTakeOver === false;
    takeover.disabled = disabled;
    takeover.hidden = disabled;
  }

  const stop = document.getElementById("stop") as HTMLButtonElement | null;
  if (stop) {
    const disabled = state.canStop === false;
    stop.disabled = disabled;
    stop.hidden = disabled;
  }
};

ipcRenderer.on(CUA_HUD_STATE_CHANNEL, (_event, rawState: unknown) => {
  if (typeof rawState !== "object" || rawState === null) return;
  latestState = rawState as CuaHudStatePayload;
  if (document.readyState !== "loading") {
    applyState(latestState);
  }
});

window.addEventListener("DOMContentLoaded", () => {
  const send = (action: "takeover" | "stop") => ipcRenderer.send(CUA_HUD_ACTION_CHANNEL, action);

  document.getElementById("takeover")?.addEventListener("click", () => send("takeover"));
  document.getElementById("stop")?.addEventListener("click", () => send("stop"));
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      send("takeover");
    }
  });

  if (latestState !== undefined) {
    applyState(latestState);
  }
});

import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as DesktopCuaBridge from "../../cua/DesktopCuaBridgeServer.ts";
import * as IpcChannels from "../channels.ts";
import * as DesktopIpc from "../DesktopIpc.ts";

export const closeCuaLivePreview = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.CUA_LIVE_PREVIEW_CLOSE_CHANNEL,
  payload: Schema.Struct({
    reason: Schema.optionalKey(Schema.String),
  }),
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.cuaLivePreview.close")(function* ({ reason }) {
    const bridge = yield* Effect.serviceOption(DesktopCuaBridge.DesktopCuaBridge);
    if (Option.isSome(bridge) && bridge.value.closeLivePreview !== undefined) {
      yield* Effect.promise(() => bridge.value.closeLivePreview!(reason));
    }
  }),
});

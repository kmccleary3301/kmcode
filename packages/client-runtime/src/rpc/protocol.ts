import * as Effect from "effect/Effect";
import { RpcClient } from "effect/rpc";

import { WsRpcClientGroup } from "./clientGroup.ts";

export const makeWsRpcProtocolClient = RpcClient.make(WsRpcClientGroup);
type RpcClientFactory = typeof makeWsRpcProtocolClient;
export type WsRpcProtocolClient =
  RpcClientFactory extends Effect.Effect<infer Client, any, any> ? Client : never;

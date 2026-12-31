import * as Base64 from "effect/encoding/Base64";
import {
  APERTURE_EMBED_PROTOCOL,
  isApertureEmbedFrameMessage,
  isApertureEmbedRecord,
  type ApertureEmbedFrameMessage,
  type ApertureEmbedHostMessage,
} from "@t3tools/shared/apertureEmbed";

export const APERTURE_EMBED_WEBVIEW_BASE_URL = "http://aperture-host.invalid/";
const MAX_FRAME_MESSAGE_LENGTH = 4 * 1024 * 1024;

function withoutFragment(url: string): string {
  return url.split("#", 1)[0] ?? url;
}

function scriptString(value: string): string {
  return (JSON.stringify(value) ?? '""')
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

function htmlAttribute(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

export function apertureEmbedRuntimeOrigin(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (
      (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
      parsed.username !== "" ||
      parsed.password !== ""
    ) {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

export function apertureEmbedNavigationAllowed(
  url: string,
  isTopFrame: boolean | undefined,
  runtimeUrl: string,
): boolean {
  if (apertureEmbedRuntimeOrigin(runtimeUrl) === null) return false;
  const isWrapperNavigation =
    url === "about:blank" || withoutFragment(url) === APERTURE_EMBED_WEBVIEW_BASE_URL;
  const isRuntimeNavigation = withoutFragment(url) === withoutFragment(runtimeUrl);
  if (isTopFrame === true) return isWrapperNavigation;
  if (isTopFrame === false) return isRuntimeNavigation;
  // Android may omit isTopFrame; permit only the exact wrapper/runtime URLs in that case.
  return isWrapperNavigation || isRuntimeNavigation;
}

// Keep mismatched version fields raw so the host can report its protocol fallback before schema validation.
type ApertureEmbedProtocolReadyMessage = {
  readonly type: "embed/ready";
  readonly v: unknown;
  readonly protocol: unknown;
};

export function readApertureEmbedFrameMessage(
  serialized: string,
  channel: string,
): ApertureEmbedFrameMessage | ApertureEmbedProtocolReadyMessage | null {
  if (serialized.length > MAX_FRAME_MESSAGE_LENGTH) return null;
  let envelope: unknown;
  try {
    envelope = JSON.parse(serialized);
  } catch {
    return null;
  }
  if (!isApertureEmbedRecord(envelope) || envelope.channel !== channel) return null;
  if (isApertureEmbedFrameMessage(envelope.message)) return envelope.message;
  if (
    isApertureEmbedRecord(envelope.message) &&
    envelope.message.type === "embed/ready" &&
    (envelope.message.v !== APERTURE_EMBED_PROTOCOL ||
      envelope.message.protocol !== APERTURE_EMBED_PROTOCOL)
  ) {
    return {
      type: "embed/ready",
      v: envelope.message.v,
      protocol: envelope.message.protocol,
    };
  }
  return null;
}

// The native bridge is string-only, so chunks are rebuilt as exact-length buffers inside the wrapper.
export function serializeApertureEmbedHostMessage(
  channel: string,
  message: ApertureEmbedHostMessage,
): string {
  if (message.type === "embed/fetch-chunk") {
    const { bytes, ...header } = message;
    return JSON.stringify({
      channel,
      message: header,
      bytesBase64: Base64.encode(new Uint8Array(bytes)),
    });
  }
  return JSON.stringify({ channel, message });
}

export function buildApertureEmbedWebViewDocument(runtimeUrl: string, channel: string): string {
  const runtimeOrigin = apertureEmbedRuntimeOrigin(runtimeUrl);
  if (runtimeOrigin === null) throw new Error("Aperture runtime URL must use HTTP or HTTPS.");

  const safeChannel = htmlAttribute(channel);
  const csp = htmlAttribute(
    `default-src 'none'; script-src 'nonce-${channel}'; style-src 'unsafe-inline'; frame-src ${runtimeOrigin}; connect-src 'none'; img-src data: blob:; media-src data: blob:; font-src data:; object-src 'none'; base-uri 'none'; form-action 'none'`,
  );

  // oxlint-disable-next-line t3code/no-untranslated-copy -- the relay contains only HTML and JavaScript; the native view supplies the accessible title
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1"><meta http-equiv="Content-Security-Policy" content="${csp}"><style>html,body{width:100%;height:100%;margin:0;overflow:hidden;background:transparent}iframe{display:block;width:100%;height:100%;border:0;background:transparent}</style></head><body><script nonce="${safeChannel}">(function(){
var channel=${scriptString(channel)};
var runtimeUrl=${scriptString(runtimeUrl)};
var maxMessageLength=${MAX_FRAME_MESSAGE_LENGTH};
var frame=document.createElement("iframe");
frame.setAttribute("sandbox","allow-scripts"); // Keep the frame origin opaque; do not add allow-same-origin.
frame.setAttribute("referrerpolicy","no-referrer");
frame.setAttribute("title","Aperture");
frame.src=runtimeUrl;
document.body.appendChild(frame);
function receiveFromFrame(event){
  if(event.origin!=="null"||event.source!==frame.contentWindow)return;
  var serialized;
  try{serialized=JSON.stringify({channel:channel,message:event.data});}catch{return;}
  if(typeof serialized==="string"&&serialized.length<=maxMessageLength&&window.ReactNativeWebView){window.ReactNativeWebView.postMessage(serialized);}
}
window.addEventListener("message",receiveFromFrame);
window.__t3ApertureHostReceive=function(serialized){
  if(typeof serialized!=="string"||serialized.length>maxMessageLength||!frame.contentWindow)return;
  var envelope;
  try{envelope=JSON.parse(serialized);}catch{return;}
  if(!envelope||envelope.channel!==channel||!envelope.message||typeof envelope.message!=="object")return;
  var message=envelope.message;
  if(message.type==="embed/fetch-chunk"){
    if(typeof envelope.bytesBase64!=="string")return;
    try{
      var binary=atob(envelope.bytesBase64);
      var buffer=new ArrayBuffer(binary.length);
      var bytes=new Uint8Array(buffer);
      for(var i=0;i<binary.length;i++)bytes[i]=binary.charCodeAt(i);
      message.bytes=buffer;
      frame.contentWindow.postMessage(message,"*",[buffer]);
    }catch{return;}
    return;
  }
  if(envelope.bytesBase64!==undefined)return;
  frame.contentWindow.postMessage(message,"*");
};
})();</script></body></html>`;
}

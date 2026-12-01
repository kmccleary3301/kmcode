import { PcmResampler } from "./pcmResampler.ts";

declare const sampleRate: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(name: string, processor: typeof AudioWorkletProcessor): void;

class PcmCaptureProcessor extends AudioWorkletProcessor {
  private readonly resampler = new PcmResampler(sampleRate);
  private chunk = new Float32Array(8_000);
  private length = 0;
  private recording = false;
  private flushed = false;
  private samples = 0;

  constructor() {
    super();
    this.port.onmessage = ({ data }) => {
      if (data === "start") this.recording = true;
      if (data === "stop") {
        this.recording = false;
        if (!this.flushed) this.append(this.resampler.flush());
        this.flushed = true;
        if (this.length) this.publish();
        // AudioWorklet MessagePorts do not accept a target origin.
        this.port.postMessage("stopped");
      }
    };
  }

  private publish(): void {
    const pcm = this.chunk.slice(0, this.length);
    this.port.postMessage(pcm, [pcm.buffer]);
    this.length = 0;
  }

  private append(pcm: Float32Array): void {
    for (const sample of pcm) {
      if (this.samples === 16_000 * 300) {
        this.recording = false;
        // AudioWorklet MessagePorts do not accept a target origin.
        this.port.postMessage("limit");
        break;
      }
      this.chunk[this.length++] = sample;
      this.samples++;
      if (this.length === this.chunk.length) this.publish();
    }
  }

  process(inputs: Float32Array[][]): boolean {
    if (!this.recording) return true;
    const channels = inputs[0];
    if (!channels?.[0]) return true;
    const mono = new Float32Array(channels[0].length);
    for (const channel of channels)
      for (let index = 0; index < mono.length; index++)
        mono[index]! += channel[index]! / channels.length;
    this.append(this.resampler.push(mono));
    return true;
  }
}

registerProcessor("km-apple-speech-capture", PcmCaptureProcessor);

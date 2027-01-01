import { AudioModule, IOSOutputFormat } from "expo-audio";

export function createVoiceRecorder(
  options: ConstructorParameters<typeof AudioModule.AudioRecorder>[0],
) {
  const pcmOptions = {
    ...options,
    extension: ".wav",
    sampleRate: 16_000,
    numberOfChannels: 1,
    outputFormat: IOSOutputFormat.LINEARPCM,
    linearPCMBitDepth: 16,
    linearPCMIsBigEndian: false,
    linearPCMIsFloat: false,
  };
  return new AudioModule.AudioRecorder(pcmOptions);
}

import AudioToolbox
import AVFoundation
import Speech
import ExpoModulesCore
import Foundation

public class T3VoiceTranscriptionModule: Module {
  public func definition() -> ModuleDefinition {
    Name("T3VoiceTranscription")

    Constant("supportsPcmRecording") { true }

    Class(LiveAppleSpeech.self) {
      Constructor { (locale: String) in
        guard #available(iOS 26, *) else { throw CocoaError(.featureUnsupported) }
        return LiveAppleSpeech(locale: locale)
      }
      Function("feed") { (speech: LiveAppleSpeech, bytes: Data) in
        try speech.feed(bytes)
      }
      AsyncFunction("finish") { (speech: LiveAppleSpeech) async throws -> String in
        try await speech.finish()
      }
    }

    Function("isAppleSpeechAvailable") {
      if #available(iOS 26, *) { return AppleSpeechEngine.isAvailable }
      return false
    }

    AsyncFunction("prepareAppleSpeech") { (locale: String) async throws -> String? in
      guard #available(iOS 26, *) else { throw CocoaError(.featureUnsupported) }
      do {
        return try await AppleSpeechEngine.prepare(locale)
      } catch AppleSpeechEngine.Failure.unsupportedLocale {
        return nil
      }
    }

    AsyncFunction("transcribeWithAppleSpeech") { (uri: URL, locale: String) async throws -> String in
      guard #available(iOS 26, *) else { throw CocoaError(.featureUnsupported) }
      return try await AppleSpeechEngine.transcribe(locale, file: uri)
    }

    AsyncFunction("decodeRecording") { (uri: URL) throws -> Data in
      guard uri.isFileURL else { throw CocoaError(.fileReadUnsupportedScheme) }
      var opened: ExtAudioFileRef?
      try check(ExtAudioFileOpenURL(uri as CFURL, &opened))
      guard let file = opened else { throw CocoaError(.fileReadCorruptFile) }
      defer { ExtAudioFileDispose(file) }
      var format = AudioStreamBasicDescription(
        mSampleRate: 16_000, mFormatID: kAudioFormatLinearPCM,
        mFormatFlags: kAudioFormatFlagIsSignedInteger | kAudioFormatFlagIsPacked,
        mBytesPerPacket: 2, mFramesPerPacket: 1, mBytesPerFrame: 2,
        mChannelsPerFrame: 1, mBitsPerChannel: 16, mReserved: 0)
      let formatSize = UInt32(MemoryLayout<AudioStreamBasicDescription>.size)
      try check(ExtAudioFileSetProperty(file, kExtAudioFileProperty_ClientDataFormat, formatSize, &format))
      var pcm = Data()
      var chunk = [Int16](repeating: 0, count: 8192)
      try chunk.withUnsafeMutableBytes { bytes in
        while true {
          var frames = UInt32(bytes.count / 2)
          var buffers = AudioBufferList(mNumberBuffers: 1, mBuffers: AudioBuffer(
            mNumberChannels: 1, mDataByteSize: UInt32(bytes.count), mData: bytes.baseAddress))
          try check(ExtAudioFileRead(file, &frames, &buffers))
          if frames == 0 { break }
          let count = Int(frames) * 2
          pcm.append(contentsOf: bytes.prefix(count))
        }
      }
      guard !pcm.isEmpty else { throw CocoaError(.fileReadCorruptFile) }
      return pcm
    }
  }
}

private func check(_ status: OSStatus) throws {
  guard status == noErr else { throw NSError(domain: NSOSStatusErrorDomain, code: Int(status)) }
}

private final class LiveAppleSpeech: SharedObject, @unchecked Sendable {
  private let input: AsyncStream<Data>.Continuation
  private var result: Task<String, Error>?

  @available(iOS 26, *)
  init(locale: String) {
    let (stream, continuation) = AsyncStream<Data>.makeStream(bufferingPolicy: .bufferingOldest(64))
    input = continuation
    super.init()
    result = Task { [weak self] in
      let transcriber = SpeechTranscriber(locale: Locale(identifier: locale), preset: .progressiveTranscription)
      let analyzer = SpeechAnalyzer(modules: [transcriber])
      let collector = Task { [weak self] in
        var committed: [String] = []
        for try await part in transcriber.results {
          let text = String(part.text.characters).trimmingCharacters(in: .whitespacesAndNewlines)
          if part.isFinal && !text.isEmpty { committed.append(text) }
          let preview = part.isFinal ? committed : committed + [text]
          self?.emit(event: "voicePreview", payload: ["text": preview.joined(separator: " ")])
        }
        return committed.joined(separator: " ")
      }
      do {
        let frames = stream.map { bytes -> AnalyzerInput in
          let count = AVAudioFrameCount(bytes.count / 2)
          guard let format = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16000,
                                            channels: 1, interleaved: false),
                let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: count),
                let samples = buffer.int16ChannelData?[0] else { throw CocoaError(.fileReadCorruptFile) }
          buffer.frameLength = count
          bytes.copyBytes(to: UnsafeMutableRawBufferPointer(start: samples, count: bytes.count))
          return AnalyzerInput(buffer: buffer)
        }
        let last = try await analyzer.analyzeSequence(frames)
        try Task.checkCancellation()
        guard let last else { throw CocoaError(.fileReadCorruptFile) }
        try await analyzer.finalizeAndFinish(through: last)
        return try await collector.value
      } catch {
        collector.cancel()
        await analyzer.cancelAndFinishNow()
        throw error
      }
    }
  }

  func feed(_ bytes: Data) throws {
    guard case .enqueued = input.yield(bytes) else { throw CocoaError(.fileReadCorruptFile) }
  }

  func finish() async throws -> String {
    input.finish()
    guard let result else { throw CocoaError(.fileReadCorruptFile) }
    return try await result.value
  }

  override func sharedObjectDidRelease() {
    result?.cancel()
    input.finish()
    super.sharedObjectDidRelease()
  }
}

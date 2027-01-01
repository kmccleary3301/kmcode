import CoreGraphics
import CoreImage
import CoreMedia
import Foundation
import ImageIO
import ScreenCaptureKit
import UniformTypeIdentifiers

private let scStreamErrorSystemStopped = -3821

private final class ShutdownGate: @unchecked Sendable {
  private let semaphore = DispatchSemaphore(value: 0)
  private let lock = NSLock()
  private var signaled = false

  func signal() {
    lock.lock()
    let already = signaled
    signaled = true
    lock.unlock()
    if !already {
      semaphore.signal()
    }
  }

  func wait() {
    semaphore.wait()
  }
}

private struct ReadyPayload: Encodable {
  let type = "ready"
  let windowId: UInt32
  let pid: Int32
  let width: Int
  let height: Int
  let appName: String?
  let windowTitle: String?
}

private struct FramePayload: Encodable {
  let type = "frame"
  let mimeType = "image/jpeg"
  let dataBase64: String
  let width: Int
  let height: Int
  /// The window's own corner radius in frame pixels. JPEG has no alpha, so the viewer clips to it.
  let cornerRadius: Double?
  let timestampMs: Int64
  let sequence: Int
}

private struct ErrorPayload: Encodable {
  let type = "error"
  let kind: String
  let code: Int
  let message: String
}

private struct StoppedPayload: Encodable {
  let type = "stopped"
  let reason: String
}

final class LineWriter: @unchecked Sendable {
  private let queue = DispatchQueue(label: "kmcode.cua-live-preview.stdout")
  private let encoder = JSONEncoder()

  func write<T: Encodable>(_ payload: T) {
    queue.sync {
      guard let data = try? encoder.encode(payload) else { return }
      var line = data
      line.append(0x0A)
      FileHandle.standardOutput.write(line)
    }
  }
}

private final class StreamHandler: NSObject, SCStreamOutput, SCStreamDelegate, @unchecked Sendable {
  private let writer: LineWriter
  private let ciContext = CIContext(options: [.useSoftwareRenderer: false])
  private let jpegQuality: Double
  private let cornerRadius: Double?
  private let onTerminalStop: @Sendable () -> Void
  private let lock = NSLock()
  private var stopped = false
  private var sequence = 0

  init(
    writer: LineWriter,
    jpegQuality: Double,
    cornerRadius: Double?,
    onTerminalStop: @escaping @Sendable () -> Void
  ) {
    self.writer = writer
    self.jpegQuality = jpegQuality
    self.cornerRadius = cornerRadius
    self.onTerminalStop = onTerminalStop
  }

  func markStopped() {
    lock.lock()
    stopped = true
    lock.unlock()
  }

  func stream(
    _ stream: SCStream,
    didOutputSampleBuffer sampleBuffer: CMSampleBuffer,
    of type: SCStreamOutputType
  ) {
    guard type == .screen, sampleBuffer.isValid else { return }

    if let attachments = CMSampleBufferGetSampleAttachmentsArray(
      sampleBuffer,
      createIfNecessary: false
    ) as? [[SCStreamFrameInfo: Any]],
      let statusRaw = attachments.first?[.status] as? Int,
      let status = SCFrameStatus(rawValue: statusRaw),
      status != .complete
    {
      return
    }

    lock.lock()
    if stopped {
      lock.unlock()
      return
    }
    sequence += 1
    let currentSequence = sequence
    lock.unlock()

    guard let imageBuffer = CMSampleBufferGetImageBuffer(sampleBuffer) else { return }
    let width = CVPixelBufferGetWidth(imageBuffer)
    let height = CVPixelBufferGetHeight(imageBuffer)
    guard width > 0, height > 0 else { return }

    let ciImage = CIImage(cvPixelBuffer: imageBuffer)
    let rect = CGRect(x: 0, y: 0, width: width, height: height)
    guard let cgImage = ciContext.createCGImage(ciImage, from: rect) else { return }

    let jpegData = NSMutableData()
    guard
      let destination = CGImageDestinationCreateWithData(
        jpegData as CFMutableData,
        UTType.jpeg.identifier as CFString,
        1,
        nil
      )
    else { return }
    // The default backdrop is white, which shows as a pale fringe on a dark window's corners.
    let options: [CFString: Any] = [
      kCGImageDestinationLossyCompressionQuality: jpegQuality,
      kCGImageDestinationBackgroundColor: CGColor(gray: 0, alpha: 1),
    ]
    CGImageDestinationAddImage(destination, cgImage, options as CFDictionary)
    guard CGImageDestinationFinalize(destination) else { return }

    lock.lock()
    let isStopped = stopped
    lock.unlock()
    if isStopped { return }

    let timestampMs = Int64(Date().timeIntervalSince1970 * 1000.0)
    writer.write(
      FramePayload(
        dataBase64: (jpegData as Data).base64EncodedString(),
        width: width,
        height: height,
        cornerRadius: cornerRadius,
        timestampMs: timestampMs,
        sequence: currentSequence
      )
    )
  }

  func stream(_ stream: SCStream, didStopWithError error: Error) {
    lock.lock()
    if stopped {
      lock.unlock()
      return
    }
    stopped = true
    lock.unlock()

    let nsError = error as NSError
    let kind: String
    if nsError.domain == SCStreamErrorDomain && nsError.code == SCStreamError.userStopped.rawValue {
      kind = "user_stopped"
    } else if nsError.domain == SCStreamErrorDomain && nsError.code == scStreamErrorSystemStopped {
      kind = "system_stopped"
    } else {
      kind = "transport_error"
    }

    writer.write(
      ErrorPayload(
        kind: kind,
        code: nsError.code,
        message: nsError.localizedDescription
      )
    )
    onTerminalStop()
  }
}

private struct Arguments {
  var windowId: UInt32 = 0
  var pid: Int32 = 0
  var fps: Int = 4
  var maxWidth: Int = 960
  var jpegQuality: Double = 0.72
}

private func parseArguments() -> Arguments? {
  var args = Arguments()
  let argv = CommandLine.arguments
  var index = 1
  while index < argv.count {
    let flag = argv[index]
    index += 1
    guard index < argv.count else { return nil }
    let value = argv[index]
    index += 1
    switch flag {
    case "--window-id":
      guard let parsed = UInt32(value), parsed > 0 else { return nil }
      args.windowId = parsed
    case "--pid":
      guard let parsed = Int32(value), parsed >= 0 else { return nil }
      args.pid = parsed
    case "--fps":
      guard let parsed = Int(value), parsed >= 1, parsed <= 30 else { return nil }
      args.fps = parsed
    case "--max-width":
      guard let parsed = Int(value), parsed >= 160, parsed <= 3840 else { return nil }
      args.maxWidth = parsed
    case "--jpeg-quality":
      guard let parsed = Double(value), parsed >= 0.2, parsed <= 1.0 else { return nil }
      args.jpegQuality = parsed
    default:
      return nil
    }
  }
  return args.windowId > 0 ? args : nil
}

@main
struct CuaLivePreviewMain {
  static func main() async {
    // SCContentFilter aborts in a command-line process that has no window server connection yet.
    _ = CGMainDisplayID()
    let writer = LineWriter()

    let argv = CommandLine.arguments
    if argv.count == 3, argv[1] == "--outline-window", let windowId = UInt32(argv[2]) {
      WindowOutline.run(windowId: windowId, writer: writer)
    }

    guard let args = parseArguments() else {
      writer.write(
        ErrorPayload(
          kind: "transport_error",
          code: 2,
          message: "Usage: t3-cua-live-preview --window-id <id> [--pid <pid>] [--fps <1-30>] [--max-width <px>] [--jpeg-quality <0.2-1.0>]"
        )
      )
      exit(2)
    }

    do {
      let content = try await SCShareableContent.excludingDesktopWindows(
        false,
        onScreenWindowsOnly: false
      )
      guard
        let window = content.windows.first(where: { candidate in
          candidate.windowID == args.windowId
            && (args.pid == 0 || candidate.owningApplication?.processID == args.pid)
        })
      else {
        writer.write(
          ErrorPayload(
            kind: "transport_error",
            code: 404,
            message: "Target window \(args.windowId) (pid \(args.pid)) not found in SCShareableContent"
          )
        )
        exit(1)
      }

      let filter = SCContentFilter(desktopIndependentWindow: window)
      let rawWidth = max(1, Int(window.frame.width.rounded()))
      let rawHeight = max(1, Int(window.frame.height.rounded()))
      var displayScale = 1.0
      if #available(macOS 14.0, *) { displayScale = Double(filter.pointPixelScale) }
      let scale = min(displayScale, Double(args.maxWidth) / Double(rawWidth))
      let targetWidth = max(2, Int((Double(rawWidth) * scale).rounded()) & ~1)
      let targetHeight = max(2, Int((Double(rawHeight) * scale).rounded()) & ~1)
      let config = SCStreamConfiguration()
      config.width = targetWidth
      config.height = targetHeight
      config.minimumFrameInterval = CMTime(value: 1, timescale: Int32(args.fps))
      config.pixelFormat = kCVPixelFormatType_32BGRA
      config.scalesToFit = true
      config.showsCursor = false
      config.capturesAudio = false
      config.queueDepth = 3

      let shutdownGate = ShutdownGate()
      let signalShutdown: @Sendable () -> Void = {
        shutdownGate.signal()
      }

      let handler = StreamHandler(
        writer: writer,
        jpegQuality: args.jpegQuality,
        cornerRadius: windowCornerRadius(window.windowID).map { $0 * scale },
        onTerminalStop: signalShutdown
      )
      let stream = SCStream(filter: filter, configuration: config, delegate: handler)
      let outputQueue = DispatchQueue(label: "kmcode.cua-live-preview.capture")
      try stream.addStreamOutput(handler, type: .screen, sampleHandlerQueue: outputQueue)

      // Tear down on SIGTERM / SIGINT or stdin EOF / "stop" so streams never orphan.
      signal(SIGTERM, SIG_IGN)
      signal(SIGINT, SIG_IGN)
      let termSource = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .global())
      termSource.setEventHandler(handler: signalShutdown)
      termSource.resume()
      let intSource = DispatchSource.makeSignalSource(signal: SIGINT, queue: .global())
      intSource.setEventHandler(handler: signalShutdown)
      intSource.resume()

      DispatchQueue.global(qos: .utility).async {
        while let line = readLine() {
          if line.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == "stop" {
            signalShutdown()
            return
          }
        }
        // EOF on stdin (parent exited or closed pipe).
        signalShutdown()
      }

      try await stream.startCapture()

      writer.write(
        ReadyPayload(
          windowId: window.windowID,
          pid: window.owningApplication?.processID ?? args.pid,
          width: targetWidth,
          height: targetHeight,
          appName: window.owningApplication?.applicationName,
          windowTitle: window.title
        )
      )

      await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
        DispatchQueue.global(qos: .userInitiated).async {
          shutdownGate.wait()
          continuation.resume()
        }
      }

      handler.markStopped()
      try? await stream.stopCapture()
      termSource.cancel()
      intSource.cancel()
      writer.write(StoppedPayload(reason: "shutdown"))
      exit(0)
    } catch {
      let nsError = error as NSError
      writer.write(
        ErrorPayload(
          kind: "transport_error",
          code: nsError.code,
          message: nsError.localizedDescription
        )
      )
      exit(1)
    }
  }
}

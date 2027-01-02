import AppKit
import CoreGraphics
import CoreImage
import CoreMedia
import Foundation
import ImageIO
import ScreenCaptureKit
import UniformTypeIdentifiers

private let scStreamErrorSystemStopped = -3821
// SCStreamConfiguration.backgroundColor is `assign` (`unowned(unsafe)`), so keep a static instance.
private let streamBackdropColor = CGColor(gray: 0, alpha: 1)

private final class ShutdownGate: @unchecked Sendable {
  private let semaphore = DispatchSemaphore(value: 0)
  private let lock = NSLock()
  private var signaled = false
  private var terminalError = false

  func signal(terminalError: Bool = false) {
    lock.lock()
    let already = signaled
    signaled = true
    if terminalError {
      self.terminalError = true
    }
    lock.unlock()
    if !already {
      semaphore.signal()
    }
  }

  func isSignaled() -> Bool {
    lock.lock()
    defer { lock.unlock() }
    return signaled
  }

  func hadTerminalError() -> Bool {
    lock.lock()
    defer { lock.unlock() }
    return terminalError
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

private struct StreamPlan {
  let filter: SCContentFilter
  let config: SCStreamConfiguration
  let displayId: CGDirectDisplayID?
  let windowFrame: CGRect
  let scale: Double
  let targetWidth: Int
  let targetHeight: Int
}

private func pickDisplay(for frame: CGRect, displays: [SCDisplay]) -> SCDisplay? {
  var best: SCDisplay?
  var bestArea = 0.0
  for display in displays {
    let overlap = display.frame.intersection(frame)
    guard !overlap.isNull else { continue }
    let area = overlap.width * overlap.height
    if area > bestArea {
      bestArea = area
      best = display
    }
  }
  return best
}

/// Builds a display-scoped SCContentFilter excluding every other application while excepting only
/// the target window. Using a display-scoped stream gives macOS's native purple menu-bar indicator
/// (with Apple's Stop button -> SCStreamError.userStopped -3817) while avoiding macOS's per-window
/// floating sharing badge over the target window's titlebar buttons, and still captures covered
/// windows cleanly.
private func makeStreamPlan(
  window: SCWindow,
  frame: CGRect,
  content: SCShareableContent,
  args: Arguments
) -> StreamPlan {
  let config = SCStreamConfiguration()
  config.minimumFrameInterval = CMTime(value: 1, timescale: Int32(args.fps))
  config.pixelFormat = kCVPixelFormatType_32BGRA
  config.scalesToFit = true
  config.showsCursor = false
  config.capturesAudio = false
  config.queueDepth = 3
  config.backgroundColor = streamBackdropColor

  if let display = pickDisplay(for: frame, displays: content.displays) {
    let visible = frame.intersection(display.frame)
    if !visible.isNull, visible.width >= 2, visible.height >= 2 {
      let ownerPid = window.owningApplication?.processID
      let ownerInApps =
        ownerPid != nil && content.applications.contains { $0.processID == ownerPid }
      let filter: SCContentFilter
      if ownerInApps {
        filter = SCContentFilter(
          display: display,
          excludingApplications: content.applications,
          exceptingWindows: [window]
        )
      } else {
        filter = SCContentFilter(
          display: display,
          excludingWindows: content.windows.filter { $0.windowID != window.windowID }
        )
      }
      if #available(macOS 14.2, *) {
        filter.includeMenuBar = false
      }

      var displayScale = 1.0
      if #available(macOS 14.0, *) {
        displayScale = Double(filter.pointPixelScale)
        config.ignoreShadowsDisplay = true
      }
      let scale = min(displayScale, Double(args.maxWidth) / max(1.0, visible.width))
      let targetWidth = max(2, Int((visible.width * scale).rounded()) & ~1)
      let targetHeight = max(2, Int((visible.height * scale).rounded()) & ~1)
      config.sourceRect = CGRect(
        x: visible.minX - display.frame.minX,
        y: visible.minY - display.frame.minY,
        width: visible.width,
        height: visible.height
      )
      config.width = targetWidth
      config.height = targetHeight
      return StreamPlan(
        filter: filter,
        config: config,
        displayId: display.displayID,
        windowFrame: frame,
        scale: scale,
        targetWidth: targetWidth,
        targetHeight: targetHeight
      )
    }
  }

  // Fallback when the target window does not intersect any active display.
  let filter = SCContentFilter(desktopIndependentWindow: window)
  var displayScale = 1.0
  if #available(macOS 14.0, *) {
    displayScale = Double(filter.pointPixelScale)
    config.ignoreShadowsSingleWindow = true
  }
  let rawWidth = max(1.0, frame.width)
  let rawHeight = max(1.0, frame.height)
  let scale = min(displayScale, Double(args.maxWidth) / rawWidth)
  let targetWidth = max(2, Int((rawWidth * scale).rounded()) & ~1)
  let targetHeight = max(2, Int((rawHeight * scale).rounded()) & ~1)
  config.width = targetWidth
  config.height = targetHeight
  return StreamPlan(
    filter: filter,
    config: config,
    displayId: nil,
    windowFrame: frame,
    scale: scale,
    targetWidth: targetWidth,
    targetHeight: targetHeight
  )
}

private func jpeg(_ image: CGImage, quality: Double) -> Data? {
  let data = NSMutableData()
  guard
    let destination = CGImageDestinationCreateWithData(
      data, UTType.jpeg.identifier as CFString, 1, nil)
  else { return nil }
  // The default backdrop is white, which shows as a pale fringe on a dark window's corners.
  let options: [CFString: Any] = [
    kCGImageDestinationLossyCompressionQuality: quality,
    kCGImageDestinationBackgroundColor: streamBackdropColor,
  ]
  CGImageDestinationAddImage(destination, image, options as CFDictionary)
  return CGImageDestinationFinalize(destination) ? data as Data : nil
}

private final class StreamHandler: NSObject, SCStreamOutput, SCStreamDelegate, @unchecked Sendable {
  private let windowId: UInt32
  private let writer: LineWriter
  private let ciContext = CIContext(options: [.useSoftwareRenderer: false])
  private let jpegQuality: Double
  private let onTerminalStop: @Sendable () -> Void
  private let lock = NSLock()
  private var stopped = false
  private var sequence = 0
  private var scale: Double
  private var lastEncoded: Data?

  init(
    windowId: UInt32,
    scale: Double,
    writer: LineWriter,
    jpegQuality: Double,
    onTerminalStop: @escaping @Sendable () -> Void
  ) {
    self.windowId = windowId
    self.scale = scale
    self.writer = writer
    self.jpegQuality = jpegQuality
    self.onTerminalStop = onTerminalStop
  }

  func updateScale(_ nextScale: Double) {
    lock.lock()
    scale = nextScale
    lock.unlock()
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
    let currentScale = scale
    lock.unlock()

    guard let imageBuffer = CMSampleBufferGetImageBuffer(sampleBuffer) else { return }
    let width = CVPixelBufferGetWidth(imageBuffer)
    let height = CVPixelBufferGetHeight(imageBuffer)
    guard width > 0, height > 0 else { return }

    let ciImage = CIImage(cvPixelBuffer: imageBuffer)
    let rect = CGRect(x: 0, y: 0, width: width, height: height)
    guard let cgImage = ciContext.createCGImage(ciImage, from: rect),
      let data = jpeg(cgImage, quality: jpegQuality)
    else { return }

    lock.lock()
    if stopped {
      lock.unlock()
      return
    }
    if lastEncoded == data {
      lock.unlock()
      return
    }
    lastEncoded = data
    sequence += 1
    let currentSequence = sequence
    lock.unlock()

    let timestampMs = Int64(Date().timeIntervalSince1970 * 1000.0)
    writer.write(
      FramePayload(
        dataBase64: data.base64EncodedString(),
        width: width,
        height: height,
        cornerRadius: windowCornerRadius(windowId).map { $0 * currentScale },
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

private final class RefreshFlag: @unchecked Sendable {
  private let lock = NSLock()
  private var dirty = false

  func markDirty() {
    lock.lock()
    dirty = true
    lock.unlock()
  }

  func take() -> Bool {
    lock.lock()
    defer { lock.unlock() }
    let value = dirty
    dirty = false
    return value
  }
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
    if argv.count == 2, argv[1] == "--hold-windows" { CoveredWindow.serve(writer: writer) }
    if argv.count >= 2, argv[1] == "--keep-focus" {
      FocusGuard.serve(target: argv.dropFirst(2).first, writer: writer)
    }
    if argv.count >= 3, argv[1] == "--keep-focus-pid", let pid = Int32(argv[2]), pid > 0 {
      var tailSeconds: Double?
      if argv.count >= 5, argv[3] == "--tail", let parsed = Double(argv[4]), parsed >= 0 {
        tailSeconds = parsed
      }
      FocusGuard.servePid(pid, tail: tailSeconds, writer: writer)
    }
    if argv.count == 7, argv[1] == "--scroll-window", let windowId = UInt32(argv[2]),
      let x = Double(argv[3]), let y = Double(argv[4]), let dx = Double(argv[5]),
      let dy = Double(argv[6])
    {
      let sent = CoveredWindow.scroll(
        windowId, at: CGPoint(x: x, y: y), by: CGVector(dx: dx, dy: dy))
      exit(sent ? 0 : 1)
    }

    func fail(_ code: Int, _ message: String, kind: String = "transport_error") -> Never {
      writer.write(ErrorPayload(kind: kind, code: code, message: message))
      exit(1)
    }

    guard let args = parseArguments() else {
      fail(
        2,
        "Usage: t3-cua-live-preview --window-id <id> [--pid <pid>] [--fps <1-30>] [--max-width <px>] [--jpeg-quality <0.2-1.0>]"
      )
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
        fail(
          404,
          "Target window \(args.windowId) (pid \(args.pid)) not found in SCShareableContent")
      }

      let initialFrame = windowFrame(args.windowId) ?? window.frame
      var currentPlan = makeStreamPlan(
        window: window,
        frame: initialFrame,
        content: content,
        args: args
      )

      let shutdownGate = ShutdownGate()
      let handler = StreamHandler(
        windowId: window.windowID,
        scale: currentPlan.scale,
        writer: writer,
        jpegQuality: args.jpegQuality,
        onTerminalStop: { shutdownGate.signal(terminalError: true) }
      )

      let stream = SCStream(
        filter: currentPlan.filter,
        configuration: currentPlan.config,
        delegate: handler
      )
      let outputQueue = DispatchQueue(label: "kmcode.cua-live-preview.capture")
      try stream.addStreamOutput(handler, type: .screen, sampleHandlerQueue: outputQueue)

      signal(SIGTERM, SIG_IGN)
      signal(SIGINT, SIG_IGN)
      let termSource = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .global())
      termSource.setEventHandler { shutdownGate.signal() }
      termSource.resume()
      let intSource = DispatchSource.makeSignalSource(signal: SIGINT, queue: .global())
      intSource.setEventHandler { shutdownGate.signal() }
      intSource.resume()

      DispatchQueue.global(qos: .utility).async {
        while let line = readLine() {
          if line.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == "stop" {
            shutdownGate.signal()
            return
          }
        }
        shutdownGate.signal()
      }

      // Refresh the display exclusion filter if a new app launches while streaming so its windows
      // cannot cover the target window in the preview.
      let filterRefreshFlag = RefreshFlag()
      let launchObserver = NSWorkspace.shared.notificationCenter.addObserver(
        forName: NSWorkspace.didLaunchApplicationNotification,
        object: nil,
        queue: nil
      ) { _ in
        filterRefreshFlag.markDirty()
      }

      try await stream.startCapture()

      writer.write(
        ReadyPayload(
          windowId: window.windowID,
          pid: window.owningApplication?.processID ?? args.pid,
          width: currentPlan.targetWidth,
          height: currentPlan.targetHeight,
          appName: window.owningApplication?.applicationName,
          windowTitle: window.title
        )
      )

      let monitorTask = Task {
        while !Task.isCancelled && !shutdownGate.isSignaled() {
          try? await Task.sleep(for: .milliseconds(250))
          if shutdownGate.isSignaled() { break }
          guard let latestFrame = windowFrame(args.windowId) else {
            handler.markStopped()
            writer.write(
              ErrorPayload(kind: "transport_error", code: 404, message: "The window closed")
            )
            shutdownGate.signal(terminalError: true)
            break
          }
          let needsFilterRefresh = filterRefreshFlag.take()
          let frameChanged = latestFrame != currentPlan.windowFrame
          if !needsFilterRefresh && !frameChanged { continue }

          if let refreshed = try? await SCShareableContent.excludingDesktopWindows(
            false,
            onScreenWindowsOnly: false
          ),
            let updatedWindow = refreshed.windows.first(where: { $0.windowID == args.windowId })
          {
            let nextPlan = makeStreamPlan(
              window: updatedWindow,
              frame: latestFrame,
              content: refreshed,
              args: args
            )
            let displayChanged = nextPlan.displayId != currentPlan.displayId
            if needsFilterRefresh || displayChanged {
              try? await stream.updateContentFilter(nextPlan.filter)
            }
            if frameChanged || displayChanged {
              handler.updateScale(nextPlan.scale)
              try? await stream.updateConfiguration(nextPlan.config)
            }
            currentPlan = nextPlan
          }
        }
      }

      await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
        DispatchQueue.global(qos: .userInitiated).async {
          shutdownGate.wait()
          continuation.resume()
        }
      }

      monitorTask.cancel()
      NSWorkspace.shared.notificationCenter.removeObserver(launchObserver)
      handler.markStopped()
      try? await stream.stopCapture()
      termSource.cancel()
      intSource.cancel()
      if shutdownGate.hadTerminalError() {
        exit(1)
      }
      writer.write(StoppedPayload(reason: "shutdown"))
      exit(0)
    } catch {
      let nsError = error as NSError
      fail(nsError.code, nsError.localizedDescription)
    }
  }
}

import CoreGraphics
import Foundation
import ImageIO
import ScreenCaptureKit
import UniformTypeIdentifiers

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
  let kind = "transport_error"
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

/// Takes pictures of one window, covered or not. A stream would be simpler, but macOS then puts its
/// sharing badge over the window's own buttons, where the user and the agent both see it.
private struct WindowCamera {
  let window: SCWindow
  let maxWidth: Double
  private let filter: SCContentFilter

  init(window: SCWindow, maxWidth: Int) {
    self.window = window
    self.maxWidth = Double(maxWidth)
    filter = SCContentFilter(desktopIndependentWindow: window)
  }

  /// Picture pixels per point.
  func scale(for size: CGSize) -> Double {
    var displayScale = 1.0
    if #available(macOS 14.0, *) { displayScale = Double(filter.pointPixelScale) }
    return min(displayScale, maxWidth / size.width)
  }

  /// Nil when this picture failed but a later one may not, as while the window is minimizing.
  func picture(of size: CGSize) async throws -> CGImage? {
    guard #available(macOS 14.0, *) else {
      return CGWindowListCreateImage(
        .null, .optionIncludingWindow, window.windowID, [.boundsIgnoreFraming, .nominalResolution])
    }
    let scale = scale(for: size)
    let config = SCStreamConfiguration()
    config.width = Int((size.width * scale).rounded())
    config.height = Int((size.height * scale).rounded())
    config.showsCursor = false
    do {
      return try await SCScreenshotManager.captureImage(
        contentFilter: filter, configuration: config)
    } catch let error as SCStreamError where error.code == .userDeclined {
      throw error
    } catch {
      return nil
    }
  }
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
    kCGImageDestinationBackgroundColor: CGColor(gray: 0, alpha: 1),
  ]
  CGImageDestinationAddImage(destination, image, options as CFDictionary)
  return CGImageDestinationFinalize(destination) ? data as Data : nil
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
    if argv.count == 2, argv[1] == "--hold-windows" { CoveredWindow.serve(writer: writer) }
    if argv.count >= 2, argv[1] == "--keep-focus" {
      FocusGuard.serve(target: argv.dropFirst(2).first, writer: writer)
    }
    if argv.count == 7, argv[1] == "--scroll-window", let windowId = UInt32(argv[2]),
      let x = Double(argv[3]), let y = Double(argv[4]), let dx = Double(argv[5]),
      let dy = Double(argv[6])
    {
      let sent = CoveredWindow.scroll(
        windowId, at: CGPoint(x: x, y: y), by: CGVector(dx: dx, dy: dy))
      exit(sent ? 0 : 1)
    }

    func fail(_ code: Int, _ message: String) -> Never {
      writer.write(ErrorPayload(code: code, message: message))
      exit(1)
    }

    guard let args = parseArguments() else {
      fail(
        2,
        "Usage: t3-cua-live-preview --window-id <id> [--pid <pid>] [--fps <1-30>] [--max-width <px>] [--jpeg-quality <0.2-1.0>]"
      )
    }

    DispatchQueue.global(qos: .utility).async {
      // The parent sends one line to stop. Its exit closes the pipe, which ends the read too.
      _ = readLine()
      writer.write(StoppedPayload(reason: "shutdown"))
      exit(0)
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

      let camera = WindowCamera(window: window, maxWidth: args.maxWidth)
      let initialScale = camera.scale(for: window.frame.size)
      writer.write(
        ReadyPayload(
          windowId: window.windowID,
          pid: window.owningApplication?.processID ?? args.pid,
          width: Int((window.frame.width * initialScale).rounded()),
          height: Int((window.frame.height * initialScale).rounded()),
          appName: window.owningApplication?.applicationName,
          windowTitle: window.title
        )
      )

      let interval = Duration.seconds(1) / args.fps
      var shown: CFData?
      var sequence = 0
      while true {
        let next = ContinuousClock.now + interval
        guard let size = windowFrame(args.windowId)?.size else { fail(404, "The window closed") }
        if let image = try await camera.picture(of: size),
          let pixels = image.dataProvider?.data, pixels != shown,
          let data = jpeg(image, quality: args.jpegQuality)
        {
          shown = pixels
          sequence += 1
          writer.write(
            FramePayload(
              dataBase64: data.base64EncodedString(),
              width: image.width,
              height: image.height,
              cornerRadius: windowCornerRadius(args.windowId).map { $0 * camera.scale(for: size) },
              timestampMs: Int64(Date().timeIntervalSince1970 * 1000),
              sequence: sequence
            )
          )
        }
        try await Task.sleep(until: next, clock: .continuous)
      }
    } catch {
      let nsError = error as NSError
      fail(nsError.code, nsError.localizedDescription)
    }
  }
}

import AppKit
import ApplicationServices

private struct HoldRequest: Decodable {
  let hold: UInt32?
  let release: UInt32?
}

private struct HeldPayload: Encodable {
  let type = "held"
  let windowId: UInt32
  /// Whether the app believes that nobody can see the window, so it may have stopped drawing it.
  let asleep: Bool
}

/// Lets an agent use a window that other windows cover. macOS tells an app when none of a window is
/// in view, and web pages then stop drawing and drop their elements, so the agent would get an old
/// picture of an empty page. While a window is held, its app does not hear that it is covered.
enum CoveredWindow {
  /// The window an event is for. Apps ignore wheel events for covered windows without it.
  private static let eventWindowNumber = CGEventField(rawValue: 51)!
  private static let pollInterval: UInt32 = 1_000
  private static let wakeTimeout = 0.06
  private static let appTimeout: Float = 0.3
  /// Apps keep this much of a window above the bottom of the screen, so one lower than this could
  /// not be put back where it was.
  private static let reachableHeight = 100.0

  /// Holds and releases windows as the parent asks, until the parent exits or closes the pipe.
  static func serve(writer: LineWriter) -> Never {
    var held = Set<UInt32>()
    while let line = readLine() {
      guard let request = try? JSONDecoder().decode(HoldRequest.self, from: Data(line.utf8)) else {
        continue
      }
      if let windowId = request.hold {
        let awake = hold(windowId)
        if awake == true { held.insert(windowId) }
        writer.write(HeldPayload(windowId: windowId, asleep: awake == false))
      }
      if let windowId = request.release, held.remove(windowId) != nil {
        SkyLight.setCoverNotices(true, for: windowId)
      }
    }
    for windowId in held { SkyLight.setCoverNotices(true, for: windowId) }
    exit(0)
  }

  /// Sends one wheel event to a point in the window, wherever the user's pointer and focus are.
  static func scroll(_ windowId: UInt32, at point: CGPoint, by delta: CGVector) -> Bool {
    guard
      let window = describeWindow(windowId), let frame = frame(of: window),
      let pid = window[kCGWindowOwnerPID] as? Int32,
      let event = CGEvent(
        scrollWheelEvent2Source: CGEventSource(stateID: .privateState), units: .pixel,
        wheelCount: 2, wheel1: Int32(-delta.dy), wheel2: Int32(-delta.dx), wheel3: 0)
    else { return false }
    event.location = CGPoint(x: frame.minX + point.x, y: frame.minY + point.y)
    for field in [
      eventWindowNumber, .mouseEventWindowUnderMousePointer,
      .mouseEventWindowUnderMousePointerThatCanHandleThisEvent,
    ] {
      event.setIntegerValueField(field, value: Int64(windowId))
    }
    SkyLight.setLocation(of: event, inWindow: point)
    event.postToPid(pid)
    // Exiting drops events the window server has not taken yet. It answers this after taking them.
    _ = describeWindow(windowId)
    return true
  }

  /// Returns whether the app works as if the window were in view, or nil if that cannot be told.
  private static func hold(_ windowId: UInt32) -> Bool? {
    guard let inView = SkyLight.setCoverNotices(false, for: windowId) else { return nil }
    if inView { return true }
    // The app already knows, so without notices it would stay asleep even when uncovered.
    SkyLight.setCoverNotices(true, for: windowId)
    return wake(windowId)
  }

  /// Gets the app told that its covered window is in view, by letting one corner show for an instant.
  /// The window stays behind the others, and nothing is drawn in the corner because it is round.
  private static func wake(_ windowId: UInt32) -> Bool {
    guard
      let description = describeWindow(windowId), let frame = frame(of: description),
      description[kCGWindowIsOnscreen] as? Bool == true,
      let pid = description[kCGWindowOwnerPID] as? Int32,
      let window = accessibleWindow(windowId, pid: pid)
    else { return false }
    for corner in spots(for: windowId, frame: frame) where move(window, to: corner) {
      let deadline = ProcessInfo.processInfo.systemUptime + wakeTimeout
      while ProcessInfo.processInfo.systemUptime < deadline {
        if SkyLight.setCoverNotices(true, for: windowId) == true {
          SkyLight.setCoverNotices(false, for: windowId)
          _ = move(window, to: frame.origin)
          return true
        }
        usleep(pollInterval)
      }
    }
    _ = move(window, to: frame.origin)
    return false
  }

  /// Where only one corner of the window reaches past the windows above it, starting with the display
  /// it is on. Its bottom corner fits best, just below where they end at the side of a display. An app
  /// may not go there, so the bottom of the display comes next.
  private static func spots(for windowId: UInt32, frame: CGRect) -> [CGPoint] {
    var ids = [CGDirectDisplayID](repeating: 0, count: 16)
    var count: UInt32 = 0
    CGGetActiveDisplayList(UInt32(ids.count), &ids, &count)
    let displays = ids.prefix(Int(count)).map { CGDisplayBounds($0) }
    guard let home = displays.first(where: { $0.contains(frame.origin) }),
      frame.minY < home.maxY - reachableHeight
    else { return [] }
    let covers = framesAbove(windowId)
    return ([home] + displays.filter { $0 != home }).flatMap { display in
      let left = display.minX - frame.width + 1
      let right = display.maxX - 1
      return [
        CGPoint(x: left, y: end(of: covers, atX: display.minX, in: display) - frame.height + 1),
        CGPoint(x: right, y: end(of: covers, atX: right, in: display) - frame.height + 1),
        CGPoint(x: left, y: display.maxY - reachableHeight),
        CGPoint(x: right, y: display.maxY - reachableHeight),
      ].filter { spot in
        // The rest of the window must not land on the display beside it.
        let moved = CGRect(origin: spot, size: frame.size)
        return displays.allSatisfy { $0 == display || !$0.intersects(moved) }
      }
    }
  }

  private static func framesAbove(_ windowId: UInt32) -> [CGRect] {
    let windows =
      CGWindowListCopyWindowInfo(.optionOnScreenAboveWindow, windowId) as? [[CFString: Any]] ?? []
    // The Dock's window spans the display but is clear around the Dock.
    let dock = Int(CGWindowLevelForKey(.dockWindow))
    return windows.filter { $0[kCGWindowLayer] as? Int != dock }.compactMap(frame(of:))
  }

  /// How far down the covers reach without a gap along one column of a display.
  private static func end(of covers: [CGRect], atX x: Double, in display: CGRect) -> Double {
    covers.filter { $0.minX <= x && $0.maxX > x }.sorted { $0.minY < $1.minY }
      .reduce(display.minY) { $1.minY <= $0 ? max($0, $1.maxY) : $0 }
  }

  private typealias GetWindow =
    @convention(c) (AXUIElement, UnsafeMutablePointer<UInt32>) -> AXError

  private static func accessibleWindow(_ windowId: UInt32, pid: Int32) -> AXUIElement? {
    guard
      let symbol = dlsym(UnsafeMutableRawPointer(bitPattern: -2), "_AXUIElementGetWindow")
    else { return nil }
    let getWindow = unsafeBitCast(symbol, to: GetWindow.self)
    let app = AXUIElementCreateApplication(pid)
    AXUIElementSetMessagingTimeout(app, appTimeout)
    var windows: CFTypeRef?
    AXUIElementCopyAttributeValue(app, kAXWindowsAttribute as CFString, &windows)
    return (windows as? [AXUIElement])?.first { window in
      var found: UInt32 = 0
      return getWindow(window, &found) == .success && found == windowId
    }
  }

  private static func move(_ window: AXUIElement, to origin: CGPoint) -> Bool {
    var origin = origin
    guard let value = AXValueCreate(.cgPoint, &origin) else { return false }
    return AXUIElementSetAttributeValue(window, kAXPositionAttribute as CFString, value) == .success
  }
}

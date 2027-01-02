import AppKit

private struct WindowPayload: Encodable {
  let type = "window"
  let x: Double
  let y: Double
  let width: Double
  let height: Double
  let onScreen: Bool
  /// Whether the window's app is the one the user is working in.
  let active: Bool
}

private struct GonePayload: Encodable {
  let type = "gone"
}

/// What the parent wants drawn. Positions are relative to the window's top left corner.
private struct OutlineLook: Decodable {
  struct Cursor: Decodable {
    let x: Double
    let y: Double
    let kind: String
    let timestampMs: Double
  }
  let borderColor: String
  let glowColor: String
  let cursor: Cursor?
}

func windowCornerRadius(_ windowId: UInt32) -> Double? {
  SkyLight.cornerRadius(of: windowId)
}

/// The window server facts AppKit does not expose: when another app's window changes, its corner
/// radius, and its Space. Each is optional, so a macOS update that drops one only loses that part.
private enum SkyLight {
  typealias Notify =
    @convention(c) (UInt32, UnsafeMutableRawPointer?, Int, UnsafeMutableRawPointer?, Int32) -> Void

  private static let library = dlopen(
    "/System/Library/PrivateFrameworks/SkyLight.framework/SkyLight", RTLD_LAZY)
  private static let connection = symbol(
    "SLSMainConnectionID", as: (@convention(c) () -> Int32).self)?() ?? 0

  private static let registerNotify = symbol(
    "SLSRegisterNotifyProc",
    as: (@convention(c) (Notify, UInt32, UnsafeMutableRawPointer?) -> Int32).self)
  private static let requestNotifications = symbol(
    "SLSRequestNotificationsForWindows",
    as: (@convention(c) (Int32, UnsafePointer<UInt32>, Int32) -> Int32).self)

  private static let queryWindows = symbol(
    "SLSWindowQueryWindows",
    as: (@convention(c) (Int32, CFArray, Int32) -> Unmanaged<CFTypeRef>?).self)
  private static let copyWindows = symbol(
    "SLSWindowQueryResultCopyWindows",
    as: (@convention(c) (CFTypeRef) -> Unmanaged<CFTypeRef>?).self)
  private static let advance = symbol(
    "SLSWindowIteratorAdvance", as: (@convention(c) (CFTypeRef) -> Bool).self)
  private static let cornerRadii = symbol(
    "SLSWindowIteratorGetCornerRadii",
    as: (@convention(c) (CFTypeRef) -> Unmanaged<CFArray>?).self)

  private static let moveWindow = symbol(
    "SLSMoveWindow",
    as: (@convention(c) (Int32, UInt32, UnsafePointer<CGPoint>) -> Int32).self)
  private static let copySpaces = symbol(
    "SLSCopySpacesForWindows",
    as: (@convention(c) (Int32, Int32, CFArray) -> Unmanaged<CFArray>?).self)
  private static let moveToSpace = symbol(
    "SLSMoveWindowsToManagedSpace",
    as: (@convention(c) (Int32, CFArray, UInt64) -> Void).self)

  private static func symbol<T>(_ name: String, as type: T.Type) -> T? {
    library.flatMap { dlsym($0, name) }.map { unsafeBitCast($0, to: type) }
  }

  /// Closed, moved, resized, reordered, level changed, shown, hidden.
  private static let windowEvents: [UInt32] = [804, 806, 807, 808, 811, 815, 816]

  static func observe(
    _ windowId: UInt32, context: UnsafeMutableRawPointer, notify: Notify
  ) -> Bool {
    guard let registerNotify, let requestNotifications else { return false }
    for event in windowEvents where registerNotify(notify, event, context) != 0 { return false }
    return withUnsafePointer(to: windowId) { requestNotifications(connection, $0, 1) } == 0
  }

  static func cornerRadius(of windowId: UInt32) -> Double? {
    guard
      let query = queryWindows?(connection, ids(windowId), 1)?.takeRetainedValue(),
      let iterator = copyWindows?(query)?.takeRetainedValue(),
      advance?(iterator) == true,
      let radii = cornerRadii?(iterator)?.takeUnretainedValue() as? [Double]
    else { return nil }
    return radii.first
  }

  /// Moves one of our windows now. AppKit would hold the move until its next display refresh.
  static func move(_ windowId: UInt32, to topLeft: CGPoint) {
    _ = withUnsafePointer(to: topLeft) { moveWindow?(connection, windowId, $0) }
  }

  static func move(_ windowId: UInt32, toSpaceOf other: UInt32) {
    let allSpaces: Int32 = 7
    guard
      let spaces = copySpaces?(connection, allSpaces, ids(other))?.takeRetainedValue()
        as? [UInt64],
      let space = spaces.first
    else { return }
    moveToSpace?(connection, ids(windowId), space)
  }

  private static func ids(_ windowId: UInt32) -> CFArray {
    [NSNumber(value: Int32(bitPattern: windowId))] as CFArray
  }
}

/// The outline and the agent's cursor, drawn by the compositor so resizing repaints nothing.
private final class OutlineLayers {
  private static let borderWidth = 2.5
  private static let glowRadius = 5.0
  private static let glowReach = 20.0
  private static let easeOut = CAMediaTimingFunction(controlPoints: 0.22, 1, 0.36, 1)
  private static let indigo = CGColor(srgbRed: 99 / 255, green: 102 / 255, blue: 241 / 255, alpha: 0.92)

  let root = CALayer()
  // AppKit owns clipping and orientation on a view's root layer, so they are set one layer down.
  private let outline = CALayer()
  private let glow = CALayer()
  private let cursor = CAShapeLayer()
  private let ripple = CALayer()
  private var lastClick = 0.0

  init() {
    root.addSublayer(outline)
    outline.isGeometryFlipped = true
    outline.masksToBounds = true
    outline.borderWidth = Self.borderWidth

    glow.shadowOpacity = 1
    glow.shadowOffset = .zero
    glow.shadowRadius = Self.glowRadius

    let arrow = CGMutablePath()
    arrow.addLines(between: [
      CGPoint(x: 1.1, y: 1.1), CGPoint(x: 17.5, y: 7.8), CGPoint(x: 10.5, y: 9.7),
      CGPoint(x: 9.7, y: 10.5), CGPoint(x: 7.8, y: 17.5),
    ])
    arrow.closeSubpath()
    cursor.path = arrow
    cursor.fillColor = .white
    cursor.strokeColor = CGColor(srgbRed: 79 / 255, green: 70 / 255, blue: 229 / 255, alpha: 1)
    cursor.lineWidth = 2
    cursor.lineJoin = .round
    cursor.shadowOpacity = 0.38
    cursor.shadowOffset = CGSize(width: 0, height: 2)
    cursor.shadowRadius = 2
    cursor.opacity = 0

    ripple.bounds = CGRect(x: 0, y: 0, width: 34, height: 34)
    ripple.cornerRadius = 17
    ripple.borderWidth = 2
    ripple.borderColor = Self.indigo
    ripple.backgroundColor = Self.indigo.copy(alpha: 0.18)
    ripple.opacity = 0

    for layer in [glow, ripple, cursor] { outline.addSublayer(layer) }
  }

  func setShape(size: CGSize, cornerRadius: Double, scale: Double) {
    let bounds = CGRect(origin: .zero, size: size)
    let radius = min(cornerRadius, size.width / 2, size.height / 2)
    outline.frame = bounds
    outline.cornerRadius = radius
    glow.frame = bounds
    // A ring just outside the edge, whose blur falls inward.
    glow.shadowPath = CGPath(
      rect: bounds.insetBy(dx: -Self.glowReach, dy: -Self.glowReach), transform: nil
    ).subtracting(
      CGPath(roundedRect: bounds, cornerWidth: radius, cornerHeight: radius, transform: nil))
    cursor.contentsScale = scale
  }

  func apply(_ look: OutlineLook) {
    outline.borderColor = Self.color(look.borderColor)
    glow.shadowColor = Self.color(look.glowColor)

    guard let target = look.cursor else {
      cursor.opacity = 0
      return
    }
    let point = CGPoint(x: target.x.rounded(), y: target.y.rounded())
    CATransaction.begin()
    CATransaction.setAnimationDuration(0.3)
    CATransaction.setAnimationTimingFunction(Self.easeOut)
    // Appears in place instead of flying in from the corner.
    if cursor.opacity == 0 || NSWorkspace.shared.accessibilityDisplayShouldReduceMotion {
      CATransaction.setDisableActions(true)
    }
    cursor.position = point
    cursor.opacity = 1
    CATransaction.commit()

    guard target.kind == "click", target.timestampMs != lastClick else { return }
    lastClick = target.timestampMs
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    ripple.position = point
    CATransaction.commit()
    let fade = CABasicAnimation(keyPath: "opacity")
    fade.fromValue = 0.9
    fade.toValue = 0
    let grow = CABasicAnimation(keyPath: "transform.scale")
    grow.fromValue = 0.3
    grow.toValue = 1.35
    let click = CAAnimationGroup()
    click.animations = [fade, grow]
    click.duration = 0.4
    click.timingFunction = Self.easeOut
    ripple.add(click, forKey: "click")
  }

  /// Reads the CSS `rgba(r, g, b, a)` colors the other platforms' overlay uses.
  private static func color(_ css: String) -> CGColor {
    let parts = css.split { !"0123456789.".contains($0) }.compactMap { Double($0) }
    guard parts.count == 4 else { return indigo }
    return CGColor(
      srgbRed: parts[0] / 255, green: parts[1] / 255, blue: parts[2] / 255, alpha: parts[3])
  }
}

/// Draws an outline on another app's window. It has the window's exact frame, corners, and place in
/// the stack, so whatever covers a point of the window's edge covers the outline there too.
@MainActor
final class WindowOutline {
  private struct Target: Equatable {
    var frame: CGRect
    var onScreen: Bool
    var layer: Int
    var active: Bool
    var cornerRadius: Double
  }

  private typealias CreateWindowList = @convention(c) (UInt32, UInt32) -> Unmanaged<CFArray>?

  private static let fallbackCornerRadius = 10.0
  private static let checkInterval = 0.05
  private static let checkIntervalWithoutEvents = 0.008
  private static let settleTime = 0.25

  private let windowId: UInt32
  private let writer: LineWriter
  private let layers = OutlineLayers()
  private let window: NSWindow
  // Returns bare window numbers, far cheaper than full descriptions, but Swift hides it.
  private let createWindowList = dlsym(
    UnsafeMutableRawPointer(bitPattern: -2), "CGWindowListCreate"
  ).map { unsafeBitCast($0, to: CreateWindowList.self) }
  private var target: Target?
  private var reported: Target?
  private var movedAt = 0.0
  private var hasLook = false
  private var shown = false

  private init(windowId: UInt32, writer: LineWriter) {
    self.windowId = windowId
    self.writer = writer
    window = NSWindow(
      contentRect: CGRect(x: 0, y: 0, width: 1, height: 1), styleMask: .borderless,
      backing: .buffered, defer: false)
    window.isOpaque = false
    window.backgroundColor = .clear
    window.hasShadow = false
    window.ignoresMouseEvents = true
    window.animationBehavior = .none
    window.collectionBehavior = [.transient, .ignoresCycle, .fullScreenAuxiliary]
    let view = NSView()
    view.layer = layers.root
    view.wantsLayer = true
    window.contentView = view
  }

  static func run(windowId: UInt32, writer: LineWriter) -> Never {
    let app = NSApplication.shared
    // macOS never makes a background-only process the front app.
    app.setActivationPolicy(.prohibited)
    // A covered window would otherwise let App Nap slow the process down.
    let activity = ProcessInfo.processInfo.beginActivity(
      options: [.userInitiatedAllowingIdleSystemSleep, .latencyCritical],
      reason: "Following a window")
    let outline = WindowOutline(windowId: windowId, writer: writer)

    let observed = SkyLight.observe(
      windowId, context: Unmanaged.passUnretained(outline).toOpaque()
    ) { _, _, _, context, _ in
      guard let context else { return }
      let outline = Unmanaged<WindowOutline>.fromOpaque(context).takeUnretainedValue()
      MainActor.assumeIsolated { outline.sync() }
    }
    let interval = observed ? checkInterval : checkIntervalWithoutEvents
    let timer = Timer(timeInterval: interval, repeats: true) { _ in
      MainActor.assumeIsolated { outline.sync() }
    }
    RunLoop.main.add(timer, forMode: .common)

    DispatchQueue.global(qos: .userInteractive).async {
      while let line = readLine() {
        guard let look = try? JSONDecoder().decode(OutlineLook.self, from: Data(line.utf8)) else {
          continue
        }
        DispatchQueue.main.async { MainActor.assumeIsolated { outline.show(look) } }
      }
      // The parent exited or closed the pipe.
      exit(0)
    }
    outline.sync()
    // NSApplication.run() asks macOS to bring this process to the front, which can take the keyboard
    // from the user. A plain run loop misses window events, so the outline would trail its window.
    while true {
      withExtendedLifetime((outline, activity)) {
        autoreleasepool {
          if let event = app.nextEvent(
            matching: .any, until: .distantFuture, inMode: .default, dequeue: true)
          {
            app.sendEvent(event)
          }
        }
      }
    }
  }

  private func show(_ look: OutlineLook) {
    hasLook = true
    layers.apply(look)
    sync()
  }

  private func sync() {
    guard let next = read() else {
      writer.write(GonePayload())
      exit(0)
    }
    let previous = target
    target = next
    if next.frame != previous?.frame { movedAt = ProcessInfo.processInfo.systemUptime }

    if next.onScreen && hasLook {
      place(next, previous: previous)
    } else if shown {
      shown = false
      window.orderOut(nil)
    }
    report(next)
  }

  private func place(_ next: Target, previous: Target?) {
    if !shown || next.frame != previous?.frame || next.cornerRadius != previous?.cornerRadius {
      // AppKit counts up from the bottom of the main display.
      let origin = CGPoint(
        x: next.frame.minX, y: CGDisplayBounds(CGMainDisplayID()).height - next.frame.maxY)
      if shown && next.frame.size == previous?.frame.size
        && next.cornerRadius == previous?.cornerRadius
      {
        SkyLight.move(UInt32(window.windowNumber), to: next.frame.origin)
        window.setFrameOrigin(origin)
      } else {
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        window.setFrame(CGRect(origin: origin, size: next.frame.size), display: false)
        layers.setShape(
          size: next.frame.size, cornerRadius: next.cornerRadius, scale: window.backingScaleFactor)
        CATransaction.commit()
      }
    }
    if !shown || next.layer != previous?.layer {
      window.level = NSWindow.Level(rawValue: next.layer)
    }
    guard !shown || windowAbove() != UInt32(window.windowNumber) else { return }
    window.order(.above, relativeTo: Int(windowId))
    if !shown {
      shown = true
      SkyLight.move(UInt32(window.windowNumber), toSpaceOf: windowId)
    }
  }

  /// Tells the parent when the window appears, disappears, changes app focus, or comes to rest.
  private func report(_ next: Target) {
    if let reported, next.onScreen == reported.onScreen, next.active == reported.active {
      let settled = ProcessInfo.processInfo.systemUptime - movedAt >= Self.settleTime
      guard settled, next.frame != reported.frame else { return }
    }
    reported = next
    writer.write(
      WindowPayload(
        x: next.frame.minX, y: next.frame.minY, width: next.frame.width,
        height: next.frame.height, onScreen: next.onScreen, active: next.active))
  }

  private func read() -> Target? {
    var ids: [UnsafeRawPointer?] = [UnsafeRawPointer(bitPattern: UInt(windowId))]
    guard
      let windows = CGWindowListCreateDescriptionFromArray(CFArrayCreate(nil, &ids, 1, nil))
        as? [[CFString: Any]],
      let window = windows.first,
      let bounds = window[kCGWindowBounds] as? NSDictionary,
      let frame = CGRect(dictionaryRepresentation: bounds)
    else { return nil }
    return Target(
      frame: frame,
      onScreen: window[kCGWindowIsOnscreen] as? Bool ?? false,
      layer: window[kCGWindowLayer] as? Int ?? 0,
      active: window[kCGWindowOwnerPID] as? Int32
        == NSWorkspace.shared.frontmostApplication?.processIdentifier,
      cornerRadius: SkyLight.cornerRadius(of: windowId) ?? Self.fallbackCornerRadius)
  }

  private func windowAbove() -> UInt32? {
    let option = CGWindowListOption.optionOnScreenAboveWindow.rawValue
    guard let list = createWindowList?(option, windowId)?.takeRetainedValue() else { return nil }
    let count = CFArrayGetCount(list)
    guard count > 0 else { return nil }
    return UInt32(truncatingIfNeeded: Int(bitPattern: CFArrayGetValueAtIndex(list, count - 1)))
  }
}

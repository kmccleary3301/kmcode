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
  /// Red, green, and blue up to 255. Each agent has its own.
  let color: [Double]
  let cursor: Cursor?
}

private func describeWindow(_ windowId: UInt32) -> [CFString: Any]? {
  var ids: [UnsafeRawPointer?] = [UnsafeRawPointer(bitPattern: UInt(windowId))]
  let windows = CGWindowListCreateDescriptionFromArray(CFArrayCreate(nil, &ids, 1, nil))
  return (windows as? [[CFString: Any]])?.first
}

private func frame(of description: [CFString: Any]) -> CGRect? {
  (description[kCGWindowBounds] as? NSDictionary).flatMap {
    CGRect(dictionaryRepresentation: $0)
  }
}

func windowFrame(_ windowId: UInt32) -> CGRect? {
  describeWindow(windowId).flatMap(frame(of:))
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

/// The agent's cursor. It glides to each new spot, leaning into the move, and shows what it does
/// there: a dip and a ripple for a click, a waggle for keys, and a slow sway while the agent thinks.
private final class AgentCursor {
  private static let glide = CAMediaTimingFunction(controlPoints: 0.45, 0.05, 0.1, 1)
  private static let easeOut = CAMediaTimingFunction(controlPoints: 0.22, 1, 0.36, 1)
  private static let maxLean = 0.3
  private static let haloRadius = 26.0

  /// Sits at the tip, so everything below turns and grows around the point being used.
  let layer = CALayer()
  private let arrow = CALayer()
  private let arrowShape = CAShapeLayer()
  private let halo = CAGradientLayer()
  private let ripple = CALayer()
  private var shown: Double?

  init() {
    layer.opacity = 0

    halo.type = .radial
    halo.startPoint = CGPoint(x: 0.5, y: 0.5)
    halo.endPoint = CGPoint(x: 1, y: 1)
    halo.frame = CGRect(x: 6, y: 6, width: 0, height: 0)
      .insetBy(dx: -Self.haloRadius, dy: -Self.haloRadius)

    ripple.bounds = CGRect(x: 0, y: 0, width: 36, height: 36)
    ripple.cornerRadius = 18
    ripple.borderWidth = 2
    ripple.opacity = 0

    let shape = Self.shape()
    arrowShape.path = shape
    arrowShape.strokeColor = .white
    arrowShape.lineWidth = 1.75
    arrowShape.lineJoin = .round
    arrowShape.shadowPath = shape.copy(
      strokingWithWidth: 1.75, lineCap: .round, lineJoin: .round, miterLimit: 1
    ).union(shape)
    arrowShape.shadowOpacity = 0.45
    arrowShape.shadowOffset = CGSize(width: 0, height: 1)
    arrowShape.shadowRadius = 1.75
    arrow.addSublayer(arrowShape)

    for sublayer in [halo, ripple, arrow] { layer.addSublayer(sublayer) }
  }

  private static func shape() -> CGPath {
    let tip = CGPoint(x: 1.3, y: 1.3)
    let right = CGPoint(x: 17.1, y: 6.5)
    let notch = CGPoint(x: 10.8, y: 10.8)
    let bottom = CGPoint(x: 6.5, y: 17.1)
    let path = CGMutablePath()
    path.move(to: CGPoint(x: (tip.x + right.x) / 2, y: (tip.y + right.y) / 2))
    path.addArc(tangent1End: right, tangent2End: notch, radius: 1.5)
    path.addArc(tangent1End: notch, tangent2End: bottom, radius: 2)
    path.addArc(tangent1End: bottom, tangent2End: tip, radius: 1.5)
    path.addArc(tangent1End: tip, tangent2End: right, radius: 1.9)
    path.closeSubpath()
    return path
  }

  func setScale(_ scale: Double) {
    arrowShape.contentsScale = scale
  }

  func setColor(_ color: CGColor) {
    // Lightened, so the see-through fill still stands out from the halo behind it.
    let fill = (color.components ?? []).prefix(3).map { $0 * 0.7 + 0.3 }
    arrowShape.fillColor = CGColor(srgbRed: fill[0], green: fill[1], blue: fill[2], alpha: 0.6)
    halo.colors = [0.5, 0.2, 0].map { color.copy(alpha: $0)! }
    ripple.borderColor = color.copy(alpha: 0.92)
    ripple.backgroundColor = color.copy(alpha: 0.2)
  }

  func show(_ target: OutlineLook.Cursor?) {
    guard let target else {
      shown = nil
      layer.opacity = 0
      return
    }
    guard target.timestampMs != shown else { return }
    let appearing = shown == nil
    shown = target.timestampMs

    // A new move starts from wherever the last one has got to.
    let from = (layer.presentation() ?? layer).position
    let to = CGPoint(x: target.x.rounded(), y: target.y.rounded())
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    layer.position = to
    CATransaction.commit()
    layer.opacity = 1

    let still = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
    let travel = appearing || still ? 0 : glide(from: from, to: to)
    let arrival = CACurrentMediaTime() + travel
    if target.kind == "click" {
      spread(at: arrival)
      if !still { dip(at: arrival) }
    } else if !still {
      arrow.add(Self.turn([0, 0.17, -0.13, 0.09, -0.05, 0], at: arrival, for: 0.6), forKey: "act")
    }
    guard !still else { return }
    // Most of each round is rest. 30 frames a second is enough for it and costs less.
    let sway = Self.turn(
      [0, 0.1, -0.08, 0.05, 0, 0], times: [0, 0.1, 0.21, 0.32, 0.42, 1], at: arrival + 1.4,
      for: 3.2)
    sway.repeatCount = .infinity
    sway.preferredFrameRateRange = CAFrameRateRange(minimum: 15, maximum: 30, preferred: 30)
    arrow.add(sway, forKey: "think")
  }

  /// Returns how long the move takes: longer for far ones, but never long enough to fall behind.
  private func glide(from: CGPoint, to: CGPoint) -> Double {
    let move = CGVector(dx: to.x - from.x, dy: to.y - from.y)
    let distance = hypot(move.dx, move.dy)
    guard distance > 1 else { return 0 }
    let duration = min(0.65, 0.24 + distance / 1500)
    let slide = CABasicAnimation(keyPath: "position")
    slide.fromValue = from
    slide.toValue = to
    slide.duration = duration
    slide.timingFunction = Self.glide
    layer.add(slide, forKey: "glide")

    // The tail points down and right, so it trails behind a move to the right or upward.
    let lean = Self.maxLean * max(-1, min(1, (move.dx - move.dy) / 320))
    let angle = (arrow.presentation() ?? arrow).value(forKeyPath: "transform.rotation.z")
    arrow.removeAnimation(forKey: "act")
    arrow.removeAnimation(forKey: "think")
    arrow.add(
      Self.turn(
        [angle as? Double ?? 0, lean, -lean * 0.3, 0], times: [0, 0.35, 0.82, 1],
        at: CACurrentMediaTime(), for: duration * 1.3),
      forKey: "lean")
    return duration
  }

  private static func turn(
    _ angles: [Double], times: [NSNumber]? = nil, at start: Double, for duration: Double
  ) -> CAKeyframeAnimation {
    let turn = CAKeyframeAnimation(keyPath: "transform.rotation.z")
    turn.values = angles
    turn.keyTimes = times
    turn.calculationMode = .cubic
    turn.isAdditive = true
    turn.beginTime = start
    turn.duration = duration
    return turn
  }

  private func dip(at start: Double) {
    let dip = CAKeyframeAnimation(keyPath: "transform.scale")
    dip.values = [1, 0.78, 1.05, 1]
    dip.keyTimes = [0, 0.3, 0.7, 1]
    dip.calculationMode = .cubic
    dip.beginTime = start
    dip.duration = 0.32
    arrow.add(dip, forKey: "act")
  }

  private func spread(at start: Double) {
    let fade = CABasicAnimation(keyPath: "opacity")
    fade.fromValue = 0.9
    fade.toValue = 0
    let grow = CABasicAnimation(keyPath: "transform.scale")
    grow.fromValue = 0.25
    grow.toValue = 1.3
    let spread = CAAnimationGroup()
    spread.animations = [fade, grow]
    spread.beginTime = start
    spread.duration = 0.45
    spread.timingFunction = Self.easeOut
    ripple.add(spread, forKey: "spread")
  }
}

/// The outline and the agent's cursor, drawn by the compositor so resizing repaints nothing.
private final class OutlineLayers {
  private static let borderWidth = 2.5
  private static let glowRadius = 5.0
  private static let glowReach = 20.0

  let root = CALayer()
  // AppKit owns clipping and orientation on a view's root layer, so they are set one layer down.
  private let outline = CALayer()
  private let glow = CALayer()
  private let cursor = AgentCursor()

  init() {
    root.addSublayer(outline)
    outline.isGeometryFlipped = true
    outline.masksToBounds = true
    outline.borderWidth = Self.borderWidth

    glow.shadowOpacity = 1
    glow.shadowOffset = .zero
    glow.shadowRadius = Self.glowRadius

    for layer in [glow, cursor.layer] { outline.addSublayer(layer) }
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
    cursor.setScale(scale)
  }

  func apply(_ look: OutlineLook) {
    guard look.color.count == 3 else { return }
    let color = CGColor(
      srgbRed: look.color[0] / 255, green: look.color[1] / 255, blue: look.color[2] / 255, alpha: 1)
    outline.borderColor = color.copy(alpha: 0.92)
    glow.shadowColor = color.copy(alpha: 0.35)
    cursor.setColor(color)
    cursor.show(look.cursor)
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
    guard let window = describeWindow(windowId), let frame = frame(of: window)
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

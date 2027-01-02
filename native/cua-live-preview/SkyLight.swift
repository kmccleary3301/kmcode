import AppKit

func describeWindow(_ windowId: UInt32) -> [CFString: Any]? {
  var ids: [UnsafeRawPointer?] = [UnsafeRawPointer(bitPattern: UInt(windowId))]
  let windows = CGWindowListCreateDescriptionFromArray(CFArrayCreate(nil, &ids, 1, nil))
  return (windows as? [[CFString: Any]])?.first
}

func frame(of description: [CFString: Any]) -> CGRect? {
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

/// What AppKit does not offer for another app's windows: when one changes, its corner radius, its
/// Space, and whether its app hears that it is covered. Each is optional, so a macOS update that
/// drops one only loses that part.
enum SkyLight {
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

  private static let enableCoverNotices = symbol(
    "SLSPackagesEnableWindowOcclusionNotifications",
    as: (@convention(c) (Int32, UInt32, Bool, UnsafeMutablePointer<UInt8>) -> Int32).self)
  private static let setEventWindowLocation = symbol(
    "CGEventSetWindowLocation", as: (@convention(c) (CGEvent, CGPoint) -> Void).self)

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

  /// Sets whether the app hears when other windows cover this one or uncover it. Returns whether any
  /// of it is in view now, or nil if that cannot be told.
  @discardableResult
  static func setCoverNotices(_ enabled: Bool, for windowId: UInt32) -> Bool? {
    var inView: UInt8 = 0
    guard enableCoverNotices?(connection, windowId, enabled, &inView) == 0 else { return nil }
    return inView != 0
  }

  /// Where in its window an event happened. Without it, web pages ignore events while covered.
  static func setLocation(of event: CGEvent, inWindow point: CGPoint) {
    setEventWindowLocation?(event, point)
  }

  private static func ids(_ windowId: UInt32) -> CFArray {
    [NSNumber(value: Int32(bitPattern: windowId))] as CFArray
  }
}

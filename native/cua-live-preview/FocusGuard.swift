import AppKit

/// Gives the keyboard straight back when an app that opens or receives background input takes it.
/// Chrome and others come forward by themselves on launch or AXPress, whatever was requested.
enum FocusGuard {
  /// An app can show its first window after its launch is reported.
  private static let launchTail = 3.0
  /// Background input (like AXPress on a web link) can trigger activation shortly after returning.
  private static let inputTail = 0.35
  /// A click or a released Cmd+Tab this recent means that the user chose the app.
  private static let choiceAge = 0.3

  /// Guards against the target, which is a name, bundle id, path or link, and against every app that
  /// was not running yet. Ends soon after the parent closes the pipe.
  static func serve(target: String?, writer: LineWriter) -> Never {
    let workspace = NSWorkspace.shared
    let running = Set(workspace.runningApplications.map(\.processIdentifier))
    let linkApp = target.flatMap { URL(string: $0) }.flatMap {
      $0.scheme == nil ? nil : workspace.urlForApplication(toOpen: $0)
    }
    runLoop(tail: launchTail, writer: writer) { app in
      let opened =
        !running.contains(app.processIdentifier) || (linkApp != nil && app.bundleURL == linkApp)
        || target.map { isNamed(app, $0) } == true
      return opened && (!app.isFinishedLaunching || !userJustChose())
    }
  }

  /// Guards against a specific running process stealing activation during background input actions
  /// (e.g., Chromium's AXPress activating the browser window when clicking a link).
  static func servePid(_ targetPid: Int32, tail: Double?, writer: LineWriter) -> Never {
    runLoop(tail: tail ?? inputTail, writer: writer) { app in
      app.processIdentifier == targetPid && !userJustChose()
    }
  }

  private static func runLoop(
    tail: Double,
    writer: LineWriter,
    shouldRestore: @escaping (NSRunningApplication) -> Bool
  ) -> Never {
    let workspace = NSWorkspace.shared
    var front = workspace.frontmostApplication

    workspace.notificationCenter.addObserver(
      forName: NSWorkspace.didActivateApplicationNotification, object: nil, queue: .main
    ) { notification in
      guard
        let app = notification.userInfo?[NSWorkspace.applicationUserInfoKey]
          as? NSRunningApplication
      else { return }
      if let front, app != front, shouldRestore(app) {
        if !front.activate(options: []) {
          _ = front.activate(options: [.activateIgnoringOtherApps])
        }
      } else {
        front = app
      }
    }
    writer.write(["type": "guarding"])

    DispatchQueue.global().async {
      while readLine() != nil {}
      DispatchQueue.main.asyncAfter(deadline: .now() + tail) { exit(0) }
    }
    RunLoop.main.run()
    exit(0)
  }

  private static func isNamed(_ app: NSRunningApplication, _ target: String) -> Bool {
    [
      app.localizedName, app.bundleIdentifier, app.bundleURL?.path,
      app.bundleURL?.deletingPathExtension().lastPathComponent,
    ].contains { $0?.caseInsensitiveCompare(target) == .orderedSame }
  }

  private static func userJustChose() -> Bool {
    [CGEventType.leftMouseDown, .flagsChanged].contains {
      CGEventSource.secondsSinceLastEventType(.hidSystemState, eventType: $0) < choiceAge
    }
  }
}

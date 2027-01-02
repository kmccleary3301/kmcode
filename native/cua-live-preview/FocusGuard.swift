import AppKit

/// Gives the keyboard straight back when an app that opens in the background takes it. Chrome and
/// others come forward by themselves, whatever the launcher asked for.
enum FocusGuard {
  /// An app can show its first window after its launch is reported.
  private static let tail = 3.0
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
    var front = workspace.frontmostApplication

    workspace.notificationCenter.addObserver(
      forName: NSWorkspace.didActivateApplicationNotification, object: nil, queue: .main
    ) { notification in
      guard
        let app = notification.userInfo?[NSWorkspace.applicationUserInfoKey]
          as? NSRunningApplication
      else { return }
      let opened =
        !running.contains(app.processIdentifier) || (linkApp != nil && app.bundleURL == linkApp)
        || target.map { isNamed(app, $0) } == true
      // Nobody can choose an app that is still starting.
      if let front, opened, app != front, !app.isFinishedLaunching || !userJustChose() {
        front.activate(options: [])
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

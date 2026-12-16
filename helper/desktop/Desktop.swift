// The real screen and input for desktop control (RULES D1). One call, one step: capture one window of one app to standard output, or one click or
// one line of typing into it. It only checks the two macOS permissions and never asks for them: the person grants them in System Settings.
import AppKit
import ScreenCaptureKit

func end(_ code: Int32) -> Never { exit(code) } // 2 no permission, 3 no window, 4 the person, 5 not in front, 6 outside the window
let args = Array(CommandLine.arguments.dropFirst())
guard args.count >= 2 else { end(1) }
let command = args[0], bundle = args[1]
guard let app = NSRunningApplication.runningApplications(withBundleIdentifier: bundle).first else { end(3) }
let pid = app.processIdentifier

func windows() -> [[String: Any]] {
  CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
}
func owner(_ w: [String: Any]) -> pid_t { pid_t(w[kCGWindowOwnerPID as String] as? Int ?? 0) }
func layer(_ w: [String: Any]) -> Int { w[kCGWindowLayer as String] as? Int ?? 0 }
func bounds(_ w: [String: Any]) -> CGRect {
  guard let d = w[kCGWindowBounds as String] as? NSDictionary, let r = CGRect(dictionaryRepresentation: d) else { return .zero }
  return r
}
/// The app's frontmost ordinary window.
guard let target = windows().first(where: { owner($0) == pid && layer($0) == 0 }), let targetID = target[kCGWindowNumber as String] as? CGWindowID else { end(3) }

if command == "capture" {
  guard CGPreflightScreenCaptureAccess() else { end(2) }
  _ = NSApplication.shared
  Task {
    do {
      let content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true)
      guard let window = content.windows.first(where: { $0.windowID == targetID && $0.owningApplication?.processID == pid }) else { end(3) }
      let config = SCStreamConfiguration()
      // One pixel per point, so a click is given in the picture's own coordinates.
      config.width = Int(window.frame.width)
      config.height = Int(window.frame.height)
      config.showsCursor = false
      let image = try await SCScreenshotManager.captureImage(contentFilter: SCContentFilter(desktopIndependentWindow: window), configuration: config)
      guard let png = NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]) else { end(1) }
      FileHandle.standardOutput.write(png)
      end(0)
    } catch { end(1) }
  }
  RunLoop.main.run()
}

guard AXIsProcessTrusted() else { end(2) }
let began = Date()
/// Any key, button or pointer movement from the hardware since this step began. Posted events do not count in this state.
func personActed() -> Bool {
  let types: [CGEventType] = [.keyDown, .flagsChanged, .leftMouseDown, .rightMouseDown, .otherMouseDown, .mouseMoved, .scrollWheel, .leftMouseDragged, .rightMouseDragged, .otherMouseDragged]
  return types.contains { CGEventSource.secondsSinceLastEventType(.hidSystemState, eventType: $0) < Date().timeIntervalSince(began) }
}
func inFront() -> Bool { NSWorkspace.shared.frontmostApplication?.processIdentifier == pid }

app.activate()
for _ in 0..<40 where !inFront() { RunLoop.current.run(until: Date().addingTimeInterval(0.05)) }
if personActed() { end(4) }
guard inFront() else { end(5) }
let source = CGEventSource(stateID: .privateState)
func post(_ event: CGEvent?) { event?.post(tap: .cgSessionEventTap) }

if command == "click", args.count == 4, let x = Double(args[2]), let y = Double(args[3]) {
  let frame = bounds(target)
  guard x >= 0, y >= 0, x < frame.width, y < frame.height else { end(6) }
  let point = CGPoint(x: frame.minX + x, y: frame.minY + y)
  // Whatever is on top at that point must be the listed app's own.
  // Banners and menus count. Only the pointer's own window and the Dock's full-screen backdrop are looked through.
  let top = windows().first {
    layer($0) < Int(CGWindowLevelForKey(.cursorWindow)) && ($0[kCGWindowOwnerName as String] as? String != "Dock")
      && ($0[kCGWindowAlpha as String] as? Double ?? 1) > 0 && bounds($0).contains(point)
  }
  guard let top, owner(top) == pid else { end(5) }
  if personActed() { end(4) }
  post(CGEvent(mouseEventSource: source, mouseType: .leftMouseDown, mouseCursorPosition: point, mouseButton: .left))
  post(CGEvent(mouseEventSource: source, mouseType: .leftMouseUp, mouseCursorPosition: point, mouseButton: .left))
  end(0)
}

if command == "type" {
  let text = String(data: FileHandle.standardInput.readDataToEndOfFile(), encoding: .utf8) ?? ""
  for character in text {
    if personActed() { end(4) }
    guard inFront() else { end(5) }
    var units = Array(String(character).utf16)
    for down in [true, false] {
      let event = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: down)
      event?.flags = []
      event?.keyboardSetUnicodeString(stringLength: units.count, unicodeString: &units)
      post(event)
    }
    // Running the loop, not sleeping, is what lets AppKit notice that another app came to the front.
    RunLoop.current.run(until: Date().addingTimeInterval(0.01))
  }
  end(0)
}
end(1)

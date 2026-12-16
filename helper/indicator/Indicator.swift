// The helper's own stop button and "agent is acting" sign, outside the agent. It reads the helper's session marks and runs the helper's stop
// command; it never talks to the hub. Control-Option-Command-period stops from anywhere.
import AppKit
import Carbon.HIToolbox

let args = Array(CommandLine.arguments.dropFirst())
let sessions = URL(fileURLWithPath: args[0]).appendingPathComponent("sessions").path
let desktopOn = URL(fileURLWithPath: args[0]).appendingPathComponent("desktop-on").path
let stopCommand = Array(args.dropFirst())

func runStop() {
  let task = Process()
  task.executableURL = URL(fileURLWithPath: stopCommand[0])
  task.arguments = Array(stopCommand.dropFirst())
  try? task.run()
}

final class Indicator: NSObject, NSApplicationDelegate {
  let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
  var label: NSPanel!
  var hotKey: EventHotKeyRef?

  func applicationDidFinishLaunching(_: Notification) {
    let menu = NSMenu()
    let stopItem = NSMenuItem(title: "Stop the agent (Control-Option-Command-period)", action: #selector(stop), keyEquivalent: "")
    stopItem.target = self
    menu.addItem(stopItem)
    item.menu = menu

    label = NSPanel(contentRect: NSRect(x: 0, y: 0, width: 220, height: 30), styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
    label.level = .statusBar
    label.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
    label.ignoresMouseEvents = true
    let text = NSTextField(labelWithString: "MaiPai agent is acting")
    text.alignment = .center
    text.frame = NSRect(x: 0, y: 6, width: 220, height: 18)
    let view = NSView(frame: NSRect(x: 0, y: 0, width: 220, height: 30))
    view.wantsLayer = true
    view.layer?.borderWidth = 3
    view.layer?.borderColor = NSColor.systemRed.cgColor
    view.addSubview(text)
    label.contentView = view
    if let screen = NSScreen.main { label.setFrameOrigin(NSPoint(x: screen.visibleFrame.maxX - 236, y: screen.visibleFrame.maxY - 46)) }

    var type = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
    InstallEventHandler(GetApplicationEventTarget(), { _, _, _ in runStop(); return noErr }, 1, &type, nil, nil)
    RegisterEventHotKey(UInt32(kVK_ANSI_Period), UInt32(controlKey | optionKey | cmdKey), EventHotKeyID(signature: 0x4D504149, id: 1), GetApplicationEventTarget(), 0, &hotKey)

    Timer.scheduledTimer(withTimeInterval: 0.3, repeats: true) { _ in self.refresh() }
    refresh()
  }

  func refresh() {
    let acting = !((try? FileManager.default.contentsOfDirectory(atPath: sessions)) ?? []).filter { $0.hasSuffix(".json") }.isEmpty || FileManager.default.fileExists(atPath: desktopOn)
    item.button?.title = acting ? "● Agent acting" : "MaiPai"
    if acting { label.orderFrontRegardless() } else { label.orderOut(nil) }
    if getppid() == 1 { NSApp.terminate(nil) }
  }

  @objc func stop() { runStop() }
}

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let delegate = Indicator()
app.delegate = delegate
app.run()

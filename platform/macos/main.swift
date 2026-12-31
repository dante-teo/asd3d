import AppKit

// Double-clicking a package reveals its manifest. Only the CLI executes project code.
final class ProjectViewer: NSObject, NSApplicationDelegate {
    func application(_ application: NSApplication, open urls: [URL]) {
        let manifests = urls.filter { $0.pathExtension == "asd3d" }
            .map { $0.appendingPathComponent("project.json") }
        if !manifests.isEmpty {
            NSWorkspace.shared.activateFileViewerSelecting(manifests)
        }
        application.terminate(nil)
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.terminate(nil)
    }
}

let app = NSApplication.shared
let delegate = ProjectViewer()
app.delegate = delegate
app.run()

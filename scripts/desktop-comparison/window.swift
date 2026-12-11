import CoreGraphics
import Foundation

let pid = Int(CommandLine.arguments[1])!
let deadline = Date().addingTimeInterval(60)
var sizes = Set<String>()
repeat {
    let windows = CGWindowListCopyWindowInfo(.optionOnScreenOnly, kCGNullWindowID) as? [[String: Any]] ?? []
    for window in windows where window[kCGWindowOwnerPID as String] as? Int == pid {
        guard let bounds = window[kCGWindowBounds as String] as? [String: Double],
              let width = bounds["Width"], let height = bounds["Height"] else { continue }
        sizes.insert("\(Int(width)) × \(Int(height))")
        // The startup and settings windows are at most 540 × 480 points.
        if width >= 800 && height >= 560 {
            print("PID \(pid): main window \(Int(width)) × \(Int(height)) points")
            exit(0)
        }
    }
    Thread.sleep(forTimeInterval: 0.25)
} while Date() < deadline

fputs("Main comparison window did not open for PID \(pid). Other window sizes: \(sizes.sorted()).\n", stderr)
exit(1)

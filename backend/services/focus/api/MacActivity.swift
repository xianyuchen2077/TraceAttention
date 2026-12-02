import AppKit
import CoreGraphics

enum MacActivity {
    static func permissionStatus() -> [String: String] {
        guard #available(macOS 10.15, *) else { return ["status":"unavailable"] }
        return ["status":CGPreflightScreenCaptureAccess() ? "ok" : "denied"]
    }

    static func sample() -> [String: String] {
        guard #available(macOS 10.15, *) else { return ["status": "unavailable"] }
        guard CGPreflightScreenCaptureAccess() else { return ["status": "denied"] }
        guard let front = NSWorkspace.shared.frontmostApplication,
              let app = front.localizedName,
              let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID)
                as? [[String: Any]] else { return ["status": "unavailable"] }
        let active = windows.first {
            ($0[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value == front.processIdentifier &&
            ($0[kCGWindowLayer as String] as? NSNumber)?.intValue == 0
        }
        return ["status": "ok", "app": app, "title": active?[kCGWindowName as String] as? String ?? ""]
    }

    static func requestPermission() -> [String: String] {
        guard #available(macOS 10.15, *) else { return ["status": "unavailable"] }
        if !CGPreflightScreenCaptureAccess() { _ = CGRequestScreenCaptureAccess() }
        return ["status": CGPreflightScreenCaptureAccess() ? "ok" : "denied"]
    }
}

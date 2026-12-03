import AppKit
import CoreGraphics

enum MacActivity {
    static func permissionStatus() -> [String: String] {
        guard #available(macOS 10.15, *) else { return ["status":"unavailable"] }
        return ["status":CGPreflightScreenCaptureAccess() ? "ok" : "denied"]
    }

    struct Target {
        let pid: pid_t
        let launched: Date
        let window: CGWindowID
    }

    static func restore(_ target: Target) -> [String:String] {
        guard CGPreflightScreenCaptureAccess() else { return ["status":"denied"] }
        guard let app = NSRunningApplication(processIdentifier:target.pid), !app.isTerminated,
              app.launchDate == target.launched,
              let rows = CGWindowListCopyWindowInfo([.optionOnScreenOnly,.excludeDesktopElements],kCGNullWindowID) as? [[String:Any]],
              rows.contains(where:{ ($0[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value == target.pid &&
                                    ($0[kCGWindowLayer as String] as? NSNumber)?.intValue == 0 &&
                                    ($0[kCGWindowNumber as String] as? NSNumber)?.uint32Value == target.window })
        else { return ["status":"unavailable"] }
        return ["status":app.activate(options:[.activateIgnoringOtherApps]) ? "ok" : "unavailable"]
    }

    static func sample(onTarget: ((Target)->Void)? = nil) -> [String: String] {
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
        if front.processIdentifier != ProcessInfo.processInfo.processIdentifier,
           let born = front.launchDate, let window = (active?[kCGWindowNumber as String] as? NSNumber)?.uint32Value,
           window > 0 { onTarget?(Target(pid:front.processIdentifier,launched:born,window:window)) }
        return ["status": "ok", "app": app, "title": active?[kCGWindowName as String] as? String ?? ""]
    }

    static func requestPermission() -> [String: String] {
        guard #available(macOS 10.15, *) else { return ["status": "unavailable"] }
        if !CGPreflightScreenCaptureAccess() { _ = CGRequestScreenCaptureAccess() }
        return ["status": CGPreflightScreenCaptureAccess() ? "ok" : "denied"]
    }
}

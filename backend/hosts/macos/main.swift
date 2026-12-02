import AppKit
import WebKit

struct Plugin: Decodable {
    let id: String
    let panel: String
    let pet: String
}

final class CatWindow: NSPanel {
    var toggle: (() -> Void)?
    var moveGroup: ((NSPoint) -> Void)?
    var start: (pointer: NSPoint, origin: NSPoint)?
    var dragged = false
    override var canBecomeKey: Bool { false }

    override func sendEvent(_ event: NSEvent) {
        let mouse = NSEvent.mouseLocation
        switch event.type {
        case .leftMouseDown:
            start = (mouse, frame.origin)
            dragged = false
        case .leftMouseDragged:
            guard let start = start else { return }
            let dx = mouse.x - start.pointer.x, dy = mouse.y - start.pointer.y
            if hypot(dx, dy) >= 4 { dragged = true }
            if dragged { moveGroup?(NSPoint(x: start.origin.x + dx, y: start.origin.y + dy)) }
        case .leftMouseUp:
            if start != nil && !dragged { toggle?() }
            start = nil
        default: super.sendEvent(event)
        }
    }
}

final class WorkPanel: NSPanel {
    override var canBecomeKey: Bool { true }
}

final class DesktopHost: NSObject, NSApplicationDelegate, WKScriptMessageHandlerWithReply, WKNavigationDelegate, WKUIDelegate, NSWindowDelegate {
    let displayName = Bundle.main.object(forInfoDictionaryKey: "CFBundleDisplayName") as? String ?? "TraceAttention Native"
    let root = Bundle.main.resourceURL!
    let verify = CommandLine.arguments.contains("--verify-flow")
    var pet: CatWindow!
    var panel: NSWindow!
    var panelView: WKWebView!
    var petView: WKWebView!
    var statusItem: NSStatusItem!
    var status = "idle"
    var hasReminder = false
    var tickTimer: Timer?
    var activity: NSObjectProtocol?
    var hiddenTickCount = 0
    var deliveringTick = false
    var startedVerification = false
    var loadedViews = Set<ObjectIdentifier>()
    var entries = [ObjectIdentifier: URL]()

    func applicationDidFinishLaunching(_ notification: Notification) {
        do {
            let data = try Data(contentsOf: root.appendingPathComponent("plugins/traceattention/plugin.json"))
            let plugin = try JSONDecoder().decode(Plugin.self, from: data)
            guard plugin.id == "traceattention" else { throw CocoaError(.fileReadCorruptFile) }
            pet = CatWindow(contentRect: NSRect(x: 0, y: 0, width: 162, height: 168), styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
            pet.isOpaque = false
            pet.backgroundColor = .clear
            pet.hasShadow = false
            pet.level = .floating
            pet.hidesOnDeactivate = false
            pet.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
            let work = NSScreen.main?.visibleFrame ?? NSRect(x: 0, y: 0, width: 900, height: 700)
            pet.setFrameOrigin(NSPoint(x: work.maxX - 180, y: work.minY + 22))
            petView = try makeView(plugin.pet, petOnly: true)
            petView.setValue(false, forKey: "drawsBackground")
            pet.contentView = petView
            panel = WorkPanel(contentRect: NSRect(x: 0, y: 0, width: 268, height: 250),
                              styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
            panel.level = .floating
            panel.hidesOnDeactivate = false
            panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
            panel.title = displayName
            panel.isReleasedWhenClosed = false
            panel.delegate = self
            panelView = try makeView(plugin.panel, petOnly: false)
            panel.contentView = panelView
            pet.moveGroup = { [weak self] point in self?.place(point, expanded: self?.panel.isVisible == true) }
            pet.toggle = { [weak self] in self?.togglePanel() }
            NotificationCenter.default.addObserver(self, selector: #selector(screenChanged), name: NSApplication.didChangeScreenParametersNotification, object: nil)
            let menu = NSMenu()
            menu.addItem(withTitle: "打开注意力工作台", action: #selector(openPanel), keyEquivalent: "").target = self
            menu.addItem(withTitle: "退出 \(displayName)", action: #selector(quit), keyEquivalent: "q").target = self
            statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
            statusItem.button?.image = NSImage(systemSymbolName: "pawprint.fill", accessibilityDescription: displayName)
            statusItem.button?.toolTip = displayName
            statusItem.menu = menu
            pet.orderFrontRegardless()
            if verify || CommandLine.arguments.contains("--show-panel") { openPanel() }
        } catch {
            let alert = NSAlert(error: error)
            alert.runModal()
            NSApp.terminate(nil)
        }
    }

    func makeView(_ path: String, petOnly: Bool) throws -> WKWebView {
        let url = root.appendingPathComponent(path).standardizedFileURL
        guard url.path.hasPrefix(root.appendingPathComponent("frontend/pages").path + "/"),
              FileManager.default.fileExists(atPath: url.path) else { throw CocoaError(.fileNoSuchFile) }
        let cfg = WKWebViewConfiguration()
        cfg.websiteDataStore = verify ? .nonPersistent() : .default()
        cfg.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "desktop")
        let methods = petOnly ? ["openPanel","startDrag","menu"] : ["sample","requestPermission","hidePanel"] + (verify ? ["verifyHiddenReminder"] : [])
        let names = try JSONSerialization.data(withJSONObject: methods)
        let js = """
        (() => {
          const send = value => window.webkit.messageHandlers.desktop.postMessage(value);
          const api = Object.fromEntries(\(String(decoding:names,as:UTF8.self)).map(k=>[k,()=>send(k)]));
          const listen = name => callback => {
            const fn = event => callback(event.detail);
            window.addEventListener(name, fn);
            return () => window.removeEventListener(name, fn);
          };
          if (\(petOnly ? "true" : "false")) api.onStatus = listen('traceattention:status');
          else {
            api.onTick = listen('traceattention:tick');
            api.onOpenReminder = listen('traceattention:openReminder');
            api.setTickEnabled = enabled => send({action:'timer', enabled:enabled === true});
            api.publishStatus = ({state,reminder}) => send({action:'status', state, reminder:reminder === true});
          }
          window.traceattention = Object.freeze(api);
        })();
        """
        cfg.userContentController.addUserScript(WKUserScript(source: js, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        if petOnly {
            cfg.userContentController.addUserScript(WKUserScript(source: "document.addEventListener('contextmenu',e=>{e.preventDefault();window.traceattention.menu()})", injectionTime: .atDocumentEnd, forMainFrameOnly: true))
        }
        let view = WKWebView(frame: .zero, configuration: cfg)
        view.navigationDelegate = self
        view.uiDelegate = self
        entries[ObjectIdentifier(view)] = url
        view.loadFileURL(url, allowingReadAccessTo: url.deletingLastPathComponent())
        return view
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage, replyHandler: @escaping (Any?, String?) -> Void) {
        guard message.frameInfo.isMainFrame, let view = message.webView,
              let file = message.frameInfo.request.url?.standardizedFileURL,
              entries[ObjectIdentifier(view)]?.path == file.path else {
            replyHandler(nil, "未知页面"); return
        }
        if view === panelView, let data = message.body as? [String:Any] {
            if data["action"] as? String == "timer", let enabled = data["enabled"] as? Bool {
                setTicks(enabled)
            } else if data["action"] as? String == "status", let state = data["state"] as? String,
                      ["idle","off","waiting","sampling","denied","unavailable","paused"].contains(state),
                      let reminder = data["reminder"] as? Bool {
                status = state
                hasReminder = reminder
                sendPetStatus()
            } else { replyHandler(nil, "未知状态"); return }
            replyHandler(true, nil)
            return
        }
        guard let action = message.body as? String else { replyHandler(nil,"未知操作"); return }
        if view === petView {
            switch action {
            case "openPanel": togglePanel()
            case "startDrag": break // Native mouse tracking handles drag events.
            case "menu": statusItem.menu?.popUp(positioning: nil, at: NSEvent.mouseLocation, in: nil)
            default: replyHandler(nil, "未知操作"); return
            }
            replyHandler(true, nil)
        } else if view === panelView && verify && action == "verifyHiddenReminder" {
            guard panel.isVisible, tickTimer != nil, !hasReminder else {
                replyHandler(nil, "后台验收需要正在计时且尚未提醒的任务"); return
            }
            pet.removeChildWindow(panel)
            panel.orderOut(nil)
            let started = ProcessInfo.processInfo.systemUptime
            let priorTicks = hiddenTickCount
            func inspect() {
                let elapsed = ProcessInfo.processInfo.systemUptime - started
                if elapsed > 83 || self.panel.isVisible {
                    self.openPanel()
                    replyHandler(nil, "收起后的定时提醒超时，或任务卡被提前展开"); return
                }
                if !self.hasReminder {
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.5, execute: inspect)
                    return
                }
                self.petView.evaluateJavaScript("""
                  (() => {const badge=document.getElementById('status');
                   return badge && badge.getBoundingClientRect().width>0 && !badge.hidden &&
                     badge.dataset.kind==='reminder' && badge.textContent==='待检查';})()
                  """) { visible, error in
                    if let error = error { replyHandler(nil,error.localizedDescription); return }
                    guard (visible as? Bool) == true else {
                        DispatchQueue.main.asyncAfter(deadline: .now() + 0.1, execute: inspect)
                        return
                    }
                    self.pet.toggle?()
                    replyHandler(["hiddenSeconds":elapsed, "nativeTicks":self.hiddenTickCount - priorTicks,
                                  "badge":"待检查","panelOpened":self.panel.isVisible],nil)
                }
            }
            inspect()
        } else if view === panelView && action == "hidePanel" {
            if panel.isVisible { pet.removeChildWindow(panel); panel.orderOut(nil) }
            replyHandler(true,nil)
        } else if view === panelView && action == "sample" {
            replyHandler(MacActivity.sample(),nil)
        } else if view === panelView && action == "requestPermission" {
            replyHandler(MacActivity.requestPermission(),nil)
        } else { replyHandler(nil,"未知操作") }
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        let permitted = navigationAction.targetFrame?.isMainFrame == true && navigationAction.request.url?.standardizedFileURL.path == entries[ObjectIdentifier(webView)]?.path
        decisionHandler(permitted ? .allow : .cancel)
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let alert = NSAlert()
        alert.messageText = message
        alert.addButton(withTitle: "确认")
        alert.addButton(withTitle: "取消")
        completionHandler(alert.runModal() == .alertFirstButtonReturn)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        if webView === petView { sendPetStatus() }
        loadedViews.insert(ObjectIdentifier(webView))
        guard verify, loadedViews.count == 2, !startedVerification else { return }
        startedVerification = true
        let geometry = verifyGeometry()
        for (view, name) in [(petView, "cat"), (panelView, "workbench")] {
            view?.takeSnapshot(with: nil) { image, _ in
                guard let tiff = image?.tiffRepresentation,
                      let png = NSBitmapImageRep(data: tiff)?.representation(using: .png, properties: [:]) else { return }
                try? png.write(to: Bundle.main.bundleURL.deletingLastPathComponent().appendingPathComponent(name + ".png"), options: .atomic)
            }
        }
        do {
            let flow = try String(contentsOf: root.appendingPathComponent("verification/traceattention-flow.js"), encoding: .utf8)
            panelView.callAsyncJavaScript("return await (" + flow + ")()", arguments: [:], in: nil, in: .page) { result in
                let outcome: Any
                switch result {
                case .success(let report):
                    var details = report as? [String: Any] ?? ["ok": false]
                    details["geometry"] = geometry
                    details["ok"] = details["ok"] as? Bool == true && geometry["passed"] as? Bool == true
                    outcome = details
                case .failure(let error): outcome = ["error": error.localizedDescription, "detail": String(describing:error)]
                }
                do {
                    let json = try JSONSerialization.data(withJSONObject: outcome, options: [.prettyPrinted,.sortedKeys])
                    let file = self.root.deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().appendingPathComponent("verification.json")
                    try json.write(to: file, options: .atomic)
                    // The verification instance uses a temporary store. Leave normal sessions alone.
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.8) { NSApp.terminate(nil) }
                } catch { NSLog("Verification: %@", error.localizedDescription) }
            }
        } catch { NSLog("Verification: %@", error.localizedDescription) }
    }

    func place(_ origin: NSPoint, expanded: Bool) {
        let cat = pet.frame.size, pane = panel.frame.size
        let center = NSPoint(x: origin.x + cat.width / 2, y: origin.y + cat.height / 2)
        func distance(_ screen: NSScreen) -> CGFloat {
            let f = screen.frame
            return hypot(max(f.minX - center.x, 0, center.x - f.maxX),
                         max(f.minY - center.y, 0, center.y - f.maxY))
        }
        guard let visible = NSScreen.screens.min(by: { distance($0) < distance($1) })?.visibleFrame else { return }
        let side = expanded ? max(0, (pane.width - cat.width) / 2) : 0
        let below = expanded ? pane.height + 4 : 0
        let x = max(visible.minX + side, min(origin.x, visible.maxX - cat.width - side))
        let y = max(visible.minY + below, min(origin.y, visible.maxY - cat.height))
        pet.setFrameOrigin(NSPoint(x: x, y: y))
        if expanded { panel.setFrameOrigin(NSPoint(x: x + (cat.width - pane.width) / 2, y: y - below)) }
    }

    @objc func screenChanged() { place(pet.frame.origin, expanded: panel.isVisible) }
    func sendPetStatus() {
        petView.callAsyncJavaScript("window.dispatchEvent(new CustomEvent('traceattention:status',{detail:status}))",
                                    arguments: ["status":["state":status,"reminder":hasReminder]], in: nil, in: .page, completionHandler: nil)
    }

    func setTicks(_ enabled: Bool) {
        guard enabled != (tickTimer != nil) else { return }
        if #available(macOS 14, *) {
            panelView.configuration.preferences.inactiveSchedulingPolicy = enabled ? .none : .suspend
        }
        if enabled {
            activity = ProcessInfo.processInfo.beginActivity(options: .userInitiatedAllowingIdleSystemSleep,
                                                            reason: "任务中的前台检测和定时提醒")
            let timer = Timer(timeInterval: 1, repeats: true) { [weak self] _ in
                guard let self = self, !self.deliveringTick else { return }
                if self.verify && !self.panel.isVisible { self.hiddenTickCount += 1 }
                self.deliveringTick = true
                self.panelView.evaluateJavaScript("window.dispatchEvent(new Event('traceattention:tick'))") { _, _ in
                    self.deliveringTick = false
                }
            }
            RunLoop.main.add(timer, forMode: .common)
            tickTimer = timer
        } else {
            tickTimer?.invalidate()
            tickTimer = nil
            if let activity = activity { ProcessInfo.processInfo.endActivity(activity) }
            activity = nil
        }
    }

    func togglePanel() {
        if hasReminder {
            openPanel()
            panelView.evaluateJavaScript("window.dispatchEvent(new Event('traceattention:openReminder'))")
            return
        }
        if panel.isVisible {
            pet.removeChildWindow(panel)
            panel.orderOut(nil)
        } else { openPanel() }
    }
    @objc func openPanel() {
        place(pet.frame.origin, expanded: true)
        if panel.parent == nil { pet.addChildWindow(panel, ordered: .above) }
        panel.orderFrontRegardless()
    }

    func verifyGeometry() -> [String: Any] {
        let original = pet.frame.origin, oldPanel = panel.frame
        guard let visible = pet.screen?.visibleFrame else { return ["passed": false] }
        let target = NSPoint(x: original.x > visible.midX ? visible.minX : visible.maxX - pet.frame.width,
                             y: visible.minY)
        place(target, expanded: true)
        let c = pet.frame, p = panel.frame
        let moved = c.origin != original && p.origin != oldPanel.origin
        let follows = abs((c.minX - original.x) - (p.minX - oldPanel.minX)) < 1 &&
                      abs((c.minY - original.y) - (p.minY - oldPanel.minY)) < 1
        let ratio = p.width * p.height / (c.width * c.height)
        let gap = c.minY - p.maxY
        let contained = visible.contains(c) && visible.contains(p)
        let passed = moved && follows && contained && abs(c.midX - p.midX) < 1 && gap == 4 && ratio <= 3
        place(original, expanded: true)
        return ["passed": passed, "movedTogether": moved && follows, "withinVisibleFrame": contained,
                "gapPoints": gap, "panelWidth": p.width, "panelHeight": p.height, "areaRatio": ratio]
    }
    @objc func quit() { NSApp.terminate(nil) }
}

let app = NSApplication.shared
let delegate = DesktopHost()
app.delegate = delegate
app.setActivationPolicy(.accessory)
app.run()

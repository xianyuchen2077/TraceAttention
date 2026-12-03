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

final class CursorPanel: NSPanel {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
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
    var records: NSWindow?
    var recentTarget: (token:String, app:String, target:MacActivity.Target, expires:Date)?
    var confirmedTarget: MacActivity.Target?
    var observedTargets:[(token:String, target:MacActivity.Target, expires:Date)] = []
    var lockedOrigin:(token:String, target:MacActivity.Target)?
    var panelView: WKWebView!
    var petView: WKWebView!
    var statusItem: NSStatusItem!
    var companion: CursorPanel!
    var companionView: WKWebView!
    var companionTimer: Timer?
    var companionEnabled = true
    var status = "idle"
    var followsDock = true
    var hasReminder = false
    var reminderReason: String?
    var petReaction: String?
    var tickTimer: Timer?
    var activity: NSObjectProtocol?
    var hiddenTickCount = 0
    var deliveringTick = false
    var startedVerification = false
    var loadedViews = Set<ObjectIdentifier>()
    lazy var sharedWebStore: WKWebsiteDataStore = verify ? .nonPersistent() : .default()
    var entries = [ObjectIdentifier: URL]()

    func applicationDidFinishLaunching(_ notification: Notification) {
        do {
            let data = try Data(contentsOf: root.appendingPathComponent("plugins/traceattention/plugin.json"))
            let plugin = try JSONDecoder().decode(Plugin.self, from: data)
            guard plugin.id == "traceattention" else { throw CocoaError(.fileReadCorruptFile) }
            pet = CatWindow(contentRect: NSRect(x: 0, y: 0, width: 108, height: 112), styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
            pet.isOpaque = false
            pet.backgroundColor = .clear
            pet.hasShadow = false
            pet.level = .floating
            pet.hidesOnDeactivate = false
            pet.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
            if let screen = NSScreen.screens.first { pet.setFrameOrigin(dockOrigin(screen)) }
            petView = try makeView(plugin.pet, petOnly: true)
            petView.setValue(false, forKey: "drawsBackground")
            pet.contentView = petView
            companion = CursorPanel(contentRect:NSRect(x:0,y:0,width:39,height:37), styleMask:[.borderless,.nonactivatingPanel], backing:.buffered, defer:false)
            companion.isOpaque = false
            companion.backgroundColor = .clear
            companion.hasShadow = false
            companion.ignoresMouseEvents = true
            companion.hidesOnDeactivate = false
            companion.level = .floating
            companion.collectionBehavior = [.canJoinAllSpaces,.fullScreenAuxiliary]
            companionView = try makeView("frontend/pages/attention-pet/companion.html", petOnly:true, follower:true)
            companionView.setValue(false, forKey:"drawsBackground")
            companion.contentView = companionView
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
            pet.moveGroup = { [weak self] point in
                guard let self = self else { return }
                self.followsDock = false
                self.place(point, expanded: self.panel.isVisible)
            }
            pet.toggle = { [weak self] in self?.togglePanel() }
            NotificationCenter.default.addObserver(self, selector: #selector(screenChanged), name: NSApplication.didChangeScreenParametersNotification, object: nil)
            let menu = NSMenu()
            menu.addItem(withTitle: "打开注意力工作台", action: #selector(openPanel), keyEquivalent: "").target = self
            let followerItem = menu.addItem(withTitle:"鼠标旁的小猫", action:#selector(toggleCompanion(_:)), keyEquivalent:"")
            followerItem.target = self
            followerItem.state = .on
            menu.addItem(withTitle: "退出 \(displayName)", action: #selector(quit), keyEquivalent: "q").target = self
            statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
            if let menuIcon = NSImage(contentsOf: root.appendingPathComponent("frontend/pages/attention-pet/icon.png")) {
                menuIcon.size = NSSize(width: 18, height: 18)
                menuIcon.accessibilityDescription = displayName
                statusItem.button?.image = menuIcon
            }
            statusItem.button?.toolTip = displayName
            statusItem.menu = menu
            pet.orderFrontRegardless()
            showCompanion()
            if verify || CommandLine.arguments.contains("--show-panel") { openPanel() }
        } catch {
            let alert = NSAlert(error: error)
            alert.runModal()
            NSApp.terminate(nil)
        }
    }

    func makeView(_ path: String, petOnly: Bool, follower: Bool = false) throws -> WKWebView {
        let url = root.appendingPathComponent(path).standardizedFileURL
        guard url.path.hasPrefix(root.appendingPathComponent("frontend/pages").standardizedFileURL.path + "/"),
              FileManager.default.fileExists(atPath: url.path) else { throw CocoaError(.fileNoSuchFile) }
        let cfg = WKWebViewConfiguration()
        cfg.websiteDataStore = sharedWebStore
        if !follower { cfg.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "desktop") }
        let methods = follower ? [] : petOnly ? ["openPanel","startDrag","menu"] : ["sample","requestPermission","permissionStatus","revealCurrentApp","openRecordingSettings","openRecords","clearTarget","hidePanel"] + (verify ? ["verifyHiddenReminder"] : [])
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
            for (const action of ['rememberTarget','lockSwitchOrigin','clearSwitchOrigin','restoreTarget']) {
              api[action] = token => send({action,token:token || ''});
            }
            api.onTick = listen('traceattention:tick');
            api.onOpenReminder = listen('traceattention:openReminder');
            api.setTickEnabled = enabled => send({action:'timer', enabled:enabled === true});
            api.publishStatus = ({state,reminder,reminderReason,reaction}) => send({action:'status', state, reminder:reminder === true, reminderReason, reaction:reaction ?? null});
          }
          window.traceattention = Object.freeze(api);
        })();
        """
        cfg.userContentController.addUserScript(WKUserScript(source: js, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        if petOnly && !follower {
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
            if data["action"] as? String == "lockSwitchOrigin" {
                guard let token = data["token"] as? String, let seen = observedTargets.first(where:{$0.token == token && $0.expires > Date()}) else {replyHandler(["status":"unavailable"],nil);return}
                lockedOrigin = (token,seen.target)
                replyHandler(["status":"ok"],nil)
                return
            } else if data["action"] as? String == "clearSwitchOrigin" {
                if let token = data["token"] as? String, token == lockedOrigin?.token {lockedOrigin = nil}
                replyHandler(["status":"ok"],nil)
                return
            } else if data["action"] as? String == "restoreTarget" {
                let origin = (data["token"] as? String) == lockedOrigin?.token ? lockedOrigin?.target : nil
                replyHandler((confirmedTarget ?? origin).map(MacActivity.restore) ?? ["status":"unavailable"],nil)
                return
            } else if data["action"] as? String == "rememberTarget" {
                guard let token = data["token"] as? String, let recent = recentTarget,
                      recent.token == token, recent.expires > Date() else { replyHandler(["status":"unavailable"],nil);return }
                confirmedTarget = recent.target
                replyHandler(["status":"ok","app":recent.app],nil)
                return
            } else if data["action"] as? String == "timer", let enabled = data["enabled"] as? Bool {
                setTicks(enabled)
            } else if data["action"] as? String == "status", let state = data["state"] as? String,
                      ["idle","off","waiting","sampling","denied","unavailable","paused"].contains(state),
                      let reminder = data["reminder"] as? Bool {
                status = state
                hasReminder = reminder
                let reason = data["reminderReason"] as? String
                reminderReason = reminder && ["timed","activity"].contains(reason ?? "") ? reason : nil
                let reaction = data["reaction"] as? String
                petReaction = ["distracted","disconnected"].contains(reaction ?? "") ? reaction : nil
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
                     document.getElementById('pet').dataset.pose==='timed' && badge.dataset.kind==='reminder' && badge.textContent==='待检查';})()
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
        } else if view === panelView && action == "openRecords" {
            showRecords()
            replyHandler(["status":"ok"],nil)
        } else if view === panelView && action == "permissionStatus" {
            replyHandler(MacActivity.permissionStatus(),nil)
        } else if view === panelView && action == "revealCurrentApp" {
            NSWorkspace.shared.activateFileViewerSelecting([Bundle.main.bundleURL])
            replyHandler(["status":"ok"],nil)
        } else if view === panelView && action == "openRecordingSettings" {
            let settings = URL(string:"x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture")!
            replyHandler(["status":NSWorkspace.shared.open(settings) ? "ok" : "unavailable"],nil)
        } else if view === panelView && action == "sample" {
            var target: MacActivity.Target?
            var sample = MacActivity.sample { target = $0 }
            if let target = target, let app = sample["app"] {
                let token = UUID().uuidString
                sample["targetToken"] = token
                recentTarget = (token,app,target,Date().addingTimeInterval(45))
                observedTargets.removeAll { $0.expires <= Date() }
                if observedTargets.count>=64 { observedTargets.removeFirst() }
                observedTargets.append((token,target,Date().addingTimeInterval(300)))
            }
            if sample["status"] == "denied" { clearTaskTargets() }
            replyHandler(sample,nil)
        } else if view === panelView && action == "clearTarget" {
            clearTaskTargets()
            replyHandler(["status":"ok"],nil)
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
        if webView === petView || webView === companionView { sendPetStatus() }
        if webView === companionView || webView === records?.contentView { return }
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
            let flow = try String(contentsOf: root.appendingPathComponent("scripts/traceattention-flow.js"), encoding: .utf8)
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
        func clamp(_ value: CGFloat, _ lower: CGFloat, _ upper: CGFloat) -> CGFloat {
            max(lower, min(upper, value))
        }
        let x = clamp(origin.x, visible.minX, visible.maxX - cat.width)
        let y = clamp(origin.y, visible.minY, visible.maxY - cat.height)
        pet.setFrameOrigin(NSPoint(x: x, y: y))
        if expanded {
            let above = visible.maxY - y - cat.height, below = y - visible.minY
            let useAbove = below < pane.height + 4 && above >= below
            let panelY = useAbove ? y + cat.height + 4 : y - pane.height - 4
            panel.setFrameOrigin(NSPoint(x: clamp(x + (cat.width - pane.width) / 2, visible.minX, visible.maxX - pane.width),
                                         y: clamp(panelY, visible.minY, visible.maxY - pane.height)))
        }
    }

    func dockOrigin(_ screen: NSScreen) -> NSPoint {
        let work = screen.visibleFrame, frame = screen.frame, size = pet.frame.size
        if work.minX - frame.minX > 4 {
            return NSPoint(x: work.minX, y: work.midY - size.height / 2)
        }
        if frame.maxX - work.maxX > 4 {
            return NSPoint(x: work.maxX - size.width, y: work.midY - size.height / 2)
        }
        return NSPoint(x: work.midX - size.width / 2, y: work.minY)
    }

    @objc func screenChanged() {
        let origin = followsDock ? NSScreen.screens.first.map(dockOrigin) ?? pet.frame.origin : pet.frame.origin
        place(origin, expanded: panel.isVisible)
    }
    func sendPetStatus() {
        var detail: [String: Any] = ["state":status, "reminder":hasReminder, "reminderReason":(reminderReason as Any?) ?? NSNull()]
        if let reaction = petReaction { detail["reaction"] = reaction }
        for view in [petView, companionView] {
            view?.callAsyncJavaScript("window.dispatchEvent(new CustomEvent('traceattention:status',{detail:status}))",
                                      arguments:["status":detail], in:nil, in:.page, completionHandler:nil)
        }
    }

    func positionCompanion() {
        let pointer = NSEvent.mouseLocation
        guard let screen = NSScreen.screens.first(where: { NSMouseInRect(pointer, $0.frame, false) }) else { return }
        let frame = screen.visibleFrame, size = companion.frame.size
        let gapX: CGFloat = 4, gapY: CGFloat = 6
        let x = pointer.x + gapX + size.width <= frame.maxX ? pointer.x + gapX : pointer.x - gapX - size.width
        let y = pointer.y - gapY - size.height >= frame.minY ? pointer.y - gapY - size.height : pointer.y + gapY
        let origin = NSPoint(x: min(max(x,frame.minX),frame.maxX-size.width), y:min(max(y,frame.minY),frame.maxY-size.height))
        if companion.frame.origin != origin { companion.setFrameOrigin(origin) }
    }

    func showCompanion() {
        guard companionEnabled, companionTimer == nil, companion != nil else { return }
        positionCompanion()
        companion.orderFrontRegardless()
        let timer = Timer(timeInterval:1.0/30, repeats:true) { [weak self] _ in self?.positionCompanion() }
        RunLoop.main.add(timer, forMode:.common)
        companionTimer = timer
    }

    func hideCompanion() {
        companionTimer?.invalidate()
        companionTimer = nil
        companion?.orderOut(nil)
    }

    @objc func toggleCompanion(_ item: NSMenuItem) {
        companionEnabled.toggle()
        item.state = companionEnabled ? .on : .off
        if companionEnabled { showCompanion() } else { hideCompanion() }
    }
    func applicationDidHide(_ notification: Notification) { hideCompanion() }
    func applicationDidUnhide(_ notification: Notification) { showCompanion() }
    func applicationWillTerminate(_ notification: Notification) { hideCompanion() }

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

    func clearTaskTargets() {
        recentTarget = nil
        confirmedTarget = nil
        lockedOrigin = nil
        observedTargets.removeAll()
    }

    func showRecords() {
        if records == nil {
            let window = NSWindow(contentRect:NSRect(x:0,y:0,width:700,height:600),
                                  styleMask:[.titled,.closable,.resizable,.miniaturizable],backing:.buffered,defer:false)
            window.title = "任务记录 · TraceAttention"
            window.isReleasedWhenClosed = false
            let cfg = WKWebViewConfiguration()
            cfg.websiteDataStore = sharedWebStore
            let view = WKWebView(frame:.zero,configuration:cfg)
            let url = root.appendingPathComponent("frontend/pages/attention/records.html").standardizedFileURL
            entries[ObjectIdentifier(view)] = url
            view.navigationDelegate = self
            view.loadFileURL(url,allowingReadAccessTo:url.deletingLastPathComponent())
            window.contentView = view
            window.center()
            records = window
        }
        records?.deminiaturize(nil)
        records?.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps:true)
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
        let original = pet.frame.origin
        guard let visible = pet.screen?.visibleFrame else { return ["passed": false] }
        let x = visible.midX - pet.frame.width / 2
        var contained = true, stable = true, aligned = true
        for y in [visible.minY, visible.maxY - pet.frame.height] {
            place(NSPoint(x: x, y: y), expanded: false)
            let before = pet.frame
            place(before.origin, expanded: true)
            let card = panel.frame
            let gap = y == visible.minY ? card.minY - before.maxY : before.minY - card.maxY
            contained = contained && visible.contains(before) && visible.contains(card)
            stable = stable && before == pet.frame
            aligned = aligned && abs(gap - 4) < 1 && abs(before.midX - card.midX) < 1
        }
        let prior = panel.frame, cat = pet.frame
        let delta: CGFloat = 10
        place(NSPoint(x:cat.minX + delta, y:cat.minY - delta), expanded:true)
        let follows = abs(panel.frame.minX - prior.minX - delta) < 1 && abs(panel.frame.minY - prior.minY + delta) < 1
        let sizesMatch = cat.size == NSSize(width:108,height:112) && companion.frame.size == NSSize(width:39,height:37)
            && prior.size == NSSize(width:268,height:250)
        let ratio = prior.width * prior.height / (cat.width * cat.height)
        place(original, expanded:true)
        return ["passed":contained && stable && aligned && follows && sizesMatch && companion.ignoresMouseEvents,
                "movedTogether":follows, "withinVisibleFrame":contained, "stableOnExpand":stable,
                "aboveAndBelow":aligned, "windowSizesMatch":sizesMatch, "panelWidth":prior.width, "panelHeight":prior.height, "areaRatio":ratio]

    }
    @objc func quit() { NSApp.terminate(nil) }
}

let app = NSApplication.shared
let delegate = DesktopHost()
app.delegate = delegate
app.setActivationPolicy(.accessory)
app.run()

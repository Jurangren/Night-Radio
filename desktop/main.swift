import Cocoa
import WebKit
import Darwin

final class AppDelegate: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler {
    private let baseURL = URL(string: "http://localhost:3002/")!
    private var window: NSWindow!
    private var webView: WKWebView!

    // MARK: - Lifecycle

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.regular)
        buildMenu()
        createWindow()
        load()
        NSApp.activate(ignoringOtherApps: true)
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        true
    }

    // MARK: - Window / WebView

    private func createWindow() {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()
        config.mediaTypesRequiringUserActionForPlayback = []
        config.userContentController.add(self, name: "timradio")

        webView = WKWebView(frame: .zero, configuration: config)
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.allowsBackForwardNavigationGestures = true
        webView.allowsMagnification = true

        let visible = NSScreen.main?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
        let width = min(1440, max(1080, visible.width - 80))
        let height = min(900, max(700, visible.height - 80))

        window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: width, height: height),
            styleMask: [.titled, .closable, .miniaturizable, .resizable],
            backing: .buffered,
            defer: false
        )
        window.title = "Tender Night Radio"
        window.minSize = NSSize(width: 980, height: 680)
        window.backgroundColor = NSColor(srgbRed: 7.0 / 255.0, green: 8.0 / 255.0, blue: 10.0 / 255.0, alpha: 1)
        window.appearance = NSAppearance(named: .darkAqua)
        window.isReleasedWhenClosed = false
        window.isRestorable = false
        window.contentView = webView
        window.center()
        window.makeKeyAndOrderFront(nil)
    }

    private func load() {
        webView.load(URLRequest(url: baseURL))
    }

    private func showOffline(_ detail: String) {
        let safe = detail
            .replacingOccurrences(of: "&", with: "&amp;")
            .replacingOccurrences(of: "<", with: "&lt;")
            .replacingOccurrences(of: ">", with: "&gt;")
        let html = """
        <!doctype html>
        <meta charset="utf-8">
        <title>Tender Night Radio</title>
        <style>
          * { box-sizing: border-box; }
          html, body { height: 100%; margin: 0; }
          body {
            background: #07080a; color: #ede7db;
            font: 15px/1.75 -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif;
            display: grid; place-items: center;
          }
          .wrap { width: min(560px, 86vw); }
          .mark {
            width: 34px; height: 34px; border-radius: 50%;
            border: 2px solid #e8a13c; position: relative; margin-bottom: 26px;
          }
          .mark::after {
            content: ""; width: 10px; height: 10px; border-radius: 50%;
            background: #e8a13c; position: absolute; inset: 0; margin: auto;
            box-shadow: 0 0 22px rgba(232,161,60,.7);
          }
          .kicker {
            font: 10px/1 "SF Mono", Menlo, monospace; letter-spacing: .24em;
            color: #8d887f; text-transform: uppercase; margin-bottom: 14px;
          }
          h1 { font-size: 34px; line-height: 1.2; letter-spacing: -.03em; margin: 0 0 14px; font-weight: 600; }
          p { color: #b8b2a6; margin: 0 0 18px; }
          code { font-family: "SF Mono", Menlo, monospace; font-size: 12px; color: #e8a13c; }
          button {
            appearance: none; border: 1px solid #e8a13c; background: #e8a13c; color: #0b0c0e;
            font: 600 13px/1 -apple-system, "PingFang SC", sans-serif; letter-spacing: .06em;
            padding: 13px 22px; border-radius: 2px; cursor: pointer; margin: 4px 0 26px;
          }
          button:active { transform: translateY(1px); }
          .hint { font-size: 12px; color: #6f6a62; }
          .err { font: 11px/1.7 "SF Mono", Menlo, monospace; color: #e2574b; word-break: break-word; }
        </style>
        <div class="wrap">
          <div class="mark"></div>
          <div class="kicker">Tender Night Radio · FM 108.0 · Signal 2.0</div>
          <h1>电台服务没有运行</h1>
          <p>主服务默认运行在 <code>localhost:3002</code>。点下面的按钮启动它，然后回到这里。</p>
          <button onclick="startServer()">启动电台服务</button>
          <p class="hint">如果按钮没有反应，在终端执行：<br><code>launchctl kickstart -k gui/\(getuid())/com.tim.radio.server</code></p>
          <p class="err">\(safe)</p>
        </div>
        <script>
          function startServer() {
            try { window.webkit.messageHandlers.timradio.postMessage('start'); }
            catch (e) { location.href = 'http://localhost:3002/'; }
          }
        </script>
        """
        webView.loadHTMLString(html, baseURL: nil)
    }

    // MARK: - Server helper

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == "timradio" else { return }
        startServer()
    }

    private func startServer() {
        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: "/bin/launchctl")
        proc.arguments = ["kickstart", "-k", "gui/\(getuid())/com.tim.radio.server"]
        do {
            try proc.run()
            proc.waitUntilExit()
        } catch {
            print("Tender Night Radio: could not start server: \(error)")
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 3.0) { [weak self] in
            self?.load()
        }
    }

    // MARK: - Navigation

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        print("Tender Night Radio loaded: \(webView.url?.absoluteString ?? "?")")
        fflush(stdout)
        webView.evaluateJavaScript("document.title") { result, _ in
            print("Tender Night Radio title: \(result ?? "nil")")
            fflush(stdout)
        }
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        handleFailure(error)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        handleFailure(error)
    }

    private func handleFailure(_ error: Error) {
        let ns = error as NSError
        if ns.code == NSURLErrorCancelled { return }
        print("Tender Night Radio failed: \(ns.localizedDescription)")
        fflush(stdout)
        showOffline(ns.localizedDescription)
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if let url = navigationAction.request.url,
           navigationAction.navigationType == .linkActivated,
           let host = url.host,
           host != "localhost" && host != "127.0.0.1" {
            NSWorkspace.shared.open(url)
            decisionHandler(.cancel)
            return
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for navigationAction: WKNavigationAction,
                 windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = navigationAction.request.url {
            NSWorkspace.shared.open(url)
        }
        return nil
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        let alert = NSAlert()
        alert.messageText = "Tender Night Radio"
        alert.informativeText = message
        alert.addButton(withTitle: "好")
        alert.runModal()
        completionHandler()
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let alert = NSAlert()
        alert.messageText = "Tender Night Radio"
        alert.informativeText = message
        alert.addButton(withTitle: "确定")
        alert.addButton(withTitle: "取消")
        completionHandler(alert.runModal() == .alertFirstButtonReturn)
    }

    // MARK: - Menu

    private func buildMenu() {
        let mainMenu = NSMenu()

        let appItem = NSMenuItem()
        mainMenu.addItem(appItem)
        let appMenu = NSMenu()
        appMenu.addItem(item("关于 Tender Night Radio", #selector(showAbout), "", [.command], target: self))
        appMenu.addItem(.separator())
        appMenu.addItem(item("隐藏 Tender Night Radio", #selector(NSApplication.hide(_:)), "h"))
        appMenu.addItem(item("隐藏其他", #selector(NSApplication.hideOtherApplications(_:)), "h", [.command, .option]))
        appMenu.addItem(.separator())
        appMenu.addItem(item("退出 Tender Night Radio", #selector(NSApplication.terminate(_:)), "q"))
        appItem.submenu = appMenu

        let fileItem = NSMenuItem()
        mainMenu.addItem(fileItem)
        let fileMenu = NSMenu(title: "文件")
        fileMenu.addItem(item("刷新", #selector(reloadPage), "r", [.command], target: self))
        fileMenu.addItem(item("在浏览器中打开", #selector(openInBrowser), "o", [.command, .shift], target: self))
        fileMenu.addItem(.separator())
        fileMenu.addItem(item("关闭窗口", #selector(NSWindow.performClose(_:)), "w"))
        fileItem.submenu = fileMenu

        let editItem = NSMenuItem()
        mainMenu.addItem(editItem)
        let editMenu = NSMenu(title: "编辑")
        editMenu.addItem(item("撤销", Selector(("undo:")), "z"))
        editMenu.addItem(item("重做", Selector(("redo:")), "Z"))
        editMenu.addItem(.separator())
        editMenu.addItem(item("剪切", Selector(("cut:")), "x"))
        editMenu.addItem(item("复制", Selector(("copy:")), "c"))
        editMenu.addItem(item("粘贴", Selector(("paste:")), "v"))
        editMenu.addItem(item("全选", Selector(("selectAll:")), "a"))
        editItem.submenu = editMenu

        let viewItem = NSMenuItem()
        mainMenu.addItem(viewItem)
        let viewMenu = NSMenu(title: "显示")
        viewMenu.addItem(item("实际大小", #selector(resetZoom), "0", [.command], target: self))
        viewMenu.addItem(item("放大", #selector(zoomIn), "+", [.command], target: self))
        viewMenu.addItem(item("缩小", #selector(zoomOut), "-", [.command], target: self))
        viewMenu.addItem(.separator())
        viewMenu.addItem(item("进入全屏幕", #selector(NSWindow.toggleFullScreen(_:)), "f", [.control, .command]))
        viewItem.submenu = viewMenu

        let windowItem = NSMenuItem()
        mainMenu.addItem(windowItem)
        let windowMenu = NSMenu(title: "窗口")
        windowMenu.addItem(item("最小化", #selector(NSWindow.performMiniaturize(_:)), "m"))
        windowMenu.addItem(item("缩放", #selector(NSWindow.performZoom(_:)), ""))
        windowItem.submenu = windowMenu
        NSApp.windowsMenu = windowMenu

        let helpItem = NSMenuItem()
        mainMenu.addItem(helpItem)
        let helpMenu = NSMenu(title: "帮助")
        helpMenu.addItem(item("打开 Tender Night Radio", #selector(openInBrowser), "?", [.command], target: self))
        helpItem.submenu = helpMenu

        NSApp.mainMenu = mainMenu
    }

    private func item(_ title: String, _ action: Selector?, _ key: String,
                      _ mods: NSEvent.ModifierFlags = [.command],
                      target: AnyObject? = nil) -> NSMenuItem {
        let menuItem = NSMenuItem(title: title, action: action, keyEquivalent: key)
        menuItem.keyEquivalentModifierMask = mods
        menuItem.target = target
        return menuItem
    }

    @objc private func showAbout() {
        let alert = NSAlert()
        alert.messageText = "Tender Night Radio"
        alert.informativeText = "私人 AI 电台 · Signal 2.0\n\n本机地址：http://localhost:3002\n主播：DJ · 由 DeepSeek 驱动"
        alert.addButton(withTitle: "好")
        alert.runModal()
    }

    @objc private func reloadPage() { load() }

    @objc private func openInBrowser() { NSWorkspace.shared.open(baseURL) }

    @objc private func zoomIn() {
        webView.pageZoom = min(2.0, webView.pageZoom + 0.1)
    }

    @objc private func zoomOut() {
        webView.pageZoom = max(0.6, webView.pageZoom - 0.1)
    }

    @objc private func resetZoom() { webView.pageZoom = 1.0 }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.run()

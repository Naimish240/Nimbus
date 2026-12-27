import BackgroundTasks
import Capacitor
import Foundation
import UserNotifications

/// Notifications for rainbows, lightning, vivid skies, fog and stars without a push service. The server plans them
/// (GET /alerts/notifications); this fetches the plan and hands each one to iOS, which shows it with
/// the app closed and offline. The Android side is SkyAlerts.java.
enum SkyAlerts {
    static let taskId = "com.naimish.nimbus.app.alerts"
    static let idPrefix = "nimbus-alert:"
    private static let retry: TimeInterval = 3600
    private static let keepShown: Double = 3 * 86_400_000
    private static let lock = NSRecursiveLock()

    private static var store: [String: Any] {
        get { UserDefaults.standard.dictionary(forKey: "sky_alerts") ?? [:] }
        set { UserDefaults.standard.set(newValue, forKey: "sky_alerts") }
    }

    private static var nowMs: Double { Date().timeIntervalSince1970 * 1000 }

    private static func number(_ value: Any?) -> Double { (value as? NSNumber)?.doubleValue ?? 0 }

    private static func locked<T>(_ body: () -> T) -> T {
        lock.lock()
        defer { lock.unlock() }
        return body()
    }

    /// The request to make, without the time zone; nil turns the alerts off. `names`: the name of each
    /// place in it, or none to leave them out. Names stay on the phone.
    static func configure(_ url: String?, names: [String]) {
        locked {
            guard store["url"] as? String != url || store["names"] as? [String] ?? [] != names else { return }
            // Another place or other choices: the old plan is void even if the fetch fails.
            cancelPending()
            store = url.map { ["url": $0, "names": names, "shown": store["shown"] ?? [String: Double]()] } ?? [:]
            if url == nil { BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: taskId) }
        }
    }

    /// Fetch the plan and schedule it. `done` gets false when that failed.
    static func refresh(_ done: @escaping (Bool) -> Void) {
        guard let url = locked({ store["url"] as? String }) else { return done(true) }
        let zone = TimeZone.current.identifier.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? ""
        guard let target = URL(string: url + "&tz=" + zone) else { return done(false) }
        var request = URLRequest(url: target, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 20)
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        URLSession.shared.dataTask(with: request) { data, response, error in
            let code = (response as? HTTPURLResponse)?.statusCode ?? 0
            let plan = data.flatMap { try? JSONSerialization.jsonObject(with: $0) } as? [String: Any]
            let ok: Bool = locked {
                guard store["url"] as? String == url else { return true } // changed while the request ran
                guard code == 200, let plan = plan, let list = plan["notifications"] as? [[String: Any]] else {
                    store["error"] = error?.localizedDescription ?? "The server answered \(code)"
                    return false
                }
                apply(plan, list)
                return true
            }
            done(ok)
        }.resume()
    }

    private static func apply(_ plan: [String: Any], _ received: [[String: Any]]) {
        let now = nowMs
        var next = store
        let names = next["names"] as? [String] ?? []
        let list: [[String: Any]] = received.map { item in
            // UserDefaults cannot store null.
            var item = item.filter { !($0.value is NSNull) }
            let place = (item["place"] as? NSNumber)?.intValue ?? -1
            if names.count > 1, names.indices.contains(place), let title = item["title"] as? String {
                item["title"] = "\(title) · \(names[place])"
            }
            return item
        }
        // While today's run is not in yet, what is scheduled stays.
        if plan["ready"] as? Bool == true || next["plan"] == nil {
            // iOS shows them without running this code: those whose time has passed have been shown.
            var shown = (next["shown"] as? [String: Double] ?? [:]).filter { $0.value > now - keepShown }
            for old in next["plan"] as? [[String: Any]] ?? [] {
                if let id = old["id"] as? String, number(old["at_ms"]) <= now { shown[id] = now }
            }
            cancelPending()
            for item in list {
                if let id = item["id"] as? String, shown[id] == nil { schedule(id, item) }
            }
            next["shown"] = shown
            next["plan"] = list
        }
        next["fetched"] = now
        next["next"] = number(plan["next_fetch_ms"])
        next["covered"] = plan["covered"] as? Bool ?? false
        next["error"] = nil
        store = next
    }

    private static func schedule(_ id: String, _ item: [String: Any]) {
        guard number(item["until_ms"]) > nowMs else { return }
        let content = UNMutableNotificationContent()
        content.title = item["title"] as? String ?? "Nimbus"
        content.body = item["body"] as? String ?? ""
        content.sound = .default
        content.userInfo = item
        let wait = max(1, (number(item["at_ms"]) - nowMs) / 1000)
        let trigger = UNTimeIntervalNotificationTrigger(timeInterval: wait, repeats: false)
        UNUserNotificationCenter.current().add(
            UNNotificationRequest(identifier: idPrefix + id, content: content, trigger: trigger))
    }

    private static func cancelPending() {
        let ids = (store["plan"] as? [[String: Any]] ?? []).compactMap { $0["id"] as? String }
        UNUserNotificationCenter.current().removePendingNotificationRequests(withIdentifiers: ids.map { idPrefix + $0 })
    }

    static func status() -> [String: Any] {
        locked {
            let saved = store
            let coming = (saved["plan"] as? [[String: Any]] ?? []).filter { number($0["until_ms"]) > nowMs }
            return [
                "url": saved["url"] ?? NSNull(),
                "fetchedMs": number(saved["fetched"]),
                "nextFetchMs": number(saved["next"]),
                "covered": saved["covered"] as? Bool ?? false,
                "error": saved["error"] ?? NSNull(),
                "notifications": coming
            ]
        }
    }

    // MARK: Background fetch

    /// Call before the app finishes launching.
    static func registerTask() {
        BGTaskScheduler.shared.register(forTaskWithIdentifier: taskId, using: nil) { task in
            var finished = false
            let finish: (Bool) -> Void = { ok in
                locked {
                    if !finished {
                        finished = true
                        task.setTaskCompleted(success: ok)
                    }
                }
            }
            task.expirationHandler = {
                scheduleFetch()
                finish(false)
            }
            refresh { ok in
                scheduleFetch(failed: !ok)
                finish(ok)
            }
        }
    }

    /// Ask iOS for the next fetch: not before the time the server named; iOS picks the moment.
    static func scheduleFetch(failed: Bool = false) {
        let (on, next) = locked { (store["url"] != nil, number(store["next"]) / 1000) }
        guard on else { return }
        let request = BGAppRefreshTaskRequest(identifier: taskId)
        let soonest = Date().addingTimeInterval(retry)
        let planned = Date(timeIntervalSince1970: next)
        request.earliestBeginDate = !failed && planned > Date() ? planned : soonest
        do {
            try BGTaskScheduler.shared.submit(request)
        } catch {
            print("SkyAlerts: no background fetch: \(error)") // the simulator, or turned off by the user
        }
    }
}

/// SkyAlerts for the web code (src/lib/sky-alerts.ts).
@objc(SkyAlertsPlugin)
class SkyAlertsPlugin: CAPPlugin, CAPBridgedPlugin, NotificationHandlerProtocol {
    let identifier = "SkyAlertsPlugin"
    let jsName = "SkyAlerts"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "configure", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "refresh", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "status", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "checkPermissions", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "requestPermissions", returnType: CAPPluginReturnPromise)
    ]

    override func load() {
        bridge?.notificationRouter.localNotificationHandler = self
    }

    @objc func configure(_ call: CAPPluginCall) {
        SkyAlerts.configure(call.getString("url"), names: call.getArray("names", String.self) ?? [])
        refresh(call)
    }

    @objc func refresh(_ call: CAPPluginCall) {
        SkyAlerts.refresh { ok in
            SkyAlerts.scheduleFetch(failed: !ok)
            call.resolve(SkyAlerts.status())
        }
    }

    @objc func status(_ call: CAPPluginCall) {
        call.resolve(SkyAlerts.status())
    }

    @objc override func checkPermissions(_ call: CAPPluginCall) {
        UNUserNotificationCenter.current().getNotificationSettings { settings in
            let state: String
            switch settings.authorizationStatus {
            case .notDetermined: state = "prompt"
            case .denied: state = "denied"
            default: state = "granted"
            }
            call.resolve(["notifications": state])
        }
    }

    @objc override func requestPermissions(_ call: CAPPluginCall) {
        UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound]) { _, _ in
            self.checkPermissions(call)
        }
    }

    // MARK: NotificationHandlerProtocol

    func willPresent(notification: UNNotification) -> UNNotificationPresentationOptions {
        [.banner, .list, .sound]
    }

    func didReceive(response: UNNotificationResponse) {
        let request = response.notification.request
        guard request.identifier.hasPrefix(SkyAlerts.idPrefix) else { return }
        var data: [String: Any] = [:]
        for (key, value) in request.content.userInfo {
            if let key = key as? String { data[key] = value }
        }
        // Kept until the web code listens, for a tap that starts the app.
        notifyListeners("alertOpened", data: data, retainUntilConsumed: true)
    }
}

/// The app's web view, with the plugins that live in this project.
class NimbusBridgeViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(SkyAlertsPlugin())
    }
}

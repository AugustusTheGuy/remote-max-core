import Foundation
import UIKit
import Capacitor
import Security
import AVFoundation
import MediaPlayer
import CoreBluetooth
import Network

/// Native side of Delphi Remote Max (JS: src/native.ts).
/// - Tizen WebSocket on wss://<tv>:8002 — the TV's cert is self-signed, so trust is overridden ONLY for the paired TV's IP.
/// - Keychain for the TV token / SmartThings PAT / HA token.
/// - Wake-on-LAN, haptics, hardware volume buttons, BLE bridge, app foreground events.
@objc(TvNativePlugin)
public class TvNativePlugin: CAPPlugin, CAPBridgedPlugin, URLSessionWebSocketDelegate {
    public let identifier = "TvNativePlugin"
    public let jsName = "TvNative"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "wsConnect", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "wsSend", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "wsClose", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "keychainGet", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "keychainSet", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "keychainDelete", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "wakeOnLan", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "haptic", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "volumeButtons", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "bleScan", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "bleConnect", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "bleWrite", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "discover", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "tvRequest", returnType: CAPPluginReturnPromise),
    ]

    override public func load() {
        let nc = NotificationCenter.default
        nc.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main) { [weak self] _ in
            self?.notifyListeners("appState", data: ["active": true])
        }
        nc.addObserver(forName: UIApplication.willResignActiveNotification, object: nil, queue: .main) { [weak self] _ in
            self?.notifyListeners("appState", data: ["active": false])
        }
    }

    // MARK: - Tizen WebSocket

    private var session: URLSession?
    private var ws: URLSessionWebSocketTask?
    private var connectCall: CAPPluginCall?

    @objc func wsConnect(_ call: CAPPluginCall) {
        guard let host = call.getString("host"), let name = call.getString("name") else {
            return call.reject("host and name required")
        }
        ws?.cancel(with: .goingAway, reason: nil)
        var s = "wss://\(host):8002/api/v2/channels/samsung.remote.control?name=\(name)"
        if let token = call.getString("token"), !token.isEmpty { s += "&token=\(token)" }
        guard let url = URL(string: s) else { return call.reject("bad url") }

        session = session ?? URLSession(configuration: .ephemeral, delegate: self, delegateQueue: nil)
        let task = session!.webSocketTask(with: url)
        ws = task
        connectCall?.reject("superseded")
        connectCall = call
        task.resume()
        receive(task)
        // First-time pairing waits for Allow on the TV; give it 45s.
        DispatchQueue.main.asyncAfter(deadline: .now() + 45) { [weak self] in
            if let c = self?.connectCall, c === call {
                self?.connectCall = nil
                c.reject("TV did not answer (pairing not allowed?)")
            }
        }
    }

    private func receive(_ task: URLSessionWebSocketTask) {
        task.receive { [weak self] result in
            guard let self, task === self.ws else { return }
            switch result {
            case .failure(let e):
                self.connectCall?.reject(e.localizedDescription)
                self.connectCall = nil
                self.notifyListeners("wsClosed", data: ["reason": e.localizedDescription])
            case .success(let msg):
                if case .string(let text) = msg { self.handle(text) }
                self.receive(task)
            }
        }
    }

    private func handle(_ text: String) {
        notifyListeners("wsMessage", data: ["text": text])
        guard let obj = try? JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any],
              let event = obj["event"] as? String else { return }
        if event == "ms.channel.connect" {
            let token = (obj["data"] as? [String: Any])?["token"] as? String
            connectCall?.resolve(token.map { ["token": $0] } ?? [:])
            connectCall = nil
        } else if event == "ms.channel.unauthorized" || event == "ms.channel.timeOut" {
            connectCall?.reject(event == "ms.channel.unauthorized" ? "Denied on the TV" : "Pairing timed out on the TV")
            connectCall = nil
        }
    }

    @objc func wsSend(_ call: CAPPluginCall) {
        guard let ws, ws.state == .running else { return call.reject("not connected") }
        ws.send(.string(call.getString("text") ?? "")) { err in
            if let err { call.reject(err.localizedDescription) } else { call.resolve() }
        }
    }

    @objc func wsClose(_ call: CAPPluginCall) {
        ws?.cancel(with: .normalClosure, reason: nil)
        ws = nil
        call.resolve()
    }

    public func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask,
                           didCloseWith closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?) {
        notifyListeners("wsClosed", data: ["reason": "closed \(closeCode.rawValue)"])
    }

    /// TVs serve self-signed certs (Samsung :8002, Vizio :7345). Trust is overridden ONLY for a private-LAN IPv4
    /// literal on one of those two ports; every other host keeps default certificate validation.
    static func isLanTv(_ host: String, _ port: Int) -> Bool {
        guard port == 8002 || port == 7345 else { return false }
        let o = host.split(separator: ".").compactMap { Int($0) }
        guard o.count == 4, o.allSatisfy({ (0...255).contains($0) }) else { return false }
        return o[0] == 10 || (o[0] == 192 && o[1] == 168) || (o[0] == 172 && (16...31).contains(o[1]))
    }

    public func urlSession(_ session: URLSession, didReceive challenge: URLAuthenticationChallenge,
                           completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        let space = challenge.protectionSpace
        if space.authenticationMethod == NSURLAuthenticationMethodServerTrust,
           Self.isLanTv(space.host, space.port), let trust = space.serverTrust {
            completionHandler(.useCredential, URLCredential(trust: trust))
        } else {
            completionHandler(.performDefaultHandling, nil)
        }
    }

    // MARK: - HTTPS to a LAN TV (Vizio SmartCast) — WKWebView/CapacitorHttp can't accept its self-signed cert

    @objc func tvRequest(_ call: CAPPluginCall) {
        guard let s = call.getString("url"), let url = URL(string: s), let host = url.host,
              Self.isLanTv(host, url.port ?? 443) else { return call.reject("only LAN TV URLs on :7345/:8002") }
        var req = URLRequest(url: url, timeoutInterval: call.getDouble("timeout") ?? 5)
        req.httpMethod = call.getString("method") ?? "GET"
        for (k, v) in call.getObject("headers") ?? [:] { req.setValue("\(v)", forHTTPHeaderField: k) }
        if let body = call.getString("body") { req.httpBody = Data(body.utf8) }
        session = session ?? URLSession(configuration: .ephemeral, delegate: self, delegateQueue: nil)
        session!.dataTask(with: req) { data, resp, err in
            if let err { return call.reject(err.localizedDescription) }
            call.resolve(["status": (resp as? HTTPURLResponse)?.statusCode ?? 0,
                          "body": String(decoding: data ?? Data(), as: UTF8.self)])
        }.resume()
    }

    // MARK: - Bonjour discovery (NSBonjourServices must list each type)

    private var browsers: [NWBrowser] = []

    @objc func discover(_ call: CAPPluginCall) {
        let types = call.getArray("types", String.self) ?? ["_samsungmsf._tcp", "_viziocast._tcp"]
        let seconds = call.getDouble("seconds") ?? 4
        let q = DispatchQueue(label: "drm.discover")
        var found: [String: [String: Any]] = [:] // ip → {ip, type, name}
        var conns: [NWConnection] = []
        var denied = false
        browsers.forEach { $0.cancel() }
        browsers = types.map { type in
            let b = NWBrowser(for: .bonjourWithTXTRecord(type: type, domain: "local."), using: .tcp)
            b.browseResultsChangedHandler = { results, _ in
                for r in results {
                    guard case let .service(name, _, _, _) = r.endpoint else { continue }
                    // Samsung TXT "se=http://<ip>:8001/api/v2/" carries the address; its SRV host ("uuid:…") won't resolve.
                    if case let .bonjour(txt) = r.metadata, let se = txt["se"], let ip = URL(string: se)?.host {
                        found[ip] = ["ip": ip, "type": type, "name": name]
                        continue
                    }
                    // Resolve to an IPv4 address by opening (and immediately closing) a TCP connection.
                    let params = NWParameters.tcp
                    (params.defaultProtocolStack.internetProtocol as? NWProtocolIP.Options)?.version = .v4
                    let c = NWConnection(to: r.endpoint, using: params)
                    c.stateUpdateHandler = { st in
                        if case .ready = st, case let .hostPort(h, _)? = c.currentPath?.remoteEndpoint {
                            let ip = "\(h)".components(separatedBy: "%")[0]
                            found[ip] = ["ip": ip, "type": type, "name": name]
                        }
                        if case .ready = st { c.cancel() }
                    }
                    conns.append(c)
                    c.start(queue: q)
                }
            }
            b.stateUpdateHandler = { st in
                // Local Network permission off (Settings → Privacy & Security → Local Network) → PolicyDenied.
                if case let .waiting(err) = st, case let .dns(code) = err, code == -65570 { denied = true }
                if case let .failed(err) = st, case let .dns(code) = err, code == -65570 { denied = true }
            }
            b.start(queue: q)
            return b
        }
        q.asyncAfter(deadline: .now() + seconds) { [weak self] in
            self?.browsers.forEach { $0.cancel() }
            self?.browsers = []
            conns.forEach { $0.cancel() }
            call.resolve(["services": Array(found.values), "denied": denied])
        }
    }

    // MARK: - Keychain

    private func query(_ key: String) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: "com.delphi.remotemax",
         kSecAttrAccount as String: key]
    }

    @objc func keychainGet(_ call: CAPPluginCall) {
        var q = query(call.getString("key") ?? "")
        q[kSecReturnData as String] = true
        var out: AnyObject?
        if SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let d = out as? Data {
            call.resolve(["value": String(decoding: d, as: UTF8.self)])
        } else {
            call.resolve([:])
        }
    }

    @objc func keychainSet(_ call: CAPPluginCall) {
        let q = query(call.getString("key") ?? "")
        SecItemDelete(q as CFDictionary)
        var add = q
        add[kSecValueData as String] = Data((call.getString("value") ?? "").utf8)
        add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        let st = SecItemAdd(add as CFDictionary, nil)
        st == errSecSuccess ? call.resolve() : call.reject("Keychain error \(st)")
    }

    @objc func keychainDelete(_ call: CAPPluginCall) {
        SecItemDelete(query(call.getString("key") ?? "") as CFDictionary)
        call.resolve()
    }

    // MARK: - Wake-on-LAN

    /// Magic packet sent unicast to the TV's last IP (works without Apple's multicast entitlement while the
    /// TV's NIC is in network-standby) and also to the subnet broadcast (only delivered if the app has the
    /// com.apple.developer.networking.multicast entitlement).
    @objc func wakeOnLan(_ call: CAPPluginCall) {
        let hex = (call.getString("mac") ?? "").replacingOccurrences(of: "[:-]", with: "", options: .regularExpression)
        guard hex.count == 12, let mac = UInt64(hex, radix: 16) else { return call.reject("bad MAC") }
        let macBytes = (0..<6).map { UInt8((mac >> (8 * (5 - $0))) & 0xff) }
        let packet = [UInt8](repeating: 0xff, count: 6) + (0..<16).flatMap { _ in macBytes }
        var targets = ["255.255.255.255"]
        if let host = call.getString("host") { targets.insert(host, at: 0) }
        let fd = socket(AF_INET, SOCK_DGRAM, IPPROTO_UDP)
        guard fd >= 0 else { return call.reject("socket failed") }
        defer { close(fd) }
        var on: Int32 = 1
        setsockopt(fd, SOL_SOCKET, SO_BROADCAST, &on, socklen_t(MemoryLayout<Int32>.size))
        var sent = 0
        for t in targets {
            var addr = sockaddr_in()
            addr.sin_family = sa_family_t(AF_INET)
            addr.sin_port = UInt16(9).bigEndian
            inet_pton(AF_INET, t, &addr.sin_addr)
            let n = withUnsafePointer(to: &addr) {
                $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                    sendto(fd, packet, packet.count, 0, $0, socklen_t(MemoryLayout<sockaddr_in>.size))
                }
            }
            if n == packet.count { sent += 1 }
        }
        sent > 0 ? call.resolve() : call.reject("WoL send failed")
    }

    // MARK: - Haptics

    @objc func haptic(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            switch call.getString("style") {
            case "error": UINotificationFeedbackGenerator().notificationOccurred(.error)
            case "heavy": UIImpactFeedbackGenerator(style: .heavy).impactOccurred()
            case "medium": UIImpactFeedbackGenerator(style: .medium).impactOccurred()
            default: UIImpactFeedbackGenerator(style: .light).impactOccurred()
            }
            call.resolve()
        }
    }

    // MARK: - Hardware volume buttons → TV volume

    private var volumeObs: NSKeyValueObservation?
    private var volumeView: MPVolumeView?
    private var resetting = false
    private let neutral: Float = 0.5

    @objc func volumeButtons(_ call: CAPPluginCall) {
        let enable = call.getBool("enabled") ?? false
        DispatchQueue.main.async {
            if ProcessInfo.processInfo.isiOSAppOnMac { return call.resolve(["supported": false]) }
            self.volumeObs = nil
            self.volumeView?.removeFromSuperview()
            self.volumeView = nil
            guard enable else { return call.resolve(["supported": true]) }
            let audio = AVAudioSession.sharedInstance()
            try? audio.setCategory(.ambient, options: [.mixWithOthers])
            try? audio.setActive(true)
            // A (practically invisible) MPVolumeView suppresses the system HUD and lets us re-center the level.
            let v = MPVolumeView(frame: CGRect(x: -1000, y: -1000, width: 10, height: 10))
            v.alpha = 0.01
            self.bridge?.viewController?.view.addSubview(v)
            self.volumeView = v
            self.setSystemVolume(self.neutral)
            self.volumeObs = audio.observe(\.outputVolume, options: [.old, .new]) { [weak self] _, ch in
                guard let self, let new = ch.newValue, let old = ch.oldValue, new != old else { return }
                if self.resetting { self.resetting = false; return }
                self.notifyListeners("volumeButton", data: ["direction": new > old ? 1 : -1])
                DispatchQueue.main.async { self.setSystemVolume(self.neutral) }
            }
            call.resolve(["supported": true])
        }
    }

    private func setSystemVolume(_ value: Float) {
        guard let slider = volumeView?.subviews.compactMap({ $0 as? UISlider }).first else { return }
        if abs(AVAudioSession.sharedInstance().outputVolume - value) > 0.001 { resetting = true }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) { slider.value = value }
    }

    // MARK: - BLE bridge (ESP32, Nordic-UART-style service — docs/BLE_BRIDGE.md)

    private lazy var ble = BleBridge()

    @objc func bleScan(_ call: CAPPluginCall) {
        ble.scan { r in
            switch r {
            case .success(let p): call.resolve(["id": p.identifier.uuidString, "name": p.name ?? "ESP32 bridge"])
            case .failure(let e): call.reject(e.localizedDescription)
            }
        }
    }

    @objc func bleConnect(_ call: CAPPluginCall) {
        guard let id = UUID(uuidString: call.getString("id") ?? "") else { return call.reject("bad id") }
        ble.connect(id) { err in err.map { call.reject($0.localizedDescription) } ?? call.resolve() }
    }

    @objc func bleWrite(_ call: CAPPluginCall) {
        ble.write((call.getString("text") ?? "") + "\n") { err in err.map { call.reject($0.localizedDescription) } ?? call.resolve() }
    }
}

final class BleBridge: NSObject, CBCentralManagerDelegate, CBPeripheralDelegate {
    static let service = CBUUID(string: "6E400001-B5A3-F393-E0A9-E50E24DCCA9E")
    static let rx = CBUUID(string: "6E400002-B5A3-F393-E0A9-E50E24DCCA9E")

    struct BleError: LocalizedError { let errorDescription: String? }
    private var central: CBCentralManager!
    private var peripheral: CBPeripheral?
    private var rxChar: CBCharacteristic?
    private var onScan: ((Result<CBPeripheral, Error>) -> Void)?
    private var onConnect: ((Error?) -> Void)?
    private var whenReady: [() -> Void] = []

    override init() {
        super.init()
        central = CBCentralManager(delegate: self, queue: .main)
    }

    private func ready(_ f: @escaping () -> Void) {
        central.state == .poweredOn ? f() : whenReady.append(f)
    }

    func centralManagerDidUpdateState(_ c: CBCentralManager) {
        if c.state == .poweredOn { whenReady.forEach { $0() }; whenReady = [] }
        else if c.state == .unauthorized || c.state == .unsupported {
            onScan?(.failure(BleError(errorDescription: "Bluetooth unavailable")))
            onScan = nil
        }
    }

    func scan(_ done: @escaping (Result<CBPeripheral, Error>) -> Void) {
        onScan = done
        ready { self.central.scanForPeripherals(withServices: [Self.service]) }
        DispatchQueue.main.asyncAfter(deadline: .now() + 10) {
            guard let cb = self.onScan else { return }
            self.central.stopScan()
            self.onScan = nil
            cb(.failure(BleError(errorDescription: "No bridge found in 10s")))
        }
    }

    func centralManager(_ c: CBCentralManager, didDiscover p: CBPeripheral, advertisementData: [String: Any], rssi: NSNumber) {
        c.stopScan()
        peripheral = p
        onScan?(.success(p))
        onScan = nil
    }

    func connect(_ id: UUID, _ done: @escaping (Error?) -> Void) {
        ready {
            guard let p = self.central.retrievePeripherals(withIdentifiers: [id]).first else {
                return done(BleError(errorDescription: "Bridge not found — pair again"))
            }
            self.peripheral = p
            self.onConnect = done
            p.delegate = self
            self.central.connect(p)
        }
    }

    func centralManager(_ c: CBCentralManager, didConnect p: CBPeripheral) { p.discoverServices([Self.service]) }
    func centralManager(_ c: CBCentralManager, didFailToConnect p: CBPeripheral, error: Error?) {
        onConnect?(error ?? BleError(errorDescription: "connect failed")); onConnect = nil
    }
    func centralManager(_ c: CBCentralManager, didDisconnectPeripheral p: CBPeripheral, error: Error?) { rxChar = nil }

    func peripheral(_ p: CBPeripheral, didDiscoverServices error: Error?) {
        guard let s = p.services?.first(where: { $0.uuid == Self.service }) else {
            onConnect?(BleError(errorDescription: "bridge service missing")); onConnect = nil; return
        }
        p.discoverCharacteristics([Self.rx], for: s)
    }

    func peripheral(_ p: CBPeripheral, didDiscoverCharacteristicsFor s: CBService, error: Error?) {
        rxChar = s.characteristics?.first { $0.uuid == Self.rx }
        onConnect?(rxChar == nil ? BleError(errorDescription: "bridge characteristic missing") : nil)
        onConnect = nil
    }

    func write(_ text: String, _ done: @escaping (Error?) -> Void) {
        guard let p = peripheral, let ch = rxChar else { return done(BleError(errorDescription: "bridge not connected")) }
        p.writeValue(Data(text.utf8), for: ch, type: .withoutResponse)
        done(nil)
    }
}

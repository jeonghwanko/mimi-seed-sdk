import GameKit
import UIKit

@MainActor final class MimiGames: NSObject, GKGameCenterControllerDelegate {
    static let shared = MimiGames()
    private struct UnlockBatch: Decodable {
        let session: String
        let ids: [String]
        let banner: String
    }
    private var base: URL?
    private var player = ""
    private var session = ""
    private var sent = Set<String>()
    private weak var window: UIWindow?
    private var prompt: UIViewController?

    func start(_ base: URL, window: UIWindow) {
        self.base = base
        self.window = window
        for ext in ["games","gamescmd","unlocks"] {
            try? FileManager.default.removeItem(at: base.appendingPathExtension(ext))
        }
        GKLocalPlayer.local.authenticateHandler = { [weak self] controller, _ in
            Task { @MainActor in
                self?.prompt = controller
                self?.refresh()
            }
        }
    }

    private func refresh() {
        let local = GKLocalPlayer.local
        let id = local.isAuthenticated ? local.gamePlayerID : ""
        if player != id {
            sent.removeAll()
            player = id
            session = id.isEmpty ? "" : UUID().uuidString
        }
        guard let url = base?.appendingPathExtension("games") else { return }
        let alias = local.isAuthenticated ? local.displayName : ""
        if let data = try? JSONEncoder().encode(["session": session, "alias": alias]) {
            try? data.write(to: url, options: [.atomic,.completeFileProtection])
        }
    }

    func poll() {
        guard let base = base, let root = window?.rootViewController else { return }
        let local = GKLocalPlayer.local
        if (local.isAuthenticated ? local.gamePlayerID : "") != player { refresh() }
        let cmd = base.appendingPathExtension("gamescmd")
        if let action = try? String(contentsOf:cmd, encoding:.utf8) {
            try? FileManager.default.removeItem(at:cmd)
            guard root.presentedViewController == nil else { return }
            if action == "login", let login = prompt {
                prompt = nil
                root.present(login,animated:true)
            } else if local.isAuthenticated && ["boards","achievements"].contains(action) {
                let ui = GKGameCenterViewController(state: action == "boards" ? .leaderboards : .achievements)
                ui.gameCenterDelegate = self
                root.present(ui,animated:true)
            }
        }
        let file = base.appendingPathExtension("unlocks")
        guard let data = try? Data(contentsOf:file) else { return }
        try? FileManager.default.removeItem(at:file)
        guard local.isAuthenticated, !player.isEmpty, data.count <= 16384,
              let batch = try? JSONDecoder().decode(UnlockBatch.self,from:data), batch.session == session else { return }
        let pending = Set(batch.ids.filter { $0.utf8.count <= 100 && !$0.isEmpty }).subtracting(sent)
        guard !pending.isEmpty, pending.count <= 100 else { return }
        let owner = session
        sent.formUnion(pending)
        let achievements = pending.map { id -> GKAchievement in
            let a = GKAchievement(identifier:id)
            a.percentComplete = 100
            a.showsCompletionBanner = (id == batch.banner)
            return a
        }
        GKAchievement.report(achievements) { error in
            if error != nil {
                Task { @MainActor in
                    if self.session == owner { self.sent.subtract(pending) }
                }
            }
        }
    }

    nonisolated func gameCenterViewControllerDidFinish(_ controller:GKGameCenterViewController) {
        Task { @MainActor in controller.dismiss(animated:true) }
    }
}

import UIKit
import Capacitor
import SwiftUI

class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
    private var microphoneCard: (id: String, token: String, owner: String?, prompt: ReviewPrompt?)?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        guard let windowScene = scene as? UIWindowScene else { return }

        window = UIWindow(windowScene: windowScene)
        window?.rootViewController = MainViewController()
        // Capacitor replays the launch URL on the first viewDidAppear.
        SceneDelegateProxy.shared.scene(scene, willConnectTo: session, options: connectionOptions)
        window?.makeKeyAndVisible()
    }

    func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
        SceneDelegateProxy.shared.scene(scene, openURLContexts: URLContexts)
    }

    func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
        SceneDelegateProxy.shared.scene(scene, continue: userActivity)
    }

    func sceneDidBecomeActive(_ scene: UIScene) {
        WidgetVoiceLaunch.present = { [weak self] id, token in
            guard let self, let root = self.window?.rootViewController as? MainViewController,
                  let site = root.bridge?.config.serverURL,
                  let url = URL(string: "/widget-login?voice=1", relativeTo: site)?.absoluteURL else { return }
            let saved = ReviewDeckStore.load()
            let tapped = saved.turn.flatMap { $0.reviewId == id && $0.token == token ? $0.prompt : nil }
            self.microphoneCard = (id, token, saved.deck?.ownerId, tapped)
            root.webView?.load(URLRequest(url: url))
        }
    }

    /// The web view calls back only after its session and the widget deck belong to the same user.
    func resumeMicrophone(for owner: String) async throws -> Bool {
        let data = ReviewDeckStore.load()
        guard let root = window?.rootViewController, let card = microphoneCard,
              data.deck?.signedIn == true, data.deck?.ownerId == owner,
              card.owner == nil || card.owner == owner else { return false }
        // Renewing the signed-in user's grading credential doesn't require presenting a card.
        if try await WidgetVoiceGrader.shared.reconnectHomeMicrophone(for: owner) {
            if microphoneCard?.token == card.token { microphoneCard = nil }
            return true
        }
        let refreshed = ReviewDeckStore.load()
        guard microphoneCard?.token == card.token, refreshed.deck?.ownerId == owner,
              let turn = refreshed.turn, turn.phase == .recall, turn.reviewId == card.id,
              turn.token == card.token || (card.owner == owner && card.prompt?.word == turn.prompt.word &&
                                           card.prompt?.definition == turn.prompt.definition),
              root.presentedViewController == nil else { return false }
        let screen = UIHostingController(rootView: WidgetVoiceReview(requestedID: turn.reviewId, requestedToken: turn.token))
        screen.rootView.onHomeSetupReady = { [weak screen] in
            screen?.dismiss(animated: true)
        }
        root.present(screen, animated: true)
        microphoneCard = nil
        return true
    }

    func sceneWillResignActive(_ scene: UIScene) {
        WidgetVoiceLaunch.present = nil
    }
}

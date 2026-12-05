import UIKit
import Capacitor
import SwiftUI

class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
    private weak var completedVoiceSetup: UIHostingController<WidgetVoiceReview>?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        guard let windowScene = scene as? UIWindowScene else { return }

        window = UIWindow(windowScene: windowScene)
        window?.rootViewController = MainViewController()
        window?.makeKeyAndVisible()

        SceneDelegateProxy.shared.scene(scene, willConnectTo: session, options: connectionOptions)
    }

    func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
        SceneDelegateProxy.shared.scene(scene, openURLContexts: URLContexts)
    }

    func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
        SceneDelegateProxy.shared.scene(scene, continue: userActivity)
    }

    func sceneDidBecomeActive(_ scene: UIScene) {
        WidgetVoiceLaunch.present = { [weak self] id, token in
            guard let root = self?.window?.rootViewController else { return }
            let screen = UIHostingController(rootView: WidgetVoiceReview(requestedID: id, requestedToken: token))
            screen.rootView.onHomeSetupReady = { [weak self, weak screen] in
                screen?.isModalInPresentation = true
                self?.completedVoiceSetup = screen
            }
            if let existing = root.presentedViewController as? UIHostingController<WidgetVoiceReview> {
                if existing.rootView.requestedID == id && existing.rootView.requestedToken == token { return }
                existing.dismiss(animated: false) { root.present(screen, animated: true) }
            } else {
                var presenter = root
                while let next = presenter.presentedViewController { presenter = next }
                presenter.present(screen, animated: true)
            }
        }
    }

    func sceneDidEnterBackground(_ scene: UIScene) {
        // The learner has left the app. A later normal launch returns to the app,
        // and another widget setup intent can present a fresh screen for the same card.
        completedVoiceSetup?.dismiss(animated: false)
        completedVoiceSetup = nil
    }

    func sceneWillResignActive(_ scene: UIScene) {
        WidgetVoiceLaunch.present = nil
    }
}

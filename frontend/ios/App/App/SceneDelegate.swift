import UIKit
import Capacitor

/// A native shell that keeps the web content safely between the status bar and home indicator,
/// matching Android's `nimbus_shell` (#090D12).
class ShellViewController: UIViewController {
    let bridgeViewController = NimbusBridgeViewController()

    override func viewDidLoad() {
        super.viewDidLoad()

        // Match Android's @color/nimbus_shell (#090D12)
        let shellColor = UIColor(red: 9.0 / 255.0, green: 13.0 / 255.0, blue: 18.0 / 255.0, alpha: 1.0)
        view.backgroundColor = shellColor

        addChild(bridgeViewController)
        bridgeViewController.view.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(bridgeViewController.view)

        NSLayoutConstraint.activate([
            bridgeViewController.view.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            bridgeViewController.view.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor),
            bridgeViewController.view.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor),
            bridgeViewController.view.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor)
        ])

        bridgeViewController.didMove(toParent: self)
    }

    override var preferredStatusBarStyle: UIStatusBarStyle {
        return .lightContent
    }

    override var childForStatusBarStyle: UIViewController? {
        return bridgeViewController
    }

    override var childForHomeIndicatorAutoHidden: UIViewController? {
        return bridgeViewController
    }
}

class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        guard let windowScene = scene as? UIWindowScene else { return }

        let shellColor = UIColor(red: 9.0 / 255.0, green: 13.0 / 255.0, blue: 18.0 / 255.0, alpha: 1.0)

        window = UIWindow(windowScene: windowScene)
        window?.backgroundColor = shellColor
        window?.rootViewController = ShellViewController()
        window?.makeKeyAndVisible()

        SceneDelegateProxy.shared.scene(scene, willConnectTo: session, options: connectionOptions)
    }

    func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
        SceneDelegateProxy.shared.scene(scene, openURLContexts: URLContexts)
    }

    func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
        SceneDelegateProxy.shared.scene(scene, continue: userActivity)
    }
}

import UIKit
import Capacitor

/// Capacitor finds npm plugins on its own; plugins that live in this App target are registered here.
class MainViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(ReviewWidgetPlugin())
        bridge?.registerPluginInstance(NativeAuthPlugin())
    }
}

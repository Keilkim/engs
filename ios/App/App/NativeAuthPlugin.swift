import AuthenticationServices
import Capacitor

@objc(NativeAuthPlugin)
public class NativeAuthPlugin: CAPPlugin, CAPBridgedPlugin, ASWebAuthenticationPresentationContextProviding {
    public let identifier = "NativeAuthPlugin"
    public let jsName = "NativeAuth"
    public let pluginMethods: [CAPPluginMethod] = [CAPPluginMethod(name: "authenticate", returnType: CAPPluginReturnPromise)]
    private var session: ASWebAuthenticationSession?

    @objc func authenticate(_ call: CAPPluginCall) {
        guard let raw = call.getString("url"), let url = URL(string: raw),
              url.scheme == "https", url.host != nil, url.path == "/auth/v1/authorize" else {
            call.reject("Invalid sign-in URL")
            return
        }
        DispatchQueue.main.async {
            guard self.session == nil, self.bridge?.viewController?.view.window != nil else {
                call.reject("Sign-in window unavailable")
                return
            }
            let finish: ASWebAuthenticationSession.CompletionHandler = { callback, error in
                DispatchQueue.main.async {
                    self.session = nil
                    if (error as? ASWebAuthenticationSessionError)?.code == .canceledLogin {
                        call.resolve(["cancelled": true])
                        return
                    }
                    guard let callback, callback.scheme == "orangedust", callback.host == "auth",
                          callback.path == "/callback", let items = URLComponents(url: callback, resolvingAgainstBaseURL: false)?.queryItems else {
                        call.reject("Could not complete sign-in")
                        return
                    }
                    if let failure = items.first(where: { $0.name == "error" }) {
                        if failure.value == "access_denied" { call.resolve(["cancelled": true]) }
                        else { call.reject("Sign-in failed") }
                    } else if let code = items.first(where: { $0.name == "code" })?.value, !code.isEmpty {
                        call.resolve(["code": code])
                    } else {
                        call.reject("Missing sign-in code")
                    }
                }
            }
            let session: ASWebAuthenticationSession
            if #available(iOS 17.4, *) {
                session = ASWebAuthenticationSession(url: url, callback: .customScheme("orangedust"), completionHandler: finish)
            } else {
                session = ASWebAuthenticationSession(url: url, callbackURLScheme: "orangedust", completionHandler: finish)
            }
            session.presentationContextProvider = self
            self.session = session
            if !session.start() {
                self.session = nil
                call.reject("Could not open sign-in")
            }
        }
    }

    public func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        bridge?.viewController?.view.window ?? ASPresentationAnchor()
    }
}

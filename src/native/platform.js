// The one place that knows whether this page runs inside the iOS app, and what that
// installed app can do. Everything here is safe on the web: it answers "no" and
// loads nothing.
//
// The app loads the deployed site, so a newer web deploy can run inside an older
// installed app that lacks a plugin (or a method of one). Every native call is
// therefore checked against what the installed app itself reports, and a missing
// plugin or method means "use the web behaviour", never an error.
//
// Plugins load only when first used (`import()`), so the web bundle does not carry them.

// Each resolves to an object holding the plugin under its name (a module, or a plain
// object for our own plugin). A plugin proxy answers any property, `then` included, so
// it must never be what a promise resolves to on its own.
const LOADERS = {
  App: () => import('@capacitor/app'),
  Haptics: () => import('@capacitor/haptics'),
  LocalNotifications: () => import('@capacitor/local-notifications'),
  TextToSpeech: () => import('@capacitor-community/text-to-speech'),
  // Our own Swift plugin (ios/App/App): no npm package, just its registered name.
  ReviewWidget: () => import('@capacitor/core').then(core => ({ ReviewWidget: core.registerPlugin('ReviewWidget') })),
  NativeAuth: () => import('@capacitor/core').then(core => ({ NativeAuth: core.registerPlugin('NativeAuth') })),
};

/**
 * `bridge()` returns the Capacitor global the native shell injects (window.Capacitor),
 * `loaders` maps a plugin name to a function resolving to { [name]: plugin }. Tests build
 * their own; the app uses the default instance below.
 */
export function createPlatform({ bridge = () => globalThis.Capacitor, loaders = LOADERS } = {}) {
  const loading = new Map();

  function isNative() {
    try {
      return Boolean(bridge()?.isNativePlatform?.());
    } catch {
      return false;
    }
  }

  // The installed app lists each native plugin and its methods (PluginHeaders);
  // Capacitor.isPluginAvailable reads the same list. A method is only trusted when listed.
  function isPluginAvailable(name, method) {
    if (!isNative()) return false;
    try {
      const cap = bridge();
      const header = Array.isArray(cap.PluginHeaders) ? cap.PluginHeaders.find(entry => entry?.name === name) : null;
      if (!header && !cap.isPluginAvailable?.(name)) return false;
      if (!method) return true;
      return Boolean(header && Array.isArray(header.methods) && header.methods.some(entry => entry?.name === method));
    } catch {
      return false;
    }
  }

  // Resolves to { plugin }, never to the bare proxy (see LOADERS). A failed load can be tried again.
  function loadPlugin(name) {
    if (!loading.has(name)) {
      const load = loaders[name];
      const promise = load
        ? Promise.resolve().then(load).then(module => {
          if (!module?.[name]) throw new Error(`Plugin ${name} did not load`);
          return { plugin: module[name] };
        })
        : Promise.reject(new Error(`Unknown plugin ${name}`));
      promise.catch(() => loading.delete(name));
      loading.set(name, promise);
    }
    return loading.get(name);
  }

  /**
   * plugin[method](options) when the installed app has it; otherwise, or when the
   * call fails, `fallback`. Never throws.
   */
  async function callPlugin(name, method, options, fallback = undefined) {
    if (!isPluginAvailable(name, method)) return fallback;
    try {
      const { plugin } = await loadPlugin(name);
      return await plugin[method](options);
    } catch {
      return fallback;
    }
  }

  return { isNative, isPluginAvailable, loadPlugin, callPlugin };
}

const platform = createPlatform();

export const { isNative, isPluginAvailable, loadPlugin, callPlugin } = platform;

export function widgetVoiceSessionAvailable() {
  return isPluginAvailable('ReviewWidget', 'getVoiceSessionRequest')
    && isPluginAvailable('ReviewWidget', 'finishVoiceSession');
}

export function widgetVoiceGradingProvider(consent) {
  if (consent?.gradingProvider === 'apple') return 'apple';
  if (consent?.gradingProvider === 'gemini') return 'gemini';
  // Older apps omitted the provider. Only the mixed version exposed the session methods.
  return widgetVoiceSessionAvailable() ? 'appleWithGeminiFallback' : 'apple';
}

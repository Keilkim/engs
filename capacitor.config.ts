import type { CapacitorConfig } from '@capacitor/cli';

// The iOS app is a native shell around the deployed site: every Vercel deploy of
// main reaches the app without reinstalling. Only native code (ios/, plugins,
// widget) needs a rebuild in Xcode. See docs/web-vs-app.md.
const config: CapacitorConfig = {
  appId: 'app.orangedust.engs',
  appName: 'Orange Dust',
  webDir: 'dist',
  server: {
    url: 'https://engs-red.vercel.app',
    cleartext: false,
  },
  ios: {
    contentInset: 'never',
    limitsNavigationsToAppBoundDomains: false,
  },
};

export default config;

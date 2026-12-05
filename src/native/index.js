// The only door from shared code (src/**) into the iOS app's native features.
// Every function here:
//   - does nothing on the web (or answers "not available"), so the web stays as it is;
//   - loads plugins only when first used (src/native/platform.js);
//   - checks that the installed app has the plugin and method it needs, so a newer
//     web deploy inside an older installed app falls back to the web behaviour
//     instead of throwing.
// Shared code must not import '@capacitor/*' or '@capacitor-community/*' itself;
// src/native/boundary.test.mjs fails the build's tests if it does. See docs/web-vs-app.md.
import { callPlugin, isNative, isPluginAvailable, loadPlugin, widgetVoiceGradingProvider } from './platform.js';
import { appPathFor } from './links.js';
import { changeReminder, readReminder, remindersSupported } from './reminders.js';

export { isNative as isNativeApp };

let signingIn = null;
export async function signInNativeOAuth(auth, provider) {
  if (!isPluginAvailable('NativeAuth', 'authenticate')) return false;
  signingIn ??= import('./oauth.js').then(module => module.signIn(auth, provider))
    .finally(() => { signingIn = null; });
  await signingIn;
  return true;
}

// ---- speech (src/utils/tts.ts) ----
export { isNativeSpeaking, nativeSpeechAvailable, speakNative, stopNativeSpeech } from './speech.js';

// ---- badge, reminder and widget, kept in step with review ----
// The review services they read are already in the page; this chunk loads only in the app.
let syncModule = null;
const loadSync = () => {
  syncModule ??= import('./reviewSync.js').catch(error => { syncModule = null; throw error; });
  return syncModule;
};

let currentUser = null;
let listening = false;

let activeRefresh = null;
function refreshFor(userId) {
  if (activeRefresh?.userId === userId) return activeRefresh.promise;
  const promise = loadSync().then(module => module.refreshReviewSurfaces(userId)).catch(() => null)
    .finally(() => { if (activeRefresh?.promise === promise) activeRefresh = null; });
  activeRefresh = { userId, promise };
  return promise;
}

export async function prepareReviewWidget(userId) {
  if (!userId || !isPluginAvailable('ReviewWidget', 'setDeck')) return null;
  const saved = await refreshFor(userId);
  return saved?.userId === userId ? saved : null;
}

export async function resumeWidgetMicrophone(userId) {
  const result = await callPlugin('ReviewWidget', 'resumeMicrophone', { userId });
  if (result?.error) throw new Error(result.error);
  return result?.resumed === true;
}

export function watchWidgetVoiceConsent(userId, changed) {
  if (!userId || !isPluginAvailable('ReviewWidget', 'getVoiceConsent')
      || !isPluginAvailable('ReviewWidget', 'revokeVoiceConsent')) return () => {};
  let active = true;
  let version = 0;
  async function read() {
    if (!active) return;
    const current = ++version;
    const result = await callPlugin('ReviewWidget', 'getVoiceConsent', { userId });
    if (active && current === version) {
      const available = typeof result?.appleAvailable === 'boolean' ? result.appleAvailable : null;
      const direction = ['englishToMeaning', 'meaningToEnglish'].includes(result?.reviewDirection)
        && isPluginAvailable('ReviewWidget', 'setWidgetReviewDirection') ? result.reviewDirection : null;
      changed(result?.granted === true, widgetVoiceGradingProvider(result), available, direction);
    }
  }
  // A native consent sheet can change the setting while the web page is still open.
  const subscription = loadPlugin('ReviewWidget')
    .then(({ plugin }) => plugin.addListener('widgetVoiceConsentChanged', read)).catch(() => null);
  subscription.then(read);
  return () => {
    active = false;
    subscription.then(handle => handle?.remove()).catch(() => {});
  };
}

export async function revokeWidgetVoiceConsent(userId) {
  if (!userId) return false;
  const result = await callPlugin('ReviewWidget', 'revokeVoiceConsent', { userId });
  return result?.revoked === true;
}

export async function setVoiceGradeModel(userId, model) {
  const result = await callPlugin('ReviewWidget', 'setVoiceGradeModel', { userId, model });
  return result?.saved === true;
}

export async function setWidgetReviewDirection(userId, direction) {
  const result = await callPlugin('ReviewWidget', 'setWidgetReviewDirection', { userId, direction });
  return result?.saved === true;
}

export async function gradeSpeechOnDevice(userId, card) {
  if (!isPluginAvailable('ReviewWidget', 'gradePracticeSpeech')) return { provider: 'gemini' };
  const result = await callPlugin('ReviewWidget', 'gradePracticeSpeech', { userId, ...card });
  if (!result) throw new Error('기기에서 채점하지 못했어요. 다시 시도해 주세요.');
  return result;
}

export function practiceMicrophoneAvailable() {
  return isPluginAvailable('ReviewWidget', 'listenForPracticeSpeech') && isPluginAvailable('ReviewWidget', 'endPracticeSpeech');
}

export async function listenForPracticeSpeech(id) {
  if (!practiceMicrophoneAvailable()) return null;
  const { plugin } = await loadPlugin('ReviewWidget');
  return (await plugin.listenForPracticeSpeech({ id })).transcript || null;
}

export function endPracticeSpeech(id, submit = false) {
  return callPlugin('ReviewWidget', 'endPracticeSpeech', { id, submit });
}

/**
 * The signed-in account changed (or the app started): record answers given on the
 * widget, then redraw the badge, reminder and widget for this account (cleared when
 * signed out). The same happens each time the app comes back to the front.
 */
export function startNativeApp(userId) {
  if (!isNative()) return;
  currentUser = userId || null;
  if (!listening && isPluginAvailable('App', 'addListener')) {
    listening = true;
    loadPlugin('App')
      .then(({ plugin }) => plugin.addListener('resume', () => refreshFor(currentUser)))
      .catch(() => { listening = false; });
  }
  refreshFor(currentUser);
}

/**
 * Today's due list changed (Home or the review screen loaded it, or a card was graded).
 * `due`: the due rows when the caller already has them; otherwise they are read.
 */
export function syncReviewSurfaces(userId, { due } = {}) {
  if (!isNative() || !userId) return;
  loadSync().then(module => module.syncReviewSurfaces(userId, { due })).catch(() => {});
}

// ---- links that open the app: the widget's orangedust://review, a reminder's /review ----
let openLink = null;
let waitingPath = null;
const linkSources = new Set();

function showPath(path) {
  if (!path) return;
  if (!openLink) {
    waitingPath = path;
    return;
  }
  const here = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  if (path !== here) openLink(path);
}

// The installed app keeps an event that opened it until someone listens, so a link
// that launched the app still arrives here.
function listenForLinks(name, eventName, linkOf) {
  if (linkSources.has(name) || !isPluginAvailable(name, 'addListener')) return;
  linkSources.add(name);
  loadPlugin(name)
    .then(({ plugin }) => plugin.addListener(eventName, event => showPath(appPathFor(linkOf(event), window.location.origin))))
    .catch(() => { linkSources.delete(name); });
}

/**
 * `open(path)` shows a page of the site (the router's navigate). Called once from inside
 * the router; a link that opened the app before then is shown as soon as it is called.
 * Returns the cleanup for the effect. Nothing happens on the web.
 */
export function followAppLinks(open) {
  if (!isNative()) return () => {};
  openLink = open;
  if (waitingPath) {
    const path = waitingPath;
    waitingPath = null;
    showPath(path);
  }
  listenForLinks('App', 'appUrlOpen', event => event?.url);
  listenForLinks('LocalNotifications', 'localNotificationActionPerformed', event => event?.notification?.extra?.route);
  return () => { if (openLink === open) openLink = null; };
}

// ---- 마이 > 알림 ----
/** Whether this installed app can remind (the 알림 section is drawn only then). */
export const reminderSupported = () => remindersSupported();
/** { enabled, time: 'HH:MM' } as chosen on this device. */
export const readReminderSettings = () => readReminder();

/**
 * Saves the reminder choice and plans it. Turning it on asks for notification
 * permission (only here); refused, it stays off. Resolves to { settings, denied }.
 */
export async function saveReminderSettings(userId, changes) {
  if (!reminderSupported()) return { settings: readReminder(), denied: false };
  const result = await changeReminder(changes, null);
  // Planned again with today's real count.
  syncReviewSurfaces(userId);
  return result;
}

// ---- haptics ----
/** A light tap under the finger when an answer is given (app only). */
export function answerFeedback() {
  if (isPluginAvailable('Haptics', 'impact')) callPlugin('Haptics', 'impact', { style: 'LIGHT' });
}

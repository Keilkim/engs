import { abortable } from '../utils/abort.js';
import { createDeferredCommits, UNDO_WINDOW_MS } from '../services/deferredCommit.js';

// Korean notices for a turn that produced no answer. `code` comes from
// chatStream (services/ai/chat.js), `status`/`quotaExceeded` from the proxy.
const REPLY_ERRORS = {
  blocked: '이 질문에는 답할 수 없어요. 질문을 조금 바꿔서 다시 물어봐 주세요.',
  empty: 'AI가 답을 만들지 못했어요. 다시 시도해 주세요.',
  cutoff: '답변이 너무 길어 만들지 못했어요. 질문을 조금 좁혀서 다시 물어봐 주세요.',
  interrupted: '답변을 받는 중에 연결이 끊겼어요. 다시 시도해 주세요.',
};

export function chatErrorMessage(err) {
  if (REPLY_ERRORS[err?.code]) return REPLY_ERRORS[err.code];
  if (err?.quotaExceeded) return '오늘 사용 한도를 다 썼어요. 내일 다시 시도해 주세요.';
  if (err?.status === 429 || err?.status === 503) return '지금 AI 요청이 많아요. 잠시 후 다시 시도해 주세요.';
  if (err?.status === 401) return '로그인이 필요해요. 다시 로그인해 주세요.';
  return '답변을 가져오지 못했어요. 잠시 후 다시 시도해 주세요.';
}

/**
 * History that arrives after the user already sent something goes in front of
 * the new turns instead of replacing them. Rows the history doesn't have stay
 * when they are unsaved (optimistic, local notices) or newer than its last row
 * (or undated); older ones only fell out of its window.
 */
export function mergeHistory(logs, messages) {
  const loaded = new Set(logs.map(log => log.id).filter(id => id != null));
  const newest = logs.at(-1)?.created_at || '';
  const later = messages.filter(message => !loaded.has(message.id)
    && (message.id == null || !newest || !message.created_at || String(message.created_at) > newest));
  return [...logs, ...later];
}

// Each source/account has its own store. Delayed promises retain only their old
// store and are cancelled when the hook changes source or unmounts.
//
// Clearing is undoable: `clear()` only hides the conversation for `undoMs`
// (`clearPending` in the snapshot), `undoClear()` shows it again, and the server
// delete runs when the window closes, on `flush()` (page hide), on `cancel()`
// (leaving the source), or as soon as the learner sends something new. An answer
// still streaming keeps running while hidden, so an undo brings it back too; it
// is aborted only when the clear commits.
export function createChatSession({
  sourceId, sessionScope, chatStream, saveChatMessage, getChatLogs, clearChatLogs,
  undoMs = UNDO_WINDOW_MS, setTimer, clearTimer,
}) {
  let state = { messages: [], loading: false, streamingText: '' };
  let clearPending = false;
  let snapshot = null;
  let version = 0;
  let historyLoaded = false;
  let historyRequest = null;
  let clearing = null;
  const requests = new Set();
  const listeners = new Set();
  const commits = createDeferredCommits({
    delay: undoMs,
    ...(setTimer ? { setTimer } : {}),
    ...(clearTimer ? { clearTimer } : {}),
  });
  const CLEAR = 'clear';

  // What the panel shows: nothing of the hidden conversation while a clear can be undone.
  const view = () => (clearPending
    ? { ...state, messages: [], streamingText: '', loading: false, clearPending: true }
    : { ...state, clearPending: false });
  const emit = () => {
    snapshot = view();
    listeners.forEach(listener => listener());
  };
  const update = change => {
    state = { ...state, ...change };
    emit();
  };
  snapshot = view();

  function begin() {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, sessionScope.signal]);
    const startedAt = version;
    requests.add(controller);
    return {
      controller,
      options: { sessionScope, signal },
      current: () => startedAt === version && !signal.aborted,
      finish: () => requests.delete(controller),
    };
  }

  function abortAll() {
    version += 1;
    requests.forEach(controller => controller.abort());
    requests.clear();
    historyRequest = null;
    update({ loading: false, streamingText: '' });
  }

  // Leaving the source makes a pending clear final. Its delete outlives this
  // store's requests (only a sign-out stops it), since nothing here is left to undo.
  function cancel() {
    const finalize = commits.has(CLEAR);
    commits.undo(CLEAR);
    abortAll();
    if (!finalize) return;
    clearPending = false;
    update({ messages: [] });
    if (sessionScope.signal.aborted || !sessionScope.userId) return;
    void Promise.resolve()
      .then(() => clearChatLogs(sourceId, { sessionScope, signal: sessionScope.signal }))
      .catch(() => { /* the next visit still shows the history; clearing again retries */ });
  }

  // Marked loaded only on success, so a failed or cancelled load is retried
  // the next time the panel opens.
  async function loadHistory(force = false) {
    if ((!force && (historyLoaded || historyRequest)) || state.loading || sessionScope.signal.aborted) return;
    historyRequest?.controller.abort();
    const request = begin();
    historyRequest = request;
    try {
      const logs = await abortable(getChatLogs(sourceId, 50, request.options), request.options.signal);
      if (request.current()) {
        historyLoaded = true;
        update({ messages: mergeHistory(logs || [], state.messages) });
      }
    } catch { /* not loaded; the next open retries */ } finally {
      if (historyRequest === request) historyRequest = null;
      request.finish();
    }
  }

  /**
   * @param {object} [options]
   * @param {string | (() => string)} [options.sourceContext] the material, or a
   *   builder called now so it reflects where the learner is at send time
   * @param {'page'|'timestamp'|null} [options.citationStyle]
   */
  async function send(text, { sourceContext = '', topicTitle = '', citationStyle = null, languageOverride, conversationMode } = {}) {
    const trimmed = text.trim();
    if (!trimmed) return;
    // A new question starts a fresh conversation: the hidden one is deleted first,
    // so the delete can never take this turn's rows with it.
    if (commits.has(CLEAR)) await commits.commitNow(CLEAR);
    else if (clearing) await clearing;
    if (state.loading || sessionScope.signal.aborted || !sessionScope.userId) return;
    // A history load still in flight is left running: it merges in front of
    // this turn when it lands (see mergeHistory).
    const request = begin();
    const userMessage = { tempId: crypto.randomUUID(), role: 'user', message: trimmed };
    const currentMessages = [...state.messages, userMessage];
    update({ messages: currentMessages, loading: true, streamingText: '' });

    const userSave = abortable(saveChatMessage(trimmed, 'user', sourceId, request.options), request.options.signal)
      .then(saved => {
        if (request.current() && saved) {
          update({ messages: state.messages.map(message => message.tempId === userMessage.tempId ? saved : message) });
        }
      }).catch(() => { /* retain the optimistic user message */ });

    try {
      const context = typeof sourceContext === 'function' ? sourceContext() : sourceContext;
      const fullText = await abortable(chatStream(trimmed, context, currentMessages,
        (_chunk, full) => { if (request.current()) update({ streamingText: full }); },
        { languageOverride, conversationMode, citationStyle, topicTitle, ...request.options }), request.options.signal);
      if (!request.current()) return;
      // Never store a blank answer as if the tutor had replied.
      if (!fullText?.trim()) throw Object.assign(new Error('empty reply'), { code: 'empty' });

      let answer = { tempId: crypto.randomUUID(), role: 'assistant', message: fullText };
      try {
        answer = await abortable(saveChatMessage(fullText, 'assistant', sourceId, request.options), request.options.signal) || answer;
      } catch {
        // Keep the answer locally. Blindly retrying a failed response can create
        // duplicate rows when the server committed before the connection failed.
      }
      if (request.current()) update({ messages: [...state.messages, answer], streamingText: '' });
    } catch (err) {
      if (request.current()) {
        // `local`: shown to the user only, never saved or sent back to Gemini.
        update({ streamingText: '', messages: [...state.messages, {
          tempId: crypto.randomUUID(), role: 'assistant', message: chatErrorMessage(err), local: true,
        }] });
      }
    } finally {
      if (request.current()) update({ loading: false });
      // A slow user-message save must still be abortable after the AI finishes.
      void userSave.finally(request.finish);
    }
  }

  // The server delete behind a clear: stops the hidden answer, then removes
  // only what was hidden (anything newer stays). The hidden rows leave the state
  // before anything is shown, so the conversation never flashes back while the
  // delete is in flight; only a failed delete brings it back.
  async function commitClear() {
    const hidden = new Set(state.messages);
    version += 1;
    requests.forEach(controller => controller.abort());
    requests.clear();
    historyRequest = null;
    clearPending = false;
    state = { ...state, messages: [], streamingText: '', loading: false };
    if (sessionScope.signal.aborted || !sessionScope.userId) {
      emit();
      return;
    }
    const request = begin();
    update({ loading: true });
    try {
      await abortable(clearChatLogs(sourceId, request.options), request.options.signal);
      if (request.current()) historyLoaded = true;
    } catch {
      // The conversation comes back as it was, with a line saying why.
      if (request.current()) {
        update({ messages: [...hidden, ...state.messages.filter(message => !hidden.has(message)), {
          tempId: crypto.randomUUID(), role: 'assistant', local: true,
          message: '대화를 지우지 못했어요. 잠시 후 다시 지워 주세요.',
        }] });
      }
    } finally {
      if (request.current()) update({ loading: false });
      request.finish();
    }
  }

  /** Hides the conversation; returns false when there was nothing to clear. */
  function clear() {
    if (clearPending || sessionScope.signal.aborted || !sessionScope.userId) return false;
    if (!state.messages.length && !state.streamingText && !state.loading) return false;
    clearPending = true;
    // Signing out commits it first (flushDeferredCommits), while the login is still valid:
    // a conversation the learner deleted must not come back on the next login.
    commits.schedule(CLEAR, {
      commit: () => {
        clearing = commitClear().finally(() => { clearing = null; });
        return clearing;
      },
      undo: () => {
        clearPending = false;
        emit();
      },
    });
    emit();
    return true;
  }

  /** Brings a hidden conversation back; false once the clear has committed. */
  const undoClear = () => commits.undo(CLEAR);
  /** Stops (true) or resumes (false) the undo window while its line is being read. */
  const holdClear = on => commits.hold(CLEAR, on);

  /** Commit a pending clear now (the page is being hidden or closed). */
  const flush = () => commits.flush();

  const api = {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    loadHistory,
    send,
    clear,
    undoClear,
    holdClear,
    flush,
    cancel,
  };
  return api;
}

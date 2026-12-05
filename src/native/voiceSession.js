// Wake-ups carry no private data. Native offers a challenge only when the owner has
// opted in, and puts its short-lived credential in the app's device-only keychain.
export function createVoiceSessionReader({ plugin, captureScope, assertScope, fetchSession }) {
  let revision = 0;
  let active = null;
  let timer = null;

  async function read() {
    clearTimeout(timer);
    const version = ++revision;
    let scope;
    let request;
    try {
      scope = await captureScope();
      assertScope(scope);
      request = await plugin.getVoiceSessionRequest({ userId: scope.userId });
      assertScope(scope);
    } catch {
      if (version === revision) { active?.controller.abort(); active = null; }
      return;
    }
    if (version !== revision || (request?.id && active?.id === request.id && active.scope === scope)) return;
    active?.controller.abort();
    active = null;
    if (!request?.id) {
      if (Number.isFinite(request?.renewAfter)) timer = setTimeout(read, Math.max(1000, request.renewAfter - Date.now()));
      return;
    }

    const job = { id: request.id, scope, controller: new AbortController() };
    active = job;
    let reply;
    try {
      const response = await fetchSession('/api/gemini', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ task: 'widget-review-session' }),
        signal: typeof AbortSignal.any === 'function' ? job.controller.signal : undefined,
        sessionScope: scope,
      });
      if (response.ok) {
        const { token, ownerId, expiresAt } = await response.json();
        reply = ownerId === scope.userId && typeof token === 'string' && token.startsWith('odw1.') && Date.parse(expiresAt) > Date.now()
          ? { token, expiresAt } : { error: 'login' };
      } else {
        reply = { error: response.status === 401 || response.status === 403 ? 'login' : 'server' };
      }
    } catch {
      reply = { error: 'network' };
    }
    try {
      if (job.controller.signal.aborted || active !== job) return;
      assertScope(scope);
      await plugin.finishVoiceSession({ id: request.id, userId: scope.userId, ...reply });
      // Ask native for the renewal time only after successful issuance. Errors retry on the next foreground.
      if (reply.token && active === job) {
        active = null;
        void read();
      }
    } catch {
      // A signed-out session cannot finish the previous account's request. Native also bounds setup time.
    } finally {
      if (active === job) active = null;
    }
  }
  return read;
}

import { useState, useEffect, useCallback, useMemo, useSyncExternalStore } from 'react';
import { saveChatMessage, getChatLogs, clearChatLogs } from '../services/chat';
import { getSessionScopeSnapshot, subscribeSessionScope } from '../services/sessionScope';
import { createChatSession } from './chatSession';
import usePageHidden from './usePageHidden';

async function chatStream(...args) {
  const chat = await import('../services/ai/chat');
  return chat.chatStream(...args);
}

/**
 * Chat history and pending work belong to one source and one login session.
 * `sourceContext` may be a function, called on each send so the material
 * follows where the learner is; `citationStyle` is 'page' or 'timestamp'.
 */
export function useChat({ sourceId, sourceContext = '', topicTitle = '', citationStyle = null }) {
  const [showPanel, setShowPanel] = useState(false);
  const scope = useSyncExternalStore(subscribeSessionScope, getSessionScopeSnapshot, getSessionScopeSnapshot);
  const session = useMemo(() => createChatSession({
    sourceId, sessionScope: scope, chatStream, saveChatMessage, getChatLogs, clearChatLogs,
  }), [sourceId, scope]);
  const state = useSyncExternalStore(session.subscribe, session.getSnapshot, session.getSnapshot);

  useEffect(() => () => session.cancel(), [session]);
  // A clear waiting for its undo window is committed once the page is hidden or left.
  usePageHidden(useCallback(() => { void session.flush(); }, [session]));
  useEffect(() => {
    if (showPanel && sourceId && scope.userId) void session.loadHistory();
  }, [showPanel, sourceId, scope, session]);

  const handleSend = useCallback((text, options = {}) => session.send(text, {
    sourceContext, topicTitle, citationStyle, ...options,
  }), [session, sourceContext, topicTitle, citationStyle]);
  const refreshHistory = useCallback(() => session.loadHistory(true), [session]);

  return {
    ...state,
    showPanel,
    setShowPanel,
    handleSend,
    // Returns whether anything was hidden; undoClear brings it back until the delete commits.
    handleClear: session.clear,
    undoClear: session.undoClear,
    holdClear: session.holdClear,
    refreshHistory,
  };
}

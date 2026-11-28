import { supabase } from './supabase';
import { captureSessionScope, assertSessionScope, getSessionScopeSnapshot, userCache } from './sessionScope.js';
import { createReadingPositionStore } from './readingPositionStore.js';

export const readingPositions = createReadingPositionStore({
  client: supabase, captureScope: captureSessionScope, assertScope: assertSessionScope,
  currentUserId: () => getSessionScopeSnapshot().userId ?? null, cache: userCache,
});

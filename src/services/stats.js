import { supabase } from './supabase';
import { localDateString } from '../utils/dateUtils';
import { captureSessionScope, assertSessionScope } from './sessionScope.js';

// Practice records one daily review per server-confirmed schedule update.
// Statistics are best effort; an account change must never count against the next user.
export async function recordReviewStats(expectedUserId, correct) {
  const scope = await captureSessionScope();
  if (scope.userId !== expectedUserId) throw new DOMException('Account changed', 'AbortError');
  const date = localDateString();
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const { data, error } = await supabase.from('user_stats').select('id, cards_reviewed, cards_correct')
      .eq('user_id', scope.userId).eq('date', date).abortSignal(scope.signal).maybeSingle();
    assertSessionScope(scope);
    if (error) throw error;
    const counts = { cards_reviewed: (data?.cards_reviewed || 0) + 1, cards_correct: (data?.cards_correct || 0) + (correct ? 1 : 0) };
    if (!data) {
      const result = await supabase.from('user_stats').insert({ user_id: scope.userId, date, ...counts }).abortSignal(scope.signal);
      assertSessionScope(scope);
      if (!result.error) return;
      if (result.error.code !== '23505') throw result.error;
    } else {
      const result = await supabase.from('user_stats').update(counts).eq('id', data.id).eq('user_id', scope.userId)
        .eq('cards_reviewed', data.cards_reviewed || 0).select('id').abortSignal(scope.signal).maybeSingle();
      assertSessionScope(scope);
      if (result.error) throw result.error;
      if (result.data) return;
    }
  }
}

// Reviewed cards per local date in [from, to] ('YYYY-MM-DD'), for Home's gauges: one
// light read of two columns, scoped to the account that asked (an account change
// in the meantime must not paint one learner's days on another's Home).
export async function getPracticeDays(expectedUserId, from, to) {
  const scope = await captureSessionScope();
  if (scope.userId !== expectedUserId) throw new DOMException('Account changed', 'AbortError');
  const { data, error } = await supabase.from('user_stats').select('date, cards_reviewed')
    .eq('user_id', scope.userId).gte('date', from).lte('date', to).abortSignal(scope.signal);
  assertSessionScope(scope);
  if (error) throw error;
  return Object.fromEntries((data || []).map(row => [row.date, row.cards_reviewed || 0]));
}

// 사용자 통계 조회 — the user comes from the cached session (captureSessionScope),
// not a /auth/v1/user round trip that would queue behind the auth lock.
export async function getUserStats() {
  const { userId } = await captureSessionScope();

  // 총 소스 수
  const { count: sourceCount } = await supabase
    .from('sources')
    .select('*', { count: 'exact', head: true })
    .eq('user_id', userId);

  // 총 복습 카드 수 = review_items 개수.
  // annotations 전체를 세면 안 된다: 펜 스트로크(ai_analysis_json=null),
  // sentence_pattern, span 없는 degraded grammar 노트까지 포함돼 실제 플래시카드보다
  // 훨씬 부풀려진다(이들은 review_item으로 만들어지지 않음 — annotation.ts 참고).
  // review_items가 '진짜 카드'이며, 아래 Reviewed/Rate의 분모와도 일치해야
  // 화면에서 Reviewed/Cards와 Rate가 어긋나지 않는다.
  const { count: cardCount } = await supabase
    .from('review_items')
    .select('*', { count: 'exact', head: true })
    .eq('user_id', userId);

  // 복습한 카드 수
  // 기준을 last_reviewed IS NOT NULL로 사용: SM-2에서 오답 시 repetitions가 0으로
  // 리셋되므로 repetitions>0만 세면 '틀리기만 한 카드'가 누락된다. 한 번이라도
  // 복습한 카드를 세는 last_reviewed 기준이 더 일관적이다.
  const { count: reviewedCount } = await supabase
    .from('review_items')
    .select('*', { count: 'exact', head: true })
    .eq('user_id', userId)
    .not('last_reviewed', 'is', null);

  // 복습 달성률: 분모는 반드시 Cards(cardCount)와 동일해야 Reviewed/Cards와 일치한다.
  const reviewRate = cardCount > 0
    ? Math.round((reviewedCount / cardCount) * 100)
    : 0;

  return {
    sourceCount: sourceCount || 0,
    cardCount: cardCount || 0,
    reviewedCount: reviewedCount || 0,
    reviewRate,
  };
}

// 주간 학습 통계 조회
export async function getWeeklyStats() {
  const { userId } = await captureSessionScope();

  // 최근 7일
  const days = [];
  for (let i = 6; i >= 0; i--) {
    const date = new Date();
    date.setDate(date.getDate() - i);
    days.push(localDateString(date));
  }

  const { data, error } = await supabase
    .from('user_stats')
    .select('*')
    .eq('user_id', userId)
    .in('date', days)
    .order('date', { ascending: true });

  if (error) throw error;

  // 날짜별로 정리 (데이터 없으면 0)
  const weeklyData = days.map((date) => {
    const stat = data?.find((d) => d.date === date);
    return {
      date,
      day: new Date(date).toLocaleDateString('ko-KR', { weekday: 'short' }),
      cardsReviewed: stat?.cards_reviewed || 0,
      cardsCorrect: stat?.cards_correct || 0,
    };
  });

  return weeklyData;
}

// 오늘 학습 통계 업데이트
export async function updateTodayStats(field, increment = 1) {
  const { userId } = await captureSessionScope();
  const today = localDateString();

  // 오늘 데이터 조회
  const { data: existing } = await supabase
    .from('user_stats')
    .select('*')
    .eq('user_id', userId)
    .eq('date', today)
    .single();

  if (existing) {
    // 업데이트
    const { error } = await supabase
      .from('user_stats')
      .update({
        [field]: (existing[field] || 0) + increment,
      })
      .eq('id', existing.id);

    if (error) throw error;
  } else {
    // 새로 생성
    const { error } = await supabase
      .from('user_stats')
      .insert({
        user_id: userId,
        date: today,
        [field]: increment,
      });

    if (error) throw error;
  }
}

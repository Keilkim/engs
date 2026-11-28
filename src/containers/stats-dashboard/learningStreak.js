/**
 * Today's reviews and the run of days with any review, from the week getWeeklyStats reads
 * (oldest first, today last). A day not reviewed yet today does not break the run: it is
 * counted up to yesterday. `atLeast` says the run reaches the first day read, so it may be longer.
 *
 * @param {{ cardsReviewed?: number }[]} days
 * @returns {{ today: number, streak: number, atLeast: boolean }}
 */
export function learningStreak(days) {
  const counts = (days || []).map(day => Number(day?.cardsReviewed) || 0);
  const today = counts.at(-1) || 0;
  let end = counts.length - 1;
  if (today === 0) end -= 1;
  let streak = 0;
  while (end - streak >= 0 && counts[end - streak] > 0) streak += 1;
  return { today, streak, atLeast: streak > 0 && streak === end + 1 };
}

/** The pieces of the stats line: "복습 카드 128", "오늘 12개 복습", "3일 연속". */
export function statsPieces({ cards = null, week = null } = {}) {
  const pieces = [];
  if (Number.isInteger(cards)) pieces.push(`복습 카드 ${cards}`);
  if (week) {
    const { today, streak, atLeast } = learningStreak(week);
    pieces.push(today > 0 ? `오늘 ${today}개 복습` : '오늘은 아직 복습 전');
    if (streak > 1) pieces.push(`${streak}일${atLeast ? ' 이상' : ''} 연속`);
  }
  return pieces;
}

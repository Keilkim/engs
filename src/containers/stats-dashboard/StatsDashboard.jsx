import { useState, useEffect } from 'react';
import { getUserStats, getWeeklyStats } from '../../services/stats';
import { useTranslation } from '../../i18n';
import BuddyLoader from '../../components/BuddyLoader';

export default function StatsDashboard() {
  const { ko } = useTranslation();
  const [stats, setStats] = useState(null);
  const [weeklyStats, setWeeklyStats] = useState([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      // 두 요청을 독립적으로 처리한다. Promise.all로 묶으면 주간 통계(user_stats)
      // 읽기가 한 번 실패하는 것만으로 Sources/Cards/Reviewed/Rate 카드까지 전부
      // 0으로 사라진다(catch가 setStats 자체를 건너뜀). allSettled로 각각 반영.
      const [statsRes, weeklyRes] = await Promise.allSettled([
        getUserStats(),
        getWeeklyStats(),
      ]);
      if (cancelled) return;
      if (statsRes.status === 'fulfilled') setStats(statsRes.value);
      if (weeklyRes.status === 'fulfilled') setWeeklyStats(weeklyRes.value);
      setLoading(false);
    })();
    return () => { cancelled = true; };
  }, []);

  if (loading) {
    return (
      <div className="stats-dashboard">
        <BuddyLoader compact label="학습 기록을 모으고 있어요" />
      </div>
    );
  }

  const maxCards = Math.max(...weeklyStats.map((d) => d.cardsReviewed), 1);

  return (
    <div className="stats-dashboard">
      <div className="stats-grid" role="group" aria-label="학습 기록">
        <div className="stat-card">
          <div className="stat-info">
            <span className="stat-value">{stats?.sourceCount || 0}</span>
            <span className="stat-label">자료</span>
          </div>
        </div>

        <div className="stat-card">
          <div className="stat-info">
            <span className="stat-value">{stats?.cardCount || 0}</span>
            <span className="stat-label">복습 카드</span>
          </div>
        </div>

        <div className="stat-card">
          <div className="stat-info">
            <span className="stat-value">{stats?.reviewedCount || 0}</span>
            <span className="stat-label">복습한 카드</span>
          </div>
        </div>

        <div className="stat-card">
          <div className="stat-info">
            <span className="stat-value">{stats?.reviewRate || 0}</span>
            <span className="stat-label">복습 달성률 (%)</span>
          </div>
        </div>
      </div>

      <div className="weekly-chart">
        <h3>{ko('stats.weeklyReview')}</h3>
        <div
          className="chart-bars"
          role="img"
          aria-label={weeklyStats.map((day) => `${day.day} ${day.cardsReviewed}개`).join(', ')}
        >
          {weeklyStats.map((day) => (
            <div key={day.date} className="chart-bar-container">
              <div
                className="chart-bar"
                style={{
                  height: `${(day.cardsReviewed / maxCards) * 100}%`,
                }}
              >
                <span className="bar-value" aria-hidden="true">
                  {day.cardsReviewed > 0 ? day.cardsReviewed : ''}
                </span>
              </div>
              <span className="bar-label" aria-hidden="true">{day.day}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

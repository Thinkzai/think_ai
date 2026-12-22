import React, { useEffect, useState } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import { useNavigate } from 'react-router-dom';
import KPICard from '../../components/admin/KPICard';
import {
  getActiveLearners,
  getEnrollmentTrend,
  getPendingApprovals,
  getRecentActivity,
  getRevenueMtd,
} from '../../api/dashboardApi';

const inr = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 });

/** Loads the 5 J4 dashboard metrics; each one fails independently. */
function useDashboardMetrics() {
  const [state, setState] = useState({ loading: true });

  useEffect(() => {
    let alive = true;
    Promise.allSettled([
      getRevenueMtd(),
      getActiveLearners({ days: 30 }),
      getPendingApprovals(),
      getEnrollmentTrend({ days: 14 }),
      getRecentActivity({ limit: 8 }),
    ]).then((results) => {
      if (!alive) return;
      const [revenue, learners, pending, trend, activity] = results.map((r) =>
        r.status === 'fulfilled' ? r.value?.data?.data ?? null : null
      );
      setState({ loading: false, revenue, learners, pending, trend, activity });
    });
    return () => {
      alive = false;
    };
  }, []);

  return state;
}

/** Builds a KPI card for one metric, with loading and unavailable states. */
function metricKpi(label, metrics, data, toCard) {
  if (metrics.loading) return { label, value: '...', change: 'Loading metrics...', positive: true };
  if (!data) return { label, value: '\u2014', change: 'Could not load', positive: false };
  return { label, ...toCard(data) };
}

function timeAgo(iso) {
  const seconds = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (seconds < 60) return 'just now';
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  return `${Math.floor(seconds / 86400)}d ago`;
}
import {
  fetchCourses,
  selectCourses,
  selectCoursesLoading,
  selectCoursesPagination
} from '../../features/courses/courseSlice';

export default function AdminDashboardHome() {
  const dispatch = useDispatch();
  const navigate = useNavigate();
  const courses = useSelector(selectCourses) ?? [];
  const coursesLoading = useSelector(selectCoursesLoading);
  const pagination = useSelector(selectCoursesPagination);
  const metrics = useDashboardMetrics();

  const totalCourses = pagination?.total ? pagination.total : courses.length;

  useEffect(() => {
    dispatch(fetchCourses({ page: 1, limit: 1000 }));
  }, [dispatch]);

  const addedThisMonth = courses.filter((c) => {
    if (!c.createdAt) return false;
    const created = new Date(c.createdAt);
    const now = new Date();
    return created.getMonth() === now.getMonth() && created.getFullYear() === now.getFullYear();
  }).length;

  const kpis = [
    {
      label: 'Total Courses',
      value: coursesLoading ? '...' : String(totalCourses),
      change: coursesLoading ? 'Loading metrics...' : `${addedThisMonth} added this month`,
      positive: true,
    },
    metricKpi('Revenue (MTD)', metrics, metrics.revenue, (r) => ({
      value: inr.format(r.amount),
      change:
        r.changePercent == null
          ? `${r.payments} payment${r.payments === 1 ? '' : 's'} this month`
          : `${r.changePercent >= 0 ? '+' : ''}${r.changePercent}% vs last month`,
      positive: r.changePercent == null || r.changePercent >= 0,
    })),
    metricKpi('Active Learners', metrics, metrics.learners, (l) => ({
      value: String(l.count),
      change: `of ${l.totalLearners} learners, last ${l.windowDays} days`,
      positive: true,
    })),
    metricKpi('Pending Approvals', metrics, metrics.pending, (p) => ({
      value: String(p.count),
      change: `${p.enrollments} enrollment${p.enrollments === 1 ? '' : 's'}, ${p.submissions} to grade`,
      positive: p.count === 0,
    })),
  ];

  const trendPoints = metrics.trend?.points ?? [];
  const trendMax = Math.max(1, ...trendPoints.map((p) => p.count));
  const activity = metrics.activity ?? [];

  return (
    // Added pt-20 or pt-24 here to push the component down below the fixed header
    <div className="relative flex flex-col pt-20 px-4 sm:px-6 lg:px-8 text-gray-900 dark:text-gray-100 transition-colors duration-200">
      {/* Background Glow */}
      <div className="absolute -top-24 -left-24 w-96 h-96 bg-purple-600/10 rounded-full blur-[120px] pointer-events-none"></div>

      {/* Header Section */}
      <div className="relative z-10 shrink-0 flex items-start justify-between gap-4 pt-2 pb-4 bg-transparent">
        <div>
          <h1 className="text-2xl sm:text-3xl font-bold bg-clip-text text-transparent bg-gradient-to-r from-purple-700 to-fuchsia-600 dark:from-purple-200 dark:to-fuchsia-400 tracking-wide">
            Dashboard
          </h1>
          <p className="text-sm text-gray-600 dark:text-purple-300/60 mt-1 font-medium tracking-wider">
            Platform overview and key metrics.
          </p>
        </div>

        <button
          onClick={() => navigate('/learner')}
          className="shrink-0 rounded-lg border border-purple-500/30 bg-white dark:bg-black/20 px-3 py-2 font-mono text-xs
                     text-purple-700 dark:text-purple-300/70 shadow-sm transition-colors hover:border-purple-500 hover:text-purple-900 dark:hover:text-purple-100"
        >
          Preview Learner Portal →
        </button>
      </div>

      {/* Main Content Area */}
      <div className="pb-6 space-y-4 sm:space-y-6">
        {/* KPI Section with Loading Skeletons */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 sm:gap-6 relative z-10">
          {coursesLoading ? (
            Array.from({ length: 4 }).map((_, index) => (
              <div key={index} className="h-28 rounded-2xl bg-white dark:bg-[#2b2b2b]/40 border border-gray-200 dark:border-[#3f3f3f] animate-pulse p-5 flex flex-col justify-between shadow-sm">
                <div className="h-4 bg-purple-500/20 rounded w-1/2"></div>
                <div className="h-6 bg-purple-500/20 rounded w-1/4"></div>
              </div>
            ))
          ) : (
            kpis.map((kpi) => (
              <div key={kpi.label} className="transform hover:-translate-y-1 transition-transform duration-300">
                <KPICard {...kpi} />
              </div>
            ))
          )}
        </div>

        {/* Charts / Activity Section */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 sm:gap-6 relative z-10 pb-6">
          <div className="lg:col-span-2 flex flex-col bg-white dark:bg-gradient-to-b dark:from-[#2b2b2b]/60 dark:to-[#212121]/80 backdrop-blur-2xl rounded-2xl p-5 md:p-6 border border-gray-200 dark:border-[#3f3f3f] shadow-lg dark:shadow-[0_8px_32px_rgba(0,0,0,0.5)] min-h-[220px]">
            <div className="flex justify-between items-center mb-4 shrink-0">
              <h2 className="text-base sm:text-lg font-semibold text-gray-900 dark:text-purple-100">Enrollment Trend</h2>
              <span className="px-2.5 py-1 rounded-md text-[10px] font-bold tracking-widest uppercase bg-purple-500/10 text-purple-600 dark:text-purple-400 border border-purple-500/20">
                {metrics.trend ? `${metrics.trend.total} in ${metrics.trend.days} days` : 'Last 14 days'}
              </span>
            </div>
            {metrics.loading ? (
              <div className="flex-1 min-h-[140px] rounded-xl bg-gray-100 dark:bg-black/20 animate-pulse" />
            ) : !metrics.trend ? (
              <div className="flex-1 flex items-center justify-center text-sm text-gray-500 dark:text-purple-300/50 min-h-[140px]">
                Could not load the enrollment trend.
              </div>
            ) : (
              <div className="flex-1 flex flex-col min-h-[140px]" data-testid="enrollment-trend">
                <div className="flex-1 flex items-end gap-1 sm:gap-1.5">
                  {trendPoints.map((p) => (
                    <div key={p.date} className="flex-1 flex flex-col items-center justify-end h-full" title={`${p.date}: ${p.count}`}>
                      <span className="text-[10px] text-gray-500 dark:text-purple-300/60 mb-1">{p.count || ''}</span>
                      <div
                        className="w-full rounded-t bg-purple-500/70 dark:bg-purple-400/70"
                        style={{ height: `${Math.max(2, (p.count / trendMax) * 100)}%` }}
                      />
                    </div>
                  ))}
                </div>
                <div className="flex justify-between mt-2 text-[10px] text-gray-500 dark:text-purple-300/50">
                  <span>{trendPoints[0]?.date}</span>
                  <span>{trendPoints[trendPoints.length - 1]?.date}</span>
                </div>
              </div>
            )}
          </div>

          <div className="flex flex-col bg-white dark:bg-gradient-to-b dark:from-[#2b2b2b]/60 dark:to-[#212121]/80 backdrop-blur-2xl rounded-2xl p-5 md:p-6 border border-gray-200 dark:border-[#3f3f3f] shadow-lg dark:shadow-[0_8px_32px_rgba(0,0,0,0.5)] min-h-[220px]">
            <div className="flex justify-between items-center mb-4 shrink-0">
              <h2 className="text-base sm:text-lg font-semibold text-gray-900 dark:text-purple-100">Recent Activity</h2>
            </div>
            {metrics.loading ? (
              <div className="flex-1 min-h-[140px] rounded-xl bg-gray-100 dark:bg-black/20 animate-pulse" />
            ) : !metrics.activity ? (
              <div className="flex-1 flex items-center justify-center text-sm text-gray-500 dark:text-purple-300/50 min-h-[140px]">
                Could not load recent activity.
              </div>
            ) : activity.length === 0 ? (
              <div className="flex-1 flex items-center justify-center text-sm text-gray-500 dark:text-purple-300/50 min-h-[140px]">
                No activity yet.
              </div>
            ) : (
              <ul className="flex-1 space-y-3" data-testid="recent-activity">
                {activity.map((item) => (
                  <li key={item.id} className="flex items-start justify-between gap-3 text-sm">
                    <span className="text-gray-800 dark:text-purple-100/90">{item.message}</span>
                    <span className="shrink-0 text-xs text-gray-500 dark:text-purple-300/50">{timeAgo(item.at)}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
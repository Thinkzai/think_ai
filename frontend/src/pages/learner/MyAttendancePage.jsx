import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { getUserAttendance } from "../../api/attendanceApi";
import { StatusBadge } from "../../components/attendance/AttendanceViews";
import { fmtDateTime, errorText } from "../../components/attendance/attendanceFormat";

// J18: a learner's own attendance - today's classes, and % per course.
export default function MyAttendancePage() {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");

  useEffect(() => {
    getUserAttendance("me")
      .then((res) => setData(res.data.data))
      .catch((err) => setError(errorText(err, "Could not load your attendance.")));
  }, []);

  if (error) return <p className="p-6 text-sm text-rose-500">{error}</p>;
  if (!data) return <p className="p-6 text-xs text-slate-400 flex items-center gap-2"><Loader2 size={14} className="animate-spin" /> Loading your attendance…</p>;

  const withClasses = data.courses.filter((c) => c.classes.length > 0);

  return (
    <div className="max-w-5xl mx-auto p-6 space-y-8">
      <div>
        <h1 className="text-2xl font-bold text-slate-900 dark:text-white">My attendance</h1>
        <p className="text-xs text-slate-400 mt-1">Recorded automatically when you join a live class. Join within 1 minute of the start to be marked Present.</p>
      </div>

      <section className="space-y-3">
        <h2 className="text-sm font-bold text-slate-900 dark:text-white">Today</h2>
        {data.today.length === 0 ? (
          <p className="text-xs text-slate-400">No live classes today.</p>
        ) : (
          <div className="grid gap-3 md:grid-cols-2">
            {data.today.map((c) => (
              <div key={c.sessionId} className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
                <div>
                  <p className="text-sm font-bold text-slate-900 dark:text-white">{c.title}</p>
                  <p className="text-[11px] text-slate-500">{c.course?.title} · {fmtDateTime(c.startedAt)}</p>
                </div>
                <StatusBadge {...c} />
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="space-y-4">
        <h2 className="text-sm font-bold text-slate-900 dark:text-white">By course</h2>
        {withClasses.length === 0 && <p className="text-xs text-slate-400">Your courses have not held any live classes yet.</p>}
        {withClasses.map((c) => {
          const pct = c.attendancePercentage;
          const ok = pct === null || pct >= c.requiredPercentage;
          return (
            <div key={c.enrollmentId} className="rounded-3xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-md overflow-hidden">
              <div className="p-5 flex flex-col md:flex-row md:items-center justify-between gap-3">
                <div>
                  <p className="text-base font-bold text-slate-900 dark:text-white">{c.course?.title}</p>
                  <p className="text-[11px] text-slate-500">{c.batch?.name} · {c.classesHeld === 0 ? "No finished classes yet" : `${c.attended} of ${c.classesHeld} classes attended${c.late ? ` (${c.late} late)` : ""}`}</p>
                </div>
                <div className="text-right">
                  <p className={`text-2xl font-bold ${ok ? "text-emerald-600 dark:text-emerald-400" : "text-rose-600 dark:text-rose-400"}`}>{pct === null ? "-" : `${pct}%`}</p>
                  <p className="text-[10px] text-slate-400">{c.requiredPercentage}% needed for the certificate</p>
                </div>
              </div>
              <div className="h-1.5 bg-slate-100 dark:bg-slate-800">
                <div className={`h-full ${ok ? "bg-emerald-500" : "bg-rose-500"}`} style={{ width: `${pct ?? 0}%` }} />
              </div>
              <ul className="divide-y divide-slate-200 dark:divide-slate-800">
                {c.classes.map((cls) => (
                  <li key={cls.sessionId} className="px-5 py-3 flex items-center justify-between gap-3 text-xs">
                    <div>
                      <p className="font-bold text-slate-800 dark:text-slate-200">{cls.title}</p>
                      <p className="text-[11px] text-slate-400">{fmtDateTime(cls.startedAt)}{cls.classStatus === "live" ? " · live now" : ""}</p>
                    </div>
                    <StatusBadge {...cls} />
                  </li>
                ))}
              </ul>
            </div>
          );
        })}
      </section>
    </div>
  );
}

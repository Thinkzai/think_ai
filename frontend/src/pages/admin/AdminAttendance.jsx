import { useCallback, useEffect, useState } from "react";
import { toast } from "react-toastify";
import { getAttendanceSummary } from "../../api/attendanceApi";
import { AttendanceClasses, StatCard } from "../../components/attendance/AttendanceViews";
import { errorText } from "../../components/attendance/attendanceFormat";

// J18: admin view of every class - totals, per batch, learners below the minimum.
export default function AdminAttendance() {
  const [summary, setSummary] = useState(null);
  const [tab, setTab] = useState("overview");

  const load = useCallback(() => getAttendanceSummary()
    .then((res) => setSummary(res.data.data))
    .catch((err) => toast.error(errorText(err, "Could not load the attendance summary."))), []);

  useEffect(() => {
    load();
  }, [load]);

  const pct = (v) => (v === null || v === undefined ? "-" : `${v}%`);
  const tabClass = (name) =>
    `px-4 py-2 rounded-xl text-xs font-bold cursor-pointer ${tab === name ? "bg-slate-800 text-white" : "text-slate-500 hover:text-slate-800 dark:hover:text-white"}`;

  return (
    <div className="max-w-7xl mx-auto p-6 space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 pb-4 border-b border-slate-200 dark:border-slate-800">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">Attendance</h1>
          <p className="text-xs text-slate-400 mt-1">All live classes. Certificates need {summary?.requiredPercentage ?? 75}% attendance in courses that hold live classes.</p>
        </div>
        <div className="flex gap-1">
          <button type="button" className={tabClass("overview")} onClick={() => { setTab("overview"); load(); }}>Overview</button>
          <button type="button" className={tabClass("classes")} onClick={() => setTab("classes")}>Classes</button>
        </div>
      </div>

      {tab === "classes" ? (
        <AttendanceClasses />
      ) : !summary ? (
        <p className="text-xs text-slate-400">Loading…</p>
      ) : (
        <div className="space-y-6">
          <div className="grid grid-cols-2 md:grid-cols-6 gap-3">
            <StatCard label="Classes held" value={summary.totals.classesHeld} />
            <StatCard label="Present" value={summary.totals.present} tone="emerald" />
            <StatCard label="Late" value={summary.totals.late} tone="amber" />
            <StatCard label="Absent" value={summary.totals.absent} tone="rose" />
            <StatCard label="Excused" value={summary.totals.excused} tone="sky" />
            <StatCard label="Attendance" value={pct(summary.totals.attendancePercentage)} />
          </div>

          <section className="rounded-3xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-md overflow-x-auto">
            <h2 className="px-5 pt-5 text-sm font-bold text-slate-900 dark:text-white">By course and batch</h2>
            <table className="w-full text-left text-xs mt-3">
              <thead>
                <tr className="bg-slate-50 dark:bg-slate-950 text-slate-500 uppercase font-mono border-y border-slate-200 dark:border-slate-800">
                  <th className="p-4">Course</th><th className="p-4">Batch</th><th className="p-4">Classes</th>
                  <th className="p-4">Present</th><th className="p-4">Late</th><th className="p-4">Absent</th><th className="p-4">Attendance</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800 text-slate-700 dark:text-slate-300">
                {summary.batches.length === 0 && <tr><td colSpan={7} className="p-6 text-center text-slate-400">No finished classes yet.</td></tr>}
                {summary.batches.map((b) => (
                  <tr key={b.batch.id}>
                    <td className="p-4 font-bold text-slate-900 dark:text-white">{b.course?.title}</td>
                    <td className="p-4">{b.batch.name}</td>
                    <td className="p-4">{b.classesHeld}</td>
                    <td className="p-4 text-emerald-600">{b.present}</td>
                    <td className="p-4 text-amber-600">{b.late}</td>
                    <td className="p-4 text-rose-600">{b.absent}</td>
                    <td className="p-4 font-bold">{pct(b.attendancePercentage)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>

          <section className="rounded-3xl border border-rose-300/40 bg-white dark:bg-slate-900 shadow-md overflow-x-auto">
            <h2 className="px-5 pt-5 text-sm font-bold text-rose-600 dark:text-rose-400">Below {summary.requiredPercentage}% (not eligible for a certificate yet)</h2>
            <table className="w-full text-left text-xs mt-3">
              <thead>
                <tr className="bg-slate-50 dark:bg-slate-950 text-slate-500 uppercase font-mono border-y border-slate-200 dark:border-slate-800">
                  <th className="p-4">Student</th><th className="p-4">Course</th><th className="p-4">Attended</th><th className="p-4">Attendance</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800 text-slate-700 dark:text-slate-300">
                {summary.belowRequired.length === 0 && <tr><td colSpan={4} className="p-6 text-center text-slate-400">Everyone is at or above {summary.requiredPercentage}%.</td></tr>}
                {summary.belowRequired.map((l) => (
                  <tr key={l.enrollmentId}>
                    <td className="p-4"><p className="font-bold text-slate-900 dark:text-white">{l.studentName}</p><p className="text-[11px] text-slate-400">{l.studentEmail}</p></td>
                    <td className="p-4">{l.course?.title} · {l.batch?.name}</td>
                    <td className="p-4">{l.attended} of {l.counted}</td>
                    <td className="p-4 font-bold text-rose-600">{pct(l.attendancePercentage)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        </div>
      )}
    </div>
  );
}

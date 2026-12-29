// J18: shared attendance views for the instructor and admin portals.
// Attendance is taken automatically from live classes; staff only correct it.
import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "react-toastify";
import { Download, Loader2, Pencil, RefreshCw, Radio, Link2, X } from "lucide-react";

import {
  getAttendanceSessions,
  getSessionAttendance,
  linkSessionBatch,
  correctAttendance,
  downloadAttendanceCsv,
} from "../../api/attendanceApi";
import { getBatches } from "../../api/batchApi";
import { ATTENDANCE_STATUSES } from "../../constants/attendance";
import { errorText, fmtTime, fmtDateTime } from "./attendanceFormat";

const BADGE = {
  PRESENT: "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/30",
  TARDY: "bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/30",
  ABSENT: "bg-rose-500/10 text-rose-600 dark:text-rose-400 border-rose-500/30",
  EXCUSED: "bg-sky-500/10 text-sky-600 dark:text-sky-400 border-sky-500/30",
  NOT_JOINED: "bg-slate-500/10 text-slate-500 dark:text-slate-400 border-slate-500/30",
};

/** Present / Late (joined 10:07, 7 min late) / Absent badge. */
export function StatusBadge({ status, label, joinedAt, lateMinutes }) {
  return (
    <span className="inline-flex flex-col items-start gap-0.5">
      <span className={`px-2.5 py-1 rounded-full border text-[10px] font-bold uppercase tracking-wider ${BADGE[status] || BADGE.NOT_JOINED}`}>
        {label || status}
      </span>
      {status === "TARDY" && (
        <span className="text-[10px] text-amber-600 dark:text-amber-400">
          {joinedAt ? `Joined ${fmtTime(joinedAt)} · ` : ""}{lateMinutes ?? "?"} min late
        </span>
      )}
      {status === "PRESENT" && joinedAt && (
        <span className="text-[10px] text-slate-400">Joined {fmtTime(joinedAt)}</span>
      )}
    </span>
  );
}

export function StatCard({ label, value, tone = "slate" }) {
  const tones = {
    slate: "text-slate-900 dark:text-white",
    emerald: "text-emerald-600 dark:text-emerald-400",
    amber: "text-amber-600 dark:text-amber-400",
    rose: "text-rose-600 dark:text-rose-400",
    sky: "text-sky-600 dark:text-sky-400",
  };
  return (
    <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm">
      <p className="text-[10px] font-mono uppercase tracking-widest text-slate-400">{label}</p>
      <p className={`text-2xl font-bold mt-1 ${tones[tone]}`}>{value ?? "-"}</p>
    </div>
  );
}

function CorrectDialog({ sessionId, student, onClose, onSaved }) {
  const [status, setStatus] = useState(student.status === "NOT_JOINED" ? "PRESENT" : student.status);
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);

  const save = async (event) => {
    event.preventDefault();
    setSaving(true);
    try {
      await correctAttendance({ sessionId, enrollmentId: student.enrollmentId, status, reason });
      toast.success(`Attendance for ${student.studentName} corrected.`);
      onSaved();
      onClose();
    } catch (err) {
      toast.error(errorText(err, "Could not correct attendance."));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4" role="dialog" aria-modal="true">
      <form onSubmit={save} className="w-full max-w-md rounded-3xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-6 space-y-4 shadow-2xl">
        <div className="flex items-start justify-between">
          <div>
            <h3 className="text-lg font-bold text-slate-900 dark:text-white">Correct attendance</h3>
            <p className="text-xs text-slate-500">{student.studentName} · now {student.label}</p>
          </div>
          <button type="button" onClick={onClose} className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer" aria-label="Close"><X size={18} /></button>
        </div>
        <label className="block text-xs font-bold text-slate-600 dark:text-slate-300">
          New status
          <select value={status} onChange={(e) => setStatus(e.target.value)}
            className="mt-1 w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-white">
            {ATTENDANCE_STATUSES.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
          </select>
        </label>
        <label className="block text-xs font-bold text-slate-600 dark:text-slate-300">
          Reason (saved in the audit log)
          <textarea value={reason} onChange={(e) => setReason(e.target.value)} required minLength={3} maxLength={500} rows={3}
            placeholder="e.g. Joined from a classmate's laptop"
            className="mt-1 w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-white" />
        </label>
        <p className="text-[11px] text-slate-400">Only fix real mistakes. Attendance is taken automatically when learners join the class.</p>
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="px-4 py-2 rounded-xl text-xs font-bold text-slate-600 dark:text-slate-300 cursor-pointer">Cancel</button>
          <button type="submit" disabled={saving || reason.trim().length < 3}
            className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold disabled:opacity-50 cursor-pointer flex items-center gap-1.5">
            {saving && <Loader2 size={14} className="animate-spin" />} Save correction
          </button>
        </div>
      </form>
    </div>
  );
}

function LinkBatch({ sessionId, onLinked }) {
  const [batches, setBatches] = useState([]);
  const [batchId, setBatchId] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    getBatches().then((res) => setBatches(res.data?.data || [])).catch(() => setBatches([]));
  }, []);

  const link = async () => {
    setSaving(true);
    try {
      await linkSessionBatch(sessionId, batchId);
      toast.success("Class linked. Attendance is now tracked automatically.");
      onLinked();
    } catch (err) {
      toast.error(errorText(err, "Could not link the class."));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="p-5 rounded-2xl border border-amber-300/50 bg-amber-50 dark:bg-amber-500/5 space-y-3">
      <p className="text-sm font-bold text-amber-700 dark:text-amber-300">This class is not linked to a batch yet</p>
      <p className="text-xs text-amber-700/80 dark:text-amber-300/80">Choose the batch this class is for. Everyone in it is then tracked automatically: on time = Present, after 1 minute = Late, never joined = Absent.</p>
      <div className="flex flex-wrap gap-2">
        <select value={batchId} onChange={(e) => setBatchId(e.target.value)}
          className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-white min-w-[16rem]">
          <option value="">Select a batch…</option>
          {batches.map((b) => (
            <option key={b.id} value={b.id}>{b.name}{b.course?.title ? ` — ${b.course.title}` : ""}</option>
          ))}
        </select>
        <button type="button" onClick={link} disabled={!batchId || saving}
          className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-white text-xs font-bold disabled:opacity-50 cursor-pointer flex items-center gap-1.5">
          <Link2 size={14} /> Link batch
        </button>
      </div>
    </div>
  );
}

/** One class: totals, every learner's status, corrections and CSV. Refreshes every 10s while live. */
export function ClassRoster({ sessionId, onChanged }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState(null);

  const load = useCallback(() => getSessionAttendance(sessionId)
    .then((res) => setData(res.data.data))
    .catch((err) => toast.error(errorText(err, "Could not load attendance.")))
    .finally(() => setLoading(false)), [sessionId]);

  useEffect(() => {
    load();
  }, [load]);

  const live = data?.session?.status === "live";
  useEffect(() => {
    if (!live) return undefined;
    const timer = setInterval(load, 10000);
    return () => clearInterval(timer);
  }, [live, load]);

  const refresh = () => {
    load();
    onChanged?.();
  };

  if (loading) return <p className="p-6 text-xs text-slate-400 flex items-center gap-2"><Loader2 size={14} className="animate-spin" /> Loading attendance…</p>;
  if (!data) return null;
  const { session, tracked, students, totals } = data;

  return (
    <div className="space-y-5">
      <div className="flex flex-col md:flex-row md:items-start justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold text-slate-900 dark:text-white flex items-center gap-2">
            {session.title}
            {live && <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-rose-500/10 text-rose-500 text-[10px] font-bold uppercase"><Radio size={12} /> Live</span>}
          </h2>
          <p className="text-xs text-slate-500 mt-1">
            {session.course?.title ? `${session.course.title} · ` : ""}{session.batch?.name || "No batch"} · Started {fmtDateTime(session.startedAt)}
            {session.status === "ended" && " · Ended"}
          </p>
        </div>
        <div className="flex gap-2">
          <button type="button" onClick={refresh} className="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold text-slate-600 dark:text-slate-300 cursor-pointer flex items-center gap-1.5">
            <RefreshCw size={14} /> Refresh
          </button>
          {tracked && (
            <button type="button" onClick={() => downloadAttendanceCsv(session.id).catch((err) => toast.error(errorText(err, "Could not download the CSV.")))}
              className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-white text-xs font-bold cursor-pointer flex items-center gap-1.5">
              <Download size={14} /> Download CSV
            </button>
          )}
        </div>
      </div>

      {!tracked ? (
        <LinkBatch sessionId={session.id} onLinked={refresh} />
      ) : (
        <>
          <div className="grid grid-cols-2 md:grid-cols-6 gap-3">
            <StatCard label="Students" value={totals.students} />
            <StatCard label="Present" value={totals.present} tone="emerald" />
            <StatCard label="Late" value={totals.late} tone="amber" />
            <StatCard label={live ? "Not joined yet" : "Absent"} value={live ? totals.notJoined : totals.absent} tone="rose" />
            <StatCard label="Excused" value={totals.excused} tone="sky" />
            <StatCard label="Attendance" value={totals.attendancePercentage === null ? "-" : `${totals.attendancePercentage}%`} />
          </div>
          {live && <p className="text-[11px] text-slate-400">The class is live. This list updates by itself every 10 seconds. Learners who have not joined become Absent when the class ends.</p>}

          <div className="rounded-3xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-md overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="bg-slate-50 dark:bg-slate-950 text-slate-500 uppercase font-mono border-b border-slate-200 dark:border-slate-800">
                  <th className="p-4">Student</th>
                  <th className="p-4">Status</th>
                  <th className="p-4">Recorded</th>
                  <th className="p-4 text-right">Fix a mistake</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800 text-slate-700 dark:text-slate-300">
                {students.length === 0 && (
                  <tr><td colSpan={4} className="p-6 text-center text-slate-400">No learners with course access in this batch.</td></tr>
                )}
                {students.map((s) => (
                  <tr key={s.enrollmentId}>
                    <td className="p-4">
                      <p className="font-bold text-slate-900 dark:text-white">{s.studentName}</p>
                      <p className="text-[11px] text-slate-400">{s.studentEmail}</p>
                    </td>
                    <td className="p-4"><StatusBadge {...s} /></td>
                    <td className="p-4 text-[11px] text-slate-500">
                      {s.source === "CORRECTED" ? <span title={s.note || ""}>Corrected: {s.note}</span> : s.source === "AUTO" ? "Automatic" : s.source ? "Register" : "—"}
                    </td>
                    <td className="p-4 text-right">
                      {session.status !== "scheduled" && (
                        <button type="button" onClick={() => setEditing(s)}
                          className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-[11px] font-bold cursor-pointer inline-flex items-center gap-1">
                          <Pencil size={12} /> Correct
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      {editing && <CorrectDialog sessionId={session.id} student={editing} onClose={() => setEditing(null)} onSaved={refresh} />}
    </div>
  );
}

/** Class list (left) + selected class roster (right). Live classes first. */
export function AttendanceClasses() {
  const [sessions, setSessions] = useState([]);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState(null);
  const [status, setStatus] = useState("");

  const load = useCallback(() => getAttendanceSessions(status ? { status } : {})
    .then((res) => setSessions(res.data.data || []))
    .catch((err) => toast.error(errorText(err, "Could not load classes.")))
    .finally(() => setLoading(false)), [status]);

  useEffect(() => {
    load();
  }, [load]);

  const ordered = useMemo(() => {
    const rank = { live: 0, ended: 1, scheduled: 2 };
    return [...sessions].sort((a, b) => (rank[a.status] ?? 3) - (rank[b.status] ?? 3));
  }, [sessions]);

  // Until a class is picked, show the first one (a live class if there is one).
  const current = ordered.some((s) => s.id === selected) ? selected : ordered[0]?.id ?? null;

  return (
    <div className="grid grid-cols-1 lg:grid-cols-[20rem_1fr] gap-6">
      <aside className="space-y-3">
        <select value={status} onChange={(e) => setStatus(e.target.value)}
          className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs text-slate-900 dark:text-white">
          <option value="">All classes</option>
          <option value="live">Live now</option>
          <option value="ended">Finished</option>
          <option value="scheduled">Scheduled</option>
        </select>
        {loading && <p className="text-xs text-slate-400">Loading classes…</p>}
        {!loading && ordered.length === 0 && <p className="text-xs text-slate-400">No live classes yet.</p>}
        <ul className="space-y-2 max-h-[70vh] overflow-y-auto pr-1">
          {ordered.map((s) => {
            const present = s.counts.present + s.counts.late;
            const total = present + s.counts.absent;
            return (
              <li key={s.id}>
                <button type="button" onClick={() => setSelected(s.id)}
                  className={`w-full text-left p-3 rounded-2xl border transition cursor-pointer ${current === s.id ? "border-emerald-500 bg-emerald-500/5" : "border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 hover:border-slate-400"}`}>
                  <p className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
                    {s.status === "live" && <Radio size={12} className="text-rose-500" />}{s.title}
                  </p>
                  <p className="text-[11px] text-slate-500">{s.course?.title || "Not linked to a batch"}{s.batch ? ` · ${s.batch.name}` : ""}</p>
                  <p className="text-[11px] text-slate-400 mt-1">
                    {fmtDateTime(s.startedAt)}{s.tracked && total > 0 ? ` · ${present}/${total} attended` : ""}{s.counts.late ? ` · ${s.counts.late} late` : ""}
                  </p>
                </button>
              </li>
            );
          })}
        </ul>
      </aside>
      <section>
        {current ? <ClassRoster key={current} sessionId={current} onChanged={load} /> : null}
      </section>
    </div>
  );
}

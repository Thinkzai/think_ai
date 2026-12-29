import { Fragment, useCallback, useEffect, useState } from 'react';
import { toast } from 'react-toastify';
import { ChevronDown, ChevronRight, Download, Loader2, Search, X } from 'lucide-react';

import { getAuditLogs, searchAuditLogs, getAuditActions, downloadAuditLogs } from '../../api/auditLogApi';

// J16: every change an Admin makes, recorded automatically, plus feature events
// (role changes, permission changes, attendance corrections, MFA).
const EMPTY = { q: '', from: '', to: '', actor: '', action: '', outcome: '' };
const errorText = (err, fallback) => err?.response?.data?.message || fallback;
const input = 'rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs text-slate-900 dark:text-white outline-none shadow-sm';

function Result({ entry }) {
  if (entry.statusCode == null) {
    return <span className="px-2 py-0.5 rounded-full bg-sky-500/10 text-sky-600 dark:text-sky-400 text-[10px] font-bold uppercase">Event</span>;
  }
  const ok = entry.outcome === 'success';
  return (
    <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${ok ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400' : 'bg-rose-500/10 text-rose-600 dark:text-rose-400'}`}>
      {ok ? 'Success' : 'Failed'} {entry.statusCode}
    </span>
  );
}

export default function AuditLogPage() {
  const [draft, setDraft] = useState(EMPTY);
  const [filters, setFilters] = useState(EMPTY);
  const [page, setPage] = useState(1);
  const [rows, setRows] = useState([]);
  const [pagination, setPagination] = useState(null);
  const [actions, setActions] = useState([]);
  const [loading, setLoading] = useState(true);
  const [open, setOpen] = useState(null);
  const [exporting, setExporting] = useState('');

  const load = useCallback(() => {
    const { q, ...rest } = filters;
    const request = q.trim().length >= 2
      ? searchAuditLogs(q.trim(), { ...rest, page, limit: 25 })
      : getAuditLogs({ ...rest, page, limit: 25 });
    return request
      .then((res) => {
        setRows(res.data.data || []);
        setPagination(res.data.pagination);
      })
      .catch((err) => toast.error(errorText(err, 'Could not load the audit log.')))
      .finally(() => setLoading(false));
  }, [filters, page]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    getAuditActions().then((res) => setActions(res.data.data || [])).catch(() => setActions([]));
  }, []);

  const apply = (event) => {
    event.preventDefault();
    if (draft.q.trim().length === 1) {
      toast.info('Type at least 2 characters to search.');
      return;
    }
    setLoading(true);
    setPage(1);
    setFilters(draft);
  };

  const clear = () => {
    setLoading(true);
    setDraft(EMPTY);
    setPage(1);
    setFilters(EMPTY);
  };

  const exportAs = async (format) => {
    setExporting(format);
    try {
      const truncated = await downloadAuditLogs(filters, format);
      toast.success(truncated ? 'Exported the newest 10,000 entries. Narrow the filters for the rest.' : `Audit log exported as ${format.toUpperCase()}.`);
    } catch (err) {
      toast.error(errorText(err, 'Could not export the audit log.'));
    } finally {
      setExporting('');
    }
  };

  const go = (next) => {
    setLoading(true);
    setPage(next);
  };

  const set = (key) => (e) => setDraft((d) => ({ ...d, [key]: e.target.value }));

  return (
    <div className="max-w-7xl mx-auto p-6 space-y-6 font-sans">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 pb-4 border-b border-slate-200 dark:border-slate-800">
        <div>
          <span className="text-[10px] font-mono uppercase tracking-widest text-amber-600 dark:text-amber-400 bg-amber-500/10 px-3 py-1 rounded-full">
            Security &amp; Compliance
          </span>
          <h1 className="text-2xl font-bold tracking-tight mt-2 text-slate-900 dark:text-white" style={{ fontFamily: 'Fraunces, serif' }}>
            Audit Logs
          </h1>
          <p className="text-xs text-slate-400 mt-1">Every change made by an admin is recorded automatically: who, when, what, the result and the IP address. Passwords and keys are never stored.</p>
        </div>
        <div className="flex items-center gap-2">
          {['csv', 'json'].map((format) => (
            <button key={format} type="button" onClick={() => exportAs(format)} disabled={Boolean(exporting)}
              className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-white text-xs font-bold uppercase tracking-wider transition shadow-md flex items-center gap-1.5 cursor-pointer font-mono disabled:opacity-50">
              {exporting === format ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />} Export {format.toUpperCase()}
            </button>
          ))}
        </div>
      </div>

      <form onSubmit={apply} className="grid grid-cols-2 md:grid-cols-7 gap-2 items-end">
        <label className="col-span-2 text-[10px] font-bold uppercase text-slate-400">Search
          <div className="relative mt-1">
            <Search size={14} className="absolute left-3 top-2.5 text-slate-400" />
            <input value={draft.q} onChange={set('q')} placeholder="Course name, email, path…" className={`${input} w-full pl-8`} />
          </div>
        </label>
        <label className="text-[10px] font-bold uppercase text-slate-400">From
          <input type="date" value={draft.from} onChange={set('from')} className={`${input} w-full mt-1`} />
        </label>
        <label className="text-[10px] font-bold uppercase text-slate-400">To
          <input type="date" value={draft.to} onChange={set('to')} className={`${input} w-full mt-1`} />
        </label>
        <label className="text-[10px] font-bold uppercase text-slate-400">Admin
          <input value={draft.actor} onChange={set('actor')} placeholder="Name or email" className={`${input} w-full mt-1`} />
        </label>
        <label className="text-[10px] font-bold uppercase text-slate-400">Action
          <select value={draft.action} onChange={set('action')} className={`${input} w-full mt-1`}>
            <option value="">All actions</option>
            {actions.map((a) => <option key={a.action} value={a.action}>{a.action} ({a.count})</option>)}
          </select>
        </label>
        <label className="text-[10px] font-bold uppercase text-slate-400">Result
          <select value={draft.outcome} onChange={set('outcome')} className={`${input} w-full mt-1`}>
            <option value="">Any</option>
            <option value="success">Success</option>
            <option value="failed">Failed</option>
          </select>
        </label>
        <div className="col-span-2 md:col-span-7 flex gap-2">
          <button type="submit" className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold cursor-pointer">Apply filters</button>
          <button type="button" onClick={clear} className="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold text-slate-600 dark:text-slate-300 cursor-pointer flex items-center gap-1"><X size={14} /> Clear</button>
          {pagination && <span className="ml-auto self-center text-xs text-slate-400">{pagination.total} entries</span>}
        </div>
      </form>

      <div className="rounded-3xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-md overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 dark:bg-slate-800/50 text-slate-500 border-b border-slate-200 dark:border-slate-800 font-mono uppercase">
              <tr>
                <th className="p-4 w-8" />
                <th className="p-4">When</th>
                <th className="p-4">Who</th>
                <th className="p-4">Action</th>
                <th className="p-4">On</th>
                <th className="p-4">Result</th>
                <th className="p-4">IP</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800 text-slate-700 dark:text-slate-300">
              {loading ? (
                <tr><td colSpan="7" className="text-center py-12 text-slate-400"><Loader2 size={18} className="animate-spin mx-auto mb-1" /> Loading audit log…</td></tr>
              ) : rows.length === 0 ? (
                <tr><td colSpan="7" className="text-center py-12 text-slate-400">No entries match these filters.</td></tr>
              ) : rows.map((entry) => (
                <Fragment key={entry.id}>
                  <tr className="hover:bg-slate-50 dark:hover:bg-slate-800/30 transition cursor-pointer" onClick={() => setOpen(open === entry.id ? null : entry.id)}>
                    <td className="p-4 text-slate-400">{open === entry.id ? <ChevronDown size={14} /> : <ChevronRight size={14} />}</td>
                    <td className="p-4 text-slate-500 whitespace-nowrap">{new Date(entry.createdAt).toLocaleString()}</td>
                    <td className="p-4">
                      {entry.actor ? (
                        <>
                          <p className="font-bold text-slate-900 dark:text-white">{entry.actor.name || entry.actor.email}</p>
                          <p className="text-[11px] text-slate-400">{entry.actor.email}{entry.actor.role ? ` · ${entry.actor.role}` : ''}</p>
                        </>
                      ) : <span className="text-slate-400">System</span>}
                    </td>
                    <td className="p-4 font-mono font-semibold text-emerald-600 dark:text-emerald-400">{entry.action}</td>
                    <td className="p-4">
                      {entry.targetUser && <p>{entry.targetUser.name || entry.targetUser.email || `User ${entry.targetUser.id}`}</p>}
                      {entry.path && <p className="font-mono text-[11px] text-slate-400">{entry.method} {entry.path}</p>}
                      {!entry.targetUser && !entry.path && '—'}
                    </td>
                    <td className="p-4"><Result entry={entry} /></td>
                    <td className="p-4 font-mono text-[11px] text-slate-400">{entry.ip || '—'}</td>
                  </tr>
                  {open === entry.id && (
                    <tr className="bg-slate-50 dark:bg-slate-950/40">
                      <td />
                      <td colSpan="6" className="p-4">
                        <p className="text-[10px] font-bold uppercase text-slate-400 mb-1">Details (entry #{entry.id})</p>
                        <pre className="text-[11px] font-mono whitespace-pre-wrap break-all text-slate-600 dark:text-slate-300">{entry.details ? JSON.stringify(entry.details, null, 2) : 'No extra details.'}</pre>
                      </td>
                    </tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
        {pagination && pagination.totalPages > 1 && (
          <div className="flex items-center justify-between p-4 border-t border-slate-200 dark:border-slate-800 text-xs">
            <button type="button" disabled={page <= 1} onClick={() => go(page - 1)} className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 disabled:opacity-40 cursor-pointer">Previous</button>
            <span className="text-slate-500">Page {pagination.page} of {pagination.totalPages}</span>
            <button type="button" disabled={page >= pagination.totalPages} onClick={() => go(page + 1)} className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 disabled:opacity-40 cursor-pointer">Next</button>
          </div>
        )}
      </div>
    </div>
  );
}

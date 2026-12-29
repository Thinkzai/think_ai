import api from './axios';

// J16: the audit log stored in the database (every Admin change + feature events).
const clean = (filters = {}) =>
  Object.fromEntries(Object.entries(filters).filter(([, v]) => v !== '' && v !== undefined && v !== null));

export const getAuditLogs = (filters = {}) => api.get('/admin/audit-logs', { params: clean(filters) });

export const searchAuditLogs = (q, filters = {}) =>
  api.get('/admin/audit-logs/search', { params: clean({ ...filters, q }) });

export const getAuditActions = () => api.get('/admin/audit-logs/actions');

/** Downloads CSV or JSON with the signed-in admin's token. */
export async function downloadAuditLogs(filters = {}, format = 'csv') {
  const response = await api.get('/admin/audit-logs/export', {
    params: clean({ ...filters, format }),
    responseType: 'blob',
  });
  const match = /filename="([^"]+)"/.exec(response.headers?.['content-disposition'] || '');
  const url = URL.createObjectURL(response.data);
  const link = document.createElement('a');
  link.href = url;
  link.download = match ? match[1] : `audit-log.${format}`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return response.headers?.['x-audit-truncated'] === 'true';
}

// Older in-memory log (kept for existing callers).
export const exportAuditLogsUrl = (filters = {}, format = 'csv') => {
  const params = new URLSearchParams({ ...filters, format });
  return `${api.defaults.baseURL}/audit-logs/export?${params.toString()}`;
};

import api from "./axios";

// J18: attendance from live classes (taken automatically; staff only correct).
export const getAttendanceSessions = (params = {}) => api.get("/attendance/sessions", { params });

export const getSessionAttendance = (sessionId) =>
  api.get(`/attendance/session/${encodeURIComponent(sessionId)}`);

export const linkSessionBatch = (sessionId, batchId) =>
  api.put(`/attendance/session/${encodeURIComponent(sessionId)}/batch`, { batchId: Number(batchId) });

export const getUserAttendance = (userId = "me") =>
  api.get(`/attendance/user/${encodeURIComponent(userId)}`);

export const getAttendanceSummary = (params = {}) => api.get("/attendance/summary", { params });

/** Staff correction: { sessionId, enrollmentId, status, reason }. */
export const correctAttendance = (body) => api.post("/attendance/mark", body);

/** Downloads the class CSV with the signed-in user's token. */
export async function downloadAttendanceCsv(sessionId) {
  const response = await api.get(`/attendance/report/${encodeURIComponent(sessionId)}/csv`, { responseType: "blob" });
  const match = /filename="([^"]+)"/.exec(response.headers?.["content-disposition"] || "");
  const url = URL.createObjectURL(response.data);
  const link = document.createElement("a");
  link.href = url;
  link.download = match ? match[1] : "attendance.csv";
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

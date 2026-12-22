import api from "./axios";

// Paths match backend/routes/dashboardRoutes.js (mounted at /api/dashboard, Admin only).

export const getRevenueMtd = () => api.get("/dashboard/revenue-mtd");

export const getActiveLearners = (params = {}) =>
  api.get("/dashboard/active-learners", { params });

export const getPendingApprovals = () => api.get("/dashboard/pending-approvals");

export const getEnrollmentTrend = (params = {}) =>
  api.get("/dashboard/enrollment-trend", { params });

export const getRecentActivity = (params = {}) =>
  api.get("/dashboard/recent-activity", { params });

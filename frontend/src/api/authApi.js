import api from "./axios";

export const loginApi = async (credentials) => {
  const res = await api.post("/auth/login", credentials);
  // Ensure we extract data safely, stripping out headers/config
  return res.data;
};

export const registerApi = async (formData) => {
  const res = await api.post("/auth/register", formData);
  return res.data;
};

export const updateProfileApi = async (userId, updates) => {
  const res = await api.patch(`/admin/users/${userId}`, updates);
  return res.data;
};

// J7: revokes the access token and the refresh-token session on the server.
export const logoutApi = async ({ token, refreshToken } = {}) => {
  const res = await api.post(
    "/auth/logout",
    refreshToken ? { refreshToken } : {},
    token ? { headers: { Authorization: `Bearer ${token}` } } : undefined
  );
  return res.data;
};

export const getCurrentUserApi = async () => {
  const res = await api.get("/auth/me");
  return res.data;
};
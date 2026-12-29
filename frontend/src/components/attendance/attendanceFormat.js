// J18: small helpers shared by the attendance pages.
export const errorText = (err, fallback) => err?.response?.data?.message || fallback;

export const fmtTime = (value) =>
  value ? new Date(value).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "";

export const fmtDateTime = (value) =>
  value ? new Date(value).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }) : "Not started";

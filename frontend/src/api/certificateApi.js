import api from "./axios";

// LMS endpoint: POST /api/certificates/generate { enrollmentId } (learner-owned).
export const generateCertificate = (enrollmentId) =>
  api.post(`/certificates/generate`, { enrollmentId: Number(enrollmentId) });

export const checkCertificateEligibility = (enrollmentId) =>
  api.get(`/certificates/eligibility/${enrollmentId}`);

export const getCertificateByEnrollment = (enrollmentId) =>
  api.get(`/certificates/enrollment/${enrollmentId}`);

export const downloadCertificateUrl = (certificateNo) =>
  `${api.defaults.baseURL}/certificates/${certificateNo}/download`;

// J19: the signed-in learner's certificates, and public share links.
export const getMyCertificates = () => api.get(`/certificates/user/me`);

export const shareCertificate = (certificateId, body = {}) =>
  api.post(`/certificates/${certificateId}/share`, body);

export const stopSharingCertificate = (certificateId) =>
  api.delete(`/certificates/${certificateId}/share`);

export const verifyCertificate = (certificateNo) =>
  api.get(`/certificates/verify/${certificateNo}`);
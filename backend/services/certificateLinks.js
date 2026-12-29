// J19: links for certificates.
//
// Download links carry a short signed token (JWT, audience
// "certificate-download") so they work from an email or a plain <a href>
// without the sign-in header. The token names one certificate and expires.
const jwt = require("jsonwebtoken");
const { getTokenSecret } = require("../config/authConfig");

const AUDIENCE = "certificate-download";
const DAY = 24 * 60 * 60;

/** Public address of this API, used in emails and in JSON links. */
function apiBase(req) {
    const configured = String(process.env.PUBLIC_API_URL || "").trim().replace(/\/+$/, "");
    if (configured) return configured;
    if (req && typeof req.get === "function" && req.get("host")) return `${req.protocol}://${req.get("host")}`;
    return `http://localhost:${process.env.PORT || 5000}`;
}

/** How long links in certificate emails stay valid (days, 1-30, default 7). */
function emailLinkSeconds() {
    const days = Number(process.env.CERTIFICATE_LINK_DAYS || 7);
    return Math.round(Math.min(30, Math.max(1, Number.isFinite(days) ? days : 7)) * DAY);
}

function secret() {
    const value = getTokenSecret();
    if (!value) {
        const error = new Error("Certificate downloads are not configured.");
        error.status = 503;
        error.code = "DOWNLOAD_NOT_CONFIGURED";
        throw error;
    }
    return value;
}

function downloadToken(certificate, expiresInSeconds = 60 * 60) {
    return jwt.sign(
        { purpose: "certificate-pdf", cid: certificate.id, no: certificate.certificateNo },
        secret(),
        { algorithm: "HS256", audience: AUDIENCE, expiresIn: expiresInSeconds }
    );
}

/** True when the token was issued for this certificate number and has not expired. */
function verifyDownloadToken(token, certificateNo) {
    if (!token || typeof token !== "string") return false;
    try {
        const claims = jwt.verify(token, secret(), { algorithms: ["HS256"], audience: AUDIENCE });
        return claims.purpose === "certificate-pdf" && claims.no === certificateNo;
    } catch (error) {
        if (error.code === "DOWNLOAD_NOT_CONFIGURED") throw error;
        return false;
    }
}

function downloadUrl(certificate, { req, expiresInSeconds } = {}) {
    const token = downloadToken(certificate, expiresInSeconds);
    return `${apiBase(req)}/api/certificates/${encodeURIComponent(certificate.certificateNo)}/download?token=${encodeURIComponent(token)}`;
}

function verifyUrl(certificateNo, req) {
    return `${apiBase(req)}/api/certificates/verify/${encodeURIComponent(certificateNo)}`;
}

function shareUrl(shareToken, req) {
    return `${apiBase(req)}/api/certificates/shared/${encodeURIComponent(shareToken)}`;
}

module.exports = {
    apiBase,
    emailLinkSeconds,
    downloadToken,
    verifyDownloadToken,
    downloadUrl,
    verifyUrl,
    shareUrl,
};

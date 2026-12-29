// J19: certificate APIs.
//
// Who can see what:
//   - a learner: their own certificates (enrollment email = their email)
//   - Admin / SuperAdmin / Instructor / TA: any certificate
//   - generating for someone else: Admin / SuperAdmin / Instructor
//   - share links: the learner themselves or an admin
//   - anyone: /verify/:no and /shared/:token (public, limited fields)
const crypto = require("crypto");
const prisma = require("../config/database");
const certificateService = require("./certificateService");
const storage = require("./certificateStorage");
const links = require("./certificateLinks");

const { CertificateError } = certificateService;

const STAFF_ROLES = new Set(["admin", "superadmin", "instructor", "ta"]);
const ISSUER_ROLES = new Set(["admin", "superadmin", "instructor"]);
const ADMIN_ROLES = new Set(["admin", "superadmin"]);
const MAX_SHARE_DAYS = 365;
const ORGANIZATION = "Thinkz AI";

const roleOf = (user) => String(user?.role || "").toLowerCase();
const isStaff = (user) => STAFF_ROLES.has(roleOf(user));
const sameEmail = (a, b) => Boolean(a && b) && String(a).trim().toLowerCase() === String(b).trim().toLowerCase();
const owns = (user, enrollment) => Boolean(enrollment) && sameEmail(user?.email, enrollment.studentEmail);

const certificateInclude = {
    enrollment: {
        select: {
            id: true,
            studentEmail: true,
            studentName: true,
            batch: { select: { id: true, name: true, courseId: true } },
        },
    },
};

function positiveId(value, field) {
    const id = Number(value);
    if (!Number.isInteger(id) || id <= 0) {
        throw new CertificateError(400, "VALIDATION_ERROR", `${field} must be a positive integer`, { field });
    }
    return id;
}

function forbidden(message = "You can only see your own certificates.") {
    return new CertificateError(403, "FORBIDDEN", message);
}

function notFound() {
    return new CertificateError(404, "CERTIFICATE_NOT_FOUND", "Certificate not found");
}

/** Accepts a numeric id or a certificate number. */
async function findCertificate(idOrNo) {
    const raw = String(idOrNo ?? "").trim();
    if (!raw || raw.length > 128) throw notFound();
    const where = /^\d+$/.test(raw) ? { id: Number(raw) } : { certificateNo: raw };
    const certificate = await prisma.certificate.findUnique({ where, include: certificateInclude });
    if (!certificate) throw notFound();
    return certificate;
}

function assertCanView(user, certificate) {
    if (!isStaff(user) && !owns(user, certificate.enrollment)) throw forbidden();
}

function shareActive(certificate, now = new Date()) {
    return Boolean(certificate.shareToken) && (!certificate.shareExpiresAt || new Date(certificate.shareExpiresAt) > now);
}

function linkedInUrl(certificate, url) {
    const issued = new Date(certificate.issuedAt || certificate.createdAt || Date.now());
    const params = new URLSearchParams({
        startTask: "CERTIFICATION_NAME",
        name: certificate.courseName,
        organizationName: ORGANIZATION,
        issueYear: String(issued.getUTCFullYear()),
        issueMonth: String(issued.getUTCMonth() + 1),
        certUrl: url,
        certId: certificate.certificateNo,
    });
    return `https://www.linkedin.com/profile/add?${params}`;
}

/** What signed-in callers see. The storage location (pdfUrl) is never returned. */
function view(certificate, req) {
    const issued = Boolean(certificate.pdfUrl);
    const share = shareActive(certificate)
        ? {
            active: true,
            url: links.shareUrl(certificate.shareToken, req),
            sharedAt: certificate.sharedAt,
            expiresAt: certificate.shareExpiresAt,
            views: certificate.shareViews || 0,
        }
        : { active: false };
    return {
        id: certificate.id,
        certificateNo: certificate.certificateNo,
        enrollmentId: certificate.enrollmentId,
        studentName: certificate.studentName,
        courseName: certificate.courseName,
        instructorName: certificate.instructorName,
        completionPercentage: certificate.completionPercentage,
        issuedAt: certificate.issuedAt,
        status: issued ? "ISSUED" : "PENDING",
        downloadUrl: issued ? links.downloadUrl(certificate, { req }) : null,
        downloadUrlExpiresIn: issued ? 3600 : null,
        verifyUrl: links.verifyUrl(certificate.certificateNo, req),
        share,
    };
}

/** What anyone can see (verification and share pages). */
function publicView(certificate) {
    return {
        certificateNo: certificate.certificateNo,
        studentName: certificate.studentName,
        courseName: certificate.courseName,
        instructorName: certificate.instructorName,
        completionPercentage: certificate.completionPercentage,
        issuedAt: certificate.issuedAt,
        issuer: ORGANIZATION,
    };
}

async function loadEnrollment(enrollmentId) {
    const enrollment = await prisma.enrollment.findUnique({
        where: { id: enrollmentId },
        select: { id: true, studentEmail: true, studentName: true },
    });
    if (!enrollment) throw new CertificateError(404, "ENROLLMENT_NOT_FOUND", "Enrollment not found");
    return enrollment;
}

/** Eligibility and enrollment lookups: the learner or staff only. */
async function assertEnrollmentAccess(user, enrollmentIdValue) {
    const enrollmentId = positiveId(enrollmentIdValue, "enrollmentId");
    const enrollment = await loadEnrollment(enrollmentId);
    if (!isStaff(user) && !owns(user, enrollment)) throw forbidden("You can only see your own enrollments.");
    return enrollment;
}

/**
 * POST /certificates/generate. Issues the certificate when the course rules
 * are met (80% of lessons, all assessments passed, access unlocked). Calling
 * it again returns the same certificate (created: false).
 */
async function generate(user, body, req) {
    const enrollmentId = positiveId(body?.enrollmentId, "enrollmentId");
    const enrollment = await loadEnrollment(enrollmentId);
    if (!owns(user, enrollment) && !ISSUER_ROLES.has(roleOf(user))) {
        throw forbidden("You can only generate your own certificate.");
    }

    const before = await prisma.certificate.findUnique({ where: { enrollmentId }, select: { id: true, pdfUrl: true } });
    await certificateService.generateCertificate(enrollmentId);
    const certificate = await prisma.certificate.findUnique({ where: { enrollmentId }, include: certificateInclude });
    if (!certificate) throw new CertificateError(503, "CERTIFICATE_PENDING", "Certificate could not be saved. Try again.");
    return { created: !before?.pdfUrl, certificate: view(certificate, req) };
}

/** GET /certificates/:id (numeric id or certificate number). */
async function get(user, idOrNo, req) {
    const certificate = await findCertificate(idOrNo);
    assertCanView(user, certificate);
    return view(certificate, req);
}

/** GET /certificates/user/:id ("me" works too), newest first. */
async function listForUser(user, userIdValue, req) {
    const userId = userIdValue === "me" ? Number(user?.id) : positiveId(userIdValue, "userId");
    if (!isStaff(user) && Number(user?.id) !== userId) throw forbidden();

    const target = await prisma.user.findUnique({ where: { id: userId }, select: { id: true, name: true, email: true } });
    if (!target) throw new CertificateError(404, "NOT_FOUND", "User not found", { field: "userId" });

    const certificates = await prisma.certificate.findMany({
        where: { enrollment: { studentEmail: { equals: target.email, mode: "insensitive" } } },
        include: certificateInclude,
        orderBy: [{ issuedAt: "desc" }, { id: "desc" }],
    });
    return {
        user: { id: target.id, name: target.name, email: target.email },
        total: certificates.length,
        data: certificates.map((certificate) => view(certificate, req)),
    };
}

function parseExpiry(body) {
    if (body?.expiresInDays === undefined || body?.expiresInDays === null) return null;
    const days = Number(body.expiresInDays);
    if (!Number.isInteger(days) || days < 1 || days > MAX_SHARE_DAYS) {
        throw new CertificateError(400, "VALIDATION_ERROR", `expiresInDays must be a whole number from 1 to ${MAX_SHARE_DAYS}`, { field: "expiresInDays" });
    }
    return new Date(Date.now() + days * 24 * 60 * 60 * 1000);
}

function assertCanShare(user, certificate) {
    if (!owns(user, certificate.enrollment) && !ADMIN_ROLES.has(roleOf(user))) {
        throw forbidden("Only the certificate holder or an admin can share it.");
    }
}

/**
 * POST /certificates/:id/share. Turns on a public link. An existing active
 * link is kept unless { regenerate: true } or a new expiry is sent.
 */
async function share(user, idOrNo, body, req) {
    const certificate = await findCertificate(idOrNo);
    assertCanShare(user, certificate);
    if (!certificate.pdfUrl) {
        throw new CertificateError(409, "CERTIFICATE_PENDING", "The certificate PDF is not ready yet, so it cannot be shared.");
    }

    const expiresAt = parseExpiry(body);
    const keep = shareActive(certificate) && body?.regenerate !== true && body?.expiresInDays === undefined;
    const updated = keep
        ? certificate
        : await prisma.certificate.update({
            where: { id: certificate.id },
            data: {
                shareToken: crypto.randomBytes(24).toString("base64url"),
                sharedAt: new Date(),
                shareExpiresAt: expiresAt,
                shareViews: 0,
            },
            include: certificateInclude,
        });

    const url = links.shareUrl(updated.shareToken, req);
    return {
        created: !keep,
        certificateNo: updated.certificateNo,
        shareUrl: url,
        pdfUrl: `${url}/pdf`,
        linkedInUrl: linkedInUrl(updated, url),
        verifyUrl: links.verifyUrl(updated.certificateNo, req),
        expiresAt: updated.shareExpiresAt,
    };
}

/** DELETE /certificates/:id/share. The old link stops working at once. */
async function unshare(user, idOrNo) {
    const certificate = await findCertificate(idOrNo);
    assertCanShare(user, certificate);
    await prisma.certificate.update({
        where: { id: certificate.id },
        data: { shareToken: null, sharedAt: null, shareExpiresAt: null },
    });
    return { certificateNo: certificate.certificateNo, shared: false };
}

async function findShared(token) {
    const value = String(token || "");
    if (!/^[A-Za-z0-9_-]{20,64}$/.test(value)) throw new CertificateError(404, "SHARE_LINK_INVALID", "This share link is invalid or has been turned off.");
    const certificate = await prisma.certificate.findUnique({ where: { shareToken: value } });
    if (!certificate || !shareActive(certificate)) {
        throw new CertificateError(404, "SHARE_LINK_INVALID", "This share link is invalid, expired or has been turned off.");
    }
    return certificate;
}

/** GET /certificates/shared/:token (public). */
async function getShared(token, req) {
    const certificate = await findShared(token);
    await prisma.certificate.update({ where: { id: certificate.id }, data: { shareViews: { increment: 1 } } }).catch(() => {});
    return {
        ...publicView(certificate),
        verified: true,
        pdfUrl: `${links.shareUrl(certificate.shareToken, req)}/pdf`,
        verifyUrl: links.verifyUrl(certificate.certificateNo, req),
    };
}

/** GET /certificates/shared/:token/pdf (public). */
async function sharedPdf(token) {
    const certificate = await findShared(token);
    return { buffer: await storage.read(certificate.pdfUrl), filename: `${certificate.certificateNo}.pdf` };
}

/**
 * GET /certificates/:no/download. Allowed with a valid signed ?token= link,
 * or when signed in as the learner or staff.
 */
async function download(user, certificateNo, token) {
    const certificate = await findCertificate(certificateNo);
    if (token !== undefined) {
        if (!links.verifyDownloadToken(String(token), certificate.certificateNo)) {
            throw new CertificateError(401, "DOWNLOAD_LINK_INVALID", "Download link expired or is invalid. Open your certificates page to get a new one.");
        }
    } else if (!user) {
        throw new CertificateError(401, "AUTH_REQUIRED", "Sign in, or use the download link from your certificate email.");
    } else {
        assertCanView(user, certificate);
    }
    return { buffer: await storage.read(certificate.pdfUrl), filename: `${certificate.certificateNo}.pdf` };
}

/** GET /certificates/verify/:no (public). */
async function verify(certificateNo) {
    // Certificate numbers only: plain ids are not accepted on this public route.
    if (/^\d+$/.test(String(certificateNo ?? "").trim())) throw notFound();
    const certificate = await findCertificate(certificateNo);
    return { valid: true, certificate: publicView(certificate) };
}

module.exports = {
    STAFF_ROLES,
    generate,
    get,
    listForUser,
    share,
    unshare,
    getShared,
    sharedPdf,
    download,
    verify,
    assertEnrollmentAccess,
    view,
    publicView,
};

const repository =
    require("../repositories/certificateRepository");

const progressRepository =
    require("../repositories/lessonProgressRepository");

const assessmentService =
    require("./assessmentService");

const attendanceService =
    require("./attendanceService");

const prisma =
    require("../config/database");

const crypto = require("crypto");

const {
    renderCertificatePdf
} = require("../utils/certificatePdf");

const storage =
    require("./certificateStorage");

const links =
    require("./certificateLinks");

const {
    enqueue
} = require("./notificationQueueService");

const {
    certificateEmail
} = require("./notificationService");


/*
 * Error with an HTTP status and a stable code (J19). The message stays the
 * same as before so existing callers and logs are unchanged.
 */
class CertificateError extends Error {
    constructor(status, code, message, extra = {}) {
        super(message);
        this.status = status;
        this.code = code;
        Object.assign(this, extra);
    }
}


const validateEnrollmentId = (value) => {

    const enrollmentId = Number(value);

    if (
        !Number.isInteger(enrollmentId) ||
        enrollmentId <= 0
    ) {
        throw new CertificateError(
            400,
            "VALIDATION_ERROR",
            "Enrollment ID must be a positive integer",
            { field: "enrollmentId" }
        );
    }

    return enrollmentId;
};


/*
 * CERT-<year>-<10 random hex characters>. Random, so numbers cannot be
 * guessed from the time they were issued.
 */
const generateCertificateNumber = () =>
    `CERT-${new Date().getFullYear()}-${crypto.randomBytes(5).toString("hex").toUpperCase()}`;


/*
 * Generate certificate automatically when:
 *
 * 1. Course completion >= 80%
 * 2. All required assessments are passed
 * 3. Live-class attendance >= 75% (J18; only when the course has held classes)
 * 4. No certificate already exists
 */
const generateCertificate = async (enrollmentId) => {

    const id = validateEnrollmentId(enrollmentId);


    /*
     * 1. Prevent duplicate certificates
     */
    const existingCertificate =
        await repository.getCertificateByEnrollment(id);

    if (existingCertificate?.pdfUrl) {
        return existingCertificate;
    }


    /*
     * 2. Get course progress
     */
    const progress =
        await progressRepository.getProgressSummary(id);

    const {
        totalLessons,
        completedLessons,
        completionPercentage
    } = progress;


    /*
     * 3. Check course completion requirement
     */
    if (!Number.isFinite(completionPercentage) || totalLessons <= 0 || completionPercentage < 80) {

        throw new CertificateError(
            409,
            "NOT_ELIGIBLE",
            `Certificate not available. Course completion is ${completionPercentage}%. Minimum required is 80%.`,
            { details: { completionPercentage, requiredPercentage: 80, totalLessons, completedLessons } }
        );
    }


    /*
     * 4. Check assessment requirements
     */
    const assessmentStatus =
        await assessmentService.getEnrollmentAssessmentStatus(
            id
        );

    if (assessmentStatus.allPassed !== true ||
        !Number.isInteger(assessmentStatus.totalAssessments) ||
        assessmentStatus.totalAssessments <= 0 ||
        assessmentStatus.passedAssessments !== assessmentStatus.totalAssessments) {

        throw new CertificateError(
            409,
            "NOT_ELIGIBLE",
            `Certificate not available. ${assessmentStatus.passedAssessments} of ${assessmentStatus.totalAssessments} required assessments have been passed.`,
            {
                details: {
                    passedAssessments: assessmentStatus.passedAssessments,
                    totalAssessments: assessmentStatus.totalAssessments
                }
            }
        );
    }


    /*
     * 4b. J18: live-class attendance (only when the course has held classes)
     */
    const attendance =
        await attendanceService.certificateRequirement(id);

    if (attendance.applicable && !attendance.requirementMet) {

        throw new CertificateError(
            409,
            "NOT_ELIGIBLE",
            `Certificate not available. Live class attendance is ${attendance.percentage}%. Minimum required is ${attendance.required}%.`,
            { details: { attendancePercentage: attendance.percentage, requiredAttendance: attendance.required } }
        );
    }


    /*
     * 5. Get enrollment and course information
     */
    const enrollment =
        await prisma.enrollment.findUnique({

            where: {
                id
            },

            select: {
                id: true,
                studentName: true,
                studentEmail: true,
                courseAccess: true,

                batch: {
                    select: {
                        course: {
                            select: {
                                id: true,
                                title: true,
                                instructorName: true
                            }
                        }
                    }
                }
            }
        });


    if (!enrollment) {
        throw new CertificateError(404, "ENROLLMENT_NOT_FOUND", "Enrollment not found");
    }


    if (!enrollment.batch?.course) {
        throw new CertificateError(
            404,
            "NOT_FOUND",
            "Course not found for enrollment"
        );
    }


    /*
     * Paid courses: the enrollment must be unlocked (J10/J12). Rows without
     * the flag (older data) are not blocked.
     */
    if (enrollment.courseAccess === false) {
        throw new CertificateError(
            403,
            "PAYMENT_REQUIRED",
            "Enrollment access must be unlocked before certificate generation."
        );
    }


    const course =
        enrollment.batch.course;


    /*
     * 6. Generate unique certificate number
     */
    const certificateNo =
        generateCertificateNumber();


    /*
     * 7. Public verification URL (GET /api/certificates/verify/:no)
     */
    const verificationUrl =
        links.verifyUrl(certificateNo);


    /*
     * 8. Create certificate database record
     */
    let certificate = existingCertificate;

    if (!certificate) {
        try {

            certificate =
                await repository.createCertificate({

                    certificateNo,

                    enrollmentId: id,

                    studentName:
                        enrollment.studentName,

                    courseName:
                        course.title,

                    instructorName:
                        course.instructorName || null,

                    completionPercentage,

                    verificationUrl
                });

        } catch (error) {

            /*
             * Protect against concurrent certificate
             * generation requests.
             */
            const existing =
                await repository.getCertificateByEnrollment(id);

            if (existing) {
                certificate = existing;
            } else {
                throw error;
            }
        }

    }


    /*
     * 9. Get active certificate template
     *
     * Admin controls the active template.
     */
    const template =
        await repository.getActiveCertificateTemplate() || {};


    /*
     * 10. Generate the certificate PDF and store it (S3 when configured,
     * otherwise generated/certificates).
     */
    let pdfUrl;

    try {

        const pdf =
            await renderCertificatePdf(
                certificate,
                template
            );

        pdfUrl =
            await storage.save(
                certificate.certificateNo,
                pdf
            );

    } catch (error) {

        console.error(
            "Certificate PDF generation failed:",
            error
        );

        /*
         * Certificate record exists, but PDF generation
         * failed. The certificate can be regenerated later.
         */
        throw new CertificateError(
            503,
            "CERTIFICATE_PENDING",
            "Certificate created but PDF generation failed"
        );
    }


    /*
     * 11. Save where the PDF is stored
     */
    const updatedCertificate =
        await prisma.certificate.update({

            where: {
                id: certificate.id
            },

            data: {
                pdfUrl,
                verificationUrl: certificate.verificationUrl || verificationUrl
            }
        });


    /*
     * 12. Email the learner a download link (signed, valid
     * CERTIFICATE_LINK_DAYS days) and the public verification link.
     */
    const email = certificateEmail({
        name: enrollment.studentName,
        courseName: course.title,
        certificateId: updatedCertificate.certificateNo,
        certificateUrl: updatedCertificate.verificationUrl || verificationUrl,
        downloadUrl: links.downloadUrl(
            { id: updatedCertificate.id ?? certificate.id, certificateNo: updatedCertificate.certificateNo || certificate.certificateNo },
            { expiresInSeconds: links.emailLinkSeconds() }
        )
    });

    enqueue({
        type: "certificate-issued",
        to: enrollment.studentEmail,
        recipientName: enrollment.studentName,
        subject: email.subject,
        text: email.text,
        html: email.html
    });


    return updatedCertificate;
};


/*
 * Get certificate by enrollment
 */
const getCertificateByEnrollment = async (
    enrollmentId
) => {

    const id =
        validateEnrollmentId(enrollmentId);

    return repository.getCertificateByEnrollment(id);
};


/*
 * Verify certificate
 */
const verifyCertificate = async (
    certificateNo
) => {

    if (
        !certificateNo ||
        typeof certificateNo !== "string" ||
        !certificateNo.trim()
    ) {

        return {
            valid: false,
            message: "Certificate number is required"
        };
    }


    const certificate =
        await repository.getCertificateByNumber(
            certificateNo.trim()
        );


    if (!certificate) {

        return {
            valid: false,
            message: "Certificate not found"
        };
    }


    return {
        valid: true,
        certificate
    };
};


/*
 * Get certificate by certificate number
 */
const getCertificateByNumber = async (
    certificateNo
) => {

    if (
        !certificateNo ||
        typeof certificateNo !== "string"
    ) {
        return null;
    }

    return repository.getCertificateByNumber(
        certificateNo.trim()
    );
};


module.exports = {

    CertificateError,

    generateCertificate,

    getCertificateByEnrollment,

    verifyCertificate,

    getCertificateByNumber
};

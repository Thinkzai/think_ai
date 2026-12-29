const assessmentService =
    require("../services/assessmentService");

const lessonProgressRepository =
    require("../repositories/lessonProgressRepository");


/*
 * ---------------------------------------------
 * Check Certificate Eligibility
 *
 * Requirements:
 * 1. Course completion >= 80%
 * 2. Required assessments passed
 *
 * Certificate generation itself is handled
 * automatically by the Automation Engine.
 * ---------------------------------------------
 */
const getCertificateEligibility = async (
    req,
    res
) => {

    try {

        const enrollmentId =
            Number(req.params.enrollmentId);


        if (
            !Number.isInteger(enrollmentId) ||
            enrollmentId <= 0
        ) {

            return res.status(400).json({
                success: false,
                message:
                    "Enrollment ID must be a positive integer"
            });
        }


        /*
         * Get lesson progress
         */
        const summary =
            await lessonProgressRepository
                .getProgressSummary(
                    enrollmentId
                );


        const {
            totalLessons,
            completedLessons,
            completionPercentage
        } = summary;


        /*
         * Course requirement
         */
        const courseCompleted =
            Number.isFinite(completionPercentage) && totalLessons > 0 && completionPercentage >= 80;


        /*
         * Assessment requirement
         */
        const assessmentStatus =
            await assessmentService
                .getEnrollmentAssessmentStatus(
                    enrollmentId
                );


        const assessmentsCompleted =
            assessmentStatus.allPassed === true &&
            Number.isInteger(assessmentStatus.totalAssessments) &&
            assessmentStatus.totalAssessments > 0 &&
            assessmentStatus.passedAssessments === assessmentStatus.totalAssessments;


        /*
         * Final eligibility
         */
        const eligible =
            courseCompleted &&
            assessmentsCompleted;


        return res.status(200).json({

            success: true,

            data: {

                enrollmentId,

                courseProgress: {

                    totalLessons,

                    completedLessons,

                    completionPercentage,

                    requiredPercentage: 80,

                    requirementMet:
                        courseCompleted
                },

                assessments: {

                    total:
                        assessmentStatus.totalAssessments,

                    passed:
                        assessmentStatus.passedAssessments,

                    failed:
                        assessmentStatus.failedAssessments,

                    requiredPercentage: 40,

                    requirementMet:
                        assessmentsCompleted
                },

                eligible,

                status:
                    eligible
                        ? "ELIGIBLE"
                        : "NOT_ELIGIBLE"
            }
        });

    } catch (error) {

        console.error(
            "Certificate eligibility error:",
            error
        );


        if (
            error.message ===
            "Enrollment not found"
        ) {

            return res.status(404).json({
                success: false,
                message: error.message
            });
        }


        return res.status(500).json({

            success: false,

            message:
                "Failed to check certificate eligibility"
        });
    }
};


// J19: the certificate view, download and verify handlers moved to
// routes/certificateRoutes.js + services/certificateApiService.js (with
// sign-in and ownership checks).


module.exports = {
    getCertificateEligibility
};

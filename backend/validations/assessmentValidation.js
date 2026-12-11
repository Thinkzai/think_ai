/*
 * ============================================================
 * ASSESSMENT VALIDATION MIDDLEWARE
 * ============================================================
 */

// ============================================================
// VALIDATE ASSESSMENT CREATE
// ============================================================

const validateAssessmentCreate = (req, res, next) => {
    const {
        title,
        description,
        type,
        totalMarks,
        duration,
        status,
        moduleId,
        questions
    } = req.body || {};

    const errors = [];

    // ----------------------------------------------------
    // Title
    // ----------------------------------------------------
    if (
        !title ||
        typeof title !== "string" ||
        !title.trim()
    ) {
        errors.push("title is required");
    }

    // ----------------------------------------------------
    // Description
    // ----------------------------------------------------
    if (
        description !== undefined &&
        description !== null &&
        (
            typeof description !== "string" ||
            !description.trim()
        )
    ) {
        errors.push("description must be a non-empty string");
    }

    // ----------------------------------------------------
    // Assessment Type
    // ----------------------------------------------------
    if (
        type === undefined ||
        type === null ||
        !["MCQ", "CODING"].includes(type)
    ) {
        errors.push("type must be either MCQ or CODING");
    }

    // ----------------------------------------------------
    // Total Marks
    // ----------------------------------------------------
    if (
        totalMarks === undefined ||
        totalMarks === null ||
        !Number.isInteger(Number(totalMarks)) ||
        Number(totalMarks) <= 0
    ) {
        errors.push("totalMarks must be a positive integer");
    }

    // ----------------------------------------------------
    // Duration
    // ----------------------------------------------------
    if (
        duration !== undefined &&
        duration !== null &&
        (
            !Number.isInteger(Number(duration)) ||
            Number(duration) <= 0
        )
    ) {
        errors.push("duration must be a positive integer");
    }

    // ----------------------------------------------------
    // Status
    // ----------------------------------------------------
    if (
        status !== undefined &&
        !["ACTIVE", "INACTIVE"].includes(status)
    ) {
        errors.push("status must be either ACTIVE or INACTIVE");
    }

    // ----------------------------------------------------
    // Module ID
    // ----------------------------------------------------
    if (
        moduleId === undefined ||
        moduleId === null ||
        !Number.isInteger(Number(moduleId)) ||
        Number(moduleId) <= 0
    ) {
        errors.push("moduleId must be a positive integer");
    }

    // ----------------------------------------------------
    // Questions
    // ----------------------------------------------------
    if (
        !Array.isArray(questions) ||
        questions.length === 0
    ) {
        errors.push("questions must contain at least one question");
    } else {
        questions.forEach((question, index) => {
            if (
                !question ||
                typeof question !== "object" ||
                Array.isArray(question)
            ) {
                errors.push(`questions[${index}] must be a valid object`);
                return;
            }

            // Question Text
            if (
                !question.questionText ||
                typeof question.questionText !== "string" ||
                !question.questionText.trim()
            ) {
                errors.push(`questions[${index}].questionText is required`);
            }

            // Question Type
            const questionType = question.questionType || "MCQ";
            if (!["MCQ", "CODING"].includes(questionType)) {
                errors.push(`questions[${index}].questionType must be MCQ or CODING`);
            }

            // Marks
            if (
                question.marks === undefined ||
                question.marks === null ||
                !Number.isInteger(Number(question.marks)) ||
                Number(question.marks) <= 0
            ) {
                errors.push(`questions[${index}].marks must be a positive integer`);
            }

            // Order
            if (
                question.order !== undefined &&
                (
                    !Number.isInteger(Number(question.order)) ||
                    Number(question.order) < 0
                )
            ) {
                errors.push(`questions[${index}].order must be a non-negative integer`);
            }

            // ====================================================
            // MCQ VALIDATION
            // ====================================================
            // BUG_ASSESSMENT_001: a bad merge closed this forEach before the
            // CODING block, so `questionType` was out of scope there and every
            // valid request threw a ReferenceError (HTTP 500). Both checks now
            // run per question, and a missing options array is a 400.
            if (questionType === "MCQ") {
                if (
                    !Array.isArray(question.options) ||
                    question.options.length < 2
                ) {
                    errors.push(
                        `questions[${index}].options must contain at least 2 options`
                    );
                } else {
                    let correctOptionCount = 0;

                    question.options.forEach((option, optionIndex) => {
                        if (
                            !option ||
                            typeof option !== "object" ||
                            Array.isArray(option)
                        ) {
                            errors.push(
                                `questions[${index}].options[${optionIndex}] must be a valid object`
                            );
                            return;
                        }

                        if (
                            !option.optionText ||
                            typeof option.optionText !== "string" ||
                            !option.optionText.trim()
                        ) {
                            errors.push(
                                `questions[${index}].options[${optionIndex}].optionText is required`
                            );
                        }

                        if (
                            option.isCorrect !== undefined &&
                            typeof option.isCorrect !== "boolean"
                        ) {
                            errors.push(
                                `questions[${index}].options[${optionIndex}].isCorrect must be a boolean`
                            );
                        }

                        if (option.isCorrect === true) {
                            correctOptionCount++;
                        }
                    });

                    if (correctOptionCount !== 1) {
                        errors.push(
                            `questions[${index}] must have exactly one correct option`
                        );
                    }
                }
            }

            // ====================================================
            // CODING QUESTION VALIDATION
            // ====================================================
            if (questionType === "CODING") {
                if (
                    question.options !== undefined &&
                    !Array.isArray(question.options)
                ) {
                    errors.push(`questions[${index}].options must be an array`);
                }

                if (!Array.isArray(question.testCases)) {
                    errors.push(`Coding question ${index + 1} must contain testCases`);
                } else if (question.testCases.length === 0) {
                    errors.push(`Coding question ${index + 1} must contain at least one test case`);
                }
            }
        });
    }

    // ====================================================
    // ASSESSMENT TYPE ↔ QUESTION TYPE MATCHING
    // ====================================================
    if (type === "MCQ" && Array.isArray(questions)) {
        questions.forEach((question, index) => {
            if (
                question &&
                question.questionType &&
                question.questionType !== "MCQ"
            ) {
                errors.push(
                    `questions[${index}].questionType must be MCQ because assessment type is MCQ`
                );
            }
        });
    }

    if (type === "CODING" && Array.isArray(questions)) {
        questions.forEach((question, index) => {
            if (
                question &&
                question.questionType &&
                question.questionType !== "CODING"
            ) {
                errors.push(
                    `questions[${index}].questionType must be CODING because assessment type is CODING`
                );
            }
        });
    }

    // ----------------------------------------------------
    // Return Validation Errors
    // ----------------------------------------------------
    if (errors.length > 0) {
        return res.status(400).json({

            success: false,
            message: "Assessment validation failed",
            errors
        });
    }

    next();
};

// ============================================================
// VALIDATE ASSESSMENT ID
// ============================================================

const validateAssessmentId = (req, res, next) => {
    const id = Number(req.params.id);

    if (!Number.isInteger(id) || id <= 0) {
        return res.status(400).json({

            success: false,
            message: "Assessment ID must be a positive integer"
        });
    }

    next();
};

// ============================================================
// VALIDATE ASSESSMENT SUBMISSION
// ============================================================

const validateAssessmentSubmit = (req, res, next) => {
    const { enrollmentId, answers } = req.body || {};
    const errors = [];

    // Enrollment ID
    // ----------------------------------------------------

    if (
        enrollmentId === undefined ||
        enrollmentId === null ||
        !Number.isInteger(Number(enrollmentId)) ||
        Number(enrollmentId) <= 0
    ) {
        errors.push("enrollmentId must be a positive integer");
    }

    // Answers
    if (!Array.isArray(answers) || answers.length === 0) {
        errors.push("answers must contain at least one answer");
    } else {
        answers.forEach((answer, index) => {
            if (
                !answer ||
                typeof answer !== "object" ||
                Array.isArray(answer)
            ) {
                errors.push(`answers[${index}] must be a valid object`);
                return;
            }

            // Question ID
            if (
                answer.questionId === undefined ||
                answer.questionId === null ||
                !Number.isInteger(Number(answer.questionId)) ||
                Number(answer.questionId) <= 0
            ) {
                errors.push(`answers[${index}].questionId must be a positive integer`);
            }

            // MCQ Option ID
            const hasSelectedOption =
                answer.selectedOptionId !== undefined &&
                answer.selectedOptionId !== null;

            if (hasSelectedOption) {
                if (
                    !Number.isInteger(Number(answer.selectedOptionId)) ||
                    Number(answer.selectedOptionId) <= 0
                ) {
                    errors.push(`answers[${index}].selectedOptionId must be a positive integer`);
                }
            }

            // Coding Answer Code
            const hasCode =
                answer.code !== undefined &&
                answer.code !== null;

            if (hasCode) {
                if (typeof answer.code !== "string") {
                    errors.push(`answers[${index}].code must be a string`);
                } else if (!answer.code.trim()) {
                    errors.push(`answers[${index}].code cannot be empty`);
                }
            }

            // Descriptive Answer Text
            const hasAnswerText =
                answer.answerText !== undefined &&
                answer.answerText !== null;

            if (hasAnswerText) {
                if (typeof answer.answerText !== "string") {
                    errors.push(`answers[${index}].answerText must be a string`);
                }
            }

            // At least one answer value must be provided
            if (
                !hasSelectedOption &&
                !hasCode &&
                !hasAnswerText
            ) {
                errors.push(
                    `answers[${index}] must contain selectedOptionId, code, or answerText`
                );
            }
        });
    }

    if (errors.length > 0) {
        return res.status(400).json({

            success: false,
            message: "Assessment submission validation failed",
            errors
        });
    }

    next();
};

// ============================================================
// EXPORTS
// ============================================================

module.exports = {
    validateAssessmentCreate,
    validateAssessmentId,
    validateAssessmentSubmit

};

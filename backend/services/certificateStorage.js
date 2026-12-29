// J19: where certificate PDFs live.
//
// - S3 when a bucket is configured (CERTIFICATE_BUCKET, LMS_CERTIFICATE_BUCKET
//   or AWS_S3_BUCKET). Stored as "s3://<bucket>/certificates/<no>.pdf",
//   private, server-side encrypted. Downloads stream through the API, so the
//   bucket never needs to be public.
// - Otherwise the local folder generated/certificates (development, or a
//   single server). Older rows hold an absolute file path; those are still
//   read, but only from inside that folder.
const fs = require("fs");
const path = require("path");

const LOCAL_DIR = path.resolve(__dirname, "../generated/certificates");
const MAX_PDF_BYTES = 10 * 1024 * 1024;

let s3Client = null;
let warnedLocal = false;

class StorageError extends Error {
    constructor(status, code, message) {
        super(message);
        this.status = status;
        this.code = code;
    }
}

function bucket() {
    if (process.env.CERTIFICATE_STORAGE === "local") return null;
    return String(
        process.env.CERTIFICATE_BUCKET ||
        process.env.LMS_CERTIFICATE_BUCKET ||
        process.env.AWS_S3_BUCKET ||
        ""
    ).trim() || null;
}

function s3() {
    if (!s3Client) {
        const { S3Client } = require("@aws-sdk/client-s3");
        s3Client = new S3Client({ region: process.env.AWS_S3_REGION || process.env.AWS_REGION || "ap-south-1" });
    }
    return s3Client;
}

/** "s3" or "local": where the next certificate will be saved. */
function mode() {
    return bucket() ? "s3" : "local";
}

function safeName(certificateNo) {
    const name = String(certificateNo || "");
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(name)) {
        throw new StorageError(409, "INVALID_CERTIFICATE", "Certificate identifier is invalid.");
    }
    return `${name}.pdf`;
}

function assertPdf(buffer) {
    if (!Buffer.isBuffer(buffer) || buffer.length < 5 || buffer.subarray(0, 5).toString() !== "%PDF-") {
        throw new StorageError(409, "INVALID_CERTIFICATE", "The stored certificate file is not a valid PDF.");
    }
    return buffer;
}

/** Saves the PDF and returns the value to keep in Certificate.pdfUrl. */
async function save(certificateNo, buffer) {
    const file = safeName(certificateNo);
    assertPdf(buffer);
    const target = bucket();

    if (target) {
        const { PutObjectCommand } = require("@aws-sdk/client-s3");
        const key = `certificates/${file}`;
        await s3().send(new PutObjectCommand({
            Bucket: target,
            Key: key,
            Body: buffer,
            ContentType: "application/pdf",
            ContentDisposition: `attachment; filename="${file}"`,
            ServerSideEncryption: "AES256",
        }));
        return `s3://${target}/${key}`;
    }

    if (process.env.NODE_ENV === "production" && !warnedLocal) {
        warnedLocal = true;
        console.warn("[certificates] no S3 bucket configured; saving PDFs on this server's disk (set CERTIFICATE_BUCKET or AWS_S3_BUCKET)");
    }
    fs.mkdirSync(LOCAL_DIR, { recursive: true });
    const filePath = path.join(LOCAL_DIR, file);
    const temporary = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(temporary, buffer, { mode: 0o600 });
    fs.renameSync(temporary, filePath);
    return filePath;
}

async function streamToBuffer(body) {
    if (!body) return Buffer.alloc(0);
    if (typeof body.transformToByteArray === "function") return Buffer.from(await body.transformToByteArray());
    const chunks = [];
    let size = 0;
    for await (const chunk of body) {
        size += chunk.length;
        if (size > MAX_PDF_BYTES) throw new StorageError(409, "INVALID_CERTIFICATE", "The stored certificate file is too large.");
        chunks.push(Buffer.from(chunk));
    }
    return Buffer.concat(chunks);
}

/** Folder the LMS module uses for local certificates (lms/certificates.js). */
function lmsLocalDir() {
    return path.resolve(process.env.LMS_LOCAL_CERTIFICATE_DIR || path.join(__dirname, "../.local/certificates"));
}

/** Reads a stored PDF back. Throws CERTIFICATE_PENDING when it is not there yet. */
async function read(pdfUrl) {
    if (!pdfUrl) throw new StorageError(409, "CERTIFICATE_PENDING", "The certificate PDF has not been generated yet.");

    const s3Match = /^s3:\/\/([^/]+)\/(.+)$/.exec(pdfUrl);
    if (s3Match) {
        const { GetObjectCommand } = require("@aws-sdk/client-s3");
        try {
            const result = await s3().send(new GetObjectCommand({ Bucket: s3Match[1], Key: s3Match[2] }));
            return assertPdf(await streamToBuffer(result.Body));
        } catch (error) {
            if (error instanceof StorageError) throw error;
            if (error?.name === "NoSuchKey" || error?.$metadata?.httpStatusCode === 404) {
                throw new StorageError(409, "CERTIFICATE_PENDING", "The certificate file is missing. Generate it again.");
            }
            throw error;
        }
    }

    // Certificates issued by the LMS module (/api/lms) in local mode are stored
    // as "local-certificate://<no>.pdf" under its own folder.
    const lmsLocal = /^local-certificate:\/\/([A-Za-z0-9_-]{1,128})\.pdf$/.exec(pdfUrl);
    const resolved = lmsLocal
        ? path.join(lmsLocalDir(), `${lmsLocal[1]}.pdf`)
        : path.resolve(pdfUrl);
    const allowedDir = lmsLocal ? lmsLocalDir() : LOCAL_DIR;

    // Local file: only inside the certificate folder (blocks ../ tricks and
    // paths written by other code).
    if (path.dirname(resolved).toLowerCase() !== allowedDir.toLowerCase()) {
        throw new StorageError(403, "INVALID_CERTIFICATE_PATH", "Certificate path is invalid.");
    }
    try {
        const stats = fs.statSync(resolved);
        if (!stats.isFile() || stats.size > MAX_PDF_BYTES) {
            throw new StorageError(409, "INVALID_CERTIFICATE", "The stored certificate file is not valid.");
        }
        return assertPdf(fs.readFileSync(resolved));
    } catch (error) {
        if (error.code === "ENOENT") {
            throw new StorageError(409, "CERTIFICATE_PENDING", "The certificate file is missing. Generate it again.");
        }
        throw error;
    }
}

/** True when the stored file is in the place the current settings point to. */
function isCurrent(pdfUrl) {
    if (!pdfUrl) return false;
    const target = bucket();
    return target
        ? pdfUrl.startsWith(`s3://${target}/`)
        : !pdfUrl.startsWith("s3://") && !pdfUrl.startsWith("local-certificate://");
}

module.exports = {
    save,
    read,
    mode,
    isCurrent,
    StorageError,
    LOCAL_DIR,
    _setS3ClientForTests(client) {
        s3Client = client;
    },
};

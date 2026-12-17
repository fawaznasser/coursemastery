// Image, GIF and video uploads for lessons, questions and explanations.
//
// The admin page asks POST /uploads for a short-lived presigned S3 PUT URL,
// uploads the file straight to S3 from the browser (so large GIFs never pass
// through Lambda's 6 MB limit), then inserts the file's public URL into the
// text as Markdown: ![description](url).
//
// Needs: env MEDIA_BUCKET (objects under media/ publicly readable, CORS
// allowing PUT from the site's origins) and s3:PutObject on that prefix.
const { SignatureV4 } = require("@smithy/signature-v4");
const { HttpRequest } = require("@smithy/protocol-http");
const { Sha256 } = require("@aws-crypto/sha256-js");
const { randomUUID } = require("node:crypto");

const MEDIA_TYPES = {
    "image/png": "png",
    "image/jpeg": "jpg",
    "image/gif": "gif",
    "image/webp": "webp",
    "video/mp4": "mp4",
    "video/webm": "webm"
};
const MAX_UPLOAD_BYTES = Number(process.env.MAX_UPLOAD_BYTES || 15 * 1024 * 1024);
const MAX_VIDEO_BYTES = Number(process.env.MAX_VIDEO_BYTES || 100 * 1024 * 1024);
const UPLOAD_URL_SECONDS = 600;

function validateUploadRequest(body) {
    if (!body || typeof body !== "object") return "Invalid upload request";
    if (!MEDIA_TYPES[body.contentType]) return "Only PNG, JPEG, GIF and WebP images or MP4 and WebM videos can be uploaded";
    const size = Number(body.size);
    if (!Number.isFinite(size) || size <= 0) return "File size is required";
    const isVideo = body.contentType.startsWith("video/");
    const limit = isVideo ? MAX_VIDEO_BYTES : MAX_UPLOAD_BYTES;
    if (size > limit) return `${isVideo ? "Videos" : "Images"} must be ${Math.round(limit / 1024 / 1024)} MB or smaller`;
    return null;
}

function publicMediaUrl(bucket, region, key) {
    return `https://${bucket}.s3.${region}.amazonaws.com/${key}`;
}

async function createUploadUrl(body, options = {}) {
    const bucket = options.bucket ?? process.env.MEDIA_BUCKET;
    const region = options.region ?? process.env.AWS_REGION ?? "eu-central-1";
    if (!bucket) throw new Error("MEDIA_BUCKET is not configured");

    const key = `media/${new Date().toISOString().slice(0, 7)}/${randomUUID()}.${MEDIA_TYPES[body.contentType]}`;
    const hostname = `${bucket}.s3.${region}.amazonaws.com`;
    const request = new HttpRequest({
        method: "PUT",
        protocol: "https:",
        hostname,
        path: `/${key}`,
        // S3 presigned URLs are checked against an UNSIGNED-PAYLOAD body hash.
        // Without this the signer hashes an empty body and S3 answers 403.
        headers: { host: hostname, "content-type": body.contentType, "x-amz-content-sha256": "UNSIGNED-PAYLOAD" }
    });
    const signer = new SignatureV4({
        service: "s3",
        region,
        sha256: Sha256,
        uriEscapePath: false,
        credentials: options.credentials ?? {
            accessKeyId: process.env.AWS_ACCESS_KEY_ID,
            secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
            sessionToken: process.env.AWS_SESSION_TOKEN
        }
    });
    const signed = await signer.presign(request, {
        expiresIn: UPLOAD_URL_SECONDS,
        signableHeaders: new Set(["content-type"]),
        unsignableHeaders: new Set(["x-amz-content-sha256"]),
        unhoistableHeaders: new Set(["x-amz-content-sha256"]),
        ...(options.signingDate ? { signingDate: options.signingDate } : {})
    });
    const query = new URLSearchParams(signed.query).toString();
    return {
        uploadUrl: `https://${hostname}/${key}?${query}`,
        url: publicMediaUrl(bucket, region, key),
        key,
        contentType: body.contentType,
        expiresIn: UPLOAD_URL_SECONDS
    };
}

module.exports = { createUploadUrl, validateUploadRequest, MEDIA_TYPES, MAX_UPLOAD_BYTES, MAX_VIDEO_BYTES };

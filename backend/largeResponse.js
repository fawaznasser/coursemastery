// Hands oversized JSON responses to the browser through S3, served back
// through this same API (GET /courses-cache-gz/{key}), gzip-compressed.
//
// Lambda can return at most 6 MB, and API Gateway's proxy format escapes the
// body again, so a ~6 MB course list no longer fits. When a body is too big,
// it is gzip-compressed (about 5-6x smaller), saved to a private S3 bucket,
// and the browser is redirected (303) to /courses-cache-gz/<id>.json.gz on this
// API, which API Gateway reads straight from the bucket and sends with
// "Content-Encoding: gzip", so the browser unpacks it by itself. API Gateway's
// 10 MB limit then applies to the compressed size (roughly 50+ MB of JSON). The redirect stays on the API's own domain,
// so the website's Content-Security-Policy and login header keep working, and
// fetch() follows it on its own: the site gets exactly the same JSON as before.
//
// Needs: env COURSES_CACHE_BUCKET, s3:PutObject on it, and the
// /courses-cache-gz/{key} route ("application/gzip" in binaryMediaTypes). Without the env var, outside API Gateway, or if
// the upload fails, it returns null and the caller responds directly as before.
//
// This file was first added by hand to the deployed Lambda on 2026-12-14
// (bucket, env var and API route were also set up by hand, not in template.yaml).
const { SignatureV4 } = require("@smithy/signature-v4");
const { HttpRequest } = require("@smithy/protocol-http");
const { Sha256 } = require("@aws-crypto/sha256-js");
const { randomUUID } = require("node:crypto");
const { gzipSync } = require("node:zlib");

const DIRECT_LIMIT_BYTES = Number(process.env.DIRECT_RESPONSE_LIMIT_BYTES || 4_500_000);

function signer(region) {
    return new SignatureV4({
        service: "s3",
        region,
        sha256: Sha256,
        uriEscapePath: false,
        credentials: {
            accessKeyId: process.env.AWS_ACCESS_KEY_ID,
            secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
            sessionToken: process.env.AWS_SESSION_TOKEN
        }
    });
}

async function putObject({ bucket, region, key, body, fetchImpl }) {
    const hostname = `${bucket}.s3.${region}.amazonaws.com`;
    const path = `/${key}`;
    const request = new HttpRequest({
        method: "PUT",
        protocol: "https:",
        hostname,
        path,
        headers: {
            host: hostname,
            "content-type": "application/gzip",
            "x-amz-content-sha256": "UNSIGNED-PAYLOAD"
        },
        body
    });
    const signed = await signer(region).sign(request);
    const headers = { ...signed.headers };
    delete headers.host;
    const res = await fetchImpl(`https://${hostname}${path}`, { method: "PUT", headers, body });
    if (!res.ok) {
        throw new Error(`S3 PUT failed: ${res.status} ${(await res.text()).slice(0, 300)}`);
    }
}

function cacheUrl(event, fileName) {
    const ctx = event?.requestContext || {};
    if (!ctx.domainName || !ctx.stage) return null;
    return `https://${ctx.domainName}/${ctx.stage}/courses-cache-gz/${fileName}`;
}

async function handOffIfTooLarge(event, body, headers, options = {}) {
    const bucket = options.bucket ?? process.env.COURSES_CACHE_BUCKET;
    const region = options.region ?? process.env.AWS_REGION ?? "eu-central-1";
    const limit = options.limit ?? DIRECT_LIMIT_BYTES;
    const fetchImpl = options.fetchImpl ?? fetch;

    if (!bucket || Buffer.byteLength(body, "utf8") <= limit) return null;

    const fileName = `${randomUUID()}.json.gz`;
    const location = cacheUrl(event, fileName);
    if (!location) return null;

    try {
        const compressed = gzipSync(Buffer.from(body, "utf8"));
        await putObject({ bucket, region, key: `courses/${fileName}`, body: compressed, fetchImpl });
        return {
            statusCode: 303,
            headers: { ...headers, Location: location, "Cache-Control": "no-store" },
            body: ""
        };
    } catch (err) {
        console.error("LARGE RESPONSE HANDOFF FAILED, sending directly:", err);
        return null;
    }
}

module.exports = { handOffIfTooLarge, DIRECT_LIMIT_BYTES };

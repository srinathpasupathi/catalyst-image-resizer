'use strict';

const crypto = require('node:crypto');
const { connect } = require('./lib/catalyst');
const { ApiError } = require('./lib/errors');
const { upload, getImage, deleteImage } = require('./lib/service');
const { MAX_FILE_BYTES, REQUEST_MS } = require('./lib/settings');

module.exports = async (req, res) => {
  const deadline = Date.now() + REQUEST_MS;
  try {
    await inTime(route(req, res, deadline), deadline);
  } catch (error) {
    if (error instanceof ApiError) return sendJson(res, error.status, { error: { code: error.code, message: error.message } });
    // Log these fields by name and nothing else. The whole error can hold request headers.
    console.error('image_resizer failed', { statusCode: error?.statusCode, code: error?.code, message: error?.message });
    return sendJson(res, 500, { error: { code: 'internal', message: 'The request failed. You can send it again.' } });
  }
};

async function route(req, res, deadline) {
  const path = new URL(req.url, 'http://localhost').pathname.replace(/\/+$/, '');
  const store = () => connect(req, process.env.STRATUS_BUCKET);

  if (path === '/images' && req.method === 'POST') {
    requireKey(req);
    const result = await upload(() => readFile(req), await store(), { deadline });
    return sendJson(res, result.created ? 201 : 200, result);
  }

  const one = /^\/images\/([0-9a-f]{64})$/.exec(path);
  if (one && req.method === 'DELETE') {
    requireKey(req);
    return sendJson(res, 200, await deleteImage(one[1], await store()));
  }

  // Open to everyone who knows the id, so it works in <img src="...">.
  const copy = /^\/images\/([0-9a-f]{64})\/(\d{1,5})\.([a-z]{3,4})$/.exec(path);
  if (copy && req.method === 'GET') {
    const [, id, size, format] = copy;
    const { image, contentType, source } = await getImage({ id, size: Number(size), format }, await store(), { deadline });
    if (res.headersSent) return undefined; // too late, the caller already has an answer
    res.writeHead(200, {
      'content-type': contentType,
      'content-length': image.length,
      'cache-control': 'public, max-age=86400',
      'x-content-type-options': 'nosniff',
      'x-image-source': source,
    });
    return res.end(image);
  }
  throw new ApiError(404, 'no_route', 'Use POST /images, GET /images/{id}/{size}.{format} or DELETE /images/{id}.');
}

function requireKey(req) {
  const digest = (value) => crypto.createHash('sha256').update(value).digest();
  const given = req.headers['x-api-key'];
  const expected = process.env.IMAGE_API_KEY;
  // An unset key closes these routes. It never opens them.
  if (typeof given !== 'string' || !expected || !crypto.timingSafeEqual(digest(given), digest(expected))) {
    throw new ApiError(401, 'unauthorized', 'Send a valid x-api-key header.');
  }
}

async function readFile(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size <= MAX_FILE_BYTES) chunks.push(chunk); // Read on without keeping it, so the caller gets the answer.
    else chunks.length = 0;
  }
  if (size > MAX_FILE_BYTES) throw new ApiError(413, 'too_large', `The file must be ${MAX_FILE_BYTES / 1024 / 1024} MB or smaller.`);
  return Buffer.concat(chunks);
}

/** The SDK calls have no timeout of their own. */
async function inTime(work, deadline) {
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new ApiError(504, 'timeout', 'This took too long. Try again.')), deadline - Date.now());
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

function sendJson(res, status, body) {
  if (res.headersSent) return;
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

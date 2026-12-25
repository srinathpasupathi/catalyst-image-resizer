'use strict';
const http = require('node:http');
const { installFakeHttps, CATALYST_HEADERS } = require('./fake-https');

const KEY = 'test-only-key';
const BUCKET_HOST = 'test-bucket-development.zohostratus.com';

/**
 * Runs the real function and the real @zcatalyst packages. Only the network below them is
 * replaced by a small stand-in for Stratus. It is not Stratus: a pass here says nothing
 * about the live service. Like the real one, it answers a delete at once, but the object stays
 * readable until finishDeletes() is called.
 * hook(call) runs before each call: return { status } or { drop: true } to answer instead,
 * or { dropAfter: true } to do the work and then lose the answer.
 */
async function startService() {
  const objects = new Map(); // key -> { body, type }
  const scheduled = new Map(); // key -> the object that will go
  const finishDeletes = () => {
    // What was written after the delete stays.
    for (const [key, object] of scheduled) if (objects.get(key) === object) objects.delete(key);
    scheduled.clear();
  };
  const service = { objects, finishDeletes, hook: () => undefined };
  const fake = installFakeHttps((call) => {
    const instead = service.hook(call);
    if (instead && !instead.dropAfter) return instead;
    const answer = stratus(objects, scheduled, call);
    return instead ? { drop: true } : answer;
  });
  process.env.IMAGE_API_KEY = KEY;
  process.env.STRATUS_BUCKET = 'test-bucket';
  const server = http.createServer(require('../functions/image_resizer'));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}`;

  service.calls = fake.calls;
  service.call = async (method, path, { body, key } = {}) => {
    const response = await fetch(url + path, { method, body, headers: { ...CATALYST_HEADERS, ...(key ? { 'x-api-key': key } : {}) } });
    const bytes = Buffer.from(await response.arrayBuffer());
    const json = response.headers.get('content-type')?.startsWith('application/json') ? JSON.parse(bytes) : undefined;
    return { status: response.status, headers: response.headers, bytes, json };
  };
  service.upload = (body, key = KEY) => service.call('POST', '/images', { body, key });
  service.stop = async () => {
    fake.restore();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  };
  return service;
}

function stratus(objects, scheduled, { method, host, path, query, headers, body }) {
  if (path.endsWith('/bucket/signature')) return { body: { data: { signature: 'sig=abc', expiry_time: Date.now() + 600000 } } };
  if (host === BUCKET_HOST) {
    const key = decodeURI(path).replace('/_signed/', '');
    if (method === 'GET') {
      if (!objects.has(key)) return { status: 404, body: { code: 'key_not_found' } };
      const { body: stored } = objects.get(key);
      if (!headers.range) return { body: stored };
      return stored.length ? { status: 206, body: stored.subarray(0, 1) } : { status: 416, body: Buffer.alloc(0) };
    }
    if (method === 'PUT') {
      if (objects.has(key) && headers.overwrite !== 'true') return { status: 409, body: { code: 'key_already_exists' } };
      objects.set(key, { body, type: headers['content-type'] });
      return { body: Buffer.alloc(0) };
    }
  }
  if (path.endsWith('/bucket/object') && method === 'PUT') {
    const keys = JSON.parse(body).objects.map(({ key }) => key).filter((key) => objects.has(key));
    if (!keys.length) return { status: 400, body: { data: { error_code: 'INVALID_INPUT', message: 'No such object' } } };
    for (const key of keys) scheduled.set(key, objects.get(key));
    return { body: { data: { message: 'Object Deletion scheduled.' } } };
  }
  throw new Error(`The fake does not know ${method} ${host}${path}`);
}

module.exports = { startService, KEY };

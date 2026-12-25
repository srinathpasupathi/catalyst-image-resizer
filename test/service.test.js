'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { startService, KEY } = require('./helpers');
const { make, open, pixel, near, RED, BLUE } = require('./pictures');

async function start(t) {
  const service = await startService();
  t.after(service.stop);
  return service;
}

test('upload, resize once, then reuse the stored copy', async (t) => {
  const service = await start(t);
  const file = await make('jpg', 1200, 600);
  const added = await service.upload(file);
  assert.equal(added.status, 201);
  const { id, type } = added.json;
  assert.match(id, /^[0-9a-f]{64}$/);
  assert.equal(type, 'jpg');
  assert.deepEqual(service.objects.get(`images/${id}/original`), { body: file, type: 'image/jpeg' });

  const first = await service.call('GET', `/images/${id}/480.webp`); // no key needed
  assert.equal(first.status, 200);
  assert.equal(first.headers.get('content-type'), 'image/webp');
  assert.equal(first.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(first.headers.get('x-image-source'), 'resized');
  const picture = await open('webp', first.bytes);
  assert.deepEqual([picture.width, picture.height], [480, 240]);
  assert.ok(near(pixel(picture, 20, 120), RED));
  assert.ok(near(pixel(picture, 460, 120), BLUE));

  service.calls.length = 0;
  const second = await service.call('GET', `/images/${id}/480.webp`);
  assert.equal(second.headers.get('x-image-source'), 'stored');
  assert.deepEqual(second.bytes, first.bytes);
  assert.equal(service.calls.some((call) => call.path.endsWith('/original')), false);
});

test('every input type becomes every output format, and small images are not enlarged', async (t) => {
  const service = await start(t);
  for (const input of ['jpg', 'png', 'webp']) {
    const { json } = await service.upload(await make(input, 300, 100));
    for (const output of ['jpg', 'png', 'webp']) {
      const { status, bytes } = await service.call('GET', `/images/${json.id}/960.${output}`);
      assert.equal(status, 200, `${input} to ${output}`);
      const picture = await open(output, bytes);
      assert.deepEqual([picture.width, picture.height], [300, 100]);
      assert.ok(near(pixel(picture, 10, 50), RED), `${input} to ${output}`);
    }
  }
});

test('only the listed sizes and formats exist, and nothing is read for others', async (t) => {
  const service = await start(t);
  const { json } = await service.upload(await make('png'));
  service.calls.length = 0;
  for (const name of ['481.webp', '0.webp', '99999.png', '480.gif', '480.exe']) {
    const { status, json: answer } = await service.call('GET', `/images/${json.id}/${name}`);
    assert.equal(status, 400, name);
    assert.equal(answer.error.code, 'unknown_size');
  }
  for (const path of ['/images', '/', `/images/${json.id}/original`, `/images/${json.id.toUpperCase()}/480.webp`, `/images/${'../'.repeat(3)}480.webp`, `/images/${json.id}/480.webp/x`]) {
    assert.equal((await service.call('GET', path)).status, 404, path);
  }
  assert.equal(service.calls.length, 0);
});

test('an unknown id is a 404 and starts no work', async (t) => {
  const service = await start(t);
  const { status, json } = await service.call('GET', `/images/${'0'.repeat(64)}/480.webp`);
  assert.equal(status, 404);
  assert.equal(json.error.code, 'not_found');
  assert.equal(service.objects.size, 0);
});

test('upload and delete need the key, and an unset key opens nothing', async (t) => {
  const service = await start(t);
  const file = await make('png');
  const { json } = await service.upload(file);
  service.calls.length = 0;
  for (const key of [undefined, 'wrong']) {
    assert.equal((await service.call('POST', '/images', { body: file, key })).status, 401);
    assert.equal((await service.call('DELETE', `/images/${json.id}`, { key })).status, 401);
  }
  delete process.env.IMAGE_API_KEY;
  assert.equal((await service.call('DELETE', `/images/${json.id}`, { key: 'undefined' })).status, 401);
  assert.equal(service.calls.length, 0);
});

test('a file over 10 MB is refused', async (t) => {
  const service = await start(t);
  const { status, json } = await service.upload(Buffer.alloc(10 * 1024 * 1024 + 1));
  assert.equal(status, 413);
  assert.equal(json.error.code, 'too_large');
  assert.equal(service.calls.length, 0);
});

test('a file that cannot be decoded is never stored', async (t) => {
  const service = await start(t);
  const file = await make('png');
  file.fill(0xaa, 50, file.length - 20); // header and end stay correct
  const { status } = await service.upload(file);
  assert.equal(status, 422);
  assert.equal(service.objects.size, 0);
});

test('the same file again is the same image', async (t) => {
  const service = await start(t);
  const file = await make('webp');
  const first = await service.upload(file);
  const second = await service.upload(file);
  assert.equal(second.status, 200);
  assert.equal(second.json.created, false);
  assert.equal(second.json.id, first.json.id);
  assert.equal(service.objects.size, 2);
});

test('after a lost answer from Stratus, the caller can send the file again', async (t) => {
  const service = await start(t);
  t.mock.method(console, 'error', () => {});
  const file = await make('png');
  service.hook = (call) => (call.method === 'PUT' && call.path.endsWith('/original') ? { dropAfter: true } : undefined);
  assert.equal((await service.upload(file)).status, 500);
  service.hook = () => undefined;
  const { status, json } = await service.upload(file);
  assert.deepEqual([status, json.created], [200, false]);
  assert.equal((await service.call('GET', `/images/${json.id}/160.webp`)).status, 200);
});

test('overlapping first requests get the same picture, and one of them does the work', async (t) => {
  const service = await start(t);
  const { json } = await service.upload(await make('jpg', 1000, 500));
  service.calls.length = 0;
  const answers = await Promise.all(Array.from({ length: 8 }, () => service.call('GET', `/images/${json.id}/480.png`)));
  for (const { status, bytes } of answers) {
    assert.equal(status, 200);
    assert.deepEqual(bytes, answers[0].bytes);
  }
  assert.equal(answers.filter((a) => a.headers.get('x-image-source') === 'resized').length, 1);
  assert.equal(service.calls.filter((c) => c.path.endsWith('/original') && !c.headers.range).length, 1, 'a large file is in memory once');
});

test('delete removes the original and every copy', async (t) => {
  const service = await start(t);
  const { json } = await service.upload(await make('png'));
  await service.call('GET', `/images/${json.id}/480.jpg`);
  const gone = await service.call('DELETE', `/images/${json.id}`, { key: KEY });
  assert.deepEqual([gone.status, gone.json], [200, { deleted: 3 }]);
  // Stratus has not deleted anything yet, but there is nothing left to see.
  assert.deepEqual([...service.objects.values()].map(({ body }) => body.length), [0, 0, 0]);
  for (const name of ['160.webp', '480.jpg', '960.png']) assert.equal((await service.call('GET', `/images/${json.id}/${name}`)).status, 404);
  assert.deepEqual((await service.call('DELETE', `/images/${json.id}`, { key: KEY })).json, { deleted: 0 });
  service.finishDeletes();
  assert.equal(service.objects.size, 0);
  assert.deepEqual((await service.call('DELETE', `/images/${json.id}`, { key: KEY })).json, { deleted: 0 });
});

test('an image can come back right after its delete', async (t) => {
  const service = await start(t);
  const file = await make('png');
  const { json } = await service.upload(file);
  await service.call('DELETE', `/images/${json.id}`, { key: KEY });
  assert.deepEqual([(await service.upload(file)).status], [201]);
  service.finishDeletes(); // the delete from before arrives late
  assert.equal((await service.call('GET', `/images/${json.id}/160.webp`)).headers.get('x-image-source'), 'stored');
  assert.equal((await service.call('GET', `/images/${json.id}/480.webp`)).status, 200);
});

test('a delete that Stratus refuses is an error, the image is gone, and a second try cleans up', async (t) => {
  const service = await start(t);
  t.mock.method(console, 'error', () => {});
  const { json } = await service.upload(await make('png'));
  service.hook = (call) => (call.path.endsWith('/bucket/object') ? { status: 500 } : undefined);
  assert.equal((await service.call('DELETE', `/images/${json.id}`, { key: KEY })).status, 500);
  service.hook = () => undefined;
  assert.equal((await service.call('GET', `/images/${json.id}/480.webp`)).status, 404);
  assert.equal((await service.call('DELETE', `/images/${json.id}`, { key: KEY })).status, 200);
  service.finishDeletes();
  assert.equal(service.objects.size, 0);
});

test('a delete during a resize leaves no copy behind', async (t) => {
  const service = await start(t);
  const { json } = await service.upload(await make('png'));
  // The delete has answered just before the new copy is saved.
  let deleted;
  service.hook = (call) => {
    if (call.method !== 'PUT' || !call.path.endsWith('/v1-960.webp') || deleted) return;
    deleted = true;
    for (const object of service.objects.values()) object.body = Buffer.alloc(0);
  };
  assert.equal((await service.call('GET', `/images/${json.id}/960.webp`)).status, 404);
  assert.ok(deleted);
  assert.ok([...service.objects.values()].every(({ body }) => body.length === 0));
});

test('a delete during an upload leaves no copy without its original', async (t) => {
  const service = await start(t);
  let puts = 0;
  // The delete is complete just before the upload stores its second object.
  service.hook = (call) => {
    if (call.method === 'PUT' && call.path.includes('/_signed/') && ++puts === 2) service.objects.clear();
  };
  const { json } = await service.upload(await make('png'));
  assert.equal(puts, 2);
  assert.ok(service.objects.has(`images/${json.id}/original`), 'a copy is left that nobody knows about');
});

test('a delete that may not look at the bucket fails instead of reporting success', async (t) => {
  const service = await start(t);
  t.mock.method(console, 'error', () => {});
  const { json } = await service.upload(await make('png'));
  service.hook = (call) => (call.method === 'GET' && call.path.includes('/_signed/') ? { status: 403 } : undefined);
  assert.equal((await service.call('DELETE', `/images/${json.id}`, { key: KEY })).status, 500);
  assert.deepEqual([...service.objects.values()].filter(({ body }) => body.length).length, 2);
});

test('an id in capital letters is not the same id', async (t) => {
  const service = await start(t);
  const { json } = await service.upload(await make('png'));
  service.calls.length = 0;
  assert.equal(json.id, json.id.toLowerCase());
  assert.equal((await service.call('GET', `/images/${json.id.toUpperCase()}/160.webp`)).status, 404);
  assert.equal((await service.call('DELETE', `/images/${json.id.toUpperCase()}`, { key: KEY })).status, 404);
  assert.equal(service.calls.length, 0);
});

test('a permission problem is a 500, not a missing image, and the log holds no headers', async (t) => {
  const service = await start(t);
  const log = t.mock.method(console, 'error', () => {});
  service.hook = (call) => (call.path.includes('/_signed/') ? { status: 403, body: { code: 'access_forbidden' } } : undefined);
  const { status, json } = await service.call('GET', `/images/${'a'.repeat(64)}/480.webp`);
  assert.equal(status, 500);
  assert.equal(json.error.code, 'internal');
  assert.deepEqual(Object.keys(log.mock.calls[0].arguments[1]), ['statusCode', 'code', 'message']);
  assert.ok(!JSON.stringify(log.mock.calls).includes('test-admin-token'));
});

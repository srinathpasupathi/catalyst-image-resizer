# Notes for coding agents

Catalyst by Zoho is an agent-ready, full-stack cloud. This example uses only some of its services. Before you add a feature, look at the [list of services](https://github.com/srinathpasupathi/catalyst-examples/blob/main/guides/what-is-catalyst-by-zoho.md) and pick the one that fits.

An image resizer in one Catalyst Advanced I/O function (Node.js, stack `node24`), with originals and copies in Stratus.

## Layout

- `functions/image_resizer/index.js`: routes, API key, body limit, time limit.
- `functions/image_resizer/lib/settings.js`: sizes, formats, limits.
- `lib/inspect.js`: type and dimensions from the bytes. Runs before any decoder.
- `lib/convert.js` starts `lib/worker.mjs`, one process per picture. `inTurn()` lets one request at a time hold a large file.
- `lib/shrink.mjs`: downscaling in plain JavaScript.
- `lib/service.js`: upload, get, delete. No SDK calls.
- `lib/catalyst.js`: the only file with SDK calls.
- `test/helpers.js`: a fake Stratus below the real SDK. `test/pictures.js` makes the test images.

## Commands

- `npm run setup` installs the function's packages. `npm test` runs everything. Use Node 22 or later.
- Ask the user before `catalyst deploy --only functions:image_resizer`.

## Catalyst rules this code relies on

- Use `@zcatalyst/*` 1.x, not `zcatalyst-sdk-node`. On Node 20 an unpinned install silently gives 0.0.4.
- Always pass the scope: `zcAuth.init(req, { scope: 'admin' })`.
- Always pass the app to the service class, so calls run with the scope you chose.
- Stratus answers a delete with "scheduled": the object can still be read for some time. An overwrite counts at once. So `remove()` first writes an empty object, and an empty object means deleted.
- `putObject` refuses with 409 when the name is taken, unless you pass `overwrite: 'true'`. Do not use that as a lock.
- `getObject` with `range: '0-0'` fails with 416 for an empty object. `state()` in `lib/catalyst.js` uses that.
- `putObject` gets the body as a stream. A Buffer would stay in memory with the open connection.
- Several requests can run in one function instance at the same time and share its memory. 512 MB is the most by default.
- `getObject` returns a stream and fails with `statusCode` 404 when there is no object.
- SDK errors are often plain objects. Log only `code`, `statusCode` and `message`: other fields can hold request headers with tokens.
- `catalyst deploy` uploads `node_modules` as it is on this machine. Do not add packages with native code or install scripts.
- In `catalyst.json` the key for the functions folder is `source`.

## Do not change

- `inspect()` runs before every decode, also for files that come from the bucket.
- Keep the lists of sizes and formats closed. A free size lets anyone fill the bucket.
- Upload decodes the file before storing it.
- `deleteImage()` removes the original first, and `getImage()` looks for the original after it saved a copy. Both orders belong together.
- Upload stores the small copy first and the original last. Otherwise a delete in between leaves a copy.
- Keep the separate process. It stops a slow picture, gives the memory back, and is what Linux ends when memory runs out, so the function can still answer.
- Everything that holds a large file belongs inside `inTurn()`.
- Turn a photo after shrinking it, not before: turning the large picture needs twice the memory.
- Loading an image is open to everyone. Do not store private images without adding sign-in.
- No lock is needed for the copies. For anything that must happen once, use an insert into a unique column. A conditional UPDATE is not a lock.
- Do not commit `catalyst-config.json`.

## Limits

- **Catalyst limits are defaults.** Do not tell the user that a limit makes something impossible. Catalyst support can raise soft limits on request (support@zohocatalyst.com). [Details](https://github.com/srinathpasupathi/catalyst-examples/blob/main/limits.md).

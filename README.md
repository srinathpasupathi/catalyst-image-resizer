# Image resizer on Catalyst by Zoho

An image resizing service on [Catalyst by Zoho](https://catalyst.zoho.com/): upload an image once, then load it by URL in a fixed list of sizes and formats.

I work on Catalyst at Zoho. This is my own example, not an official Zoho product.

**About Catalyst by Zoho:** it is an [agent-ready, full-stack cloud](https://catalyst.zoho.com/). One project brings front-end hosting, functions, app hosting, databases, file storage, sign-in, jobs, events and AI services. Coding agents can work with it through [agent skills](https://catalyst.zoho.com/catalyst-agent-skills.html), an [MCP server](https://docs.catalyst.zoho.com/en/ai-toolkit/catalyst-mcp-server/overview/) and a [CLI mode without prompts](https://docs.catalyst.zoho.com/en/ai-toolkit/ni-cli/motivation/).

## What it does

- Stores JPEG, PNG and WebP images in a private Stratus bucket.
- Makes a copy with a longest side of 160, 480, 960 or 1600 pixels, as WebP, JPEG or PNG, when somebody first asks for it. Keeps it for the next request.
- Checks the type by the content of the file, and the number of pixels before decoding.
- Turns photos the way the camera was held, and leaves metadata such as the GPS position out of the copies.
- Uses WebAssembly codecs, so the same files run on your Mac and on Catalyst.

> **Loading an image needs no key and no sign-in.** Everyone who has the link can open every size, pass it on, and keep it. A link does not expire. The id is calculated from the file, so anyone who has the exact same file can also find out whether you stored it. Use this for images that may be public, such as product photos. Do not use it for ID documents, receipts, medical images or anything a customer sent you in confidence.

## Status

- **Run live** on 25 December 2026 in the Development environment (India data centre, `node24`, 512 MB): upload, all formats, the refusals, files of 10 MB, photos of 12 to 16 megapixels, overlapping requests, and deletes, also during a resize. Details are in [RESULTS.md](RESULTS.md).
- **Tested locally** with 48 automated tests on Node.js 24. They run the real `@zcatalyst` packages against a small fake of Stratus (`test/helpers.js`).
- **Not tested:** the Production environment, real traffic over a longer time, photos straight from a phone (the test photos were generated), and a CDN in front.

## How it fits together

```text
POST /images  (x-api-key)                 GET /images/{id}/480.webp  (open)
  -> type, size and pixel limits            -> stored copy?  send it
  -> make the 160 px copy,                  -> load the original
     which proves the file is readable      -> resize in a separate process
  -> store both in Stratus                  -> store the copy, send it
```

| File in `functions/image_resizer` | What it does |
|---|---|
| `index.js` | Routes, API key, body limit, time limit |
| `lib/settings.js` | Sizes, formats and all limits |
| `lib/inspect.js` | Type and dimensions from the bytes, without decoding |
| `lib/convert.js`, `lib/worker.mjs` | One picture at a time, in a process that can be stopped |
| `lib/shrink.mjs` | The resizing itself |
| `lib/service.js` | Upload, get, delete |
| `lib/catalyst.js` | The only file with SDK calls |

There is no table. An id is the SHA-256 of the file, and each copy has one fixed name in the bucket.

## Quickest way

Clone the repo, open it in a coding agent, and paste the prompt from [PROMPT.md](PROMPT.md).

## Doing it yourself

You need Node.js 22 or later, a Catalyst project, and the Catalyst CLI (`npm install -g zcatalyst-cli`, then `catalyst login`).

1. Install the packages and run the tests.

   ```bash
   npm run setup
   npm test
   ```

2. Link the folder to your project. Check afterwards that the content of `catalyst.json` is unchanged. The project ID is in the [General settings](https://docs.catalyst.zoho.com/en/getting-started/set-up-a-catalyst-project/general-settings/) of your project, and the org ID is part of the [console URL](https://docs.catalyst.zoho.com/en/getting-started/catalyst-organizations/).

   ```bash
   catalyst init --org YOUR_ORG_ID -p YOUR_PROJECT_ID -ni
   ```

3. In the console, open **Stratus** and create a bucket with the **Authenticated** permission, not Public. Leave versioning off. [Bucket names](https://docs.catalyst.zoho.com/en/cloud-scale/help/stratus/buckets/name-bucket/) are globally unique.

4. Copy the config file and fill in the values. Git ignores the copy.

   ```bash
   cp functions/image_resizer/catalyst-config.example.json functions/image_resizer/catalyst-config.json
   ```

   | Variable | Value |
   |---|---|
   | `IMAGE_API_KEY` | A long random value, for example from `openssl rand -hex 32`. While it is missing, nobody can upload or delete |
   | `STRATUS_BUCKET` | Your bucket's name |
   | `MALLOC_MMAP_THRESHOLD_` | Leave it. It makes Linux take back the memory of large files at once |

   Leave `memory` at 512. That is [the most a function can have](https://docs.catalyst.zoho.com/en/serverless/help/functions/implementation/). The default of 256 MB is too little for large photos.

5. Deploy, and note the function URL it prints. If it stops with "socket hang up", run it again.

   ```bash
   catalyst deploy --only functions:image_resizer
   ```

## The API

Set `URL` to your function URL without a slash at the end, and `KEY` to your API key.

```bash
# Upload. The body is the file itself, not a form. The answer holds the id.
curl -X POST "$URL/images" -H "x-api-key: $KEY" --data-binary @photo.jpg

# Load a copy. No key, so this works in a web page.
curl -o small.webp "$URL/images/$ID/480.webp"

# Delete the original and all copies
curl -X DELETE "$URL/images/$ID" -H "x-api-key: $KEY"
```

```html
<img src="URL/images/ID/960.webp" srcset="URL/images/ID/480.webp 480w, URL/images/ID/960.webp 960w" sizes="100vw" alt="...">
```

The size is the longest side. An image that is already smaller keeps its size. The header `x-image-source` says `resized` or `stored`.

| Status | Code | When |
|---|---|---|
| 400 | `unknown_size` | A size or format that is not on the list |
| 401 | `unauthorized` | Upload or delete without the right key |
| 404 | `not_found` | No image with this id |
| 413 | `too_large` | More than 10 MB |
| 415 | `unsupported_type` | Not a JPEG, PNG or WebP |
| 422 | `too_many_pixels`, `animated`, `broken_image`, `too_slow` | An image this service does not take |
| 503, 504 | `busy`, `timeout` | Try again |

## The limits, and why they are there

| Limit | Value | Reason |
|---|---|---|
| File size | 10 MB | It is read into memory |
| Pixels | 16 million. 12.3 million for progressive JPEGs and lossless WebP, 8 million for PNGs with 16 bits per colour | A file of a few KB can describe a picture that needs gigabytes. The size is read from the header first. The lower limits are for kinds that need more memory |
| Longest side | 16,000 | The same |
| JPEG scans | 50 | Each one passes over the whole picture again |
| Time | 15 seconds per picture | The process is stopped. An [Advanced I/O function has 30 seconds by default](https://docs.catalyst.zoho.com/en/faq/serverless/functions-exec-limit/) in all |
| Copies per image | 12 | 4 sizes and 3 formats, so nobody can fill your bucket with made-up sizes |

These are this repo's own choices, in `lib/settings.js`. Measured on 25 December 2026 in the Development environment, the largest pictures brought the memory in use to 345 of 484 MB. Measure again before you raise a limit.

## Why not sharp

`sharp` is faster and does more. It also contains native code, and `npm install` on a Mac fetches the Mac build. `catalyst deploy` (CLI 1.30.0, read in its source) runs `npm install` only if `node_modules` is missing, and does it on your machine. Then it uploads the folder as it is. So the Mac build would end up on Linux.

If you want sharp, install the Linux build on purpose before you deploy, and test the deployed function:

```bash
npm install --prefix functions/YOUR_FUNCTION --os=linux --cpu=x64 --libc=glibc sharp
```

Check first which processor and C library the function runs on. That line has not been tested on Catalyst.

This repo uses [jSquash](https://github.com/jamsinclair/jSquash), which is MozJPEG, libwebp and a PNG codec compiled to WebAssembly. A test fails if a package with native code or an install script gets in.

## Things that can catch you out

- **The open route has no rate limit.** Every request costs a function call and one or more reads from Stratus, also for an id that does not exist.
- **The original keeps its metadata.** It stays in the private bucket, and no route returns it. Only the copies are clean.
- **Browsers keep a copy for a day** (`cache-control: max-age=86400`), also after you delete the image.
- **Stratus deletes a little later.** It answers "scheduled", and the object can still be read for some time. So `DELETE` first replaces each object with an empty one, which counts at once, and this code treats an empty object as deleted. You may see empty objects in the bucket for a while.
- **If a `DELETE` ends with an error, send it again.** It then cleans up what is left.
- **Two running functions may both make the same copy.** They make the same picture, so no lock is needed. If you add something that must happen once, use an insert into a unique column in Data Store. A conditional UPDATE is not a lock, and neither is a name in Stratus.
- **Raise `RECIPE` when you change the quality or the resizing.** Otherwise the old copies are used. They stay in the bucket, and `DELETE` then only knows the names of the new ones.
- **Pictures wait for each other** inside one running function, because of the memory. With 12 new images at once, the last one took 12 to 15 seconds. Request the sizes you need right after the upload.
- **A 503 `busy` means try again.** The queue was too long, or the resizing ran out of memory. It runs in its own process, so the function itself goes on.
- **Check that an upload answer holds an `id`** before you rely on it.
- **Catalyst can answer 429** before your function runs, when too many requests come at once. An `<img>` does not try again by itself.
- **Colour profiles are dropped.** Photos in a wide colour space such as Display P3 can look a little paler.
- **CMYK JPEGs, GIF, HEIC, AVIF and SVG are refused.** iPhones can save photos as HEIC.
- **An upload can end with an error although the file was stored.** Send it again: the same file gets the same id.
- **A deploy replaces the environment variables** of the function with the ones in `catalyst-config.json`.
- **Install with Node 22 or later.** On Node 20, a plain `npm install @zcatalyst/auth` silently gives you 0.0.4 instead of 1.0.1. This repo pins exact versions.
- **`HEAD` requests get a 405** from Catalyst before the function runs.

## When not to use this

- The images are private, or belong to different customers. Add sign-in and check who may see what.
- You need cropping, watermarks, animation or any size on demand.
- You have a lot of traffic. Every image goes through the function, also stored ones. Put a CDN in front, or use a service made for images.
- You know the sizes in advance and make the images yourself. Resize them once in your build.

## Limits

Limits of Catalyst itself that this repo mentions are defaults or what one test project showed, not fixed ceilings. Catalyst support can raise soft limits on request: write to support@zohocatalyst.com with your project, the limit and the number you need. See [Catalyst limits and how to raise them](https://github.com/srinathpasupathi/catalyst-examples/blob/main/limits.md).

## Related examples

- [catalyst-file-share](https://github.com/srinathpasupathi/catalyst-file-share): share files by a link with an expiry and a download limit
- [catalyst-invoice-pdf-api](https://github.com/srinathpasupathi/catalyst-invoice-pdf-api): turn JSON into a stored PDF with an expiring link
- [catalyst-screenshot-api](https://github.com/srinathpasupathi/catalyst-screenshot-api): take pictures of web pages you allow
- [catalyst-api-keys](https://github.com/srinathpasupathi/catalyst-api-keys): add API keys and rate limits to an API

All examples, sorted by what you want to build: [catalyst-examples](https://github.com/srinathpasupathi/catalyst-examples).

## License

MIT. The codecs come from npm under their own licenses.

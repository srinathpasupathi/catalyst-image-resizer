# Test results

What happened when this version ran on a live Catalyst project.

## Setup

| | |
|---|---|
| Test date | 25 December 2026 |
| Catalyst environment | Development |
| Data centre | India |
| Function | Advanced I/O, `node24`, 512 MB |
| Bucket | Private, versioning off |
| Pictures | Generated for the test |

Other tests ran in the same project at the same time. Treat timings and limits as observations, not guarantees. Memory was measured with the same code in a second function that also reported its numbers.

## Main path

```bash
curl -X POST "YOUR_FUNCTION_URL/images" -H "x-api-key: $KEY" --data-binary @photo.jpg
curl -o small.webp "YOUR_FUNCTION_URL/images/$ID/480.webp"
```

| Request | Answer | Time |
|---|---|---|
| Upload of a 16 megapixel WebP, 3 MB | 201 | 1.3 s |
| Upload of exactly 10 MB | 201, stored byte for byte in 3 of 3 checks | 1.5 s |
| The same file again | 200, `created: false` | 0.1 to 0.5 s |
| First request for a size, 16 megapixels | 200, `x-image-source: resized` | 1.2 to 1.6 s |
| The same size again | 200, `stored`, the same bytes | 0.1 to 1.0 s, longest for a PNG of 1.2 MB |

A stored copy arrives like this:

```text
content-type: image/webp
cache-control: public, max-age=86400
x-content-type-options: nosniff, nosniff
x-image-source: stored
```

Catalyst adds its own `nosniff`, so that value shows twice. There was no `content-length`: the answer arrives chunked.

The pictures were also checked by eye: upright, colours right, transparent areas kept in PNG and white in JPEG. A camera name in the metadata of the original was in none of the copies.

## Time and memory for one picture

Longest side 1600, output as PNG, WebP and JPEG. The function has 484 MB in all, and the memory column counts everything in it.

| Picture | Time | Memory in use |
|---|---|---|
| JPEG, 12 megapixels | 1.0 s | 234 MB |
| JPEG, 16 megapixels | 0.9 to 1.0 s | 277 MB |
| JPEG, 16 megapixels, turned, full colour resolution | 1.0 to 1.2 s | 316 MB |
| Progressive JPEG, 12 megapixels, turned, full colour resolution | 1.3 to 1.4 s | 345 MB |
| PNG with transparency, 16 megapixels | 0.9 to 1.6 s | 304 MB |
| JPEG of 10 MB, 12 megapixels | 0.9 to 1.1 s | 290 MB |

## Refused requests

| Request | Answer |
|---|---|
| No key, wrong key | 401 |
| PNG of 641 KB with 15,000 x 15,000 pixels | 422 `too_many_pixels` after 0.2 s |
| JPEG and WebP with 12,000 x 12,000 pixels | 422 `too_many_pixels` |
| PNG with 20,000 x 100 pixels | 422 `too_many_pixels` |
| Progressive JPEG or lossless WebP with 16 megapixels | 422 `too_many_pixels` |
| JPEG that is cut off, CMYK JPEG | 422 `broken_image` |
| GIF, SVG, empty body | 415 |
| 10 MB and one byte, 30 MB | 413 |
| A PNG sent as `image/jpeg` | Taken as PNG |
| Size 500, format `gif` | 400 `unknown_size` |
| Unknown id | 404 |
| The original or a copy directly from the bucket, without the function | 403 |

## At the same moment

| Test | Result |
|---|---|
| 12 first requests for one size of a 10 MB photo, 3 rounds | 2 rounds: one resized, 11 got the stored copy. 1 round: one resized, 11 refused by Catalyst with a 429, while another test was running |
| 12 uploads of 10 MB, 3 rounds | 36 of 36 stored, the slowest after 14.7 s |
| 12 different photos of 10 MB, first request for a size, 6 rounds | 72 of 72 resized, the slowest after 15.4 s |
| 20 uploads of 10 MB, 3 rounds | 15 stored and 5 refused by Catalyst with a 429, every round |

## Delete

| Test | Result |
|---|---|
| Read three sizes again and again for 4 s after a delete, 3 images | 90 of 90 reads got a 404 |
| Delete 0 to 2.2 s after three resizes were started, 7 times over HTTP and 4 times inside one function | No size could be loaded afterwards |
| 81 deletes one after the other, during the overlapping tests | 80 answered with 200, 1 with a 504 `timeout`. The reason is not known. Sending a delete again is safe |
| Delete, upload the same file again, wait 75 s | The image is still there |

Without the empty object that `DELETE` writes first, a deleted object could still be read for a short time, because Stratus schedules deletes.

## Bugs this found

1. **Deleted images could still be loaded,** and a copy made during a delete could stay for good. Now a delete counts at once.
2. **A delete during an upload** could leave the small copy behind. Now the original is stored last.
3. **Large photos ran out of memory.** Turned photos needed twice the memory, and overlapping requests share the memory of one function. Now a photo is turned after it was made smaller, large files wait outside the memory for their turn, and some kinds of files have a lower pixel limit.
4. **Running out of memory stopped the whole function.** Now the resizing has its own process. When Linux stops that one, the caller gets a 503. The live check of this used a test process that filled the memory: it was stopped 3 of 3 times and the function went on. The 503 itself is tested locally.
5. **Stored files stayed in memory** for a while after each upload. Now they are sent as a stream.

## Not tested

- Production environment, and other data centres
- Real traffic over a longer time
- Photos straight from a phone. The test photos were generated, one with the EXIF data of a turned photo
- A CDN in front of the function

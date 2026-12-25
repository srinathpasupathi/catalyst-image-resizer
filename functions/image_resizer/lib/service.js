'use strict';

const crypto = require('node:crypto');
const { convert, inTurn } = require('./convert');
const { ApiError } = require('./errors');
const { inspect } = require('./inspect');
const { SIZES, FORMATS, RECIPE } = require('./settings');

const originalKey = (id) => `images/${id}/original`;
const copyKey = (id, size, format) => `images/${id}/${RECIPE}-${size}.${format}`;
const notFound = () => new ApiError(404, 'not_found', 'There is no such image.');

/**
 * Stores an image. The id is the SHA-256 of the file, so sending the same file again
 * after an error ends at the same object. `readFile` returns the file. It is called when it
 * is this upload's turn, so that waiting uploads don't fill the memory.
 */
function upload(readFile, store, { deadline }) {
  return inTurn(async () => addImage(await readFile(), store, deadline), deadline);
}

async function addImage(file, store, deadline) {
  const { type } = inspect(file);
  const id = crypto.createHash('sha256').update(file).digest('hex');
  const answer = { id, type, sizes: SIZES, formats: Object.keys(FORMATS) };
  if (await store.exists(originalKey(id))) return { created: false, ...answer };

  // Make the smallest copy now. Only a file that really can be decoded is stored,
  // so nobody can make the service try a broken one again and again.
  const [size, format] = [SIZES[0], 'webp'];
  const { image } = await convert(file, { size, format, deadline });
  // The original last: a delete at the same moment then can't leave a copy without its original.
  await store.save(copyKey(id, size, format), image, FORMATS[format]);
  await store.save(originalKey(id), file, FORMATS[type]);
  return { created: true, ...answer };
}

async function getImage({ id, size, format }, store, { deadline }) {
  if (!SIZES.includes(size) || !Object.hasOwn(FORMATS, format)) {
    throw new ApiError(400, 'unknown_size', `Sizes: ${SIZES.join(', ')}. Formats: ${Object.keys(FORMATS).join(', ')}.`);
  }
  const contentType = FORMATS[format];
  const key = copyKey(id, size, format);
  const find = async () => {
    const image = await store.read(key);
    return image && { image, contentType, source: 'stored' };
  };
  // Look again when it is our turn: the request before us may have made the same copy.
  return (await find()) || inTurn(async () => (await find()) || makeCopy({ id, size, format, key, contentType }, store, deadline), deadline);
}

async function makeCopy({ id, size, format, key, contentType }, store, deadline) {
  const original = await store.read(originalKey(id));
  if (!original) throw notFound();
  const { image } = await convert(original, { size, format, deadline });
  // Two running functions may both do this work at the same time. That is harmless, because they
  // make the same picture. So there is no lock here.
  await store.save(key, image, contentType);
  // The image may have been deleted meanwhile. deleteImage() removes the original first,
  // so either it still sees this copy, or we see here that the original is gone.
  if (!(await store.exists(originalKey(id)))) {
    await store.remove([key]);
    throw notFound();
  }
  return { image, contentType, source: 'resized' };
}

async function deleteImage(id, store) {
  const original = await store.remove([originalKey(id)]); // first, see getImage()
  const copies = await store.remove(SIZES.flatMap((size) => Object.keys(FORMATS).map((format) => copyKey(id, size, format))));
  return { deleted: original + copies };
}

module.exports = { upload, getImage, deleteImage };

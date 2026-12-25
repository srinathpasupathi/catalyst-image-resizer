'use strict';

// The only file that talks to Catalyst.

const { Readable } = require('node:stream');
const { zcAuth } = require('@zcatalyst/auth');
const { Stratus } = require('@zcatalyst/stratus');

/**
 * The body as a stream that lets go of it once it is sent. putObject (stratus 1.1.1) does not
 * read the answer, so the connection and what belongs to it stay in memory for a while. With a
 * Buffer, every stored file would stay with it.
 */
function once(body) {
  return new Readable({
    read() {
      this.push(body);
      this.push(null);
      body = null;
    },
  });
}

async function connect(req, bucketName) {
  // Admin scope, because the people who load an image are not signed in, and the bucket is private.
  // index.js and lib/service.js decide what a caller may do.
  const app = await zcAuth.init(req, { scope: 'admin' });
  // Always pass the app to the service class, so calls run with the scope you chose.
  const bucket = new Stratus(app).bucket(bucketName);

  // Stratus deletes objects some time after it has answered. Until then they can still be read.
  // An overwrite counts at once. So remove() first replaces an object with an empty one,
  // and an empty object means "deleted" everywhere in this file.
  const NONE = 'none';
  const EMPTY = 'empty';
  const THERE = 'there';
  async function state(key) {
    try {
      const stream = await bucket.getObject(key, { range: '0-0' }); // one byte is enough
      stream.resume();
      return THERE;
    } catch (error) {
      if (error?.statusCode === 404) return NONE;
      if (error?.statusCode === 416) return EMPTY; // there is no first byte
      throw error;
    }
  }
  // Every key is always used for the same picture, so replacing one does no harm.
  const put = (key, body, contentType) => bucket.putObject(key, body.length ? once(body) : body, {
    contentType, contentLength: String(body.length), overwrite: 'true',
  });

  return {
    exists: async (key) => (await state(key)) === THERE,

    /** The object as a Buffer, or null if there is none. */
    async read(key) {
      let stream;
      try {
        stream = await bucket.getObject(key);
      } catch (error) {
        if (error?.statusCode === 404) return null;
        throw error;
      }
      const chunks = [];
      for await (const chunk of stream) chunks.push(chunk);
      const body = Buffer.concat(chunks);
      return body.length ? body : null;
    },

    save: put,

    /** Deletes the objects that exist and returns how many that were. */
    async remove(keys) {
      const states = await Promise.all(keys.map(state));
      const there = keys.filter((_, i) => states[i] === THERE);
      await Promise.all(there.map((key) => put(key, Buffer.alloc(0), 'application/octet-stream')));
      // Empty ones may be left from an earlier try.
      const objects = keys.filter((_, i) => states[i] !== NONE).map((key) => ({ key }));
      if (objects.length) {
        try {
          await bucket.deleteObjects(objects);
        } catch (error) {
          // An earlier delete may have finished in between. That is fine if nothing is left.
          const after = await Promise.all(keys.map(state));
          if (after.some((now) => now !== NONE)) throw error;
        }
      }
      return there.length;
    },
  };
}

module.exports = { connect };

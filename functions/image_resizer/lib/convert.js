'use strict';

const childProcess = require('node:child_process');
const path = require('node:path');
const { ApiError } = require('./errors');
const { inspect } = require('./inspect');
const { QUALITY, RESIZE_MS } = require('./settings');

const WORKER = path.join(__dirname, 'worker.mjs');

let last = Promise.resolve();

/**
 * Runs one piece of work at a time. Catalyst can send several requests to the same running
 * function, and they share its memory: one large picture fits, two don't. So everything that
 * holds a large file belongs in here, also reading it.
 * `deadline` is a time in milliseconds after which the caller no longer waits.
 */
function inTurn(work, deadline) {
  const mine = last.then(() => {
    if (Date.now() >= deadline) throw new ApiError(503, 'busy', 'Too many images at once. Try again in a moment.');
    return work();
  });
  // A call to Stratus that never answers must not stop the ones behind it.
  let timer;
  const late = new Promise((resolve) => { timer = setTimeout(resolve, Math.max(0, deadline - Date.now())); });
  last = Promise.race([mine.catch(() => {}), late]).finally(() => clearTimeout(timer));
  return mine;
}

/**
 * Checks and resizes an image. Call it inTurn(). A process of its own can be stopped when it
 * takes too long, and gives all its memory back when it ends. If it runs out of memory, this
 * function survives and can still answer.
 */
async function convert(file, { size, format, deadline = Date.now() + RESIZE_MS, limitMs = RESIZE_MS }) {
  const { bytes, type, width, height, orientation } = inspect(file);
  const ms = Math.min(limitMs, deadline - Date.now());
  if (ms <= 0) throw new ApiError(503, 'busy', 'Too many images at once. Try again in a moment.');
  return run({ bytes, type, width, height, orientation, size, format, quality: QUALITY }, ms);
}

function run(job, ms) {
  return new Promise((resolve, reject) => {
    // An empty env: code that handles files from strangers does not need your keys.
    const child = childProcess.fork(WORKER, [], { env: {}, execArgv: [], serialization: 'advanced', stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
    let settle = () => reject(new ApiError(503, 'busy', 'The resizing stopped, probably for lack of memory. Try again in a moment.'));
    const stop = (then) => {
      settle = then;
      child.kill('SIGKILL');
    };
    const timer = setTimeout(() => stop(() => reject(new ApiError(422, 'too_slow', 'The image takes too long to resize.'))), ms);
    child.once('message', (answer) => stop(() => {
      if (answer.unreadable) reject(new ApiError(422, 'broken_image', 'The image cannot be read.'));
      else resolve({ ...answer, image: Buffer.from(answer.image) });
    }));
    child.once('error', (error) => stop(() => reject(error)));
    // Answer only when it has really ended, so the next picture finds the memory free.
    child.once('close', () => {
      clearTimeout(timer);
      settle();
    });
    child.send(job, () => {}); // a failure ends in 'close'
  });
}

module.exports = { convert, inTurn };

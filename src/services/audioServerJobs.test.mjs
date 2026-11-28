import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { createJobSlots } = require('../../youtube-audio-server/jobSlots.js');
const { runProcess } = require('../../youtube-audio-server/runProcess.js');

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

test('a caller that hangs up while queued gives its place back', async () => {
  const slots = createJobSlots({ maxConcurrent: 1, maxQueue: 2 });
  assert.equal(await slots.acquire(), true);
  const gone = new AbortController();
  const queuedGone = slots.acquire(gone.signal);
  const queuedNext = slots.acquire();
  gone.abort();
  assert.equal(await queuedGone, false);
  assert.deepEqual(slots.stats(), { active: 1, queued: 1 });
  slots.release(); // goes to the caller still waiting, not the one that left
  assert.equal(await queuedNext, true);
  slots.release();
  assert.deepEqual(slots.stats(), { active: 0, queued: 0 });
});

test('a full queue refuses instead of growing', async () => {
  const slots = createJobSlots({ maxConcurrent: 1, maxQueue: 0 });
  assert.equal(await slots.acquire(), true);
  assert.equal(await slots.acquire(), false);
  const gone = new AbortController();
  gone.abort();
  slots.release();
  assert.equal(await slots.acquire(gone.signal), false);
});

test('runProcess resolves with output and rejects on a non-zero exit', async () => {
  assert.equal((await runProcess('sh', ['-c', 'echo hi'])).stdout.trim(), 'hi');
  await assert.rejects(runProcess('sh', ['-c', 'echo boom >&2; exit 3']), /boom/);
});

test('aborting runProcess kills the whole process group, grandchildren too', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'run-process-'));
  const pidFile = path.join(dir, 'pid');
  const controller = new AbortController();
  // Like yt-dlp handing a section to ffmpeg: the real work runs in a grandchild.
  const run = runProcess('sh', ['-c', `sleep 30 & echo $! > ${pidFile}; wait`], { signal: controller.signal });
  while (!fs.existsSync(pidFile) || !fs.readFileSync(pidFile, 'utf8').trim()) await new Promise((r) => setTimeout(r, 10));
  const grandchild = Number(fs.readFileSync(pidFile, 'utf8'));
  assert.ok(alive(grandchild));
  controller.abort();
  await assert.rejects(run, (err) => err.name === 'AbortError');
  for (let i = 0; i < 50 && alive(grandchild); i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(alive(grandchild), false);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('runProcess times out with a timeout error', async () => {
  await assert.rejects(runProcess('sleep', ['5'], { timeoutMs: 50 }), /Timeout/);
});

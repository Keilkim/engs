const { spawn } = require('child_process');

const abortError = () => Object.assign(new Error('Request aborted by client'), { name: 'AbortError' });

// Run a command to completion → { stdout, stderr }. yt-dlp hands
// --download-sections to an ffmpeg child, so the process gets its own group and
// every kill (timeout, or the caller hanging up via `signal`) takes the whole
// group down: no orphan keeps downloading or holding a job slot.
function runProcess(cmd, args, { timeoutMs, signal } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortError());
    const child = spawn(cmd, args, { detached: true });
    let stdout = '';
    let stderr = '';
    let failure = null;
    child.stdout.on('data', (d) => { stdout += d.toString(); });
    child.stderr.on('data', (d) => { stderr += d.toString(); });

    const kill = (err) => {
      failure = failure || err;
      try { process.kill(-child.pid, 'SIGKILL'); } catch {
        try { child.kill('SIGKILL'); } catch { /* already gone */ }
      }
    };
    const timer = timeoutMs ? setTimeout(() => kill(new Error('Timeout: process took too long')), timeoutMs) : null;
    const onAbort = () => kill(abortError());
    signal?.addEventListener('abort', onAbort, { once: true });
    const settle = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    };

    child.on('error', (err) => { settle(); reject(failure || err); });
    child.on('close', (code) => {
      settle();
      if (failure) reject(failure);
      else if (code === 0) resolve({ stdout, stderr });
      else reject(new Error(stderr.trim() || `${cmd} exited with code ${code}`));
    });
  });
}

module.exports = { runProcess };

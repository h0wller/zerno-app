import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const DEFAULT_TIMEOUT_MS = 60_000;
const DEFAULT_MODULE = fileURLToPath(new URL('./order-push-child.js', import.meta.url));

// A deadline must terminate the transport, not merely stop awaiting its promise.
// Isolate the existing provider SDKs in a process: on timeout, SIGKILL closes its
// sockets (including Firebase SDK connections). Resolve only after child close.
export function createBoundedPushSender({ modulePath = DEFAULT_MODULE, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  return function sendBoundedPush(cid, notification, keyboard, guard) {
    return new Promise(resolve => {
      let child;
      const failure = code => ({ status: 'failed', errors: [{ code, retryable: true }] });
      try {
        child = fork(modulePath, [], { execArgv: [], stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
      } catch {
        resolve(failure('PUSH_CHILD_START_FAILED'));
        return;
      }
      let result;
      let timedOut = false;
      const stop = () => {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      };
      const deadline = setTimeout(() => {
        timedOut = true;
        stop();
      }, timeoutMs);
      child.once('message', value => { result = value; });
      child.on('error', () => { stop(); });
      child.once('close', (code) => {
        clearTimeout(deadline);
        resolve(timedOut ? failure('PUSH_DEADLINE_EXCEEDED')
          : code === 0 && result ? result : failure('PUSH_CHILD_FAILED'));
      });
      child.send({ cid, notification, keyboard, guard }, error => {
        if (error) stop();
      });
    });
  };
}

export const sendBoundedOrderPush = createBoundedPushSender();

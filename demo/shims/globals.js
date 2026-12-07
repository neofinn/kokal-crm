// Node globals the server code expects.
import { Buffer } from 'buffer';
export { Buffer };
export const process = { env: {}, argv: [], platform: 'browser', nextTick: (fn, ...a) => queueMicrotask(() => fn(...a)), cwd: () => '/', version: 'v22.0.0', versions: {} };

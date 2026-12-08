// Node globals the server code expects.
import { Buffer } from 'buffer';
export { Buffer };
export const process = { env: { INBOUND_SMTP_PORT: '2525', DNS_PORT: '5353' }, argv: [], platform: 'browser', nextTick: (fn, ...a) => queueMicrotask(() => fn(...a)), cwd: () => '/', version: 'v22.0.0', versions: {} };

// The demo is one company with no sign-in: queries never switch workspace.
export class AsyncLocalStorage {
  getStore() { return undefined; }
  run(store, fn, ...args) { return fn(...args); }
}
export default { AsyncLocalStorage };

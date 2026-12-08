// Hooks the running DNS server (server.js) sets, so Email setup can use it without importing sockets
// (the in-browser demo runs the same Email setup code).
const hooks = { refresh: null, self: null };
export const setDnsHooks = (h) => Object.assign(hooks, h);
/** After Email setup changes: serve the new records now rather than within a minute. */
export const refreshDns = () => hooks.refresh?.();
/** 'answering' if Kokal's DNS server answers for `zone` on this machine, else 'no answer'; null if it isn't running. */
export const dnsSelfCheck = (zone) => (hooks.self ? hooks.self(zone) : Promise.resolve(null));

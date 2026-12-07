// The product name people see (in emails Kokal writes). A company's own install sets it in its
// branding; platform.js plugs in the stored value. Kept separate so the browser demo needs no platform code.
let source = () => 'Kokal CRM';
export const brandName = () => source();
export function setBrandSource(fn) { source = fn; }

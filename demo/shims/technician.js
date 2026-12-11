// The demo runs in a browser: no server to look after. The card shows a quiet technician.
let at = null, token = false;
export function technicianView() { return { last_round: at, problems: [], actions: [], dns_fix: token }; }
export async function technicianRound() { at = new Date().toISOString(); return { problems: [], alerted: 0 }; }
export async function addAtHostinger() { return 0; }
export const setDemoToken = (on) => { token = on; };

// Updates from inside the CRM. The server's updater (deploy/updater.sh, run by systemd) does the work;
// the CRM only talks to it through files in UPDATE_DIR, which the installer mounts into the app:
//   request      "update" or "check": the updater starts within seconds
//   auto         "1": update every night (the default), "0": only when an admin presses Update now
//   status.json  written by the updater: { ref, installed, latest, state, message, at }
import fs from 'node:fs';
import path from 'node:path';

const dir = () => process.env.UPDATE_DIR || '';
const file = (name) => path.join(dir(), name);
const readText = (name) => { try { return fs.readFileSync(file(name), 'utf8').trim(); } catch { return ''; } };

/** What the Updates card shows. available: false when the CRM wasn't installed with the installer's updater. */
export function updateStatus() {
  if (!dir() || !fs.existsSync(dir())) return { available: false };
  let st = {};
  try { st = JSON.parse(readText('status.json') || '{}'); } catch { st = {}; }
  const request = readText('request');
  return {
    available: true,
    auto: readText('auto') !== '0',
    requested: request || null,                                   // asked for, the updater hasn't picked it up yet
    ref: st.ref || null,
    installed: st.installed || null,
    latest: st.latest || null,
    newer: !!(st.latest && st.installed && st.latest !== st.installed),
    state: st.state || null,                                      // idle, updating, done or failed
    message: st.message || '',
    at: st.at || null,
  };
}

export function requestUpdate(kind = 'update') {
  if (!updateStatus().available) throw Object.assign(new Error('Updates from the CRM need the installer\'s updater. Run the install line again on the server once.'), { status: 400 });
  fs.writeFileSync(file('request'), kind === 'check' ? 'check' : 'update');
  return updateStatus();
}

export function setAutoUpdate(on) {
  if (!updateStatus().available) throw Object.assign(new Error('Updates from the CRM need the installer\'s updater.'), { status: 400 });
  fs.writeFileSync(file('auto'), on ? '1' : '0');
  return updateStatus();
}

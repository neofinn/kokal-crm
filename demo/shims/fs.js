// The demo runs in the browser: no files. Reads fail (callers fall back), nothing exists.
const nope = () => { throw new Error('No files in the demo'); };
export const existsSync = () => false;
export const readFileSync = nope;
export const writeFileSync = nope;
export const renameSync = nope;
export const mkdirSync = () => {};
export const rmSync = () => {};
export default { existsSync, readFileSync, writeFileSync, renameSync, mkdirSync, rmSync };

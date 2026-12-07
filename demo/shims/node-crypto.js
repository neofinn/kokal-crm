// node:crypto, as used by the domain wizard to make a DKIM key. The demo key is random bytes
// shaped like a 2048-bit RSA public key: fine to look at, not for signing.
import { Buffer } from 'buffer';
const rnd = (n) => Buffer.from(crypto.getRandomValues(new Uint8Array(n)));
const DER_HEAD = Buffer.from('30820122300d06092a864886f70d01010105000382010f003082010a0282010100', 'hex');
export function randomBytes(n) { return rnd(n); }
export function generateKeyPairSync() {
  const pub = Buffer.concat([DER_HEAD, rnd(256), Buffer.from('0203010001', 'hex')]);
  return { publicKey: pub, privateKey: '-----BEGIN PRIVATE KEY-----\n(demo key, never used to sign)\n-----END PRIVATE KEY-----\n' };
}
export default { randomBytes, generateKeyPairSync };

// The demo has no network: every mail server "confirms" real-looking addresses and refuses made-up ones.
export async function probe(mx, rcpts) {
  return { connected: true, greeting: { code: 220, text: 'demo' }, results: rcpts.map((email) => (/^kx[0-9a-f]+q@/.test(email) ? { email, code: 550, text: '5.1.1 no such user' } : { email, code: 250, text: 'OK' })) };
}

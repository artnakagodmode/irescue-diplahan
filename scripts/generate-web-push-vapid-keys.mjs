import { webcrypto } from 'node:crypto';

const pair = await webcrypto.subtle.generateKey(
  { name: 'ECDSA', namedCurve: 'P-256' },
  true,
  ['sign', 'verify'],
);

const keys = {
  publicKey: await webcrypto.subtle.exportKey('jwk', pair.publicKey),
  privateKey: await webcrypto.subtle.exportKey('jwk', pair.privateKey),
};

process.stdout.write(`${JSON.stringify(keys)}\n`);

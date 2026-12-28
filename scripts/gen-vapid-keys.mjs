#!/usr/bin/env node
/**
 * Print a fresh VAPID key pair for web push. Paste into .env.local:
 *   VAPID_PUBLIC_KEY=…
 *   VAPID_PRIVATE_KEY=…
 *   VAPID_SUBJECT=mailto:you@example.com
 */
import { createECDH } from "node:crypto";

const ecdh = createECDH("prime256v1");
ecdh.generateKeys();
console.log(`VAPID_PUBLIC_KEY=${ecdh.getPublicKey().toString("base64url")}`);
// Node drops leading zero bytes; pad so the key is always 32 bytes.
const raw = ecdh.getPrivateKey();
console.log(`VAPID_PRIVATE_KEY=${Buffer.concat([Buffer.alloc(32 - raw.length), raw]).toString("base64url")}`);
console.log(`VAPID_SUBJECT=mailto:you@example.com`);

#!/usr/bin/env node
/* Make a new owner key for the editor:   node scripts/new-owner-key.mjs

   Prints the key ONCE (save it in a password manager) and writes only its
   SHA-256 fingerprint to functions/api/_owner.js. Commit and push that file;
   when the deploy finishes, the new key works and the old one stops.
   Everyone already signed in stays signed in.

   The fingerprint is safe to keep in this public repo: the key is 256 random
   bits, so there is no way to work it out from the fingerprint or to guess it.
   That only holds for keys made by this script — never hand-pick one. */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const key = crypto.randomBytes(32).toString("base64url");
const hash = crypto.createHash("sha256").update(key).digest("hex");
const file = path.join(path.dirname(new URL(import.meta.url).pathname), "..", "functions/api/_owner.js");
fs.writeFileSync(file, `// Fingerprint (SHA-256) of the editor's owner key. Written by scripts/new-owner-key.mjs —
// run that to replace the key. Safe to publish: the key is 256 random bits and
// cannot be recovered from this. Setting an OWNER_KEY secret in Cloudflare
// overrides it. See SETUP-ADMIN.md.
export const OWNER_KEY_SHA256 = "${hash}";
`);
console.log(`Owner key (shown once — save it now):\n\n  ${key}\n\nFingerprint written to functions/api/_owner.js. Commit and push it.`);

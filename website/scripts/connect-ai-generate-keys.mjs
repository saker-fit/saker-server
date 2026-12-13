import { generateKeyPair, exportJWK } from "jose";
import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
const { privateKey } = await generateKeyPair("ES256", { extractable: true });
const jwk = {
  ...(await exportJWK(privateKey)),
  kid: "saker-" + randomBytes(8).toString("hex"),
};
writeFileSync(
  ".env.connect-ai.keys.local",
  "CONNECT_AI_SIGNING_JWK='" +
    JSON.stringify(jwk) +
    "'\nCONNECT_AI_ENCRYPTION_KEY=" +
    randomBytes(32).toString("hex") +
    "\n",
  { flag: "wx", mode: 0o600 },
);
console.log(
  "Created ignored .env.connect-ai.keys.local. Import both values into the website's encrypted server environment. Never copy the signing key to the API.",
);

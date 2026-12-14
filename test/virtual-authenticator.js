import crypto from "node:crypto";

function b64url(bytes) {
  return Buffer.from(bytes).toString("base64url");
}

function cborUint(major, value) {
  if (value < 24) return Buffer.from([(major << 5) | value]);
  if (value < 256) return Buffer.from([(major << 5) | 24, value]);
  if (value < 65536) return Buffer.from([(major << 5) | 25, value >> 8, value & 255]);
  const buf = Buffer.alloc(5);
  buf[0] = (major << 5) | 26;
  buf.writeUInt32BE(value, 1);
  return buf;
}

function cborInt(value) {
  if (value >= 0) return cborUint(0, value);
  return cborUint(1, -1 - value);
}

function cborText(value) {
  const bytes = Buffer.from(value, "utf8");
  return Buffer.concat([cborUint(3, bytes.length), bytes]);
}

function cborBytes(value) {
  const bytes = Buffer.from(value);
  return Buffer.concat([cborUint(2, bytes.length), bytes]);
}

function cborValue(value) {
  if (typeof value === "number") return cborInt(value);
  if (typeof value === "string") return cborText(value);
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) return cborBytes(value);
  if (value && value.emptyMap) return Buffer.from([0xa0]);
  throw new Error("Unsupported CBOR value");
}

function cborMap(entries) {
  const parts = [cborUint(5, entries.length)];
  for (const [key, value] of entries) parts.push(cborValue(key), cborValue(value));
  return Buffer.concat(parts);
}

function pad32(bytes) {
  const buf = Buffer.from(bytes);
  if (buf.length === 32) return buf;
  if (buf.length > 32) return buf.subarray(buf.length - 32);
  const out = Buffer.alloc(32);
  buf.copy(out, 32 - buf.length);
  return out;
}

function coseKey(publicKey) {
  const jwk = publicKey.export({ format: "jwk" });
  return cborMap([
    [1, 2],
    [3, -7],
    [-1, 1],
    [-2, pad32(Buffer.from(jwk.x, "base64url"))],
    [-3, pad32(Buffer.from(jwk.y, "base64url"))],
  ]);
}

function uint32(value) {
  const buf = Buffer.alloc(4);
  buf.writeUInt32BE(value, 0);
  return buf;
}

function uint16(value) {
  const buf = Buffer.alloc(2);
  buf.writeUInt16BE(value, 0);
  return buf;
}

function sign(privateKey, data) {
  return crypto.sign("sha256", data, privateKey);
}

/**
 * A tiny platform authenticator for server tests. It speaks the same JSON
 * the browser returns, with an ES256 key and attestation "none".
 */
export function createVirtualAuthenticator() {
  const credentials = new Map();

  function authData({ rpID, signCount, credentialId, publicKey }) {
    const parts = [
      crypto.createHash("sha256").update(rpID).digest(),
      Buffer.from([credentialId ? 0x45 : 0x05]),
      uint32(signCount),
    ];
    if (credentialId) {
      parts.push(Buffer.alloc(16), uint16(credentialId.length), credentialId, coseKey(publicKey));
    }
    return Buffer.concat(parts);
  }

  return {
    credentials,
    register({ options, origin, rpID }) {
      const { publicKey, privateKey } = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
      const credentialId = crypto.randomBytes(32);
      const id = b64url(credentialId);
      const signCount = 0;
      const attestationAuthData = authData({ rpID, signCount, credentialId, publicKey });
      const clientData = Buffer.from(
        JSON.stringify({
          type: "webauthn.create",
          challenge: options.challenge,
          origin,
          crossOrigin: false,
        }),
      );
      const attestationObject = cborMap([
        ["fmt", "none"],
        ["attStmt", { emptyMap: true }],
        ["authData", attestationAuthData],
      ]);
      credentials.set(id, {
        privateKey,
        publicKey,
        signCount,
        userHandle: options.user.id,
      });
      return {
        id,
        rawId: id,
        type: "public-key",
        authenticatorAttachment: "platform",
        response: {
          clientDataJSON: b64url(clientData),
          attestationObject: b64url(attestationObject),
          transports: ["internal"],
        },
        clientExtensionResults: {},
      };
    },
    authenticate({ options, origin, rpID, credentialId }) {
      const id = credentialId || credentials.keys().next().value;
      const credential = credentials.get(id);
      if (!credential) throw new Error("Virtual authenticator has no credential");
      credential.signCount += 1;
      const data = authData({ rpID, signCount: credential.signCount });
      const clientData = Buffer.from(
        JSON.stringify({
          type: "webauthn.get",
          challenge: options.challenge,
          origin,
          crossOrigin: false,
        }),
      );
      const clientDataHash = crypto.createHash("sha256").update(clientData).digest();
      const signature = sign(credential.privateKey, Buffer.concat([data, clientDataHash]));
      return {
        id,
        rawId: id,
        type: "public-key",
        authenticatorAttachment: "platform",
        response: {
          clientDataJSON: b64url(clientData),
          authenticatorData: b64url(data),
          signature: b64url(signature),
          userHandle: credential.userHandle,
        },
        clientExtensionResults: {},
      };
    },
  };
}

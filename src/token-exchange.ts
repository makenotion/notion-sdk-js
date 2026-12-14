/**
 * Token exchange (RFC 8693) trades an internal connection's API token for a
 * new one. Instead of a client secret, the request is authenticated with a
 * client assertion: a short-lived JWT signed with a private key whose public
 * key is registered on the connection (private_key_jwt, RFC 7523).
 *
 * Signing uses the global Web Crypto API provided by Node.js 22 and later.
 */

import {
  type OauthTokenParameters as GeneratedOauthTokenParameters,
  type OauthTokenResponse as GeneratedOauthTokenResponse,
  oauthToken,
} from "./api-endpoints"

// cspell:ignore nocrypt topk

export const TOKEN_EXCHANGE_GRANT_TYPE =
  "urn:ietf:params:oauth:grant-type:token-exchange"
export const ACCESS_TOKEN_TYPE = "urn:ietf:params:oauth:token-type:access_token"
export const JWT_BEARER_ASSERTION_TYPE =
  "urn:ietf:params:oauth:client-assertion-type:jwt-bearer"

export type OauthExchangeTokenParameters = {
  /** The connection's client ID. */
  client_id: string
  /**
   * The private key whose public key is registered on the connection, as a
   * PKCS #8 PEM string (`-----BEGIN PRIVATE KEY-----`). EC keys must use the
   * P-256 curve and sign with ES256; RSA keys sign with RS256.
   */
  private_key: string
  /** The signing key's ID. Without it, Notion tries each of the connection's keys. */
  key_id?: string
  /** The token to exchange. */
  subject_token: string
}

export type OauthExchangeTokenResponse = Extract<
  GeneratedOauthTokenResponse,
  { issued_token_type: typeof ACCESS_TOKEN_TYPE }
>

// The generated types for `oauth/token` include the token exchange grant, but
// `oauth.token` sends Basic auth, which Notion refuses on that grant, so it has
// its own method. These keep `oauth.token`'s types as they were before the
// grant: the generator also leaves `request_id` out of union responses.
export type OauthTokenParameters = Exclude<
  GeneratedOauthTokenParameters,
  { grant_type: typeof TOKEN_EXCHANGE_GRANT_TYPE }
>
export type OauthTokenResponse = Exclude<
  GeneratedOauthTokenResponse,
  OauthExchangeTokenResponse
> & { request_id?: string }

const TOKEN_EXCHANGE_BODY_PARAMS = [
  "subject_token",
  "subject_token_type",
  "client_assertion_type",
  "client_assertion",
  "client_id",
] as const

type OauthTokenBodyParam = Exclude<
  (typeof oauthToken.bodyParams)[number],
  (typeof TOKEN_EXCHANGE_BODY_PARAMS)[number]
>

/**
 * `oauth.token`'s body params. `oauth.token` args always carry `client_id` for
 * Basic auth, so sending the generated list would add it to the body too.
 */
export const OAUTH_TOKEN_BODY_PARAMS = oauthToken.bodyParams.filter(
  (param): param is OauthTokenBodyParam =>
    !TOKEN_EXCHANGE_BODY_PARAMS.some(exchangeParam => exchangeParam === param)
)

const CLIENT_ASSERTION_LIFETIME_SECONDS = 60

type SigningKey = {
  alg: "ES256" | "RS256"
  key: CryptoKey
  algorithm: { name: "ECDSA"; hash: "SHA-256" } | { name: "RSASSA-PKCS1-v1_5" }
}

/**
 * Builds a client assertion for the token endpoint at `audience`.
 */
export async function createClientAssertion(args: {
  clientId: string
  privateKey: string
  keyId: string | undefined
  audience: string
}): Promise<string> {
  const { clientId, privateKey, keyId, audience } = args
  const signingKey = await importSigningKey(privateKey)
  const issuedAt = Math.floor(Date.now() / 1000)

  const header = {
    alg: signingKey.alg,
    typ: "JWT",
    ...(keyId ? { kid: keyId } : {}),
  }
  const claims = {
    iss: clientId,
    sub: clientId,
    aud: audience,
    iat: issuedAt,
    exp: issuedAt + CLIENT_ASSERTION_LIFETIME_SECONDS,
    // The server rejects a reused jti, so each assertion works once.
    jti: globalThis.crypto.randomUUID(),
  }

  const signingInput = `${encodeJson(header)}.${encodeJson(claims)}`
  // Web Crypto's ECDSA signature is already the raw r||s form that JWS needs.
  const signature = await globalThis.crypto.subtle.sign(
    signingKey.algorithm,
    signingKey.key,
    new TextEncoder().encode(signingInput)
  )
  return `${signingInput}.${base64UrlEncode(new Uint8Array(signature))}`
}

async function importSigningKey(pem: string): Promise<SigningKey> {
  const label = /-----BEGIN ([A-Z0-9 ]+)-----/.exec(pem)?.[1]
  if (label === "EC PRIVATE KEY" || label === "RSA PRIVATE KEY") {
    const format = label === "EC PRIVATE KEY" ? "SEC 1" : "PKCS #1"
    throw new Error(
      `private_key is a ${format} key, which Web Crypto can't import. ` +
        "Convert it to PKCS #8 with `openssl pkcs8 -topk8 -nocrypt -in <key>.pem -out <key>-pkcs8.pem`."
    )
  }
  if (label !== "PRIVATE KEY") {
    throw new Error(
      "private_key must be a PKCS #8 PEM private key (-----BEGIN PRIVATE KEY-----)."
    )
  }

  const der = base64Decode(
    pem.replace(/-----(BEGIN|END) PRIVATE KEY-----/g, "").replace(/\s/g, "")
  )

  // PKCS #8 doesn't say which algorithm Web Crypto should import the key
  // with, so try EC and then RSA.
  const ecKey = await importPkcs8Key(der, {
    name: "ECDSA",
    namedCurve: "P-256",
  })
  if (ecKey !== undefined) {
    return {
      alg: "ES256",
      key: ecKey,
      algorithm: { name: "ECDSA", hash: "SHA-256" },
    }
  }
  const rsaKey = await importPkcs8Key(der, {
    name: "RSASSA-PKCS1-v1_5",
    hash: "SHA-256",
  })
  if (rsaKey !== undefined) {
    return {
      alg: "RS256",
      key: rsaKey,
      algorithm: { name: "RSASSA-PKCS1-v1_5" },
    }
  }
  throw new Error(
    "private_key isn't an EC key on the P-256 curve or an RSA key."
  )
}

/**
 * Returns undefined when the key doesn't fit `algorithm`, which Web Crypto
 * reports as a DataError.
 */
async function importPkcs8Key(
  der: Uint8Array<ArrayBuffer>,
  algorithm:
    | { name: "ECDSA"; namedCurve: "P-256" }
    | { name: "RSASSA-PKCS1-v1_5"; hash: "SHA-256" }
): Promise<CryptoKey | undefined> {
  try {
    return await globalThis.crypto.subtle.importKey(
      "pkcs8",
      der,
      algorithm,
      false,
      ["sign"]
    )
  } catch (error) {
    // Checks the name, not `instanceof`: the DOMException can come from
    // another realm, such as when Jest runs code in a VM context.
    if (
      typeof error === "object" &&
      error !== null &&
      "name" in error &&
      error.name === "DataError"
    ) {
      return undefined
    }
    throw error
  }
}

/** Encodes bytes as standard base64 with `btoa`, which every supported runtime provides. */
export function base64Encode(bytes: Uint8Array): string {
  let binary = ""
  for (const byte of bytes) {
    binary += String.fromCharCode(byte)
  }
  return btoa(binary)
}

function encodeJson(value: object): string {
  return base64UrlEncode(new TextEncoder().encode(JSON.stringify(value)))
}

function base64UrlEncode(bytes: Uint8Array): string {
  return base64Encode(bytes)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "")
}

function base64Decode(base64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i)
  }
  return bytes
}

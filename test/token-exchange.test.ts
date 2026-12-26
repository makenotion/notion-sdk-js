import { strict as assert } from "assert"
import {
  BrowserTokenNotAllowedError,
  Client,
  UnknownHTTPResponseError,
} from "../src"
import { createMockFetch, mockRawResponse, mockResponse } from "./test-utils"

// cspell:ignore nocrypt topk

const CLIENT_ID = "2f2d872b-594c-80a7-b7a4-0037b56d2e05"

const exchangedToken = {
  access_token: "ntn_new_token",
  request_id: "request-1",
  token_type: "bearer",
  issued_token_type: "urn:ietf:params:oauth:token-type:access_token",
  expires_in: 7776000,
  bot_id: "a1b2c3d4-0000-4000-8000-000000000001",
  workspace_id: "a1b2c3d4-0000-4000-8000-000000000002",
  workspace_name: null,
  workspace_icon: null,
  owner: { type: "workspace", workspace: true },
  duplicated_template_id: null,
}

describe("oauth.exchangeToken", () => {
  let mockFetch: jest.MockedFn<typeof fetch>

  beforeEach(() => {
    mockFetch = createMockFetch()
    mockFetch.mockResolvedValue(
      mockResponse("success", { body: exchangedToken })
    )
  })

  it("authenticates with an ES256 client assertion instead of the client's token", async () => {
    const { pem, publicKey } = await generateEcKey("P-256")
    const notion = new Client({ auth: "ntn_current_token", fetch: mockFetch })

    const response = await notion.oauth.exchangeToken({
      client_id: CLIENT_ID,
      private_key: pem,
      key_id: "key-1",
      subject_token: "ntn_current_token",
    })

    expect(response.request_id).toBe(exchangedToken.request_id)
    expect(response).toEqual(exchangedToken)
    const { url, headers, body } = sentRequest(mockFetch)
    expect(url).toEqual("https://api.notion.com/v1/oauth/token")
    expect(headers).not.toHaveProperty("authorization")
    expect(body).toEqual({
      grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
      subject_token: "ntn_current_token",
      subject_token_type: "urn:ietf:params:oauth:token-type:access_token",
      client_assertion_type:
        "urn:ietf:params:oauth:client-assertion-type:jwt-bearer",
      client_assertion: expect.any(String),
    })

    const assertion = decodeAssertion(body["client_assertion"])
    expect(assertion.header).toEqual({ alg: "ES256", typ: "JWT", kid: "key-1" })
    expect(assertion.claims).toEqual({
      iss: CLIENT_ID,
      sub: CLIENT_ID,
      aud: "https://api.notion.com/v1/oauth/token",
      iat: expect.any(Number),
      exp: assertion.claims.iat + 60,
      jti: expect.any(String),
    })
    // A DER-encoded ECDSA signature would be about 70 bytes and fail to verify.
    expect(assertion.signature).toHaveLength(64)
    await expect(
      globalThis.crypto.subtle.verify(
        { name: "ECDSA", hash: "SHA-256" },
        publicKey,
        assertion.signature,
        new TextEncoder().encode(assertion.signingInput)
      )
    ).resolves.toBe(true)
  })

  it("signs with RS256 for an RSA key", async () => {
    const { pem, publicKey } = await generateRsaKey()
    const notion = new Client({ fetch: mockFetch })

    await notion.oauth.exchangeToken({
      client_id: CLIENT_ID,
      private_key: pem,
      subject_token: "ntn_current_token",
    })

    const assertion = decodeAssertion(
      sentRequest(mockFetch).body["client_assertion"]
    )
    expect(assertion.header).toEqual({ alg: "RS256", typ: "JWT" })
    await expect(
      globalThis.crypto.subtle.verify(
        { name: "RSASSA-PKCS1-v1_5" },
        publicKey,
        assertion.signature,
        new TextEncoder().encode(assertion.signingInput)
      )
    ).resolves.toBe(true)
  })

  it("sets the audience from baseUrl and uses a new jti each time", async () => {
    const { pem } = await generateEcKey("P-256")
    const notion = new Client({
      baseUrl: "https://api.example.com",
      fetch: mockFetch,
    })
    const args = {
      client_id: CLIENT_ID,
      private_key: pem,
      subject_token: "ntn_current_token",
    }

    await notion.oauth.exchangeToken(args)
    await notion.oauth.exchangeToken(args)

    const [first, second] = mockFetch.mock.calls.map(
      (_call, index) =>
        decodeAssertion(sentRequest(mockFetch, index).body["client_assertion"])
          .claims
    )
    expect(first.aud).toEqual("https://api.example.com/v1/oauth/token")
    expect(first.jti).not.toEqual(second.jti)
  })

  it("signs a new client assertion when it retries", async () => {
    const { pem } = await generateEcKey("P-256")
    mockFetch.mockResolvedValueOnce(mockResponse("service_overload"))
    const notion = new Client({
      fetch: mockFetch,
      retry: { maxRetries: 1, initialRetryDelayMs: 0 },
    })

    await notion.oauth.exchangeToken({
      client_id: CLIENT_ID,
      private_key: pem,
      subject_token: "ntn_current_token",
    })

    expect(mockFetch).toHaveBeenCalledTimes(2)
    const { client_assertion: first, ...firstBody } = sentRequest(
      mockFetch,
      0
    ).body
    const { client_assertion: second, ...secondBody } = sentRequest(
      mockFetch,
      1
    ).body
    expect(decodeAssertion(second).claims.jti).not.toEqual(
      decodeAssertion(first).claims.jti
    )
    expect(secondBody).toEqual(firstBody)
  })

  it("explains how to convert a SEC 1 key to PKCS #8", async () => {
    const notion = new Client({ fetch: mockFetch })

    await expect(
      notion.oauth.exchangeToken({
        client_id: CLIENT_ID,
        private_key:
          "-----BEGIN EC PRIVATE KEY-----\nAAAA\n-----END EC PRIVATE KEY-----\n",
        subject_token: "ntn_current_token",
      })
    ).rejects.toThrow(/openssl pkcs8 -topk8 -nocrypt/)
    expect(mockFetch).not.toHaveBeenCalled()
  })

  it("rejects an EC key that isn't on the P-256 curve", async () => {
    const { pem } = await generateEcKey("P-384")
    const notion = new Client({ fetch: mockFetch })

    await expect(
      notion.oauth.exchangeToken({
        client_id: CLIENT_ID,
        private_key: pem,
        subject_token: "ntn_current_token",
      })
    ).rejects.toThrow(/isn't an EC key on the P-256 curve or an RSA key/)
    expect(mockFetch).not.toHaveBeenCalled()
  })

  // Failed exchanges count toward the connection's hourly limit, so a retry
  // would make the limit last longer.
  it("doesn't retry when token exchanges are rate limited", async () => {
    const { pem } = await generateEcKey("P-256")
    mockFetch.mockResolvedValue(
      mockRawResponse({
        status: 429,
        body: JSON.stringify({
          error: "rate_limited",
          error_description: "Too many token exchange requests.",
        }),
      })
    )
    const notion = new Client({ fetch: mockFetch, retry: { maxRetries: 2 } })

    await expect(
      notion.oauth.exchangeToken({
        client_id: CLIENT_ID,
        private_key: pem,
        subject_token: "ntn_current_token",
      })
    ).rejects.toThrow(UnknownHTTPResponseError)
    expect(mockFetch).toHaveBeenCalledTimes(1)
  })

  describe("in a browser page", () => {
    const globalWithWindow = globalThis as { window?: unknown }

    afterEach(() => {
      delete globalWithWindow.window
    })

    it("rejects the private key", async () => {
      const { pem } = await generateEcKey("P-256")
      globalWithWindow.window = { document: {} }
      const notion = new Client({ fetch: mockFetch })

      await expect(
        notion.oauth.exchangeToken({
          client_id: CLIENT_ID,
          private_key: pem,
          subject_token: "ntn_current_token",
        })
      ).rejects.toThrow(BrowserTokenNotAllowedError)
      expect(mockFetch).not.toHaveBeenCalled()
    })
  })
})

async function generateEcKey(
  namedCurve: "P-256" | "P-384"
): Promise<{ pem: string; publicKey: CryptoKey }> {
  const { privateKey, publicKey } = await globalThis.crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve },
    true,
    ["sign", "verify"]
  )
  return { pem: await exportPem(privateKey), publicKey }
}

async function generateRsaKey(): Promise<{
  pem: string
  publicKey: CryptoKey
}> {
  const { privateKey, publicKey } = await globalThis.crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"]
  )
  return { pem: await exportPem(privateKey), publicKey }
}

async function exportPem(privateKey: CryptoKey): Promise<string> {
  const der = await globalThis.crypto.subtle.exportKey("pkcs8", privateKey)
  const lines =
    Buffer.from(der)
      .toString("base64")
      .match(/.{1,64}/g) ?? []
  return `-----BEGIN PRIVATE KEY-----\n${lines.join("\n")}\n-----END PRIVATE KEY-----\n`
}

describe("oauth.token", () => {
  // The generated response type also covers token exchange, which would make
  // refresh_token possibly undefined for these callers.
  it("keeps the authorization code grant's response type", async () => {
    const mockFetch = createMockFetch()
    mockFetch.mockResolvedValue(
      mockResponse("success", {
        body: {
          ...exchangedToken,
          issued_token_type: undefined,
          expires_in: undefined,
          refresh_token: "nrt_refresh_token",
          request_id: "request-1",
        },
      })
    )
    const notion = new Client({ fetch: mockFetch })

    const response = await notion.oauth.token({
      client_id: CLIENT_ID,
      client_secret: "secret",
      grant_type: "authorization_code",
      code: "code",
    })

    const refreshToken: string | null = response.refresh_token
    const requestId: string | undefined = response.request_id
    expect(refreshToken).toEqual("nrt_refresh_token")
    expect(requestId).toEqual("request-1")
    // client_id goes only in Basic auth, as before token exchange.
    const { headers, body } = sentRequest(mockFetch)
    expect(body).toEqual({ grant_type: "authorization_code", code: "code" })
    expect(headers).toMatchObject({
      authorization: `Basic ${Buffer.from(`${CLIENT_ID}:secret`).toString("base64")}`,
    })
  })
})

function sentRequest(
  mockFetch: jest.MockedFn<typeof fetch>,
  index = 0
): { url: unknown; headers: unknown; body: Record<string, string> } {
  const [url, init] = mockFetch.mock.calls[index] ?? []
  assert(typeof init?.body === "string")
  return { url, headers: init.headers, body: JSON.parse(init.body) }
}

function decodeAssertion(assertion: string | undefined) {
  const [header, claims, signature] = assertion?.split(".") ?? []
  assert(header && claims && signature)
  return {
    header: JSON.parse(Buffer.from(header, "base64url").toString()),
    claims: JSON.parse(Buffer.from(claims, "base64url").toString()),
    signingInput: `${header}.${claims}`,
    signature: Buffer.from(signature, "base64url"),
  }
}

import { SupportedResponse } from "./fetch-types"
import { isObject } from "./utils"
import { Assert } from "./type-utils"

/**
 * Error codes returned in responses from the API.
 */
export enum APIErrorCode {
  Unauthorized = "unauthorized",
  RestrictedResource = "restricted_resource",
  ObjectNotFound = "object_not_found",
  RateLimited = "rate_limited",
  InvalidJSON = "invalid_json",
  InvalidRequestURL = "invalid_request_url",
  InvalidRequest = "invalid_request",
  InvalidBeta = "invalid_beta",
  ValidationError = "validation_error",
  ConflictError = "conflict_error",
  InternalServerError = "internal_server_error",
  ServiceOverload = "service_overload",
  ServiceUnavailable = "service_unavailable",
  GatewayTimeout = "gateway_timeout",
}

/**
 * Error codes generated for client errors.
 */
export enum ClientErrorCode {
  RequestTimeout = "notionhq_client_request_timeout",
  ResponseError = "notionhq_client_response_error",
  InvalidPathParameter = "notionhq_client_invalid_path_parameter",
}

/**
 * Error codes on errors thrown by the `Client`.
 */
export type NotionErrorCode = APIErrorCode | ClientErrorCode

/**
 * Base error type.
 */
abstract class NotionClientErrorBase<
  Code extends NotionErrorCode,
> extends Error {
  abstract code: Code
}

/**
 * Error type that encompasses all the kinds of errors that the Notion client will throw.
 */
export type NotionClientError =
  | RequestTimeoutError
  | UnknownHTTPResponseError
  | APIResponseError
  | InvalidPathParameterError

// Assert that NotionClientError's `code` property is a narrow type.
// This prevents us from accidentally regressing to `string`-typed name field.
type _assertCodeIsNarrow = Assert<NotionErrorCode, NotionClientError["code"]>

// Assert that the type of `name` in NotionErrorCode is a narrow type.
// This prevents us from accidentally regressing to `string`-typed name field.
type _assertNameIsNarrow = Assert<
  | "RequestTimeoutError"
  | "UnknownHTTPResponseError"
  | "APIResponseError"
  | "InvalidPathParameterError",
  NotionClientError["name"]
>

/**
 * @param error any value, usually a caught error.
 * @returns `true` if error is a `NotionClientError`.
 */
export function isNotionClientError(
  error: unknown
): error is NotionClientError {
  return isObject(error) && error instanceof NotionClientErrorBase
}

/**
 * Narrows down the types of a NotionClientError.
 * @param error any value, usually a caught error.
 * @param codes an object mapping from possible error codes to `true`
 * @returns `true` if error is a `NotionClientError` with a code in `codes`.
 */
function isNotionClientErrorWithCode<Code extends NotionErrorCode>(
  error: unknown,
  codes: { [C in Code]: true }
): error is NotionClientError & { code: Code } {
  return isNotionClientError(error) && error.code in codes
}

/**
 * Error thrown by the client if a request times out.
 */
export class RequestTimeoutError extends NotionClientErrorBase<ClientErrorCode.RequestTimeout> {
  readonly code = ClientErrorCode.RequestTimeout
  readonly name = "RequestTimeoutError"

  constructor(message = "Request to Notion API has timed out") {
    super(message)
  }

  static isRequestTimeoutError(error: unknown): error is RequestTimeoutError {
    return isNotionClientErrorWithCode(error, {
      [ClientErrorCode.RequestTimeout]: true,
    })
  }

  static rejectAfterTimeout<T>(
    promise: Promise<T>,
    timeoutMS: number
  ): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const timeoutId = setTimeout(() => {
        reject(new RequestTimeoutError())
      }, timeoutMS)

      promise
        .then(resolve)
        .catch(reject)
        .then(() => clearTimeout(timeoutId))
    })
  }
}

/**
 * Error thrown when a path parameter contains invalid characters such as
 * path traversal sequences (..) that could alter the intended API endpoint.
 */
export class InvalidPathParameterError extends NotionClientErrorBase<ClientErrorCode.InvalidPathParameter> {
  readonly code = ClientErrorCode.InvalidPathParameter
  readonly name = "InvalidPathParameterError"

  constructor(
    message = "Path parameter contains invalid characters that could alter the request path"
  ) {
    super(message)
  }

  static isInvalidPathParameterError(
    error: unknown
  ): error is InvalidPathParameterError {
    return isNotionClientErrorWithCode(error, {
      [ClientErrorCode.InvalidPathParameter]: true,
    })
  }
}

/**
 * Error thrown when the client would send a token or client secret from a
 * browser page or worker without `dangerouslyAllowBrowser: true`. Anyone who
 * can load the page can read the token, so this is blocked by default.
 *
 * This is a setup error, not an API error, so it is not a `NotionClientError`.
 */
export class BrowserTokenNotAllowedError extends Error {
  readonly name = "BrowserTokenNotAllowedError"

  constructor(
    message = "It looks like you're running in a browser. Using a Notion " +
      "token here is blocked by default: anyone who can load the page can " +
      "read the token and act as your connection. Keep the token on a " +
      "server instead. If only you can open this page and you accept the " +
      "risk, pass `dangerouslyAllowBrowser: true` to the Client. See " +
      "https://developers.notion.com/guides/get-started/handling-api-keys#calling-the-api-from-a-browser"
  ) {
    super(message)
  }
}

/**
 * Validates that a request path cannot change which endpoint it targets.
 * Throws InvalidPathParameterError if the path contains ".." segments,
 * including URL-encoded variants like %2e%2e, or a raw "?" or "#".
 */
export function validateRequestPath(rawPath: string): void {
  // The URL parser strips tab, newline, and CR before resolving dot segments,
  // so ".\t." must be treated as "..".
  const path = rawPath.replace(/[\t\n\r]/g, "")

  // Check for literal path traversal
  if (path.includes("..")) {
    throw new InvalidPathParameterError(
      `Request path "${rawPath}" contains path traversal sequence ".."`
    )
  }

  // The URL parser ends the path at a raw "?" or "#". A path parameter that
  // holds one would turn the rest of the endpoint path into a query string or
  // an unsent fragment, so the request would reach a different endpoint.
  if (/[?#]/.test(path)) {
    throw new InvalidPathParameterError(
      `Request path "${path}" contains a "?" or "#" character. Percent-encode it in path parameters, and pass query parameters with \`query\`.`
    )
  }

  // Check for URL-encoded path traversal (%2e = '.')
  // Only decode if path contains potential encoded dots
  if (/%2e/i.test(path)) {
    let decoded: string
    try {
      decoded = decodeURIComponent(path)
    } catch {
      // Invalid percent encoding - not a traversal concern
      return
    }
    if (decoded.includes("..")) {
      throw new InvalidPathParameterError(
        `Request path "${rawPath}" contains encoded path traversal sequence`
      )
    }
  }
}

/**
 * Reads a header by name from a `SupportedResponse["headers"]`, which is typed
 * as `unknown` because the SDK supports any `fetch` implementation. Handles
 * both a standard `Headers` object and a plain record. Header names are
 * case-insensitive per RFC 9110, so plain records are matched case-insensitively.
 */
export function getResponseHeader(
  headers: unknown,
  name: string
): string | undefined {
  if (!isObject(headers)) {
    return undefined
  }

  const get = headers["get"]
  if (typeof get === "function") {
    const value: unknown = get.call(headers, name)
    return typeof value === "string" ? value : undefined
  }

  const lowerName = name.toLowerCase()
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() !== lowerName) {
      continue
    }
    if (typeof value === "string") {
      return value
    }
    if (Array.isArray(value) && typeof value[0] === "string") {
      return value[0]
    }
  }
  return undefined
}

type HTTPResponseErrorCode = ClientErrorCode.ResponseError | APIErrorCode

type AdditionalData = Record<string, string | string[]>

class HTTPResponseError<
  Code extends HTTPResponseErrorCode,
> extends NotionClientErrorBase<Code> {
  readonly name: string = "HTTPResponseError"
  readonly code: Code
  readonly status: number
  readonly headers: SupportedResponse["headers"]
  readonly body: string
  readonly additional_data: AdditionalData | undefined
  readonly request_id: string | undefined
  /**
   * Value of the `cf-ray` response header, when present.
   */
  readonly ray_id: string | undefined

  constructor(args: {
    code: Code
    status: number
    message: string
    headers: SupportedResponse["headers"]
    rawBodyText: string
    additional_data: AdditionalData | undefined
    request_id: string | undefined
  }) {
    super(args.message)
    const { code, status, headers, rawBodyText, additional_data, request_id } =
      args
    this.code = code
    this.status = status
    this.headers = headers
    this.body = rawBodyText
    this.additional_data = additional_data
    this.request_id =
      request_id ?? getResponseHeader(headers, "x-notion-request-id")
    this.ray_id = getResponseHeader(headers, "cf-ray")
  }
}

const httpResponseErrorCodes: { [C in HTTPResponseErrorCode]: true } = {
  [ClientErrorCode.ResponseError]: true,
  [APIErrorCode.Unauthorized]: true,
  [APIErrorCode.RestrictedResource]: true,
  [APIErrorCode.ObjectNotFound]: true,
  [APIErrorCode.RateLimited]: true,
  [APIErrorCode.InvalidJSON]: true,
  [APIErrorCode.InvalidRequestURL]: true,
  [APIErrorCode.InvalidRequest]: true,
  [APIErrorCode.InvalidBeta]: true,
  [APIErrorCode.ValidationError]: true,
  [APIErrorCode.ConflictError]: true,
  [APIErrorCode.InternalServerError]: true,
  [APIErrorCode.ServiceOverload]: true,
  [APIErrorCode.ServiceUnavailable]: true,
  [APIErrorCode.GatewayTimeout]: true,
}

export function isHTTPResponseError(
  error: unknown
): error is UnknownHTTPResponseError | APIResponseError {
  if (!isNotionClientErrorWithCode(error, httpResponseErrorCodes)) {
    return false
  }

  type _assert = Assert<
    UnknownHTTPResponseError | APIResponseError,
    typeof error
  >

  return true
}

/**
 * Error thrown if an API call responds with an unknown error code, or does not respond with
 * a property-formatted error.
 */
export class UnknownHTTPResponseError extends HTTPResponseError<ClientErrorCode.ResponseError> {
  readonly name = "UnknownHTTPResponseError"

  constructor(args: {
    status: number
    message: string | undefined
    headers: SupportedResponse["headers"]
    rawBodyText: string
  }) {
    const ray_id = getResponseHeader(args.headers, "cf-ray")
    const request_id = getResponseHeader(args.headers, "x-notion-request-id")
    super({
      ...args,
      code: ClientErrorCode.ResponseError,
      message:
        args.message ??
        buildUnknownResponseMessage({
          status: args.status,
          contentType: getResponseHeader(args.headers, "content-type"),
          ray_id,
          request_id,
        }),
      additional_data: undefined,
      request_id,
    })
  }

  static isUnknownHTTPResponseError(
    error: unknown
  ): error is UnknownHTTPResponseError {
    return isNotionClientErrorWithCode(error, {
      [ClientErrorCode.ResponseError]: true,
    })
  }
}

const apiErrorCodes: { [C in APIErrorCode]: true } = {
  [APIErrorCode.Unauthorized]: true,
  [APIErrorCode.RestrictedResource]: true,
  [APIErrorCode.ObjectNotFound]: true,
  [APIErrorCode.RateLimited]: true,
  [APIErrorCode.InvalidJSON]: true,
  [APIErrorCode.InvalidRequestURL]: true,
  [APIErrorCode.InvalidRequest]: true,
  [APIErrorCode.InvalidBeta]: true,
  [APIErrorCode.ValidationError]: true,
  [APIErrorCode.ConflictError]: true,
  [APIErrorCode.InternalServerError]: true,
  [APIErrorCode.ServiceOverload]: true,
  [APIErrorCode.ServiceUnavailable]: true,
  [APIErrorCode.GatewayTimeout]: true,
}

/**
 * A response from the API indicating a problem.
 * Use the `code` property to handle various kinds of errors. All its possible values are in `APIErrorCode`.
 */
export class APIResponseError extends HTTPResponseError<APIErrorCode> {
  readonly name = "APIResponseError"
  readonly request_id: string | undefined

  static isAPIResponseError(error: unknown): error is APIResponseError {
    return isNotionClientErrorWithCode(error, apiErrorCodes)
  }
}

export function buildRequestError(
  response: SupportedResponse,
  bodyText: string
): APIResponseError | UnknownHTTPResponseError {
  const apiErrorResponseBody = parseAPIErrorResponseBody(bodyText)
  if (apiErrorResponseBody !== undefined) {
    return new APIResponseError({
      code: apiErrorResponseBody.code,
      message: apiErrorResponseBody.message,
      headers: response.headers,
      status: response.status,
      rawBodyText: bodyText,
      additional_data: apiErrorResponseBody.additional_data,
      request_id: apiErrorResponseBody.request_id,
    })
  }
  return new UnknownHTTPResponseError({
    message: undefined,
    headers: response.headers,
    status: response.status,
    rawBodyText: bodyText,
  })
}

/**
 * Builds the default message for an unrecognized HTTP response.
 *
 * A response with a Cloudflare Ray ID but no Notion request ID was answered
 * before it reached the API. The message surfaces the Ray ID rather than
 * leaving callers to infer it from an HTML body.
 */
function buildUnknownResponseMessage(args: {
  status: number
  contentType: string | undefined
  ray_id: string | undefined
  request_id: string | undefined
}): string {
  const { status, contentType, ray_id, request_id } = args
  const base = `Request to Notion API failed with status: ${status}`
  if (ray_id === undefined || request_id !== undefined) {
    return base
  }
  const contentTypeNote =
    contentType !== undefined ? ` (content-type: ${contentType})` : ""
  const blockedRequestNote =
    status === 403
      ? " This may mean the request was blocked by a network security rule."
      : ""
  return (
    `${base}. The response was returned by Notion's edge proxy before reaching ` +
    `the Notion API${contentTypeNote}.${blockedRequestNote} Cloudflare Ray ID: ` +
    `${ray_id}. Include this ID when contacting Notion support.`
  )
}

function parseAPIErrorResponseBody(body: string):
  | {
      code: APIErrorCode
      message: string
      additional_data: AdditionalData | undefined
      request_id: string | undefined
    }
  | undefined {
  if (typeof body !== "string") {
    return
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(body)
  } catch (parseError) {
    return
  }

  if (
    !isObject(parsed) ||
    typeof parsed["message"] !== "string" ||
    !isAPIErrorCode(parsed["code"])
  ) {
    return
  }

  const additional_data = parsed["additional_data"] as
    AdditionalData | undefined
  const request_id = parsed["request_id"] as string | undefined

  return {
    ...parsed,
    code: parsed["code"],
    message: parsed["message"],
    additional_data,
    request_id,
  }
}

function isAPIErrorCode(code: unknown): code is APIErrorCode {
  return typeof code === "string" && code in apiErrorCodes
}

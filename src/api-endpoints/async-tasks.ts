// cspell:disable-file
// Note: This is a generated file. DO NOT EDIT!

import type {
  PublicApiAsyncTaskStatusResultJsonValue,
  ResponseMetadata,
} from "./common"

type GetAsyncTaskPathParameters = {
  // The ID of the async task to retrieve.
  task_id: string
}

export type GetAsyncTaskParameters = GetAsyncTaskPathParameters

export type GetAsyncTaskResponse = ResponseMetadata &
  (
    | {
        object: "async_task"
        id: string
        status_url: string
        created_time: string
        operation: { surface: "rest" | "mcp"; name: string }
        status: "queued" | "running" | "retrying"
        poll_after_seconds: number
      }
    | {
        object: "async_task"
        id: string
        status_url: string
        created_time: string
        operation: { surface: "rest" | "mcp"; name: string }
        status: "succeeded"
        result: Record<string, PublicApiAsyncTaskStatusResultJsonValue>
      }
    | {
        object: "async_task"
        id: string
        status_url: string
        created_time: string
        operation: { surface: "rest" | "mcp"; name: string }
        status: "failed"
        error: {
          object: "error"
          message: string
          additional_data?: Record<string, string | Array<string>>
        } & (
          | {
              status: 400
              code:
                | "invalid_json"
                | "invalid_request_url"
                | "invalid_request"
                | "missing_version"
                | "invalid_beta"
                | "validation_error"
                | "invalid_credit_limit"
            }
          | { status: 401; code: "unauthorized" }
          | {
              status: 403
              code:
                | "restricted_resource"
                | "status_change_not_allowed"
                | "workspace_credits_exhausted"
                | "agent_credit_limit_reached"
            }
          | { status: 404; code: "object_not_found" | "directory_not_found" }
          | { status: 429; code: "rate_limited" }
          | { status: 529; code: "service_overload" }
          | { status: 500; code: "internal_server_error" }
          | { status: 503; code: "service_unavailable" }
          | { status: 504; code: "gateway_timeout" }
          | {
              status: 409
              code:
                "conflict_error" | "idempotency_key_reused" | "agent_deleted"
            }
          | { status: 406; code: "row_limit_exceeded" }
        )
      }
  )

/**
 * Retrieve an async task
 */
export const getAsyncTask = {
  method: "get",
  pathParams: ["task_id"],
  queryParams: [],
  bodyParams: [],

  path: (p: GetAsyncTaskPathParameters): string => `async_tasks/${p.task_id}`,
} as const

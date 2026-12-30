/**
 * Copyright 2026 Google LLC
 *
 * Licensed under the Apache License, Version 2.0 (the “License”);
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     https://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an “AS IS” BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */
import type { WebMCP } from "webmcp-types";

export type WebMCPTool<
  Args extends object = Record<string, unknown>,
  Result = unknown
> = Omit<WebMCP.ToolManagerTool, "signal" | "execute"> & {
  execute: WebMCP.ToolExecuteCallback<Args, Result>;
};

export type WebMCPOptions<
  Args extends object = Record<string, unknown>,
  Result = unknown
> = {
  /** Register the tool only while `true`. @default true */
  enabled?: boolean;
  /** While `true`, hold document tool readiness open via `waitForToolsUntil()`. @default false */
  pending?: boolean;
  /** Optional shaper applied to `execute`'s return value before returning it to the browser. */
  formatOutput?: (result: Result, args: Args) => unknown;
  /** Side effect invoked when `execute` throws, rejects, or returns an `Error` (unless aborted). */
  onError?: (error: unknown) => void;
};

export type WebMCPState = {
  /** Whether `window.toolManager` is available in this environment. */
  supported: boolean;
  /** Whether the tool is currently registered with the browser. */
  registered: boolean;
  /** Registration error, if `registerTool()` rejected or threw. */
  error: Error | null;
};

export function useWebMCP<
  Args extends object = Record<string, unknown>,
  Result = unknown
>(
  tool: WebMCPTool<Args, Result>,
  options: WebMCPOptions<Args, Result> &
    Required<Pick<WebMCPOptions<Args, Result>, "formatOutput">>
): WebMCPState;

export function useWebMCP<
  const TInputSchema extends object = object,
  const TOutputSchema extends object = object
>(
  tool: Omit<
    WebMCP.ToolManagerToolFromSchema<TInputSchema, TOutputSchema>,
    "signal"
  >,
  options?: Omit<WebMCPOptions, "formatOutput"> & { formatOutput?: never }
): WebMCPState;

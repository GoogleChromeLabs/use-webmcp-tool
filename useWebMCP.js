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
/// <reference types="webmcp-types" />

import * as React from "react";

// Stringify for error reporting without ever throwing itself
// (JSON.stringify throws on circular references and BigInt).
function safeStringify(value) {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

// Normalizes whatever `execute` returns into an MCP tool result so callers can
// return a plain string/object and still hand the agent a valid response.
function toToolResponse(value) {
  // Already a well-formed MCP tool result — pass it through untouched.
  if (value && typeof value === "object" && Array.isArray(value.content)) {
    return value;
  }

  // `execute` returned nothing — report a successful, empty result.
  if (value === undefined || value === null) {
    return { content: [] };
  }

  // Strings map directly to a single text block.
  if (typeof value === "string") {
    return { content: [{ type: "text", text: value }] };
  }

  // Anything else (objects, arrays, numbers) is serialized to JSON text.
  return { content: [{ type: "text", text: JSON.stringify(value) }] };
}

// Every failure becomes an explicit `isError` result, whatever was thrown —
// a thrown string or plain object must not read as success to the agent.
function toErrorResponse(error) {
  const text =
    error instanceof Error ||
    (error && typeof error === "object" && typeof error.message === "string")
      ? error.message
      : typeof error === "string"
        ? error
        : safeStringify(error);
  return { content: [{ type: "text", text }], isError: true };
}

// Tells the browser to hold off reading this document's tools until `promise`
// settles. Readiness is only a hint, so it's skipped where unsupported and its
// exceptions never break registration.
function waitForToolsUntil(promise) {
  try {
    document.modelContext?.waitForToolsUntil?.(promise);
  } catch {}
}

export function useWebMCP({
  name,
  description,
  inputSchema,
  outputSchema,
  annotations,
  execute,
  enabled = true,
  pending = false,
  formatOutput,
  onError,
}) {
  const [state, setState] = React.useState({
    supported: false,
    registered: false,
    error: null,
  });

  // Keep the latest callbacks in refs so a changing `execute` closure (which
  // captures props/state) does not force us to unregister and re-register the
  // tool on every render.
  const executeRef = React.useRef(execute);
  const formatOutputRef = React.useRef(formatOutput);
  const onErrorRef = React.useRef(onError);

  React.useEffect(() => {
    executeRef.current = execute;
    formatOutputRef.current = formatOutput;
    onErrorRef.current = onError;
  });

  // Only the parts an agent discovers should trigger re-registration. The
  // schemas and annotations are serialized so inline object literals don't
  // churn every render. (Key-order sensitive: `{a, b}` vs `{b, a}` re-registers
  // even though the objects are semantically identical — pass a stable literal.)
  const schemaKey = inputSchema ? JSON.stringify(inputSchema) : "";
  const outputSchemaKey = outputSchema ? JSON.stringify(outputSchema) : "";
  const annotationsKey = annotations ? JSON.stringify(annotations) : "";

  // `document.modelContext` is typically injected by a browser extension,
  // whose content script may run after this component mounts. Bumped when a
  // late injection is detected so the registration effect re-runs.
  const [detectTick, redetect] = React.useReducer((n) => n + 1, 0);

  // While `pending` is true (e.g. the data the tool depends on is loading),
  // keep one readiness promise open so the browser waits for this tool instead
  // of acting on an incomplete tool set. Settled when `pending` turns false or
  // the component unmounts.
  React.useEffect(() => {
    if (!pending) return;
    let settle;
    waitForToolsUntil(new Promise((resolve) => (settle = resolve)));
    return () => settle();
  }, [pending, detectTick]);

  React.useEffect(() => {
    const supported =
      typeof document !== "undefined" && Boolean(document.modelContext);

    if (!supported) {
      setState({ supported: false, registered: false, error: null });

      // Re-check briefly for a late-injected API instead of reporting
      // `supported: false` forever. Gives up after 10 seconds.
      if (typeof document === "undefined") return;
      let attempts = 0;
      const timer = setInterval(() => {
        if (document.modelContext) {
          clearInterval(timer);
          redetect();
        } else if (++attempts >= 20) {
          clearInterval(timer);
        }
      }, 500);
      return () => clearInterval(timer);
    }

    if (!enabled) {
      setState({ supported: true, registered: false, error: null });
      return;
    }

    const controller = new AbortController();

    (async () => {
      try {
        const registration = document.modelContext.registerTool(
          {
            name,
            description,
            inputSchema,
            outputSchema,
            annotations,
            async execute(args, options) {
              try {
                const result = await executeRef.current(args, options);
                const format = formatOutputRef.current;
                const shaped = format ? format(result, args) : result;
                // Treat a returned Error like a thrown one (`JSON.stringify(err)` is `{}`).
                if (shaped instanceof Error) throw shaped;
                // With `outputSchema`, return the raw value so it matches the schema.
                if (outputSchema) return shaped;
                return toToolResponse(shaped);
              } catch (error) {
                if (options?.signal?.aborted) throw error;
                onErrorRef.current?.(error);
                if (outputSchema) throw error;
                return toErrorResponse(error);
              }
            },
          },
          { signal: controller.signal }
        );
        // The document's tools are not ready until this registration settles.
        waitForToolsUntil(registration);
        await registration;

        if (!controller.signal.aborted) {
          setState({ supported: true, registered: true, error: null });
        }
      } catch (error) {
        // Ignore rejections from registrations cleaned up by this effect.
        if (!controller.signal.aborted) {
          setState({
            supported: true,
            registered: false,
            error: error instanceof Error ? error : new Error(safeStringify(error)),
          });
        }
      }
    })();

    // Aborting the signal is how WebMCP unregisters a tool, so this runs on
    // unmount and before every re-registration.
    return () => {
      controller.abort();
    };
    // `schemaKey`, `outputSchemaKey` and `annotationsKey` stand in for
    // `inputSchema`, `outputSchema` and `annotations` (content comparison,
    // above); `execute`/`formatOutput`/`onError` are read through refs by design.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [name, description, schemaKey, outputSchemaKey, annotationsKey, enabled, detectTick]);

  return state;
}

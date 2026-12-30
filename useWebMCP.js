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

// Tells the browser to hold off reading this document's tools until `promise`
// settles. Readiness is only a hint, so its exceptions (e.g. InvalidStateError
// when the document is not fully active) never break registration.
function waitForToolsUntil(promise) {
  try {
    window.toolManager?.waitForToolsUntil(promise);
  } catch {}
}

export function useWebMCP(
  { execute, ...tool },
  { enabled = true, pending = false, formatOutput, onError } = {}
) {
  const [state, setState] = React.useState({
    supported: false,
    registered: false,
    error: null,
  });

  // Keep the latest callbacks in a ref so a changing `execute` closure (which
  // captures props/state) does not force us to unregister and re-register the
  // tool on every render.
  const callbacksRef = React.useRef({ execute, formatOutput, onError });

  React.useEffect(() => {
    callbacksRef.current = { execute, formatOutput, onError };
  });

  // Only the parts an agent or caller discovers should trigger re-registration.
  // Serialized so inline object/array literals don't churn every render.
  // (Key-order sensitive: `{a, b}` vs `{b, a}` re-registers even though the
  // objects are semantically identical — pass a stable literal.)
  const toolKey = JSON.stringify(tool);

  // `window.toolManager` may be injected by a browser extension, whose content
  // script can run after this component mounts. Bumped when a late injection is
  // detected so the registration effect re-runs.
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
    if (typeof window === "undefined") return;

    if (!window.toolManager) {
      setState({ supported: false, registered: false, error: null });

      // Re-check briefly for a late-injected API instead of reporting
      // `supported: false` forever. Gives up after 10 seconds.
      let attempts = 0;
      const timer = setInterval(() => {
        if (window.toolManager) {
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
        const registration = window.toolManager.registerTool({
          ...tool,
          async execute(args, options) {
            try {
              const result = await callbacksRef.current.execute(args, options);
              const { formatOutput } = callbacksRef.current;
              const shaped = formatOutput ? formatOutput(result, args) : result;
              // Treat a returned Error like a thrown one (`JSON.stringify(err)` is `{}`).
              if (shaped instanceof Error) throw shaped;
              return shaped;
            } catch (error) {
              if (!options.signal.aborted) {
                callbacksRef.current.onError?.(error);
              }
              throw error;
            }
          },
          signal: controller.signal,
        });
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
            error: error instanceof Error ? error : new Error(String(error)),
          });
        }
      }
    })();

    // Aborting the signal is how WebMCP unregisters a tool, so this runs on
    // unmount and before every re-registration.
    return () => controller.abort();
    // `toolKey` stands in for `tool` (content comparison, above);
    // `execute`/`formatOutput`/`onError` are read through `callbacksRef` by design.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [toolKey, enabled, detectTick]);

  return state;
}

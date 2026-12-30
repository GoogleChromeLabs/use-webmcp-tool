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
import { describe, expectTypeOf, it } from "vitest";
import { useWebMCP, type WebMCPState } from "./useWebMCP.js";

const todoNlp = {
  description: "Add a todo",
  inputSchema: {
    type: "object",
    properties: {
      text: { type: "string" },
      priority: { type: "integer" },
    },
    required: ["text"],
  },
  outputSchema: {
    type: "object",
    properties: {
      id: { type: "number" },
      text: { type: "string" },
    },
    required: ["id", "text"],
  },
  annotations: {
    effectHint: "modifies",
    outputTrustHint: "trusted",
    audienceHint: "user",
  },
} as const;

describe("useWebMCP types", () => {
  it("infers execute args and return type from schemas", () => {
    const state = useWebMCP(
      {
        name: "add-todo",
        naturalLanguageProperties: todoNlp,
        execute(args, options) {
          expectTypeOf(args).toEqualTypeOf<{ text: string; priority?: number }>();
          expectTypeOf(options.signal).toEqualTypeOf<AbortSignal>();
          return { id: 1, text: args.text };
        },
        exposedToOrigins: ["https://example.com"],
        composedUnderAncestorOrigins: ["*"],
      },
      {
        enabled: true,
        pending: false,
        onError(error) {
          expectTypeOf(error).toEqualTypeOf<unknown>();
        },
      }
    );

    expectTypeOf(state).toEqualTypeOf<WebMCPState>();
  });

  it("rejects execute return values that do not match outputSchema", () => {
    useWebMCP({
      name: "add-todo",
      naturalLanguageProperties: todoNlp,
      // @ts-expect-error missing required `id` property
      execute(args) {
        return { text: args.text };
      },
    });
  });

  it("supports tools without naturalLanguageProperties", () => {
    useWebMCP({
      name: "internal-tool",
      execute(args, options) {
        expectTypeOf(args).toEqualTypeOf<Record<string, unknown>>();
        expectTypeOf(options.signal).toEqualTypeOf<AbortSignal>();
        return new Map([["ok", true]]);
      },
    });
  });

  it("supports formatOutput with inferred and explicit types", () => {
    useWebMCP(
      {
        name: "add-todo",
        execute: () => ({ raw: "blue" }),
      },
      {
        formatOutput(result, args) {
          expectTypeOf(result).toEqualTypeOf<{ raw: string }>();
          expectTypeOf(args).toEqualTypeOf<Record<string, unknown>>();
          return { ink: result.raw };
        },
      }
    );

    useWebMCP<{ text: string }, { raw: string }>(
      {
        name: "add-todo",
        execute(args) {
          expectTypeOf(args).toEqualTypeOf<{ text: string }>();
          return { raw: args.text };
        },
      },
      {
        formatOutput(result, args) {
          expectTypeOf(result).toEqualTypeOf<{ raw: string }>();
          expectTypeOf(args).toEqualTypeOf<{ text: string }>();
          return { ink: result.raw };
        },
      }
    );
  });

  it("disallows passing signal directly", () => {
    useWebMCP({
      name: "add-todo",
      execute: () => ({}),
      // @ts-expect-error signal is managed by useWebMCP
      signal: new AbortController().signal,
    });
  });
});

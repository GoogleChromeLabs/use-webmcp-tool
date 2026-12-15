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

import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { useWebMCP } from "./useWebMCP.js";

// Use Error instances so jsdom preserves the exception name in hook state.
function domException(message, name) {
  return Object.assign(new Error(message), { name });
}

// Track calls separately so the spy does not consume rejected promises.
function installFakeModelContext() {
  const tools = new Map();
  const registerTool = vi.fn();
  function fakeRegisterTool(tool, options = {}) {
    registerTool(tool, options);
    if (tools.has(tool.name)) {
      return Promise.reject(
        domException(`Duplicate tool name: ${tool.name}`, "InvalidStateError")
      );
    }
    tools.set(tool.name, tool);
    return new Promise((resolve, reject) => {
      if (options.signal) {
        options.signal.addEventListener("abort", () => {
          if (tools.get(tool.name) === tool) tools.delete(tool.name);
          reject(options.signal.reason);
        });
      }
      setTimeout(resolve, 0);
    });
  }
  document.modelContext = { registerTool: fakeRegisterTool };
  return { tools, registerTool };
}

const baseOptions = {
  name: "add-todo",
  description: "Add a todo",
  inputSchema: { type: "object", properties: { text: { type: "string" } } },
};

afterEach(() => {
  delete document.modelContext;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("registration lifecycle", () => {
  it("registers on mount and unregisters (via abort) on unmount", async () => {
    const { tools, registerTool } = installFakeModelContext();
    const { result, unmount } = renderHook(() =>
      useWebMCP({ ...baseOptions, execute: () => "ok" })
    );

    expect(result.current.registered).toBe(false);
    await waitFor(() => expect(result.current.registered).toBe(true));
    expect(result.current).toEqual({
      supported: true,
      registered: true,
      error: null,
    });
    expect(registerTool).toHaveBeenCalledTimes(1);
    const [tool] = registerTool.mock.calls[0];
    expect(tool.name).toBe("add-todo");
    expect(tool.description).toBe("Add a todo");
    expect(tool.inputSchema).toEqual(baseOptions.inputSchema);

    unmount();
    expect(tools.size).toBe(0);
  });

  it("passes outputSchema through to registerTool", () => {
    const { registerTool } = installFakeModelContext();
    const outputSchema = {
      type: "object",
      properties: { id: { type: "string" } },
      required: ["id"],
    };
    renderHook(() =>
      useWebMCP({ ...baseOptions, outputSchema, execute: () => "ok" })
    );

    expect(registerTool).toHaveBeenCalledTimes(1);
    const [tool] = registerTool.mock.calls[0];
    expect(tool.outputSchema).toEqual(outputSchema);
  });

  it("passes annotations through to registerTool", () => {
    const { registerTool } = installFakeModelContext();
    const annotations = {
      readOnlyHint: true,
      untrustedContentHint: false,
      consequentialHint: false,
    };
    renderHook(() =>
      useWebMCP({ ...baseOptions, annotations, execute: () => "ok" })
    );

    expect(registerTool).toHaveBeenCalledTimes(1);
    const [tool] = registerTool.mock.calls[0];
    expect(tool.annotations).toEqual(annotations);
  });

  it("reports supported: false when document.modelContext is absent", () => {
    const { result } = renderHook(() =>
      useWebMCP({ ...baseOptions, execute: () => "ok" })
    );
    expect(result.current).toEqual({
      supported: false,
      registered: false,
      error: null,
    });
  });

  it("registers exactly one live tool under StrictMode", async () => {
    const { tools, registerTool } = installFakeModelContext();
    const { result } = renderHook(
      () => useWebMCP({ ...baseOptions, execute: () => "ok" }),
      { wrapper: React.StrictMode }
    );

    // StrictMode mounts twice; the first registration must have been aborted.
    expect(registerTool).toHaveBeenCalledTimes(2);
    expect(tools.size).toBe(1);
    await waitFor(() => expect(result.current.registered).toBe(true));
  });

  it("does not report the abort of a registration cleaned up before it settles", async () => {
    const { tools } = installFakeModelContext();
    const { result } = renderHook(
      () => useWebMCP({ ...baseOptions, execute: () => "ok" }),
      { wrapper: React.StrictMode }
    );

    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(tools.size).toBe(1);
    expect(result.current).toEqual({
      supported: true,
      registered: true,
      error: null,
    });
  });

  it("surfaces a rejected registration through error", async () => {
    const rejection = domException("Disallowed by policy", "NotAllowedError");
    document.modelContext = {
      registerTool: () => Promise.reject(rejection),
    };
    const { result } = renderHook(() =>
      useWebMCP({ ...baseOptions, execute: () => "ok" })
    );

    await waitFor(() => expect(result.current.error).toBe(rejection));
    expect(result.current.supported).toBe(true);
    expect(result.current.registered).toBe(false);
  });

  it("surfaces a duplicate tool name as an error, keeping the first tool", async () => {
    const { tools } = installFakeModelContext();
    const first = renderHook(() =>
      useWebMCP({ ...baseOptions, execute: () => "first" })
    );
    const second = renderHook(() =>
      useWebMCP({ ...baseOptions, execute: () => "second" })
    );

    await waitFor(() =>
      expect(second.result.current.error?.name).toBe("InvalidStateError")
    );
    expect(second.result.current.registered).toBe(false);
    await waitFor(() => expect(first.result.current.registered).toBe(true));
    expect(await tools.get("add-todo").execute({})).toEqual({
      content: [{ type: "text", text: "first" }],
    });
  });

  it("ignores a previous registration's rejection after re-registering", async () => {
    let rejectFirst;
    document.modelContext = {
      registerTool: vi.fn()
        .mockImplementationOnce(() => new Promise((resolve, reject) => {
          rejectFirst = reject;
        }))
        .mockResolvedValue(undefined),
    };
    const { result, rerender } = renderHook(
      ({ name }) => useWebMCP({ ...baseOptions, name, execute: () => "ok" }),
      { initialProps: { name: "first" } }
    );

    rerender({ name: "second" });
    await act(async () => rejectFirst(new Error("old registration")));

    expect(result.current).toEqual({ supported: true, registered: true, error: null });
  });

  it("supports registerTool implementations that return nothing", async () => {
    document.modelContext = { registerTool: () => {} };
    const { result } = renderHook(() =>
      useWebMCP({ ...baseOptions, execute: () => "ok" })
    );

    await act(async () => {});
    expect(result.current).toEqual({ supported: true, registered: true, error: null });
  });

  it("honors the enabled flag, registering only while true", async () => {
    const { tools } = installFakeModelContext();
    const { result, rerender } = renderHook(
      ({ enabled }) => useWebMCP({ ...baseOptions, enabled, execute: () => "ok" }),
      { initialProps: { enabled: false } }
    );

    expect(result.current).toEqual({
      supported: true,
      registered: false,
      error: null,
    });
    expect(tools.size).toBe(0);

    rerender({ enabled: true });
    await waitFor(() => expect(result.current.registered).toBe(true));
    expect(tools.size).toBe(1);

    rerender({ enabled: false });
    expect(result.current.registered).toBe(false);
    expect(tools.size).toBe(0);
  });

  it("detects document.modelContext injected after mount", async () => {
    vi.useFakeTimers();
    const { result } = renderHook(() =>
      useWebMCP({ ...baseOptions, execute: () => "ok" })
    );
    expect(result.current.supported).toBe(false);

    installFakeModelContext();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });

    expect(result.current).toEqual({
      supported: true,
      registered: true,
      error: null,
    });
  });

  it("stops probing for a late-injected API after 10 seconds", () => {
    vi.useFakeTimers();
    const setIntervalSpy = vi.spyOn(globalThis, "clearInterval");
    const { result } = renderHook(() =>
      useWebMCP({ ...baseOptions, execute: () => "ok" })
    );

    act(() => {
      vi.advanceTimersByTime(11_000);
    });
    expect(result.current.supported).toBe(false);
    expect(setIntervalSpy).toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("surfaces a registration error, wrapping non-Error throws", () => {
    document.modelContext = {
      registerTool: () => {
        throw "NotAllowedError-ish string";
      },
    };
    const { result } = renderHook(() =>
      useWebMCP({ ...baseOptions, execute: () => "ok" })
    );

    expect(result.current.supported).toBe(true);
    expect(result.current.registered).toBe(false);
    expect(result.current.error).toBeInstanceOf(Error);
    expect(result.current.error.message).toContain("NotAllowedError-ish");
  });
});

describe("re-registration identity", () => {
  it("does not re-register when only the execute closure changes, but calls the latest one", async () => {
    const { tools, registerTool } = installFakeModelContext();
    const { rerender } = renderHook(
      ({ execute }) => useWebMCP({ ...baseOptions, execute }),
      { initialProps: { execute: () => "first" } }
    );

    rerender({ execute: () => "second" });
    expect(registerTool).toHaveBeenCalledTimes(1);

    const response = await tools.get("add-todo").execute({});
    expect(response).toEqual({ content: [{ type: "text", text: "second" }] });
  });

  it("does not re-register for a new inputSchema object with identical content", () => {
    const { registerTool } = installFakeModelContext();
    const schema = () => ({
      type: "object",
      properties: { text: { type: "string" } },
    });
    const { rerender } = renderHook(
      ({ inputSchema }) =>
        useWebMCP({ ...baseOptions, inputSchema, execute: () => "ok" }),
      { initialProps: { inputSchema: schema() } }
    );

    rerender({ inputSchema: schema() });
    expect(registerTool).toHaveBeenCalledTimes(1);
  });

  it("does not re-register for a new outputSchema object with identical content", () => {
    const { registerTool } = installFakeModelContext();
    const schema = () => ({
      type: "object",
      properties: { id: { type: "string" } },
    });
    const { rerender } = renderHook(
      ({ outputSchema }) =>
        useWebMCP({ ...baseOptions, outputSchema, execute: () => "ok" }),
      { initialProps: { outputSchema: schema() } }
    );

    rerender({ outputSchema: schema() });
    expect(registerTool).toHaveBeenCalledTimes(1);
  });

  it("re-registers when outputSchema changes", () => {
    const { registerTool } = installFakeModelContext();
    const { rerender } = renderHook(
      ({ outputSchema }) =>
        useWebMCP({ ...baseOptions, outputSchema, execute: () => "ok" }),
      { initialProps: { outputSchema: { type: "object" } } }
    );

    rerender({ outputSchema: { type: "string" } });
    expect(registerTool).toHaveBeenCalledTimes(2);
  });

  it("does not re-register for a new annotations object with identical content", () => {
    const { registerTool } = installFakeModelContext();
    const annots = () => ({ readOnlyHint: true });
    const { rerender } = renderHook(
      ({ annotations }) =>
        useWebMCP({ ...baseOptions, annotations, execute: () => "ok" }),
      { initialProps: { annotations: annots() } }
    );

    rerender({ annotations: annots() });
    expect(registerTool).toHaveBeenCalledTimes(1);
  });

  it("re-registers when annotations change", () => {
    const { registerTool } = installFakeModelContext();
    const { rerender } = renderHook(
      ({ annotations }) =>
        useWebMCP({ ...baseOptions, annotations, execute: () => "ok" }),
      { initialProps: { annotations: { readOnlyHint: true } } }
    );

    rerender({ annotations: { readOnlyHint: false } });
    expect(registerTool).toHaveBeenCalledTimes(2);
  });

  it("re-registers when the tool's discoverable identity changes", () => {
    const { tools, registerTool } = installFakeModelContext();
    const { rerender } = renderHook(
      ({ name }) => useWebMCP({ ...baseOptions, name, execute: () => "ok" }),
      { initialProps: { name: "add-todo" } }
    );

    rerender({ name: "add-item" });
    expect(registerTool).toHaveBeenCalledTimes(2);
    expect(tools.has("add-todo")).toBe(false);
    expect(tools.has("add-item")).toBe(true);
  });
});

describe("tool readiness (waitForToolsUntil)", () => {
  // Tracks each readiness promise passed to waitForToolsUntil and whether it
  // has settled, mirroring the spec's pending tool readiness promises.
  function installReadinessTracking() {
    const fake = installFakeModelContext();
    const promises = [];
    const settled = new Set();
    document.modelContext.waitForToolsUntil = vi.fn((promise) => {
      promises.push(promise);
      const done = () => settled.add(promise);
      promise.then(done, done);
    });
    const pendingCount = () =>
      promises.filter((promise) => !settled.has(promise)).length;
    return { ...fake, promises, pendingCount };
  }

  it("signals each registration until it settles", async () => {
    const { promises, pendingCount } = installReadinessTracking();
    const { result } = renderHook(() =>
      useWebMCP({ ...baseOptions, execute: () => "ok" })
    );

    expect(promises).toHaveLength(1);
    expect(pendingCount()).toBe(1);
    await waitFor(() => expect(result.current.registered).toBe(true));
    expect(pendingCount()).toBe(0);
  });

  it("holds readiness open while pending, settling when it turns false", async () => {
    const { pendingCount } = installReadinessTracking();
    const { result, rerender } = renderHook(
      ({ pending }) =>
        useWebMCP({ ...baseOptions, enabled: !pending, pending, execute: () => "ok" }),
      { initialProps: { pending: true } }
    );

    await act(async () => {});
    expect(result.current.registered).toBe(false);
    expect(pendingCount()).toBe(1);

    rerender({ pending: false });
    await waitFor(() => expect(result.current.registered).toBe(true));
    expect(pendingCount()).toBe(0);
  });

  it("keeps holding readiness while pending after the tool registered", async () => {
    const { promises, pendingCount } = installReadinessTracking();
    const { result, rerender } = renderHook(
      ({ pending }) => useWebMCP({ ...baseOptions, pending, execute: () => "ok" }),
      { initialProps: { pending: true } }
    );

    expect(promises).toHaveLength(2);
    await waitFor(() => expect(result.current.registered).toBe(true));
    expect(pendingCount()).toBe(1);

    rerender({ pending: false });
    await act(async () => {});
    expect(pendingCount()).toBe(0);
    expect(result.current.registered).toBe(true);
  });

  it("settles a pending readiness promise on unmount", async () => {
    const { pendingCount } = installReadinessTracking();
    const { unmount } = renderHook(() =>
      useWebMCP({ ...baseOptions, enabled: false, pending: true, execute: () => "ok" })
    );

    expect(pendingCount()).toBe(1);
    unmount();
    await act(async () => {});
    expect(pendingCount()).toBe(0);
  });

  it("registers normally when waitForToolsUntil is not implemented", async () => {
    installFakeModelContext();
    const { result } = renderHook(() =>
      useWebMCP({ ...baseOptions, pending: true, execute: () => "ok" })
    );

    await waitFor(() => expect(result.current.registered).toBe(true));
  });

  it("ignores waitForToolsUntil throwing, without surfacing an error", async () => {
    installFakeModelContext();
    document.modelContext.waitForToolsUntil = () => {
      throw domException("Document is not fully active", "InvalidStateError");
    };
    const { result } = renderHook(() =>
      useWebMCP({ ...baseOptions, pending: true, execute: () => "ok" })
    );

    await waitFor(() =>
      expect(result.current).toEqual({ supported: true, registered: true, error: null })
    );
  });
});

describe("result normalization", () => {
  async function executeWith(hookOptions, args = {}) {
    const { tools } = installFakeModelContext();
    renderHook(() => useWebMCP({ ...baseOptions, ...hookOptions }));
    return tools.get("add-todo").execute(args);
  }

  it("wraps a returned string in a text content block", async () => {
    const response = await executeWith({ execute: () => "Added!" });
    expect(response).toEqual({ content: [{ type: "text", text: "Added!" }] });
  });

  it("treats undefined/null returns as an empty successful result", async () => {
    expect(await executeWith({ execute: () => { } })).toEqual({ content: [] });
    expect(await executeWith({ execute: () => null })).toEqual({ content: [] });
  });

  it("passes through an already well-formed MCP result untouched", async () => {
    const canonical = { content: [{ type: "text", text: "hi" }], isError: false };
    const response = await executeWith({ execute: () => canonical });
    expect(response).toBe(canonical);
  });

  it("JSON-serializes objects and numbers into a text block", async () => {
    expect(await executeWith({ execute: () => ({ id: 7 }) })).toEqual({
      content: [{ type: "text", text: '{"id":7}' }],
    });
    expect(await executeWith({ execute: () => 42 })).toEqual({
      content: [{ type: "text", text: "42" }],
    });
  });

  it("applies formatOutput before normalization", async () => {
    const response = await executeWith(
      {
        execute: () => ({ id: 7 }),
        formatOutput: (result, args) => `#${result.id} for ${args.who}`,
      },
      { who: "sarah" }
    );
    expect(response).toEqual({
      content: [{ type: "text", text: "#7 for sarah" }],
    });
  });

  describe("with outputSchema", () => {
    const outputSchema = {
      type: "object",
      properties: { flights: { type: "array" } },
      required: ["flights"],
    };

    it("passes through plain objects untouched when outputSchema is set", async () => {
      const payload = { flights: [] };
      const response = await executeWith({
        outputSchema,
        execute: () => payload,
      });
      expect(response).toBe(payload);
    });

    it("passes through primitives, arrays, and null/undefined untouched when outputSchema is set", async () => {
      expect(
        await executeWith({ outputSchema: { type: "string" }, execute: () => "blue" })
      ).toBe("blue");
      expect(
        await executeWith({ outputSchema: { type: "number" }, execute: () => 42 })
      ).toBe(42);
      expect(
        await executeWith({ outputSchema: { type: "array" }, execute: () => [1, 2] })
      ).toEqual([1, 2]);
      expect(
        await executeWith({ outputSchema: { type: "null" }, execute: () => null })
      ).toBeNull();
      expect(
        await executeWith({ outputSchema: {}, execute: () => {} })
      ).toBeUndefined();
    });

    it("applies formatOutput and passes the result through untouched when outputSchema is set", async () => {
      const response = await executeWith(
        {
          outputSchema: {
            type: "object",
            properties: { ink: { type: "string" } },
            required: ["ink"],
          },
          execute: () => ({ raw: "blue" }),
          formatOutput: (result) => ({ ink: result.raw }),
        }
      );
      expect(response).toEqual({ ink: "blue" });
    });

    it("passes through structured error payloads untouched without calling onError", async () => {
      const onError = vi.fn();
      const payload = { error: "Pass departure and arrival airport codes." };
      const response = await executeWith({
        outputSchema: {
          anyOf: [
            outputSchema,
            { type: "object", properties: { error: { type: "string" } }, required: ["error"] },
          ],
        },
        execute: () => payload,
        onError,
      });
      expect(response).toBe(payload);
      expect(onError).not.toHaveBeenCalled();
    });

    it("calls onError and rethrows thrown or returned Errors when outputSchema is set", async () => {
      const onError = vi.fn();
      const boom = new Error("unexpected failure");
      await expect(
        executeWith({
          outputSchema,
          execute: () => {
            throw boom;
          },
          onError,
        })
      ).rejects.toBe(boom);
      expect(onError).toHaveBeenCalledWith(boom);

      const returnedError = new Error("returned failure");
      await expect(
        executeWith({
          outputSchema,
          execute: () => returnedError,
          onError,
        })
      ).rejects.toBe(returnedError);
      expect(onError).toHaveBeenCalledWith(returnedError);
    });
  });
});

describe("error normalization", () => {
  async function executeWith(hookOptions, args = {}) {
    const { tools } = installFakeModelContext();
    renderHook(() => useWebMCP({ ...baseOptions, ...hookOptions }));
    return tools.get("add-todo").execute(args);
  }

  it("turns a thrown Error into an isError result and calls onError", async () => {
    const onError = vi.fn();
    const boom = new Error("nope");
    const response = await executeWith({
      execute: () => {
        throw boom;
      },
      onError,
    });
    expect(response).toEqual({
      content: [{ type: "text", text: "nope" }],
      isError: true,
    });
    expect(onError).toHaveBeenCalledWith(boom);
  });

  it("marks a thrown non-Error string as isError, not success", async () => {
    const response = await executeWith({
      execute: () => {
        throw "not signed in";
      },
    });
    expect(response).toEqual({
      content: [{ type: "text", text: "not signed in" }],
      isError: true,
    });
  });

  it("marks a thrown plain object as isError with its JSON as text", async () => {
    const response = await executeWith({
      execute: () => {
        throw { code: 403 };
      },
    });
    expect(response).toEqual({
      content: [{ type: "text", text: '{"code":403}' }],
      isError: true,
    });
  });

  it("treats a returned Error like a thrown one: isError and onError", async () => {
    const onError = vi.fn();
    const boom = new Error("returned, not thrown");
    const response = await executeWith({ execute: () => boom, onError });
    expect(response).toEqual({
      content: [{ type: "text", text: "returned, not thrown" }],
      isError: true,
    });
    expect(onError).toHaveBeenCalledWith(boom);
  });

  it("turns a rejected async execute into an isError result", async () => {
    const response = await executeWith({
      execute: async () => Promise.reject(new Error("async nope")),
    });
    expect(response).toEqual({
      content: [{ type: "text", text: "async nope" }],
      isError: true,
    });
  });

  it("reports an unserializable (circular) return as an error, not a crash", async () => {
    const circular = {};
    circular.self = circular;
    const response = await executeWith({ execute: () => circular });
    expect(response.isError).toBe(true);
    expect(response.content[0].text).toMatch(/circular/i);
  });
});

describe("execute options and signal", () => {
  it("forwards args and options (including signal) to execute", async () => {
    const { tools } = installFakeModelContext();
    const executeSpy = vi.fn((args, options) => `done: ${args.text}`);
    renderHook(() => useWebMCP({ ...baseOptions, execute: executeSpy }));

    const controller = new AbortController();
    const response = await tools
      .get("add-todo")
      .execute({ text: "buy milk" }, { signal: controller.signal });

    expect(executeSpy).toHaveBeenCalledWith(
      { text: "buy milk" },
      { signal: controller.signal }
    );
    expect(response).toEqual({
      content: [{ type: "text", text: "done: buy milk" }],
    });
  });

  it("works when execute is called without options", async () => {
    const { tools } = installFakeModelContext();
    const executeSpy = vi.fn((args) => "ok");
    renderHook(() => useWebMCP({ ...baseOptions, execute: executeSpy }));

    const response = await tools.get("add-todo").execute({ text: "buy milk" });
    expect(executeSpy).toHaveBeenCalledWith({ text: "buy milk" }, undefined);
    expect(response).toEqual({
      content: [{ type: "text", text: "ok" }],
    });
  });

  it("allows execute to react to signal abortion", async () => {
    const { tools } = installFakeModelContext();
    const controller = new AbortController();
    const onError = vi.fn();

    const execute = vi.fn(async (args, { signal }) => {
      if (signal.aborted) {
        throw new Error("aborted before start");
      }
      return new Promise((resolve, reject) => {
        signal.addEventListener("abort", () => {
          reject(new Error("aborted during execution"));
        });
      });
    });

    renderHook(() => useWebMCP({ ...baseOptions, execute, onError }));

    const promise = tools
      .get("add-todo")
      .execute({ text: "buy milk" }, { signal: controller.signal });

    controller.abort();

    await expect(promise).rejects.toThrow("aborted during execution");
    expect(onError).not.toHaveBeenCalled();
  });

  it("rejects with AbortError thrown via signal.throwIfAborted(), without onError", async () => {
    const { tools } = installFakeModelContext();
    const onError = vi.fn();
    const controller = new AbortController();
    controller.abort();

    const execute = vi.fn((args, { signal }) => {
      signal.throwIfAborted();
      return "never reached";
    });

    renderHook(() => useWebMCP({ ...baseOptions, execute, onError }));

    await expect(
      tools.get("add-todo").execute({}, { signal: controller.signal })
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(onError).not.toHaveBeenCalled();
  });

  it.each(["Error", "AbortError"])("reports %s while the signal is not aborted", async (name) => {
    const { tools } = installFakeModelContext();
    const onError = vi.fn();
    const controller = new AbortController();

    renderHook(() =>
      useWebMCP({
        ...baseOptions,
        execute: () => {
          throw Object.assign(new Error("nope"), { name });
        },
        onError,
      })
    );

    const response = await tools
      .get("add-todo")
      .execute({}, { signal: controller.signal });

    expect(response).toEqual({
      content: [{ type: "text", text: "nope" }],
      isError: true,
    });
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it("forwards options to the updated execute closure after re-render", async () => {
    const { tools } = installFakeModelContext();
    const firstExecute = vi.fn(() => "first");
    const secondExecute = vi.fn((args, options) => `second: ${args.text}`);
    const { rerender } = renderHook(
      ({ execute }) => useWebMCP({ ...baseOptions, execute }),
      { initialProps: { execute: firstExecute } }
    );

    rerender({ execute: secondExecute });

    const controller = new AbortController();
    const response = await tools
      .get("add-todo")
      .execute({ text: "buy milk" }, { signal: controller.signal });

    expect(firstExecute).not.toHaveBeenCalled();
    expect(secondExecute).toHaveBeenCalledWith(
      { text: "buy milk" },
      { signal: controller.signal }
    );
    expect(response).toEqual({
      content: [{ type: "text", text: "second: buy milk" }],
    });
  });
});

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
function installFakeToolManager() {
  const tools = new Map();
  const registerTool = vi.fn();
  function fakeRegisterTool(tool) {
    registerTool(tool);
    if (tools.has(tool.name)) {
      return Promise.reject(
        domException(`Duplicate tool name: ${tool.name}`, "InvalidStateError")
      );
    }
    tools.set(tool.name, tool);
    return new Promise((resolve, reject) => {
      if (tool.signal) {
        tool.signal.addEventListener("abort", () => {
          if (tools.get(tool.name) === tool) tools.delete(tool.name);
          reject(tool.signal.reason);
        });
      }
      setTimeout(resolve, 0);
    });
  }
  window.toolManager = {
    registerTool: fakeRegisterTool,
    waitForToolsUntil: vi.fn(),
  };
  return { tools, registerTool };
}

const baseTool = {
  name: "add-todo",
  naturalLanguageProperties: {
    description: "Add a todo",
    inputSchema: { type: "object", properties: { text: { type: "string" } } },
    outputSchema: { type: "object", properties: { id: { type: "string" } } },
  },
};

function renderTool(toolOverrides = {}, hookOptions, renderOptions) {
  return renderHook(
    ({ tool, options }) =>
      useWebMCP({ ...baseTool, execute: () => ({ id: "1" }), ...tool }, options),
    { initialProps: { tool: toolOverrides, options: hookOptions }, ...renderOptions }
  );
}

function callTool(tools, name, args = {}, signal = new AbortController().signal) {
  return tools.get(name).execute(args, { signal });
}

async function executeWith(toolOverrides, hookOptions, args = {}) {
  const { tools } = installFakeToolManager();
  renderTool(toolOverrides, hookOptions);
  return callTool(tools, "add-todo", args);
}

afterEach(() => {
  delete window.toolManager;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("registration lifecycle", () => {
  it("registers on mount and unregisters (via abort) on unmount", async () => {
    const { tools, registerTool } = installFakeToolManager();
    const { result, unmount } = renderTool();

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
    expect(tool.naturalLanguageProperties).toEqual(
      baseTool.naturalLanguageProperties
    );
    expect(tool.signal).toBeInstanceOf(AbortSignal);
    expect(tool.signal.aborted).toBe(false);

    unmount();
    expect(tool.signal.aborted).toBe(true);
    expect(tools.size).toBe(0);
  });

  it("registers a tool without naturalLanguageProperties", async () => {
    const { tools, registerTool } = installFakeToolManager();
    const { result } = renderHook(() =>
      useWebMCP({ name: "internal-tool", execute: () => "ok" })
    );

    await waitFor(() => expect(result.current.registered).toBe(true));
    const [tool] = registerTool.mock.calls[0];
    expect(tool.name).toBe("internal-tool");
    expect(tool.naturalLanguageProperties).toBeUndefined();
    expect(await callTool(tools, "internal-tool")).toBe("ok");
  });

  it("passes title and annotations inside naturalLanguageProperties to registerTool", () => {
    const { registerTool } = installFakeToolManager();
    const naturalLanguageProperties = {
      title: "Add Todo",
      description: "Add a todo",
      inputSchema: { type: "object", properties: { text: { type: "string" } } },
      outputSchema: { type: "object", properties: { id: { type: "string" } } },
      annotations: {
        effectHint: "modifies",
        outputTrustHint: "trusted",
        audienceHint: "user",
      },
    };
    renderTool({ naturalLanguageProperties });

    expect(registerTool).toHaveBeenCalledTimes(1);
    const [tool] = registerTool.mock.calls[0];
    expect(tool.naturalLanguageProperties).toEqual(naturalLanguageProperties);
  });

  it("passes exposedToOrigins and composedUnderAncestorOrigins through to registerTool", () => {
    const { registerTool } = installFakeToolManager();
    const exposedToOrigins = ["https://app.example.com"];
    const composedUnderAncestorOrigins = ["*"];
    renderTool({ exposedToOrigins, composedUnderAncestorOrigins });

    expect(registerTool).toHaveBeenCalledTimes(1);
    const [tool] = registerTool.mock.calls[0];
    expect(tool.exposedToOrigins).toEqual(exposedToOrigins);
    expect(tool.composedUnderAncestorOrigins).toEqual(
      composedUnderAncestorOrigins
    );
  });

  it("leaves optional origin arrays undefined when not provided", () => {
    const { registerTool } = installFakeToolManager();
    renderTool();

    const [tool] = registerTool.mock.calls[0];
    expect(tool.exposedToOrigins).toBeUndefined();
    expect(tool.composedUnderAncestorOrigins).toBeUndefined();
  });

  it("reports supported: false when window.toolManager is absent", () => {
    const { result } = renderTool();
    expect(result.current).toEqual({
      supported: false,
      registered: false,
      error: null,
    });
  });

  it("registers one live tool under StrictMode without reporting the first abort", async () => {
    const { tools, registerTool } = installFakeToolManager();
    const { result } = renderTool({}, undefined, { wrapper: React.StrictMode });

    // StrictMode mounts twice; the first registration must have been aborted.
    expect(registerTool).toHaveBeenCalledTimes(2);
    expect(tools.size).toBe(1);
    await waitFor(() => expect(result.current.registered).toBe(true));
    expect(result.current).toEqual({
      supported: true,
      registered: true,
      error: null,
    });
  });

  it("surfaces a rejected registration through error", async () => {
    const rejection = domException(
      "Origin is not potentially trustworthy",
      "SecurityError"
    );
    window.toolManager = {
      registerTool: () => Promise.reject(rejection),
      waitForToolsUntil: vi.fn(),
    };
    const { result } = renderTool();

    await waitFor(() => expect(result.current.error).toBe(rejection));
    expect(result.current.supported).toBe(true);
    expect(result.current.registered).toBe(false);
  });

  it("surfaces a duplicate tool name as an error, keeping the first tool", async () => {
    const { tools } = installFakeToolManager();
    const first = renderTool({ execute: () => ({ id: "first" }) });
    const second = renderTool({ execute: () => ({ id: "second" }) });

    await waitFor(() =>
      expect(second.result.current.error?.name).toBe("InvalidStateError")
    );
    expect(second.result.current.registered).toBe(false);
    await waitFor(() => expect(first.result.current.registered).toBe(true));
    expect(await callTool(tools, "add-todo")).toEqual({ id: "first" });
  });

  it("ignores a previous registration's rejection after re-registering", async () => {
    const first = Promise.withResolvers();
    window.toolManager = {
      registerTool: vi
        .fn()
        .mockReturnValueOnce(first.promise)
        .mockResolvedValue(),
      waitForToolsUntil: vi.fn(),
    };
    const { result, rerender } = renderTool({ name: "first" });

    rerender({ tool: { name: "second" } });
    await act(async () => first.reject(new Error("old registration")));

    expect(result.current).toEqual({
      supported: true,
      registered: true,
      error: null,
    });
  });

  it("honors the enabled flag, registering only while true", async () => {
    const { tools } = installFakeToolManager();
    const { result, rerender } = renderTool({}, { enabled: false });

    expect(result.current).toEqual({
      supported: true,
      registered: false,
      error: null,
    });
    expect(tools.size).toBe(0);

    rerender({ options: { enabled: true } });
    await waitFor(() => expect(result.current.registered).toBe(true));
    expect(tools.size).toBe(1);

    rerender({ options: { enabled: false } });
    expect(result.current.registered).toBe(false);
    expect(tools.size).toBe(0);
  });

  it("detects window.toolManager injected after mount", async () => {
    vi.useFakeTimers();
    const { result } = renderTool();
    expect(result.current.supported).toBe(false);

    installFakeToolManager();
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
    const clearIntervalSpy = vi.spyOn(globalThis, "clearInterval");
    const { result } = renderTool();

    act(() => {
      vi.advanceTimersByTime(11_000);
    });
    expect(result.current.supported).toBe(false);
    expect(clearIntervalSpy).toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("surfaces a registration error, wrapping non-Error throws", () => {
    window.toolManager = {
      registerTool: () => {
        throw "InvalidStateError-ish string";
      },
      waitForToolsUntil: vi.fn(),
    };
    const { result } = renderTool();

    expect(result.current.supported).toBe(true);
    expect(result.current.registered).toBe(false);
    expect(result.current.error).toBeInstanceOf(Error);
    expect(result.current.error.message).toContain("InvalidStateError-ish");
  });
});

describe("re-registration identity", () => {
  it("does not re-register when only the execute closure changes, but calls the latest one", async () => {
    const { tools, registerTool } = installFakeToolManager();
    const { rerender } = renderTool({ execute: () => ({ id: "first" }) });

    rerender({ tool: { execute: () => ({ id: "second" }) } });
    expect(registerTool).toHaveBeenCalledTimes(1);

    const response = await callTool(tools, "add-todo");
    expect(response).toEqual({ id: "second" });
  });

  it("does not re-register for a new naturalLanguageProperties object with identical content", () => {
    const { registerTool } = installFakeToolManager();
    const makeProps = () => ({
      title: "Add Todo",
      description: "Add a todo",
      inputSchema: { type: "object", properties: { text: { type: "string" } } },
      outputSchema: { type: "object", properties: { id: { type: "string" } } },
      annotations: { effectHint: "modifies" },
    });
    const { rerender } = renderTool({
      naturalLanguageProperties: makeProps(),
    });

    rerender({ tool: { naturalLanguageProperties: makeProps() } });
    expect(registerTool).toHaveBeenCalledTimes(1);
  });

  it("re-registers when naturalLanguageProperties changes", () => {
    const { registerTool } = installFakeToolManager();
    const { rerender } = renderTool({
      naturalLanguageProperties: {
        ...baseTool.naturalLanguageProperties,
        annotations: { effectHint: "none" },
      },
    });

    rerender({
      tool: {
        naturalLanguageProperties: {
          ...baseTool.naturalLanguageProperties,
          annotations: { effectHint: "consequential" },
        },
      },
    });
    expect(registerTool).toHaveBeenCalledTimes(2);
  });

  it("does not re-register for new origin arrays with identical content", () => {
    const { registerTool } = installFakeToolManager();
    const { rerender } = renderTool({
      exposedToOrigins: ["https://a.example"],
      composedUnderAncestorOrigins: ["https://parent.example"],
    });

    rerender({
      tool: {
        exposedToOrigins: ["https://a.example"],
        composedUnderAncestorOrigins: ["https://parent.example"],
      },
    });
    expect(registerTool).toHaveBeenCalledTimes(1);
  });

  it("re-registers when exposedToOrigins or composedUnderAncestorOrigins changes", () => {
    const { registerTool } = installFakeToolManager();
    const { rerender } = renderTool({
      exposedToOrigins: ["https://a.example"],
      composedUnderAncestorOrigins: [],
    });

    rerender({
      tool: {
        exposedToOrigins: ["https://b.example"],
        composedUnderAncestorOrigins: [],
      },
    });
    expect(registerTool).toHaveBeenCalledTimes(2);

    rerender({
      tool: {
        exposedToOrigins: ["https://b.example"],
        composedUnderAncestorOrigins: ["*"],
      },
    });
    expect(registerTool).toHaveBeenCalledTimes(3);
  });

  it("re-registers when the tool's name changes", () => {
    const { tools, registerTool } = installFakeToolManager();
    const { rerender } = renderTool({ name: "add-todo" });

    rerender({ tool: { name: "add-item" } });
    expect(registerTool).toHaveBeenCalledTimes(2);
    expect(tools.has("add-todo")).toBe(false);
    expect(tools.has("add-item")).toBe(true);
  });
});

describe("tool readiness (waitForToolsUntil)", () => {
  // Tracks each readiness promise passed to waitForToolsUntil and whether it
  // has settled, mirroring the spec's pending tool readiness promises.
  function installReadinessTracking() {
    const fake = installFakeToolManager();
    const promises = [];
    let pending = 0;
    window.toolManager.waitForToolsUntil = vi.fn((promise) => {
      promises.push(promise);
      pending++;
      const done = () => pending--;
      promise.then(done, done);
    });
    return { ...fake, promises, pendingCount: () => pending };
  }

  it("signals each registration until it settles", async () => {
    const { promises, pendingCount } = installReadinessTracking();
    const { result } = renderTool();

    expect(promises).toHaveLength(1);
    expect(pendingCount()).toBe(1);
    await waitFor(() => expect(result.current.registered).toBe(true));
    expect(pendingCount()).toBe(0);
  });

  it("holds readiness open while pending, settling when it turns false", async () => {
    const { pendingCount } = installReadinessTracking();
    const { result, rerender } = renderTool({}, { enabled: false, pending: true });

    await act(async () => {});
    expect(result.current.registered).toBe(false);
    expect(pendingCount()).toBe(1);

    rerender({ options: { enabled: true, pending: false } });
    await waitFor(() => expect(result.current.registered).toBe(true));
    expect(pendingCount()).toBe(0);
  });

  it("keeps holding readiness while pending after the tool registered", async () => {
    const { promises, pendingCount } = installReadinessTracking();
    const { result, rerender } = renderTool({}, { pending: true });

    expect(promises).toHaveLength(2);
    await waitFor(() => expect(result.current.registered).toBe(true));
    expect(pendingCount()).toBe(1);

    rerender({ options: { pending: false } });
    await act(async () => {});
    expect(pendingCount()).toBe(0);
    expect(result.current.registered).toBe(true);
  });

  it("settles a pending readiness promise on unmount", async () => {
    const { pendingCount } = installReadinessTracking();
    const { unmount } = renderTool({}, { enabled: false, pending: true });

    expect(pendingCount()).toBe(1);
    unmount();
    await act(async () => {});
    expect(pendingCount()).toBe(0);
  });

  it("ignores waitForToolsUntil throwing, without surfacing an error", async () => {
    installFakeToolManager();
    window.toolManager.waitForToolsUntil = () => {
      throw domException("Document is not fully active", "InvalidStateError");
    };
    const { result } = renderTool({}, { pending: true });

    await waitFor(() =>
      expect(result.current).toEqual({
        supported: true,
        registered: true,
        error: null,
      })
    );
  });
});

describe("execute return values and formatOutput", () => {
  it("passes through plain objects untouched", async () => {
    const payload = { id: "7", text: "Buy milk" };
    const response = await executeWith({ execute: () => payload });
    expect(response).toBe(payload);
  });

  it("passes through primitives, arrays, and null/undefined untouched", async () => {
    expect(await executeWith({ execute: () => "blue" })).toBe("blue");
    expect(await executeWith({ execute: () => 42 })).toBe(42);
    expect(await executeWith({ execute: () => [1, 2] })).toEqual([1, 2]);
    expect(await executeWith({ execute: () => null })).toBeNull();
    expect(await executeWith({ execute: () => {} })).toBeUndefined();
  });

  it("passes through structured-cloneable values untouched for non-NL tools", async () => {
    const { tools } = installFakeToolManager();
    const map = new Map([["a", 1]]);
    renderHook(() => useWebMCP({ name: "get-map", execute: () => map }));
    expect(await callTool(tools, "get-map")).toBe(map);
  });

  it("applies formatOutput and passes the shaped value through untouched", async () => {
    const response = await executeWith(
      { execute: () => ({ raw: "blue" }) },
      {
        formatOutput: (result, args) => ({
          ink: result.raw,
          who: args.who,
        }),
      },
      { who: "sarah" }
    );
    expect(response).toEqual({ ink: "blue", who: "sarah" });
  });

  it("passes through structured error payloads untouched without calling onError", async () => {
    const onError = vi.fn();
    const payload = { error: "Pass departure and arrival airport codes." };
    const response = await executeWith({ execute: () => payload }, { onError });
    expect(response).toBe(payload);
    expect(onError).not.toHaveBeenCalled();
  });
});

describe("execute error handling", () => {
  it("calls onError and rethrows a thrown Error", async () => {
    const onError = vi.fn();
    const boom = new Error("nope");
    await expect(
      executeWith(
        {
          execute: () => {
            throw boom;
          },
        },
        { onError }
      )
    ).rejects.toBe(boom);
    expect(onError).toHaveBeenCalledWith(boom);
  });

  it("calls onError and rethrows a thrown non-Error value", async () => {
    const onError = vi.fn();
    await expect(
      executeWith(
        {
          execute: () => {
            throw "not signed in";
          },
        },
        { onError }
      )
    ).rejects.toBe("not signed in");
    expect(onError).toHaveBeenCalledWith("not signed in");

    const plain = { code: 403 };
    await expect(
      executeWith(
        {
          execute: () => {
            throw plain;
          },
        },
        { onError }
      )
    ).rejects.toBe(plain);
    expect(onError).toHaveBeenCalledWith(plain);
  });

  it("treats a returned Error like a thrown one: calls onError and rejects", async () => {
    const onError = vi.fn();
    const boom = new Error("returned, not thrown");
    await expect(
      executeWith({ execute: () => boom }, { onError })
    ).rejects.toBe(boom);
    expect(onError).toHaveBeenCalledWith(boom);
  });

  it("calls onError and rethrows a rejected async execute", async () => {
    const onError = vi.fn();
    const boom = new Error("async nope");
    await expect(
      executeWith(
        { execute: async () => Promise.reject(boom) },
        { onError }
      )
    ).rejects.toBe(boom);
    expect(onError).toHaveBeenCalledWith(boom);
  });
});

describe("execute options and signal", () => {
  it("forwards args and options (including signal) to execute", async () => {
    const { tools } = installFakeToolManager();
    const executeSpy = vi.fn((args, options) => ({ done: args.text }));
    renderTool({ execute: executeSpy });

    const controller = new AbortController();
    const response = await callTool(
      tools,
      "add-todo",
      { text: "buy milk" },
      controller.signal
    );

    expect(executeSpy).toHaveBeenCalledWith(
      { text: "buy milk" },
      { signal: controller.signal }
    );
    expect(response).toEqual({ done: "buy milk" });
  });

  it("allows execute to react to signal abortion", async () => {
    const { tools } = installFakeToolManager();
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

    renderTool({ execute }, { onError });

    const promise = callTool(
      tools,
      "add-todo",
      { text: "buy milk" },
      controller.signal
    );

    controller.abort();

    await expect(promise).rejects.toThrow("aborted during execution");
    expect(onError).not.toHaveBeenCalled();
  });

  it("rejects with AbortError thrown via signal.throwIfAborted(), without onError", async () => {
    const { tools } = installFakeToolManager();
    const onError = vi.fn();
    const controller = new AbortController();
    controller.abort();

    const execute = vi.fn((args, { signal }) => {
      signal.throwIfAborted();
      return "never reached";
    });

    renderTool({ execute }, { onError });

    await expect(
      callTool(tools, "add-todo", {}, controller.signal)
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(onError).not.toHaveBeenCalled();
  });

  it.each(["Error", "AbortError"])(
    "calls onError and rethrows %s while the signal is not aborted",
    async (name) => {
      const { tools } = installFakeToolManager();
      const onError = vi.fn();
      const controller = new AbortController();
      const err = Object.assign(new Error("nope"), { name });

      renderTool(
        {
          execute: () => {
            throw err;
          },
        },
        { onError }
      );

      await expect(
        callTool(tools, "add-todo", {}, controller.signal)
      ).rejects.toBe(err);
      expect(onError).toHaveBeenCalledWith(err);
    }
  );

  it("forwards options to the updated execute closure after re-render", async () => {
    const { tools } = installFakeToolManager();
    const firstExecute = vi.fn(() => "first");
    const secondExecute = vi.fn((args, options) => `second: ${args.text}`);
    const { rerender } = renderTool({ execute: firstExecute });

    rerender({ tool: { execute: secondExecute } });

    const controller = new AbortController();
    const response = await callTool(
      tools,
      "add-todo",
      { text: "buy milk" },
      controller.signal
    );

    expect(firstExecute).not.toHaveBeenCalled();
    expect(secondExecute).toHaveBeenCalledWith(
      { text: "buy milk" },
      { signal: controller.signal }
    );
    expect(response).toBe("second: buy milk");
  });
});

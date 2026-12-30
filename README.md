# Use-Webmcp-Tool

A hook that registers a [WebMCP](https://webmachinelearning.github.io/webmcp/) tool with the browser and ties its lifecycle to a React component.

> This is maintained by Chrome, and will be updated with any spec changes. The hook feature-detects and degrades to a no-op everywhere the API is absent.

---

## Install

```bash
npm install use-webmcp-tool
```

Requires React 18+ as a peer dependency. Ships as ESM with TypeScript types included — no runtime dependencies.

---

## What it does

WebMCP lets a page expose JavaScript functions as "tools" that an AI agent (browser-built-in, iframe-hosted, or extension) or another document can discover and call. The site author can expose functionality, and the agent uses this instead of scraping the DOM, a11y tree, or using screenshots.

The raw WebMCP API looks like this:

```js
const controller = new AbortController();

window.toolManager.registerTool({
  name: "add-todo",
  naturalLanguageProperties: {
    description: "Add a new item to the user's active todo list",
    inputSchema: {
      type: "object",
      properties: {
        text: { type: "string", description: "The text content of the todo item" },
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
  },
  async execute({ text }) {
    const { id } = await addTodo(text);
    return { id, text };
  },
  signal: controller.signal,
});

// Unregister later:
controller.abort();
```

`useWebMCP` wraps that lifecycle-bound API in the declarative, lifecycle-managed model React developers already use for everything else:

```jsx
import { useWebMCP } from "use-webmcp-tool";

function TodoTools({ addTodo }) {
  const { supported, registered } = useWebMCP({
    name: "add-todo",
    naturalLanguageProperties: {
      description: "Add a new item to the user's active todo list",
      inputSchema: {
        type: "object",
        properties: {
          text: { type: "string", description: "The text content of the todo item" },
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
    },
    async execute({ text }) {
      const { id } = await addTodo(text);
      return { id, text };
    },
  });

  if (!supported) return null;
  return <p>{registered ? "🤖 Agent tools ready" : "…"}</p>;
}
```

The tool is registered when the component mounts and **unregistered automatically when it unmounts**. This is designed so that the set of tools an agent sees stays in lockstep with what is actually on screen.

---

## API

`useWebMCP(tool, options?)` accepts a [`ToolManagerTool`](https://webmachinelearning.github.io/webmcp/#dictdef-toolmanagertool) dictionary (without `signal`, which the hook manages) and an optional React hook options object:

```ts
const { supported, registered, error } = useWebMCP(
  {
    name,                         // string — tool identifier (required)
    naturalLanguageProperties,    // WebMCP.NaturalLanguageProperties — { title?, description, inputSchema, outputSchema, annotations? } (optional)
    execute,                      // (args, { signal }) => result | Promise<result> (required)
    exposedToOrigins,             // string[] — origins allowed to discover and execute this tool via ToolSource (optional)
    composedUnderAncestorOrigins, // string[] — ancestor origins under which the browser agent may compose this tool, or ["*"] (optional)
  },
  {
    enabled = true,               // boolean — register only while true
    pending = false,              // boolean — while true, tell the browser the tools aren't ready yet
    formatOutput,                 // (result, args) => any — optional shaper for the execute result
    onError,                      // (error) => void — optional side-effect when execute throws
  }
);
```

**`naturalLanguageProperties`**

- `title` (`string`, optional) — human-readable label for display in user interfaces
- `description` (`string`, required) — natural-language description for the agent (must not be empty)
- `inputSchema` (`object`, required) — JSON Schema describing the tool's input arguments
- `outputSchema` (`object`, required) — JSON Schema describing the expected result structure
- `annotations` (`WebMCP.ToolAnnotations`, optional) — semantic hints:
  - `effectHint`: `"unknown" | "none" | "modifies" | "consequential"`
  - `outputTrustHint`: `"unknown" | "trusted" | "untrusted"`
  - `audienceHint`: `"unknown" | "user" | "developer"`

Only tools with `naturalLanguageProperties` are exposed to the browser agent; their inputs and outputs are JSON-serialized. Omitting `naturalLanguageProperties` registers a document-to-document tool (discoverable via `ToolSource`), whose inputs and outputs are structured-cloned.

**Returns**

| field        | type             | meaning                                                                                              |
| ------------ | ---------------- | ---------------------------------------------------------------------------------------------------- |
| `supported`  | `boolean`        | `window.toolManager` exists in this environment.                                                     |
| `registered` | `boolean`        | The tool is currently registered with the browser.                                                   |
| `error`      | `Error \| null`  | Registration error, e.g. `InvalidStateError` (duplicate/invalid name), `SecurityError` (invalid origin), or `TypeError` (invalid schema). |

**`execute` parameters, return values, and errors**:

`execute` receives `(args, { signal })`, where `signal` is an [`AbortSignal`](https://developer.mozilla.org/en-US/docs/Web/API/AbortSignal) provided by the browser/agent to handle cancellation if the call is aborted or timed out.

Return values (after `formatOutput`, if provided) are passed through untouched to the browser — matching the declared `outputSchema` for natural-language tools, or structured-cloned for document-to-document tools.

Errors and cancellation:

- a **thrown value** — `Error` or not — or a **returned `Error`**: calls `onError` and rethrows so the browser rejects `Tool.execute()` with a [`ToolExecutionError`](https://webmachinelearning.github.io/webmcp/#toolexecutionerror) carrying the error message and cause
- a throw or rejection **after `signal` aborts** → rethrown as is, without `onError`: a cancelled call is not a tool error

**Tool readiness (`pending`)**:

The hook uses `window.toolManager.waitForToolsUntil()` to tell the browser when the page's tools aren't ready yet, so the agent doesn't act on an incomplete set:

- each registration counts as "not ready" until `registerTool()` settles (automatic)
- while `pending` is `true`, the hook keeps tools "not ready", e.g. while the page is still loading. Releases when `pending` turns `false` or the component unmounts. The browser also gives up waiting after its own timeout.

```jsx
const { isLoading } = useCatalog();
useWebMCP(
  {
    name: "search-products",
    naturalLanguageProperties: {
      description: "Search the product catalog",
      inputSchema: {
        type: "object",
        properties: { query: { type: "string" } },
        required: ["query"],
      },
      outputSchema: {
        type: "object",
        properties: { items: { type: "array" } },
        required: ["items"],
      },
    },
    execute: ({ query }) => searchProducts(query),
  },
  { pending: isLoading }
);
```

Exceptions from `waitForToolsUntil` (e.g. `InvalidStateError` when the document is not fully active) are ignored, since readiness is only a hint.

---

## Tests

[`useWebMCP.test.jsx`](./useWebMCP.test.jsx) (vitest + jsdom + `@testing-library/react`) covers registration lifecycle, re-registration identity, tool readiness (`waitForToolsUntil`), return pass-through, error handling, and cancellation signals; [`useWebMCP.test-d.ts`](./useWebMCP.test-d.ts) checks schema-based TypeScript inference and option types.

Run with `npm install && npm test`.

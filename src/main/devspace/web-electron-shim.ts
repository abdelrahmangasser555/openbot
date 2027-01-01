// Browser-side Electron shim for DevSpace's HTTP/SSE IPC bridge.
// Bundled with src/preload/index.ts into out/renderer/devspace-preload.js so the
// real OpenBot SolidJS renderer runs in Dev Box's WebviewWindow or browser tab.

import { isDynamicRecord } from "@openbot/contracts/runtime-values";

interface IpcEventStub {
  readonly senderId?: number;
}

type IpcListener = (event: IpcEventStub, ...args: unknown[]) => void;

interface IpcRendererShim {
  invoke(channel: string, ...args: unknown[]): Promise<unknown>;
  send(channel: string, ...args: unknown[]): void;
  on(channel: string, listener: IpcListener): IpcRendererShim;
  once(channel: string, listener: IpcListener): IpcRendererShim;
  removeListener(channel: string, listener: IpcListener): IpcRendererShim;
  off(channel: string, listener: IpcListener): IpcRendererShim;
}

const listeners = new Map<string, Set<IpcListener>>();
let eventSource: EventSource | null = null;

function ensureEventSource(): void {
  if (eventSource || typeof EventSource === "undefined") return;
  const es = new EventSource("/devspace/ipc/events", { withCredentials: true });
  es.onmessage = (event) => {
    try {
      const parsed = JSON.parse(String(event.data));
      if (!isDynamicRecord(parsed) || typeof parsed.channel !== "string") return;
      const set = listeners.get(parsed.channel);
      if (!set || set.size === 0) return;
      const args = Array.isArray(parsed.args) ? parsed.args : [];
      for (const listener of [...set]) {
        try {
          listener({}, ...args);
        } catch {
          // Isolate listener errors
        }
      }
    } catch {
      // Ignore malformed SSE frames
    }
  };
  es.onerror = () => {
    // Browser EventSource automatically reconnects.
  };
  eventSource = es;
}

export const ipcRenderer: IpcRendererShim = {
  async invoke(channel: string, ...args: unknown[]): Promise<unknown> {
    const response = await fetch("/devspace/ipc/invoke", {
      method: "POST",
      credentials: "include",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ channel, payload: args.length > 0 ? args[0] : undefined }),
    });
    const raw = await response.json().catch(() => null);
    const data = isDynamicRecord(raw) ? raw : null;
    if (!response.ok || data?.ok !== true) {
      const errMsg =
        typeof data?.error === "string" && data.error.length > 0
          ? data.error
          : `IPC invoke failed (${response.status}): ${channel}`;
      const err = new Error(errMsg);
      if (typeof data?.name === "string" && data.name.length > 0) err.name = data.name;
      throw err;
    }
    return data.result;
  },
  send(channel: string, ...args: unknown[]): void {
    void fetch("/devspace/ipc/invoke", {
      method: "POST",
      credentials: "include",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ channel, payload: args.length > 0 ? args[0] : undefined }),
    }).catch(() => {});
  },
  on(channel: string, listener: IpcListener): IpcRendererShim {
    let set = listeners.get(channel);
    if (!set) {
      set = new Set();
      listeners.set(channel, set);
    }
    set.add(listener);
    ensureEventSource();
    return ipcRenderer;
  },
  once(channel: string, listener: IpcListener): IpcRendererShim {
    const wrapped: IpcListener = (event, ...args) => {
      ipcRenderer.removeListener(channel, wrapped);
      listener(event, ...args);
    };
    return ipcRenderer.on(channel, wrapped);
  },
  removeListener(channel: string, listener: IpcListener): IpcRendererShim {
    listeners.get(channel)?.delete(listener);
    return ipcRenderer;
  },
  off(channel: string, listener: IpcListener): IpcRendererShim {
    return ipcRenderer.removeListener(channel, listener);
  },
};

export const contextBridge = {
  exposeInMainWorld(key: string, api: unknown): void {
    Object.defineProperty(globalThis, key, {
      value: api,
      configurable: true,
      writable: true,
      enumerable: true,
    });
  },
};

export const webUtils = {
  getPathForFile(file: File | null | undefined): string {
    if (!file) return "";
    if ("path" in file && typeof file.path === "string" && file.path.length > 0) {
      return file.path;
    }
    return file.name || "";
  },
};

// Apply DevSpace "Devsist" branding to DOM text & title.
if (typeof window !== "undefined" && typeof document !== "undefined") {
  const replaceBrand = (text: string): string =>
    text.replace(/\bOpenBot\b/g, "Devsist").replace(/\bopenbot\b/g, "devsist");
  const updateText = (node: Node) => {
    if (node.nodeValue && /openbot/i.test(node.nodeValue)) {
      node.nodeValue = replaceBrand(node.nodeValue);
    }
  };
  const updateElement = (el: Element) => {
    for (const attr of ["aria-label", "placeholder", "title", "alt"]) {
      const val = el.getAttribute(attr);
      if (val && /openbot/i.test(val)) el.setAttribute(attr, replaceBrand(val));
    }
  };
  const applyBrand = () => {
    if (document.title && /openbot/i.test(document.title)) {
      document.title = "Devsist — DevSpace";
    } else if (!document.title) {
      document.title = "Devsist — DevSpace";
    }
    const root = document.body;
    if (!root) return;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
    let node: Node | null = walker.currentNode;
    while (node) {
      if (node.nodeType === 3) updateText(node);
      else if (node instanceof Element) updateElement(node);
      node = walker.nextNode();
    }
  };
  const startBrandObserver = () => {
    applyBrand();
    const observer = new MutationObserver((records) => {
      if (document.title && /openbot/i.test(document.title)) {
        document.title = "Devsist — DevSpace";
      }
      for (const record of records) {
        if (record.type === "childList") {
          for (const added of record.addedNodes) {
            if (added.nodeType === 3) updateText(added);
            else if (added instanceof Element) {
              updateElement(added);
              const walker = document.createTreeWalker(added, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
              let n: Node | null = walker.nextNode();
              while (n) {
                if (n.nodeType === 3) updateText(n);
                else if (n instanceof Element) updateElement(n);
                n = walker.nextNode();
              }
            }
          }
        } else if (record.type === "characterData") {
          updateText(record.target);
        } else if (record.type === "attributes" && record.target instanceof Element) {
          updateElement(record.target);
        }
      }
    });
    observer.observe(document.documentElement, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["aria-label", "placeholder", "title", "alt"],
    });
  };
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", startBrandObserver, { once: true });
  } else {
    startBrandObserver();
  }
}

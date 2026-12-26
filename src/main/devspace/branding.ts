import type * as Electron from "electron";
import { DEVSPACE_ASSISTANT_APP_NAME, DEVSPACE_BRAND_PATTERN, devSpaceBrandText } from "./brand";
import { devSpaceEnabled } from "./enabled";

const EXCLUDED_CONTENT = [
  "script",
  "style",
  "noscript",
  "pre",
  "code",
  "kbd",
  "samp",
  "textarea",
  "input",
  "select",
  "option",
  "[contenteditable]:not([contenteditable='false'])",
  ".message-content-blocks",
  ".message-markdown",
  ".file-preview-markdown",
  ".xterm",
  ".cm-editor",
  ".monaco-editor",
  "[data-user-message]",
].join(",");

export function devSpaceBrandingScript(): string {
  return `(() => {
  const key = "__devspaceBranding";
  if (window[key]) return;
  const brand = ${JSON.stringify(DEVSPACE_ASSISTANT_APP_NAME)};
  const pattern = ${JSON.stringify(DEVSPACE_BRAND_PATTERN)};
  const excluded = ${JSON.stringify(EXCLUDED_CONTENT)};
  const attributes = ["title", "aria-label", "alt", "placeholder"];
  const replace = (text) => {
    if (!text || !text.includes("OpenBot") || /copyright|synthetify labs|polyform/i.test(text)) return text;
    return text.replace(new RegExp(pattern, "g"), () => brand);
  };
  const updateText = (node) => {
    const parent = node.parentElement;
    if (!parent || parent.closest(excluded)) return;
    const before = node.nodeValue;
    const after = replace(before);
    if (before !== after) node.nodeValue = after;
  };
  const updateElement = (element) => {
    const inContent = element.closest(excluded);
    for (const attribute of attributes) {
      if (!element.hasAttribute(attribute)) continue;
      if (inContent && !(attribute === "placeholder" && element.matches("textarea, input"))) continue;
      const before = element.getAttribute(attribute);
      const after = replace(before);
      if (before !== after) element.setAttribute(attribute, after);
    }
  };
  const update = (node) => {
    if (node.nodeType === 3) {
      updateText(node);
      return;
    }
    if (node.nodeType !== 1 && node.nodeType !== 9) return;
    if (node.nodeType === 1) updateElement(node);
    const walker = document.createTreeWalker(node, 5);
    let current = walker.nextNode();
    while (current) {
      if (current.nodeType === 3) updateText(current);
      else if (current.nodeType === 1) updateElement(current);
      current = walker.nextNode();
    }
  };
  const observer = new MutationObserver((records) => {
    for (const record of records) {
      if (record.type === "childList") {
        for (const added of record.addedNodes) update(added);
      } else if (record.type === "characterData") {
        updateText(record.target);
      } else if (record.type === "attributes" && record.target.nodeType === 1) {
        updateElement(record.target);
      }
    }
  });
  update(document);
  observer.observe(document, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    attributeFilter: attributes,
  });
  window[key] = true;
})();`;
}

export function isDevSpaceBrandingUrl(url: string, developmentUrl = process.env.ELECTRON_RENDERER_URL): boolean {
  try {
    const parsed = new URL(url);
    if (parsed.protocol === "openbot-app:" && parsed.host === "app") return true;
    return Boolean(developmentUrl && parsed.origin === new URL(developmentUrl).origin);
  } catch {
    return false;
  }
}

let installed = false;

export async function installDevSpaceBranding(): Promise<void> {
  if (installed || !devSpaceEnabled() || process.type !== "browser" || !process.versions.electron) return;
  installed = true;
  try {
    const electron = await import("electron");
    install(electron);
  } catch (error) {
    installed = false;
    process.stderr.write(`DevSpace could not apply the application name: ${String(error)}\n`);
  }
}

function install(electron: typeof Electron): void {
  const { app, BrowserWindow, Menu, Tray, dialog, webContents } = electron;
  const script = devSpaceBrandingScript();
  const attachedContents = new WeakSet<Electron.WebContents>();
  const attachedWindows = new WeakSet<Electron.BrowserWindow>();

  const brandWindow = (window: Electron.BrowserWindow) => {
    if (window.isDestroyed()) return;
    const contents = window.webContents;
    if (contents.isDestroyed() || !isDevSpaceBrandingUrl(contents.getURL())) return;
    const title = window.getTitle();
    const branded = devSpaceBrandText(title);
    if (branded !== title) window.setTitle(branded);
  };

  const attachWindow = (window: Electron.BrowserWindow) => {
    if (attachedWindows.has(window) || window.isDestroyed()) return;
    attachedWindows.add(window);
    window.on("page-title-updated", (event, title) => {
      if (window.isDestroyed() || !isDevSpaceBrandingUrl(window.webContents.getURL())) return;
      const branded = devSpaceBrandText(title);
      if (branded === title) return;
      event.preventDefault();
      window.setTitle(branded);
    });
    brandWindow(window);
  };

  const attachContents = (contents: Electron.WebContents) => {
    if (attachedContents.has(contents) || contents.isDestroyed()) return;
    attachedContents.add(contents);
    const apply = () => {
      if (contents.isDestroyed()) return;
      const type = contents.getType();
      if (type !== "window" && type !== "browserView") return;
      if (!isDevSpaceBrandingUrl(contents.getURL())) return;
      const window = BrowserWindow.fromWebContents(contents);
      if (window) {
        attachWindow(window);
        brandWindow(window);
      }
      void contents.executeJavaScriptInIsolatedWorld(1004, [{ code: script }]).catch(() => {
        // The window may close or navigate before the branding script runs.
      });
    };
    contents.on("dom-ready", apply);
    contents.on("did-finish-load", apply);
    apply();
  };

  app.on("web-contents-created", (_event, contents) => attachContents(contents));
  app.on("browser-window-created", (_event, window) => {
    attachWindow(window);
    attachContents(window.webContents);
  });
  for (const contents of webContents.getAllWebContents()) attachContents(contents);
  for (const window of BrowserWindow.getAllWindows()) attachWindow(window);

  const brandMenu = (menu: Electron.Menu | null | undefined) => {
    if (!menu) return;
    for (const item of menu.items) {
      if (item.label) {
        const label = devSpaceBrandText(item.label);
        if (label !== item.label) item.label = label;
      }
      if (item.sublabel) {
        const sublabel = devSpaceBrandText(item.sublabel);
        if (sublabel !== item.sublabel) item.sublabel = sublabel;
      }
      brandMenu(item.submenu);
    }
  };

  const buildFromTemplate = Menu.buildFromTemplate;
  Menu.buildFromTemplate = (template) => {
    const menu = buildFromTemplate.call(Menu, template);
    brandMenu(menu);
    return menu;
  };
  const setApplicationMenu = Menu.setApplicationMenu;
  Menu.setApplicationMenu = (menu) => {
    brandMenu(menu);
    return setApplicationMenu.call(Menu, menu);
  };
  brandMenu(Menu.getApplicationMenu());

  const setToolTip = Tray.prototype.setToolTip;
  Tray.prototype.setToolTip = function (this: Electron.Tray, toolTip: string) {
    return setToolTip.call(this, devSpaceBrandText(toolTip));
  };
  const setContextMenu = Tray.prototype.setContextMenu;
  Tray.prototype.setContextMenu = function (this: Electron.Tray, menu) {
    brandMenu(menu);
    return setContextMenu.call(this, menu);
  };

  const brandDialog = <T extends Electron.MessageBoxOptions | Electron.MessageBoxSyncOptions>(options: T): T => ({
    ...options,
    ...(options.title !== undefined ? { title: devSpaceBrandText(options.title) } : {}),
    message: devSpaceBrandText(options.message),
    ...(options.detail !== undefined ? { detail: devSpaceBrandText(options.detail) } : {}),
    ...(options.buttons ? { buttons: options.buttons.map(devSpaceBrandText) } : {}),
  });
  const showMessageBox = dialog.showMessageBox.bind(dialog);
  dialog.showMessageBox = (
    first: Electron.BaseWindow | Electron.MessageBoxOptions,
    second?: Electron.MessageBoxOptions,
  ) => {
    if ("message" in first) return showMessageBox(brandDialog(first));
    if (second) return showMessageBox(first, brandDialog(second));
    throw new TypeError("A message box requires options.");
  };
  const showMessageBoxSync = dialog.showMessageBoxSync.bind(dialog);
  dialog.showMessageBoxSync = (
    first: Electron.BaseWindow | Electron.MessageBoxSyncOptions,
    second?: Electron.MessageBoxSyncOptions,
  ) => {
    if ("message" in first) return showMessageBoxSync(brandDialog(first));
    if (second) return showMessageBoxSync(first, brandDialog(second));
    throw new TypeError("A message box requires options.");
  };
  const showErrorBox = dialog.showErrorBox.bind(dialog);
  dialog.showErrorBox = (title, content) => showErrorBox(devSpaceBrandText(title), devSpaceBrandText(content));
}

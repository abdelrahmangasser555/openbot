import { describe, expect, it } from "vitest";
import { DEVSPACE_ASSISTANT_APP_NAME, DEVSPACE_ASSISTANT_APP_SLUG, devSpaceBrandText } from "./brand";
import { isDevSpaceBrandingUrl } from "./branding";
import { DEVSPACE_BOT_NAME } from "./config";
import { devSpaceEnabled } from "./enabled";
import { DEVSPACE_RELEASE } from "./release";

describe("DevSpace assistant branding", () => {
  it("uses Devsist for display metadata and keeps technical identifiers", () => {
    expect(DEVSPACE_ASSISTANT_APP_NAME).toBe("Devsist");
    expect(DEVSPACE_ASSISTANT_APP_SLUG).toBe("devsist");
    expect(DEVSPACE_RELEASE).toMatchObject({
      appId: "openbot",
      name: "Devsist",
      displayName: "Devsist",
      brandSlug: "devsist",
      launch: {
        enableEnvironment: { OPENBOT_DEVSPACE: "1" },
        statusFile: "{dataRoot}/.config/OpenBot/devspace-status-v1.json",
      },
    });
    expect(DEVSPACE_BOT_NAME).toBe("Assistant");
    expect(devSpaceEnabled({ OPENBOT_DEVSPACE: "1" })).toBe(true);
    expect(devSpaceEnabled({})).toBe(false);
  });

  it("changes display text while preserving paths, identifiers, and attribution", () => {
    expect(devSpaceBrandText("Loading OpenBot.")).toBe("Loading Devsist.");
    expect(devSpaceBrandText("Lokaler OpenBot-Host")).toBe("Lokaler Devsist-Host");
    for (const text of [
      "$HOME/.config/OpenBot",
      "~/OpenBot/Agents",
      "OpenBot.AppImage",
      "OPENBOT_DEVSPACE=1",
      "@openbot/contracts",
      "X-OpenBot-Browser",
      "Copyright 2026 OpenBot",
    ]) {
      expect(devSpaceBrandText(text)).toBe(text);
    }
  });

  it("only brands the application's own renderer pages", () => {
    expect(isDevSpaceBrandingUrl("openbot-app://app/index.html", "")).toBe(true);
    expect(isDevSpaceBrandingUrl("https://example.com/OpenBot", "")).toBe(false);
    expect(isDevSpaceBrandingUrl("openbot-app://other/index.html", "")).toBe(false);
    expect(isDevSpaceBrandingUrl("http://127.0.0.1:5173/index.html", "http://127.0.0.1:5173")).toBe(true);
    expect(isDevSpaceBrandingUrl("", "")).toBe(false);
  });
});

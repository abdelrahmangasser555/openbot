import type { ProviderEnvironmentProvider } from "@openbot/contracts/ipc";
import { claudeProxyBase, codexProxyBase, readDevSpaceConfig } from "./config";

export function mergeDevSpaceProviderEnvironment(
  provider: ProviderEnvironmentProvider | string,
  stored: Readonly<Record<string, string>>,
  environment: NodeJS.ProcessEnv = process.env,
): Readonly<Record<string, string>> {
  const config = readDevSpaceConfig(environment);
  if (!config?.proxyBase || !config.token) return stored;
  if (provider === "claude") {
    return {
      ...stored,
      ANTHROPIC_BASE_URL: claudeProxyBase(config.proxyBase),
      ANTHROPIC_AUTH_TOKEN: config.token,
      ANTHROPIC_API_KEY: "",
    };
  }
  if (provider === "codex") {
    return {
      ...stored,
      OPENAI_BASE_URL: codexProxyBase(config.proxyBase),
      OPENAI_API_KEY: config.token,
    };
  }
  return stored;
}

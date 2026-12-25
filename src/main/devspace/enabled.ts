export function devSpaceEnabled(environment: NodeJS.ProcessEnv = process.env): boolean {
  return environment.OPENBOT_DEVSPACE === "1";
}

import { constants } from "node:fs";
import { access, readFile, stat } from "node:fs/promises";
import type { IncomingMessage } from "node:http";
import { isDynamicRecord, isString } from "@openbot/contracts/runtime-values";
import { registerSecretValue } from "@openbot/logging";
import { readJsonText } from "./json";
import { isDevSpaceHandoffTicket, redactDevSpaceSecrets } from "./redact";

export const HANDOFF_CONSUME_PATH = "/internal/launcher/handoff/consume";

export type DevSpaceHandoffCode = "handoff_expired" | "handoff_consumed" | "handoff_missing";

export class DevSpaceHandoffError extends Error {
  readonly code: DevSpaceHandoffCode;
  readonly status: number;
  constructor(code: DevSpaceHandoffCode, message: string, status = 401) {
    super(message);
    this.name = "DevSpaceHandoffError";
    this.code = code;
    this.status = status;
  }
}

export interface DevSpaceHandoffSession {
  userId: string;
  appId: string;
  sessionId: string;
  origin: string;
  env: { [name: string]: string };
  userName: string;
}

const WORLD_OR_GROUP = 0o077;

export function ticketFromAuthorization(header: string | undefined): string {
  if (!header) return "";
  const match = /^Bearer\s+(\S+)$/iu.exec(header.trim());
  const ticket = match?.[1]?.trim() ?? "";
  return isDevSpaceHandoffTicket(ticket) ? ticket : "";
}

export function ticketFromRequest(request: IncomingMessage): string {
  return ticketFromAuthorization(headerValue(request.headers.authorization));
}

function headerValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export async function readDevSpaceTokenFile(path: string): Promise<string> {
  const info = await stat(path);
  if ((info.mode & WORLD_OR_GROUP) !== 0) throw new Error("DEVSPACE_TOKEN_FILE must be mode 0600.");
  await access(path, constants.R_OK);
  const ticket = (await readFile(path, "utf8")).trim();
  if (!ticket) return "";
  registerSecretValue(ticket);
  return ticket;
}

export async function readProcessHandoffTicket(environment: NodeJS.ProcessEnv = process.env): Promise<string> {
  const fromEnv = environment.DEVSPACE_TOKEN?.trim() ?? "";
  if (isDevSpaceHandoffTicket(fromEnv)) {
    registerSecretValue(fromEnv);
    return fromEnv;
  }
  const file = environment.DEVSPACE_TOKEN_FILE?.trim();
  if (!file) return "";
  const ticket = await readDevSpaceTokenFile(file);
  return isDevSpaceHandoffTicket(ticket) ? ticket : "";
}

export function consumeUrl(environment: NodeJS.ProcessEnv = process.env): string {
  const direct = environment.DEVSPACE_HANDOFF_URL?.trim();
  if (direct) return direct.replace(/\/+$/, "");
  const api = environment.DEVSPACE_API_URL?.trim() || environment.BETTER_AUTH_URL?.trim() || "";
  if (api) return `${api.replace(/\/+$/, "")}${HANDOFF_CONSUME_PATH}`;
  const port = environment.API_PORT?.trim() || "3001";
  const host = environment.API_HOST?.trim() || "127.0.0.1";
  return `http://${host}:${port}${HANDOFF_CONSUME_PATH}`;
}

function stringMap(value: unknown): { [name: string]: string } {
  if (!isDynamicRecord(value)) return {};
  const result: { [name: string]: string } = {};
  for (const [key, item] of Object.entries(value)) {
    if (isString(item) && item) result[key] = item;
  }
  return result;
}

export function decodeHandoffSession(value: unknown): DevSpaceHandoffSession | null {
  if (!isDynamicRecord(value)) return null;
  if (!isString(value.userId) || !isString(value.appId) || !isString(value.sessionId) || !isString(value.origin))
    return null;
  const env = stringMap(value.env);
  return {
    userId: value.userId,
    appId: value.appId,
    sessionId: value.sessionId,
    origin: value.origin,
    env,
    userName: env.DEVSPACE_USER_NAME || value.userId,
  };
}

export async function consumeHandoffTicket(
  ticket: string,
  environment: NodeJS.ProcessEnv = process.env,
  post: typeof fetch = fetch,
): Promise<DevSpaceHandoffSession> {
  if (!ticket) throw new DevSpaceHandoffError("handoff_missing", "Handoff ticket required.");
  if (!isDevSpaceHandoffTicket(ticket)) throw new DevSpaceHandoffError("handoff_expired", "Invalid handoff ticket.");
  registerSecretValue(ticket);
  const url = consumeUrl(environment);
  if (!url) throw new Error("DEVSPACE_API_URL is missing for handoff consume.");
  let response: Response;
  try {
    response = await post(url, {
      method: "POST",
      headers: {
        authorization: `Bearer ${ticket}`,
        "content-type": "application/json",
      },
      body: "{}",
    });
  } catch (error) {
    throw new Error(redactDevSpaceSecrets(error instanceof Error ? error.message : "Handoff consume failed."));
  }
  const text = await response.text();
  const parsed = readJsonText(text);
  if (response.status === 401) {
    const code = parsed && parsed.code === "handoff_consumed" ? "handoff_consumed" : "handoff_expired";
    throw new DevSpaceHandoffError(
      code,
      code === "handoff_consumed" ? "Handoff ticket already used." : "Handoff ticket expired.",
    );
  }
  if (!response.ok) throw new Error("Handoff consume failed.");
  const session = decodeHandoffSession(parsed);
  if (!session) throw new Error("Handoff consume returned an invalid session.");
  return session;
}

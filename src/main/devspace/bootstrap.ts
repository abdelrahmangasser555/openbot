import { randomBytes } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { isDynamicRecord, isString } from "@openbot/contracts/runtime-values";
import { registerSecretValue } from "@openbot/logging";
import type { DevSpaceHandoffSession } from "./handoff";

export interface DevSpaceBootstrapOpen {
  kind: "chat";
  chatId: string;
}

import { readJsonText } from "./json";

export const BOOTSTRAP_TTL_MS = 60_000;
export const SESSION_COOKIE = "DevsistSession";
export const BOOTSTRAP_PATH = "/devspace/bootstrap";

export class DevSpaceBootstrapError extends Error {
  readonly code: "handoff_expired" | "handoff_consumed" | "invalid_origin" | "handoff_missing";
  readonly status: number;
  constructor(
    code: "handoff_expired" | "handoff_consumed" | "invalid_origin" | "handoff_missing",
    message: string,
    status: number,
  ) {
    super(message);
    this.name = "DevSpaceBootstrapError";
    this.code = code;
    this.status = status;
  }
}

interface IssuedCode {
  origin: string;
  session: DevSpaceHandoffSession;
  expiresAt: number;
  used: boolean;
}

function headerValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function stripSlash(value: string): string {
  return value.replace(/\/+$/u, "");
}

export function parseSessionCookie(header: string | undefined): string {
  if (!header) return "";
  for (const part of header.split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name === SESSION_COOKIE) return rest.join("=").trim();
  }
  return "";
}

export function sessionCookieHeader(id: string): string {
  return `${SESSION_COOKIE}=${id}; HttpOnly; SameSite=Lax; Path=/; Max-Age=86400`;
}

export function codeFromBootstrapBody(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return "";
  if (trimmed.startsWith("{")) {
    const parsed = readJsonText(trimmed);
    if (!parsed) return "";
    if (isString(parsed.code) && parsed.code.trim()) return parsed.code.trim();
    if (isString(parsed.ticket) && parsed.ticket.trim()) return parsed.ticket.trim();
    return "";
  }
  const params = new URLSearchParams(trimmed);
  return (params.get("code") ?? params.get("ticket") ?? "").trim();
}

function asOpenRequest(value: unknown): DevSpaceBootstrapOpen | null {
  if (!isDynamicRecord(value) || value.kind !== "chat" || !isString(value.chatId) || !value.chatId.trim()) {
    return null;
  }
  return { kind: "chat", chatId: value.chatId.trim() };
}

export function openFromBootstrapBody(text: string): DevSpaceBootstrapOpen | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("{")) {
    const parsed = readJsonText(trimmed);
    return asOpenRequest(parsed?.open);
  }
  const rawOpen = new URLSearchParams(trimmed).get("open");
  if (!rawOpen) return null;
  return asOpenRequest(readJsonText(rawOpen));
}

export function requestOrigin(request: IncomingMessage): string {
  const origin = stripSlash(headerValue(request.headers.origin) ?? "");
  if (origin) return origin;
  const referer = headerValue(request.headers.referer)?.trim();
  if (!referer) return "";
  try {
    return stripSlash(new URL(referer).origin);
  } catch {
    return "";
  }
}

export function hostOrigin(request: IncomingMessage, fallback: string): string {
  const host = headerValue(request.headers.host);
  if (!host) return stripSlash(fallback);
  const forwarded = headerValue(request.headers["x-forwarded-proto"]);
  const proto = forwarded === "https" ? "https" : "http";
  return `${proto}://${host}`;
}

export function originAllowed(originHeader: string, launcherOrigin: string, ancestors: readonly string[]): boolean {
  if (!originHeader) return true;
  const origin = stripSlash(originHeader);
  if (origin === stripSlash(launcherOrigin)) return true;
  return ancestors.some((item) => stripSlash(item) === origin);
}

export class DevSpaceBootstrapStore {
  private readonly codes = new Map<string, IssuedCode>();
  private readonly cookies = new Map<string, DevSpaceHandoffSession>();

  constructor(private readonly clock: () => number = () => Date.now()) {}

  register(code: string, origin: string, session: DevSpaceHandoffSession): void {
    if (!code) return;
    registerSecretValue(code);
    this.codes.set(code, {
      origin: stripSlash(origin),
      session,
      expiresAt: this.clock() + BOOTSTRAP_TTL_MS,
      used: false,
    });
  }

  putCookie(session: DevSpaceHandoffSession): string {
    const id = randomBytes(24).toString("hex");
    this.cookies.set(id, session);
    return id;
  }

  sessionForCookie(id: string): DevSpaceHandoffSession | null {
    if (!id) return null;
    return this.cookies.get(id) ?? null;
  }

  consume(code: string, launcherOrigin: string): DevSpaceHandoffSession {
    if (!code) throw new DevSpaceBootstrapError("handoff_missing", "Bootstrap code required.", 401);
    registerSecretValue(code);
    const issued = this.codes.get(code);
    if (!issued) throw new DevSpaceBootstrapError("handoff_expired", "Bootstrap code expired.", 401);
    if (issued.used) throw new DevSpaceBootstrapError("handoff_consumed", "Bootstrap code already used.", 401);
    if (this.clock() > issued.expiresAt)
      throw new DevSpaceBootstrapError("handoff_expired", "Bootstrap code expired.", 401);
    if (issued.origin !== stripSlash(launcherOrigin))
      throw new DevSpaceBootstrapError("invalid_origin", "Bootstrap code is bound to another origin.", 403);
    issued.used = true;
    return issued.session;
  }
}

const HANDOFF_TICKET = /(?:dsh_|dsp_)[A-Za-z0-9_-]+/g;
const AUTHORIZATION_VALUE = /(authorization["']?\s*[=:]+\s*)(?:bearer\s+)?[A-Za-z0-9._~+/=-]{8,}/giu;
const TICKET_ASSIGNMENT = /((?:ticket|token|handoff)["']?\s*[=:]+\s*)(?:"[^"]*"|'[^']*'|[A-Za-z0-9._~+/=-]{8,})/giu;

export function isDevSpaceHandoffTicket(value: string): boolean {
  return value.startsWith("dsh_");
}

export function redactDevSpaceSecrets(value: string): string {
  return value
    .replace(HANDOFF_TICKET, "[redacted]")
    .replace(AUTHORIZATION_VALUE, "$1[redacted]")
    .replace(TICKET_ASSIGNMENT, "$1[redacted]");
}

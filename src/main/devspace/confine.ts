import { lstat, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

const VIRTUAL_WORKSPACES = "/workspaces";

export class DevSpacePathError extends Error {
  readonly code = "invalid_path";
  constructor(message = "The path must stay inside /workspaces.") {
    super(message);
    this.name = "DevSpacePathError";
  }
}

export function virtualWorkspaceRoot(environment: NodeJS.ProcessEnv = process.env): string {
  const raw = environment.DEVSPACE_WORKSPACE_ROOT?.trim() || environment.WORKSPACE_ROOT?.trim();
  return raw || VIRTUAL_WORKSPACES;
}

export function hostWorkspaceRoot(hostRoot: string, environment: NodeJS.ProcessEnv = process.env): string {
  return resolve(hostRoot || virtualWorkspaceRoot(environment));
}

export function mapVirtualToHost(
  hostRoot: string,
  input: string,
  environment: NodeJS.ProcessEnv = process.env,
): string {
  if (!input) return hostRoot;
  const root = hostWorkspaceRoot(hostRoot, environment);
  const virtual = virtualWorkspaceRoot(environment).replace(/\/+$/u, "");
  if (input === virtual) return root;
  if (input.startsWith(`${virtual}/`)) return join(root, input.slice(virtual.length + 1));
  if (input === VIRTUAL_WORKSPACES) return root;
  if (input.startsWith(`${VIRTUAL_WORKSPACES}/`)) return join(root, input.slice(VIRTUAL_WORKSPACES.length + 1));
  return isAbsolute(input) ? resolve(input) : join(root, input);
}

function inside(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

function virtualToHost(hostRoot: string, virtualRoot: string, input: string): string {
  const virtual = virtualRoot.endsWith("/") ? virtualRoot.slice(0, -1) : virtualRoot;
  if (input === virtual || input.startsWith(`${virtual}/`)) {
    const rest = input.slice(virtual.length).replace(/^\/+/, "");
    return rest ? join(hostRoot, ...rest.split("/")) : hostRoot;
  }
  if (input.startsWith(`${VIRTUAL_WORKSPACES}/`) || input === VIRTUAL_WORKSPACES) {
    const rest = input.slice(VIRTUAL_WORKSPACES.length).replace(/^\/+/, "");
    return rest ? join(hostRoot, ...rest.split("/")) : hostRoot;
  }
  return isAbsolute(input) ? input : join(hostRoot, input);
}

export async function confineDevSpacePath(
  hostRoot: string,
  input: string,
  environment: NodeJS.ProcessEnv = process.env,
): Promise<string> {
  if (!input || input.includes("\0") || input.includes("\\")) throw new DevSpacePathError();
  const root = await realpath(hostWorkspaceRoot(hostRoot, environment));
  const mapped = virtualToHost(root, virtualWorkspaceRoot(environment), input);
  const requested = resolve(mapped);
  if (!inside(root, requested) && !inside(resolve(hostRoot), requested)) throw new DevSpacePathError();
  const rel = inside(root, requested) ? relative(root, requested) : relative(resolve(hostRoot), requested);
  const parts = rel ? rel.split(sep) : [];
  if (parts.some((part) => part === ".." || part === ".")) throw new DevSpacePathError();
  let current = root;
  for (const part of parts) {
    if (!part) continue;
    const next = join(current, part);
    try {
      const info = await lstat(next);
      if (info.isSymbolicLink()) {
        const target = await realpath(next);
        if (!inside(root, target)) throw new DevSpacePathError();
        current = target;
      } else current = next;
    } catch (error) {
      if (error instanceof DevSpacePathError) throw error;
      throw new DevSpacePathError("The path could not be read.");
    }
  }
  if (!inside(root, current)) throw new DevSpacePathError();
  return current;
}

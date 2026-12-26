import { randomUUID } from "node:crypto";
import { lstat, mkdir, open, readdir, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { type DynamicRecord, isDynamicRecord, isString } from "@openbot/contracts/runtime-values";

const MAX_FILE_BYTES = 1_048_576;

export interface DevSpaceSchema {
  type?: string;
  description?: string;
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  minItems?: number;
  maxItems?: number;
  enum?: string[];
  anyOf?: DevSpaceSchema[];
  items?: DevSpaceSchema;
  properties?: { [name: string]: DevSpaceSchema };
  required?: string[];
  additionalProperties?: boolean;
}

export interface DevSpaceTool {
  name: string;
  description: string;
  inputSchema: {
    type: "object";
    properties: { [name: string]: DevSpaceSchema };
    required?: string[];
    additionalProperties: boolean;
  };
  annotations?: { readOnlyHint: boolean };
}

export interface DevSpaceToolResult {
  content: { type: "text"; text: string }[];
  isError?: boolean;
  structuredContent?: DynamicRecord;
}

export function toolText(value: unknown, isError = false): DevSpaceToolResult {
  return {
    content: [{ type: "text", text: isString(value) ? value : JSON.stringify(value, null, 2) }],
    ...(isError ? { isError: true } : {}),
  };
}

function inside(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

function missing(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

export async function resolveDevSpaceWorkspacePath(
  root: string,
  input: string,
  options: { write?: boolean; createParents?: boolean } = {},
): Promise<string> {
  if (input.includes("\0")) throw new Error("Invalid workspace path.");
  const base = await realpath(root);
  const requested = isAbsolute(input) ? resolve(input) : resolve(base, input);
  let rel: string;
  if (inside(resolve(root), requested)) rel = relative(resolve(root), requested);
  else if (inside(base, requested)) rel = relative(base, requested);
  else throw new Error("The path is outside the shared DevSpace workspaces folder.");
  const parts = rel ? rel.split(sep) : [];
  if (options.write && parts.includes(".git")) throw new Error("Writing inside .git is not allowed.");
  let current = base;
  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index];
    if (!part) continue;
    const next = join(current, part);
    try {
      const info = await lstat(next);
      if (info.isSymbolicLink()) {
        const target = await realpath(next);
        if (!inside(base, target)) throw new Error("The path links outside the shared DevSpace workspaces folder.");
        if (options.write && relative(base, target).split(sep).includes(".git"))
          throw new Error("Writing inside .git is not allowed.");
        current = target;
      } else current = next;
    } catch (error) {
      if (!missing(error)) throw error;
      // A dangling symbolic link must not be followed or replaced.
      const dangling = await lstat(next).then(
        () => true,
        () => false,
      );
      if (dangling) throw new Error("The path contains a broken symbolic link.");
      if (options.createParents && index < parts.length - 1) {
        await mkdir(next);
        current = next;
      } else {
        current = join(next, ...parts.slice(index + 1));
        break;
      }
    }
  }
  if (!inside(base, current)) throw new Error("The path is outside the shared DevSpace workspaces folder.");
  return current;
}

export const DEVSPACE_WORKSPACE_TOOLS: DevSpaceTool[] = [
  {
    name: "list_files",
    description: "List files and folders in the shared DevSpace workspaces folder. Does not start G3 Code.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Relative or absolute path. Defaults to the workspaces root." },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "read_file",
    description: "Read a UTF-8 file from the shared DevSpace workspaces folder. Does not start G3 Code.",
    inputSchema: {
      type: "object",
      properties: { path: { type: "string" } },
      required: ["path"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "write_file",
    description: "Create or replace a UTF-8 file in the shared DevSpace workspaces folder. Does not start G3 Code.",
    inputSchema: {
      type: "object",
      properties: { path: { type: "string" }, content: { type: "string" } },
      required: ["path", "content"],
      additionalProperties: false,
    },
  },
  {
    name: "edit_file",
    description:
      "Replace one exact occurrence of oldText with newText in a shared workspace file. Does not start G3 Code.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string" },
        oldText: { type: "string", minLength: 1 },
        newText: { type: "string" },
      },
      required: ["path", "oldText", "newText"],
      additionalProperties: false,
    },
  },
];

async function readText(path: string): Promise<string> {
  const handle = await open(path, "r");
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw new Error("The path is not a file.");
    if (info.size > MAX_FILE_BYTES) throw new Error("The file is larger than 1 MiB.");
    return await handle.readFile("utf8");
  } finally {
    await handle.close();
  }
}

async function writeText(path: string, content: string): Promise<void> {
  if (Buffer.byteLength(content, "utf8") > MAX_FILE_BYTES) throw new Error("The file is larger than 1 MiB.");
  let mode = 0o644;
  try {
    const info = await stat(path);
    if (!info.isFile()) throw new Error("The path is not a file.");
    mode = info.mode & 0o777;
  } catch (error) {
    if (!missing(error)) throw error;
  }
  const temporary = join(dirname(path), `.devspace-${randomUUID()}.tmp`);
  try {
    await writeFile(temporary, content, { mode, flag: "wx" });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

export async function callDevSpaceWorkspaceTool(
  root: string,
  name: string,
  args: unknown,
): Promise<DevSpaceToolResult> {
  if (!isDynamicRecord(args)) throw new Error("Tool arguments must be an object.");
  const path = args.path === undefined && name === "list_files" ? "." : args.path;
  if (!isString(path) || !path) throw new Error("path must be a non-empty string.");
  switch (name) {
    case "list_files": {
      const target = await resolveDevSpaceWorkspacePath(root, path);
      const entries = await readdir(target, { withFileTypes: true });
      return toolText({
        path: target,
        entries: entries.slice(0, 1000).map((entry) => ({
          name: entry.name,
          type: entry.isDirectory() ? "directory" : entry.isSymbolicLink() ? "symlink" : "file",
        })),
        truncated: entries.length > 1000,
      });
    }
    case "read_file":
      return toolText(await readText(await resolveDevSpaceWorkspacePath(root, path)));
    case "write_file": {
      if (!isString(args.content)) throw new Error("content must be a string.");
      const target = await resolveDevSpaceWorkspacePath(root, path, { write: true, createParents: true });
      await writeText(target, args.content);
      return toolText({ path: target, written: true });
    }
    case "edit_file": {
      if (!isString(args.oldText) || !args.oldText || !isString(args.newText))
        throw new Error("oldText must be a non-empty string and newText must be a string.");
      const target = await resolveDevSpaceWorkspacePath(root, path, { write: true });
      const text = await readText(target);
      const index = text.indexOf(args.oldText);
      if (index < 0) throw new Error("oldText was not found.");
      if (text.indexOf(args.oldText, index + 1) >= 0) throw new Error("oldText occurs more than once.");
      await writeText(target, text.slice(0, index) + args.newText + text.slice(index + args.oldText.length));
      return toolText({ path: target, written: true });
    }
    default:
      throw new Error(`Unknown workspace tool: ${name}.`);
  }
}

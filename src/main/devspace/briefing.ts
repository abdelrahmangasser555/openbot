import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { isDynamicRecord, isString } from "@openbot/contracts/runtime-values";
import { confineDevSpacePath, DevSpacePathError } from "./confine";
import { readJsonText } from "./json";

const DIGEST_NAME = /^(\d{4}-\d{2}-\d{2})\.md$/;
const BRAIN_TODAY = "brain-today";

export interface DevSpaceBriefing {
  day: string;
  markdown: string;
  path: string;
  userName: string;
  folderLabel: string;
}

export function brainTodayChatId(): string {
  return BRAIN_TODAY;
}

export function isBrainTodayChat(chatId: string): boolean {
  return chatId === BRAIN_TODAY || chatId.toLowerCase() === "chat: brain-today";
}

function folderLabel(userName: string): string {
  const name = userName.trim() || "user";
  return `[${name}]/`;
}

async function latestDigestFile(directory: string): Promise<{ day: string; file: string } | null> {
  let entries: string[] = [];
  try {
    entries = await readdir(directory);
  } catch {
    return null;
  }
  const days = entries
    .map((name) => {
      const match = DIGEST_NAME.exec(name);
      return match?.[1] ? { day: match[1], file: join(directory, name) } : null;
    })
    .filter((item): item is { day: string; file: string } => item !== null)
    .sort((left, right) => right.day.localeCompare(left.day));
  const first = days[0];
  if (!first) return null;
  try {
    if (!(await stat(first.file)).isFile()) return null;
  } catch {
    return null;
  }
  return first;
}

export async function loadBriefingFromDisk(
  hostRoot: string,
  brainDir: string,
  userName: string,
  environment: NodeJS.ProcessEnv = process.env,
): Promise<DevSpaceBriefing | null> {
  let directory: string;
  try {
    directory = await confineDevSpacePath(hostRoot, join(brainDir, "digests"), environment);
  } catch (error) {
    if (error instanceof DevSpacePathError) return null;
    throw error;
  }
  const latest = await latestDigestFile(directory);
  if (!latest) return null;
  try {
    await confineDevSpacePath(hostRoot, latest.file, environment);
  } catch {
    return null;
  }
  const markdown = await readFile(latest.file, "utf8");
  return {
    day: latest.day,
    markdown,
    path: latest.file,
    userName,
    folderLabel: folderLabel(userName),
  };
}

export async function loadBriefingFromApi(
  apiUrl: string,
  headers: { [name: string]: string },
  userName: string,
  post: typeof fetch = fetch,
): Promise<DevSpaceBriefing | null> {
  if (!apiUrl) return null;
  const url = `${apiUrl.replace(/\/+$/, "")}/v1/brain/digests?limit=1`;
  let response: Response;
  try {
    response = await post(url, { headers });
  } catch {
    return null;
  }
  if (!response.ok) return null;
  const parsed = readJsonText(await response.text());
  if (!parsed || !Array.isArray(parsed.digests)) return null;
  const first = parsed.digests[0];
  if (!isDynamicRecord(first) || !isString(first.day) || !isString(first.markdown)) return null;
  return {
    day: first.day,
    markdown: first.markdown,
    path: isString(first.path) ? first.path : `/workspaces/.devspace/brain/digests/${first.day}.md`,
    userName,
    folderLabel: folderLabel(userName),
  };
}

export async function loadMorningBriefing(input: {
  hostRoot: string;
  brainDir: string;
  userName: string;
  apiUrl: string;
  environment?: NodeJS.ProcessEnv;
  get?: typeof fetch;
}): Promise<DevSpaceBriefing | null> {
  const environment = input.environment ?? process.env;
  const fromDisk = await loadBriefingFromDisk(input.hostRoot, input.brainDir, input.userName, environment);
  if (fromDisk) return fromDisk;
  if (!input.apiUrl) return null;
  const token = environment.DEVSPACE_TOKEN?.trim() ?? "";
  const headers: { [name: string]: string } = {};
  if (token && !token.startsWith("dsh_")) headers.authorization = `Bearer ${token}`;
  return loadBriefingFromApi(input.apiUrl, headers, input.userName, input.get);
}

export function briefingCardText(briefing: DevSpaceBriefing): string {
  return [`Morning briefing for ${briefing.day}`, briefing.folderLabel, briefing.markdown.trim()].join("\n\n");
}

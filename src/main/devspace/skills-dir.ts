import { lstat, readdir, readFile, realpath, stat } from "node:fs/promises";
import { join } from "node:path";
import { confineDevSpacePath, DevSpacePathError } from "./confine";

export interface DevSpaceSkill {
  slug: string;
  directory: string;
  file: string;
  body: string;
}

const MAX_SKILL_BYTES = 256 * 1024;

export async function listDevSpaceSkills(
  hostRoot: string,
  skillsDir: string,
  environment: NodeJS.ProcessEnv = process.env,
): Promise<DevSpaceSkill[]> {
  let directory: string;
  try {
    directory = await confineDevSpacePath(hostRoot, skillsDir, environment);
  } catch (error) {
    if (error instanceof DevSpacePathError) return [];
    throw error;
  }
  let names: string[] = [];
  try {
    names = await readdir(directory);
  } catch {
    return [];
  }
  const skills: DevSpaceSkill[] = [];
  for (const name of names.filter((entry) => !entry.startsWith(".")).sort()) {
    const folder = join(directory, name);
    try {
      const info = await lstat(folder);
      const resolved = info.isSymbolicLink() ? await realpath(folder) : folder;
      await confineDevSpacePath(hostRoot, resolved, environment);
      if (!(await stat(resolved)).isDirectory()) continue;
      const file = join(resolved, "SKILL.md");
      const size = await stat(file);
      if (!size.isFile() || size.size > MAX_SKILL_BYTES) continue;
      skills.push({
        slug: name,
        directory: resolved,
        file,
        body: await readFile(file, "utf8"),
      });
    } catch {}
  }
  return skills;
}

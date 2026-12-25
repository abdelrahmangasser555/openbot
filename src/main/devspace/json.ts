import { type DynamicRecord, isBoolean, isDynamicRecord, isString } from "@openbot/contracts/runtime-values";

export function readJsonText(text: string): DynamicRecord | null {
  try {
    const parsed = JSON.parse(text);
    return isDynamicRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function readJsonValue(text: string): DynamicRecord | DynamicRecord[] | null {
  try {
    const parsed = JSON.parse(text);
    if (Array.isArray(parsed)) return parsed.filter(isDynamicRecord);
    return isDynamicRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function readJsonFile(read: () => string): DynamicRecord | null {
  try {
    return readJsonText(read());
  } catch {
    return null;
  }
}

export function stringField(record: DynamicRecord, name: string): string | null {
  const value = record[name];
  return isString(value) ? value : null;
}

export function booleanField(record: DynamicRecord, name: string): boolean | null {
  const value = record[name];
  return isBoolean(value) ? value : null;
}

export function recordList(record: DynamicRecord, name: string): DynamicRecord[] {
  const value = record[name];
  return Array.isArray(value) ? value.filter(isDynamicRecord) : [];
}

import type { AppLanguage } from "@openbot/contracts/app-language";
import { MESSAGING_STATUS_KEYS, type MessagingStatusKey, type MessagingStatusTexts } from "@openbot/contracts/ipc";
import { sourceTranslateFor } from "./source-languages";

export const MESSAGING_STATUS_LABELS = {
  working: "common.statusMessages.working",
  queued: "common.statusMessages.queued",
  busy: "common.statusMessages.busy",
  delegated: "common.statusMessages.delegated",
  stopped: "common.statusMessages.stopped",
  failed: "common.statusMessages.failed",
  noAnswer: "common.statusMessages.noAnswer",
} as const satisfies { [Key in MessagingStatusKey]: `common.statusMessages.${Key}` };

export function messagingNoticeDefaults(
  language: AppLanguage | undefined,
  forAll = false,
): Partial<MessagingStatusTexts> {
  if (!language || language === "system") return {};
  const t = sourceTranslateFor(language);
  const keys = forAll ? MESSAGING_STATUS_KEYS : (["busy", "failed"] as const);
  return Object.fromEntries(keys.map((key) => [key, t(`status.messaging.${key}`)]));
}

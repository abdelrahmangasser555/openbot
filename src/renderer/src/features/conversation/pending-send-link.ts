import { leadingAddress } from "@openbot/contracts/chat-tag-references";
import type { ServerSummary } from "@openbot/contracts/ipc";
import { TEAM_MESSAGE_CLIENT_ID_CAPABILITY } from "@openbot/contracts/team-protocol/current";
import { currentText } from "@openbot/ui/text";
import { createEffect } from "solid-js";
import { isConnectionDrop } from "../../ui-errors";
import type { ChannelsPort } from "../channels/channels-port";
import { forgetFirstRun } from "../first-morning/first-morning-store";
import { appendRestoredDraft, EMPTY_DRAFT } from "./composer-draft";
import type { ConversationController } from "./conversation-controller-context";
import { composerDraftKey } from "./conversation-keys";
import type { SendMessageResult } from "./conversation-types";
import type { PendingSend, PendingSendServer, PendingSendStore } from "./stores/pending-send-store";

export function pendingSendServer(server: ServerSummary | undefined): PendingSendServer {
  const online = server?.state === "online" && !server.capabilitiesPending;
  const capabilities = online ? server.compatibility?.capabilities : undefined;
  return { online, repeatSafe: capabilities ? capabilities.includes(TEAM_MESSAGE_CLIENT_ID_CAPABILITY) : null };
}

export function pendingSendAttachmentIds(send: PendingSend): string[] {
  return send.draft.attachments.map((attachment) => attachment.id);
}

export async function deliverPendingChannelSend(
  channelCommand: ChannelsPort["agent"]["channelCommand"],
  send: PendingSend,
): Promise<SendMessageResult | { delivered: true }> {
  try {
    await channelCommand({
      type: "send",
      operationId: send.clientMessageId,
      channelId: send.target.agentId,
      text: send.text,
      recipientAgentId: leadingAddress(send.text).mentions[0]?.id ?? null,
      replyToMessageId: send.draft.replyToMessageId,
      attachmentDraftIds: pendingSendAttachmentIds(send),
    });
    return { delivered: true };
  } catch (error) {
    const { t, errorDetails } = currentText();
    const details = errorDetails(error, t("chat.errorStatus.send"));
    const failure = { error: details.message, reference: details.reference };
    return isConnectionDrop(error) ? { ...failure, connectionDrop: true } : failure;
  }
}

export function heldSendsMover(
  controller: Parameters<typeof moveHeldSendsToDrafts>[0],
  serverId: string,
): (() => void) | undefined {
  return controller.pendingSends.movableCount(serverId) > 0
    ? () => moveHeldSendsToDrafts(controller, serverId)
    : undefined;
}

function moveHeldSendsToDrafts(
  controller: Pick<
    ConversationController,
    "pendingSends" | "setDrafts" | "setChannelDrafts" | "editingAgentId" | "editingServerId" | "setEditingDraftBackup"
  >,
  serverId: string,
): void {
  for (const send of controller.pendingSends.takeMovable(serverId)) {
    const editsQueuedMessage =
      !send.channel &&
      send.target.agentId === controller.editingAgentId() &&
      send.target.serverId === controller.editingServerId();
    if (editsQueuedMessage) {
      controller.setEditingDraftBackup((backup) => ({
        ...backup,
        ...appendRestoredDraft(backup ?? EMPTY_DRAFT, send.draft),
      }));
      continue;
    }
    const key = composerDraftKey(send.target);
    const setDrafts = send.channel ? controller.setChannelDrafts : controller.setDrafts;
    setDrafts((drafts) => ({ ...drafts, [key]: appendRestoredDraft(drafts[key] ?? EMPTY_DRAFT, send.draft) }));
  }
}

export function forgetRemovedServers(
  pendingSends: Pick<PendingSendStore, "forgetServer" | "keepServers">,
  listed: () => { accountId: string; serverIds: string[]; keep: string[] | null } | null,
): void {
  let known: { accountId: string; serverIds: string[] } | null = null;
  createEffect(listed, (current) => {
    if (current && known?.accountId === current.accountId)
      for (const id of known.serverIds) {
        if (current.serverIds.includes(id)) continue;
        pendingSends.forgetServer(id);
        forgetFirstRun(id);
      }
    if (current?.keep) pendingSends.keepServers(current.accountId, current.keep);
    known = current ?? known;
  });
}

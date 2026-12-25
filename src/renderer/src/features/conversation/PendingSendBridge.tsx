import { createEffect } from "solid-js";
import { useAuth } from "../account/account-context";
import { channelsPort } from "../channels/channels-port";
import { useServers } from "../servers/servers-context";
import { useConversation } from "./conversation-context";
import { useConversationController } from "./conversation-controller-context";
import {
  deliverPendingChannelSend,
  forgetRemovedServers,
  pendingSendAttachmentIds,
  pendingSendServer,
} from "./pending-send-link";
import type { PendingSendStore } from "./stores/pending-send-store";

export function PendingSendBridge(): null {
  const { servers } = useServers();
  const { centralAuth } = useAuth();
  const { deliverHeldMessage } = useConversation();
  const { pendingSends } = useConversationController();
  createEffect(
    () => {
      const auth = centralAuth();
      const states = new Map(servers().map((server) => [server.id, pendingSendServer(server)]));
      return {
        accountId: auth.status === "signed_in" ? auth.user.id : null,
        signedOut: auth.status === "signed_out",
        states,
      };
    },
    ({ accountId, signedOut, states }) => {
      if (accountId === null) {
        if (signedOut) pendingSends.connect(null);
        return;
      }
      pendingSends.connect({
        accountId,
        server: (serverId) => states.get(serverId) ?? { online: false, repeatSafe: null },
        send: (send) =>
          send.channel
            ? deliverPendingChannelSend(
                (command) => channelsPort().agent.channelCommand(command, send.target.serverId),
                send,
              )
            : deliverHeldMessage(
                send.target.agentId,
                send.text,
                pendingSendAttachmentIds(send),
                send.draft.replyToMessageId,
                send.target.serverId,
                send.clientMessageId,
                send.voiceRecordingDraftId ?? undefined,
                send.spoken,
              ),
      });
    },
  );
  return null;
}

export function createRemovedServerForgetting(pendingSends: PendingSendStore): void {
  const { servers, serversLoaded, serversLoadFailed } = useServers();
  const { centralAuth } = useAuth();
  forgetRemovedServers(pendingSends, () => {
    const auth = centralAuth();
    if (auth.status !== "signed_in" || !serversLoaded() || serversLoadFailed()) return null;
    return {
      accountId: auth.user.id,
      serverIds: servers().map((server) => server.id),
      fresh: servers().some((server) => server.accountListed === true),
    };
  });
}

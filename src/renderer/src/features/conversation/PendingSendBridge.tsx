import { createEffect, createSignal, onCleanup, untrack } from "solid-js";
import { useAuth } from "../account/account-context";
import { channelsPort } from "../channels/channels-port";
import { useServers } from "../servers/servers-context";
import { serversPort } from "../servers/servers-port";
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
  const [account, setAccount] = createSignal<{ accountId: string; serverIds: string[] } | null>(null);
  let reads = 0;

  const signedInId = () => {
    const auth = centralAuth();
    return auth.status === "signed_in" ? auth.user.id : null;
  };

  async function readAccountServers(accountId: string | null): Promise<void> {
    reads += 1;
    const current = reads;
    if (accountId === null) {
      setAccount(null);
      return;
    }
    const serverIds = await serversPort()
      .servers.accountServerIds()
      .catch(() => null);
    if (current === reads) setAccount(serverIds && { accountId, serverIds });
  }

  createEffect(signedInId, (accountId) => void readAccountServers(accountId));
  onCleanup(serversPort().servers.onEvent(() => void readAccountServers(untrack(signedInId))));

  forgetRemovedServers(pendingSends, () => {
    const accountId = signedInId();
    if (accountId === null || !serversLoaded() || serversLoadFailed()) return null;
    const serverIds = servers().map((server) => server.id);
    const listed = account();
    return {
      accountId,
      serverIds,
      keep: listed?.accountId === accountId ? [...new Set([...listed.serverIds, ...serverIds])] : null,
    };
  });
}

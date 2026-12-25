import { ArrowUp, AudioLines, Button, LoaderCircle, X } from "@openbot/ui";
import { useText } from "@openbot/ui/text";
import { createSignal, Match, onCleanup, Show, Switch } from "solid-js";
import { StopIcon } from "./ConversationIcons";

export type ComposerSendVoice = "start" | "end";

const STOP_RETRY_MS = 15_000;

interface StopRequest {
  turnId: string | null;
  pending: boolean;
}

interface StoppableTurn {
  chatId: string | null;
  id: string | null;
  stop: StopRequest | null;
}

export interface ComposerSendControlProps {
  stop: boolean;
  chatId: string | null;
  turnId: string | null;
  onStop: () => Promise<boolean>;
  label: string;
  keyShortcuts?: string | undefined;
  title?: string | undefined;
  disabled: boolean;
  busy: boolean;
  onSend?: (() => void) | undefined;
}

export interface ComposerVoiceCallButtonProps {
  voice: ComposerSendVoice;
  class: string;
  disabled?: boolean | undefined;
  onVoice: () => void;
}

export function ComposerVoiceCallButton(props: ComposerVoiceCallButtonProps) {
  const { t } = useText();
  const label = () => (props.voice === "end" ? t("conversation.voice.end") : t("conversation.voice.start"));
  return (
    <Button
      variant="ghost"
      type="button"
      class={props.class}
      aria-label={label()}
      title={label()}
      data-cuelume-tap={props.voice === "end" ? "close" : "open"}
      disabled={props.disabled}
      onClick={() => props.onVoice()}
    >
      <Show when={props.voice === "end"} fallback={<AudioLines aria-hidden="true" />}>
        <X aria-hidden="true" />
      </Show>
    </Button>
  );
}

export function ComposerSendControl(props: ComposerSendControlProps) {
  const { t } = useText();
  const sendType = () => (props.onSend ? "button" : "submit");
  const [turn, setTurn] = createSignal<StoppableTurn>((current) => {
    const { chatId, turnId: id } = props;
    const sameChat = current?.chatId === chatId;
    if (sameChat && current.id === id) return current;
    return { chatId, id, stop: sameChat && id !== null && current.stop?.pending ? current.stop : null };
  });
  const stopping = () => turn().stop !== null;
  let retryTimer: number | undefined;
  onCleanup(() => window.clearTimeout(retryTimer));
  async function requestStop() {
    const { chatId, id } = turn();
    const stop: StopRequest = { turnId: id, pending: true };
    const allowStop = () => {
      setTurn((current) => (current.stop === stop ? { ...current, stop: null } : current));
    };
    setTurn({ chatId, id, stop });
    window.clearTimeout(retryTimer);
    retryTimer = window.setTimeout(allowStop, STOP_RETRY_MS);
    const accepted = await props.onStop();
    stop.pending = false;
    if (!accepted || turn().id !== stop.turnId) allowStop();
  }
  return (
    <Switch
      fallback={
        <Button
          variant="ghost"
          type={sendType()}
          class="voice-button"
          aria-label={props.label}
          aria-keyshortcuts={props.keyShortcuts}
          title={props.title}
          data-cuelume-emphasis="normal"
          disabled={props.disabled}
          onClick={() => props.onSend?.()}
        >
          <Show when={props.busy} fallback={<ArrowUp aria-hidden="true" />}>
            <LoaderCircle class="composer-spinner" aria-hidden="true" />
          </Show>
        </Button>
      }
    >
      <Match when={props.stop}>
        <Button
          variant="ghost"
          type="button"
          class="voice-button voice-button-active"
          aria-label={stopping() ? t("composer.send.stopping") : t("composer.send.stop")}
          data-cuelume-tap="close"
          disabled={stopping()}
          onClick={() => void requestStop()}
        >
          <Show when={stopping()} fallback={<StopIcon />}>
            <LoaderCircle class="composer-spinner" aria-hidden="true" />
          </Show>
        </Button>
      </Match>
    </Switch>
  );
}

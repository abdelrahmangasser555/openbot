import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createOpenBotLogger } from "@openbot/logging";
import { plugin } from "bun";

const NAME = "offline-outbox-e2e";
const ROOT = resolve(import.meta.dirname, "..");
const OUT = join(ROOT, ".openbot-build", NAME);
const STORE = join(ROOT, "src/renderer/src/features/conversation/stores/pending-send-store.ts");
const HELD_SENDS = join(ROOT, "src/renderer/src/features/conversation/pending-send-link.ts");
const MOBILE_SRC = join(ROOT, "apps/mobile/src");
const MOBILE_STORE = join(MOBILE_SRC, "features/chat/model/outbox-store.ts");
const MOBILE_OUTBOX = join(MOBILE_SRC, "features/chat/model/outbox.ts");
const SAVED_PREFIX = "openbot:pending-send:";
const SERVER_ID = "server-e2e";
const ACCOUNT_ID = "account-e2e";
const TARGET = { agentId: "agent-e2e", serverId: SERVER_ID };
const HOUR_MS = 60 * 60 * 1_000;
const STEP_LIMIT_MS = 10_000;

plugin({
  name: `${NAME}-module-paths`,
  setup(build) {
    build.module("@openbot/ui/components/SkillPreview", () => ({
      loader: "object",
      exports: { skillExamplePrompt: () => "" },
    }));
    build.onResolve({ filter: /^@\// }, ({ path }) => ({
      path: Bun.resolveSync(join(MOBILE_SRC, path.slice(2)), ROOT),
    }));
  },
});

const saved = new Map<string, string>();
const localStorage = {
  getItem: (key: string) => saved.get(key) ?? null,
  setItem: (key: string, value: string) => void saved.set(key, value),
  removeItem: (key: string) => void saved.delete(key),
  key: (index: number) => [...saved.keys()][index] ?? null,
  get length() {
    return saved.size;
  },
};
Object.assign(globalThis, {
  window: Object.assign(new EventTarget(), { localStorage, setTimeout, clearTimeout }),
  localStorage,
});

type SendResult = { messageId: string } | { error: string; connectionDrop?: true; notDelivered?: true };

interface OutgoingSend {
  clientMessageId: string;
  text: string;
}

interface SendView extends OutgoingSend {
  state: string;
  held: boolean;
  retrySafe: boolean;
}

interface LinkView {
  accountId: string;
  server(serverId: string): { online: boolean; repeatSafe: boolean | null };
  send(send: OutgoingSend): Promise<SendResult>;
}

interface StoreView {
  add(
    target: typeof TARGET,
    input: { draft: { text: string; attachments: []; replyToMessageId: null }; text: string; retrySafe: boolean },
    delivery: { deliver(send: OutgoingSend): Promise<SendResult>; online(): boolean; onFailed(): void },
  ): void;
  list(target: typeof TARGET): readonly SendView[];
  connect(link: LinkView | null): void;
  retry(target: typeof TARGET, clientMessageId: string): void;
  remove(target: typeof TARGET, clientMessageId: string): SendView | undefined;
  takeMovable(serverId: string): { draft: { text: string } }[];
  heldCount(serverId: string): number;
  movableCount(serverId: string): number;
  forgetServer(serverId: string): void;
  keepServers(accountId: string, serverIds: readonly string[]): void;
}

interface DraftView {
  text: string;
  attachments: [];
  replyToMessageId: null;
}

type DraftMap = Record<string, DraftView>;

interface HeldSendsController {
  pendingSends: StoreView;
  editingAgentId(): string | null;
  editingServerId(): string | null;
  setDrafts(change: (drafts: DraftMap) => DraftMap): void;
  setChannelDrafts(change: (drafts: DraftMap) => DraftMap): void;
  setEditingDraftBackup(change: (backup: DraftView | null) => DraftView): void;
}

interface MobileMessage extends OutgoingSend {
  state: string;
  expired?: true;
}

interface SavedOutbox {
  messages: MobileMessage[];
}

interface MobileTarget {
  kind: "agent";
  serverId: string;
  agentId: string;
}

interface MobileStoreOptions {
  storage: {
    load(): Promise<SavedOutbox | null>;
    save(outbox: SavedOutbox): Promise<void>;
    keepUnreadable(): Promise<void>;
    writeFiles(): Promise<[]>;
    readFile(): Promise<string>;
    fileUri(): string;
    removeFiles(): Promise<void>;
  };
  deliver(
    message: OutgoingSend,
    delivery: { beforeStore(repeatSafe: boolean): Promise<void> },
  ): Promise<{ messageId: string }>;
  describeError(error: unknown): string;
  randomId(): string;
}

interface MobileStoreView {
  load(): Promise<void>;
  setOnline(serverIds: ReadonlySet<string>): void;
  add(target: MobileTarget, input: { text: string; replyToMessageId: null; files: [] }): MobileMessage;
  retry(clientMessageId: string): void;
  cancel(clientMessageId: string): Promise<void>;
  snapshot(): { messages: readonly MobileMessage[] };
}

const { createPendingSendStore }: { createPendingSendStore(saving: "restore"): StoreView } = await import(
  pathToFileURL(STORE).href
);
const {
  heldSendsMover,
}: { heldSendsMover(controller: HeldSendsController, serverId: string): (() => void) | undefined } = await import(
  pathToFileURL(HELD_SENDS).href
);
const { OutboxStore }: { OutboxStore: new (options: MobileStoreOptions) => MobileStoreView } = await import(
  pathToFileURL(MOBILE_STORE).href
);
const { decodePersistedOutbox }: { decodePersistedOutbox(value: unknown): SavedOutbox } = await import(
  pathToFileURL(MOBILE_OUTBOX).href
);

const RealDate = Date;
let clockShiftMs = 0;
Object.assign(globalThis, {
  Date: class extends RealDate {
    constructor(value?: number | string) {
      super(value ?? shiftedNow());
    }

    static override now(): number {
      return shiftedNow();
    }
  },
});

function shiftedNow(): number {
  return RealDate.now() + clockShiftMs;
}

class Host {
  online = false;
  loseNextReply = false;
  neverAnswers = false;
  attempts = 0;
  readonly messages: string[] = [];
  readonly #known = new Map<string, string>();

  constructor(readonly dropsRepeats: boolean) {}

  async receive({ clientMessageId, text }: OutgoingSend): Promise<SendResult> {
    if (!this.online) return { error: "offline", notDelivered: true };
    this.attempts += 1;
    const known = this.dropsRepeats ? this.#known.get(clientMessageId) : undefined;
    const messageId = known ?? `message-${this.messages.length + 1}`;
    if (!known) {
      this.messages.push(text);
      this.#known.set(clientMessageId, messageId);
    }
    if (this.neverAnswers) return new Promise(() => undefined);
    if (!this.loseNextReply) return { messageId };
    this.loseNextReply = false;
    this.online = false;
    return { error: "connection lost", connectionDrop: true };
  }
}

class Client {
  #store = createPendingSendStore("restore");

  constructor(
    readonly host: Host,
    readonly accountId = ACCOUNT_ID,
  ) {
    this.connect();
  }

  get store(): StoreView {
    return this.#store;
  }

  connect(): void {
    this.#store.connect({
      accountId: this.accountId,
      server: () => ({ online: this.host.online, repeatSafe: this.host.online ? this.host.dropsRepeats : null }),
      send: (send) => this.host.receive(send),
    });
  }

  write(text: string): void {
    this.#store.add(
      TARGET,
      { draft: { text, attachments: [], replyToMessageId: null }, text, retrySafe: this.host.dropsRepeats },
      { deliver: (send) => this.host.receive(send), online: () => this.host.online, onFailed: () => undefined },
    );
  }

  restart(): Client {
    this.#store.connect(null);
    return new Client(this.host, this.accountId);
  }

  setOnline(online: boolean): void {
    this.host.online = online;
    this.connect();
  }

  states(): string[] {
    return this.#store.list(TARGET).map((send) => `${send.text}:${send.held ? "held" : send.state}`);
  }

  id(text: string): string {
    const send = this.#store.list(TARGET).find((item) => item.text === text);
    assert.ok(send, `${text} is not in the outbox`);
    return send.clientMessageId;
  }
}

const savedCount = () => [...saved.keys()].filter((key) => key.startsWith(SAVED_PREFIX)).length;

async function until(description: string, ready: () => boolean): Promise<void> {
  const deadline = performance.now() + STEP_LIMIT_MS;
  while (!ready()) {
    assert.ok(performance.now() < deadline, `Timed out: ${description}`);
    await Bun.sleep(5);
  }
}

const cases: { name: string; run: () => Promise<void> }[] = [
  {
    name: "Messages written offline survive a restart and arrive once, in order",
    run: async () => {
      let client = new Client(new Host(true));
      for (const text of ["one", "two", "three"]) client.write(text);
      assert.deepEqual(client.states(), ["one:held", "two:held", "three:held"]);
      assert.equal(savedCount(), 3);
      client = client.restart();
      assert.deepEqual(client.states(), ["one:held", "two:held", "three:held"]);
      assert.equal(client.store.heldCount(SERVER_ID), 3);
      client.setOnline(true);
      await until("three messages arrive", () => client.states().every((state) => state.endsWith(":sent")));
      assert.deepEqual(client.host.messages, ["one", "two", "three"]);
      assert.equal(savedCount(), 0);
      client = client.restart();
      client.setOnline(true);
      assert.deepEqual(client.states(), []);
      assert.equal(client.host.attempts, 3);
    },
  },
  {
    name: "A lost reply and a restart do not make a second message",
    run: async () => {
      let client = new Client(new Host(true));
      client.host.loseNextReply = true;
      client.setOnline(true);
      client.write("one");
      client.write("two");
      await until("the first message waits", () => client.states()[0] === "one:held");
      client = client.restart();
      client.setOnline(true);
      await until("both messages arrive", () => client.states().every((state) => state.endsWith(":sent")));
      assert.equal(client.host.attempts, 3);
      assert.deepEqual(client.host.messages, ["one", "two"]);
    },
  },
  {
    name: "A host without the message ID capability gets no repeat",
    run: async () => {
      let client = new Client(new Host(false));
      client.write("before");
      client.setOnline(true);
      await until("a first attempt is sent", () => client.host.messages.length === 1);
      client.host.loseNextReply = true;
      client.write("lost");
      await until("the lost message stops", () => client.states().some((state) => /^lost:(held|failed)$/u.test(state)));
      client = client.restart();
      client.setOnline(true);
      await until("the question shows", () => client.states().includes("lost:failed"));
      client.store.retry(TARGET, client.id("lost"));
      assert.deepEqual(client.states(), ["lost:failed"]);
      assert.deepEqual(client.host.messages, ["before", "lost"]);
      assert.equal(client.store.remove(TARGET, client.id("lost"))?.text, "lost");
      assert.equal(savedCount(), 0);
    },
  },
  {
    name: "A quit in the middle of a send repeats it only when the host drops repeats",
    run: async () => {
      for (const dropsRepeats of [true, false]) {
        saved.clear();
        let client = new Client(new Host(dropsRepeats));
        client.setOnline(true);
        client.host.neverAnswers = true;
        client.write("one");
        assert.deepEqual(client.states(), ["one:sending"]);
        client.host.neverAnswers = false;
        client.host.online = false;
        client = client.restart();
        assert.deepEqual(client.states(), ["one:held"]);
        client.setOnline(true);
        const settled = dropsRepeats ? "one:sent" : "one:failed";
        await until("the message settles", () => client.states().includes(settled));
        assert.equal(client.host.attempts, dropsRepeats ? 2 : 1);
        assert.deepEqual(client.host.messages, ["one"]);
      }
    },
  },
  {
    name: "A cancelled message and a message moved to the draft are not sent",
    run: async () => {
      const client = new Client(new Host(true));
      for (const text of ["keep", "cancel"]) client.write(text);
      client.store.remove(TARGET, client.id("cancel"));
      client.setOnline(true);
      await until("one message arrives", () => client.states().includes("keep:sent"));
      client.setOnline(false);
      for (const text of ["draft one", "draft two"]) client.write(text);
      assert.deepEqual(
        client.store.takeMovable(SERVER_ID).map(({ draft }) => draft.text),
        ["draft one", "draft two"],
      );
      const restarted = client.restart();
      restarted.setOnline(true);
      assert.deepEqual(restarted.states(), []);
      assert.deepEqual(client.host.messages, ["keep"]);
    },
  },
  {
    name: "A message moved while a queued message is edited stays in the draft that comes back after the edit",
    run: async () => {
      for (const editingAgentId of [TARGET.agentId, null]) {
        saved.clear();
        const client = new Client(new Host(true));
        client.write("held");
        const drafts: DraftMap = {};
        let backup: DraftView | null = { text: "my draft", attachments: [], replyToMessageId: null };
        heldSendsMover(
          {
            pendingSends: client.store,
            editingAgentId: () => editingAgentId,
            editingServerId: () => (editingAgentId === null ? null : SERVER_ID),
            setDrafts: (change) => Object.assign(drafts, change(drafts)),
            setChannelDrafts: () => assert.fail("An agent message went to a channel draft."),
            setEditingDraftBackup: (change) => {
              backup = change(backup);
            },
          },
          SERVER_ID,
        )?.();
        assert.deepEqual(client.states(), []);
        const moved = Object.values(drafts).map(({ text }) => text);
        if (editingAgentId === null) {
          assert.deepEqual(moved, ["held"]);
          assert.equal(backup?.text, "my draft");
        } else {
          assert.deepEqual(moved, []);
          assert.ok(backup?.text.startsWith("my draft") && backup.text.endsWith("held"), backup?.text);
        }
      }
    },
  },
  {
    name: "A message that the host can have is not moved to the draft",
    run: async () => {
      let client = new Client(new Host(true));
      client.host.loseNextReply = true;
      client.setOnline(true);
      client.write("tried");
      client.write("new");
      await until("the first message waits", () => client.states()[0] === "tried:held");
      client = client.restart();
      assert.equal(client.store.heldCount(SERVER_ID), 2);
      assert.equal(client.store.movableCount(SERVER_ID), 1);
      assert.deepEqual(
        client.store.takeMovable(SERVER_ID).map(({ draft }) => draft.text),
        ["new"],
      );
      assert.equal(client.store.movableCount(SERVER_ID), 0);
      client.setOnline(true);
      await until("the tried message settles", () => client.states().includes("tried:sent"));
      assert.deepEqual(client.host.messages, ["tried"]);
    },
  },
  {
    name: "A message that another window finished does not stay in this window",
    run: async () => {
      const client = new Client(new Host(true));
      for (const text of ["finished", "waiting"]) client.write(text);
      const key = `${SAVED_PREFIX}${client.id("finished")}`;
      saved.delete(key);
      window.dispatchEvent(Object.assign(new Event("storage"), { key, newValue: null }));
      assert.deepEqual(client.states(), ["waiting:held"]);
      client.setOnline(true);
      await until("the other message arrives", () => client.states().includes("waiting:sent"));
      assert.deepEqual(client.host.messages, ["waiting"]);
    },
  },
  {
    name: "A message older than 24 hours waits for an answer",
    run: async () => {
      let client = new Client(new Host(true));
      client.write("old");
      clockShiftMs = 25 * HOUR_MS;
      client.write("new");
      client = client.restart();
      client.setOnline(true);
      assert.deepEqual(client.states(), ["old:expired", "new:held"]);
      assert.equal(client.host.attempts, 0);
      client.store.retry(TARGET, client.id("old"));
      await until("both messages arrive", () => client.host.messages.length === 2);
      assert.deepEqual(client.host.messages, ["old", "new"]);
    },
  },
  {
    name: "A server removal and a different account delete the messages",
    run: async () => {
      const client = new Client(new Host(true));
      client.write("removed server");
      client.store.forgetServer(SERVER_ID);
      assert.equal(savedCount(), 0);
      client.write("other account");
      assert.equal(savedCount(), 1);
      client.store.connect(null);
      const other = new Client(client.host, "account-other");
      other.setOnline(true);
      assert.deepEqual(other.states(), []);
      assert.equal(savedCount(), 0);
      assert.equal(client.host.attempts, 0);
    },
  },
  {
    name: "A server that was removed while the app was closed loses its messages",
    run: async () => {
      let client = new Client(new Host(true));
      client.write("still joined");
      client = client.restart();
      client.store.keepServers("account-other", []);
      client.store.keepServers(ACCOUNT_ID, [SERVER_ID, "other-server"]);
      assert.deepEqual(client.states(), ["still joined:held"]);
      assert.equal(savedCount(), 1);
      client.store.keepServers(ACCOUNT_ID, ["other-server"]);
      assert.deepEqual(client.states(), []);
      assert.equal(savedCount(), 0);
      client.store.keepServers(ACCOUNT_ID, [SERVER_ID]);
      client.write("last server");
      assert.equal(savedCount(), 1);
      client.store.keepServers(ACCOUNT_ID, []);
      assert.deepEqual(client.states(), []);
      assert.equal(savedCount(), 0);
      client.store.keepServers(ACCOUNT_ID, [SERVER_ID]);
      client.write("joined again");
      assert.equal(savedCount(), 1);
      client.store.connect(null);
      client.store.keepServers(ACCOUNT_ID, ["other-server"]);
      assert.equal(savedCount(), 0);
      client.connect();
      client.setOnline(true);
      assert.deepEqual(client.states(), []);
      assert.equal(client.host.attempts, 0);
    },
  },
  {
    name: "Phone: the same rules for a restart, a cancel and an old message",
    run: async () => {
      const host = new Host(true);
      let file: string | null = null;
      let ids = 0;
      const target: MobileTarget = { kind: "agent", serverId: SERVER_ID, agentId: TARGET.agentId };
      const open = async () => {
        const store = new OutboxStore({
          storage: {
            load: async () => (file === null ? null : decodePersistedOutbox(JSON.parse(file))),
            save: async (outbox: SavedOutbox) => {
              file = JSON.stringify(outbox);
            },
            keepUnreadable: async () => undefined,
            writeFiles: async () => [],
            readFile: async () => "",
            fileUri: () => "",
            removeFiles: async () => undefined,
          },
          deliver: async (
            message: OutgoingSend,
            { beforeStore }: { beforeStore(repeatSafe: boolean): Promise<void> },
          ) => {
            await beforeStore(host.dropsRepeats);
            const result = await host.receive(message);
            if ("error" in result) throw new Error(result.error);
            return result;
          },
          describeError: String,
          randomId: () => `phone-${++ids}`,
        });
        await store.load();
        return store;
      };
      const states = (store: MobileStoreView) =>
        store.snapshot().messages.map((message) => `${message.text}:${message.expired ? "expired" : message.state}`);
      let phone = await open();
      const old = phone.add(target, { text: "old", replyToMessageId: null, files: [] });
      const cancelled = phone.add(target, { text: "cancel", replyToMessageId: null, files: [] });
      await phone.cancel(cancelled.clientMessageId);
      clockShiftMs = 25 * HOUR_MS;
      phone.add(target, { text: "new", replyToMessageId: null, files: [] });
      await until("the outbox is saved", () => file?.includes('"new"') === true);
      phone = await open();
      host.online = true;
      phone.setOnline(new Set([SERVER_ID]));
      await until("the old message asks", () => states(phone).includes("old:expired"));
      assert.deepEqual(states(phone), ["old:expired", "new:waiting"]);
      assert.equal(host.attempts, 0);
      phone.setOnline(new Set());
      phone.setOnline(new Set([SERVER_ID]));
      assert.equal(states(phone)[0], "old:expired");
      phone.retry(old.clientMessageId);
      await until("both messages arrive", () => host.messages.length === 2);
      assert.deepEqual(host.messages, ["old", "new"]);
      assert.equal(host.attempts, 2);
    },
  },
];

const logger = createOpenBotLogger(NAME);
const results: { name: string; passed: boolean; error?: string }[] = [];
for (const { name, run } of cases) {
  saved.clear();
  clockShiftMs = 0;
  try {
    await run();
    results.push({ name, passed: true });
    logger.info(`PASS ${name}`);
  } catch (error) {
    results.push({ name, passed: false, error: String(error) });
    logger.error(`FAIL ${name}`, error instanceof Error ? { error: error.message } : undefined);
  }
}
await mkdir(OUT, { recursive: true });
await writeFile(join(OUT, "report.json"), `${JSON.stringify({ results }, null, 2)}\n`);
process.exit(results.every(({ passed }) => passed) ? 0 : 1);

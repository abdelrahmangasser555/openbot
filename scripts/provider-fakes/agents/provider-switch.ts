import { type AcpPeer, type AcpRequest, logEntry, serveFakeAcpAgent } from "../acp-agent";

const OPENCODE = { version: "2.4.5", model: "opencode/model-one", name: "Model One" };

if (process.argv.includes("--version")) {
  process.stdout.write(`${OPENCODE.version}\n`);
  process.exit(0);
}

const promptText = (request: AcpRequest) => (request.params.prompt ?? []).map((part) => part.text ?? "").join(" ");

function setup(request: AcpRequest, peer: AcpPeer, sessionId: string): void {
  peer.reply(request, {
    sessionId,
    models: { availableModels: [{ modelId: OPENCODE.model, name: OPENCODE.name }], currentModelId: OPENCODE.model },
  });
}

let sessions = 0;
serveFakeAcpAgent({
  initialize: (request, peer) =>
    peer.reply(request, {
      protocolVersion: 1,
      agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {} } },
      authMethods: [],
    }),
  "session/new": (request, peer) => {
    sessions += 1;
    setup(request, peer, `opencode-${process.pid}-${sessions}`);
  },
  "session/resume": (request, peer) => setup(request, peer, request.params.sessionId ?? ""),
  "session/load": (request, peer) => setup(request, peer, request.params.sessionId ?? ""),
  "session/list": (request, peer) => peer.reply(request, { sessions: [] }),
  "session/prompt": (request, peer) => {
    const sessionId = request.params.sessionId ?? "";
    const text = promptText(request).slice(-300);
    logEntry({ event: "prompt", provider: "opencode", model: OPENCODE.model, text });
    logEntry({ event: "prompt-end", provider: "opencode", stopReason: "end_turn" });
    peer.say(sessionId, "Done.");
    peer.reply(request, { stopReason: "end_turn" });
  },
});

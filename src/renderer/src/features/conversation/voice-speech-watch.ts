import { VOICE_AUDIO_LIMITS } from "@openbot/contracts/ipc";
import { encodePcm16 } from "@openbot/ui/voice-recording";

const CHECK_INTERVAL_MS = 500;
const ANSWER_LIMIT_MS = 500;
const WINDOW_SAMPLES = 16_384;
const NORMAL_PEAK = 0.5;
const MAXIMUM_GAIN = 20;
const WINDOW_MS = (WINDOW_SAMPLES / VOICE_AUDIO_LIMITS.sampleRate) * 1_000;

export interface SpeechWatch {
  startTurn: () => void;
  pauseMs: () => number;
  close: () => void;
}

function atNormalLevel(samples: Float32Array): Float32Array {
  const peak = samples.reduce((highest, sample) => Math.max(highest, Math.abs(sample)), NORMAL_PEAK / MAXIMUM_GAIN);
  return samples.map((sample) => (sample * NORMAL_PEAK) / peak);
}

export function watchSpeech(
  stream: MediaStream,
  hasSpeech: (pcm: Uint8Array) => Promise<boolean>,
): SpeechWatch | undefined {
  let context: AudioContext | undefined;
  let analyser: AnalyserNode;
  try {
    context = new AudioContext({ sampleRate: VOICE_AUDIO_LIMITS.sampleRate });
    analyser = context.createAnalyser();
    analyser.fftSize = WINDOW_SAMPLES;
    context.createMediaStreamSource(stream).connect(analyser);
  } catch {
    void context?.close();
    return undefined;
  }
  const openContext = context;
  const samples = new Float32Array(WINDOW_SAMPLES);
  let turn = 0;
  let heard = false;
  let quietSince: number | undefined;
  let quietMs = 0;
  let checkedAt = Number.NEGATIVE_INFINITY;
  let checking = false;
  let failed = false;

  async function check(): Promise<void> {
    const own = turn;
    const askedAt = performance.now();
    checking = true;
    checkedAt = askedAt;
    analyser.getFloatTimeDomainData(samples);
    try {
      const speech = await hasSpeech(encodePcm16(atNormalLevel(samples)));
      if (own !== turn) return;
      if (speech) heard = true;
      if (speech || performance.now() - askedAt > ANSWER_LIMIT_MS) quietSince = undefined;
      else quietSince ??= askedAt - WINDOW_MS;
      quietMs = quietSince === undefined ? 0 : askedAt - quietSince;
    } catch {
      failed = true;
    } finally {
      checking = false;
    }
  }

  return {
    startTurn() {
      turn += 1;
      heard = false;
      quietSince = undefined;
      quietMs = 0;
    },
    pauseMs() {
      if (failed) return 0;
      if (!checking && performance.now() - checkedAt >= CHECK_INTERVAL_MS) void check();
      return heard ? quietMs : 0;
    },
    close() {
      turn += 1;
      void openContext.close();
    },
  };
}

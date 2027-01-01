/**
 * Finds speech and the pauses in it from the input level meter. The room's
 * noise is the low end of the recent levels: speech drops to it between
 * syllables, and a steady fan never rises far above it.
 */
const WINDOW_MS = 3_000;
const NOISE_PERCENTILE = 0.2;
const SPEECH_MARGIN = 0.12;
/** Speech is this many loud samples within {@link ONSET_MS}; a click or key press is fewer. */
const ONSET_SAMPLES = 3;
const ONSET_MS = 500;
/** Timers in a hidden window run slowly; one loud sample then has to be enough. */
const SPARSE_SAMPLE_MS = 200;

export function createSpeechPauseDetector() {
  let samples: { at: number; level: number }[] = [];
  let since = 0;
  let lastSpeechAt: number | null = null;
  let loud = false;
  let threshold = 0;

  return {
    push(level: number, at: number): void {
      samples.push({ at, level });
      samples = samples.filter((sample) => at - sample.at <= WINDOW_MS);
      const sorted = samples.map((sample) => sample.level).sort((a, b) => a - b);
      threshold = sorted[Math.floor((sorted.length - 1) * NOISE_PERCENTILE)] + SPEECH_MARGIN;
      loud = level > threshold;
      // Read the whole window again: words spoken before the noise was known count too.
      const loudTimes = samples
        .filter((sample) => sample.at >= since && sample.level > threshold)
        .map((sample) => sample.at);
      const sparse = samples.length < (at - samples[0].at) / SPARSE_SAMPLE_MS;
      const needed = sparse ? 1 : ONSET_SAMPLES;
      for (let i = loudTimes.length - 1; i >= needed - 1; i -= 1) {
        if (loudTimes[i] - loudTimes[i - needed + 1] > ONSET_MS) continue;
        lastSpeechAt = Math.max(lastSpeechAt ?? 0, loudTimes[i]);
        break;
      }
    },
    /** Forget the speech found so far, but keep what is known about the room. */
    startSegment(at: number): void {
      since = at;
      lastSpeechAt = null;
    },
    /** When speech was last heard in this segment; null when it has none. */
    get lastSpeechAt(): number | null {
      return lastSpeechAt;
    },
    /** How long the input has been quiet after the speech; 0 while a sound may start a word. */
    quietMs(at: number): number {
      return lastSpeechAt === null || loud ? 0 : at - lastSpeechAt;
    },
  };
}

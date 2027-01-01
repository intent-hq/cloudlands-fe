import type { VoiceTranscribeResult } from '$lib/client/app-client';

/**
 * Fake speech for the Assistant voice browser test. Each phrase is a tone with
 * a syllable rhythm and its own pitch, played into a real MediaStream. The fake
 * transcriber decodes the recorded audio and reports the pitches it finds, so
 * it can only return words that the panel really recorded. The pitches sit where
 * a voice has most energy, because the level meter averages over wide bands.
 */
const PHRASES: Record<string, { hz: number; ms: number }> = {
  'Fix the build.': { hz: 260, ms: 1200 },
  'Then run the tests.': { hz: 380, ms: 1200 },
  'fix the build send': { hz: 540, ms: 1400 },
  'Send it.': { hz: 700, ms: 700 },
  'and then cancel': { hz: 880, ms: 700 },
};
const FRAME_MS = 100;

/** Share of the frame's energy at `hz` (Goertzel). */
function toneShare(frame: Float32Array, sampleRate: number, hz: number): number {
  const k = 2 * Math.cos((2 * Math.PI * hz) / sampleRate);
  let a = 0;
  let b = 0;
  let energy = 0;
  for (const sample of frame) {
    [a, b] = [sample + k * a - b, a];
    energy += sample * sample;
  }
  return energy < 1e-3 ? 0 : (2 * (a * a + b * b - k * a * b)) / (energy * frame.length);
}

export function createFakeSpeech(noise: number, transcribeMs: number) {
  let context: AudioContext | undefined;
  let output: MediaStreamAudioDestinationNode | undefined;
  const tracks: MediaStreamTrack[] = [];
  const heard: string[] = [];

  async function getUserMedia(): Promise<MediaStream> {
    context = new AudioContext();
    await context.resume();
    output = context.createMediaStreamDestination();
    if (noise > 0) {
      const buffer = context.createBuffer(1, context.sampleRate * 2, context.sampleRate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < data.length; i += 1) data[i] = (Math.random() * 2 - 1) * noise;
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.loop = true;
      source.connect(output);
      source.start();
    }
    tracks.push(...output.stream.getTracks());
    return output.stream;
  }

  /** Play `text` now; resolves when it ends. */
  async function say(text: string): Promise<void> {
    if (!context || !output) throw new Error('The microphone is not open');
    const { hz, ms } = PHRASES[text];
    const tone = context.createOscillator();
    const gain = context.createGain();
    tone.frequency.value = hz;
    gain.gain.value = 0;
    const start = context.currentTime;
    for (let at = 0; at < ms / 1000; at += 0.2) {
      gain.gain.setValueAtTime(0.3, start + at);
      gain.gain.setValueAtTime(0.01, start + at + 0.14);
    }
    gain.gain.setValueAtTime(0, start + ms / 1000);
    tone.connect(gain).connect(output);
    tone.start();
    tone.stop(start + ms / 1000);
    await new Promise((resolve) => (tone.onended = resolve));
  }

  async function transcribe(audio: Blob): Promise<VoiceTranscribeResult> {
    const decoder = new AudioContext();
    const decoded = await decoder.decodeAudioData(await audio.arrayBuffer());
    await decoder.close();
    const samples = decoded.getChannelData(0);
    const size = Math.round((decoded.sampleRate * FRAME_MS) / 1000);
    const frames = new Map<string, number>();
    const order: string[] = [];
    for (let at = 0; at + size <= samples.length; at += size) {
      const frame = samples.subarray(at, at + size);
      for (const [text, { hz }] of Object.entries(PHRASES)) {
        if (toneShare(frame, decoded.sampleRate, hz) < 0.25) continue;
        if (!order.includes(text)) order.push(text);
        frames.set(text, (frames.get(text) ?? 0) + 1);
      }
    }
    // Most of a phrase must be in the recording: a clipped phrase is not understood.
    const text = order
      .filter((phrase) => (frames.get(phrase) ?? 0) * FRAME_MS >= PHRASES[phrase].ms * 0.6)
      .join(' ');
    await new Promise((resolve) => setTimeout(resolve, transcribeMs));
    heard.push(text);
    return { text, provider: 'openai', durationMs: null };
  }

  return {
    getUserMedia,
    transcribe,
    say,
    /** Every transcription result, empty ones included. */
    heard,
    micOpen: () => tracks.some((track) => track.readyState === 'live'),
  };
}

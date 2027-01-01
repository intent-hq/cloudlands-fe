import { describe, expect, it } from 'vitest';
import { createSpeechPauseDetector } from './speech-pause-detector';

/** Feed [level, duration] parts at the meter's rate and return the detector. */
function hear(parts: [level: number, ms: number][], sampleMs = 66) {
  const detector = createSpeechPauseDetector();
  detector.startSegment(0);
  let at = 0;
  for (const [level, ms] of parts)
    for (const end = at + ms; at < end; at += sampleMs) detector.push(level, at);
  return detector;
}

const ROOM = 0.02;
const VOICE = 0.7;

describe('a short last phrase', () => {
  it.each([
    ['after a short pause', 1_500, 330, 460, true],
    ['after no pause', 1_500, 0, 460, false],
    ['after the closure of a consonant', 1_500, 66, 460, false],
    ['that is longer than a command', 1_500, 330, 1_200, false],
  ])('%s', (_name, before, gap, last, expected) => {
    const detector = hear([
      [ROOM, 1_000],
      [VOICE, before],
      [ROOM, gap],
      [VOICE, last],
      [ROOM, 1_500],
    ]);
    expect(detector.endsWithShortPhrase()).toBe(expected);
  });

  it('is not found when it is all that was said', () => {
    const detector = hear([
      [ROOM, 1_000],
      [VOICE, 460],
      [ROOM, 1_500],
    ]);
    expect(detector.endsWithShortPhrase()).toBe(false);
  });

  it('is not found when missing samples look like a pause', () => {
    const detector = hear([
      [ROOM, 1_000],
      [VOICE, 1_500],
    ]);
    const resumed = 2_500 + 400;
    for (let at = resumed; at < resumed + 460; at += 66) detector.push(VOICE, at);
    for (let at = resumed + 460; at < resumed + 1_960; at += 66) detector.push(ROOM, at);
    expect(detector.endsWithShortPhrase()).toBe(false);
  });
});

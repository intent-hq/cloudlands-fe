import { describe, expect, it } from 'vitest';
import { parseVoiceCommand, voiceCommandPhrases } from './spoken-phrases';

const en = voiceCommandPhrases('en');

describe('spoken Assistant commands', () => {
  it.each([
    ['Send.', 'Fix the build.', ''],
    ['send it', 'Fix the build', ''],
    ['SEND IT!', 'Fix the build.', ''],
    ['Fix the build. Send.', '', 'Fix the build.'],
    ['Is it done? Send it.', '', 'Is it done?'],
  ])('%j after %j is the send command', (spoken, previous, text) => {
    expect(parseVoiceCommand(spoken, previous, en)).toMatchObject({ command: 'send', text });
  });

  it.each([
    ['Tell him what to send.', ''],
    ['Tell him what to send it', ''],
    ['Fix the build, send.', ''],
    ['Tell him what to... send', ''],
    ['Send.', 'Tell him what to…'],
    ['Send.', 'Tell him,'],
    ['Send it to Bob.', 'Fix the build.'],
    ['Resend.', 'Fix the build.'],
    ['Cancel the build.', ''],
    ['Fix the build. Cancel.', ''],
  ])('%j after %j is ordinary text', (spoken, previous) => {
    expect(parseVoiceCommand(spoken, previous, en)).toEqual({ command: null, text: spoken });
  });

  it('accepts cancel only as the whole utterance', () => {
    expect(parseVoiceCommand('Cancel.', 'Fix the build.', en).command).toBe('cancel');
  });

  it('adds the commands of the spoken language to the English ones', () => {
    const ja = voiceCommandPhrases('ja');
    expect(parseVoiceCommand('ビルドを直して。送信。', '', ja)).toMatchObject({
      command: 'send',
      text: 'ビルドを直して。',
    });
    expect(parseVoiceCommand('ビルドを送信', '', ja).command).toBeNull();
    expect(parseVoiceCommand('Send', 'x', ja).command).toBe('send');
    expect(parseVoiceCommand('Senden.', 'x', voiceCommandPhrases('de-AT')).command).toBe('send');
    expect(parseVoiceCommand('传送', 'x', voiceCommandPhrases('xx')).command).toBeNull();
  });
});

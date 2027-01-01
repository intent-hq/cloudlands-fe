import { describe, expect, it } from 'vitest';
import { parseVoiceCommand, voiceCommandPhrases } from './spoken-phrases';

const en = voiceCommandPhrases('en');

describe('spoken Assistant commands', () => {
  // macOS returns no punctuation; other engines add it around the command.
  it.each([
    ['Send.', ''],
    ['SEND IT!', ''],
    ['Fix the build. Send.', 'Fix the build.'],
    ['Is it done? Send it.', 'Is it done?'],
    ['Check the failing build send', 'Check the failing build'],
    ['Check the failing build, send.', 'Check the failing build'],
    ['Check the failing build... Send it', 'Check the failing build...'],
  ])('%j ends with the send command', (spoken, text) => {
    expect(parseVoiceCommand(spoken, en)).toEqual({ command: 'send', text });
  });

  it.each(['Cancel.', 'Fix the build. Cancel.', 'fix the build cancel'])(
    '%j ends with the cancel command, which drops the words before it',
    (spoken) => {
      expect(parseVoiceCommand(spoken, en)).toEqual({ command: 'cancel', text: '' });
    },
  );

  it.each(['Send it to Bob.', 'Ask Bob to resend', 'Cancel the build.', 'Send the cancellation'])(
    '%j is ordinary text',
    (spoken) => {
      expect(parseVoiceCommand(spoken, en)).toEqual({ command: null, text: spoken });
    },
  );

  it('adds the commands of the spoken language to the English ones', () => {
    const ja = voiceCommandPhrases('ja');
    expect(parseVoiceCommand('ビルドを直して。送信。', ja)).toEqual({
      command: 'send',
      text: 'ビルドを直して。',
    });
    expect(parseVoiceCommand('ビルドを直して送信', ja)).toEqual({
      command: 'send',
      text: 'ビルドを直して',
    });
    expect(parseVoiceCommand('Send', ja).command).toBe('send');
    expect(parseVoiceCommand('Senden.', voiceCommandPhrases('de-AT')).command).toBe('send');
    expect(parseVoiceCommand('传送', voiceCommandPhrases('xx')).command).toBeNull();
  });
});

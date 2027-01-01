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

  // macOS returns no punctuation, so the sound has to tell where the last phrase starts.
  it.each([
    ['Check the failing build send', 'Check the failing build'],
    ['Check the failing build Send it', 'Check the failing build'],
    ['Check the failing build, send.', 'Check the failing build'],
    ['Is it done? Send it.', 'Is it done?'],
  ])('%j is the send command when a short pause came before the last phrase', (spoken, text) => {
    expect(parseVoiceCommand(spoken, '', en, true)).toEqual({ command: 'send', text });
  });

  it.each(['Tell him what to... send', 'Ask Bob to resend', 'Send it to Bob', 'Cancel the build'])(
    '%j stays ordinary text after a short pause',
    (spoken) => {
      expect(parseVoiceCommand(spoken, '', en, true)).toEqual({ command: null, text: spoken });
    },
  );

  it('cancel after a short pause drops what was said before it', () => {
    expect(parseVoiceCommand('Fix the build cancel', 'x', en, true)).toEqual({
      command: 'cancel',
      text: '',
    });
  });

  it('accepts cancel only as the whole utterance without a pause', () => {
    expect(parseVoiceCommand('Cancel.', 'Fix the build.', en).command).toBe('cancel');
  });

  it('adds the commands of the spoken language to the English ones', () => {
    const ja = voiceCommandPhrases('ja');
    expect(parseVoiceCommand('ビルドを直して。送信。', '', ja)).toMatchObject({
      command: 'send',
      text: 'ビルドを直して。',
    });
    expect(parseVoiceCommand('ビルドを送信', '', ja).command).toBeNull();
    expect(parseVoiceCommand('ビルドを直して送信', '', ja, true)).toEqual({
      command: 'send',
      text: 'ビルドを直して',
    });
    expect(parseVoiceCommand('Send', 'x', ja).command).toBe('send');
    expect(parseVoiceCommand('Senden.', 'x', voiceCommandPhrases('de-AT')).command).toBe('send');
    expect(parseVoiceCommand('传送', 'x', voiceCommandPhrases('xx')).command).toBeNull();
  });
});

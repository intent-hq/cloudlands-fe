/**
 * Spoken commands of the hands-free Assistant panel. A command counts when it
 * is the last thing said before a pause; it is never part of the text.
 */
export interface VoiceCommandPhrases {
  /** The first phrase of each list is the one the panel shows. */
  send: readonly string[];
  cancel: readonly string[];
}

/* i18n-ignore-start (words matched against a transcript, not UI copy) */
const ENGLISH: VoiceCommandPhrases = { send: ['send', 'send it'], cancel: ['cancel'] };
const LOCALIZED: Record<string, VoiceCommandPhrases> = {
  de: { send: ['senden', 'abschicken', 'absenden'], cancel: ['abbrechen'] },
  es: { send: ['enviar', 'envíalo'], cancel: ['cancelar'] },
  fr: { send: ['envoyer', 'envoie'], cancel: ['annuler'] },
  ja: { send: ['送信', '送信して'], cancel: ['キャンセル'] },
  ko: { send: ['보내기', '보내', '전송'], cancel: ['취소'] },
  'zh-cn': { send: ['发送'], cancel: ['取消'] },
  // Recognizers often answer Traditional Chinese speech in Simplified characters.
  'zh-tw': { send: ['傳送', '送出', '发送'], cancel: ['取消'] },
};
/* i18n-ignore-end */

function localizedPhrases(language: string): VoiceCommandPhrases | undefined {
  const tag = language.trim().toLowerCase();
  if (tag.startsWith('zh')) return LOCALIZED[/tw|hk|mo|hant/.test(tag) ? 'zh-tw' : 'zh-cn'];
  return LOCALIZED[tag.split(/[-_]/)[0]];
}

/** Commands for the spoken `language` (BCP-47). English always works too. */
export function voiceCommandPhrases(language: string): VoiceCommandPhrases {
  const local = localizedPhrases(language);
  if (!local) return ENGLISH;
  return {
    send: [...local.send, ...ENGLISH.send],
    cancel: [...local.cancel, ...ENGLISH.cancel],
  };
}

export interface ParsedVoiceCommand {
  command: 'send' | 'cancel' | null;
  /** What was said without the command. */
  text: string;
}

/** The text before a final command, or null when the text does not end with one. */
function beforeFinal(text: string, commands: readonly string[]): string | null {
  for (const phrase of commands) {
    // Chinese and Japanese are written without spaces between words.
    const unspaced = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(phrase);
    const wordStart = unspaced ? '' : '(?<![\\p{L}\\p{N}])';
    const match = new RegExp(`^(.*?)${wordStart}${phrase}[^\\p{L}\\p{N}]*$`, 'isu').exec(text);
    if (match) return match[1].replace(/[\s,，、]+$/u, '');
  }
  return null;
}

/** Read one utterance that a pause ended. */
export function parseVoiceCommand(
  spoken: string,
  phrases: VoiceCommandPhrases,
): ParsedVoiceCommand {
  const text = spoken.trim();
  if (beforeFinal(text, phrases.cancel) !== null) return { command: 'cancel', text: '' };
  const before = beforeFinal(text, phrases.send);
  return before === null ? { command: null, text } : { command: 'send', text: before };
}

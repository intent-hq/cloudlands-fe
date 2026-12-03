import { m } from '$shared/paraglide/messages.js';

/** The ⌘Enter line on the composer send button: "Steer" when it will steer. */
export function forceSendHintLabel(steers: boolean): string {
  return steers
    ? m.chat_queuedMessages_steer_label()
    : m.chat_queuedMessages_sendImmediately_label();
}

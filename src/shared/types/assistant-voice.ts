/** The voice panel on its way to the view of another machine. */
export interface MovedVoicePanel {
  text: string;
  /** The user chose the global Assistant instead of the open agent. */
  cleared: boolean;
  /** The microphone was on. */
  listen: boolean;
  /** Distance from the right and bottom window edges. */
  place: { right: number; bottom: number };
}

import { StringDecoder } from 'node:string_decoder';

/**
 * Splits a newline-delimited byte stream into lines, scanning each byte once.
 * Re-splitting the accumulated text on every packet is quadratic in the line
 * length: a 16 MiB file chunk in macOS's 8 KiB socket packets blocked the main
 * process for seconds (intent-hq/intent#12029).
 */
export class LineDecoder {
  private readonly decoder = new StringDecoder('utf8');
  private partial: string[] = [];

  /** Lines completed by `chunk`, without their newline. */
  push(chunk: Buffer | string): string[] {
    const text = typeof chunk === 'string' ? chunk : this.decoder.write(chunk);
    const pieces = text.split('\n');
    const rest = pieces.pop() ?? '';
    if (pieces.length > 0) {
      this.partial.push(pieces[0]);
      pieces[0] = this.partial.join('');
      this.partial = [];
    }
    if (rest) this.partial.push(rest);
    return pieces;
  }
}

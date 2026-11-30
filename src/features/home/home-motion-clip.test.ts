import { describe, expect, it } from 'vitest';
import { clipInset } from './home-motion-clip';

const list = { top: 128, right: 1168, bottom: 588, left: 244 };
const row = (top: number) => ({ top, right: 1168, bottom: top + 48, left: 244 });

describe('clipInset', () => {
  it('hides a row scrolled above the list, under the search bar', () => {
    expect(clipInset(row(60), list)).toBeNull();
  });

  it('hides a row below the list', () => {
    expect(clipInset(row(600), list)).toBeNull();
  });

  it('cuts a row that straddles the top edge of the list', () => {
    expect(clipInset(row(108), list)).toBe('inset(20px 0px 0px 0px)');
  });

  it('cuts a row that straddles the bottom edge of the list', () => {
    expect(clipInset(row(560), list)).toBe('inset(0px 0px 20px 0px)');
  });

  it('leaves a fully visible row whole', () => {
    expect(clipInset(row(300), list)).toBe('inset(0px 0px 0px 0px)');
  });
});

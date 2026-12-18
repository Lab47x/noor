// Small formatting helpers the client shows times with.
import { describe, expect, it } from 'vitest';
import { duration } from '../src/client/lib/format';

describe('duration', () => {
  it('shows seconds as m:ss, rounding to the nearest second without ever showing :60', () => {
    expect(duration(59.6)).toBe('1:00');
    expect(duration(61)).toBe('1:01');
    expect(duration(125.4)).toBe('2:05');
    expect(duration(null)).toBe('—');
    expect(duration(0)).toBe('—');
  });
});

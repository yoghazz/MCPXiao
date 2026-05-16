import { describe, it, expect } from 'vitest';

describe('Project Setup', () => {
  it('should have vitest configured correctly', () => {
    expect(true).toBe(true);
  });

  it('should support ES2022 features', () => {
    // Verify structuredClone (ES2022) is available
    const obj = { a: 1, b: { c: 2 } };
    const clone = structuredClone(obj);
    expect(clone).toEqual(obj);
    expect(clone).not.toBe(obj);
  });
});

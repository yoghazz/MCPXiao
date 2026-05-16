import { describe, it, expect, vi } from 'vitest';
import { RetryPolicy, RetryOptions } from '../../src/utils/retry-policy.js';

describe('RetryPolicy', () => {
  describe('getDelayForAttempt', () => {
    it('should compute exponential backoff delays', () => {
      const policy = new RetryPolicy({ maxAttempts: 3, baseDelayMs: 1000 });

      expect(policy.getDelayForAttempt(1)).toBe(1000);
      expect(policy.getDelayForAttempt(2)).toBe(2000);
      expect(policy.getDelayForAttempt(3)).toBe(4000);
    });

    it('should cap delay at maxDelayMs when configured', () => {
      const policy = new RetryPolicy({ maxAttempts: 5, baseDelayMs: 1000, maxDelayMs: 3000 });

      expect(policy.getDelayForAttempt(1)).toBe(1000);
      expect(policy.getDelayForAttempt(2)).toBe(2000);
      expect(policy.getDelayForAttempt(3)).toBe(3000); // capped
      expect(policy.getDelayForAttempt(4)).toBe(3000); // capped
    });

    it('should not cap delay when maxDelayMs is not set', () => {
      const policy = new RetryPolicy({ maxAttempts: 5, baseDelayMs: 1000 });

      expect(policy.getDelayForAttempt(4)).toBe(8000);
      expect(policy.getDelayForAttempt(5)).toBe(16000);
    });
  });

  describe('execute', () => {
    it('should return result on first successful attempt', async () => {
      vi.useFakeTimers();
      const policy = new RetryPolicy({ maxAttempts: 3, baseDelayMs: 1000 });
      const operation = vi.fn().mockResolvedValue('success');

      const result = await policy.execute(operation);

      expect(result).toBe('success');
      expect(operation).toHaveBeenCalledTimes(1);
      vi.useRealTimers();
    });

    it('should retry on failure and return result on subsequent success', async () => {
      vi.useFakeTimers();
      const policy = new RetryPolicy({ maxAttempts: 3, baseDelayMs: 100 });
      const operation = vi.fn()
        .mockRejectedValueOnce(new Error('fail 1'))
        .mockResolvedValue('success');

      const promise = policy.execute(operation);
      await vi.advanceTimersByTimeAsync(100);
      const result = await promise;

      expect(result).toBe('success');
      expect(operation).toHaveBeenCalledTimes(2);
      vi.useRealTimers();
    });

    it('should throw the last error after all attempts are exhausted', async () => {
      const policy = new RetryPolicy({ maxAttempts: 3, baseDelayMs: 1 });
      let callCount = 0;
      const operation = vi.fn(async () => {
        callCount++;
        throw new Error(`fail ${callCount}`);
      });

      await expect(policy.execute(operation)).rejects.toThrow('fail 3');
      expect(operation).toHaveBeenCalledTimes(3);
    });

    it('should use exponential backoff delays between retries', async () => {
      vi.useFakeTimers();
      const policy = new RetryPolicy({ maxAttempts: 4, baseDelayMs: 100 });
      const operation = vi.fn()
        .mockRejectedValueOnce(new Error('fail 1'))
        .mockRejectedValueOnce(new Error('fail 2'))
        .mockRejectedValueOnce(new Error('fail 3'))
        .mockResolvedValue('success');

      const promise = policy.execute(operation);

      // After first failure, wait 100ms (attempt 1 delay)
      expect(operation).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(100);
      expect(operation).toHaveBeenCalledTimes(2);

      // After second failure, wait 200ms (attempt 2 delay)
      await vi.advanceTimersByTimeAsync(200);
      expect(operation).toHaveBeenCalledTimes(3);

      // After third failure, wait 400ms (attempt 3 delay)
      await vi.advanceTimersByTimeAsync(400);
      expect(operation).toHaveBeenCalledTimes(4);

      const result = await promise;
      expect(result).toBe('success');
      vi.useRealTimers();
    });

    it('should work with maxAttempts of 1 (no retries)', async () => {
      const policy = new RetryPolicy({ maxAttempts: 1, baseDelayMs: 1000 });
      const operation = vi.fn().mockRejectedValue(new Error('immediate fail'));

      await expect(policy.execute(operation)).rejects.toThrow('immediate fail');
      expect(operation).toHaveBeenCalledTimes(1);
    });
  });
});

/**
 * Configuration options for the RetryPolicy.
 */
export interface RetryOptions {
  /** Maximum number of attempts (including the initial attempt). Default: 3 */
  maxAttempts: number;
  /** Base delay in milliseconds for exponential backoff. Default: 1000 */
  baseDelayMs: number;
  /** Optional maximum delay cap in milliseconds. */
  maxDelayMs?: number;
}

/**
 * Reusable retry logic with exponential backoff.
 *
 * Retries a failed async operation up to `maxAttempts` times with delays
 * computed as `baseDelayMs * 2^(attempt-1)`, optionally capped at `maxDelayMs`.
 */
export class RetryPolicy {
  private readonly options: RetryOptions;

  constructor(options: RetryOptions) {
    this.options = options;
  }

  /**
   * Compute the delay for a given attempt number.
   * @param attempt - The attempt number (1-based). Attempt 1 is the first retry.
   * @returns Delay in milliseconds, capped by `maxDelayMs` if configured.
   */
  getDelayForAttempt(attempt: number): number {
    const delay = this.options.baseDelayMs * Math.pow(2, attempt - 1);
    if (this.options.maxDelayMs !== undefined) {
      return Math.min(delay, this.options.maxDelayMs);
    }
    return delay;
  }

  /**
   * Execute an async operation with retry logic.
   * The operation is attempted up to `maxAttempts` times. If it fails on the
   * last attempt, the error from that attempt is thrown.
   * @param operation - An async function to execute.
   * @returns The result of the operation on success.
   */
  async execute<T>(operation: () => Promise<T>): Promise<T> {
    let lastError: unknown;

    for (let attempt = 1; attempt <= this.options.maxAttempts; attempt++) {
      try {
        return await operation();
      } catch (error: unknown) {
        lastError = error;

        if (attempt < this.options.maxAttempts) {
          const delay = this.getDelayForAttempt(attempt);
          await this.sleep(delay);
        }
      }
    }

    throw lastError;
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}

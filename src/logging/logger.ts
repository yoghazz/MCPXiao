import type { LoggingConfig } from '../types/index.js';

/**
 * Numeric priority for each log level. Higher value = more severe.
 */
const LOG_LEVEL_PRIORITY: Record<string, number> = {
  DEBUG: 0,
  INFO: 1,
  WARN: 2,
  ERROR: 3,
};

/**
 * Valid log level strings.
 */
const VALID_LEVELS = new Set(['DEBUG', 'INFO', 'WARN', 'ERROR']);

/**
 * A single structured log entry written to stdout.
 */
export interface LogEntry {
  level: string;
  timestamp: string;
  message: string;
  [key: string]: unknown;
}

/**
 * Structured JSON logger that outputs to stdout.
 *
 * Supports log level filtering: only messages at or above the configured
 * level are emitted. Defaults to INFO when no level is configured, and
 * falls back to INFO with a warning on invalid level values.
 */
export class Logger {
  private readonly level: string;
  private readonly levelPriority: number;

  constructor(config?: LoggingConfig) {
    const rawLevel = config?.level;

    if (!rawLevel) {
      // No level configured — default to INFO
      this.level = 'INFO';
      this.levelPriority = LOG_LEVEL_PRIORITY['INFO'];
    } else if (VALID_LEVELS.has(rawLevel)) {
      this.level = rawLevel;
      this.levelPriority = LOG_LEVEL_PRIORITY[rawLevel];
    } else {
      // Invalid level — fall back to INFO and emit a warning
      this.level = 'INFO';
      this.levelPriority = LOG_LEVEL_PRIORITY['INFO'];
      const entry: LogEntry = {
        level: 'WARN',
        timestamp: new Date().toISOString(),
        message: `Invalid log level "${rawLevel}" configured, falling back to INFO`,
      };
      this.writeEntry(entry);
    }
  }

  /**
   * Log a message at DEBUG level.
   */
  debug(message: string, context?: Record<string, unknown>): void {
    this.log('DEBUG', message, context);
  }

  /**
   * Log a message at INFO level.
   */
  info(message: string, context?: Record<string, unknown>): void {
    this.log('INFO', message, context);
  }

  /**
   * Log a message at WARN level.
   */
  warn(message: string, context?: Record<string, unknown>): void {
    this.log('WARN', message, context);
  }

  /**
   * Log a message at ERROR level.
   */
  error(message: string, context?: Record<string, unknown>): void {
    this.log('ERROR', message, context);
  }

  /**
   * Truncate a payload string if it exceeds maxLength.
   * Appends a truncation indicator when truncated.
   */
  truncatePayload(payload: string, maxLength: number): string {
    if (payload.length <= maxLength) {
      return payload;
    }
    return payload.slice(0, maxLength) + '...[truncated]';
  }

  /**
   * Get the configured log level.
   */
  getLevel(): string {
    return this.level;
  }

  private log(level: string, message: string, context?: Record<string, unknown>): void {
    const priority = LOG_LEVEL_PRIORITY[level];
    if (priority === undefined || priority < this.levelPriority) {
      return;
    }

    const entry: LogEntry = {
      level,
      timestamp: new Date().toISOString(),
      message,
      ...context,
    };

    this.writeEntry(entry);
  }

  private writeEntry(entry: LogEntry): void {
    process.stdout.write(JSON.stringify(entry) + '\n');
  }
}

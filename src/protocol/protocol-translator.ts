import type { JsonRpcMessage, JsonRpcNotification, XiaozhiMessage } from '../types/index.js';
import type { Logger } from '../logging/logger.js';

/**
 * Maximum allowed message size in bytes (1 MB).
 */
const MAX_MESSAGE_SIZE = 1 * 1024 * 1024;

/**
 * Maximum characters of invalid JSON to log at DEBUG level.
 */
const MAX_INVALID_LOG_CHARS = 1024;

/**
 * JSON-RPC parse error code.
 */
const JSON_RPC_PARSE_ERROR = -32700;

/**
 * Error thrown when protocol translation fails, carrying a JSON-RPC error code.
 */
export class ProtocolError extends Error {
  public readonly code: number;

  constructor(message: string, code: number) {
    super(message);
    this.name = 'ProtocolError';
    this.code = code;
  }
}

/**
 * Handles bidirectional translation between standard JSON-RPC 2.0 messages
 * and the Xiaozhi envelope format.
 *
 * The Xiaozhi envelope wraps JSON-RPC payloads with session metadata:
 * { session_id, type: "mcp", payload: <JsonRpcMessage> }
 */
export class ProtocolTranslator {
  private readonly logger: Logger;

  constructor(logger: Logger) {
    this.logger = logger;
  }

  /**
   * Wraps a JSON-RPC message in a Xiaozhi envelope and serializes to JSON string.
   *
   * @param sessionId - The active session identifier
   * @param payload - A valid JSON-RPC 2.0 message
   * @returns Serialized Xiaozhi envelope JSON string
   */
  wrapInEnvelope(sessionId: string, payload: JsonRpcMessage): string {
    const envelope: XiaozhiMessage = {
      session_id: sessionId,
      type: 'mcp',
      payload,
    };
    return JSON.stringify(envelope);
  }

  /**
   * Parses a raw JSON string as a Xiaozhi envelope, validates required fields
   * and JSON-RPC 2.0 structure.
   *
   * @param raw - Raw JSON string received from transport
   * @returns Parsed and validated XiaozhiMessage
   * @throws ProtocolError with code -32700 on invalid input
   */
  extractFromEnvelope(raw: string): XiaozhiMessage {
    // Check message size (use byte length for accurate size check)
    const byteLength = Buffer.byteLength(raw, 'utf8');
    if (byteLength > MAX_MESSAGE_SIZE) {
      this.logger.warn('Message size exceeded maximum allowed limit', {
        size: byteLength,
        maxSize: MAX_MESSAGE_SIZE,
      });
      throw new ProtocolError(
        `Message size ${byteLength} bytes exceeds maximum allowed limit of ${MAX_MESSAGE_SIZE} bytes`,
        JSON_RPC_PARSE_ERROR,
      );
    }

    // Parse JSON
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      const snippet = raw.slice(0, MAX_INVALID_LOG_CHARS);
      this.logger.debug('Received invalid JSON message', { raw: snippet });
      throw new ProtocolError('Parse error: invalid JSON', JSON_RPC_PARSE_ERROR);
    }

    // Validate envelope is an object
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      this.logger.debug('Received non-object JSON message', {
        raw: raw.slice(0, MAX_INVALID_LOG_CHARS),
      });
      throw new ProtocolError('Parse error: message is not a JSON object', JSON_RPC_PARSE_ERROR);
    }

    const obj = parsed as Record<string, unknown>;

    // Validate required envelope fields
    const missingFields: string[] = [];
    if (!('session_id' in obj) || typeof obj['session_id'] !== 'string') {
      missingFields.push('session_id');
    }
    if (!('type' in obj) || obj['type'] !== 'mcp') {
      missingFields.push('type');
    }
    if (!('payload' in obj) || typeof obj['payload'] !== 'object' || obj['payload'] === null) {
      missingFields.push('payload');
    }

    if (missingFields.length > 0) {
      this.logger.error('Message missing required fields', { missingFields });
      throw new ProtocolError(
        `Parse error: missing or invalid required fields: ${missingFields.join(', ')}`,
        JSON_RPC_PARSE_ERROR,
      );
    }

    // Validate JSON-RPC 2.0 structure in payload
    const payload = obj['payload'] as Record<string, unknown>;
    if (payload['jsonrpc'] !== '2.0') {
      this.logger.debug('Invalid JSON-RPC payload: missing or wrong jsonrpc field', {
        raw: raw.slice(0, MAX_INVALID_LOG_CHARS),
      });
      throw new ProtocolError(
        'Parse error: invalid JSON-RPC payload (missing or invalid jsonrpc: "2.0")',
        JSON_RPC_PARSE_ERROR,
      );
    }

    return {
      session_id: obj['session_id'] as string,
      type: 'mcp',
      payload: payload as unknown as JsonRpcMessage,
    };
  }

  /**
   * Determines whether a JSON-RPC message is a notification.
   * A notification is a message that has no `id` field.
   *
   * @param message - A JSON-RPC 2.0 message
   * @returns true if the message is a notification (no `id` field)
   */
  isNotification(message: JsonRpcMessage): message is JsonRpcNotification {
    return !('id' in message);
  }
}

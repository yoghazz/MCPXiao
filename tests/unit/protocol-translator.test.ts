import { describe, it, expect, beforeEach } from 'vitest';
import { ProtocolTranslator, ProtocolError } from '../../src/protocol/protocol-translator.js';
import { Logger } from '../../src/logging/logger.js';
import type { JsonRpcRequest, JsonRpcResponse, JsonRpcNotification } from '../../src/types/index.js';

describe('ProtocolTranslator', () => {
  let translator: ProtocolTranslator;
  let logger: Logger;

  beforeEach(() => {
    logger = new Logger({ level: 'DEBUG' });
    translator = new ProtocolTranslator(logger);
  });

  describe('wrapInEnvelope', () => {
    it('should wrap a JSON-RPC request in a Xiaozhi envelope', () => {
      const payload: JsonRpcRequest = {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/list',
        params: {},
      };

      const result = translator.wrapInEnvelope('session-123', payload);
      const parsed = JSON.parse(result);

      expect(parsed.session_id).toBe('session-123');
      expect(parsed.type).toBe('mcp');
      expect(parsed.payload).toEqual(payload);
    });

    it('should wrap a JSON-RPC response in a Xiaozhi envelope', () => {
      const payload: JsonRpcResponse = {
        jsonrpc: '2.0',
        id: 42,
        result: { tools: [] },
      };

      const result = translator.wrapInEnvelope('abc-def', payload);
      const parsed = JSON.parse(result);

      expect(parsed.session_id).toBe('abc-def');
      expect(parsed.type).toBe('mcp');
      expect(parsed.payload).toEqual(payload);
    });

    it('should wrap a JSON-RPC notification in a Xiaozhi envelope', () => {
      const payload: JsonRpcNotification = {
        jsonrpc: '2.0',
        method: 'notifications/tools/list_changed',
      };

      const result = translator.wrapInEnvelope('sess-1', payload);
      const parsed = JSON.parse(result);

      expect(parsed.session_id).toBe('sess-1');
      expect(parsed.type).toBe('mcp');
      expect(parsed.payload).toEqual(payload);
    });
  });

  describe('extractFromEnvelope', () => {
    it('should extract a valid Xiaozhi envelope with a request payload', () => {
      const raw = JSON.stringify({
        session_id: 'test-session',
        type: 'mcp',
        payload: { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} },
      });

      const result = translator.extractFromEnvelope(raw);

      expect(result.session_id).toBe('test-session');
      expect(result.type).toBe('mcp');
      expect(result.payload).toEqual({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });
    });

    it('should extract a valid Xiaozhi envelope with a response payload', () => {
      const raw = JSON.stringify({
        session_id: 'sess-2',
        type: 'mcp',
        payload: { jsonrpc: '2.0', id: 5, result: { status: 'ok' } },
      });

      const result = translator.extractFromEnvelope(raw);

      expect(result.session_id).toBe('sess-2');
      expect(result.payload).toEqual({ jsonrpc: '2.0', id: 5, result: { status: 'ok' } });
    });

    it('should throw ProtocolError for invalid JSON', () => {
      expect(() => translator.extractFromEnvelope('not json {')).toThrow(ProtocolError);
      try {
        translator.extractFromEnvelope('not json {');
      } catch (e) {
        expect((e as ProtocolError).code).toBe(-32700);
      }
    });

    it('should throw ProtocolError for missing session_id', () => {
      const raw = JSON.stringify({
        type: 'mcp',
        payload: { jsonrpc: '2.0', id: 1, method: 'test' },
      });

      expect(() => translator.extractFromEnvelope(raw)).toThrow(ProtocolError);
      try {
        translator.extractFromEnvelope(raw);
      } catch (e) {
        expect((e as ProtocolError).code).toBe(-32700);
        expect((e as ProtocolError).message).toContain('session_id');
      }
    });

    it('should throw ProtocolError for missing type field', () => {
      const raw = JSON.stringify({
        session_id: 'test',
        payload: { jsonrpc: '2.0', id: 1, method: 'test' },
      });

      expect(() => translator.extractFromEnvelope(raw)).toThrow(ProtocolError);
    });

    it('should throw ProtocolError for wrong type value', () => {
      const raw = JSON.stringify({
        session_id: 'test',
        type: 'other',
        payload: { jsonrpc: '2.0', id: 1, method: 'test' },
      });

      expect(() => translator.extractFromEnvelope(raw)).toThrow(ProtocolError);
    });

    it('should throw ProtocolError for missing payload', () => {
      const raw = JSON.stringify({
        session_id: 'test',
        type: 'mcp',
      });

      expect(() => translator.extractFromEnvelope(raw)).toThrow(ProtocolError);
      try {
        translator.extractFromEnvelope(raw);
      } catch (e) {
        expect((e as ProtocolError).code).toBe(-32700);
        expect((e as ProtocolError).message).toContain('payload');
      }
    });

    it('should throw ProtocolError for invalid jsonrpc version in payload', () => {
      const raw = JSON.stringify({
        session_id: 'test',
        type: 'mcp',
        payload: { jsonrpc: '1.0', id: 1, method: 'test' },
      });

      expect(() => translator.extractFromEnvelope(raw)).toThrow(ProtocolError);
      try {
        translator.extractFromEnvelope(raw);
      } catch (e) {
        expect((e as ProtocolError).code).toBe(-32700);
        expect((e as ProtocolError).message).toContain('jsonrpc');
      }
    });

    it('should throw ProtocolError for missing jsonrpc field in payload', () => {
      const raw = JSON.stringify({
        session_id: 'test',
        type: 'mcp',
        payload: { id: 1, method: 'test' },
      });

      expect(() => translator.extractFromEnvelope(raw)).toThrow(ProtocolError);
      try {
        translator.extractFromEnvelope(raw);
      } catch (e) {
        expect((e as ProtocolError).code).toBe(-32700);
      }
    });

    it('should throw ProtocolError for messages exceeding 1MB', () => {
      // Create a message that exceeds 1MB
      const largePayload = 'x'.repeat(1024 * 1024 + 1);
      const raw = JSON.stringify({
        session_id: 'test',
        type: 'mcp',
        payload: { jsonrpc: '2.0', id: 1, method: 'test', params: { data: largePayload } },
      });

      expect(() => translator.extractFromEnvelope(raw)).toThrow(ProtocolError);
      try {
        translator.extractFromEnvelope(raw);
      } catch (e) {
        expect((e as ProtocolError).code).toBe(-32700);
        expect((e as ProtocolError).message).toContain('exceeds maximum');
      }
    });

    it('should handle messages just under 1MB', () => {
      // Create a message that is just under 1MB (accounting for envelope overhead)
      const payload: JsonRpcRequest = {
        jsonrpc: '2.0',
        id: 1,
        method: 'test',
        params: { data: 'a'.repeat(900000) },
      };
      const raw = JSON.stringify({
        session_id: 'test-session',
        type: 'mcp',
        payload,
      });

      // Should not throw as long as it's under 1MB
      if (Buffer.byteLength(raw, 'utf8') <= 1024 * 1024) {
        const result = translator.extractFromEnvelope(raw);
        expect(result.session_id).toBe('test-session');
      }
    });

    it('should handle UTF-8 multi-byte characters correctly', () => {
      const raw = JSON.stringify({
        session_id: 'test-session',
        type: 'mcp',
        payload: { jsonrpc: '2.0', id: 1, method: 'test', params: { name: '你好世界🌍' } },
      });

      const result = translator.extractFromEnvelope(raw);
      expect((result.payload as JsonRpcRequest).params?.name).toBe('你好世界🌍');
    });

    it('should throw ProtocolError for non-object JSON (array)', () => {
      expect(() => translator.extractFromEnvelope('[1, 2, 3]')).toThrow(ProtocolError);
    });

    it('should throw ProtocolError for non-object JSON (string)', () => {
      expect(() => translator.extractFromEnvelope('"hello"')).toThrow(ProtocolError);
    });
  });

  describe('isNotification', () => {
    it('should return true for a notification (no id field)', () => {
      const notification: JsonRpcNotification = {
        jsonrpc: '2.0',
        method: 'notifications/tools/list_changed',
      };

      expect(translator.isNotification(notification)).toBe(true);
    });

    it('should return false for a request (has id field)', () => {
      const request: JsonRpcRequest = {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/list',
      };

      expect(translator.isNotification(request)).toBe(false);
    });

    it('should return false for a response (has id field)', () => {
      const response: JsonRpcResponse = {
        jsonrpc: '2.0',
        id: 42,
        result: {},
      };

      expect(translator.isNotification(response)).toBe(false);
    });

    it('should return false for a message with id: 0', () => {
      const message = {
        jsonrpc: '2.0' as const,
        id: 0,
        method: 'test',
      };

      expect(translator.isNotification(message)).toBe(false);
    });
  });
});

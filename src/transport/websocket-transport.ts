import { EventEmitter } from 'node:events';
import WebSocket from 'ws';
import type { ITransport, TransportEvents } from '../types/index.js';

/**
 * WebSocket transport implementation for connecting to Xiaozhi devices.
 * Emits `connected`, `disconnected`, `message`, and `error` events.
 */
export class WebSocketTransport extends EventEmitter implements ITransport {
  private ws: WebSocket | null = null;
  private readonly endpoint: string;
  private readonly connectionTimeout: number;
  private connected = false;

  constructor(endpoint: string, options: { connectionTimeout: number }) {
    super();
    this.endpoint = endpoint;
    this.connectionTimeout = options.connectionTimeout;
  }

  /**
   * Establish a WebSocket connection to the configured endpoint.
   * Resolves when the connection is open, rejects on timeout or error.
   */
  async connect(): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      let timeoutHandle: NodeJS.Timeout | undefined;

      const cleanup = () => {
        if (timeoutHandle) {
          clearTimeout(timeoutHandle);
          timeoutHandle = undefined;
        }
      };

      timeoutHandle = setTimeout(() => {
        cleanup();
        if (this.ws) {
          this.ws.removeAllListeners();
          this.ws.terminate();
          this.ws = null;
        }
        reject(new Error(`Connection timeout after ${this.connectionTimeout}ms`));
      }, this.connectionTimeout);

      this.ws = new WebSocket(this.endpoint);

      this.ws.on('open', () => {
        cleanup();
        this.connected = true;
        this.emit('connected');
        resolve();
      });

      this.ws.on('message', (data: WebSocket.RawData) => {
        const message = data.toString('utf-8');
        this.emit('message', message);
      });

      this.ws.on('close', (_code: number, reason: Buffer) => {
        const wasConnected = this.connected;
        this.connected = false;
        this.ws = null;
        if (wasConnected) {
          this.emit('disconnected', reason.toString('utf-8') || 'Connection closed');
        }
      });

      this.ws.on('error', (err: Error) => {
        cleanup();
        this.emit('error', err);
        if (!this.connected) {
          reject(err);
        }
      });
    });
  }

  /**
   * Gracefully close the WebSocket connection.
   */
  async disconnect(): Promise<void> {
    if (!this.ws) {
      return;
    }

    return new Promise<void>((resolve) => {
      const ws = this.ws!;
      this.ws = null;
      this.connected = false;

      ws.once('close', () => {
        resolve();
      });

      ws.close(1000, 'Client disconnect');

      // If close doesn't complete within 5 seconds, force terminate
      setTimeout(() => {
        ws.terminate();
        resolve();
      }, 5000);
    });
  }

  /**
   * Send a string message over the WebSocket connection.
   * Rejects if the transport is not connected.
   */
  async send(data: string): Promise<void> {
    if (!this.ws || !this.connected) {
      throw new Error('WebSocket is not connected');
    }

    return new Promise<void>((resolve, reject) => {
      this.ws!.send(data, (err) => {
        if (err) {
          reject(err);
        } else {
          resolve();
        }
      });
    });
  }

  /**
   * Returns whether the transport is currently connected.
   */
  isConnected(): boolean {
    return this.connected;
  }

  // Type-safe event emitter overrides
  override on<K extends keyof TransportEvents>(event: K, listener: TransportEvents[K]): this {
    return super.on(event, listener);
  }

  override off<K extends keyof TransportEvents>(event: K, listener: TransportEvents[K]): this {
    return super.off(event, listener);
  }

  override emit<K extends keyof TransportEvents>(event: K, ...args: Parameters<TransportEvents[K]>): boolean {
    return super.emit(event, ...args);
  }
}

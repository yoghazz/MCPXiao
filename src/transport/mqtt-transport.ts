import { EventEmitter } from 'events';
import mqtt, { MqttClient, IClientOptions } from 'mqtt';
import { ITransport, TransportEvents } from '../types/index.js';

/**
 * MQTT transport implementation for connecting to Xiaozhi devices via MQTT broker.
 * Subscribes to a configured topic on connect and publishes to the same topic on send.
 * Emits the same events as WebSocketTransport for a consistent interface.
 */
export class MqttTransport extends EventEmitter implements ITransport {
  private client: MqttClient | null = null;
  private connected = false;
  private readonly endpoint: string;
  private readonly topic: string;
  private readonly connectionTimeout: number;

  constructor(endpoint: string, topic: string, options: { connectionTimeout: number }) {
    super();
    this.endpoint = endpoint;
    this.topic = topic;
    this.connectionTimeout = options.connectionTimeout;
  }

  /**
   * Connect to the MQTT broker and subscribe to the configured topic.
   * Resolves when the connection is established and subscription is confirmed.
   * Rejects if the connection times out or fails.
   */
  async connect(): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => {
        if (this.client) {
          this.client.end(true);
          this.client = null;
        }
        reject(new Error(`MQTT connection timeout after ${this.connectionTimeout}ms`));
      }, this.connectionTimeout);

      const clientOptions: IClientOptions = {
        connectTimeout: this.connectionTimeout,
      };

      this.client = mqtt.connect(this.endpoint, clientOptions);

      this.client.on('connect', () => {
        this.client!.subscribe(this.topic, (err) => {
          clearTimeout(timeout);
          if (err) {
            this.connected = false;
            reject(new Error(`MQTT subscription failed: ${err.message}`));
            return;
          }
          this.connected = true;
          this.emit('connected');
          resolve();
        });
      });

      this.client.on('message', (_topic: string, payload: Buffer) => {
        const data = payload.toString('utf-8');
        this.emit('message', data);
      });

      this.client.on('error', (err: Error) => {
        clearTimeout(timeout);
        this.emit('error', err);
        if (!this.connected) {
          reject(err);
        }
      });

      this.client.on('close', () => {
        if (this.connected) {
          this.connected = false;
          this.emit('disconnected', 'MQTT connection closed');
        }
      });

      this.client.on('offline', () => {
        if (this.connected) {
          this.connected = false;
          this.emit('disconnected', 'MQTT client offline');
        }
      });
    });
  }

  /**
   * Disconnect from the MQTT broker gracefully.
   */
  async disconnect(): Promise<void> {
    return new Promise<void>((resolve) => {
      if (!this.client) {
        this.connected = false;
        resolve();
        return;
      }

      this.connected = false;
      this.client.end(false, {}, () => {
        this.client = null;
        resolve();
      });
    });
  }

  /**
   * Publish a message to the configured MQTT topic.
   * Rejects if the client is not connected.
   */
  async send(data: string): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      if (!this.client || !this.connected) {
        reject(new Error('MQTT client is not connected'));
        return;
      }

      this.client.publish(this.topic, data, { qos: 1 }, (err) => {
        if (err) {
          reject(new Error(`MQTT publish failed: ${err.message}`));
          return;
        }
        resolve();
      });
    });
  }

  /**
   * Returns whether the MQTT client is currently connected.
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

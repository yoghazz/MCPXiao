import { v4 as uuidv4 } from 'uuid';
import type {
  DeviceConfig,
  ITransport,
  JsonRpcRequest,
  JsonRpcResponse,
  JsonRpcNotification,
  PendingRequest,
  QueuedRequest,
  ToolDefinition,
} from '../types/index.js';
import { SessionState, RegistryState } from '../types/index.js';
import { ToolRegistry } from './tool-registry.js';
import { ProtocolTranslator } from '../protocol/protocol-translator.js';
import { RetryPolicy } from '../utils/retry-policy.js';
import { Logger } from '../logging/logger.js';
import { WebSocketTransport } from '../transport/websocket-transport.js';
import { MqttTransport } from '../transport/mqtt-transport.js';

/**
 * Maximum number of concurrent pending requests.
 */
const MAX_PENDING_REQUESTS = 100;

/**
 * Maximum number of queued requests during reconnection.
 */
const MAX_QUEUED_REQUESTS = 50;

/**
 * Default request timeout in milliseconds.
 */
const REQUEST_TIMEOUT_MS = 30_000;

/**
 * Default Hello message timeout in milliseconds.
 */
const DEFAULT_HELLO_TIMEOUT_MS = 15_000;

/**
 * Reconnection window in milliseconds.
 */
const RECONNECT_WINDOW_MS = 30_000;

/**
 * Maximum number of paginated tool discovery pages.
 */
const MAX_TOOL_DISCOVERY_PAGES = 50;

/**
 * Timeout for individual tools/list requests in milliseconds.
 */
const TOOL_DISCOVERY_TIMEOUT_MS = 10_000;

/**
 * Xiaozhi Hello message structure (raw JSON, not in MCP envelope).
 */
interface HelloMessage {
  type: 'hello';
  version: number;
  features: { mcp?: boolean; [key: string]: unknown };
  [key: string]: unknown;
}

/**
 * Manages a single device session including connection lifecycle,
 * state machine transitions, request/response correlation, reconnection,
 * and request queuing.
 */
export class SessionManager {
  private readonly sessionId: string;
  private readonly deviceConfig: DeviceConfig;
  private readonly toolRegistry: ToolRegistry;
  private readonly protocolTranslator: ProtocolTranslator;
  private readonly logger: Logger;

  private state: SessionState = SessionState.DISCONNECTED;
  private transport: ITransport | null = null;
  private pendingRequests: Map<string | number, PendingRequest> = new Map();
  private requestQueue: QueuedRequest[] = [];
  private nextRequestId = 1;
  private reconnectAbortController: AbortController | null = null;

  constructor(deviceConfig: DeviceConfig, logger?: Logger) {
    this.sessionId = uuidv4();
    this.deviceConfig = deviceConfig;
    this.toolRegistry = new ToolRegistry();
    this.logger = logger ?? new Logger({ level: 'INFO' });
    this.protocolTranslator = new ProtocolTranslator(this.logger);
  }

  /**
   * Returns the current session state.
   */
  getState(): SessionState {
    return this.state;
  }

  /**
   * Returns the session ID (UUID v4).
   */
  getSessionId(): string {
    return this.sessionId;
  }

  /**
   * Returns the tool registry for this session.
   */
  getToolRegistry(): ToolRegistry {
    return this.toolRegistry;
  }

  /**
   * Initialize the session: connect transport, wait for Hello, send MCP initialize.
   * Transitions through CONNECTING → HELLO_WAIT → INITIALIZING → ACTIVE.
   */
  async initialize(): Promise<void> {
    this.setState(SessionState.CONNECTING);

    try {
      this.transport = this.createTransport();
      this.setupTransportListeners();
      await this.transport.connect();
    } catch (error) {
      this.setState(SessionState.DISCONNECTED);
      this.logger.error('Failed to connect transport', {
        sessionId: this.sessionId,
        deviceId: this.deviceConfig.id,
        error: (error as Error).message,
      });
      throw error;
    }

    this.setState(SessionState.HELLO_WAIT);

    // Wait for Hello message with features.mcp=true
    const helloTimeout = this.deviceConfig.helloTimeout ?? DEFAULT_HELLO_TIMEOUT_MS;
    try {
      await this.waitForHello(helloTimeout);
    } catch (error) {
      await this.disconnectTransport();
      this.setState(SessionState.DISCONNECTED);
      throw error;
    }

    this.setState(SessionState.INITIALIZING);

    // Send MCP initialize request
    try {
      await this.sendInitializeRequest();
    } catch (error) {
      await this.disconnectTransport();
      this.setState(SessionState.DISCONNECTED);
      this.logger.error('MCP initialization failed', {
        sessionId: this.sessionId,
        deviceId: this.deviceConfig.id,
        error: (error as Error).message,
      });
      throw error;
    }

    this.setState(SessionState.ACTIVE);
    this.logger.info('Session active', {
      sessionId: this.sessionId,
      deviceId: this.deviceConfig.id,
    });

    // Discover tools after session becomes active
    await this.discoverTools();
  }

  /**
   * Send a JSON-RPC request to the device.
   * Assigns a Xiaozhi request ID, tracks in pendingRequests, sets 30s timeout.
   * During RECONNECTING state, queues the request for replay.
   */
  async sendRequest(request: JsonRpcRequest): Promise<JsonRpcResponse> {
    if (this.state === SessionState.RECONNECTING) {
      return this.enqueueRequest(request);
    }

    if (this.state !== SessionState.ACTIVE && this.state !== SessionState.INITIALIZING) {
      throw new Error('Device unavailable');
    }

    if (this.pendingRequests.size >= MAX_PENDING_REQUESTS) {
      throw new Error('Too many concurrent pending requests');
    }

    const xiaozhiId = this.nextRequestId++;
    const xiaozhiRequest: JsonRpcRequest = {
      jsonrpc: '2.0',
      id: xiaozhiId,
      method: request.method,
      ...(request.params !== undefined ? { params: request.params } : {}),
    };

    const envelope = this.protocolTranslator.wrapInEnvelope(this.sessionId, xiaozhiRequest);

    return new Promise<JsonRpcResponse>((resolve, reject) => {
      const timeoutHandle = setTimeout(() => {
        this.pendingRequests.delete(xiaozhiId);
        reject(new Error('Request timeout: no response from device within 30s'));
      }, REQUEST_TIMEOUT_MS);

      const pendingRequest: PendingRequest = {
        id: xiaozhiId,
        openClawRequestId: request.id,
        sentAt: Date.now(),
        timeoutHandle,
        resolve: (response: JsonRpcResponse) => {
          clearTimeout(timeoutHandle);
          this.pendingRequests.delete(xiaozhiId);
          // Map the response ID back to the OpenClaw request ID
          resolve({
            ...response,
            id: request.id,
          });
        },
        reject: (error: Error) => {
          clearTimeout(timeoutHandle);
          this.pendingRequests.delete(xiaozhiId);
          reject(error);
        },
      };

      this.pendingRequests.set(xiaozhiId, pendingRequest);

      this.transport!.send(envelope).catch((err) => {
        clearTimeout(timeoutHandle);
        this.pendingRequests.delete(xiaozhiId);
        reject(err);
      });
    });
  }

  /**
   * Gracefully shut down the session.
   */
  async shutdown(): Promise<void> {
    // Abort any ongoing reconnection
    if (this.reconnectAbortController) {
      this.reconnectAbortController.abort();
      this.reconnectAbortController = null;
    }

    // Reject all pending requests
    this.rejectAllPendingRequests('Session shutting down');

    // Reject all queued requests
    this.rejectAllQueuedRequests('Session shutting down');

    // Disconnect transport
    await this.disconnectTransport();
    this.setState(SessionState.DISCONNECTED);

    this.logger.info('Session shut down', {
      sessionId: this.sessionId,
      deviceId: this.deviceConfig.id,
    });
  }

  // =========================================================================
  // Tool Discovery
  // =========================================================================

  /**
   * Discover tools from the device by sending paginated `tools/list` requests.
   * Sets registry state to REFRESHING during discovery.
   * On failure (after retries), sets registry state to UNAVAILABLE but retains previous tools.
   */
  async discoverTools(): Promise<void> {
    this.toolRegistry.setState(RegistryState.REFRESHING);

    const retryPolicy = new RetryPolicy({
      maxAttempts: 3,
      baseDelayMs: 1000,
    });

    try {
      const allTools = await retryPolicy.execute(async () => {
        return this.fetchAllToolPages();
      });

      this.toolRegistry.setTools(allTools);
      this.logger.info('Tool discovery complete', {
        sessionId: this.sessionId,
        deviceId: this.deviceConfig.id,
        toolCount: allTools.length,
      });
    } catch (error) {
      // On failure, retain previous tools but mark registry as unavailable
      this.toolRegistry.setState(RegistryState.UNAVAILABLE);
      this.logger.error('Tool discovery failed', {
        sessionId: this.sessionId,
        deviceId: this.deviceConfig.id,
        error: (error as Error).message,
      });
    }
  }

  /**
   * Fetches all tool pages using cursor-based pagination.
   * Stops when no `nextCursor` is returned or after MAX_TOOL_DISCOVERY_PAGES pages.
   */
  private async fetchAllToolPages(): Promise<ToolDefinition[]> {
    const allTools: ToolDefinition[] = [];
    let cursor: string | undefined = undefined;
    let pageCount = 0;

    do {
      const params: Record<string, unknown> = {};

      if (cursor) {
        params.cursor = cursor;
      }

      if (this.deviceConfig.withUserTools !== undefined) {
        params.withUserTools = this.deviceConfig.withUserTools;
      }

      const request: JsonRpcRequest = {
        jsonrpc: '2.0',
        id: this.nextRequestId++,
        method: 'tools/list',
        ...(Object.keys(params).length > 0 ? { params } : {}),
      };

      const response = await this.sendToolsListRequest(request);

      if (response.error) {
        throw new Error(`tools/list failed: ${response.error.message}`);
      }

      const result = response.result as { tools?: ToolDefinition[]; nextCursor?: string } | undefined;
      if (result?.tools) {
        allTools.push(...result.tools);
      }

      cursor = result?.nextCursor;
      pageCount++;
    } while (cursor && pageCount < MAX_TOOL_DISCOVERY_PAGES);

    return allTools;
  }

  /**
   * Sends a tools/list request with a dedicated timeout (shorter than normal requests).
   */
  private async sendToolsListRequest(request: JsonRpcRequest): Promise<JsonRpcResponse> {
    if (this.state !== SessionState.ACTIVE && this.state !== SessionState.INITIALIZING) {
      throw new Error('Device unavailable');
    }

    if (!this.transport) {
      throw new Error('No transport available');
    }

    const envelope = this.protocolTranslator.wrapInEnvelope(this.sessionId, request);

    return new Promise<JsonRpcResponse>((resolve, reject) => {
      const timeoutHandle = setTimeout(() => {
        this.pendingRequests.delete(request.id);
        reject(new Error('tools/list request timeout'));
      }, TOOL_DISCOVERY_TIMEOUT_MS);

      const pendingRequest: PendingRequest = {
        id: request.id,
        openClawRequestId: request.id,
        sentAt: Date.now(),
        timeoutHandle,
        resolve: (response: JsonRpcResponse) => {
          clearTimeout(timeoutHandle);
          this.pendingRequests.delete(request.id);
          resolve(response);
        },
        reject: (error: Error) => {
          clearTimeout(timeoutHandle);
          this.pendingRequests.delete(request.id);
          reject(error);
        },
      };

      this.pendingRequests.set(request.id, pendingRequest);

      this.transport!.send(envelope).catch((err) => {
        clearTimeout(timeoutHandle);
        this.pendingRequests.delete(request.id);
        reject(err);
      });
    });
  }

  // =========================================================================
  // Private methods
  // =========================================================================

  private setState(newState: SessionState): void {
    const oldState = this.state;
    this.state = newState;
    this.logger.debug('Session state transition', {
      sessionId: this.sessionId,
      deviceId: this.deviceConfig.id,
      from: oldState,
      to: newState,
    });
  }

  private createTransport(): ITransport {
    const timeout = this.deviceConfig.connectionTimeout ?? 10_000;

    if (this.deviceConfig.transport === 'mqtt') {
      if (!this.deviceConfig.mqttTopic) {
        throw new Error('MQTT topic is required for MQTT transport');
      }
      return new MqttTransport(this.deviceConfig.endpoint, this.deviceConfig.mqttTopic, {
        connectionTimeout: timeout,
      });
    }

    return new WebSocketTransport(this.deviceConfig.endpoint, {
      connectionTimeout: timeout,
    });
  }

  private setupTransportListeners(): void {
    if (!this.transport) return;

    this.transport.on('message', (data: string) => {
      this.handleMessage(data);
    });

    this.transport.on('disconnected', (reason: string) => {
      this.handleDisconnection(reason);
    });

    this.transport.on('error', (error: Error) => {
      this.logger.error('Transport error', {
        sessionId: this.sessionId,
        deviceId: this.deviceConfig.id,
        error: error.message,
      });
    });
  }

  private handleMessage(data: string): void {
    // Try to parse as a raw Hello message first (not in envelope format)
    try {
      const parsed = JSON.parse(data);
      if (parsed && parsed.type === 'hello') {
        // Hello messages are handled by the waitForHello promise
        // Emit on the transport so the waiting listener can pick it up
        this.transport?.emit('message', data);
        return;
      }
    } catch {
      // Not valid JSON, will be handled below
    }

    // Try to parse as Xiaozhi envelope
    try {
      const message = this.protocolTranslator.extractFromEnvelope(data);
      const payload = message.payload;

      // Check if it's a response (has id field)
      if ('id' in payload && payload.id !== undefined) {
        const response = payload as JsonRpcResponse;
        const pending = this.pendingRequests.get(response.id);
        if (pending) {
          pending.resolve(response);
        } else {
          this.logger.warn('Received response with unmatched request ID', {
            sessionId: this.sessionId,
            responseId: response.id,
          });
        }
      } else {
        // It's a notification
        const notification = payload as JsonRpcNotification;
        this.logger.debug('Received notification', {
          sessionId: this.sessionId,
          method: notification.method ?? 'unknown',
        });

        // Handle tool change notifications by re-executing discovery
        if (notification.method === 'notifications/tools/list_changed') {
          this.logger.info('Tool list changed notification received, re-discovering tools', {
            sessionId: this.sessionId,
            deviceId: this.deviceConfig.id,
          });
          // Re-discover tools asynchronously (previous tools remain served during refresh)
          this.discoverTools().catch((err) => {
            this.logger.error('Tool re-discovery after notification failed', {
              sessionId: this.sessionId,
              deviceId: this.deviceConfig.id,
              error: (err as Error).message,
            });
          });
        }
      }
    } catch (error) {
      this.logger.debug('Failed to parse message', {
        sessionId: this.sessionId,
        error: (error as Error).message,
      });
    }
  }

  private handleDisconnection(reason: string): void {
    if (this.state === SessionState.DISCONNECTED || this.state === SessionState.RECONNECTING) {
      return;
    }

    this.logger.warn('Connection lost', {
      sessionId: this.sessionId,
      deviceId: this.deviceConfig.id,
      reason,
      previousState: this.state,
    });

    // Reject all in-flight pending requests immediately
    this.rejectAllPendingRequests('Request interrupted: connection lost');

    // Only attempt reconnection if we were in ACTIVE state
    if (this.state === SessionState.ACTIVE) {
      this.setState(SessionState.RECONNECTING);
      this.attemptReconnection().catch((err) => {
        this.logger.error('Reconnection failed', {
          sessionId: this.sessionId,
          deviceId: this.deviceConfig.id,
          error: (err as Error).message,
        });
      });
    } else {
      this.setState(SessionState.DISCONNECTED);
    }
  }

  private async attemptReconnection(): Promise<void> {
    this.reconnectAbortController = new AbortController();
    const reconnectStart = Date.now();

    const retryPolicy = new RetryPolicy({
      maxAttempts: 3,
      baseDelayMs: 1000,
      maxDelayMs: RECONNECT_WINDOW_MS,
    });

    try {
      await retryPolicy.execute(async () => {
        // Check if we've exceeded the reconnection window
        if (Date.now() - reconnectStart > RECONNECT_WINDOW_MS) {
          throw new Error('Reconnection window exceeded');
        }

        if (this.reconnectAbortController?.signal.aborted) {
          throw new Error('Reconnection aborted');
        }

        // Create new transport and connect
        this.transport = this.createTransport();
        this.setupTransportListeners();
        await this.transport.connect();
      });

      // Connection re-established, go through Hello/Initialize again
      this.setState(SessionState.HELLO_WAIT);

      const helloTimeout = this.deviceConfig.helloTimeout ?? DEFAULT_HELLO_TIMEOUT_MS;
      await this.waitForHello(helloTimeout);

      this.setState(SessionState.INITIALIZING);
      await this.sendInitializeRequest();

      this.setState(SessionState.ACTIVE);
      this.logger.info('Reconnection successful', {
        sessionId: this.sessionId,
        deviceId: this.deviceConfig.id,
      });

      // Replay queued requests in FIFO order
      await this.replayQueuedRequests();
    } catch (error) {
      // Reconnection failed
      this.setState(SessionState.DISCONNECTED);
      this.rejectAllQueuedRequests('Device unavailable');
      this.reconnectAbortController = null;
      throw error;
    }

    this.reconnectAbortController = null;
  }

  private waitForHello(timeoutMs: number): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      let timeoutHandle: NodeJS.Timeout | undefined;
      let messageHandler: ((data: string) => void) | undefined;

      const cleanup = () => {
        if (timeoutHandle) {
          clearTimeout(timeoutHandle);
          timeoutHandle = undefined;
        }
        if (messageHandler && this.transport) {
          this.transport.off('message', messageHandler);
        }
      };

      timeoutHandle = setTimeout(() => {
        cleanup();
        this.logger.error('Hello timeout', {
          sessionId: this.sessionId,
          deviceId: this.deviceConfig.id,
          timeoutMs,
        });
        reject(new Error(`No Hello message received within ${timeoutMs}ms`));
      }, timeoutMs);

      messageHandler = (data: string) => {
        try {
          const parsed = JSON.parse(data) as Record<string, unknown>;
          if (parsed.type === 'hello') {
            const hello = parsed as unknown as HelloMessage;
            if (hello.features?.mcp === true) {
              cleanup();
              this.logger.info('Hello received with MCP support', {
                sessionId: this.sessionId,
                deviceId: this.deviceConfig.id,
                version: hello.version,
              });
              resolve();
            } else {
              cleanup();
              this.logger.error('Hello message without MCP support', {
                sessionId: this.sessionId,
                deviceId: this.deviceConfig.id,
                features: hello.features,
              });
              reject(new Error('Device Hello message does not contain features.mcp=true'));
            }
          }
        } catch {
          // Not a valid JSON or not a Hello message, ignore
        }
      };

      this.transport?.on('message', messageHandler);
    });
  }

  private async sendInitializeRequest(): Promise<void> {
    const initRequest: JsonRpcRequest = {
      jsonrpc: '2.0',
      id: this.nextRequestId++,
      method: 'initialize',
      params: {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: {
          name: 'xiaozhi-openclaw-bridge',
          version: '0.1.0',
        },
      },
    };

    const envelope = this.protocolTranslator.wrapInEnvelope(this.sessionId, initRequest);

    const response = await new Promise<JsonRpcResponse>((resolve, reject) => {
      const timeoutHandle = setTimeout(() => {
        this.pendingRequests.delete(initRequest.id);
        reject(new Error('Initialize request timeout'));
      }, REQUEST_TIMEOUT_MS);

      const pendingRequest: PendingRequest = {
        id: initRequest.id,
        openClawRequestId: initRequest.id,
        sentAt: Date.now(),
        timeoutHandle,
        resolve: (resp: JsonRpcResponse) => {
          clearTimeout(timeoutHandle);
          this.pendingRequests.delete(initRequest.id);
          resolve(resp);
        },
        reject: (error: Error) => {
          clearTimeout(timeoutHandle);
          this.pendingRequests.delete(initRequest.id);
          reject(error);
        },
      };

      this.pendingRequests.set(initRequest.id, pendingRequest);

      this.transport!.send(envelope).catch((err) => {
        clearTimeout(timeoutHandle);
        this.pendingRequests.delete(initRequest.id);
        reject(err);
      });
    });

    if (response.error) {
      throw new Error(`Initialize failed: ${response.error.message}`);
    }
  }

  private enqueueRequest(request: JsonRpcRequest): Promise<JsonRpcResponse> {
    if (this.requestQueue.length >= MAX_QUEUED_REQUESTS) {
      return Promise.reject(new Error('Device temporarily unavailable: request queue full'));
    }

    return new Promise<JsonRpcResponse>((resolve, reject) => {
      this.requestQueue.push({
        request,
        resolve,
        reject,
        queuedAt: Date.now(),
      });
    });
  }

  private async replayQueuedRequests(): Promise<void> {
    const queue = [...this.requestQueue];
    this.requestQueue = [];

    for (const queued of queue) {
      try {
        const response = await this.sendRequest(queued.request);
        queued.resolve(response);
      } catch (error) {
        queued.reject(error as Error);
      }
    }
  }

  private rejectAllPendingRequests(reason: string): void {
    for (const [, pending] of this.pendingRequests) {
      clearTimeout(pending.timeoutHandle);
      pending.reject(new Error(reason));
    }
    this.pendingRequests.clear();
  }

  private rejectAllQueuedRequests(reason: string): void {
    for (const queued of this.requestQueue) {
      queued.reject(new Error(reason));
    }
    this.requestQueue = [];
  }

  private async disconnectTransport(): Promise<void> {
    if (this.transport) {
      try {
        await this.transport.disconnect();
      } catch (error) {
        this.logger.debug('Error during transport disconnect', {
          error: (error as Error).message,
        });
      }
      this.transport = null;
    }
  }
}

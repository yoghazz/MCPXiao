// Shared TypeScript interfaces and types for Xiaozhi-OpenClaw Bridge

// ============================================================================
// JSON-RPC 2.0 Types
// ============================================================================

/**
 * JSON-RPC 2.0 error object.
 */
export interface JsonRpcError {
  code: number;
  message: string;
  data?: unknown;
}

/**
 * JSON-RPC 2.0 request message.
 */
export interface JsonRpcRequest {
  jsonrpc: '2.0';
  id: string | number;
  method: string;
  params?: Record<string, unknown>;
}

/**
 * JSON-RPC 2.0 response message.
 */
export interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number;
  result?: unknown;
  error?: JsonRpcError;
}

/**
 * JSON-RPC 2.0 notification message (no id field).
 */
export interface JsonRpcNotification {
  jsonrpc: '2.0';
  method: string;
  params?: Record<string, unknown>;
}

/**
 * Union type for all JSON-RPC 2.0 message types.
 */
export type JsonRpcMessage = JsonRpcRequest | JsonRpcResponse | JsonRpcNotification;

// ============================================================================
// Xiaozhi Protocol Types
// ============================================================================

/**
 * Xiaozhi message envelope format wrapping JSON-RPC payloads.
 */
export interface XiaozhiMessage {
  session_id: string;
  type: 'mcp';
  payload: JsonRpcMessage;
}

// ============================================================================
// Session Management Types
// ============================================================================

/**
 * Session state machine states.
 */
export enum SessionState {
  CONNECTING = 'connecting',
  HELLO_WAIT = 'hello_wait',
  INITIALIZING = 'initializing',
  ACTIVE = 'active',
  RECONNECTING = 'reconnecting',
  DISCONNECTED = 'disconnected',
}

/**
 * Represents a pending request awaiting a response from a Xiaozhi device.
 */
export interface PendingRequest {
  id: string | number;
  openClawRequestId: string | number;
  sentAt: number;
  timeoutHandle: NodeJS.Timeout;
  resolve: (response: JsonRpcResponse) => void;
  reject: (error: Error) => void;
}

/**
 * Represents a request queued during session reconnection.
 */
export interface QueuedRequest {
  request: JsonRpcRequest;
  resolve: (response: JsonRpcResponse) => void;
  reject: (error: Error) => void;
  queuedAt: number;
}

// ============================================================================
// Tool Registry Types
// ============================================================================

/**
 * Definition of a tool exposed by a Xiaozhi device.
 */
export interface ToolDefinition {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
}

/**
 * State of the tool registry.
 */
export enum RegistryState {
  EMPTY = 'empty',
  AVAILABLE = 'available',
  UNAVAILABLE = 'unavailable',
  REFRESHING = 'refreshing',
}

// ============================================================================
// Configuration Types
// ============================================================================

/**
 * Configuration for a single Xiaozhi device connection.
 */
export interface DeviceConfig {
  id: string;
  name: string;
  transport: 'websocket' | 'mqtt';
  endpoint: string;
  mqttTopic?: string;
  withUserTools?: boolean;
  connectionTimeout?: number;
  helloTimeout?: number;
}

/**
 * Configuration for the MCP server exposed to OpenClaw.
 */
export interface ServerConfig {
  transport: 'stdio' | 'http';
  httpPort?: number;
}

/**
 * Logging configuration.
 */
export interface LoggingConfig {
  level: 'DEBUG' | 'INFO' | 'WARN' | 'ERROR';
}

/**
 * Top-level bridge configuration.
 */
export interface BridgeConfig {
  devices: DeviceConfig[];
  server: ServerConfig;
  logging: LoggingConfig;
}

// ============================================================================
// Transport Types
// ============================================================================

/**
 * Events emitted by transport implementations.
 */
export interface TransportEvents {
  message: (data: string) => void;
  connected: () => void;
  disconnected: (reason: string) => void;
  error: (error: Error) => void;
}

/**
 * Interface for transport layer implementations (WebSocket, MQTT).
 */
export interface ITransport {
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  send(data: string): Promise<void>;
  isConnected(): boolean;

  on<K extends keyof TransportEvents>(event: K, listener: TransportEvents[K]): this;
  off<K extends keyof TransportEvents>(event: K, listener: TransportEvents[K]): this;
  emit<K extends keyof TransportEvents>(event: K, ...args: Parameters<TransportEvents[K]>): boolean;
}

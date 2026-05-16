# Design Document: Xiaozhi-OpenClaw Bridge

## Overview

The Xiaozhi-OpenClaw Bridge is a middleware service that acts as a protocol translator between Xiaozhi ESP32 IoT devices and the OpenClaw AI agent. It operates in a dual role:

1. **MCP Client** — connects to Xiaozhi devices via WebSocket or MQTT, speaking the Xiaozhi envelope format
2. **MCP Server** — exposes discovered device tools to OpenClaw via stdio or HTTP transport using standard MCP protocol

The bridge handles connection lifecycle, tool discovery, request/response correlation, session management, and message serialization — enabling OpenClaw to seamlessly invoke tools on ESP32 devices without knowledge of the underlying transport or envelope format.

### Key Design Decisions

- **Single process, multi-device**: One bridge instance manages up to 10 device connections with independent sessions
- **Layered architecture**: Transport → Protocol Translation → MCP Server, with clear separation of concerns
- **Resilient by default**: Exponential backoff retries, request queuing during reconnection, and graceful degradation
- **Official MCP SDK**: Uses `@modelcontextprotocol/sdk` for the server-side to ensure protocol compliance
- **Structured logging**: JSON-formatted logs to stdout for easy integration with log aggregation tools

## Architecture

```mermaid
graph TB
    subgraph OpenClaw Side
        OC[OpenClaw Agent]
    end

    subgraph Bridge Process
        MCP_SERVER[MCP Server<br/>stdio/HTTP Transport]
        ROUTER[Device Router]
        TR[Tool Registry]
        SM[Session Manager]
        PT[Protocol Translator]
        TL_WS[WebSocket Transport]
        TL_MQTT[MQTT Transport]
    end

    subgraph Xiaozhi Devices
        D1[Device 1<br/>ESP32]
        D2[Device 2<br/>ESP32]
    end

    OC <-->|Standard MCP<br/>JSON-RPC 2.0| MCP_SERVER
    MCP_SERVER --> ROUTER
    ROUTER --> TR
    ROUTER --> SM
    SM --> PT
    PT --> TL_WS
    PT --> TL_MQTT
    TL_WS <-->|WebSocket<br/>Xiaozhi Envelope| D1
    TL_MQTT <-->|MQTT<br/>Xiaozhi Envelope| D2
```

### Request Flow (Tool Call)

```mermaid
sequenceDiagram
    participant OC as OpenClaw
    participant BS as Bridge MCP Server
    participant PT as Protocol Translator
    participant SM as Session Manager
    participant TL as Transport Layer
    participant XD as Xiaozhi Device

    OC->>BS: tools/call (JSON-RPC 2.0)
    BS->>SM: Route to device session
    SM->>PT: Translate request
    PT->>PT: Wrap in Xiaozhi envelope<br/>{session_id, type:"mcp", payload}
    PT->>TL: Send envelope
    TL->>XD: WebSocket/MQTT message
    XD->>TL: Response envelope
    TL->>PT: Receive envelope
    PT->>PT: Extract JSON-RPC payload
    PT->>SM: Correlate response
    SM->>BS: Return to MCP server
    BS->>OC: tools/call response (JSON-RPC 2.0)
```

### Connection Initialization Flow

```mermaid
sequenceDiagram
    participant B as Bridge
    participant XD as Xiaozhi Device

    B->>XD: WebSocket Connect
    XD->>B: Hello {features: {mcp: true}}
    B->>XD: initialize (JSON-RPC via envelope)
    XD->>B: initialize response
    Note over B: Session marked ACTIVE
    B->>XD: tools/list (paginated)
    XD->>B: tools/list response
    Note over B: Tool Registry populated
```

## Components and Interfaces

### 1. ConfigLoader

Responsible for loading and validating configuration from file and environment variables.

```typescript
interface BridgeConfig {
  devices: DeviceConfig[];
  server: ServerConfig;
  logging: LoggingConfig;
}

interface DeviceConfig {
  id: string;
  name: string;
  transport: 'websocket' | 'mqtt';
  endpoint: string;           // ws://host:port/path or mqtt://host:port
  mqttTopic?: string;         // Required when transport is 'mqtt'
  withUserTools?: boolean;    // Include user-only tools
  connectionTimeout?: number; // Default: 10000ms
  helloTimeout?: number;      // Default: 15000ms
}

interface ServerConfig {
  transport: 'stdio' | 'http';
  httpPort?: number;          // Required when transport is 'http'
}

interface LoggingConfig {
  level: 'DEBUG' | 'INFO' | 'WARN' | 'ERROR';
}

class ConfigLoader {
  static load(cliConfigPath?: string): BridgeConfig;
  static validate(config: unknown): BridgeConfig; // throws on invalid
}
```

### 2. TransportLayer (Abstract)

Abstraction over WebSocket and MQTT connections.

```typescript
interface TransportEvents {
  message: (data: string) => void;
  connected: () => void;
  disconnected: (reason: string) => void;
  error: (error: Error) => void;
}

interface ITransport extends EventEmitter<TransportEvents> {
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  send(data: string): Promise<void>;
  isConnected(): boolean;
}

class WebSocketTransport implements ITransport {
  constructor(endpoint: string, options: { connectionTimeout: number });
}

class MqttTransport implements ITransport {
  constructor(endpoint: string, topic: string, options: { connectionTimeout: number });
}
```

### 3. SessionManager

Manages device sessions, reconnection logic, and request queuing.

```typescript
enum SessionState {
  CONNECTING = 'connecting',
  HELLO_WAIT = 'hello_wait',
  INITIALIZING = 'initializing',
  ACTIVE = 'active',
  RECONNECTING = 'reconnecting',
  DISCONNECTED = 'disconnected',
}

interface Session {
  id: string;                    // UUID v4
  deviceConfig: DeviceConfig;
  state: SessionState;
  transport: ITransport;
  toolRegistry: ToolRegistry;
  pendingRequests: Map<string | number, PendingRequest>;
  requestQueue: QueuedRequest[];
}

interface PendingRequest {
  id: string | number;
  openClawRequestId: string | number;
  sentAt: number;
  timeoutHandle: NodeJS.Timeout;
  resolve: (response: JsonRpcResponse) => void;
  reject: (error: Error) => void;
}

interface QueuedRequest {
  request: JsonRpcRequest;
  resolve: (response: JsonRpcResponse) => void;
  reject: (error: Error) => void;
  queuedAt: number;
}

class SessionManager {
  constructor(deviceConfig: DeviceConfig);
  
  initialize(): Promise<void>;
  getState(): SessionState;
  getSessionId(): string;
  sendRequest(request: JsonRpcRequest): Promise<JsonRpcResponse>;
  getToolRegistry(): ToolRegistry;
  shutdown(): Promise<void>;
}
```

### 4. ProtocolTranslator

Handles bidirectional translation between standard JSON-RPC and Xiaozhi envelope format.

```typescript
interface XiaozhiMessage {
  session_id: string;
  type: 'mcp';
  payload: JsonRpcMessage;
}

type JsonRpcMessage = JsonRpcRequest | JsonRpcResponse | JsonRpcNotification;

interface JsonRpcRequest {
  jsonrpc: '2.0';
  id: string | number;
  method: string;
  params?: Record<string, unknown>;
}

interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number;
  result?: unknown;
  error?: JsonRpcError;
}

interface JsonRpcNotification {
  jsonrpc: '2.0';
  method: string;
  params?: Record<string, unknown>;
}

interface JsonRpcError {
  code: number;
  message: string;
  data?: unknown;
}

class ProtocolTranslator {
  wrapInEnvelope(sessionId: string, payload: JsonRpcMessage): string;
  extractFromEnvelope(raw: string): XiaozhiMessage;  // throws on invalid
  isNotification(message: JsonRpcMessage): message is JsonRpcNotification;
}
```

### 5. ToolRegistry

Caches discovered tools from a device.

```typescript
interface ToolDefinition {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;  // JSON Schema
}

enum RegistryState {
  EMPTY = 'empty',
  AVAILABLE = 'available',
  UNAVAILABLE = 'unavailable',
  REFRESHING = 'refreshing',
}

class ToolRegistry {
  getTools(): ToolDefinition[];
  setTools(tools: ToolDefinition[]): void;
  getState(): RegistryState;
  setState(state: RegistryState): void;
  findTool(name: string): ToolDefinition | undefined;
  clear(): void;
}
```

### 6. McpBridgeServer

The MCP server exposed to OpenClaw, built on the official MCP SDK.

```typescript
class McpBridgeServer {
  constructor(sessions: Map<string, SessionManager>, config: ServerConfig);
  
  start(): Promise<void>;
  stop(): Promise<void>;
  
  // Handlers registered with MCP SDK
  private handleToolsList(request: ListToolsRequest): Promise<ListToolsResult>;
  private handleToolsCall(request: CallToolRequest): Promise<CallToolResult>;
}
```

### 7. RetryPolicy

Reusable retry logic with exponential backoff.

```typescript
interface RetryOptions {
  maxAttempts: number;       // Default: 3
  baseDelayMs: number;       // Default: 1000
  maxDelayMs?: number;       // Optional cap
}

class RetryPolicy {
  constructor(options: RetryOptions);
  
  execute<T>(operation: () => Promise<T>): Promise<T>;
  getDelayForAttempt(attempt: number): number;
}
```

### 8. Logger

Structured JSON logger.

```typescript
interface LogEntry {
  level: string;
  timestamp: string;       // ISO 8601
  message: string;
  [key: string]: unknown;  // Additional context fields
}

class Logger {
  constructor(config: LoggingConfig);
  
  debug(message: string, context?: Record<string, unknown>): void;
  info(message: string, context?: Record<string, unknown>): void;
  warn(message: string, context?: Record<string, unknown>): void;
  error(message: string, context?: Record<string, unknown>): void;
}
```

## Data Models

### Configuration File Schema

```json
{
  "devices": [
    {
      "id": "living-room-esp32",
      "name": "Living Room Device",
      "transport": "websocket",
      "endpoint": "ws://192.168.1.100:8080/mcp",
      "withUserTools": true,
      "connectionTimeout": 10000,
      "helloTimeout": 15000
    },
    {
      "id": "kitchen-esp32",
      "name": "Kitchen Device",
      "transport": "mqtt",
      "endpoint": "mqtt://192.168.1.1:1883",
      "mqttTopic": "xiaozhi/kitchen/mcp"
    }
  ],
  "server": {
    "transport": "stdio"
  },
  "logging": {
    "level": "INFO"
  }
}
```

### Xiaozhi Message Envelope

```json
{
  "session_id": "550e8400-e29b-41d4-a716-446655440000",
  "type": "mcp",
  "payload": {
    "jsonrpc": "2.0",
    "id": 1,
    "method": "tools/list",
    "params": {}
  }
}
```

### Request ID Mapping Entry

```typescript
interface IdMapping {
  openClawId: string | number;    // ID from OpenClaw's request
  xiaozhiId: string | number;     // ID sent to Xiaozhi device
  deviceId: string;               // Which device this maps to
  createdAt: number;              // Timestamp for timeout tracking
}
```

### Session State Machine

```mermaid
stateDiagram-v2
    [*] --> CONNECTING
    CONNECTING --> HELLO_WAIT: WebSocket/MQTT connected
    CONNECTING --> DISCONNECTED: Connection failed (retries exhausted)
    HELLO_WAIT --> INITIALIZING: Hello received (mcp=true)
    HELLO_WAIT --> DISCONNECTED: Hello timeout (15s)
    HELLO_WAIT --> DISCONNECTED: Hello without mcp=true
    INITIALIZING --> ACTIVE: Initialize response OK
    INITIALIZING --> DISCONNECTED: Initialize failed
    ACTIVE --> RECONNECTING: Connection lost
    RECONNECTING --> HELLO_WAIT: Reconnected
    RECONNECTING --> DISCONNECTED: Retries exhausted (30s window)
    DISCONNECTED --> CONNECTING: Manual restart
```


## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system — essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

### Property 1: Exponential Backoff Delay Calculation

*For any* retry attempt number N (where 1 ≤ N ≤ 3), the computed delay SHALL equal `baseDelay * 2^(N-1)` milliseconds, producing the sequence 1000ms, 2000ms, 4000ms for a base delay of 1000ms.

**Validates: Requirements 1.4**

### Property 2: Pagination Completeness

*For any* set of tools distributed across N paginated responses (1 ≤ N ≤ 50), after completing tool discovery the Tool_Registry SHALL contain every tool from every page with names, descriptions, and input schemas preserved exactly as received.

**Validates: Requirements 2.2, 2.3**

### Property 3: Tool Registry to MCP Format Fidelity

*For any* set of tools stored in the Tool_Registry, the MCP `tools/list` response SHALL contain all tools with identical names, descriptions, and input schemas — no tools added, removed, or modified.

**Validates: Requirements 3.2, 3.5**

### Property 4: Xiaozhi Envelope Round-Trip

*For any* valid JSON-RPC message and session_id, wrapping the message in a Xiaozhi envelope (serialize) and then extracting it (parse) SHALL produce a semantically equivalent JSON-RPC message to the original.

**Validates: Requirements 4.1, 4.2**

### Property 5: Request ID Correlation

*For any* set of concurrent pending requests (up to 100), when a response arrives with a given Xiaozhi request ID, the bridge SHALL route it to the OpenClaw request with the correct corresponding ID, and no other pending request SHALL be affected.

**Validates: Requirements 4.3**

### Property 6: Notification Detection

*For any* JSON-RPC message, the message SHALL be classified as a notification if and only if it lacks an `id` field. Messages with an `id` field (including `id: 0` or `id: null`) SHALL NOT be treated as notifications.

**Validates: Requirements 4.4**

### Property 7: Invalid Payload Rejection

*For any* string that is not a valid JSON-RPC 2.0 message (missing `jsonrpc` field, wrong version, or structurally invalid), the protocol translator SHALL produce a JSON-RPC error with code -32700.

**Validates: Requirements 4.5**

### Property 8: Session ID Uniqueness and Format

*For any* N sessions created (where N ≤ 10), all generated session_ids SHALL be unique and each SHALL match the UUID v4 format pattern `[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}`.

**Validates: Requirements 5.1**

### Property 9: Request Queue FIFO Ordering

*For any* sequence of requests queued during session re-establishment, after successful reconnection the requests SHALL be processed in exactly the order they were received (first-in, first-out), with no reordering or duplication.

**Validates: Requirements 5.3**

### Property 10: Multi-Device Session Isolation

*For any* operation performed on one device session (tool call, disconnection, registry refresh), the state of all other device sessions (session state, tool registry, pending requests) SHALL remain unchanged.

**Validates: Requirements 5.5**

### Property 11: Configuration Validation Rejects Invalid Configs

*For any* configuration object that is missing required fields or contains fields with invalid types (e.g., non-string endpoint, non-array devices, transport not in allowed values), the validator SHALL reject it with a descriptive error.

**Validates: Requirements 6.3**

### Property 12: Environment Variable Override Precedence

*For any* configuration field that has both a file-based value and a corresponding `XIAOZHI_BRIDGE_` environment variable, the final resolved configuration SHALL use the environment variable value, overriding the file value.

**Validates: Requirements 6.5**

### Property 13: Structured Log Completeness

*For any* log event emitted by the bridge, the JSON output SHALL contain at minimum the fields: `level`, `timestamp` (valid ISO 8601), and `message`. Tool call logs SHALL additionally contain `toolName`, `requestId`, `status`, and `durationMs`.

**Validates: Requirements 7.1, 7.2**

### Property 14: Payload Truncation

*For any* JSON-RPC payload logged at DEBUG level, if the serialized payload exceeds 10,000 characters, the logged string SHALL be truncated to at most 10,000 characters and SHALL contain a truncation indicator. Payloads of 10,000 characters or fewer SHALL be logged in full without modification.

**Validates: Requirements 7.3**

### Property 15: JSON-RPC Payload Round-Trip Fidelity

*For any* valid JSON-RPC 2.0 payload (request, response, or notification), serializing it to a JSON string and parsing it back SHALL produce a semantically equivalent object — identical keys, values, and nesting structure, independent of key order or whitespace.

**Validates: Requirements 8.3**

### Property 16: UTF-8 Multi-Byte Preservation

*For any* string value containing multi-byte UTF-8 characters (2-byte, 3-byte, and 4-byte sequences including emoji and CJK characters), passing it through the message parse and serialize pipeline SHALL preserve the string byte-for-byte with no corruption or data loss.

**Validates: Requirements 8.5**

## Error Handling

### Error Response Codes

| Scenario | JSON-RPC Error Code | Message |
|----------|-------------------|---------|
| Device disconnected during tool call | -32603 | Device unavailable |
| Tool not found in registry | -32601 | Method not found: {toolName} |
| Tool registry unavailable | -32603 | Tool registry unavailable for device {deviceId} |
| Request timeout (30s) | -32603 | Request timeout: no response from device within 30s |
| Invalid/malformed JSON-RPC payload | -32700 | Parse error: invalid JSON-RPC payload |
| Queue full during reconnection | -32603 | Device temporarily unavailable: request queue full |
| Request interrupted by connection loss | -32603 | Request interrupted: connection lost |

### Error Propagation Strategy

```mermaid
graph TD
    E1[Transport Error] --> SM[Session Manager]
    E2[Parse Error] --> PT[Protocol Translator]
    E3[Timeout Error] --> SM
    E4[Registry Error] --> TR[Tool Registry]
    
    SM --> |Session state change| MCP[MCP Server]
    PT --> |JSON-RPC error response| MCP
    TR --> |Registry unavailable| MCP
    MCP --> |Standard MCP error| OC[OpenClaw]
```

### Graceful Degradation

1. **Single device failure**: If one device disconnects, other devices continue operating normally. Only requests targeting the failed device receive errors.
2. **Partial tool discovery failure**: If tool discovery fails mid-pagination, the previous tool registry state is preserved and continues serving requests.
3. **Queue overflow**: When the request queue is full during reconnection, new requests are immediately rejected with a clear error rather than silently dropped.
4. **Invalid messages**: Malformed messages from devices are logged and discarded without affecting the session state or other pending requests.

### Timeout Configuration

| Operation | Timeout | Configurable |
|-----------|---------|-------------|
| WebSocket/MQTT connection | 10s | Yes (per device) |
| Hello message wait | 15s | Yes (per device) |
| tools/list request | 10s | No |
| tools/call request | 30s | No |
| Reconnection window | 30s | No |

## Testing Strategy

### Property-Based Testing

This feature is well-suited for property-based testing due to its protocol translation logic, message serialization, and state management with clear input/output behavior.

**Library**: [fast-check](https://github.com/dubzzz/fast-check) (TypeScript property-based testing library)

**Configuration**:
- Minimum 100 iterations per property test
- Each test tagged with: `Feature: xiaozhi-openclaw-bridge, Property {N}: {title}`

**Properties to implement** (from Correctness Properties section):
1. Exponential backoff calculation
2. Pagination completeness
3. Tool registry to MCP format fidelity
4. Xiaozhi envelope round-trip
5. Request ID correlation
6. Notification detection
7. Invalid payload rejection
8. Session ID uniqueness and format
9. Request queue FIFO ordering
10. Multi-device session isolation
11. Configuration validation
12. Environment variable override
13. Structured log completeness
14. Payload truncation
15. JSON-RPC payload round-trip fidelity
16. UTF-8 multi-byte preservation

### Unit Testing (Example-Based)

**Framework**: Vitest

**Coverage areas**:
- Connection state machine transitions (Hello → Initialize → Active)
- Specific error scenarios (device disconnected, tool not found, queue full)
- Configuration file loading (JSON, YAML, search order)
- Transport selection based on config (WebSocket vs MQTT)
- Log level filtering and fallback behavior

### Integration Testing

**Approach**: Mock WebSocket/MQTT servers simulating Xiaozhi devices

**Coverage areas**:
- Full connection lifecycle (connect → hello → initialize → tool discovery)
- End-to-end tool call flow (OpenClaw → Bridge → Device → Bridge → OpenClaw)
- Reconnection with request queuing and replay
- Multi-device concurrent operations
- Large payload handling (near 1MB boundary)

### Test Organization

```
tests/
├── unit/
│   ├── config-loader.test.ts
│   ├── protocol-translator.test.ts
│   ├── tool-registry.test.ts
│   ├── session-manager.test.ts
│   ├── retry-policy.test.ts
│   └── logger.test.ts
├── property/
│   ├── envelope-roundtrip.property.ts
│   ├── json-rpc-roundtrip.property.ts
│   ├── pagination.property.ts
│   ├── id-correlation.property.ts
│   ├── config-validation.property.ts
│   ├── queue-ordering.property.ts
│   └── log-format.property.ts
└── integration/
    ├── connection-lifecycle.test.ts
    ├── tool-call-flow.test.ts
    └── multi-device.test.ts
```

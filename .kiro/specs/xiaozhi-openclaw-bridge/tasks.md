# Implementation Plan: Xiaozhi-OpenClaw Bridge

## Overview

This plan implements the Xiaozhi-OpenClaw Bridge as a TypeScript/Node.js middleware service. Tasks are ordered by dependency: foundational utilities first (Logger, RetryPolicy), then protocol/data components (ProtocolTranslator, ConfigLoader, ToolRegistry), then transport and session management, and finally the MCP server and CLI entry point. Property-based tests using fast-check validate correctness properties from the design.

## Tasks

- [x] 1. Set up project structure and core interfaces
  - [x] 1.1 Initialize project with package.json, tsconfig.json, and dependencies
    - Create `package.json` with dependencies: `@modelcontextprotocol/sdk`, `ws`, `mqtt`, `zod`, `uuid`
    - Add dev dependencies: `vitest`, `fast-check`, `typescript`, `@types/ws`, `@types/node`
    - Create `tsconfig.json` with strict mode, ES2022 target, NodeNext module resolution
    - Create `src/` directory structure: `src/config/`, `src/transport/`, `src/protocol/`, `src/session/`, `src/server/`, `src/logging/`, `src/types/`
    - _Requirements: 6.1, 6.2_

  - [x] 1.2 Define shared TypeScript interfaces and types
    - Create `src/types/index.ts` with `JsonRpcRequest`, `JsonRpcResponse`, `JsonRpcNotification`, `JsonRpcError`, `JsonRpcMessage`, `XiaozhiMessage` interfaces
    - Define `SessionState` enum, `ToolDefinition`, `RegistryState`, `PendingRequest`, `QueuedRequest` interfaces
    - Define `BridgeConfig`, `DeviceConfig`, `ServerConfig`, `LoggingConfig` interfaces
    - Define `TransportEvents` and `ITransport` interface
    - _Requirements: 4.1, 4.2, 4.3, 5.1_

- [x] 2. Implement Logger
  - [x] 2.1 Implement structured JSON Logger class
    - Create `src/logging/logger.ts` with `Logger` class
    - Implement `debug`, `info`, `warn`, `error` methods outputting JSON to stdout
    - Each log entry must include `level`, `timestamp` (ISO 8601), `message`, and optional context fields
    - Implement log level filtering (only emit logs at or above configured level)
    - Default to INFO when no level configured; fall back to INFO on invalid level with a warning
    - _Requirements: 7.1, 7.2, 7.4, 7.5, 7.6_

  - [ ]* 2.2 Write property test for structured log completeness
    - **Property 13: Structured Log Completeness**
    - **Validates: Requirements 7.1, 7.2**
    - Generate arbitrary log messages and context objects; verify output always contains `level`, `timestamp` (valid ISO 8601), and `message`

  - [ ]* 2.3 Write property test for payload truncation
    - **Property 14: Payload Truncation**
    - **Validates: Requirements 7.3**
    - Generate strings of varying lengths; verify strings >10,000 chars are truncated with indicator, strings ≤10,000 chars are preserved in full

- [x] 3. Implement RetryPolicy
  - [x] 3.1 Implement RetryPolicy class with exponential backoff
    - Create `src/utils/retry-policy.ts` with `RetryPolicy` class
    - Implement `execute<T>(operation)` method that retries failed operations
    - Implement `getDelayForAttempt(attempt)` computing `baseDelay * 2^(attempt-1)`
    - Support configurable `maxAttempts`, `baseDelayMs`, and optional `maxDelayMs` cap
    - _Requirements: 1.4, 1.5_

  - [ ]* 3.2 Write property test for exponential backoff delay calculation
    - **Property 1: Exponential Backoff Delay Calculation**
    - **Validates: Requirements 1.4**
    - For any attempt N (1 ≤ N ≤ maxAttempts), verify delay equals `baseDelay * 2^(N-1)` and respects maxDelayMs cap

- [x] 4. Implement ProtocolTranslator
  - [x] 4.1 Implement ProtocolTranslator class
    - Create `src/protocol/protocol-translator.ts`
    - Implement `wrapInEnvelope(sessionId, payload)` → serializes to Xiaozhi envelope JSON string
    - Implement `extractFromEnvelope(raw)` → parses JSON, validates required fields (`session_id`, `type`, `payload`), throws on invalid
    - Implement `isNotification(message)` → returns true iff message has no `id` field
    - Validate JSON-RPC 2.0 structure (must have `jsonrpc: "2.0"`)
    - Return JSON-RPC error code -32700 for invalid payloads
    - Handle messages up to 1MB, reject larger messages
    - _Requirements: 4.1, 4.2, 4.4, 4.5, 8.1, 8.2, 8.4, 8.5, 8.6, 8.7_

  - [ ]* 4.2 Write property test for Xiaozhi envelope round-trip
    - **Property 4: Xiaozhi Envelope Round-Trip**
    - **Validates: Requirements 4.1, 4.2**
    - Generate arbitrary valid JSON-RPC messages and session_ids; verify wrap then extract produces semantically equivalent message

  - [ ]* 4.3 Write property test for notification detection
    - **Property 6: Notification Detection**
    - **Validates: Requirements 4.4**
    - Generate JSON-RPC messages with and without `id` field; verify classification is correct (no `id` → notification, with `id` including 0 or null → not notification)

  - [ ]* 4.4 Write property test for invalid payload rejection
    - **Property 7: Invalid Payload Rejection**
    - **Validates: Requirements 4.5**
    - Generate strings that are not valid JSON-RPC 2.0 (missing jsonrpc, wrong version, structurally invalid); verify error code -32700

  - [ ]* 4.5 Write property test for JSON-RPC payload round-trip fidelity
    - **Property 15: JSON-RPC Payload Round-Trip Fidelity**
    - **Validates: Requirements 8.3**
    - Generate valid JSON-RPC payloads; verify serialize then parse produces semantically equivalent object

  - [ ]* 4.6 Write property test for UTF-8 multi-byte preservation
    - **Property 16: UTF-8 Multi-Byte Preservation**
    - **Validates: Requirements 8.5**
    - Generate strings with multi-byte UTF-8 characters (emoji, CJK); verify byte-for-byte preservation through parse/serialize pipeline

- [x] 5. Implement ConfigLoader
  - [x] 5.1 Implement ConfigLoader with zod validation
    - Create `src/config/config-loader.ts` with `ConfigLoader` class
    - Define zod schemas for `DeviceConfig`, `ServerConfig`, `LoggingConfig`, `BridgeConfig`
    - Implement `load(cliConfigPath?)` method: search order is CLI path → `./config.json` → `./config.yaml`
    - Implement environment variable override with `XIAOZHI_BRIDGE_` prefix
    - Exit with code 1 and descriptive error on missing file, invalid JSON/YAML, or validation failure
    - Support up to 10 device configurations
    - _Requirements: 6.1, 6.2, 6.3, 6.4, 6.5, 6.6, 6.7_

  - [ ]* 5.2 Write property test for configuration validation
    - **Property 11: Configuration Validation Rejects Invalid Configs**
    - **Validates: Requirements 6.3**
    - Generate config objects with missing/invalid fields; verify all are rejected with descriptive errors

  - [ ]* 5.3 Write property test for environment variable override precedence
    - **Property 12: Environment Variable Override Precedence**
    - **Validates: Requirements 6.5**
    - Generate config values and corresponding env vars; verify env var always takes precedence over file value

- [x] 6. Implement ToolRegistry
  - [x] 6.1 Implement ToolRegistry class
    - Create `src/session/tool-registry.ts` with `ToolRegistry` class
    - Implement `getTools()`, `setTools(tools)`, `findTool(name)`, `clear()` methods
    - Implement `getState()` / `setState(state)` for registry state management (EMPTY, AVAILABLE, UNAVAILABLE, REFRESHING)
    - _Requirements: 2.3, 2.5, 2.6, 2.7_

  - [ ]* 6.2 Write property test for tool registry to MCP format fidelity
    - **Property 3: Tool Registry to MCP Format Fidelity**
    - **Validates: Requirements 3.2, 3.5**
    - Generate arbitrary sets of ToolDefinitions; verify getTools() returns all tools with identical names, descriptions, and inputSchemas — no additions, removals, or modifications

- [x] 7. Checkpoint - Ensure foundational components pass all tests
  - Ensure all tests pass, ask the user if questions arise.

- [x] 8. Implement TransportLayer
  - [x] 8.1 Implement WebSocketTransport class
    - Create `src/transport/websocket-transport.ts` implementing `ITransport`
    - Use `ws` library for WebSocket connections
    - Emit `connected`, `disconnected`, `message`, `error` events
    - Implement `connect()` with configurable connection timeout
    - Implement `disconnect()` for graceful close and `send(data)` for message sending
    - _Requirements: 1.1, 1.7_

  - [x] 8.2 Implement MqttTransport class
    - Create `src/transport/mqtt-transport.ts` implementing `ITransport`
    - Use `mqtt` library for MQTT connections
    - Subscribe to configured topic on connect, publish to topic on send
    - Emit same events as WebSocketTransport for consistent interface
    - _Requirements: 1.8_

- [x] 9. Implement SessionManager
  - [x] 9.1 Implement SessionManager with state machine and request correlation
    - Create `src/session/session-manager.ts` with `SessionManager` class
    - Implement session state machine: CONNECTING → HELLO_WAIT → INITIALIZING → ACTIVE → RECONNECTING → DISCONNECTED
    - Implement `initialize()`: connect transport, wait for Hello with `features.mcp=true`, send MCP initialize request
    - Implement `sendRequest(request)`: assign Xiaozhi request ID, track in pendingRequests map, set 30s timeout
    - Implement request/response correlation using ID mapping (support up to 100 concurrent pending requests)
    - Implement reconnection logic using RetryPolicy (3 retries, exponential backoff, 30s window)
    - Implement request queue (max 50) during RECONNECTING state, FIFO replay on reconnect
    - Handle connection loss during in-flight requests (return error to caller)
    - Generate UUID v4 session IDs
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.6, 1.7, 4.3, 4.6, 4.7, 5.1, 5.2, 5.3, 5.4, 5.6, 5.7_

  - [x] 9.2 Implement tool discovery in SessionManager
    - After session becomes ACTIVE, send `tools/list` request with pagination support
    - Handle `nextCursor` for paginated responses (up to 50 pages)
    - Populate ToolRegistry with discovered tools
    - Support `withUserTools` parameter from device config
    - Handle tool change notifications by re-executing discovery while serving previous tools
    - On discovery failure, retain previous registry state
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 2.7, 2.8_

  - [ ]* 9.3 Write property test for request ID correlation
    - **Property 5: Request ID Correlation**
    - **Validates: Requirements 4.3**
    - Generate sets of concurrent pending requests (up to 100); verify each response routes to correct OpenClaw request ID with no cross-contamination

  - [ ]* 9.4 Write property test for session ID uniqueness and format
    - **Property 8: Session ID Uniqueness and Format**
    - **Validates: Requirements 5.1**
    - Generate N sessions (N ≤ 10); verify all session_ids are unique and match UUID v4 pattern

  - [ ]* 9.5 Write property test for request queue FIFO ordering
    - **Property 9: Request Queue FIFO Ordering**
    - **Validates: Requirements 5.3**
    - Generate sequences of queued requests; verify after reconnection they are processed in exact FIFO order with no reordering or duplication

  - [ ]* 9.6 Write property test for pagination completeness
    - **Property 2: Pagination Completeness**
    - **Validates: Requirements 2.2, 2.3**
    - Generate tool sets distributed across N paginated responses; verify Tool_Registry contains every tool with preserved names, descriptions, and schemas

  - [ ]* 9.7 Write property test for multi-device session isolation
    - **Property 10: Multi-Device Session Isolation**
    - **Validates: Requirements 5.5**
    - Simulate operations on one session; verify other sessions' state (tools, pending requests, session state) remains unchanged

- [x] 10. Checkpoint - Ensure transport and session components pass all tests
  - Ensure all tests pass, ask the user if questions arise.

- [x] 11. Implement McpBridgeServer
  - [x] 11.1 Implement McpBridgeServer using @modelcontextprotocol/sdk
    - Create `src/server/mcp-bridge-server.ts` with `McpBridgeServer` class
    - Use `@modelcontextprotocol/sdk` Server class for MCP protocol compliance
    - Register `tools/list` handler: aggregate tools from all device ToolRegistries, prefix with device ID for multi-device disambiguation
    - Register `tools/call` handler: route to correct SessionManager, forward request, return response
    - Support stdio and HTTP transport based on config
    - Return proper error codes: -32603 for device unavailable, -32601 for tool not found, -32603 for registry unavailable
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7, 3.8_

  - [ ]* 11.2 Write unit tests for McpBridgeServer
    - Test tools/list aggregation from multiple device registries
    - Test tools/call routing to correct device session
    - Test error responses for disconnected device, unknown tool, unavailable registry
    - _Requirements: 3.2, 3.6, 3.7, 3.8_

- [x] 12. Implement main entry point and CLI
  - [x] 12.1 Implement main entry point with CLI argument parsing
    - Create `src/main.ts` as the application entry point
    - Parse `--config` CLI argument for config file path
    - Load configuration via ConfigLoader
    - Initialize Logger with configured level
    - Create SessionManager instances for each configured device
    - Create McpBridgeServer with all sessions
    - Start all device connections and MCP server
    - Handle graceful shutdown on SIGINT/SIGTERM (disconnect all sessions, stop server)
    - _Requirements: 6.1, 6.2, 6.3, 6.4, 6.6_

- [x] 13. Final checkpoint - Ensure all tests pass and integration works
  - Ensure all tests pass, ask the user if questions arise.

## Notes

- Tasks marked with `*` are optional and can be skipped for faster MVP
- Each task references specific requirements for traceability
- Checkpoints ensure incremental validation
- Property tests validate universal correctness properties from the design document
- Unit tests validate specific examples and edge cases
- The implementation uses TypeScript with strict mode throughout
- All components use structured JSON logging via the Logger class
- The project uses vitest for testing and fast-check for property-based tests

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1"] },
    { "id": 1, "tasks": ["1.2"] },
    { "id": 2, "tasks": ["2.1", "3.1"] },
    { "id": 3, "tasks": ["2.2", "2.3", "3.2", "4.1", "5.1", "6.1"] },
    { "id": 4, "tasks": ["4.2", "4.3", "4.4", "4.5", "4.6", "5.2", "5.3", "6.2"] },
    { "id": 5, "tasks": ["8.1", "8.2"] },
    { "id": 6, "tasks": ["9.1"] },
    { "id": 7, "tasks": ["9.2"] },
    { "id": 8, "tasks": ["9.3", "9.4", "9.5", "9.6", "9.7"] },
    { "id": 9, "tasks": ["11.1"] },
    { "id": 10, "tasks": ["11.2", "12.1"] }
  ]
}
```

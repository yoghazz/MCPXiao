# Requirements Document

## Introduction

Dokumen ini mendefinisikan kebutuhan untuk middleware bridge antara perangkat Xiaozhi ESP32 dan agen AI OpenClaw menggunakan Model Context Protocol (MCP). Bridge ini berfungsi sebagai penerjemah protokol yang menghubungkan perangkat IoT Xiaozhi (sebagai MCP client) dan mengekspos tool-tool perangkat tersebut ke OpenClaw (sebagai MCP server), sehingga OpenClaw dapat mengontrol dan berinteraksi dengan perangkat ESP32 secara seamless.

## Glossary

- **Bridge**: Middleware yang menghubungkan Xiaozhi ESP32 dan OpenClaw, bertindak sebagai MCP client ke Xiaozhi dan MCP server ke OpenClaw
- **Xiaozhi_Device**: Perangkat IoT berbasis ESP32 yang mengekspos tool melalui protokol MCP via WebSocket/MQTT
- **OpenClaw_Agent**: Agen AI open-source lokal yang mendukung integrasi MCP untuk berinteraksi dengan tool eksternal
- **MCP**: Model Context Protocol, protokol standar untuk komunikasi antara AI agent dan tool server
- **JSON_RPC**: JSON-RPC 2.0, protokol remote procedure call yang digunakan dalam payload MCP
- **Xiaozhi_Message**: Format pesan Xiaozhi yang membungkus JSON-RPC dalam envelope `{ session_id, type: "mcp", payload }`
- **Tool**: Fungsi yang diekspos oleh perangkat Xiaozhi (contoh: `self.get_device_status`, `self.audio_speaker.set_volume`)
- **User_Only_Tool**: Tool khusus yang hanya tersedia saat parameter `withUserTools` aktif
- **Session**: Koneksi aktif antara Bridge dan Xiaozhi_Device yang diidentifikasi oleh `session_id`
- **Transport_Layer**: Lapisan komunikasi (WebSocket atau MQTT) antara Bridge dan Xiaozhi_Device
- **Tool_Registry**: Daftar tool yang tersedia dari Xiaozhi_Device yang di-cache oleh Bridge

## Requirements

### Requirement 1: Koneksi ke Xiaozhi Device

**User Story:** Sebagai pengguna, saya ingin Bridge dapat terhubung ke perangkat Xiaozhi ESP32, sehingga Bridge dapat berkomunikasi dengan perangkat tersebut.

#### Acceptance Criteria

1. WHEN a connection request is initiated, THE Bridge SHALL establish a WebSocket connection to the Xiaozhi_Device at the configured endpoint within 10 seconds
2. WHEN the Xiaozhi_Device sends a Hello message with `features.mcp=true`, THE Bridge SHALL proceed with MCP initialization by sending an `initialize` request
3. WHEN the MCP initialization response is received with a valid JSON_RPC result (no `error` field), THE Bridge SHALL mark the Session as active and ready for tool operations
4. IF the WebSocket connection fails, THEN THE Bridge SHALL retry the connection up to 3 times with exponential backoff starting at 1 second (1s, 2s, 4s)
5. IF all 3 connection retry attempts are exhausted, THEN THE Bridge SHALL log an error with the device endpoint and report the device as unreachable
6. IF the Xiaozhi_Device Hello message does not contain `features.mcp=true`, THEN THE Bridge SHALL log an error and terminate the connection attempt
7. IF no Hello message is received from the Xiaozhi_Device within 15 seconds after WebSocket connection is established, THEN THE Bridge SHALL log a timeout error and close the connection
8. WHERE MQTT transport is configured, THE Bridge SHALL connect via MQTT instead of WebSocket using the configured broker address and topic, and follow the same Hello and initialization sequence

### Requirement 2: Tool Discovery dan Registry

**User Story:** Sebagai pengguna, saya ingin Bridge dapat menemukan semua tool yang tersedia di perangkat Xiaozhi, sehingga tool tersebut dapat digunakan oleh OpenClaw.

#### Acceptance Criteria

1. WHEN the Session becomes active, THE Bridge SHALL send a `tools/list` request to the Xiaozhi_Device to discover available tools within 10 seconds of session activation
2. WHEN the `tools/list` response contains a `nextCursor`, THE Bridge SHALL send subsequent `tools/list` requests with the cursor until all tools are retrieved, up to a maximum of 50 paginated requests
3. THE Bridge SHALL store all discovered tools in the Tool_Registry with their names, descriptions, and input schemas
4. WHEN a `tools/list` request includes `withUserTools=true`, THE Bridge SHALL include User_Only_Tool entries in the Tool_Registry
5. IF the `tools/list` request fails after 3 retry attempts with exponential backoff starting at 1 second, THEN THE Bridge SHALL log the error with session_id and device identifier, mark the Tool_Registry as unavailable, and return an error response to OpenClaw_Agent on subsequent tool requests
6. WHEN a tool notification is received from the Xiaozhi_Device indicating tool changes, THE Bridge SHALL refresh the Tool_Registry by re-executing tool discovery while continuing to serve the previously discovered tools until the new discovery completes
7. IF a paginated `tools/list` request fails mid-sequence, THEN THE Bridge SHALL discard the partial results from that discovery attempt and retain the previously known Tool_Registry state
8. IF a `tools/list` request does not receive a response within 10 seconds, THEN THE Bridge SHALL treat the request as failed and apply the retry logic

### Requirement 3: Ekspos Tool ke OpenClaw sebagai MCP Server

**User Story:** Sebagai pengguna, saya ingin Bridge mengekspos tool Xiaozhi ke OpenClaw melalui MCP, sehingga OpenClaw dapat memanggil tool perangkat secara langsung.

#### Acceptance Criteria

1. THE Bridge SHALL expose an MCP server interface that OpenClaw_Agent can connect to via stdio or HTTP transport
2. WHEN OpenClaw_Agent sends a `tools/list` request to the Bridge, THE Bridge SHALL respond with all tools from the Tool_Registry in standard MCP format within 1 second
3. WHEN OpenClaw_Agent sends a `tools/call` request, THE Bridge SHALL translate the request into Xiaozhi_Message format and forward it to the Xiaozhi_Device
4. WHEN the Xiaozhi_Device responds to a `tools/call`, THE Bridge SHALL translate the response back to standard MCP format and return it to OpenClaw_Agent
5. THE Bridge SHALL preserve the original tool names, descriptions, and input schemas when exposing tools to OpenClaw_Agent
6. IF the Xiaozhi_Device is disconnected while OpenClaw_Agent sends a `tools/call` request, THEN THE Bridge SHALL return an MCP error response with JSON-RPC error code -32603 (Internal error) indicating the device is unavailable
7. IF OpenClaw_Agent sends a `tools/call` request for a tool name that does not exist in the Tool_Registry, THEN THE Bridge SHALL return a JSON-RPC error response with code -32601 (Method not found) indicating the tool is unknown
8. IF the Tool_Registry is marked as unavailable, THEN THE Bridge SHALL return a JSON-RPC error response with code -32603 (Internal error) to any `tools/list` or `tools/call` request from OpenClaw_Agent

### Requirement 4: Translasi Protokol

**User Story:** Sebagai pengguna, saya ingin Bridge menangani perbedaan format protokol antara Xiaozhi dan OpenClaw, sehingga komunikasi berjalan transparan.

#### Acceptance Criteria

1. WHEN translating a request from OpenClaw_Agent to Xiaozhi_Device, THE Bridge SHALL wrap the JSON_RPC payload in a Xiaozhi_Message envelope with the active `session_id` and `type: "mcp"`
2. WHEN translating a response from Xiaozhi_Device to OpenClaw_Agent, THE Bridge SHALL extract the JSON_RPC payload from the Xiaozhi_Message envelope and return it as a standard JSON-RPC 2.0 response to OpenClaw_Agent
3. THE Bridge SHALL maintain a mapping between OpenClaw request IDs and Xiaozhi JSON_RPC request IDs to correlate responses, supporting up to 100 concurrent pending requests
4. WHEN the Xiaozhi_Device sends a JSON-RPC message without an `id` field (notification), THE Bridge SHALL forward the notification to OpenClaw_Agent as an MCP notification
5. IF a Xiaozhi_Message contains an invalid or malformed JSON_RPC payload, THEN THE Bridge SHALL log the error and return a JSON-RPC error response with code -32700 (Parse error)
6. IF a pending request does not receive a corresponding response from Xiaozhi_Device within 30 seconds, THEN THE Bridge SHALL remove the request from the mapping and return a JSON-RPC error response with code -32603 (Internal error) indicating a timeout to OpenClaw_Agent
7. IF the Bridge receives a response from Xiaozhi_Device with a request ID that does not match any pending request in the mapping, THEN THE Bridge SHALL log the unmatched response at WARN level and discard it

### Requirement 5: Manajemen Session

**User Story:** Sebagai pengguna, saya ingin Bridge mengelola session dengan benar, sehingga koneksi tetap stabil dan dapat dipulihkan dari gangguan.

#### Acceptance Criteria

1. THE Bridge SHALL generate and maintain a unique `session_id` (UUID v4 format) for each connection to a Xiaozhi_Device, ensuring no two concurrent Sessions share the same identifier
2. WHEN the WebSocket connection is unexpectedly closed, THE Bridge SHALL attempt to reconnect using the retry strategy defined in Requirement 1 (up to 3 retries with exponential backoff) within a maximum window of 30 seconds
3. WHILE the Session is being re-established, THE Bridge SHALL queue incoming requests from OpenClaw_Agent up to a maximum of 50 requests and process them in FIFO order after successful reconnection
4. IF the Session cannot be re-established within 30 seconds, THEN THE Bridge SHALL return an MCP error response to OpenClaw_Agent for each queued request indicating the device is unavailable, and discard all queued requests
5. WHEN multiple Xiaozhi_Devices are configured, THE Bridge SHALL maintain separate Sessions for each device with independent Tool_Registries and independent reconnection states
6. IF the WebSocket connection is unexpectedly closed while a `tools/call` request is in-flight (sent to Xiaozhi_Device but no response received), THEN THE Bridge SHALL return an MCP error response to OpenClaw_Agent indicating the request was interrupted due to connection loss
7. IF the request queue reaches its maximum capacity of 50 during Session re-establishment, THEN THE Bridge SHALL reject new incoming requests from OpenClaw_Agent with an MCP error response indicating the device is temporarily unavailable

### Requirement 6: Konfigurasi dan Startup

**User Story:** Sebagai pengguna, saya ingin Bridge dapat dikonfigurasi dengan mudah, sehingga saya dapat menghubungkan perangkat dan agen sesuai kebutuhan.

#### Acceptance Criteria

1. THE Bridge SHALL read configuration from a JSON or YAML file specifying device endpoints, transport type, and OpenClaw connection settings
2. THE Bridge SHALL search for the configuration file in the following order: path specified via `--config` CLI argument, `./config.json` in the current working directory, `./config.yaml` in the current working directory
3. WHEN the Bridge starts, THE Bridge SHALL validate the configuration file and exit with a non-zero exit code and descriptive error message for missing or invalid fields
4. THE Bridge SHALL support configuration of multiple Xiaozhi_Device endpoints (up to 10 devices) in a single configuration file
5. WHERE environment variables with prefix `XIAOZHI_BRIDGE_` are provided, THE Bridge SHALL use environment variable values to override corresponding configuration file values (e.g., `XIAOZHI_BRIDGE_LOG_LEVEL` overrides `logLevel`)
6. IF the configuration file is not found at any of the searched paths, THEN THE Bridge SHALL exit with exit code 1 and a descriptive error message listing all paths that were searched
7. IF the configuration file contains syntactically invalid JSON or YAML, THEN THE Bridge SHALL exit with exit code 1 and log the parse error with line number if available

### Requirement 7: Logging dan Observability

**User Story:** Sebagai pengguna, saya ingin Bridge menyediakan log yang informatif, sehingga saya dapat memantau dan men-debug komunikasi antara perangkat dan agen.

#### Acceptance Criteria

1. THE Bridge SHALL log all connection events (connect, disconnect, reconnect) with ISO 8601 timestamps, device identifiers, and session_id to standard output in a structured format including level, timestamp, and message fields
2. THE Bridge SHALL log all tool calls at INFO level including tool name, request ID, execution result status (success or failure), and duration in milliseconds
3. THE Bridge SHALL log full JSON_RPC payloads at DEBUG level, truncating entries that exceed 10,000 characters with a truncation indicator
4. WHEN an error occurs, THE Bridge SHALL log the error at ERROR level with context including session_id, tool name, error code, and error message
5. THE Bridge SHALL support configurable log levels (DEBUG, INFO, WARN, ERROR) via configuration file or environment variable, defaulting to INFO when no level is configured
6. IF the configured log level is invalid, THEN THE Bridge SHALL fall back to INFO level and log a warning indicating the invalid configuration value

### Requirement 8: Serialisasi dan Parsing Pesan

**User Story:** Sebagai pengguna, saya ingin Bridge dapat mem-parse dan men-serialize pesan dengan benar, sehingga tidak ada data yang hilang atau rusak dalam komunikasi.

#### Acceptance Criteria

1. WHEN a Xiaozhi_Message is received, THE Bridge SHALL parse the JSON envelope and extract the `session_id`, `type`, and `payload` fields
2. WHEN constructing a Xiaozhi_Message, THE Bridge SHALL serialize the message as valid JSON with all required fields (`session_id`, `type`, `payload`)
3. THE Bridge SHALL preserve round-trip fidelity such that parsing a valid JSON_RPC payload and re-serializing it produces a semantically equivalent object (identical keys, values, and nesting structure, independent of key order or whitespace)
4. IF a received message is not valid JSON, THEN THE Bridge SHALL log up to the first 1024 characters of the raw message content at DEBUG level and discard the message
5. THE Bridge SHALL handle UTF-8 encoded messages including multi-byte characters (up to 4-byte sequences) by preserving all string values byte-for-byte through parse and serialize operations
6. IF a received message is valid JSON but is missing any of the required fields (`session_id`, `type`, or `payload`), THEN THE Bridge SHALL log an error indicating the missing field names and discard the message
7. IF a received message exceeds 1 MB in size, THEN THE Bridge SHALL discard the message and log a warning indicating the message size exceeded the maximum allowed limit

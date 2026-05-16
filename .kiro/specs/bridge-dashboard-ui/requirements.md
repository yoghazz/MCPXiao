# Requirements Document

## Introduction

Dokumen ini mendefinisikan kebutuhan untuk fitur Web Dashboard UI pada Xiaozhi-OpenClaw Bridge. Dashboard ini menyediakan antarmuka web ringan yang memungkinkan pengguna memantau status perangkat, menjelajahi tool yang tersedia, melihat log secara real-time, menjalankan tool secara manual untuk debugging, dan melihat konfigurasi bridge yang sedang berjalan. Dashboard di-serve langsung dari proses Node.js bridge yang sudah ada melalui endpoint HTTP Express, menggunakan React + Vite untuk frontend dan Tailwind CSS untuk styling.

## Glossary

- **Dashboard**: Antarmuka web yang menyediakan monitoring dan kontrol untuk Xiaozhi-OpenClaw Bridge
- **Dashboard_Server**: Komponen Express HTTP server yang melayani file statis frontend dan menyediakan REST API serta WebSocket endpoint untuk Dashboard
- **Dashboard_Client**: Aplikasi React frontend yang berjalan di browser pengguna
- **Device_Card**: Komponen UI yang menampilkan informasi status satu perangkat Xiaozhi yang terhubung
- **Tool_Browser**: Komponen UI yang menampilkan daftar tool yang ditemukan dari perangkat beserta nama, deskripsi, dan input schema
- **Log_Viewer**: Komponen UI yang menampilkan log bridge secara real-time melalui streaming WebSocket
- **Tool_Invoker**: Komponen UI yang memungkinkan pengguna memanggil tool secara manual dengan argumen kustom
- **Config_Viewer**: Komponen UI yang menampilkan konfigurasi bridge yang sedang aktif
- **Dashboard_WebSocket**: Koneksi WebSocket antara Dashboard_Client dan Dashboard_Server untuk streaming data real-time (log dan status update)
- **Session_Snapshot**: Representasi JSON dari state session perangkat pada satu titik waktu, termasuk session_id, device_id, state, dan jumlah tool

## Requirements

### Requirement 1: Dashboard Server Integration

**User Story:** Sebagai pengguna, saya ingin Dashboard dapat diakses langsung dari proses bridge yang sudah berjalan, sehingga tidak perlu menjalankan server terpisah.

#### Acceptance Criteria

1. WHEN the Bridge starts with dashboard enabled in configuration, THE Dashboard_Server SHALL start an Express HTTP server on the configured port (default 3000) and serve the Dashboard_Client static files
2. WHEN a browser requests the root path `/` on the Dashboard_Server port, THE Dashboard_Server SHALL respond with the Dashboard_Client HTML entry point with HTTP status 200 within 1 second
3. THE Dashboard_Server SHALL expose a WebSocket endpoint at path `/ws` that pushes bridge event data to connected Dashboard_Client instances within 500 milliseconds of event occurrence, supporting up to 10 concurrent WebSocket connections
4. THE Dashboard_Server SHALL expose a REST API at path prefix `/api` for data queries and tool invocation, responding within 2 seconds per request
5. IF the dashboard is disabled in configuration, THEN THE Bridge SHALL operate without starting the Dashboard_Server, without opening the dashboard network port, and without loading dashboard route handlers
6. WHEN the Bridge shuts down, THE Dashboard_Server SHALL close all active WebSocket connections and stop the HTTP server gracefully within 5 seconds
7. WHERE the dashboard port conflicts with another service, THE Dashboard_Server SHALL log an error indicating the conflicting port number and fail to start without affecting Bridge MCP client/server operations
8. IF a browser requests a path that does not match any static file or API route, THEN THE Dashboard_Server SHALL respond with HTTP status 404

### Requirement 2: Device Status Overview

**User Story:** Sebagai pengguna, saya ingin melihat semua perangkat yang terhubung beserta statusnya, sehingga saya dapat memantau kesehatan koneksi secara real-time.

#### Acceptance Criteria

1. WHEN Dashboard_Client sends a request, THE Dashboard_Server SHALL respond to `GET /api/devices` with a JSON array of Session_Snapshot objects (each containing: device ID, device name, session ID, connection state, transport type, and tool count) for all configured devices within 2 seconds
2. THE Dashboard_Client SHALL display a Device_Card for each configured device showing: device ID, device name, session ID, connection state, transport type, and number of discovered tools
3. WHEN a device session state changes, THE Dashboard_Server SHALL broadcast the updated Session_Snapshot to all connected Dashboard_WebSocket clients within 1 second
4. THE Dashboard_Client SHALL visually distinguish device connection states using color indicators: green for ACTIVE, yellow for CONNECTING/HELLO_WAIT/INITIALIZING/RECONNECTING, and red for DISCONNECTED
5. WHEN Dashboard_Client receives a state update via Dashboard_WebSocket, THE Dashboard_Client SHALL update the corresponding Device_Card within 500 milliseconds without requiring a full page reload
6. THE Dashboard_Client SHALL display a summary header showing the total count of configured devices and the count of devices currently in ACTIVE state
7. WHEN Dashboard_Client establishes a connection, THE Dashboard_Client SHALL connect to the Dashboard_WebSocket endpoint at `/ws` to receive real-time Session_Snapshot updates
8. IF the Dashboard_WebSocket connection is lost, THEN THE Dashboard_Client SHALL attempt to reconnect up to 5 times with exponential backoff starting at 1 second, and display a connection-lost indicator to the user during disconnection
9. IF the `GET /api/devices` request fails or returns a non-200 status, THEN THE Dashboard_Client SHALL display an error indicator and retry the request after 5 seconds, up to 3 attempts

### Requirement 3: Tool Browser

**User Story:** Sebagai pengguna, saya ingin menjelajahi semua tool yang tersedia di setiap perangkat, sehingga saya dapat memahami kapabilitas perangkat.

#### Acceptance Criteria

1. WHEN a user selects a device in the Dashboard_Client, THE Dashboard_Server SHALL respond to `GET /api/devices/:deviceId/tools` with the complete list of tools from that device's Tool_Registry including name, description, and input schema within 2 seconds
2. THE Dashboard_Client SHALL display each tool with its name, description, and a collapsible section showing the JSON input schema with 2-space indentation and syntax highlighting
3. THE Dashboard_Client SHALL provide a search input that filters the displayed tools by case-insensitive substring match on name or description, updating results within 300 milliseconds of the last keystroke
4. WHEN the Tool_Registry for a device is refreshed, THE Dashboard_Server SHALL broadcast the updated tool list to connected Dashboard_WebSocket clients
5. IF the Tool_Registry for a device is in UNAVAILABLE state, THEN THE Dashboard_Client SHALL display a warning indicator on the device's tool section stating that tools are temporarily unavailable and disable the search input
6. IF a device has no discovered tools (Tool_Registry in EMPTY state), THEN THE Dashboard_Client SHALL display an informational message indicating no tools have been discovered
7. IF the `GET /api/devices/:deviceId/tools` request fails or does not respond within 10 seconds, THEN THE Dashboard_Client SHALL display an error message indicating the tool list could not be loaded and provide a retry action
8. IF the requested deviceId does not exist, THEN THE Dashboard_Server SHALL respond to `GET /api/devices/:deviceId/tools` with HTTP 404 status and an error message indicating the device was not found

### Requirement 4: Live Log Viewer

**User Story:** Sebagai pengguna, saya ingin melihat log bridge secara real-time, sehingga saya dapat men-debug masalah komunikasi antara perangkat dan agen.

#### Acceptance Criteria

1. WHEN Dashboard_Client subscribes to logs via Dashboard_WebSocket, THE Dashboard_Server SHALL stream all new log entries to the client within 2 seconds of log generation as structured JSON objects containing level, timestamp, message, and context fields
2. THE Dashboard_Client SHALL display log entries in a scrollable list with color-coded log levels: gray for DEBUG, the system default text color for INFO, orange for WARN, and red for ERROR
3. THE Dashboard_Client SHALL provide a log level filter that allows the user to show or hide entries by level (DEBUG, INFO, WARN, ERROR)
4. THE Dashboard_Client SHALL provide a text search input (maximum 200 characters) that filters displayed log entries by performing a case-insensitive substring match against the message field
5. THE Dashboard_Client SHALL retain a maximum of 1000 log entries in the browser, discarding the oldest entries when the limit is exceeded
6. WHEN the Dashboard_WebSocket connection is lost, THE Dashboard_Client SHALL display a reconnection indicator and attempt to reconnect with exponential backoff (1s, 2s, 4s, 8s, 16s) up to 5 attempts
7. IF all 5 reconnection attempts are exhausted, THEN THE Dashboard_Client SHALL display a persistent error indicator informing the user that the connection failed and provide a manual reconnect button
8. THE Dashboard_Client SHALL provide a button to clear all displayed log entries from the viewer
9. THE Dashboard_Client SHALL auto-scroll to the newest log entry unless the user has manually scrolled up; auto-scroll SHALL resume when the user scrolls back to the bottom of the log list

### Requirement 5: Manual Tool Invocation

**User Story:** Sebagai pengguna, saya ingin dapat memanggil tool secara manual dengan argumen kustom, sehingga saya dapat menguji dan men-debug tool perangkat.

#### Acceptance Criteria

1. WHEN a user selects a tool in the Tool_Browser, THE Dashboard_Client SHALL display the Tool_Invoker panel with a JSON editor pre-populated with the tool's input schema containing field names and types as placeholder structure
2. WHEN the user submits a tool invocation request, THE Dashboard_Client SHALL send a `POST /api/devices/:deviceId/tools/:toolName/invoke` request to the Dashboard_Server with the JSON arguments body
3. WHEN the Dashboard_Server receives a tool invocation request, THE Dashboard_Server SHALL forward the request to the target device via the existing SessionManager.sendRequest mechanism and return the response to the Dashboard_Client within the 30-second request timeout defined by the SessionManager
4. WHEN the Dashboard_Client receives a tool invocation response, THE Dashboard_Client SHALL display the response as formatted JSON including the result content or error message, with execution duration measured from request submission to response receipt displayed in milliseconds
5. IF the tool invocation fails due to device unavailability, THEN THE Dashboard_Client SHALL display the error message and the JSON-RPC error code returned by the Dashboard_Server
6. IF the JSON arguments provided by the user are not valid JSON, THEN THE Dashboard_Client SHALL display a validation error indicating the parse failure location before sending the request to the server
7. THE Dashboard_Client SHALL maintain a history of the last 20 tool invocations per session storing the tool name, device ID, JSON arguments, response, and timestamp, allowing the user to select a previous invocation to pre-populate the JSON editor with its arguments
8. IF the tool invocation request does not receive a response within 30 seconds, THEN THE Dashboard_Client SHALL display a timeout error indicating the device did not respond within the allowed duration

### Requirement 6: Configuration Viewer

**User Story:** Sebagai pengguna, saya ingin melihat konfigurasi bridge yang sedang aktif, sehingga saya dapat memverifikasi pengaturan tanpa membuka file konfigurasi.

#### Acceptance Criteria

1. WHEN Dashboard_Client requests configuration, THE Dashboard_Server SHALL respond to `GET /api/config` with the current BridgeConfig object in JSON format within 1 second
2. THE Dashboard_Client SHALL display the configuration in a structured, readable format with collapsible sections for devices, server settings, and logging settings
3. THE Dashboard_Server SHALL redact sensitive fields (endpoint URLs containing credentials, MQTT topic paths) from the configuration response by replacing password portions of URLs with `"***"` before sending to Dashboard_Client
4. THE Config_Viewer SHALL be read-only and not provide any mechanism to modify the running configuration
5. IF the `GET /api/config` request fails, THEN THE Dashboard_Client SHALL display an error message and provide a retry button

### Requirement 7: Dashboard Frontend Build dan Delivery

**User Story:** Sebagai developer, saya ingin frontend dashboard di-build dengan Vite dan React, sehingga development experience tetap modern dan performant.

#### Acceptance Criteria

1. THE Dashboard_Client SHALL be built as a React application using Vite as the build tool with TypeScript support
2. THE Dashboard_Client SHALL use Tailwind CSS for all styling without additional CSS frameworks
3. WHEN the frontend is built for production, THE Vite build process SHALL output static files (HTML, JS, and CSS assets) to a `dashboard/dist` directory that the Dashboard_Server serves
4. THE Dashboard_Client SHALL be a single-page application with client-side routing for navigation between Device Overview, Tool Browser, Log Viewer, and Configuration pages
5. WHEN a user navigates directly to a client-side route path (e.g., `/tools`, `/logs`), THE Dashboard_Server SHALL respond with the Dashboard_Client HTML entry point so that client-side routing handles the path resolution
6. THE Dashboard_Client SHALL be responsive on screen widths from 768px to 1920px, with no horizontal scrollbar and all interactive elements reachable without requiring horizontal scrolling at any supported width
7. THE Dashboard_Client SHALL load and display the initial device overview within 3 seconds when served from the same host (latency under 5ms) with the production build assets
8. THE Dashboard_Client production build total asset size (HTML, JS, and CSS combined) SHALL NOT exceed 1 MB uncompressed

### Requirement 8: Dashboard WebSocket Protocol

**User Story:** Sebagai developer, saya ingin protokol WebSocket dashboard terdefinisi dengan jelas, sehingga komunikasi real-time antara client dan server konsisten.

#### Acceptance Criteria

1. THE Dashboard_WebSocket SHALL use a JSON message format with fields: `type` (string identifying the message kind), `payload` (object containing message data), and `timestamp` (ISO 8601 string), with a maximum message size of 1 MB
2. WHEN Dashboard_Client connects via Dashboard_WebSocket, THE Dashboard_Server SHALL send an initial `connection_ack` message within 5 seconds containing the current state of all devices, where each device state includes `device_id`, `session_id`, `state` (matching SessionState enum values), and `tools_count`
3. WHEN any device Session transitions to a new SessionState, THE Dashboard_Server SHALL broadcast a message of type `device_state_changed` containing the `device_id`, `previous_state`, and `new_state`
4. WHEN a new log entry is produced by the Bridge, THE Dashboard_Server SHALL broadcast a message of type `log_entry` containing the log level, timestamp, message, and associated context fields
5. WHEN a device's Tool_Registry is refreshed with new tools, THE Dashboard_Server SHALL broadcast a message of type `tools_updated` containing the `device_id` and the updated list of tool names
6. IF a Dashboard_WebSocket message from the client contains invalid JSON, THEN THE Dashboard_Server SHALL send an error message of type `error` with a payload indicating the parse failure reason and continue the connection without disconnecting the client
7. THE Dashboard_Server SHALL support up to 10 simultaneous Dashboard_WebSocket connections
8. IF a Dashboard_Client attempts to connect when 10 connections are already active, THEN THE Dashboard_Server SHALL reject the connection and close the WebSocket with close code 1013 (Try Again Later)

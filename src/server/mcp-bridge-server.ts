import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  ListToolsRequestSchema,
  CallToolRequestSchema,
  ErrorCode,
  McpError,
} from '@modelcontextprotocol/sdk/types.js';
import type { ServerConfig } from '../types/index.js';
import { RegistryState, SessionState } from '../types/index.js';
import type { SessionManager } from '../session/session-manager.js';
import { Logger } from '../logging/logger.js';

/**
 * MCP Bridge Server that exposes device tools to OpenClaw.
 *
 * Aggregates tools from all connected device sessions and routes
 * tool calls to the correct device based on prefixed tool names.
 * Tool names are prefixed with `{deviceId}/` for multi-device disambiguation.
 */
export class McpBridgeServer {
  private readonly server: Server;
  private readonly sessions: Map<string, SessionManager>;
  private readonly config: ServerConfig;
  private readonly logger: Logger;
  private transport: StdioServerTransport | null = null;

  constructor(sessions: Map<string, SessionManager>, config: ServerConfig, logger?: Logger) {
    this.sessions = sessions;
    this.config = config;
    this.logger = logger ?? new Logger({ level: 'INFO' });

    this.server = new Server(
      {
        name: 'xiaozhi-openclaw-bridge',
        version: '0.1.0',
      },
      {
        capabilities: {
          tools: {},
        },
      },
    );

    this.registerHandlers();
  }

  /**
   * Start the MCP server with the configured transport.
   */
  async start(): Promise<void> {
    if (this.config.transport === 'stdio') {
      this.transport = new StdioServerTransport();
      await this.server.connect(this.transport);
      this.logger.info('MCP Bridge Server started', { transport: 'stdio' });
    } else if (this.config.transport === 'http') {
      // HTTP transport requires external HTTP server setup with SSE or StreamableHTTP.
      // For now, log that HTTP is not yet fully wired (requires express/http server).
      this.logger.warn('HTTP transport is configured but requires external HTTP server setup', {
        httpPort: this.config.httpPort,
      });
      throw new Error(
        `HTTP transport requires external HTTP server setup on port ${this.config.httpPort}`,
      );
    } else {
      throw new Error(`Unsupported server transport: ${this.config.transport}`);
    }
  }

  /**
   * Stop the MCP server and close the transport.
   */
  async stop(): Promise<void> {
    await this.server.close();
    this.transport = null;
    this.logger.info('MCP Bridge Server stopped');
  }

  /**
   * Register tools/list and tools/call handlers with the MCP SDK Server.
   */
  private registerHandlers(): void {
    this.server.setRequestHandler(ListToolsRequestSchema, async () => {
      return this.handleToolsList();
    });

    this.server.setRequestHandler(CallToolRequestSchema, async (request) => {
      return this.handleToolsCall(request);
    });
  }

  /**
   * Handle tools/list: aggregate tools from all device ToolRegistries,
   * prefixing each tool name with `{deviceId}/` for multi-device disambiguation.
   */
  private async handleToolsList(): Promise<{ tools: Array<{ name: string; description?: string; inputSchema: Record<string, unknown> }> }> {
    const tools: Array<{ name: string; description?: string; inputSchema: Record<string, unknown> }> = [];

    for (const [deviceId, session] of this.sessions) {
      const registry = session.getToolRegistry();
      const registryState = registry.getState();

      if (registryState === RegistryState.UNAVAILABLE) {
        this.logger.warn('Tool registry unavailable for device, skipping', { deviceId });
        continue;
      }

      if (registryState === RegistryState.EMPTY) {
        continue;
      }

      const deviceTools = registry.getTools();
      for (const tool of deviceTools) {
        tools.push({
          name: `${deviceId}/${tool.name}`,
          description: tool.description,
          inputSchema: tool.inputSchema,
        });
      }
    }

    return { tools };
  }

  /**
   * Handle tools/call: parse the prefixed tool name to extract deviceId and actual tool name,
   * route to the correct session, forward the request, and return the response.
   */
  private async handleToolsCall(request: {
    params: { name: string; arguments?: Record<string, unknown> };
  }): Promise<{ content: Array<{ type: string; text: string }>; isError?: boolean }> {
    const { name, arguments: args } = request.params;

    // Parse the prefixed tool name: "deviceId/toolName"
    const slashIndex = name.indexOf('/');
    if (slashIndex === -1) {
      throw new McpError(
        ErrorCode.MethodNotFound,
        `Method not found: ${name}. Tool names must be prefixed with deviceId/`,
      );
    }

    const deviceId = name.substring(0, slashIndex);
    const toolName = name.substring(slashIndex + 1);

    // Find the session for this device
    const session = this.sessions.get(deviceId);
    if (!session) {
      throw new McpError(ErrorCode.InternalError, `Device unavailable`);
    }

    // Check if device is connected
    const sessionState = session.getState();
    if (sessionState === SessionState.DISCONNECTED) {
      throw new McpError(ErrorCode.InternalError, `Device unavailable`);
    }

    // Check registry availability
    const registry = session.getToolRegistry();
    const registryState = registry.getState();
    if (registryState === RegistryState.UNAVAILABLE) {
      throw new McpError(
        ErrorCode.InternalError,
        `Tool registry unavailable for device ${deviceId}`,
      );
    }

    // Check if the tool exists in the registry
    const toolDef = registry.findTool(toolName);
    if (!toolDef) {
      throw new McpError(ErrorCode.MethodNotFound, `Method not found: ${toolName}`);
    }

    // Forward the request to the device via SessionManager
    try {
      const response = await session.sendRequest({
        jsonrpc: '2.0',
        id: 0, // SessionManager will assign its own internal ID
        method: `tools/call`,
        params: {
          name: toolName,
          ...(args !== undefined ? { arguments: args } : {}),
        },
      });

      if (response.error) {
        return {
          content: [{ type: 'text', text: response.error.message }],
          isError: true,
        };
      }

      // Return the result from the device
      const result = response.result as
        | { content?: Array<{ type: string; text: string }>; isError?: boolean }
        | undefined;

      if (result?.content) {
        return {
          content: result.content,
          isError: result.isError,
        };
      }

      // If the result doesn't have the expected structure, wrap it
      return {
        content: [{ type: 'text', text: JSON.stringify(result ?? null) }],
      };
    } catch (error) {
      const message = (error as Error).message;

      // Map known error messages to appropriate error codes
      if (message.includes('Device unavailable') || message.includes('connection lost')) {
        throw new McpError(ErrorCode.InternalError, 'Device unavailable');
      }
      if (message.includes('request queue full')) {
        throw new McpError(
          ErrorCode.InternalError,
          'Device temporarily unavailable: request queue full',
        );
      }
      if (message.includes('timeout')) {
        throw new McpError(
          ErrorCode.InternalError,
          'Request timeout: no response from device within 30s',
        );
      }

      throw new McpError(ErrorCode.InternalError, message);
    }
  }
}

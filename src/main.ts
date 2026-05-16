#!/usr/bin/env node

import { ConfigLoader } from './config/config-loader.js';
import { Logger } from './logging/logger.js';
import { SessionManager } from './session/session-manager.js';
import { McpBridgeServer } from './server/mcp-bridge-server.js';

/**
 * Parse the --config CLI argument from process.argv.
 * Returns the config file path if provided, or undefined.
 */
function parseCliArgs(argv: string[]): string | undefined {
  const configIndex = argv.indexOf('--config');
  if (configIndex !== -1 && configIndex + 1 < argv.length) {
    return argv[configIndex + 1];
  }
  return undefined;
}

/**
 * Main application entry point.
 * Loads configuration, initializes sessions for each device,
 * starts the MCP bridge server, and handles graceful shutdown.
 */
async function main(): Promise<void> {
  // Parse CLI arguments
  const cliConfigPath = parseCliArgs(process.argv);

  // Load and validate configuration
  const config = ConfigLoader.load(cliConfigPath);

  // Initialize logger with configured level
  const logger = new Logger(config.logging);

  logger.info('Xiaozhi-OpenClaw Bridge starting', {
    deviceCount: config.devices.length,
    serverTransport: config.server.transport,
    logLevel: config.logging.level,
  });

  // Create SessionManager instances for each configured device
  const sessions = new Map<string, SessionManager>();
  for (const deviceConfig of config.devices) {
    const session = new SessionManager(deviceConfig, logger);
    sessions.set(deviceConfig.id, session);
    logger.debug('Session created for device', {
      deviceId: deviceConfig.id,
      deviceName: deviceConfig.name,
      transport: deviceConfig.transport,
    });
  }

  // Create MCP Bridge Server with all sessions
  const server = new McpBridgeServer(sessions, config.server, logger);

  // Initialize all device connections (log errors but don't crash if one fails)
  for (const [deviceId, session] of sessions) {
    try {
      await session.initialize();
      logger.info('Device connected successfully', { deviceId });
    } catch (error) {
      logger.error('Failed to initialize device session', {
        deviceId,
        error: (error as Error).message,
      });
    }
  }

  // Start the MCP server
  await server.start();
  logger.info('MCP Bridge Server started');

  // Register graceful shutdown handlers
  const shutdown = async (signal: string): Promise<void> => {
    logger.info('Shutdown signal received', { signal });

    // Disconnect all sessions
    for (const [deviceId, session] of sessions) {
      try {
        await session.shutdown();
        logger.debug('Session shut down', { deviceId });
      } catch (error) {
        logger.error('Error shutting down session', {
          deviceId,
          error: (error as Error).message,
        });
      }
    }

    // Stop the MCP server
    try {
      await server.stop();
      logger.debug('MCP server stopped');
    } catch (error) {
      logger.error('Error stopping MCP server', {
        error: (error as Error).message,
      });
    }

    logger.info('Xiaozhi-OpenClaw Bridge shut down');
    process.exit(0);
  };

  process.on('SIGINT', () => { shutdown('SIGINT'); });
  process.on('SIGTERM', () => { shutdown('SIGTERM'); });
}

// Run the main function
main().catch((error) => {
  console.error('Fatal error:', (error as Error).message);
  process.exit(1);
});

export { parseCliArgs, main };

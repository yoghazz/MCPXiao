import { z } from 'zod';
import * as fs from 'node:fs';
import * as path from 'node:path';
import YAML from 'yaml';
import type { BridgeConfig } from '../types/index.js';

/**
 * Zod schema for a single device configuration.
 */
const DeviceConfigSchema = z.object({
  id: z.string().min(1, 'Device id must be a non-empty string'),
  name: z.string().min(1, 'Device name must be a non-empty string'),
  transport: z.enum(['websocket', 'mqtt']),
  endpoint: z.string().min(1, 'Device endpoint must be a non-empty string'),
  mqttTopic: z.string().optional(),
  withUserTools: z.boolean().optional(),
  connectionTimeout: z.number().positive().optional(),
  helloTimeout: z.number().positive().optional(),
}).refine(
  (data) => data.transport !== 'mqtt' || (data.mqttTopic !== undefined && data.mqttTopic.length > 0),
  { message: 'mqttTopic is required when transport is "mqtt"' }
);

/**
 * Zod schema for the MCP server configuration.
 */
const ServerConfigSchema = z.object({
  transport: z.enum(['stdio', 'http']),
  httpPort: z.number().int().positive().optional(),
}).refine(
  (data) => data.transport !== 'http' || (data.httpPort !== undefined && data.httpPort > 0),
  { message: 'httpPort is required when transport is "http"' }
);

/**
 * Zod schema for logging configuration.
 */
const LoggingConfigSchema = z.object({
  level: z.enum(['DEBUG', 'INFO', 'WARN', 'ERROR']),
});

/**
 * Zod schema for the top-level bridge configuration.
 */
const BridgeConfigSchema = z.object({
  devices: z.array(DeviceConfigSchema).min(1, 'At least one device must be configured').max(10, 'A maximum of 10 devices are supported'),
  server: ServerConfigSchema,
  logging: LoggingConfigSchema,
});

/**
 * ConfigLoader is responsible for loading and validating bridge configuration
 * from file (JSON or YAML) and applying environment variable overrides.
 */
export class ConfigLoader {
  /**
   * Load and validate configuration.
   *
   * Search order:
   * 1. CLI-specified path (cliConfigPath)
   * 2. ./config.json in the current working directory
   * 3. ./config.yaml in the current working directory
   *
   * Environment variables with prefix XIAOZHI_BRIDGE_ override file values.
   *
   * Exits with code 1 on:
   * - Missing configuration file
   * - Invalid JSON/YAML syntax
   * - Validation failure
   */
  static load(cliConfigPath?: string): BridgeConfig {
    const filePath = ConfigLoader.resolveConfigPath(cliConfigPath);
    const rawContent = ConfigLoader.readFile(filePath);
    const parsed = ConfigLoader.parseContent(rawContent, filePath);
    const withOverrides = ConfigLoader.applyEnvironmentOverrides(parsed);
    return ConfigLoader.validate(withOverrides);
  }

  /**
   * Validate a configuration object against the BridgeConfig schema.
   * Exits with code 1 and descriptive error on validation failure.
   */
  static validate(config: unknown): BridgeConfig {
    const result = BridgeConfigSchema.safeParse(config);
    if (!result.success) {
      const errors = result.error.issues
        .map((issue) => `  - ${issue.path.join('.')}: ${issue.message}`)
        .join('\n');
      console.error(`Configuration validation failed:\n${errors}`);
      process.exit(1);
    }
    return result.data as BridgeConfig;
  }

  /**
   * Resolve the configuration file path based on search order.
   */
  private static resolveConfigPath(cliConfigPath?: string): string {
    if (cliConfigPath) {
      const resolved = path.resolve(cliConfigPath);
      if (!fs.existsSync(resolved)) {
        console.error(`Configuration file not found: ${resolved}`);
        process.exit(1);
      }
      return resolved;
    }

    const searchPaths = [
      path.resolve('./config.json'),
      path.resolve('./config.yaml'),
    ];

    for (const candidate of searchPaths) {
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }

    console.error(
      `Configuration file not found. Searched paths:\n${searchPaths.map((p) => `  - ${p}`).join('\n')}`
    );
    process.exit(1);
  }

  /**
   * Read the configuration file content.
   */
  private static readFile(filePath: string): string {
    try {
      return fs.readFileSync(filePath, 'utf-8');
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error(`Failed to read configuration file "${filePath}": ${message}`);
      process.exit(1);
    }
  }

  /**
   * Parse file content as JSON or YAML based on file extension.
   */
  private static parseContent(content: string, filePath: string): unknown {
    const ext = path.extname(filePath).toLowerCase();

    if (ext === '.json') {
      try {
        return JSON.parse(content);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        console.error(`Invalid JSON in configuration file "${filePath}": ${message}`);
        process.exit(1);
      }
    }

    if (ext === '.yaml' || ext === '.yml') {
      try {
        return YAML.parse(content);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        console.error(`Invalid YAML in configuration file "${filePath}": ${message}`);
        process.exit(1);
      }
    }

    // Default: try JSON first, then YAML
    try {
      return JSON.parse(content);
    } catch {
      try {
        return YAML.parse(content);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        console.error(`Failed to parse configuration file "${filePath}": ${message}`);
        process.exit(1);
      }
    }
  }

  /**
   * Apply environment variable overrides with XIAOZHI_BRIDGE_ prefix.
   *
   * Mapping:
   * - XIAOZHI_BRIDGE_LOG_LEVEL → logging.level
   * - XIAOZHI_BRIDGE_SERVER_TRANSPORT → server.transport
   * - XIAOZHI_BRIDGE_SERVER_HTTP_PORT → server.httpPort
   */
  private static applyEnvironmentOverrides(config: unknown): unknown {
    if (typeof config !== 'object' || config === null) {
      return config;
    }

    const result = { ...(config as Record<string, unknown>) };

    // Override logging.level
    const logLevel = process.env['XIAOZHI_BRIDGE_LOG_LEVEL'];
    if (logLevel !== undefined) {
      if (!result['logging'] || typeof result['logging'] !== 'object') {
        result['logging'] = {};
      }
      (result['logging'] as Record<string, unknown>)['level'] = logLevel;
    }

    // Override server.transport
    const serverTransport = process.env['XIAOZHI_BRIDGE_SERVER_TRANSPORT'];
    if (serverTransport !== undefined) {
      if (!result['server'] || typeof result['server'] !== 'object') {
        result['server'] = {};
      }
      (result['server'] as Record<string, unknown>)['transport'] = serverTransport;
    }

    // Override server.httpPort
    const httpPort = process.env['XIAOZHI_BRIDGE_SERVER_HTTP_PORT'];
    if (httpPort !== undefined) {
      if (!result['server'] || typeof result['server'] !== 'object') {
        result['server'] = {};
      }
      const parsed = parseInt(httpPort, 10);
      if (!isNaN(parsed)) {
        (result['server'] as Record<string, unknown>)['httpPort'] = parsed;
      }
    }

    return result;
  }
}

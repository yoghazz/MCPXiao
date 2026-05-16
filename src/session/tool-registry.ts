import { ToolDefinition, RegistryState } from '../types/index.js';

/**
 * Caches discovered tools from a Xiaozhi device.
 * Manages tool storage and registry state transitions.
 */
export class ToolRegistry {
  private tools: ToolDefinition[] = [];
  private state: RegistryState = RegistryState.EMPTY;

  /**
   * Returns all tools currently stored in the registry.
   */
  getTools(): ToolDefinition[] {
    return [...this.tools];
  }

  /**
   * Replaces the current tool list with the provided tools.
   * Automatically sets state to AVAILABLE if tools are provided,
   * or EMPTY if an empty array is provided.
   */
  setTools(tools: ToolDefinition[]): void {
    this.tools = [...tools];
    this.state = tools.length > 0 ? RegistryState.AVAILABLE : RegistryState.EMPTY;
  }

  /**
   * Finds a tool by name.
   * Returns undefined if no tool with the given name exists.
   */
  findTool(name: string): ToolDefinition | undefined {
    return this.tools.find((tool) => tool.name === name);
  }

  /**
   * Clears all tools and resets state to EMPTY.
   */
  clear(): void {
    this.tools = [];
    this.state = RegistryState.EMPTY;
  }

  /**
   * Returns the current registry state.
   */
  getState(): RegistryState {
    return this.state;
  }

  /**
   * Sets the registry state explicitly.
   * Used for transitions like REFRESHING or UNAVAILABLE.
   */
  setState(state: RegistryState): void {
    this.state = state;
  }
}

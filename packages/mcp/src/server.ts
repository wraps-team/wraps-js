import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { MCPConfig } from './config.ts';
import { registerAllTools } from './tools/index.ts';
import { packageVersion } from './version.ts';

export function createServer(config: MCPConfig): McpServer {
  const server = new McpServer({
    name: '@wraps.dev/mcp',
    version: packageVersion(),
  });
  registerAllTools(server, config);
  return server;
}

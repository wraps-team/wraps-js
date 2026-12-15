import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import type { MCPConfig } from './config.ts';
import { TEMPLATE_EDITOR_TOOLS } from './editor-tools.ts';
import { toHostedText } from './hosted-text.ts';
import { registerApiTools } from './tools/api-tools.ts';
import { packageVersion } from './version.ts';
import type { WrapsApiTarget } from './wraps-auth.ts';

export type { TemplateEditorTool } from './editor-tools.ts';
export type { WrapsApiCredentialSource, WrapsApiTarget } from './wraps-auth.ts';
export { TEMPLATE_EDITOR_TOOLS, WebStandardStreamableHTTPServerTransport };

/** A zod schema as far as this module needs it: it can carry a description and be re-described. */
interface DescribableSchema {
  description?: string;
  describe(description: string): unknown;
}

function isDescribable(value: unknown): value is DescribableSchema {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { describe?: unknown }).describe === 'function'
  );
}

/** Rewrite the description of each top-level field of a raw zod shape. Other shapes pass through. */
function hostedShape(shape: unknown): unknown {
  if (typeof shape !== 'object' || shape === null || Array.isArray(shape)) {
    return shape;
  }
  const entries = Object.entries(shape);
  if (!entries.every(([, field]) => isDescribable(field))) {
    return shape;
  }
  const out: Record<string, unknown> = {};
  for (const [key, field] of entries) {
    const schema = field as DescribableSchema;
    const text = schema.description;
    const rewritten = typeof text === 'string' ? toHostedText(text) : undefined;
    out[key] = text !== undefined && rewritten !== text ? schema.describe(rewritten ?? '') : field;
  }
  return out;
}

/**
 * Make `server.registerTool` pass each tool's description, and the descriptions of its input
 * fields, through `toHostedText`. The tool files stay as they are, and stdio never calls this.
 */
function useHostedText(server: McpServer): void {
  const original = server.registerTool.bind(server) as (
    name: string,
    config: Record<string, unknown>,
    cb: unknown
  ) => unknown;
  (server as unknown as { registerTool: typeof original }).registerTool = (name, config, cb) => {
    const next: Record<string, unknown> = { ...config };
    if (typeof next.description === 'string') {
      next.description = toHostedText(next.description);
    }
    if (next.inputSchema !== undefined) {
      next.inputSchema = hostedShape(next.inputSchema);
    }
    return original(name, next, cb);
  };
}

/** The config an API-backed tool reads. AWS-only fields are inert: `aws` always rejects. */
function hostedConfig(target: WrapsApiTarget, fetchImpl: typeof fetch | undefined): MCPConfig {
  return {
    api: { ...target, source: 'hosted', fetch: fetchImpl ?? target.fetch },
    aws: () =>
      Promise.reject(new Error('AWS access is not available on the hosted Wraps MCP server.')),
    historyTableName: '',
    writeEnabled: true,
    fromEmail: undefined,
    configurationSetName: undefined,
    allowedRecipients: [],
    allowedRecipientDomains: [],
    maxRecipients: 0,
    allowFromOverride: false,
    agentId: undefined,
    enforcerFunction: undefined,
    enforcedMode: false,
  };
}

/**
 * Build an MCP server exposing the hosted API-backed tools for one caller.
 *
 * The server holds the caller's credential in `target` and nothing else: it registers only the
 * tools that call the Wraps API, leaves out the agent tools that add capability
 * (`approve_agent_approval`, `create_agent` and `set_agent_policy`; `kill_agent`,
 * `reject_agent_approval` and the read-only `list_agents` and `list_agent_approvals` stay), and
 * words every description for a remote caller. Build one per request.
 *
 * @param target - Where the API lives and the credential for this caller. Its `source` is
 *   forced to `'hosted'`.
 * @param options.fetch - The `fetch` to call the API with (in-process or test use). Defaults to
 *   `target.fetch`, then the global `fetch`.
 * @param options.excludeTools - Tool names to leave out. They are never registered, so `tools/list`
 *   omits them and a call is an unknown tool. `TEMPLATE_EDITOR_TOOLS` names the template editor tools.
 * @returns A server with its tools registered, not yet connected to a transport.
 * @throws Error If a tool registration fails. API failures never throw: they come back as tool errors.
 *
 * @example
 * ```ts
 * const server = createApiToolServer({
 *   token: apiKey,
 *   tokenType: 'api-key',
 *   apiBase: 'https://api.wraps.dev',
 *   source: 'hosted',
 * });
 * await server.connect(transport);
 * ```
 */
export function createApiToolServer(
  target: WrapsApiTarget,
  options?: { fetch?: typeof fetch; excludeTools?: readonly string[] }
): McpServer {
  const server = new McpServer({ name: '@wraps.dev/mcp-hosted', version: packageVersion() });
  useHostedText(server);
  registerApiTools(server, hostedConfig(target, options?.fetch), {
    hosted: true,
    excludeTools: options?.excludeTools,
  });
  return server;
}

/**
 * Serve one stateless Streamable HTTP request (JSON responses, no sessions).
 *
 * Creates a server and a transport for this request, answers it, and closes both, so nothing
 * is shared between requests.
 *
 * @param request - The incoming Web Standard `Request`.
 * @param target - The caller's API target, as for `createApiToolServer`.
 * @param options.fetch - The `fetch` to call the API with. Defaults to `target.fetch`, then the
 *   global `fetch`.
 * @param options.parsedBody - The JSON body, when the caller has already consumed `request`.
 * @param options.excludeTools - Tool names to leave out, as for `createApiToolServer`.
 * @returns The MCP response. Protocol errors (for example a missing `Accept` header) are
 *   returned as responses, not thrown.
 * @throws Error If the transport or server fails unexpectedly. Both are closed first.
 *
 * @example
 * ```ts
 * app.post('/mcp', async (c) =>
 *   handleHostedMcpRequest(c.req.raw, target, { parsedBody: await c.req.json() })
 * );
 * ```
 */
export async function handleHostedMcpRequest(
  request: Request,
  target: WrapsApiTarget,
  options?: { fetch?: typeof fetch; parsedBody?: unknown; excludeTools?: readonly string[] }
): Promise<Response> {
  const server = createApiToolServer(target, {
    fetch: options?.fetch,
    excludeTools: options?.excludeTools,
  });
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  try {
    await server.connect(transport);
    return await transport.handleRequest(request, { parsedBody: options?.parsedBody });
  } finally {
    await transport.close();
    await server.close();
  }
}

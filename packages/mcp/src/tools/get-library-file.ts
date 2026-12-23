import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { apiRequest, textResult } from '../api-client.ts';
import type { MCPConfig } from '../config.ts';
import { requireApi } from '../config.ts';

/** GET /v1/templates/library/file?path=. 404 when the library has no file at that path. */
type LibraryFile = {
  path: string;
  source: string;
  sourceHash: string;
  version: number;
  updatedAt: string;
  lastEditedFrom: string | null;
};

const GetLibraryFileInputSchema = {
  path: z
    .string()
    .min(1)
    .max(256)
    .describe('Path of the file, from list_library_files, for example components/footer.tsx.'),
};

const GetLibraryFileOutputSchema = {
  path: z.string().describe("Path relative to the project's wraps/ directory."),
  source: z.string().describe('The whole source of the file.'),
  sourceHash: z.string().describe('Send this as ifMatch in put_library_file.'),
  version: z.number().describe('Starts at 1 and goes up with each change.'),
  updatedAt: z.string().describe('ISO 8601.'),
  lastEditedFrom: z
    .string()
    .nullable()
    .describe('cli (the Wraps CLI), api (an API key) or dashboard (a signed-in session).'),
};

/**
 * Register `get_library_file`, which calls `GET /v1/templates/library/file`.
 *
 * @param server - The MCP server to register the tool on.
 * @param config - Holds the Wraps API credential.
 * @returns Nothing. A call to the tool returns the file with its source and sourceHash.
 * @throws If the server already has a tool of this name. A failed API call does not throw: it
 *   comes back as a tool result with `isError`.
 * @example
 * registerGetLibraryFile(server, config);
 * await client.callTool({ name: 'get_library_file', arguments: { path: 'components/footer.tsx' } });
 */
export function registerGetLibraryFile(server: McpServer, config: MCPConfig): void {
  server.registerTool(
    'get_library_file',
    {
      description:
        'Read one file of the template library (the shared files that email templates import): its whole source and its sourceHash. Read a file before you change it with put_library_file, and send that sourceHash as ifMatch. Take path from list_library_files; a path with no file answers not found. Pagination: not paginated. Truncation: none; the whole source is returned. This feature is a preview and needs your organization in the template-editor rollout; outside it the API answers 404 (not found).',
      inputSchema: GetLibraryFileInputSchema,
      outputSchema: GetLibraryFileOutputSchema,
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async ({ path }) => {
      const resolved = requireApi(config);
      if (!resolved.ok) {
        return resolved.error;
      }
      const res = await apiRequest<LibraryFile>(resolved.api, {
        method: 'GET',
        path: '/v1/templates/library/file',
        query: { path },
      });
      if (!res.ok) {
        return res.error;
      }
      const { path: name, source, sourceHash, version, updatedAt, lastEditedFrom } = res.data;
      return textResult(
        `Library file ${name}, version ${version}, sourceHash ${sourceHash}. Send that sourceHash as ifMatch to put_library_file.`,
        { path: name, source, sourceHash, version, updatedAt, lastEditedFrom }
      );
    }
  );
}

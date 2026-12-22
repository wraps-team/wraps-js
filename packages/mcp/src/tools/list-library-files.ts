import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { apiRequest, textResult } from '../api-client.ts';
import type { MCPConfig } from '../config.ts';
import { requireApi } from '../config.ts';

/** GET /v1/templates/library. The files come without their source. */
type LibraryListing = {
  files: {
    path: string;
    sourceHash: string;
    version: number;
    updatedAt: string;
    lastEditedFrom: string | null;
    usedBy: number;
  }[];
};

const ListLibraryFilesOutputSchema = {
  files: z.array(
    z.object({
      path: z.string().describe("Path relative to the project's wraps/ directory."),
      sourceHash: z.string().describe('Hash of the stored source.'),
      version: z.number().describe('Starts at 1 and goes up with each change.'),
      updatedAt: z.string().describe('ISO 8601.'),
      lastEditedFrom: z
        .string()
        .nullable()
        .describe('cli (the Wraps CLI), api (an API key) or dashboard (a signed-in session).'),
      usedBy: z
        .number()
        .describe(
          'Templates whose last compile imported this file. Open drafts and templates whose imports are unknown are not counted, so 0 does not prove the file is unused.'
        ),
    })
  ),
  count: z.number().describe('Number of files returned, which is every file in the library.'),
};

/**
 * Register `list_library_files`, which calls `GET /v1/templates/library`.
 *
 * @param server - The MCP server to register the tool on.
 * @param config - Holds the Wraps API credential.
 * @returns Nothing. A call to the tool returns `{ files, count }`.
 * @throws If the server already has a tool of this name. A failed API call does not throw: it
 *   comes back as a tool result with `isError`.
 * @example
 * registerListLibraryFiles(server, config);
 * await client.callTool({ name: 'list_library_files', arguments: {} });
 */
export function registerListLibraryFiles(server: McpServer, config: MCPConfig): void {
  server.registerTool(
    'list_library_files',
    {
      description:
        "List the organization's template library: the shared component and helper files that email templates import. Each entry has path, sourceHash, version, updatedAt, lastEditedFrom and usedBy (how many templates imported the file when they were last compiled), without the source: read that with get_library_file. Pagination: none. The API returns every file in one response. Truncation: none. This feature is a preview and needs your organization in the template-editor rollout; outside it the API answers 404 (not found).",
      inputSchema: {},
      outputSchema: ListLibraryFilesOutputSchema,
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async () => {
      const resolved = requireApi(config);
      if (!resolved.ok) {
        return resolved.error;
      }
      const res = await apiRequest<LibraryListing>(resolved.api, {
        method: 'GET',
        path: '/v1/templates/library',
      });
      if (!res.ok) {
        return res.error;
      }
      const files = res.data.files.map(
        ({ path, sourceHash, version, updatedAt, lastEditedFrom, usedBy }) => ({
          path,
          sourceHash,
          version,
          updatedAt,
          lastEditedFrom,
          usedBy,
        })
      );
      return textResult(`Found ${files.length} library file${files.length === 1 ? '' : 's'}.`, {
        files,
        count: files.length,
      });
    }
  );
}

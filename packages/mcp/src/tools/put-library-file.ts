import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { apiRequest, textResult } from '../api-client.ts';
import type { MCPConfig, ToolError } from '../config.ts';
import { requireApi } from '../config.ts';
import { requireWrite } from '../tool-guards.ts';

/** PUT /v1/templates/library/file. 409 when ifMatch does not match what is stored. */
type PutResult = {
  path: string;
  sourceHash: string;
  version: number;
  created: boolean;
  unchanged: boolean;
};

const CONFLICT_ADVICE =
  'This call wrote nothing. Call get_library_file for this path, reapply your edit to the source it returns, then call put_library_file with the whole new source and that sourceHash as ifMatch. If get_library_file answers not found, the file does not exist: send ifMatch "empty" to create it.';

/** Per `reason` of a 422 `library_full`. */
const FULL_ADVICE = {
  files:
    'This tool cannot delete files, so it cannot make room for a new one: change an existing file instead, or tell the user the library is full.',
  bytes: 'This tool cannot delete files: shorten a file, or tell the user the library is full.',
};

const PutLibraryFileInputSchema = {
  path: z
    .string()
    .min(1)
    .max(256)
    .describe(
      "Path relative to the project's wraps/ directory, for example components/footer.tsx. A new path must end in .ts or .tsx (not .d.ts); a .ts or .tsx file directly in templates/ must start with _ (any other is a template, not a library file)."
    ),
  source: z
    .string()
    .describe(
      'The whole new source of the file. It replaces what is stored. At most 512,000 characters; an organization has at most 200 library files and 2,000,000 characters in all.'
    ),
  ifMatch: z
    .string()
    .regex(/^(?:empty|[0-9a-f]{64})$/, {
      error: 'ifMatch must be the sourceHash from get_library_file, or "empty" to create the file.',
    })
    .describe(
      'Required. The sourceHash from get_library_file, to replace that content, or "empty" to create a file that does not exist yet.'
    ),
};

const PutLibraryFileOutputSchema = {
  path: z.string(),
  sourceHash: z
    .string()
    .describe('Hash of the stored source. Use it as ifMatch on your next write.'),
  version: z.number(),
  created: z.boolean().describe('True when this call created the file.'),
  unchanged: z
    .boolean()
    .describe('True when the stored source was already this, so nothing was written.'),
};

/** The API's own error text, then what to do about it. */
function withAdvice(error: ToolError, advice: string): ToolError {
  const [first] = error.content;
  return { isError: true, content: [{ type: 'text', text: `${first?.text} ${advice}` }] };
}

function explained(failure: { error: ToolError; status?: number; body?: unknown }): ToolError {
  if (failure.status === 409) {
    return withAdvice(failure.error, CONFLICT_ADVICE);
  }
  const body = failure.body as { error?: unknown; reason?: unknown } | undefined;
  if (body?.error === 'library_full') {
    return withAdvice(failure.error, FULL_ADVICE[body.reason === 'files' ? 'files' : 'bytes']);
  }
  return failure.error;
}

function summary(r: PutResult): string {
  if (r.unchanged) {
    return `No change: ${r.path} already holds this source (version ${r.version}).`;
  }
  const done = r.created
    ? `Created ${r.path} (version ${r.version})`
    : `Updated ${r.path} to version ${r.version}`;
  return `${done}. New sourceHash ${r.sourceHash}. No template was recompiled or republished.`;
}

/**
 * Register `put_library_file`, which calls `PUT /v1/templates/library/file`.
 *
 * @param server - The MCP server to register the tool on.
 * @param config - Holds the Wraps API credential and the write switch.
 * @returns Nothing. A call to the tool returns `{ path, sourceHash, version, created, unchanged }`.
 * @throws If the server already has a tool of this name. A refused or failed write does not
 *   throw: it comes back as a tool result with `isError`.
 * @example
 * registerPutLibraryFile(server, config);
 * await client.callTool({
 *   name: 'put_library_file',
 *   arguments: { path: 'components/footer.tsx', source, ifMatch: 'empty' },
 * });
 */
export function registerPutLibraryFile(server: McpServer, config: MCPConfig): void {
  server.registerTool(
    'put_library_file',
    {
      description:
        'Create or replace one file of the template library, the shared component and helper files that email templates import. Send the whole file: source replaces what is stored. ifMatch is required: the sourceHash from get_library_file to replace that content, or "empty" to create a file that does not exist yet. When ifMatch does not match, the write is refused with a conflict: read the file again, reapply your edit to the current source, and send its sourceHash. The write does not recompile or republish the templates that import the file: their compiled and published content stays as it was. Open drafts on those templates stay keepable and undoable as long as the new source parses and their imports stay within the engine limits. The API does not check that the source parses or compiles, so check a change on a template that imports the file: get_template_tree first (it names a file that does not parse), then render_template to see the result. A change also makes the bundleHash of those templates stale: read get_template_tree again before apply_template_ops. This tool cannot delete or rename a file. Needs write access. Requires WRAPS_WRITE_ENABLED=true. Pagination: not paginated; this returns a single record. Truncation: none. This feature is a preview and needs your organization in the template-editor rollout; outside it the API answers 404 (not found).',
      inputSchema: PutLibraryFileInputSchema,
      outputSchema: PutLibraryFileOutputSchema,
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    async ({ path, source, ifMatch }) => {
      const denied = requireWrite(config);
      if (denied) {
        return denied;
      }
      const resolved = requireApi(config);
      if (!resolved.ok) {
        return resolved.error;
      }
      // No `client` label: the route accepts only "cli" there.
      const res = await apiRequest<PutResult>(resolved.api, {
        method: 'PUT',
        path: '/v1/templates/library/file',
        body: { path, source, ifMatch },
      });
      if (!res.ok) {
        return explained(res);
      }
      const { path: written, sourceHash, version, created, unchanged } = res.data;
      return textResult(summary(res.data), {
        path: written,
        sourceHash,
        version,
        created,
        unchanged,
      });
    }
  );
}

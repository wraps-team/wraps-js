import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { apiRequest, seg, textResult } from '../api-client.ts';
import type { MCPConfig } from '../config.ts';
import { requireApi } from '../config.ts';
import { requireWrite } from '../tool-guards.ts';

/** Most ops one call may carry. The API is the real validator; this only bounds the request. */
const MAX_OPS = 1000;

/** POST /v1/templates/:id/ops. 409 means a stale bundleHash or a node id that is gone. */
type ApplyResult = {
  seq: number;
  turnId: string | null;
  committed: boolean;
  bundleHash: string;
  diffs: { path: string; patch: string }[];
  stale: boolean;
};

const ApplyTemplateOpsInputSchema = {
  id: z.string().min(1).max(64).describe('Template id, from list_templates or create_template.'),
  bundleHash: z
    .string()
    .min(1)
    .max(128)
    .describe('The bundleHash from the get_template_tree call these ops were written against.'),
  ops: z
    .array(z.record(z.string(), z.unknown()))
    .min(1)
    .max(MAX_OPS)
    .describe(
      `One to ${MAX_OPS} edit ops, applied in order, each an object with an "op" field and these fields, ids from get_template_tree: setText {id, text}; setProp {id, name, value} (value a string, number, boolean or null); setStyle {id, key (camelCase CSS property), value (string or number)}; insert {parentId, index, node} (node is {palette: Text|Heading|Button|Image|Divider} or {cloneOf: node id, text?}); remove {id}; move {id, parentId, index}; setComponentProp {id, name, value} (value as for setProp); replaceSource {path, text}. Extra fields are refused. The API checks each op and refuses the whole call if one is invalid.`
    ),
  turnId: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,64}$/)
    .optional()
    .describe(
      'Groups the edits of one agent turn into one pending draft. Omit it on the first change: the API makes one and returns it. Reuse the returned turnId for every later change in the turn. Do not send commit: true with a turnId whose draft already has staged edits: that is refused (422 invalid_op, "turn ... has an open draft"), and a person keeps a staged draft with POST /v1/templates/:id/drafts/:turnId/keep.'
    ),
  commit: z
    .boolean()
    .optional()
    .describe(
      'true saves the edit to the template now. Omit or false stages it as a pending draft that a person keeps or discards.'
    ),
};

const ApplyTemplateOpsOutputSchema = {
  seq: z.number().describe("Position of this change in the template's op log."),
  turnId: z
    .string()
    .nullable()
    .describe(
      'The draft this change went into. Null only for a direct commit sent without a turnId.'
    ),
  committed: z
    .boolean()
    .describe('True when the edit was saved to the template, false when it was staged.'),
  bundleHash: z
    .string()
    .describe('The bundleHash after these ops. Use it for the next apply_template_ops call.'),
  diffs: z
    .array(z.object({ path: z.string(), patch: z.string() }))
    .describe('A patch per changed file.'),
  stale: z
    .boolean()
    .describe(
      'True when the draft was started from a template that has since changed, so keeping it will conflict.'
    ),
};

export function registerApplyTemplateOps(server: McpServer, config: MCPConfig): void {
  server.registerTool(
    'apply_template_ops',
    {
      description:
        'Edit a template with the same ops the template editor uses. Read the tree first with get_template_tree and send its bundleHash and node ids back. By default the edit is staged as a pending draft under turnId, not saved: the template keeps its saved content until a person keeps the draft with POST /v1/templates/:id/drafts/:turnId/keep (no editor UI shows drafts yet). Set commit: true to save the edit to the template immediately. Nothing is published either way; use publish_template for that. A conflict (HTTP 409) means the bundleHash is stale or a node id no longer exists: re-read the tree with get_template_tree and write the ops again. Needs write access. Pagination: not paginated. Truncation: none; diffs are returned in full. This feature is a preview and needs your organization in the template-editor rollout; outside it the API answers 404 (not found).',
      inputSchema: ApplyTemplateOpsInputSchema,
      outputSchema: ApplyTemplateOpsOutputSchema,
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    async ({ id, bundleHash, ops, turnId, commit }) => {
      const denied = requireWrite(config);
      if (denied) {
        return denied;
      }
      const resolved = requireApi(config);
      if (!resolved.ok) {
        return resolved.error;
      }
      const clientName = server.server.getClientVersion()?.name;
      const res = await apiRequest<ApplyResult>(resolved.api, {
        method: 'POST',
        path: `/v1/templates/${seg(id)}/ops`,
        body: {
          bundleHash,
          ops,
          ...(turnId === undefined ? {} : { turnId }),
          ...(commit === undefined ? {} : { commit }),
          client: clientName ? `mcp:${clientName}`.slice(0, 64) : 'mcp',
        },
      });
      if (!res.ok) {
        return res.error;
      }
      const r = res.data;
      const where = r.committed
        ? 'saved to the template'
        : `staged as a pending draft (turn ${r.turnId}); a person keeps it with POST /v1/templates/${id}/drafts/${r.turnId}/keep`;
      const staleNote = r.stale
        ? ' The draft is stale: the template changed since it started.'
        : '';
      return textResult(
        `Applied ${ops.length} op${ops.length === 1 ? '' : 's'}: ${where}. New bundleHash ${r.bundleHash}.${staleNote}`,
        { ...r }
      );
    }
  );
}

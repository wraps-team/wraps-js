import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { apiRequest, seg, textResult } from '../api-client.ts';
import type { MCPConfig } from '../config.ts';
import { requireApi } from '../config.ts';

/** GET /v1/templates/:id/tree. The response is flat: `rootId` plus `nodes`, each with `childIds`. */
type TemplateTree = {
  bundleHash: string | null;
  entry: string;
  codeOnly: boolean;
  codeOnlyReasons: string[];
  codeNodes: { id: string; reason: string }[];
  issues: { at: string; message: string }[];
  rootId: string | null;
  nodes: Record<string, unknown>[];
};

const GetTemplateTreeInputSchema = {
  id: z.string().min(1).max(64).describe('Template id, from list_templates or create_template.'),
  turnId: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,64}$/)
    .optional()
    .describe(
      'Read the tree as it is with this turn’s pending (staged) edits applied. Send the turnId that apply_template_ops returned or that you chose, so a second change in the same turn sees the first. Omit it to read the saved template.'
    ),
};

const GetTemplateTreeOutputSchema = {
  bundleHash: z
    .string()
    .nullable()
    .describe(
      'Send this back as bundleHash in apply_template_ops. Null when the template does not parse.'
    ),
  entry: z.string().describe('Path of the template file the node ids belong to.'),
  codeOnly: z
    .boolean()
    .describe('True when the template imports something outside the editable subset.'),
  codeOnlyReasons: z.array(z.string()),
  codeNodes: z
    .array(z.object({ id: z.string(), reason: z.string() }))
    .describe('Nodes outside the editable subset, with the reason for each.'),
  issues: z.array(z.object({ at: z.string(), message: z.string() })),
  rootId: z.string().nullable().describe('Id of the root node. Null when there is no tree.'),
  nodes: z
    .array(
      z
        .object({
          id: z.string().describe('Node id, `<path>#<hash>`.'),
          kind: z.string().describe('element, libraryComponent, text, handlebars, ref or code.'),
          range: z.array(z.number()).describe('[start, end) character range in the entry file.'),
          childIds: z.array(z.string()),
        })
        .passthrough()
    )
    .describe(
      'Every node in document order. Kind-specific fields (tag, props, value) are included.'
    ),
};

export function registerGetTemplateTree(server: McpServer, config: MCPConfig): void {
  server.registerTool(
    'get_template_tree',
    {
      description:
        'Read a template as a tree of nodes, the same view the template editor edits. Each node has an id of the form <path>#<hash> (for example 0.2.1#a1b2c3, an index path plus a hash), a kind, its props or text, and childIds; the response is flat, with rootId and a nodes list. Nodes of kind "code" are outside the editable subset: they render but ops cannot change them (codeNodes says why). The response carries bundleHash: send it back unchanged as bundleHash in apply_template_ops, and re-read the tree if that call answers with a conflict. To make a second change in the same turn, call this again with the turnId you used, so you see your own pending edits. Edits only the template\'s own file; SMS, tiptap and source-less templates answer "unsupported". Pagination: not paginated. Truncation: none; the whole tree is returned. This feature is a preview and needs your organization in the template-editor rollout; outside it the API answers 404 (not found).',
      inputSchema: GetTemplateTreeInputSchema,
      outputSchema: GetTemplateTreeOutputSchema,
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async ({ id, turnId }) => {
      const resolved = requireApi(config);
      if (!resolved.ok) {
        return resolved.error;
      }
      const res = await apiRequest<TemplateTree>(resolved.api, {
        method: 'GET',
        path: `/v1/templates/${seg(id)}/tree`,
        query: turnId === undefined ? undefined : { turnId },
      });
      if (!res.ok) {
        return res.error;
      }
      const tree = res.data;
      const hash = tree.bundleHash ?? 'none (the template does not parse)';
      return textResult(
        `Template tree for ${tree.entry}: ${tree.nodes.length} nodes, ${tree.codeNodes.length} code nodes, bundleHash ${hash}. Send bundleHash with apply_template_ops.`,
        { ...tree }
      );
    }
  );
}

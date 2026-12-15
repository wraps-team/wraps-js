import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { apiRequest, seg, textResult } from '../api-client.ts';
import type { MCPConfig } from '../config.ts';
import { requireApi } from '../config.ts';

/** The most characters of `html` (and of `text`) one tool result carries. */
export const RENDER_RESULT_CAP = 50_000;

/** POST /v1/templates/:id/render. */
type RenderResult = {
  html: string;
  text: string;
  issues: { at: string; message: string }[];
  bundleHash: string | null;
};

const RenderTemplateInputSchema = {
  id: z.string().min(1).max(64).describe('Template id, from list_templates or create_template.'),
  testData: z
    .record(z.string(), z.unknown())
    .optional()
    .describe("Values for the template variables. Omit to use the template's saved test data."),
  turnId: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,64}$/)
    .optional()
    .describe("Render with this turn's pending edits applied. Omit to render the saved template."),
};

const RenderTemplateOutputSchema = {
  html: z
    .string()
    .describe(
      `The rendered HTML, cut to the first ${RENDER_RESULT_CAP} characters. See htmlTruncated.`
    ),
  htmlTruncated: z.boolean().describe('True when html was cut.'),
  htmlLength: z.number().describe('Length of the full HTML in characters.'),
  text: z
    .string()
    .describe(`The plain-text part, cut to the first ${RENDER_RESULT_CAP} characters.`),
  textTruncated: z.boolean(),
  issues: z.array(z.object({ at: z.string(), message: z.string() })),
  bundleHash: z
    .string()
    .nullable()
    .describe('The bundleHash that was rendered. Null when the template does not parse.'),
};

function cap(value: string): { value: string; truncated: boolean } {
  return value.length > RENDER_RESULT_CAP
    ? { value: value.slice(0, RENDER_RESULT_CAP), truncated: true }
    : { value, truncated: false };
}

export function registerRenderTemplate(server: McpServer, config: MCPConfig): void {
  server.registerTool(
    'render_template',
    {
      description: `Render a template to HTML and plain text with test data, to check a change before it ships. Pass turnId to preview the pending edits from apply_template_ops. Read-only: nothing is saved or sent. Each render counts against the organization's compile budget; over it the API answers 429 (rate limited, retry later). Truncation: html and text are each cut to the first ${RENDER_RESULT_CAP} characters; htmlTruncated and htmlLength say whether and how much. Pagination: not paginated. A failure comes back as an error naming the cause (render_failed/<kind> with the reason, for example render_failed/timeout, or render_unavailable with HTTP 503 while rendering is not available: retry later).${' This feature is a preview and needs your organization in the template-editor rollout; outside it the API answers 404 (not found).'}`,
      inputSchema: RenderTemplateInputSchema,
      outputSchema: RenderTemplateOutputSchema,
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async ({ id, testData, turnId }) => {
      const resolved = requireApi(config);
      if (!resolved.ok) {
        return resolved.error;
      }
      const body = {
        ...(testData === undefined ? {} : { testData }),
        ...(turnId === undefined ? {} : { turnId }),
      };
      const res = await apiRequest<RenderResult>(resolved.api, {
        method: 'POST',
        path: `/v1/templates/${seg(id)}/render`,
        body,
      });
      if (!res.ok) {
        return res.error;
      }
      const html = cap(res.data.html);
      const text = cap(res.data.text);
      const issues = res.data.issues;
      return textResult(
        `Rendered ${res.data.html.length} characters of HTML${html.truncated ? ` (cut to ${RENDER_RESULT_CAP})` : ''}, ${issues.length} issue${issues.length === 1 ? '' : 's'}.`,
        {
          html: html.value,
          htmlTruncated: html.truncated,
          htmlLength: res.data.html.length,
          text: text.value,
          textTruncated: text.truncated,
          issues,
          bundleHash: res.data.bundleHash,
        }
      );
    }
  );
}

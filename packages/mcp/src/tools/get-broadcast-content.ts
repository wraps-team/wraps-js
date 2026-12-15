import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { apiRequest, seg, textResult } from '../api-client.ts';
import type { MCPConfig } from '../config.ts';
import { requireApi } from '../config.ts';

/** Longest `htmlContent` returned, in characters. Longer bodies are cut. */
const HTML_CONTENT_LIMIT = 50_000;

const GetBroadcastContentInputSchema = {
  id: z
    .string()
    .min(1)
    .max(36)
    .describe('Broadcast id, from list_broadcasts or create/duplicate results.'),
};

const GetBroadcastContentOutputSchema = {
  id: z.string(),
  status: z
    .string()
    .describe('draft, scheduled, queued, processing, completed, failed or cancelled.'),
  channel: z.string().describe('email or sms.'),
  name: z.string().nullable(),
  subject: z.string().nullable(),
  previewText: z.string().nullable(),
  from: z.string().nullable().describe('Sender email address (email broadcasts).'),
  fromName: z.string().nullable(),
  replyTo: z.string().nullable(),
  templateId: z
    .string()
    .nullable()
    .describe('Set when the broadcast sends a template. Read the body with get_template.'),
  htmlContent: z
    .string()
    .nullable()
    .describe(`Raw HTML body, cut to at most ${HTML_CONTENT_LIMIT} characters.`),
  htmlLength: z
    .number()
    .describe('Full length of htmlContent in characters; 0 when there is none.'),
  htmlTruncated: z
    .boolean()
    .describe('True when htmlContent was cut. htmlLength is the full size.'),
  textContent: z.string().nullable().describe('Plain-text body (email broadcasts).'),
  variableMappings: z
    .array(z.unknown())
    .nullable()
    .describe('How template variables are filled for each recipient.'),
  body: z.string().nullable().describe('Message text (SMS broadcasts).'),
  senderId: z.string().nullable().describe('SMS sender id.'),
  audienceType: z.string().nullable(),
  topicId: z.string().nullable(),
  segmentId: z.string().nullable(),
  awsAccountId: z.string().nullable(),
  scheduledFor: z.string().nullable().describe('ISO time the broadcast is scheduled for, or null.'),
  updatedAt: z.string().nullable(),
};

interface ApiBroadcastContent {
  id: string;
  status: string;
  channel: string;
  name?: string | null;
  subject?: string | null;
  previewText?: string | null;
  from?: string | null;
  fromName?: string | null;
  replyTo?: string | null;
  templateId?: string | null;
  htmlContent?: string | null;
  textContent?: string | null;
  variableMappings?: unknown[] | null;
  body?: string | null;
  senderId?: string | null;
  audienceType?: string | null;
  topicId?: string | null;
  segmentId?: string | null;
  awsAccountId?: string | null;
  scheduledFor?: string | null;
  updatedAt?: string | null;
}

/** Cut `html` to `limit` characters without splitting a surrogate pair. */
function cutHtml(html: string, limit: number): string {
  let end = limit;
  const last = html.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) {
    end -= 1;
  }
  return html.slice(0, end);
}

export function registerGetBroadcastContent(server: McpServer, config: MCPConfig): void {
  server.registerTool(
    'get_broadcast_content',
    {
      description: `Get what ONE broadcast sends: subject, sender, reply-to, HTML and plain-text body (or the SMS body and sender id), template id and variable mappings, audience (audienceType, topicId, segmentId), AWS account and schedule. Works for every status, so you can also check what a sent broadcast contained. Use it before send_broadcast, and after create_broadcast or update_broadcast, to confirm the draft says what the user agreed to. For counts and status use get_broadcast. It returns a single record, not a paginated list. Truncation: htmlContent is cut to at most ${HTML_CONTENT_LIMIT} characters; htmlLength holds the full length and htmlTruncated is true when it was cut. Every other field is returned in full. For a template-based broadcast (templateId is set) the body lives in the template: read it with get_template. Once the template is published, the send uses the published version, while get_template shows the latest saved one, so check its status and publishedAt against updatedAt; an unpublished template sends its latest saved version.`,
      inputSchema: GetBroadcastContentInputSchema,
      outputSchema: GetBroadcastContentOutputSchema,
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    async (input) => {
      const resolved = requireApi(config);
      if (!resolved.ok) {
        return resolved.error;
      }
      const result = await apiRequest<ApiBroadcastContent>(resolved.api, {
        method: 'GET',
        path: `/v1/batch/${seg(input.id)}/content`,
      });
      if (!result.ok) {
        return result.error;
      }
      const b = result.data;
      const html = b.htmlContent ?? null;
      const htmlLength = html?.length ?? 0;
      const htmlTruncated = html !== null && htmlLength > HTML_CONTENT_LIMIT;
      const templateId = b.templateId ?? null;

      const summary =
        b.channel === 'sms'
          ? `Broadcast ${b.id} (${b.name ?? 'unnamed'}) is ${b.status}, SMS from ${b.senderId ?? 'no sender id'}.`
          : `Broadcast ${b.id} (${b.name ?? 'unnamed'}) is ${b.status}, subject "${b.subject ?? ''}" from ${b.from ?? 'no sender'}.`;
      const notes = [
        templateId
          ? `It sends template ${templateId}; use get_template to see the body (once published, it sends the published version).`
          : '',
        htmlTruncated
          ? `htmlContent was cut to at most ${HTML_CONTENT_LIMIT} of ${htmlLength} characters.`
          : '',
      ].filter(Boolean);

      return textResult([summary, ...notes].join(' '), {
        id: b.id,
        status: b.status,
        channel: b.channel,
        name: b.name ?? null,
        subject: b.subject ?? null,
        previewText: b.previewText ?? null,
        from: b.from ?? null,
        fromName: b.fromName ?? null,
        replyTo: b.replyTo ?? null,
        templateId,
        htmlContent: html !== null && htmlTruncated ? cutHtml(html, HTML_CONTENT_LIMIT) : html,
        htmlLength,
        htmlTruncated,
        textContent: b.textContent ?? null,
        variableMappings: b.variableMappings ?? null,
        body: b.body ?? null,
        senderId: b.senderId ?? null,
        audienceType: b.audienceType ?? null,
        topicId: b.topicId ?? null,
        segmentId: b.segmentId ?? null,
        awsAccountId: b.awsAccountId ?? null,
        scheduledFor: b.scheduledFor ?? null,
        updatedAt: b.updatedAt ?? null,
      });
    }
  );
}

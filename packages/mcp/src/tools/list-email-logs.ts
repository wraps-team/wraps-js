import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { apiRequest, textResult } from '../api-client.ts';
import type { MCPConfig } from '../config.ts';
import { requireApi } from '../config.ts';

/** GET /v1/email/logs. The route returns `{ logs, total, nextCursor }`, with `limit` 1-100 (default 20). */
type ListEmailLogsResponse = {
  logs: EmailLogRow[];
  total: number | null;
  nextCursor: string | null;
};

type EmailLogRow = {
  id: string;
  messageId: string | null;
  status: string;
  recipient: string;
  subject: string | null;
  from: string | null;
  sourceType: string;
  sentAt: string | null;
  deliveredAt: string | null;
  bouncedAt: string | null;
  bouncedSubType: string | null;
  createdAt: string;
};

/** The statuses the route accepts. */
const EMAIL_LOG_STATUSES = [
  'sent',
  'delivered',
  'opened',
  'clicked',
  'bounced',
  'complained',
  'suppressed',
  'failed',
  'queued',
  'pending',
  'opted_out',
  'skipped',
] as const;

const ListEmailLogsInputSchema = {
  status: z.enum(EMAIL_LOG_STATUSES).optional().describe('Only sends in this status.'),
  limit: z.number().int().min(1).max(100).optional().describe('Page size, 1 to 100. Default 20.'),
  cursor: z
    .string()
    .optional()
    .describe(
      'Continue from the previous page: pass its nextCursor here. Omit it for the first page.'
    ),
};

const emailLogRowSchema = z.object({
  id: z.string(),
  messageId: z
    .string()
    .nullable()
    .describe(
      'The provider message id. Pass it to get_email_log. Null until the send is accepted, and always null for skipped sends; a row with no messageId cannot be opened with get_email_log.'
    ),
  status: z.string().describe('One of the status filter values.'),
  recipient: z.string(),
  subject: z.string().nullable(),
  from: z.string().nullable(),
  sourceType: z
    .string()
    .describe(
      'What made the send: transactional (a one-off send, including SDK sends from your AWS account that Wraps saw through delivery events), batch (a broadcast), campaign or workflow.'
    ),
  sentAt: z.string().nullable().describe('ISO 8601.'),
  deliveredAt: z.string().nullable().describe('ISO 8601.'),
  bouncedAt: z.string().nullable().describe('ISO 8601.'),
  bouncedSubType: z.string().nullable(),
  createdAt: z.string().describe('ISO 8601. Rows are newest first.'),
});

const ListEmailLogsOutputSchema = {
  logs: z
    .array(emailLogRowSchema)
    .describe('One page of sends, newest first. No body or variables; use get_email_log.'),
  total: z
    .number()
    .nullable()
    .describe('Count of sends matching the filter. Only on the first page; null on cursor pages.'),
  nextCursor: z
    .string()
    .nullable()
    .describe('Pass as cursor to fetch the next page. Null on the last page.'),
  hasMore: z
    .boolean()
    .describe('True when more sends exist beyond this page. Same as nextCursor being non-null.'),
};

export function registerListEmailLogs(server: McpServer, config: MCPConfig): void {
  server.registerTool(
    'list_email_logs',
    {
      description:
        'List the sends in the Wraps send log for your organization, newest first, with status, recipient, subject and delivery times. It holds the broadcasts and workflow sends Wraps made, plus sends from your connected AWS accounts (for example SDK sends) whose delivery events reached Wraps. Workflow SMS sends appear too, with a phone number as recipient; get_email_log shows the channel. It is not a complete history of your AWS account. Use it to find sends by status, for example which ones bounced, then get_email_log for one send. There is no recipient filter. Paginated: each call returns one page. When hasMore is true, call again with cursor set to nextCursor, and stop when nextCursor is null. `limit` defaults to 20 and is capped at 100. Truncation: a page is cut at `limit`, and hasMore tells you whether more exist. A page with hasMore true is not proof that a send is absent, so keep paginating or filter by status before you conclude it does not exist. total is only returned on the first page.',
      inputSchema: ListEmailLogsInputSchema,
      outputSchema: ListEmailLogsOutputSchema,
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    async (input) => {
      const resolved = requireApi(config);
      if (!resolved.ok) {
        return resolved.error;
      }

      const res = await apiRequest<ListEmailLogsResponse>(resolved.api, {
        method: 'GET',
        path: '/v1/email/logs',
        query: { status: input.status, limit: input.limit, cursor: input.cursor },
      });
      if (!res.ok) {
        return res.error;
      }

      const { logs, total, nextCursor } = res.data;
      const hasMore = nextCursor !== null;
      const more = hasMore
        ? ' More pages exist: call again with cursor set to nextCursor.'
        : ' This is the last page.';
      return textResult(`Found ${logs.length} send(s) on this page.${more}`, {
        logs,
        total: total ?? null,
        nextCursor,
        hasMore,
      });
    }
  );
}

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { apiRequest, seg, textResult } from '../api-client.ts';
import type { MCPConfig } from '../config.ts';
import { requireApi } from '../config.ts';
import { RENDER_RESULT_CAP } from './render-template.ts';

/** The body is cut to the same length render_template cuts its html and text to. */
export const EMAIL_LOG_BODY_CAP = RENDER_RESULT_CAP;

const GetEmailLogInputSchema = {
  messageId: z
    .string()
    .min(1)
    .max(256)
    .describe('The message id of the send, from list_email_logs (its messageId field).'),
  includeBody: z
    .boolean()
    .optional()
    .describe(
      `Also return the stored body, cut to the first ${EMAIL_LOG_BODY_CAP} characters. Default false.`
    ),
};

const nullableString = z.string().nullable();

const GetEmailLogOutputSchema = {
  id: z.string(),
  messageId: nullableString,
  status: z.string(),
  channel: z.string(),
  sourceType: z
    .string()
    .describe('What made the send: transactional, batch, campaign or workflow.'),
  recipient: z.string(),
  subject: nullableString,
  from: nullableString,
  fromName: nullableString,
  contactId: nullableString,
  batchSendId: nullableString.describe(
    'The broadcast this send belongs to, when it came from one.'
  ),
  workflowExecutionId: nullableString,
  stepId: nullableString,
  emailTemplateId: nullableString,
  awsAccountId: nullableString,
  sentAt: nullableString,
  deliveredAt: nullableString,
  openedAt: nullableString,
  clickedAt: nullableString,
  bouncedAt: nullableString,
  complainedAt: nullableString,
  suppressedAt: nullableString,
  error: nullableString.describe('Why the send failed, when it did.'),
  bounceType: nullableString.describe('Permanent or Transient.'),
  bounceSubType: nullableString,
  clickedUrl: nullableString,
  createdAt: z.string(),
  body: z
    .string()
    .nullable()
    .optional()
    .describe(`Only with includeBody. Cut to the first ${EMAIL_LOG_BODY_CAP} characters.`),
  bodyLength: z
    .number()
    .optional()
    .describe('Only with includeBody. The stored body length in characters.'),
  bodyTruncated: z
    .boolean()
    .optional()
    .describe('Only with includeBody. True when body was cut; bodyLength says how much there is.'),
};

type EmailLogDetail = Record<string, unknown> & {
  messageId: string | null;
  status: string;
  recipient: string;
  body?: string | null;
  variables?: unknown;
};

/** Fields the tool never returns: `variables` can hold personal data, the rest is internal. */
const OMITTED = new Set(['body', 'variables', 'organizationId', 'openUserAgent', 'clickUserAgent']);

export function registerGetEmailLog(server: McpServer, config: MCPConfig): void {
  server.registerTool(
    'get_email_log',
    {
      description: `Get the log entry of ONE email that Wraps sent, by message id: status, recipient, subject, which broadcast or workflow made it, delivery, open, click and bounce times, and any error. This is the Wraps send log, not the history of your own AWS account. Use it after list_email_logs. It returns a single record, not a paginated list. By default the body is not returned, and the merge variables never are (they can hold personal data; use the dashboard for them). Pass includeBody to also get the body. Truncation: with includeBody, body is cut to the first ${EMAIL_LOG_BODY_CAP} characters; bodyLength and bodyTruncated say whether and how much.`,
      inputSchema: GetEmailLogInputSchema,
      outputSchema: GetEmailLogOutputSchema,
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    async (input) => {
      const resolved = requireApi(config);
      if (!resolved.ok) {
        return resolved.error;
      }
      const res = await apiRequest<EmailLogDetail>(resolved.api, {
        method: 'GET',
        path: `/v1/email/logs/${seg(input.messageId)}`,
      });
      if (!res.ok) {
        return res.error;
      }

      const log = res.data;
      const out: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(log)) {
        if (!OMITTED.has(key)) {
          out[key] = value;
        }
      }
      if (input.includeBody) {
        const full = log.body ?? '';
        out.body =
          log.body === null || log.body === undefined ? null : full.slice(0, EMAIL_LOG_BODY_CAP);
        out.bodyLength = full.length;
        out.bodyTruncated = full.length > EMAIL_LOG_BODY_CAP;
      }
      return textResult(
        `Send to ${log.recipient} is ${log.status}${log.messageId ? ` (message ${log.messageId})` : ''}.`,
        out
      );
    }
  );
}

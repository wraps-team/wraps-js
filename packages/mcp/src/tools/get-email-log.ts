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

/** The fields returned on every call. The tool copies exactly these keys from the API row. */
const DetailFields = {
  id: z.string(),
  messageId: nullableString.describe(
    'The provider message id. Null for queued and skipped sends.'
  ),
  status: z.string(),
  channel: z
    .string()
    .describe('email or sms. Workflow SMS sends have a phone number as recipient.'),
  sourceType: z
    .string()
    .describe(
      'What made the send: transactional (a one-off send, including SDK sends from your AWS account that Wraps saw through delivery events), batch (a broadcast), campaign or workflow.'
    ),
  recipient: z.string(),
  subject: nullableString,
  from: nullableString,
  fromName: nullableString,
  contactId: nullableString,
  batchSendId: nullableString.describe(
    'The broadcast this send belongs to, when it came from one.'
  ),
  workflowExecutionId: nullableString.describe('The workflow run that made this send.'),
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
  bounceType: nullableString.describe('Permanent, Transient or Undetermined.'),
  bounceSubType: nullableString,
  clickedUrl: nullableString.describe(
    'The link that was clicked, with its query string and fragment removed (they can carry a per-recipient token). A token in the path itself is not removed.'
  ),
  createdAt: z.string(),
};

const GetEmailLogOutputSchema = {
  ...DetailFields,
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
  clickedUrl?: string | null;
};

/**
 * Allowlist: only these keys reach the agent. The API row carries more (`variables`, which can hold
 * personal data, the organization id, user agents, SMS columns), and a new column must not reach an
 * agent without a decision here.
 */
const DETAIL_KEYS = Object.keys(DetailFields);

/** Drop the query string and fragment: a click link can carry a per-recipient token there. */
function stripUrlSecrets(url: string | null | undefined): string | null {
  if (url === null || url === undefined) {
    return null;
  }
  return url.split(/[?#]/)[0] ?? null;
}

export function registerGetEmailLog(server: McpServer, config: MCPConfig): void {
  server.registerTool(
    'get_email_log',
    {
      description: `Get the log entry of ONE send in the Wraps send log, by message id: status, channel, recipient, subject, which broadcast or workflow run made it, delivery, open, click and bounce times, and any error. The log holds sends Wraps made and sends from your connected AWS accounts (for example SDK sends) whose delivery events reached Wraps; it is not a complete history of your AWS account. Use it after list_email_logs; a row with a null messageId there (queued or skipped) cannot be opened here. The clicked link is returned without its query string and fragment. It returns a single record, not a paginated list. By default the body is not returned, and the merge variables never are (they can hold personal data; use the dashboard for them). Pass includeBody to also get the body. Truncation: with includeBody, body is cut to the first ${EMAIL_LOG_BODY_CAP} characters; bodyLength and bodyTruncated say whether and how much.`,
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
      for (const key of DETAIL_KEYS) {
        out[key] = log[key] ?? null;
      }
      out.clickedUrl = stripUrlSecrets(log.clickedUrl);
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

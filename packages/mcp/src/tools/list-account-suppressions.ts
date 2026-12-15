import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { apiRequest, textResult } from '../api-client.ts';
import { type MCPConfig, requireApi } from '../config.ts';

const MAX_LIMIT = 100;

const ListAccountSuppressionsInputSchema = {
  awsAccountId: z
    .string()
    .min(1)
    .max(128)
    .optional()
    .describe(
      'Optional. The Wraps id of one connected AWS account (the id field of list_aws_accounts), NOT the 12-digit AWS account number. Omit it to read every connected account.'
    ),
  reason: z
    .enum(['BOUNCE', 'COMPLAINT'])
    .optional()
    .describe('Optional. Only list addresses suppressed for this reason.'),
  limit: z
    .number()
    .int()
    .min(1)
    .max(MAX_LIMIT)
    .optional()
    .describe(
      `Addresses to read from EACH connected account per page, 1 to ${MAX_LIMIT}. The API default is 50. Without awsAccountId a page can hold up to limit times the number of accounts; with awsAccountId it holds at most limit.`
    ),
  cursor: z
    .string()
    .min(1)
    .max(8192)
    .optional()
    .describe('Optional. The nextCursor of the previous page, passed back unchanged.'),
};

const EntrySchema = z.object({
  email: z.string(),
  reason: z.enum(['BOUNCE', 'COMPLAINT']),
  lastUpdated: z.string().describe('When SES last changed the entry (ISO 8601).'),
  awsAccountId: z.string().describe('The Wraps id of the AWS account whose list holds it.'),
  region: z.string(),
});

const ListAccountSuppressionsOutputSchema = {
  entries: z.array(EntrySchema),
  nextCursor: z
    .string()
    .optional()
    .describe('Pass it as cursor to read the next page. Absent on the last page.'),
  hasMore: z.boolean().describe('True when a later page may exist; the next page can be empty.'),
  deniedAccountIds: z
    .array(z.string())
    .describe(
      'Accounts whose role may not read the suppression list. Run `wraps platform update-role`.'
    ),
  unreachableAccountIds: z
    .array(z.string())
    .describe('Accounts Wraps could not reach. Their addresses are missing from the entries.'),
};

type ListApiResponse = z.infer<z.ZodObject<typeof ListAccountSuppressionsOutputSchema>>;

/**
 * The SES account-level suppression list of the connected AWS accounts. Read-only. Calls
 * `GET /v1/suppressions`, which pages with an opaque cursor.
 */
export function registerListAccountSuppressions(server: McpServer, config: MCPConfig): void {
  server.registerTool(
    'list_account_suppressions',
    {
      description:
        'List the addresses on the SES account-level suppression list of the AWS accounts connected to your Wraps organization, each with its reason (BOUNCE or COMPLAINT), the AWS account it came from and when it changed. SES drops mail to these addresses and sending to them hurts your reputation. Optionally narrow by awsAccountId or by reason. Read-only. This lists only; it cannot look up one address, so an address missing from a page is not proof that it is unsuppressed while hasMore is true. Accounts that denied access or could not be reached are named in deniedAccountIds and unreachableAccountIds, and their addresses are missing. Pagination: limit (1 to 100, default 50) applies to each connected account, so without awsAccountId a page can hold up to limit times the number of accounts, and with awsAccountId at most limit. While hasMore is true, call again with cursor set to the returned nextCursor, unchanged. hasMore can read true once when nothing remains, and the next page is then empty. Truncation: each page is a slice of the full list; nothing is cut within a page.',
      inputSchema: ListAccountSuppressionsInputSchema,
      outputSchema: ListAccountSuppressionsOutputSchema,
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
    },
    async (input) => {
      const resolved = requireApi(config);
      if (!resolved.ok) {
        return resolved.error;
      }
      const res = await apiRequest<ListApiResponse>(resolved.api, {
        method: 'GET',
        path: '/v1/suppressions',
        query: {
          awsAccountId: input.awsAccountId,
          reason: input.reason,
          limit: input.limit,
          cursor: input.cursor,
        },
      });
      if (!res.ok) {
        return res.error;
      }

      const body = res.data;
      const output = {
        // Rebuilt field by field: the output schema rejects any field it does not list.
        entries: (body.entries ?? []).map((e) => ({
          email: e.email,
          reason: e.reason,
          lastUpdated: e.lastUpdated,
          awsAccountId: e.awsAccountId,
          region: e.region,
        })),
        ...(body.nextCursor ? { nextCursor: body.nextCursor } : {}),
        hasMore: body.hasMore === true,
        deniedAccountIds: body.deniedAccountIds ?? [],
        unreachableAccountIds: body.unreachableAccountIds ?? [],
      };

      const lines: string[] = [];
      lines.push(
        output.entries.length === 0
          ? 'No suppressed addresses on this page.'
          : `${output.entries.length} suppressed addresses:`
      );
      for (const e of output.entries) {
        lines.push(
          `- ${e.email}: ${e.reason} since ${e.lastUpdated} (account ${e.awsAccountId}, ${e.region})`
        );
      }
      if (output.deniedAccountIds.length > 0) {
        lines.push(
          `Access denied for account(s) ${output.deniedAccountIds.join(', ')}; their addresses are missing. Run \`wraps platform update-role\`.`
        );
      }
      if (output.unreachableAccountIds.length > 0) {
        lines.push(
          `Could not reach account(s) ${output.unreachableAccountIds.join(', ')}; their addresses are missing.`
        );
      }
      lines.push(
        output.hasMore
          ? `More addresses may exist. Call again with cursor=${output.nextCursor ?? ''} to continue. An address missing from this page is not proof it is unsuppressed.`
          : 'This is the last page.'
      );
      return textResult(lines.join('\n'), output);
    }
  );
}

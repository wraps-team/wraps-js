import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { apiRequest, textResult } from '../api-client.ts';
import { type MCPConfig, requireApi } from '../config.ts';

const AwsAccountSchema = z.object({
  id: z
    .string()
    .describe(
      'The Wraps id of the AWS account (a UUID). This is the awsAccountId other tools take, NOT the 12-digit AWS account number.'
    ),
  accountId: z.string().describe('The 12-digit AWS account number. Not an id for other tools.'),
  name: z.string().describe('The name given to the connection.'),
  region: z.string(),
  isVerified: z
    .boolean()
    .describe('True once the connection was set up. It does not prove the role still works.'),
  emailEnabled: z.boolean(),
  smsEnabled: z.boolean(),
  webhookConnected: z
    .boolean()
    .describe(
      'True when the event webhook is set up (a secret was issued). It does not prove events arrive: lastEventReceivedAt says when one last did. The secret is never returned.'
    ),
  lastVerifiedAt: z.string().nullable().describe('ISO 8601, or null when never verified.'),
  lastEventReceivedAt: z
    .string()
    .nullable()
    .describe('When the last delivery event arrived (ISO 8601), or null when none has.'),
  createdAt: z.string().describe('ISO 8601.'),
});

const ListAwsAccountsOutputSchema = {
  accounts: z.array(AwsAccountSchema).describe('Every AWS account connected to the organization.'),
};

type AwsAccount = z.infer<typeof AwsAccountSchema>;

interface ListConnectionsApiResponse {
  connections: Partial<AwsAccount>[];
}

/**
 * The connected AWS accounts of the organization. Read-only. Calls `GET /v1/connections`. Fields
 * are picked one by one, so a credential-like field the route adds later never reaches the agent.
 */
export function registerListAwsAccounts(server: McpServer, config: MCPConfig): void {
  server.registerTool(
    'list_aws_accounts',
    {
      description:
        'List the AWS accounts connected to your Wraps organization: the Wraps id (the awsAccountId other tools take), the 12-digit AWS account number, name, region, whether email and SMS are enabled, whether the event webhook is set up (it does not prove events arrive; lastEventReceivedAt says when one last did), and when the account was last verified. Use it first to find the awsAccountId for get_account_health, list_domains, list_account_suppressions or add_suppression. Read-only; it never returns a secret. Pagination: none; the response is the whole list. Truncation: nothing is cut.',
      inputSchema: {},
      outputSchema: ListAwsAccountsOutputSchema,
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    async () => {
      const resolved = requireApi(config);
      if (!resolved.ok) {
        return resolved.error;
      }
      const res = await apiRequest<ListConnectionsApiResponse>(resolved.api, {
        method: 'GET',
        path: '/v1/connections',
      });
      if (!res.ok) {
        return res.error;
      }

      const accounts: AwsAccount[] = (res.data.connections ?? []).map((c) => ({
        id: c.id as string,
        accountId: c.accountId as string,
        name: c.name as string,
        region: c.region as string,
        isVerified: c.isVerified === true,
        emailEnabled: c.emailEnabled === true,
        smsEnabled: c.smsEnabled === true,
        webhookConnected: c.webhookConnected === true,
        lastVerifiedAt: c.lastVerifiedAt ?? null,
        lastEventReceivedAt: c.lastEventReceivedAt ?? null,
        createdAt: c.createdAt as string,
      }));

      if (accounts.length === 0) {
        return textResult('No AWS accounts are connected to this organization.', { accounts });
      }
      const rows = accounts.map(
        (a) =>
          `- ${a.name}: ${a.region}, AWS account ${a.accountId} (id ${a.id}), email ${a.emailEnabled ? 'on' : 'off'}, SMS ${a.smsEnabled ? 'on' : 'off'}, webhook ${a.webhookConnected ? 'set up' : 'not set up'}, last event ${a.lastEventReceivedAt ?? 'never'}`
      );
      return textResult(`${accounts.length} connected AWS accounts:\n${rows.join('\n')}`, {
        accounts,
      });
    }
  );
}

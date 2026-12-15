import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { apiRequest, textResult } from '../api-client.ts';
import { type MCPConfig, requireApi } from '../config.ts';

/** Rows returned at most. The route has no paging, so the cap keeps a large account out of the context. */
export const MAX_IDENTITIES = 200;

const ListDomainsInputSchema = {
  awsAccountId: z
    .string()
    .min(1)
    .max(36)
    .optional()
    .describe(
      'Optional. The Wraps id of one connected AWS account (the id field of list_aws_accounts), NOT the 12-digit AWS account number. Omit it to read every connected account.'
    ),
  identityType: z
    .enum(['domain', 'email'])
    .optional()
    .describe(
      'Optional. domain keeps domain identities, email keeps single email-address identities. Applied after the read.'
    ),
  search: z
    .string()
    .min(1)
    .max(255)
    .optional()
    .describe('Optional. Keep identities whose name contains this text, ignoring case.'),
};

const IdentitySchema = z.object({
  identity: z.string().describe('The domain or email address. Pass it to get_domain.'),
  identityType: z.string().nullable().describe('DOMAIN, EMAIL_ADDRESS or MANAGED_DOMAIN.'),
  sendingEnabled: z.boolean().nullable(),
  verificationStatus: z
    .string()
    .nullable()
    .describe('SES verification status, e.g. SUCCESS, PENDING or FAILED.'),
  awsAccountId: z.string().describe('The Wraps id of the AWS account that holds the identity.'),
  region: z.string(),
});

const AccountSummarySchema = z.object({
  id: z.string().describe('The Wraps id of the AWS account.'),
  accountId: z.string().describe('The 12-digit AWS account number.'),
  region: z.string(),
  reachable: z
    .boolean()
    .describe(
      'False when Wraps could not assume its role in the account, so its identities are missing.'
    ),
});

const ListDomainsOutputSchema = {
  identities: z.array(IdentitySchema),
  accounts: z
    .array(AccountSummarySchema)
    .describe('One entry per account read, with whether it was reachable.'),
  totalBeforeCap: z
    .number()
    .describe(
      'Identities that matched the filters, before the cap of 200 rows was applied. Counts only what the route read: at most 2,000 identities per account.'
    ),
  truncated: z
    .boolean()
    .describe('True when more than 200 identities matched and only the first 200 are returned.'),
};

type Identity = z.infer<typeof IdentitySchema>;
type AccountSummary = z.infer<typeof AccountSummarySchema>;

interface ListDomainsApiResponse {
  data: Identity[];
  accounts: AccountSummary[];
}

function matchesType(identityType: string | null, wanted: 'domain' | 'email'): boolean {
  if (wanted === 'email') {
    return identityType === 'EMAIL_ADDRESS';
  }
  return identityType === 'DOMAIN' || identityType === 'MANAGED_DOMAIN';
}

/**
 * The SES sending identities across the connected AWS accounts. Read-only. Calls `GET /v1/domains`,
 * which reads SES live and does not page, then filters and caps on this side.
 */
export function registerListDomains(server: McpServer, config: MCPConfig): void {
  server.registerTool(
    'list_domains',
    {
      description:
        "List the SES sending identities (domains and email addresses) in the AWS accounts connected to your Wraps organization, with each one's verification status and whether sending is enabled. Use it to see which domains are set up before a send or a broadcast; use get_domain for the DKIM and mail-from detail of one. The identities are read live from SES. An account whose role Wraps cannot assume is listed in accounts with reachable false, and its identities are missing. Optionally narrow by awsAccountId, by identityType (domain or email), or by search, a text match on the identity name. Read-only. Pagination: none; the route reads up to 2,000 identities per account. Truncation: at most 200 identities come back. totalBeforeCap is the number that matched the filters, and truncated is true when it is above 200; both count only what the route returned, so an account with more than 2,000 identities is undercounted; narrow with awsAccountId, identityType or search to see the rest.",
      inputSchema: ListDomainsInputSchema,
      outputSchema: ListDomainsOutputSchema,
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
    },
    async (input) => {
      const resolved = requireApi(config);
      if (!resolved.ok) {
        return resolved.error;
      }
      const res = await apiRequest<ListDomainsApiResponse>(resolved.api, {
        method: 'GET',
        path: '/v1/domains',
        query: { awsAccountId: input.awsAccountId },
      });
      if (!res.ok) {
        return res.error;
      }

      const needle = input.search?.toLowerCase();
      // Rebuilt field by field: the output schema rejects any field it does not list.
      const allRows: Identity[] = (res.data.data ?? []).map((r) => ({
        identity: r.identity,
        identityType: r.identityType ?? null,
        sendingEnabled: r.sendingEnabled ?? null,
        verificationStatus: r.verificationStatus ?? null,
        awsAccountId: r.awsAccountId,
        region: r.region,
      }));
      const matched = allRows.filter(
        (row) =>
          (input.identityType === undefined || matchesType(row.identityType, input.identityType)) &&
          (needle === undefined || row.identity.toLowerCase().includes(needle))
      );
      const identities = matched.slice(0, MAX_IDENTITIES);
      const truncated = matched.length > MAX_IDENTITIES;
      const accounts: AccountSummary[] = (res.data.accounts ?? []).map((a) => ({
        id: a.id,
        accountId: a.accountId,
        region: a.region,
        reachable: a.reachable === true,
      }));

      const unreachable = accounts.filter((a) => !a.reachable);
      const notes: string[] = [];
      if (unreachable.length > 0) {
        notes.push(
          `Could not reach ${unreachable.length} account(s), so their identities are missing: ${unreachable.map((a) => a.id).join(', ')}. Run \`wraps platform update-role\`, then retry.`
        );
      }
      if (truncated) {
        notes.push(
          `Showing the first ${identities.length} of ${matched.length} matching identities. Narrow with awsAccountId, identityType or search to see the rest.`
        );
      }
      const head =
        identities.length === 0
          ? 'No sending identities match.'
          : `${identities.length} of ${matched.length} matching sending identities:`;
      const rows = identities.map(
        (r) =>
          `- ${r.identity} (${r.identityType ?? 'unknown type'}): ${r.verificationStatus ?? 'unknown'}, sending ${r.sendingEnabled === null ? 'unknown' : r.sendingEnabled ? 'enabled' : 'disabled'}, account ${r.awsAccountId}, ${r.region}`
      );
      const text = [head, ...rows, ...notes].join('\n');

      return textResult(text, {
        identities,
        accounts,
        totalBeforeCap: matched.length,
        truncated,
      });
    }
  );
}

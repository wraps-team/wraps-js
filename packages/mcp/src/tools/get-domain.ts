import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { apiRequest, seg, textResult } from '../api-client.ts';
import { type MCPConfig, requireApi } from '../config.ts';

const GetDomainInputSchema = {
  identity: z
    .string()
    .min(1)
    .max(253)
    .describe(
      'The domain (example.com) or email address (jo@example.com) to read, as SES knows it.'
    ),
  awsAccountId: z
    .string()
    .min(1)
    .max(36)
    .optional()
    .describe(
      'Optional. The Wraps id of one connected AWS account (the id field of list_aws_accounts), NOT the 12-digit AWS account number. Omit it to search every connected account, stopping at the first that has the identity.'
    ),
};

const GetDomainOutputSchema = {
  identity: z.string(),
  identityType: z.string().nullable().describe('DOMAIN, EMAIL_ADDRESS or MANAGED_DOMAIN.'),
  verifiedForSending: z.boolean(),
  verificationStatus: z.string().nullable().describe('SES verification status, e.g. SUCCESS.'),
  dkim: z
    .object({
      status: z.string().nullable(),
      signingAttributesOrigin: z.string().nullable(),
      tokens: z.array(z.string()).describe('The DKIM tokens behind the three CNAME records.'),
    })
    .nullable(),
  mailFromDomain: z
    .object({ domain: z.string(), status: z.string().nullable() })
    .nullable()
    .describe('The custom MAIL FROM domain, or null when none is set.'),
  feedbackForwarding: z.boolean(),
  configurationSet: z.string().nullable(),
  awsAccountId: z.string().describe('The Wraps id of the AWS account that holds the identity.'),
  region: z.string(),
  unreachableAccountIds: z
    .array(z.string())
    .describe('Accounts Wraps could not reach while searching. The identity may also exist there.'),
};

type GetDomainResponse = z.infer<z.ZodObject<typeof GetDomainOutputSchema>>;

/**
 * Verification and DKIM detail for one sending identity. Read-only. Calls
 * `GET /v1/domains/:identity`, which reads SES live in the first connected account that has it.
 */
export function registerGetDomain(server: McpServer, config: MCPConfig): void {
  server.registerTool(
    'get_domain',
    {
      description:
        'Get the verification and DKIM detail of one SES sending identity (a domain or an email address): verification status, DKIM status and tokens, custom MAIL FROM domain, feedback forwarding and configuration set. Use it after list_domains shows an identity that is pending or failed. The identity is read live from SES in the first connected AWS account that has it. Read-only. Pagination: none; the response is one record. Truncation: nothing is cut. A 404 means the awsAccountId is not in this organization, or no searched account has the identity; the error text says which. A 503 aws_account_unreachable means Wraps could not assume its role in any connected account; the error text names the fix. A 429 means SES or the Wraps API rate limit throttled the read; retry after a short delay.',
      inputSchema: GetDomainInputSchema,
      outputSchema: GetDomainOutputSchema,
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
    },
    async (input) => {
      const resolved = requireApi(config);
      if (!resolved.ok) {
        return resolved.error;
      }
      const res = await apiRequest<GetDomainResponse>(resolved.api, {
        method: 'GET',
        path: `/v1/domains/${seg(input.identity)}`,
        query: { awsAccountId: input.awsAccountId },
      });
      if (!res.ok) {
        return res.error;
      }

      // Rebuilt field by field: the output schema rejects any field it does not list.
      const r = res.data;
      const d: GetDomainResponse = {
        identity: r.identity,
        identityType: r.identityType ?? null,
        verifiedForSending: r.verifiedForSending === true,
        verificationStatus: r.verificationStatus ?? null,
        dkim: r.dkim
          ? {
              status: r.dkim.status ?? null,
              signingAttributesOrigin: r.dkim.signingAttributesOrigin ?? null,
              tokens: r.dkim.tokens ?? [],
            }
          : null,
        mailFromDomain: r.mailFromDomain
          ? { domain: r.mailFromDomain.domain, status: r.mailFromDomain.status ?? null }
          : null,
        feedbackForwarding: r.feedbackForwarding === true,
        configurationSet: r.configurationSet ?? null,
        awsAccountId: r.awsAccountId,
        region: r.region,
        unreachableAccountIds: r.unreachableAccountIds ?? [],
      };
      const dkim = d.dkim ? `DKIM ${d.dkim.status ?? 'unknown'}` : 'no DKIM record';
      const mailFrom = d.mailFromDomain
        ? `MAIL FROM ${d.mailFromDomain.domain} (${d.mailFromDomain.status ?? 'unknown'})`
        : 'no custom MAIL FROM';
      const lines = [
        `${d.identity} (${d.identityType ?? 'unknown type'}) in AWS account ${d.awsAccountId}, ${d.region}: ${d.verificationStatus ?? 'unknown'}, ${d.verifiedForSending ? 'verified for sending' : 'not verified for sending'}.`,
        `${dkim}; ${mailFrom}; feedback forwarding ${d.feedbackForwarding ? 'on' : 'off'}; configuration set ${d.configurationSet ?? 'none'}.`,
      ];
      if (d.unreachableAccountIds.length > 0) {
        lines.push(
          `Could not reach: ${d.unreachableAccountIds.join(', ')}. The identity may also exist there.`
        );
      }
      return textResult(lines.join('\n'), d);
    }
  );
}

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { apiRequest, errorResult, seg, textResult } from '../api-client.ts';
import type { MCPConfig } from '../config.ts';
import { requireApi } from '../config.ts';
import { confirmSchema, requireConfirm, requireWrite } from '../tool-guards.ts';
import { withUnknownOutcome } from './unknown-outcome.ts';

/**
 * Mirrors POST /v1/workflows/:workflowId/trigger/batch in apps/api/src/(ee)/routes/workflows.ts.
 * Class X: irreversible. The route reports failures as HTTP 200 with success: false in two
 * shapes: `error` when the whole call was refused (nothing started), and `errors` when some
 * contacts were not found while the runs for the others were queued. Only a call that started
 * nothing is an error result: an error after some runs started would invite a retry of the
 * whole list, and a second run for the contacts that already have one.
 */

const MAX_CONTACTS = 100;

const UNKNOWN_OUTCOME =
  'If this was a timeout, a network failure or a server error (HTTP 5xx), the API may have queued runs for some of these contacts before it failed: check list_workflow_executions before retrying, and never resend the whole list. After an HTTP 4xx refusal no run was queued.';

interface TriggerBatchResponse {
  success: boolean;
  workflowId?: string;
  workflowName?: string;
  triggered?: number;
  errors?: string[];
  error?: string;
}

const ContactSchema = z
  .object({
    contactId: z
      .string()
      .min(1)
      .max(36)
      .optional()
      .describe('Id of a contact who enters the workflow. Give this or contactEmail.'),
    contactEmail: z
      .string()
      .min(1)
      .max(255)
      .optional()
      .describe('Email of a contact who enters the workflow. Give this or contactId.'),
    data: z
      .record(z.string(), z.unknown())
      .optional()
      .describe("Event data for this contact's run, merged over the shared data."),
  })
  .refine((c) => (c.contactId === undefined) !== (c.contactEmail === undefined), {
    message: 'Each contact needs exactly one of contactId or contactEmail. Nothing was triggered.',
  });

const TriggerWorkflowForContactsInputSchema = {
  workflowId: z
    .string()
    .min(1)
    .max(36)
    .describe(
      'Workflow id, from list_workflows. The workflow must be enabled and have trigger type api.'
    ),
  contacts: z
    .array(ContactSchema)
    .min(1)
    .max(MAX_CONTACTS)
    .describe(`The contacts who enter the workflow, 1 to ${MAX_CONTACTS}.`),
  data: z
    .record(z.string(), z.unknown())
    .optional()
    .describe(
      'Event data shared by every run, available to its steps (for example a campaign name).'
    ),
  confirm: confirmSchema,
};

const TriggerWorkflowForContactsOutputSchema = {
  id: z.string().describe('The workflow id that was triggered.'),
  workflowName: z.string(),
  triggered: z
    .number()
    .int()
    .describe(
      "Runs queued, one per distinct contact. Their steps run after this call, and the workflow's re-entry, cooldown or concurrency settings can still drop a queued run. The API returns no execution ids here."
    ),
  errors: z
    .array(z.string())
    .describe(
      'One message per contact that was not found, so no run was queued for it. Empty when every contact was queued.'
    ),
};

export function registerTriggerWorkflowForContacts(server: McpServer, config: MCPConfig): void {
  server.registerTool(
    'trigger_workflow_for_contacts',
    {
      description:
        "Queue one run of an API-triggered workflow for each of up to 100 contacts in one call, so the workflow steps begin for each of them. Use this only when the user wants these specific contacts to enter the workflow: the steps can send real email or SMS to every contact listed. Identify each contact with exactly one of contactId or contactEmail. A contact's own data is merged over the shared data. A contact listed twice, or by both its id and its email, is queued once. triggered counts runs queued: the workflow's re-entry, cooldown and concurrency settings can still drop a queued run, so check list_workflow_executions for the runs that started. Requires confirm: true. Irreversible: the runs start and their sends cannot be recalled; you can stop a run afterwards with cancel_workflow_execution only while it is still running. The workflow must be enabled with trigger type api, or the call fails with no run queued. A contact that is not found gets no run and is listed in errors, while the others are still queued: that partial failure is not an error result, so check triggered and errors, and retry with only the failed contacts, never the whole list, or the others can get a second run. When the API answers (HTTP 200), the call is an error only when no run was queued. On a timeout, a network failure or a server error (HTTP 5xx), runs may already be queued: check list_workflow_executions before retrying, and never resend the whole list. Pagination: none; one call handles up to 100 contacts and sends one request. Truncation: nothing is cut; a list longer than 100 is refused, so split it into batches. Requires WRAPS_WRITE_ENABLED=true.",
      inputSchema: TriggerWorkflowForContactsInputSchema,
      outputSchema: TriggerWorkflowForContactsOutputSchema,
      annotations: { readOnlyHint: false, destructiveHint: true },
    },
    async (input) => {
      const writeRefusal = requireWrite(config);
      if (writeRefusal) {
        return writeRefusal;
      }
      const confirmRefusal = requireConfirm(input);
      if (confirmRefusal) {
        return confirmRefusal;
      }
      const resolved = requireApi(config);
      if (!resolved.ok) {
        return resolved.error;
      }
      const result = await apiRequest<TriggerBatchResponse>(resolved.api, {
        method: 'POST',
        path: `/v1/workflows/${seg(input.workflowId)}/trigger/batch`,
        body: { contacts: input.contacts, data: input.data },
      });
      if (!result.ok) {
        return withUnknownOutcome(result.error, UNKNOWN_OUTCOME);
      }
      const r = result.data;
      const workflowName = r.workflowName ?? '';
      const triggered = r.triggered ?? 0;
      const errors = r.errors ?? [];
      if (!r.success && triggered === 0) {
        // Nothing started: the workflow was refused (not found, not enabled, wrong trigger
        // type), or no listed contact was found.
        const cause =
          r.error ?? (errors.length > 0 ? errors.join('; ') : 'the API refused the request');
        return errorResult(
          `Workflow ${input.workflowId} was not triggered: ${cause}. Nothing was started. Fix the cause (for example, enable the workflow or check the contacts), then decide whether to retry.`
        );
      }
      const failed =
        errors.length > 0
          ? ` No run was queued for ${errors.length} contact(s): ${errors.join('; ')}. Retry with only those contacts, never the whole list, or the others can get a second run.`
          : '';
      return textResult(
        `Triggered workflow ${workflowName} (${input.workflowId}) for ${triggered} contact(s). The runs are queued and cannot be recalled, and the workflow's re-entry, cooldown or concurrency settings can still drop one; check them with list_workflow_executions.${failed}`,
        { id: input.workflowId, workflowName, triggered, errors }
      );
    }
  );
}

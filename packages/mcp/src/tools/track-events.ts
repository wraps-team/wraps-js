import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { apiRequest, textResult } from '../api-client.ts';
import type { MCPConfig } from '../config.ts';
import { requireApi } from '../config.ts';
import { confirmSchema, requireConfirm, requireWrite } from '../tool-guards.ts';

/**
 * Mirrors POST /v1/events/batch in apps/api/src/routes/events.ts. Class X: irreversible.
 * The route answers HTTP 200 with success: false when some events were skipped, and records
 * the rest, so a partial failure is a normal result here, not an error.
 */

const MAX_EVENTS = 100;

interface TrackEventsResponse {
  success: boolean;
  processed: number;
  workflowsTriggered: number;
  executionsResumed: number;
  errors: string[];
}

const EventSchema = z
  .object({
    name: z
      .string()
      .min(1)
      .max(255)
      .describe(
        "Event name, e.g. 'purchase.completed'. Use list_event_names to reuse an existing name."
      ),
    contactId: z
      .string()
      .min(1)
      .max(36)
      .optional()
      .describe('Contact id. Give exactly one of contactId, contactExternalId, or contactEmail.'),
    contactExternalId: z
      .string()
      .min(1)
      .max(255)
      .optional()
      .describe('Contact externalId, your own id for the contact.'),
    contactEmail: z.string().email().max(255).optional().describe('Contact email.'),
    properties: z
      .record(z.string(), z.unknown())
      .optional()
      .describe('Free-form event properties, stored with the event and available to workflows.'),
  })
  .refine(
    (event) =>
      [event.contactId, event.contactExternalId, event.contactEmail].filter(
        (key) => key !== undefined
      ).length === 1,
    {
      message:
        'Each event needs exactly one of contactId, contactExternalId, or contactEmail. Nothing was recorded.',
    }
  );

const TrackEventsInputSchema = {
  events: z
    .array(EventSchema)
    .min(1)
    .max(MAX_EVENTS)
    .describe(`The events to record, 1 to ${MAX_EVENTS}, each for one existing contact.`),
  confirm: confirmSchema,
};

const TrackEventsOutputSchema = {
  success: z.boolean().describe('True when every event was recorded.'),
  processed: z
    .number()
    .int()
    .describe('Events recorded. Only these count toward the plan event allowance.'),
  workflowsTriggered: z
    .number()
    .int()
    .describe('Workflows started by these events. They may send email or SMS to the contacts.'),
  executionsResumed: z
    .number()
    .int()
    .describe('Waiting workflow executions resumed by these events.'),
  errors: z
    .array(z.string())
    .describe(
      'One message per skipped event, naming the event (not the contact) whose contact was not found. Empty when all were recorded.'
    ),
};

export function registerTrackEvents(server: McpServer, config: MCPConfig): void {
  server.registerTool(
    'track_events',
    {
      description:
        'Record up to 100 custom events in one call, each for one existing contact. Requires confirm: true. This is irreversible: each recorded event is stored and counts toward the plan event allowance, and it can START workflows that send email or SMS to the contact and RESUME workflow steps that are waiting for that event name. Only call it when the user has asked for these events to be recorded; to read existing events use list_events instead. Identify the contact of each event with exactly one of contactId, contactExternalId, or contactEmail. Unlike track_event, it never creates a contact: an event whose contact is not found is skipped and listed in errors, and the other events are still recorded. A partial failure is not an error result: check success, processed and errors, and do not resend the events that were recorded. Pagination: none, the result is one record of counts. Truncation: nothing is cut; a list longer than 100 is refused, so split it into batches. Refused with HTTP 429 when the monthly event allowance is exhausted. Requires write mode (WRAPS_WRITE_ENABLED=true).',
      inputSchema: TrackEventsInputSchema,
      outputSchema: TrackEventsOutputSchema,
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
      const res = await apiRequest<TrackEventsResponse>(resolved.api, {
        method: 'POST',
        path: '/v1/events/batch',
        body: { events: input.events },
      });
      if (!res.ok) {
        return res.error;
      }
      const r = res.data;
      const skipped =
        r.errors.length > 0
          ? ` Skipped ${r.errors.length}: ${r.errors.join('; ')}. The other events were recorded; resend only the skipped ones after fixing their contact.`
          : '';
      return textResult(
        `Recorded ${r.processed} of ${input.events.length} event(s). Workflows triggered: ${r.workflowsTriggered}. Waiting executions resumed: ${r.executionsResumed}.${skipped}`,
        {
          success: r.success,
          processed: r.processed,
          workflowsTriggered: r.workflowsTriggered,
          executionsResumed: r.executionsResumed,
          errors: r.errors,
        }
      );
    }
  );
}

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { apiRequest, textResult } from '../api-client.ts';
import type { MCPConfig } from '../config.ts';
import { requireApi } from '../config.ts';
import { confirmSchema, requireConfirm, requireWrite } from '../tool-guards.ts';

/**
 * Mirrors DELETE /v1/contacts (body { ids }) in apps/api/src/routes/contacts.ts. Class X:
 * irreversible. The route matches ids exactly against contact ids, which are UUIDs, and
 * returns only a count, so an email or externalId would silently delete nothing: the schema
 * refuses anything but a UUID.
 */

const MAX_IDS = 100;

const DeleteContactsInputSchema = {
  ids: z
    .array(z.uuid().describe('A contact UUID: the id field from list_contacts or get_contact.'))
    .min(1)
    .max(MAX_IDS)
    .describe(
      `The contact UUIDs to delete, 1 to ${MAX_IDS}. Emails and externalIds are refused here; use delete_contact for those.`
    ),
  confirm: confirmSchema,
};

const DeleteContactsOutputSchema = {
  deleted: z
    .number()
    .int()
    .describe(
      'How many contacts were deleted. Lower than the number of ids when some were not contacts of this organization.'
    ),
};

interface DeleteContactsResponse {
  success: boolean;
  deleted: number;
}

export function registerDeleteContacts(server: McpServer, config: MCPConfig): void {
  server.registerTool(
    'delete_contacts',
    {
      description:
        'Permanently delete up to 100 contacts by contact UUID in one call. This cannot be undone: each contact record is removed from Wraps. Ids must be contact UUIDs (the id field from list_contacts or get_contact); to delete by email or externalId, use delete_contact one contact at a time. Duplicate ids are sent once. The API reports only how many contacts were deleted, not which ids were not found: an id that is not a contact of this organization is skipped, so deleted can be lower than the number of ids. Requires confirm: true, and set it only after the user has confirmed which contacts to delete. To stop emailing contacts without deleting them, use update_contact (emailStatus) or set_contact_topics instead. Pagination: none; one call handles up to 100 ids and sends one request. Truncation: nothing is cut; a list longer than 100 is refused, not partly deleted, so split it into batches. Requires WRAPS_WRITE_ENABLED=true.',
      inputSchema: DeleteContactsInputSchema,
      outputSchema: DeleteContactsOutputSchema,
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

      const ids = [...new Set(input.ids)];
      const result = await apiRequest<DeleteContactsResponse>(resolved.api, {
        method: 'DELETE',
        path: '/v1/contacts',
        body: { ids },
      });
      if (!result.ok) {
        return result.error;
      }

      const { deleted } = result.data;
      const skipped =
        deleted < ids.length
          ? ` ${ids.length - deleted} id(s) were not contacts of this organization and were skipped; the API does not say which.`
          : '';
      return textResult(
        `Deleted ${deleted} of ${ids.length} contact(s). This cannot be undone.${skipped}`,
        { deleted }
      );
    }
  );
}

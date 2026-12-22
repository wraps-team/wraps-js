import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { MCPConfig } from '../config.ts';
import { editorToolsEnabledLocally } from '../editor-tools.ts';
import { registerAddSuppression } from './add-suppression.ts';
import { registerApplyTemplateOps } from './apply-template-ops.ts';
import { registerApproveAgentApproval } from './approve-agent-approval.ts';
import { registerCancelBroadcast } from './cancel-broadcast.ts';
import { registerCancelWorkflowExecution } from './cancel-workflow-execution.ts';
import { registerCreateAgent } from './create-agent.ts';
import { registerCreateBrandKit } from './create-brand-kit.ts';
import { registerCreateBroadcast } from './create-broadcast.ts';
import { registerCreateContact } from './create-contact.ts';
import { registerCreateSegment } from './create-segment.ts';
import { registerCreateTemplate } from './create-template.ts';
import { registerCreateTopic } from './create-topic.ts';
import { registerDeleteBrandKit } from './delete-brand-kit.ts';
import { registerDeleteContact } from './delete-contact.ts';
import { registerDeleteContacts } from './delete-contacts.ts';
import { registerDeleteSegment } from './delete-segment.ts';
import { registerDeleteTemplate } from './delete-template.ts';
import { registerDeleteTopic } from './delete-topic.ts';
import { registerDisableWorkflowSchedule } from './disable-workflow-schedule.ts';
import { registerDuplicateBroadcast } from './duplicate-broadcast.ts';
import { registerDuplicateTemplate } from './duplicate-template.ts';
import { registerEmailCheck } from './email-check.ts';
import { registerEnableWorkflowSchedule } from './enable-workflow-schedule.ts';
import { registerExportContacts } from './export-contacts.ts';
import { registerGetAccountHealth } from './get-account-health.ts';
import { registerGetBrandKit } from './get-brand-kit.ts';
import { registerGetBroadcast } from './get-broadcast.ts';
import { registerGetBroadcastClicks } from './get-broadcast-clicks.ts';
import { registerGetBroadcastContent } from './get-broadcast-content.ts';
import { registerGetContact } from './get-contact.ts';
import { registerGetDomain } from './get-domain.ts';
import { registerGetEmailLog } from './get-email-log.ts';
import { registerGetEmailMetrics } from './get-email-metrics.ts';
import { registerGetEvent } from './get-event.ts';
import { registerGetEventAnalytics } from './get-event-analytics.ts';
import { registerGetInboundEmail } from './get-inbound-email.ts';
import { registerGetLibraryFile } from './get-library-file.ts';
import { registerGetSegment } from './get-segment.ts';
import { registerGetTemplate } from './get-template.ts';
import { registerGetTemplateTree } from './get-template-tree.ts';
import { registerGetTopic } from './get-topic.ts';
import { registerGetWorkflow } from './get-workflow.ts';
import { registerGetWorkflowExecution } from './get-workflow-execution.ts';
import { registerImportContacts } from './import-contacts.ts';
import { registerKillAgent } from './kill-agent.ts';
import { registerListAccountSuppressions } from './list-account-suppressions.ts';
import { registerListAgentApprovals } from './list-agent-approvals.ts';
import { registerListAgents } from './list-agents.ts';
import { registerListAwsAccounts } from './list-aws-accounts.ts';
import { registerListBrandKits } from './list-brand-kits.ts';
import { registerListBroadcastRecipients } from './list-broadcast-recipients.ts';
import { registerListBroadcasts } from './list-broadcasts.ts';
import { registerListContacts } from './list-contacts.ts';
import { registerListDomains } from './list-domains.ts';
import { registerListEmailLogs } from './list-email-logs.ts';
import { registerListEventNames } from './list-event-names.ts';
import { registerListEvents } from './list-events.ts';
import { registerListInboundEmails } from './list-inbound-emails.ts';
import { registerListLibraryFiles } from './list-library-files.ts';
import { registerListSegments } from './list-segments.ts';
import { registerListTemplates } from './list-templates.ts';
import { registerListTopicSubscribers } from './list-topic-subscribers.ts';
import { registerListTopics } from './list-topics.ts';
import { registerListWorkflowExecutions } from './list-workflow-executions.ts';
import { registerListWorkflows } from './list-workflows.ts';
import { registerPreviewSegment } from './preview-segment.ts';
import { registerPublishTemplate } from './publish-template.ts';
import { registerPutLibraryFile } from './put-library-file.ts';
import { registerRejectAgentApproval } from './reject-agent-approval.ts';
import { registerRemoveSuppression } from './remove-suppression.ts';
import { registerRenderTemplate } from './render-template.ts';
import { registerResumeBroadcast } from './resume-broadcast.ts';
import { registerRetryWorkflowExecution } from './retry-workflow-execution.ts';
import { registerSendBroadcast } from './send-broadcast.ts';
import { registerSetAgentPolicy } from './set-agent-policy.ts';
import { registerSetContactTopics } from './set-contact-topics.ts';
import { registerSetDefaultBrandKit } from './set-default-brand-kit.ts';
import { registerTrackEvent } from './track-event.ts';
import { registerTrackEvents } from './track-events.ts';
import { registerTriggerWorkflow } from './trigger-workflow.ts';
import { registerTriggerWorkflowForContacts } from './trigger-workflow-for-contacts.ts';
import { registerUpdateBrandKit } from './update-brand-kit.ts';
import { registerUpdateBroadcast } from './update-broadcast.ts';
import { registerUpdateContact } from './update-contact.ts';
import { registerUpdateSegment } from './update-segment.ts';
import { registerUpdateTemplate } from './update-template.ts';
import { registerUpdateTopic } from './update-topic.ts';
import { registerValidateContactEmails } from './validate-contact-emails.ts';

/** `server`, except that `registerTool` skips the names in `excluded`. */
function withoutTools(server: McpServer, excluded: ReadonlySet<string>): McpServer {
  if (excluded.size === 0) {
    return server;
  }
  const view = Object.create(server) as McpServer;
  (view as unknown as { registerTool: unknown }).registerTool = (
    name: string,
    ...rest: unknown[]
  ) => {
    if (excluded.has(name)) {
      return undefined;
    }
    return (server.registerTool as (...args: unknown[]) => unknown).call(server, name, ...rest);
  };
  return view;
}

/**
 * Register every tool that talks to the Wraps API (and only those: nothing here touches AWS
 * directly). Called by `registerAllTools` for stdio with `hosted: false`, and by the hosted
 * server with `hosted: true`, which leaves out the agent tools that add capability
 * (`approve_agent_approval`, `create_agent`, `set_agent_policy`).
 *
 * `excludeTools` names tools to leave unregistered. The template editor tools register when
 * `hosted` (visibility there is the host's call, through `excludeTools`) or when stdio sets
 * `WRAPS_MCP_EDITOR_TOOLS=1`.
 */
export function registerApiTools(
  rawServer: McpServer,
  config: MCPConfig,
  { hosted, excludeTools }: { hosted: boolean; excludeTools?: readonly string[] }
): void {
  const server = withoutTools(rawServer, new Set(excludeTools));
  // API-backed tools (registered only with Wraps credentials).
  registerListContacts(server, config);
  registerGetContact(server, config);
  registerCreateContact(server, config);
  registerUpdateContact(server, config);
  registerSetContactTopics(server, config);
  registerDeleteContact(server, config);
  registerValidateContactEmails(server, config);
  registerImportContacts(server, config);
  registerExportContacts(server, config);
  registerListSegments(server, config);
  registerGetSegment(server, config);
  registerPreviewSegment(server, config);
  registerCreateSegment(server, config);
  registerUpdateSegment(server, config);
  registerDeleteSegment(server, config);
  registerListTopics(server, config);
  registerGetTopic(server, config);
  registerListTopicSubscribers(server, config);
  registerCreateTopic(server, config);
  registerUpdateTopic(server, config);
  registerDeleteTopic(server, config);
  registerListTemplates(server, config);
  registerGetTemplate(server, config);
  registerCreateTemplate(server, config);
  registerUpdateTemplate(server, config);
  if (hosted || editorToolsEnabledLocally()) {
    registerGetTemplateTree(server, config);
    registerApplyTemplateOps(server, config);
    registerRenderTemplate(server, config);
    registerListLibraryFiles(server, config);
    registerGetLibraryFile(server, config);
    registerPutLibraryFile(server, config);
  }
  registerDuplicateTemplate(server, config);
  registerPublishTemplate(server, config);
  registerDeleteTemplate(server, config);
  registerListBroadcasts(server, config);
  registerGetBroadcast(server, config);
  registerGetBroadcastContent(server, config);
  registerListBroadcastRecipients(server, config);
  registerGetBroadcastClicks(server, config);
  registerCreateBroadcast(server, config);
  registerUpdateBroadcast(server, config);
  registerDuplicateBroadcast(server, config);
  registerSendBroadcast(server, config);
  registerResumeBroadcast(server, config);
  registerCancelBroadcast(server, config);
  registerListEvents(server, config);
  registerGetEvent(server, config);
  registerGetEventAnalytics(server, config);
  registerListEventNames(server, config);
  registerTrackEvent(server, config);
  registerRemoveSuppression(server, config);
  registerAddSuppression(server, config);
  registerListWorkflows(server, config);
  registerGetWorkflow(server, config);
  registerListWorkflowExecutions(server, config);
  registerGetWorkflowExecution(server, config);
  registerEnableWorkflowSchedule(server, config);
  registerDisableWorkflowSchedule(server, config);
  registerTriggerWorkflow(server, config);
  // Bulk writes: one call acts on up to 100 contacts or events.
  registerDeleteContacts(server, config);
  registerTrackEvents(server, config);
  registerTriggerWorkflowForContacts(server, config);
  registerRetryWorkflowExecution(server, config);
  registerCancelWorkflowExecution(server, config);
  registerListAgentApprovals(server, config);
  registerListAgents(server, config);
  // Agent write tools (design Decision 2a, as amended). Killing an agent and rejecting a held
  // send only take capability away, so the hosted endpoint serves them. Approving a send,
  // creating an agent and setting a policy add capability: any key with `agents:write` could
  // approve its own held send or loosen its own policy, so those stay off hosted. None of the
  // five register in enforced mode.
  if (!config.enforcedMode) {
    registerKillAgent(server, config);
    registerRejectAgentApproval(server, config);
  }
  if (!hosted && !config.enforcedMode) {
    registerApproveAgentApproval(server, config);
    registerCreateAgent(server, config);
    registerSetAgentPolicy(server, config);
  }
  registerGetEmailMetrics(server, config);
  registerListEmailLogs(server, config);
  registerGetEmailLog(server, config);
  registerListInboundEmails(server, config);
  registerGetInboundEmail(server, config);
  registerListBrandKits(server, config);
  registerGetBrandKit(server, config);
  registerCreateBrandKit(server, config);
  registerUpdateBrandKit(server, config);
  registerSetDefaultBrandKit(server, config);
  registerDeleteBrandKit(server, config);
  registerGetAccountHealth(server, config);
  registerEmailCheck(server, config);
  // Connected AWS accounts, sending identities and the account-level suppression list.
  registerListAwsAccounts(server, config);
  registerListDomains(server, config);
  registerGetDomain(server, config);
  registerListAccountSuppressions(server, config);
}

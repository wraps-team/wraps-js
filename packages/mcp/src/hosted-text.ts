/**
 * Hosted wording for tool descriptions.
 *
 * The tool files describe the stdio server: they tell the caller to set `WRAPS_WRITE_ENABLED`,
 * edit the MCP config, or log in with the CLI. None of that applies to the hosted endpoint,
 * where writes are always on and the caller holds an API key. `toHostedText` drops or rewrites
 * those sentences, so the hosted server never advises something the caller cannot do.
 */

const WRITE_FLAG = 'WRAPS_WRITE_ENABLED=true';

/** Sentences that only make sense for the stdio server, dropped whole. */
const DROPPED_SENTENCES: RegExp[] = [
  // "Requires WRAPS_WRITE_ENABLED=true." / "Needs WRAPS_WRITE_ENABLED=true."
  new RegExp(`\\s*(?:Requires|Needs) ${WRITE_FLAG}\\.`, 'g'),
  // "Writes are gated: this needs WRAPS_WRITE_ENABLED=true."
  new RegExp(`\\s*Writes are gated: this needs ${WRITE_FLAG}\\.`, 'g'),
  // "Requires write mode (WRAPS_WRITE_ENABLED=true)."
  new RegExp(`\\s*Requires write mode \\(${WRITE_FLAG}\\)\\.`, 'g'),
  // "Set WRAPS_WRITE_ENABLED=true to enable sending." and "Set WRAPS_WRITE_ENABLED=true."
  new RegExp(`\\s*Set ${WRITE_FLAG}(?: to enable sending)?\\.`, 'g'),
  // "Not registered ... (WRAPS_AGENT_ID set) ..." : enforced mode does not exist when hosted.
  /\s*Not registered [^.]*\(WRAPS_AGENT_ID set\)[^.]*\./g,
];

/** Sentences rewritten, not dropped, because the caller still needs the rest of the point. */
const REWRITTEN_SENTENCES: [RegExp, string][] = [
  // Hosted serves kill_agent and reject_agent_approval but not set_agent_policy or
  // approve_agent_approval (design Decision 2a, as amended).
  // Hosted callers hold an API key, never a CLI login session.
  [
    /Requires an API key with the agents:write scope, or a Wraps CLI login session as an organization owner or admin; otherwise the call fails with 403\./g,
    'Requires an API key with the agents:write scope; otherwise the call fails with 403.',
  ],
  [
    /Use the id from here with kill_agent and set_agent_policy\./g,
    'Use the id from here with kill_agent.',
  ],
  [
    /For one message's own events use get_email_event_log, and for individual sends use list_recent_sends\./g,
    'For the individual sends in the Wraps send log use list_email_logs, and for one send use get_email_log.',
  ],
  [
    /Use status=PENDING to see sends waiting for approve_agent_approval or reject_agent_approval\./g,
    'Use status=PENDING to see sends waiting for approval; reject one with reject_agent_approval, or approve it in the Wraps dashboard.',
  ],
  [
    /Lookup: to check whether an address is suppressed, and why, call list_suppressions with `email` first; this tool does not look up or list\./g,
    'To see which addresses are suppressed, call list_account_suppressions; this tool does not look up or list suppressions.',
  ],
];

/** Clauses inside a sentence, removed with the conjunction that joins them. */
const DROPPED_CLAUSES: RegExp[] = [
  // "Requires confirm: true and WRAPS_WRITE_ENABLED=true." -> "Requires confirm: true."
  // "Requires confirm: true, and needs WRAPS_WRITE_ENABLED=true." -> "Requires confirm: true."
  new RegExp(`,? and (?:needs )?${WRITE_FLAG}`, 'g'),
];

/** The hedged role/scope hint, for any description that carries the stdio wording. */
const ROLE_HINT =
  /Your role \(for a wraps auth login session\), your API key's scopes \(for WRAPS_API_KEY\) or your plan does not allow this action\. Ask an organization admin to check your role or to create a key with the scope this action needs, or check your plan\./g;
const HOSTED_ROLE_HINT =
  "The API key's scopes or the organization's plan does not allow this action. Ask an organization admin for a key with the scope this action needs, or check the plan.";

/**
 * Rewrite one piece of tool text (a description or an input field description) for the hosted
 * server. Text with nothing stdio-specific in it comes back unchanged.
 */
export function toHostedText(text: string): string {
  let out = text.replace(ROLE_HINT, HOSTED_ROLE_HINT);
  for (const [re, replacement] of REWRITTEN_SENTENCES) {
    out = out.replace(re, replacement);
  }
  for (const re of DROPPED_SENTENCES) {
    out = out.replace(re, '');
  }
  for (const re of DROPPED_CLAUSES) {
    out = out.replace(re, '');
  }
  return out.trim();
}

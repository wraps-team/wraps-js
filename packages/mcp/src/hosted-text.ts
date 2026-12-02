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
  "The API key's scopes, its creator's role or the organization's plan does not allow this action. Ask an organization admin for a key with the scope this action needs, or check the plan.";

/**
 * Rewrite one piece of tool text (a description or an input field description) for the hosted
 * server. Text with nothing stdio-specific in it comes back unchanged.
 */
export function toHostedText(text: string): string {
  let out = text.replace(ROLE_HINT, HOSTED_ROLE_HINT);
  for (const re of DROPPED_SENTENCES) {
    out = out.replace(re, '');
  }
  for (const re of DROPPED_CLAUSES) {
    out = out.replace(re, '');
  }
  return out.trim();
}

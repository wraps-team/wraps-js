import type { ToolError } from '../config.ts';

/**
 * For a failed call to a route that does its work before it answers (records events, queues
 * workflow runs). On a timeout, a network failure or a 5xx the work may already be done, while
 * the generic error text says to retry. `apiRequest` does not report the status of a failure, so
 * the note is added to every failure and says which ones it applies to.
 */
export function withUnknownOutcome(error: ToolError, note: string): ToolError {
  const [first, ...rest] = error.content;
  if (first === undefined) {
    return { isError: true, content: [{ type: 'text', text: note }] };
  }
  return { isError: true, content: [{ type: 'text', text: `${first.text} ${note}` }, ...rest] };
}

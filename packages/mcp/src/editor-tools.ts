/**
 * The template editor tools. They are visible on the hosted endpoint unless the host excludes
 * them (`excludeTools`), and on stdio only with `WRAPS_MCP_EDITOR_TOOLS=1`.
 *
 * Exported from `api-tools.ts` and never from the package root: the root runs the stdio
 * `main()` at module scope.
 */
export const TEMPLATE_EDITOR_TOOLS = [
  'get_template_tree',
  'apply_template_ops',
  'render_template',
  'list_library_files',
  'get_library_file',
  'put_library_file',
] as const;

export type TemplateEditorTool = (typeof TEMPLATE_EDITOR_TOOLS)[number];

/** True when the local stdio server should offer the editor tools. Hosted ignores it. */
export function editorToolsEnabledLocally(): boolean {
  return process.env.WRAPS_MCP_EDITOR_TOOLS === '1';
}

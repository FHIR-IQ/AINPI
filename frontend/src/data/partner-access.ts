/**
 * Codes for the partner application (/access#partner). The database stores
 * the codes; the form and the admin alert show the labels. Organization types
 * are shared with the NPD MCP working group (src/data/npd-mcp.ts).
 */
export const VOLUMES = [
  { code: 'under_1k', label: 'Under 1,000 lookups a day' },
  { code: '1k_10k', label: '1,000 to 10,000 a day' },
  { code: '10k_100k', label: '10,000 to 100,000 a day' },
  { code: 'over_100k', label: 'More than 100,000 a day' },
  { code: 'unsure', label: 'Not sure yet' },
] as const;

export const DATA_WANTED = [
  { code: 'api', label: 'Search and roster API' },
  { code: 'mcp', label: 'MCP server for AI assistants' },
  { code: 'databricks', label: 'Release archive on Databricks' },
  { code: 'bulk', label: 'Bulk files' },
] as const;

export function labelFor(list: readonly { code: string; label: string }[], code: string): string {
  return list.find((x) => x.code === code)?.label ?? code;
}

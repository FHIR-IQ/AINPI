# AINPI agent skills

Eight agent skills for provider directory, healthcare and FHIR data. Each is a
folder holding one `SKILL.md` in the agentskills.io format (YAML frontmatter
with `name` and `description`, then instructions). They are written to go with
the AINPI MCP server (https://ainpi.dev/api/mcp) and the AINPI archive of the
CMS National Provider Directory on Databricks Marketplace, and each rule cites
the paper, federal report or AINPI finding it rests on.

AINPI is independent research. Nothing here is produced, reviewed or endorsed
by CMS or the NPD team.

| Skill | Use it when |
| --- | --- |
| `provider-directory` | querying the NDH archive or calling the AINPI MCP tools |
| `provider-data-answers` | writing SQL or tool calls over provider data and reporting numbers |
| `provider-data-quality` | auditing accuracy, completeness or currency of provider data |
| `provider-entity-resolution` | matching providers or organizations across sources |
| `provider-roster-reconciliation` | checking a roster against the NDH, NPPES, OIG and SAM.gov |
| `fhir-endpoint-assessment` | deciding whether a provider or payer is reachable over FHIR |
| `healthcare-data-analyst` | analysing healthcare, claims or FHIR data |
| `provider-data-mdm` | designing provider master data for credentialing, directories and quality measurement |

## Install

**Claude Code**, as a plugin from this repository:

```text
/plugin marketplace add FHIR-IQ/AINPI
/plugin install provider-data-skills@ainpi
```

**Any agent that reads agentskills.io skills**: copy the skill folders into
that agent's skills directory (for Claude Code without the plugin,
`~/.claude/skills/` or a project's `.claude/skills/`).

**With the MCP server**, which several skills call:

```text
claude mcp add --transport http ainpi https://ainpi.dev/api/mcp
```

## Licence

Apache-2.0, as the rest of this repository.

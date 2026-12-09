---
name: provider-data-answers
description: Answer questions over provider data with SQL and tool calls so that every number is grounded, reproducible and sourced, and abstain when the data cannot support an answer. Use when an agent writes SQL against provider tables (workspace.ainpi or similar), combines SQL with MCP lookups, or reports counts, rates or trends about practitioners, organizations, endpoints or directory quality.
---

# Grounded answers over provider data

Use this skill for how to answer, whatever the question. The
`provider-directory` skill holds the table-specific rules for
`workspace.ainpi`; read it before writing SQL there.

## Before writing SQL

- **Use the semantic layer first.** If a metric view or a published measure
  defines the number (the shared `measures` table, or a metric view such as
  `measure_series` where one exists), query it rather than rebuilding
  the definition. On an insurance-domain benchmark, a knowledge-graph layer
  (ontology plus mappings) over the SQL schema raised GPT-4 zero-shot accuracy
  from 16% to 54% (Sequeda et al. 2023).
- **Read the documentation and the data before the query.** Realistic
  warehouse tasks need schema documentation and a few exploratory reads
  (Lei et al. 2024), and value-level mistakes on large databases with messy values are
  common (Li et al. 2023). Look at the distinct values of a column before
  filtering on a literal: code systems and URLs change between releases.
- **Pin the release.** Filter or group by `release_date` in every query.

## Writing and checking the query

- For anything non-trivial, generate a few candidate queries and choose with
  a separate comparison step rather than taking the first (CHASE-SQL used a
  trained pairwise selector; Pourreza et al. 2024). Select worked examples by
  similarity to the question and to the expected query's structure (Gao et al.
  2023).
- Run a cheap version first (a `LIMIT`, a single state, an `EXPLAIN`) before a
  full scan.
- Reconcile with a published number when one exists. If the archive query and
  the published figure disagree, report both and the reason, or stop.
- Count people with `COUNT(DISTINCT ...)`, never rows of a repeating resource.

## Ground every claim in an observation

- Alternate reasoning with tool calls, and write a claim only after a tool
  result supports it (Yao et al. 2022, ReAct). Use a tool for any exact lookup
  or arithmetic rather than recalling it (Schick et al. 2023).
- Attach the source to each number: the table or tool, the release, and the
  query or finding id. Revise or drop any sentence the source does not support
  (Gao et al. 2022, RARR). Retrieve when the answer depends on data, and check
  the draft against what was retrieved (Asai et al. 2023, Self-RAG).

## Confidence and abstention

- State confidence in words, tied to evidence: "deterministic match on NPI",
  "inferred from name and state", "vendor claim, not CMS data".
  A GPT-3 model fine-tuned for it expressed well-calibrated confidence in
  words (Lin et al. 2022), but
  verbalized confidence tends to run high (Xiong et al. 2023), so do not use the
  model's own confidence as the only gate. Use the evidence tier.
- Abstain or ask when the data cannot answer: no release holds the field, the
  positive control failed, or the join's match rate is too low to support the
  claim. Say what would be needed to answer. Larger models' self-evaluation
  of their own answers was well calibrated on many tasks, but their sense of
  whether they know an answer was weaker on new tasks (Kadavath et al. 2022),
  so check self-assessment against outcomes before relying on it.

## The answer

Lead with the number and its denominator, then the release date, the
definition and its source, the evidence tier, and the caveats that change the
reading. Keep missing apart from zero. Do not present AINPI output as an
official CMS figure; AINPI is independent research.

## Sources

- Li J, et al. 2023. Can LLM Already Serve as A Database Interface? A BIg Bench
  for Large-Scale Database Grounded Text-to-SQLs (BIRD). arXiv:2305.03111.
  https://arxiv.org/abs/2305.03111
- Lei F, et al. 2024. Spider 2.0: Evaluating Language Models on Real-World
  Enterprise Text-to-SQL Workflows. arXiv:2411.07763.
  https://arxiv.org/abs/2411.07763
- Gao D, et al. 2023. Text-to-SQL Empowered by Large Language Models: A
  Benchmark Evaluation. arXiv:2308.15363. https://arxiv.org/abs/2308.15363
- Sequeda J, et al. 2023. A Benchmark to Understand the Role of Knowledge
  Graphs on Large Language Model's Accuracy for Question Answering on
  Enterprise SQL Databases. arXiv:2311.07509. https://arxiv.org/abs/2311.07509
- Pourreza M, et al. 2024. CHASE-SQL: Multi-Path Reasoning and Preference
  Optimized Candidate Selection in Text-to-SQL. arXiv:2410.01943.
  https://arxiv.org/abs/2410.01943
- Yao S, et al. 2022. ReAct: Synergizing Reasoning and Acting in Language
  Models. arXiv:2210.03629. https://arxiv.org/abs/2210.03629
- Schick T, et al. 2023. Toolformer: Language Models Can Teach Themselves to
  Use Tools. arXiv:2302.04761. https://arxiv.org/abs/2302.04761
- Gao L, et al. 2022. RARR: Researching and Revising What Language Models Say,
  Using Language Models. arXiv:2210.08726. https://arxiv.org/abs/2210.08726
- Asai A, et al. 2023. Self-RAG: Learning to Retrieve, Generate, and Critique
  through Self-Reflection. arXiv:2310.11511. https://arxiv.org/abs/2310.11511
- Kadavath S, et al. 2022. Language Models (Mostly) Know What They Know.
  arXiv:2207.05221. https://arxiv.org/abs/2207.05221
- Lin S, Hilton J, Evans O. 2022. Teaching Models to Express Their Uncertainty
  in Words. arXiv:2205.14334. https://arxiv.org/abs/2205.14334
- Xiong M, et al. 2023. Can LLMs Express Their Uncertainty? An Empirical
  Evaluation of Confidence Elicitation in LLMs. arXiv:2306.13063.
  https://arxiv.org/abs/2306.13063

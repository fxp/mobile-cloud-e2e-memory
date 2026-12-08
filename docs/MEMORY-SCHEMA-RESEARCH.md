# MemoryKit record schema: research and decision

Status: implemented locally as `memorykit/2` (2026-12-08). This is a **MemoryKit proposal**, not an adopted industry standard. The evidence supports shared *dimensions* of annotation; exact names and enum values remain MemoryKit conventions.

## Evidence and choice

| Candidate annotation | Evidence | MemoryKit decision |
| --- | --- | --- |
| Provenance and evidence pointers | [W3C PROV-O](https://www.w3.org/TR/prov-o/) models entities, activities, agents and derivation. [Graphiti](https://github.com/getzep/graphiti) traces facts to source episodes. [COLLABMEM](https://aclanthology.org/2026.emnlp-main.1194/) tests correct source and role-scoped sharing. | Required `provenance.sourceKind`, optional `sourceRef` and `evidence[]`. An authenticated writer is also recorded by the service as `agentId`. A writer's source claim is **not** independently verified. |
| Three distinct times | [Graphiti](https://github.com/getzep/graphiti) separates validity windows from when a fact entered the graph; [W3C OWL-Time](https://www.w3.org/TR/owl-time/) provides interval vocabulary. | `createdAt` is service ingestion time; `temporal.observedAt` is when source material was observed; `validFrom`/`validUntil` describe when the claim holds in the world. All supplied times require an explicit timezone. |
| Uncertainty | [Hindsight](https://aclanthology.org/2026.acl-demo.27/) separates beliefs and facts and records confidence for opinions. [Agent Zero Memory](https://arxiv.org/abs/2608.29606) emphasizes evidence-grounded answers. | Optional `confidence` in `[0,1]`. It is writer supplied, not a verified probability. Absence means unknown, not `1`. |
| Validity versus visibility | [MemFSM](https://aclanthology.org/2026.emnlp-main.260/) distinguishes whether a claim is still valid from whether a historical query should surface it. | Record validity is annotated; access visibility still follows the existing per-type grant. No automatic filtering on validity yet, because the current API has no time-aware query or supersession operation. |
| Portable syntax | [JSON Schema 2020-12](https://json-schema.org/draft/2020-12) supplies a machine-readable validation format. A newer [agent-memory-spec proposal](https://github.com/howlowck/agent-memory-spec) also uses scope, provenance, episodes and a body, but is not an established cross-vendor standard. | `GET /v1/mk/schema` publishes the JSON Schema. The current `mk.type.*` catalog remains the authorization domain, separate from record annotations. |

This selects provenance, evidence, temporal validity and optional confidence as the most promising common contract. It deliberately does not standardize a fact/opinion/episode taxonomy or pretend that any one vendor's fields are an industry standard. Future lifecycle fields need explicit update, supersede and historical retrieval behavior before they can be safely promised. The canonical machine-readable file is [`schemas/memorykit-2.schema.json`](../schemas/memorykit-2.schema.json).

## Encrypted plaintext record

```json
{
  "schema": "memorykit/2",
  "content": "用户说下次出差优先高铁",
  "annotations": {
    "provenance": { "sourceKind": "user_statement", "sourceRef": "conversation:42" },
    "temporal": {
      "observedAt": "2026-12-08T10:00:00+08:00",
      "validFrom": "2026-12-08T10:00:00+08:00"
    },
    "evidence": [{ "ref": "conversation:42", "span": "turn:7" }]
  }
}
```

`sourceKind` values are `agent_entry`, `user_statement`, `tool_result`, `document`, `agent_inference`, and `import`. The default is `agent_entry` when the writer does not supply an annotation. `confidence` is optional. `validUntil` is an exclusive end time and must be later than `validFrom` when both appear. `sourceRef` and evidence references are opaque identifiers; consumers decide how to resolve them. These identifiers must not carry authentication secrets.

The legacy HTTP API accepts `annotations` beside `content` and `type`; its service encrypts the record. The independent Vault path uses `cloud-envelope.seal(type, content, publicKey, annotations)` and encrypts on the Agent before upload. `cloud-envelope.openRecord(...)` returns the structured record; `open(...)` still returns the content string. The Vault cannot inspect or validate encrypted annotations supplied by an arbitrary client; trusted Agent clients must use the schema validator. Both paths retain read compatibility with v1 content-only records.

The server keeps only routing metadata (`type`, writer `agentId`, `createdAt`, tags) outside ciphertext. Standard annotations, including evidence references, stay encrypted. The legacy free-form `metadata` field on the older HTTP API remains plaintext; callers should use `annotations` for the new fields. Type authorization, not provenance or confidence, still determines who may read a record.

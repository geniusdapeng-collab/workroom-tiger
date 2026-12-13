# Research map data

The map lets readers compare a report’s full scan with the stocks the model named. It uses the existing public dashboard and research ledger. The account ledger, order permissions, research profile and model instructions stay unchanged.

## What each row means

The optional `atlas` object on a version 2 research record contains exactly three arrays.

| Array | Fields | Interpretation |
| --- | --- | --- |
| `pool` | `code, ok, block, watch, setup, action, quote, reason, setupReason, riskReason` | One row per scanned symbol. The count equals `universeSize`. The three gate values `quote`, `ok` and `setup` describe market data, basic eligibility and entry shape. `true` means passed, `false` means rejected, and `null` means unknown or inapplicable. |
| `chains` | `name, score, phase, leader, rotation, hot` | Industry cycle readings from this run. Scores range from 0 to 10. A missing reading stays null. An empty leader means the report identified no leading segment. |
| `stocks` | `code, group, key` | Candidates evaluated in detail, including candidates without a model action. The group comes from the matching chain ID. A missing group is `未标注`. A zero or absent reading reported as null yields a null key level. A key level describes the chart and grants no permission to open a position. |

Each action matches the same symbol’s execution card or is null. The `watch` flag means the action was `watch`. The `block` flag records the specific reason code `market_block`. Other restrictions remain visible in the reason fields. Multiple codes use the separator `、`. A false block flag alone does not establish eligibility.

## From verified run to public dashboard

1. [The controlled publisher](sync-research.mjs) checks both CLI responses and the sealed request and receipt. An older run without a research audit skips report reading and retains its original decision format.
2. For an audited run, the publisher constructs `work/reports/result_YYYYMMDD.json` from the receipt’s New York research date. The receipt artifact list and both CLI reference lists must each contain exactly one matching JSON reference with the same byte count and SHA-256. The reader rejects redirected paths and checks the opened file’s type, size and digest before parsing. The file open flags follow the [Node.js filesystem documentation](https://nodejs.org/docs/latest-v24.x/api/fs.html#file-open-constants).
3. The publisher compares the report with the verified summary, including freshness, scan counts, the disclosed candidate prefix, model evidence, decisions and each named stock’s close. It recomputes status and reason counts for the four displayed gates against the [independently verified audit](../trading_system/research_audit.py). Conflicts stop publication.
4. [Schema validation](lib/schema.mjs) checks membership, action consistency, numeric limits and field names on submission and ledger reload. The [public projection](lib/projection.mjs) selects the fields listed above. Private report contents, paper balances and source paths stay outside the map.
5. Each new sync checkpoint stores a digest of the exact payload. A retry checks the digest before contacting the website. Old checkpoints without a map and without a digest remain readable. The operator must keep the checkpoint directory private. A local digest cannot certify a file if someone can replace both the payload and its digest.

The private JSON result has a 16 MiB read limit. The existing bounded parser still enforces its depth and element limits. The website submission limit remains 1 MiB. A publishing token grants access to the write API, which validates the submission and cannot inspect the private run. Use the controlled publisher to establish the evidence chain.

## Deployment and recovery

Upgrade the website reader and backup tools before the publisher. Existing records need no migration. Once an enriched record has been accepted, keep an atlas-capable ledger reader even if the visual interface rolls back. Older strict readers reject the additional field. Never edit an accepted entry to remove it.

[Local contract tests](test/research-atlas.test.mjs) use synthetic inputs and loopback HTTP. They cover report identity, data minimization, prior records, changed checkpoints, concurrent submissions and ledger restart. They place no orders and make no model requests.

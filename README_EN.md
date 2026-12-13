# Tiger Global Asset Management (TGAM)

Tiger is a multi-market research and paper asset-management system. It screens securities, gathers public evidence, applies numeric risk checks, and records paper decisions and account activity. The controlled public-intelligence workflow uses the US-equity profile described below.

Tiger Global Asset Management (TGAM) uses the [Caishen AI trading system](docs/CAISHEN_README.md) (v6.3) as its trading kernel and [WorkLoom IM](governance/README.md) as its governance shell.

[TigerBot White Paper on Short-Term US Equity Trading](reports/AI短线美股交易白皮书_20261212.pdf) · [Editable Chinese text](reports/AI短线美股交易白皮书_20261212.md) · [July archive](reports/AI短线美股交易白皮书_20260730.pdf)

Tiger uses `us-short-swing-v1` for new long-only US paper plans under `us-public-intelligence-paper-v2`. This change leaves the A-share, Hong Kong, demonstration and historical workflows under their own rules.

**This system currently runs in paper trading only. It is not investment advice and promises no returns.**

## Architecture: Trading Kernel + Governance Shell

```
┌──────────── WorkLoom IM Governance Shell (governance/, TypeScript) ───────────┐
│ Five-element event store (hash-chain audit) · Fence engine (white-paper       │
│ thresholds → block-level baseline) · Quest orchestration · night-shift watch  │
│ · Approval cards · Organizational memory · site (accountability UI)           │
│ ┌────────── Caishen Trading Kernel (repo root, Python, fully preserved) ────┐ │
│ │ 21-step pipeline · six-layer decision stack (L0 scan / L1 MRS / L2 SHS /  │ │
│ │ L2b ICS / L3 TSS / L4 risk) · SearchHub 6 sources · 7-ring quote fallback │ │
│ │ · zero-baseline discipline · journal → WFA → DSR · paper-trading engine   │ │
│ │ · self-contained HTML daily report · review loop (Zhuge team: daily       │ │
│ │ attribution / weekly checkup / monthly WFA proposal with approval flow)   │ │
│ │ · engineering red lines (LLM irreversibility / passthrough logging /      │ │
│ │ step roll-call)                                                           │ │
│ └───────────────────────────────────────────────────────────────────────────┘ │
└────────────────────────────────────────────────────────────────────────────────┘
```

- **Trading kernel**: the repo root is the Caishen system; [original README here](docs/CAISHEN_README.md). Shared settings live in `trading_system/config.py`. The US paper strategy also uses `trading_system/short_swing.py` for dated setups and `trading_system/swing_risk.py` for its additional limits.
- **Governance shell**: `governance/` is the WorkLoom IM base — governance only, never decisions. It turns every trading action into an accountable event and turns white-paper red lines into a second, machine-level lock. Integration design: [docs/GOVERNANCE.md](docs/GOVERNANCE.md).
- **Industry role bundle**: `governance/bundles/trading/` — AI fund-manager team presets, three-layer fence packs, and investment skills (a stub pointer remains at `bundles/trading/`).

## Quick Start (Trading Kernel)

For dialogue-only operation through Codex or Qoder, start with the
[operator guide](docs/TIGER-OPERATOR.md) and [client setup](docs/AGENT-CLIENTS.md).
The outer agent prepares fixed CLI/MCP requests, preserves the original task
identity through reconnects, and reports completion only after independent
receipt verification. Keep one trusted state root for a continuing paper account
and profile; a new daily task changes its logical idempotency key.

```bash
pip install -r requirements.txt
python3 -m pytest tests/ -q          # trading-kernel test suite
python3 main.py --demo               # offline demo (synthetic data, end-to-end 21 steps)
python3 main.py --universe full --top 30 --picks 8   # legacy full-universe research entry

# S6 review loop & approval flow
python3 main.py --review-list                              # list WFA parameter proposals
python3 main.py --review-approve <id>                      # approve → effective next day, disclosed
python3 main.py --review-reject <id> --reason "..."        # reject (reason required)
```

## Controlled Research and Evidence Acquisition

New controlled AI research explicitly selects `us-public-intelligence-paper-v2`
through the Tiger CLI/MCP workflow. It binds a separately frozen numeric research
frontier, registered-source acquisition, original documents/attachments, typed
subject/event/time evidence, target-specific eligibility and an immutable bundle.
Missing evidence remains a gap with null semantic scores. All five semantic
stages still require the admitted DeepSeek model; optional discovery providers
do not replace that text model or numeric risk gates. Historical profiles and
their original receipts retain their original verification rules.

The independent `node scripts/tiger-intelligence.mjs sync|monitor|status|evidence`
entry defaults to read-only access and has bounded, trusted startup options. It
does not call a text model, connect an account or place an order. The offline
benchmark ships 100 explicitly synthetic contract fixtures across five strata;
these are not human-labelled financial gold or measurements of real providers.
See [the acquisition guide](docs/INTELLIGENCE-ACQUISITION.md) and
[the Agent guide](docs/AGENT-CLIENTS.md) for requests, credentials, limits,
failure states and production-validation boundaries.

## US paper trading rules in the 2026.12.12 edition

1. Check market permission, sector participation, industry evidence and the order of events in the entry setup. Both the raw and adjusted entry scores must qualify.
2. Give a new plan one eligible session. Require the entry price to clear the key level and the stop while staying within the approved ceiling. After costs, the room to confirmed resistance must cover at least the initial risk.
3. Count the first simulated fill as D1, review on D3 and schedule the standard exit for D5. A possible extension through D15 is a separate study.
4. Report directional accuracy, net outcomes on closed paper trades and actual account fills separately. The examples illustrate calculations and make no claim of improved performance.

## Document Map

| Document | Description |
|---|---|
| [docs/CAISHEN_README.md](docs/CAISHEN_README.md) | Full documentation of the Caishen trading kernel (v6.3) |
| [TigerBot White Paper on Short-Term US Equity Trading](reports/AI短线美股交易白皮书_20261212.pdf) · [Markdown](reports/AI短线美股交易白皮书_20261212.md) | 2026.12.12 edition, 32 pages in Chinese |
| [docs/GOVERNANCE.md](docs/GOVERNANCE.md) | WorkLoom governance shell integration design |
| [docs/PROJECT_INTRO.md](docs/PROJECT_INTRO.md) / [docs/PROJECT_INTRO_EN.md](docs/PROJECT_INTRO_EN.md) | Project introduction (Chinese / English) |
| [research/UPGRADE_PLAN_v3.md](research/UPGRADE_PLAN_v3.md) | Upgrade plan v3 (Caishen-centric edition, confirmed) |
| [research/01_benchmark.html](research/01_benchmark.html) | Research 1: deep dive on industry benchmarks (Bridgewater AIA and 8 others) |
| [research/02_frontline.html](research/02_frontline.html) | Research 2: frontline investment-team workflows and know-how |
| [docs/AGENT_CENSUS.md](docs/AGENT_CENSUS.md) | Agent census (20 agents/modules classified) |
| [docs/DATA_HYGIENE.md](docs/DATA_HYGIENE.md) | Data hygiene discipline |
| [docs/INTELLIGENCE-ACQUISITION.md](docs/INTELLIGENCE-ACQUISITION.md) | Registered-source acquisition, evidence bundles and offline evaluation |
| [docs/PUBLIC_VERIFICATION.md](docs/PUBLIC_VERIFICATION.md) | Public paper-trading verification charter |

## Compliance Statement

This system is a technical research and simulation project: **paper trading only, no real orders**; it is not investment advice; free market-data sources carry delays (annotated in reports). Live trading would require separate integration with a licensed broker and compliance with each market's regulations (US SEC 15c3-5, CN program-trading filing, HK SFC).

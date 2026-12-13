# Reading the Tiger research map

The map is a read-only view of published research. It never starts a model job or sends an order. The existing report, stock cards, record history, execution reports and methodology remain available below the interactive section.

## What the charts measure

* The first view covers the names in one verified edition. The map groups them by disclosed chain, direction or action. Select a circle or a list row for the original explanations, conditions, source links and past appearances. Search accepts the code, Chinese name, industry and group. A missing chain is shown separately.
* A one- or five-session move uses the last complete exchange session for that stock and the close one or five sessions earlier in the same refreshed series. The circle radius scales with the square root of the absolute move and retains a minimum target for input. Group layouts fit the available space. Read precise values from the list. A gold ring marks the selected symbol. Missing endpoints have no percentage. Frozen research prices and the key level stay separate from refreshed history.
* The scan shows overlapping gates. Filtering for market restrictions includes names also marked for observation. An unassessed gate remains unknown. A verified record without the optional scan still has stock cards.
* Compare up to six stocks or groups on their common dates, starting at 100. A group allocates equal initial amounts to its disclosed members. The SPY comparison reuses the completed closes from the existing calendar query. An unrefreshed cache can lack that series. A date is usable only when every member has a price. There is no interpolation.
* Two-edition lines follow the original list positions, including newly added or removed names. Drag the timeline to inspect the original judgment and the following one, three or five sessions. Subsequent closes describe direction only. Two editions sharing one market date are separate research events. The charts do not simulate transactions or report a trading win rate.
* The real account uses market value for area and unrealized P&L for colour. Select smaller positions in the asset menu. The first snapshot establishes a baseline. Contribution requires adjacent snapshots and matching share counts. The calculation uses the change in market value plus sales less purchases and fees, divided by starting NAV. Dividends and corporate actions require their own evidence. Price and size comparisons use only complete, non-overlapping time windows and do not assign trades to research runs.

## Data and recovery

The projection in [atlas-data.js](public/atlas-data.js) requires both the existing model proof checks and each structured decision. A record without the necessary evidence cannot replace the current edition. Calendar sessions, run identities and publication timestamps are distinct. [atlas-math.js](public/atlas-math.js) implements the common-date comparison and circle placement. [atlas-account.js](public/atlas-account.js) requests older public records in pages of up to twenty and checks the sequence, time, NAV and trades before accepting a page.

Failure to verify enrichment leaves the core records available. Failed dashboard refresh withdraws the current research view. The latest successfully loaded account retains its original timestamp. Existing immutable entries need no rewriting. Keep a compatible reader for any previously accepted optional fields during rollback.

The tests under [test](test/) cover missing bars, benchmark reuse, bounded placement, crossed editions, incomplete evidence, delayed paging, partial execution windows and cash-only accounts. Run the PnL suite against an isolated temporary directory. It uses local fixtures and loopback endpoints only.

See [the verified scan fields](RESEARCH-ATLAS.md) for publisher checks and upgrade order.

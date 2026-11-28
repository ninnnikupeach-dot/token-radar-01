# Token Radar — make.fun token-radar-01 entry

Token Radar ranks pre-token DeFi protocols from one DefiLlama snapshot. A protocol is pre-token when both its CoinGecko id and its symbol are empty. Implied value is TVL times a category multiple (the median market-cap-to-TVL ratio of token-live peers in that category, or the global median when a category has fewer than three usable peers), times a smooth growth multiplier from the 7-day TVL change, times a maturity discount that starts near 0.55 for a new listing and fades to 1 by about day 540. A separate score adds a bounded momentum term and an earliness bonus for books younger than 180 days. Every ranked row carries a concrete farm plan whose last step is the token-launch watch.

Bounty: https://make.fun/bounty/token-radar-01

What is in the repo:

- `main.ts` loads the snapshot, validates the board, and writes `board.json`, `data.js`, the dashboard, screenshots, and `dossier.json`.
- `lib/model.ts` calibrates category multiples, ranks the pre-token universe, and builds farm steps.
- `dashboard/` is the static board. It reads `window.RADAR_DATA` from `../data.js` and does not call the network.
- `screenshots/` holds the board, detail, and filtered views.
- `vendor/makefun-board.ts` builds the dossier. It is imported, not modified.

Run it with Node 22 or newer. Dates come only from the snapshot `as_of` field.

```bash
MAKEFUN_OUTPUT_DIR=/output node main.ts --input /input/snapshot.json
```

`--output <dir>` overrides `MAKEFUN_OUTPUT_DIR`. The input may be a snapshot file or a directory that contains `snapshot.json`.

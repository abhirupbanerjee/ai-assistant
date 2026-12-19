# Calculation and data design

## Data contract

Each row in the embedded fixture represents a quarter and sector. The order of sectors is Banks, Insurers, Gaming. Each triple stores expected obligations, first valid returns by close and valid returns by the snapshot. Keep this exact order. The fixture uses two quarters in 2026 and a TEST window in each.

| Result | Calculation | Boundary |
|---|---|---|
| K05 | Sum timely / sum expected | Display unavailable for zero expected or unconfirmed close |
| K06 | Sum received / sum expected | Display unavailable for zero expected. Verify the snapshot before operational use |
| Flag | 10 × timely < 9 × expected | Strict pilot threshold on K05, before rounding |
| Late | Received minus timely | Unavailable without a confirmed close |
| Missing | Expected minus received | Requires the same population at the same snapshot |

## Quality checks

The script checks integer counts and the order 0 ≤ timely ≤ received ≤ expected. The catalogue uses separate total rows and includes nil obligations. Recompute from sector counts, since weighting sector percentages equally changes the answer.

For operational use, add a named obligation ID, batch revision, immutable snapshot time, close timestamp and time zone, rule ID and validity decision. Deduplicate submissions upstream. Reject missing, extra or repeated sectors and inconsistent snapshots before replacing any prior results. The aggregate pilot cannot verify individual filings.

## Change test

On a separate test copy, change Gaming Q3 timely from 2 to 3 while retaining 3 received. Pooled K05 should move from 80% to 85%, K06 should remain 90%, late should fall to one and missing should stay at two. Require the deck, Site, Markdown and scheduled summary to update together or display a stale-source warning. This is a proposed regression test.

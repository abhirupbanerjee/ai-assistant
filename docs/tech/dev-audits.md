# Dev audits and performance · Phase 8E

This local pilot is off by default. In browser administration enable **Dev read-only project reviews** and **Dev project audits and authorized performance comparisons**. The saved settings are `devEnabled` and `devAuditsEnabled`. Use [Dev project review](dev.md) to check site ownership or the GitHub connection first. Desktop pairing, change permissions, a cloud runner and publishing access are independent.

## Review a revision

1. In **Dev**, open an owned Website Project or an assigned repository and select **Audit**. Check the revision and comparison base. Filter the eligible files and choose up to six. The existing read limit is 128 KiB per file on each side.
2. Select **Run source audit**. Review observed failures first. Check suggestions against the actual page or code. A clear result applies only to the named check. Missing, masked, invalid or unsupported evidence leaves coverage untested.
3. For a configured live Website Project, select **Read live site metrics** separately. The measurements describe the deployed origin over time. A draft can differ from everything measured.
4. **Download report** saves the current findings and available measurements to a local JSON file. Treat paths, check names, revision IDs and metrics as private project information. The report excludes raw source, account credentials, Grafana expressions and administrator email addresses.

The server rechecks the requesting user, organization, policy and revision pins. A stale review must be reopened. Operation records include the actor, scope, opaque ID, action and outcome. No source is executed. HTML checks cover headings, language, image attributes, page metadata, viewport, fragment references, repeated identifiers and script loading. Source checks include byte changes, version ranges, lockfiles, Python pins, strict typing, container user declarations, empty exception handlers and test selection. Dev compares matching static checks against a readable base and reads recorded build or smoke results. A marker disappearing does not prove a fix.

For rendered behavior, use [website comparison](dev.md#private-websites). For an independently approved code check, use [supervised changes](dev.md#supervised-changes). The source audit does not install dependencies, query vulnerability databases, run CI, measure a new Lighthouse session or establish accessibility compliance.

## Configure metric access

Set the optional variables in the **application server** environment. Assign exactly one entry per site and active organization pair. Use JSON `null` for an owner with no active organization. Omit any data source that should stay unavailable. Only grant access to project-specific readings the owner is permitted to see.

```dotenv
DEV_METRIC_SOURCES='[{"site":"00000000-0000-4000-8000-000000000001","org":7,"pageSpeed":true,"k6":true,"grafana":{"uid":"example","expression":"avg(site_latency_ms{site=\"demo\"})","label":"Mean latency","unit":"ms"}}]'
DEV_GRAFANA_URL=https://metrics.example.org
```

Supply `DEV_GRAFANA_TOKEN` separately through server secret management. Use a dedicated service account with read access limited to the intended data source. Keep the k6 Cloud execution credential separate. Grafana receives the preconfigured Prometheus instant query through its [data source API](https://grafana.com/docs/grafana/latest/developers/http_api/data_source/). Only a single time series with one finite value in the five-minute window is accepted. The comparison repeats the same query 24 hours earlier when the project existed then. No redirect or browser-supplied query is accepted.

- **PageSpeed** requires enabled `website_analysis` and a cached mobile analysis for the exact live root. Legacy zero placeholders count as unavailable. The newest usable cached set supplies up to three scores.
- **k6** requires enabled `load_testing` and recorded results for the exact live root. Dev compares the latest usable p95 reading on the newest record with an earlier reading at the same virtual user count and duration in the most recent 50 records. If the latest record lacks a valid p95, the value stays unavailable. An old latency alone cannot establish a passing verdict.
- **Scope** excludes paused or deleting sites, results predating project creation, other organizations and unassigned sources. The server never accepts an arbitrary metrics destination. No measurement is attributed to a specific build without evidence.

## Authorize a new k6 run

The existing **Admin → Tools → Load Testing** workflow enforces approval independently of Dev. Chat and Dev cannot start tests. Save only test targets that your organization controls and authorizes. A bare DNS name permits its HTTPS root. To approve a path, save its exact HTTPS URL. No subdomain inheritance, wildcard, credentials, port override, query string, fragment, IP literal, internal address or redirect is allowed. The application checks public DNS during review and confirmation. Cloud resolution is separate, so maintain control of the hostname and its DNS.

Select **Review load test**, check the exact destination, maximum virtual users, duration and stop rules, then cancel or choose **Authorize and run**. The server accepts 10–100 virtual users and 90–600 seconds within the saved ceilings. The approval expires after three minutes, binds the administrator and saved policy and works once. PostgreSQL serializes authorization and enforces the configured rolling 24-hour limit. Each authorization consumes one slot even if startup fails. The reservation lasts for the planned duration plus two minutes. This limits overlap across replicas but cannot establish when a queued cloud job finishes.

The script sends GET requests and expects HTTP 200. It requests an early stop for p95 at or above 500 ms or failed responses at or above 5% after an initial ten seconds. [Grafana documents a possible 60-second delay in cloud threshold evaluation](https://grafana.com/docs/k6/latest/using-k6/thresholds/). Monitor the provider dashboard during any authorized run. The live polling tracker is process-local. After a restart, lost status or an aborted run, consult the provider before considering another approval. Incomplete or stopped runs never produce a new passing result.

## Release checks

- Run Dev tests against disposable PostgreSQL, including role revocation, changed policy, duplicate submissions, quotas, stale pins, isolated project history, missing metrics and mocked Grafana responses. Run `node scripts/test-dev.cjs` with local Playwright Chromium.
- Before rollout, verify the app's migration, actual Redis cache entries, owner isolation, dedicated Grafana permissions and response format, and k6 CLI compatibility in staging. A live test requires separate administrator approval for a dedicated test target. Verify abort behavior, remote status and stored readings there.
- Disable `devAuditsEnabled` to remove the audit surface and reject its requests. Remove metric assignments to revoke live history access. Disable the load testing tool to block further authorizations. An already submitted cloud run requires separate provider supervision.

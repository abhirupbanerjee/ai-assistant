# Phase 9 · Champ and Dev website handoffs

The local pilot connects one completed Champ website health report to a supervised Dev investigation and one optional post-release public check. It is off by default. It supports owned Website Projects with an active live revision in maintenance. The existing copyable request remains available for other sites and creation briefs.

## Enable on a test installation

1. Use matching application, task worker and browser worker builds. Let the application finish its task and site migrations before starting the updated task worker. Check the database and worker heartbeat as described in [background tasks](background-tasks.md).
2. Configure [Website Projects](dev-websites.md), [Champ](champ.md) and [Dev review](dev.md). Approve the public website host in both the application policy and the browser worker. Verify that the project is live, unpaused, owned by the account and visible to Dev.
3. Under **Admin → Browser → Platform policy and limits**, enable **Owner-reviewed Champ to Dev website handoffs** (`handoffsEnabled`). Keep the existing Champ, background, scheduling, cloud and Dev review switches enabled. For a private repair also enable **Dev file changes and isolated Python builds and tests** and **Dev website creation and private revisions**. A desktop grant, GitHub access and a code runner are unnecessary.
4. Start with a dedicated test site and two owners. Keep automatic delegation off. This pilot has no standing rule, model-driven action or implicit publishing permission.

## Walk through a handoff

1. In **Champ → My Day**, create a **Website health** responsibility for a specific public HTML page. Use an objective suitable for the project owner. Include any desired timing and budget in the reviewed responsibility.
2. Open its completed report within the 24-hour evidence window. When handoffs are enabled, Champ checks for missing simple fragment targets such as `#contact` in the first 500 links of the offline HTML. The check makes no additional requests. A nonzero count contributes to change detection. Pages with a base override skip this check. A dynamic page can supply targets later.
3. Choose **Review Dev handoff**. Select one matching approved source. Check the objective, expected result, project, revision, evidence reference and remaining budget. **Approve Dev handoff** records one investigation. A report cannot start a second investigation. A site with an open handoff must finish or cancel that work before another report can take it.
4. Choose **Investigate in Dev → Inspect navigation**. Dev reads the pinned HTML and revision file list. It checks quoted local links to static HTML pages and simple in-page targets. External URLs, scripts, query-based routes, masked source, pages above 128 KiB and unsupported markup require separate review. Dev stops at 50 findings. The source check does not visit links or use a desktop browser.
5. For a supported finding, select an existing destination. **Preview link repair** changes one literal attribute, checks that the number of unresolved links drops by one and shows a script-disabled HTML preview. Stylesheets and external assets are omitted. Review the exact before and after destinations. **Save private repair** requires that preview's single-use approval within five minutes. The Website Project receives a new private revision with fresh verification and approval requirements. Other files, login settings and collection policies are preserved.
6. Follow **Review in Websites**. Inspect the full preview there, run verification, then make the separate owner decisions to approve and deploy the exact revision. A failed smoke check prevents release. Feedback or **Decline proposal** ends the handoff. Cancelling or declining preserves saved files and leaves Website Projects in charge of its independent release controls.
7. Return to the original report or Dev and choose **Refresh handoff**. Refresh reconciles the saved revision with Websites history. A different draft, rollback or changed version invalidates pending work. After publication choose **Approve Champ verification** for one public read of the original approved page. If the remaining budget cannot cover one launch, verification is unavailable.
8. View **Shared activity** on the same report. Champ records the observation time, readability, estimated cost and fragment count when available. A readable page can still have broken links. The check does not click through the site or establish functional correctness.

## Lifecycle and controls

- The server uses the signed-in owner and active organization. It rechecks the original thread, subscription and source restrictions, saved consent, site ownership, report expiry, policy and revision. A changed policy can invalidate an existing review even if the switch is subsequently restored.
- The durable handoff records the parent run, source step, scope and revision pins, progress, finding count and draft reference. The owner-facing view resolves evidence from the original report. No raw chat history, account secrets, desktop permissions or earlier approvals become authority for another operation.
- A verification uses the original budget and the regular worker admission limits. It has one launch, one URL, no discovery and no child report. It cannot issue another handoff or move the next scheduled run. An interrupted or unsuccessful verification remains unverified.
- **Cancel handoff** stops linked work while the underlying responsibility continues. Suspending, editing or disabling the responsibility also stops outstanding child work. Deleting or forgetting the responsibility clears its linked report data. Expiring the original report removes the handoff and verification record during cleanup. Saved website revisions remain under the website retention policy. Operation records follow the existing audit retention rules.
- To disable the pilot, turn off `handoffsEnabled`. Workers reauthorize on claim, heartbeat and checkpoint. Cancellation remains available to the original owner. Do not interpret cancellation as a rollback of a separately deployed website.

## Release checks

Run `src/lib/dev/handoff.test.ts` with the other Dev and task tests using a disposable PostgreSQL socket and a Node version compatible with the installed SQLite binding. Include the compiled task worker for process-recovery coverage. Run the browser worker's public-read tests and `node scripts/test-handoff.cjs` with local Chromium.

Before enabling a production pilot, verify the same flow on a controlled staging subdomain with two accounts. Check failed verification, rejected release, stale revision, policy revocation while queued, cancellation in flight, remaining budget and actual post-release evidence. Confirm that neither the live website nor a different owner's project changes during a private repair.

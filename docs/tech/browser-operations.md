# Phase 4 · Website review and browser operations

## Review a website

1. Open **Websites**, select a project with a draft and open **Annotate a screenshot or compare cloud viewports**. Select the exact HTML page. For a static comparison with an older revision use **Review layout and edit in chat**.
2. Use **Capture tab** and choose the private preview tab, or select a local screenshot. Confirm that the image matches the displayed revision and page. Desktop capture is user-selected and cannot prove what is deployed. The app stops capture after one frame. It keeps the image in the browser.
3. Alternatively, choose **Compare cloud viewports**. The isolated worker loads the selected page at 390 × 844, 768 × 1024 and 1440 × 900. Compare the first screen at each size. The report flags horizontal overflow, missing local page targets among the first 100 links and resource errors. It does not crawl external links or verify interactive flows. Visible text can appear in the screenshots. The app returns the masked screenshots to the owner without saving them to history.
4. Drag a rectangle or select the whole image. Write a comment and choose **Create draft with feedback**. The new revision copies the source, assets, login policy and seeds. It gets a separate preview database. The comment records the source page, revision, image dimensions and selection. Keep private data out of the comment.
5. Choose **Review request in chat**. Check the prepared message and send it when ready. The assistant can read the selected source and submit changed files against the exact draft. Review the revised preview, run the server browser check, approve the specific revision and decide separately whether to deploy. A screenshot review never counts as release evidence.

## Configure operations

Open **Admin → Browser** as a platform administrator. Refresh to load the latest sessions, desktop shares, worker capabilities, daily estimates and 150 most recent activity events. The worker health endpoint reports capabilities. It does not prove that a preview origin is reachable.

- **Platform policy and limits** updates both browser tools atomically. Saving invalidates outstanding desktop grants. Refresh before editing if a different administrator changed the configuration. An empty interactive host list denies browsing. Existing category tool restrictions still apply.
- [**Read-only cloud comparisons in the background**](background-tasks.md) requires the separate task worker. Background page attempts count toward browser concurrency, daily starts and estimated cost. Owners control their runs in chat. **Allow scheduled comparisons** is a separate opt-in. The [task administration section](background-tasks.md#administration) covers worker health, queue age, interventions and access scope.
- **Cloud layout reviews** starts disabled. Enable this option, Cloud and screenshots for the website owner workflow. The isolated worker must permit the generated HTTPS preview host. Keep the worker and application on compatible versions. The existing release check stays separate from optional screenshot review.
- **Allowed chat model IDs** restricts model-driven browser starts and continuations. Empty allows all otherwise eligible models. Owner controls and the scripted preview worker do not call a model.
- The defaults allow 20 concurrent interactive sessions and 500 launches per organization per UTC day. Unaffiliated users have individual buckets. Desktop starts count toward launches. Advisory cloud reviews share the daily launch and cost limits and use the worker's single preview slot. The mandatory release check is independent.
- The optional budget reserves an administrator-defined estimate in cents for every cloud launch, including failed starts. Set a positive per-start rate before enabling the daily budget. This is an admission limit. Actual infrastructure and language model charges are billed separately.
- **End session** blocks further commands and asks the provider to release the temporary context. An already executing action can finish. If provider cleanup fails, investigate worker health or revoke the affected share. **Revoke share** removes a temporary approval and its encrypted snapshot, including before any session starts. Desktop cookies remain under local user control. The [optional cloud sign-in controls](cloud-profiles.md) let owners and authorized administrators clear a saved site and end its linked sessions. Ending a single session leaves the saved site intact.
- [**Champ responsibilities and private reports**](champ.md) enables the optional My Day workspace with background execution, scheduling and Cloud. Owners can suspend checks and delete past guidance.
- [**Dev read-only project reviews**](dev.md) opens the project review workspace for eligible Website Projects and GitHub accounts. This setting grants no execution or write access.
- **Dev supervised desktop syntax checks** and **Dev isolated cloud syntax checks** each require Dev reviews. Both default to off. The [environment guide](dev-environments.md) covers the separate Linux agent, private HTTPS runner, file approvals and rollout checks. The browser companion and Chromium worker have no role in either check.
- [**Dev changes**](dev-changes.md) enables single-file drafts and optional Python jobs. **Dev approved GitHub actions on configured repositories** requires its own switch, signing key and repository list. Both switches default to off.
- [**Dev website creation and private revisions**](dev-websites.md) enables a private Website Projects workflow alongside Dev changes. Reference URLs require Cloud, screenshots, layout review and a permitted host. Website publication remains a separate owner action.
- Browser history defaults to 30 days. Cleanup runs at application startup, hourly and on policy save. Shortening retention can remove older events and closed sessions immediately. Daily counters expire after UTC rollover. The activity feed includes actor, organization, provider, origin, session reference, action, outcome, time and duration. It excludes page titles, full destinations, tasks, typed input, tokens and screenshots. Policy edits use the existing tool configuration audit.

## Local validation

Run the browser and website tests, including `src/lib/browser/phase-four.test.ts` and the worker's `site-smoke.test.ts`. Set `TEST_CHROMIUM_PATH` to a compatible Chromium executable and include the worker dependencies on `NODE_PATH` for `node scripts/test-browser-operations.cjs`. The interaction fixture uses synthetic requests. Before rollout, exercise the real hosted preview, tab picker and worker shutdown with a disposable project and check policy denial and cancellation with separate user accounts.

## Dev audits and performance

[Phase 8E](dev-audits.md) adds an optional **Audit** tab for pinned source checks, recorded regression evidence and read-only metrics on assigned live sites. Enable `devAuditsEnabled` alongside `devEnabled`. Review the separate administrator approval and exact-target requirements before using k6.

## Champ and Dev handoffs

[Phase 9](champ-dev-handoffs.md) adds a separate opt-in for investigating an owned live website from a Champ health report. Review the page and revision, inspect navigation in Dev and approve a private repair. Websites retains verification and publishing decisions. The original report can request one public follow-up within its remaining budget.

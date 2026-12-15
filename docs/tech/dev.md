# Dev · Phase 8A project review

**Local pilot, disabled by default.** Open **Dev** in the Chat header or **Review in Dev** on an eligible Website Project. With only the Phase 8A switch enabled, the workspace at `/dev` is read-only. It provides source inspection, comparison, code notes, recorded checks and a change plan. The review feature alone cannot open a local directory, run a build, execute a test, create an issue, apply a patch, publish a site or change a repository.

## Enable on a test installation

1. Build the matching application and, for repository reviews, the GitHub connector. The private connector endpoint is separate from the model tool registry. An older connector cannot serve Dev reviews.
2. Under **Admin → Browser → Platform policy and limits**, enable the browser start tool and **Dev read-only project reviews**. Reload Chat. Dev uses the platform policy, session, active organization and task audit. A browser session, saved profile, desktop grant and background worker are unnecessary.
3. For **Website Projects**, enable hosting and the `site_project` tool. Choose an owned project with a build. Deleting projects are excluded. Projects keep their existing owner-based access model.
4. For **GitHub**, use the existing `github` Compose profile, OAuth configuration, connector bearer credential and shared `CONNECTOR_HMAC_SECRET`. The private service must reach the app token vault. Keep the registered GitHub Connector on its internal address, enable it and assign it to an eligible category. Keep the repository list, commit list, file read, directory list, pull request list and pull request detail operations in its registered schema. Connect the owner's GitHub account in Settings. Repositories are fetched only after choosing the GitHub option.
5. To stop the pilot, turn off the Dev switch. Subsequent reads and plan refreshes check access again. Copies and downloaded plans remain with their recipients.

For website creation and private revisions, see the [Phase 8D website pilot](dev-websites.md).

## Review workflow

- **Website** — Open a private draft to compare its files against the current live revision. A project with only one distinct revision shows that source alone. Checks use the existing revision-specific preview smoke result. A missing result is shown as not run. Review never supplies verification or approval. The visitor database, collection seed records, stored feedback and site credentials are outside the source view.
- **Repository** — Choose a repository from the connected user's list. Start on its default branch or select an open same-repository pull request. Dev records the exact head, target branch tip and comparison base. It reads ordinary tracked files and verifies each retrieved blob. It skips symbolic links and submodules. A changed pin requires opening a fresh review.
- **Files** — Filter paths or show changed files. Select a supported text file to view numbered lines. Added and removed lines use separate current and base references. A large unmatched region can appear as a single replacement. Select a code note to locate its evidence.
- **Checks** — Review recorded GitHub check runs or the Website Project preview result. Results can be missing, incomplete or unavailable. The presence of test files alone says nothing about their outcome.
- **Change plan** — Inspect at least one file and enter an objective. Dev rechecks the project and permissions, then assembles a plan from the objective, matching paths, changes, cited lines and existing checks. Review the text, copy it or download a plain-text file. Review state stays in the current tab. Switching projects or reopening a revision clears the working review.

## Limits and privacy

Code explanations and review notes use local pattern matching. A name-based explanation is an inference. This pilot does not send source or the objective to a model. It does not perform full semantic analysis or a security audit. Check the cited lines before relying on the plan.

The repository picker displays 50 repositories per page, up to 100 pages. The pull request picker uses the first 30 open requests and excludes forks. Check history is limited to 50 runs. The connector rejects incomplete trees, trees above 12,000 entries and individual GitHub JSON responses above 8 MiB. Text review is limited to 128 KiB per file version. Unsupported assets are metadata only. Common secret paths are hidden and recognizable credential lines are masked. Masking cannot identify every secret. Treat source, filenames, provider labels and exported plans as private and untrusted.

The app sends fixed review parameters through a signed user identity. The connector reads from a fixed GitHub API host using the owner's vault grant. No caller-provided URL, checkout, arbitrary command or repository token reaches the workspace. The existing OAuth connection can have broader permissions than this read-only interface. Reviews and file reads record the actor, organization, operation, audit ID and outcome in the shared task audit. Dev stores no source or plans there.

## Verification before release

- Run `src/lib/dev/review.test.ts` and `src/lib/dev/route.test.ts`. Use the [isolated PostgreSQL test setup](background-tasks.md#verification-and-release-gates) to include real Website Project builds, access changes and a local token service. The tests use synthetic GitHub responses.
- Type-check the app and `services/github-connector/tsconfig.json`. Run `node scripts/test-dev.cjs` with Playwright and a matching headless Chromium binary. The smoke test uses synthetic owner responses and covers navigation, file evidence, recorded failures, plans and stale revisions.
- Before enabling a production pilot, use two test accounts in the target stack. Verify the real OAuth and connector path, category restrictions, revocation, draft versus live evidence and a changing pull request. Compare source revisions, project history and repository state before and after review. Validate audit visibility and confirm that no source, token or plan appears in logs.

The [Phase 8B pilot](dev-environments.md) adds separate opt-ins for supervised desktop pairing and single-file cloud syntax checks. The [Phase 8C pilot](dev-changes.md) adds optional single-file changes, isolated Python builds and tests and separately approved GitHub actions.

## Dev audits and performance

[Phase 8E](dev-audits.md) adds an optional **Audit** tab for pinned source checks, recorded regression evidence and read-only metrics on assigned live sites. Enable `devAuditsEnabled` alongside `devEnabled`. Review the separate administrator approval and exact-target requirements before using k6.

## Champ and Dev handoffs

[Phase 9](champ-dev-handoffs.md) adds a separate opt-in for investigating an owned live website from a Champ health report. Review the page and revision, inspect navigation in Dev and approve a private repair. Websites retains verification and publishing decisions. The original report can request one public follow-up within its remaining budget.

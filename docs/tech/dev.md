# Dev reviews and changes

[Inspect a revision](#review-workflow) · [Manage a submission](../features/dev-reviews.md) · [Run checks](dev-environments.md) · [Propose changes](#supervised-changes) · [Maintain a site](#private-websites) · [Audit](dev-audits.md)

**Local pilot, disabled by default.** Open **Dev** in the Chat header or **Review in Dev** on an eligible Website Project. With only the Phase 8A switch enabled, the workspace at `/dev` is read-only. It provides source inspection, comparison, code notes, recorded checks and a change plan. The review feature alone cannot open a local directory, run a build, execute a test, create an issue, apply a patch, publish a site or change a repository.

## Enable on a test installation

1. Build the matching application and, for repository reviews, the GitHub connector. The private connector endpoint is separate from the model tool registry. An older connector cannot serve Dev reviews.
2. Under **Admin → Browser → Platform policy and limits**, enable the browser start tool and **Dev read-only project reviews**. Reload Chat. Dev uses the platform policy, session, active organization and task audit. A browser session, saved profile, desktop grant and background worker are unnecessary.
3. For **Website Projects**, enable hosting and the `site_project` tool. Choose an owned project with a build. Deleting projects are excluded. Projects keep their existing owner-based access model.
4. For **GitHub**, use the existing `github` Compose profile, OAuth configuration, connector bearer credential and shared `CONNECTOR_HMAC_SECRET`. The private service must reach the app token vault. Keep the registered GitHub Connector on its internal address, enable it and assign it to an eligible category. Keep the repository list, commit list, file read, directory list, pull request list and pull request detail operations in its registered schema. Connect the owner's GitHub account in Settings. Repositories are fetched only after choosing the GitHub option.
5. To stop the pilot, turn off the Dev switch. Subsequent reads and plan refreshes check access again. Copies and downloaded plans remain with their recipients.

For website creation and private revisions, see the [Phase 8D website pilot](#private-websites).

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

- Run `src/lib/dev/review.test.ts` and `src/lib/dev/route.test.ts`. Use the [isolated PostgreSQL test setup](champ.md#verification-and-release-gates) to include real Website Project builds, access changes and a local token service. The tests use synthetic GitHub responses.
- Type-check the app and `services/github-connector/tsconfig.json`. Run `node scripts/test-dev.cjs` with Playwright and a matching headless Chromium binary. The smoke test uses synthetic owner responses and covers navigation, file evidence, recorded failures, plans and stale revisions.
- Before enabling a production pilot, use two test accounts in the target stack. Verify the real OAuth and connector path, category restrictions, revocation, draft versus live evidence and a changing pull request. Compare source revisions, project history and repository state before and after review. Validate audit visibility and confirm that no source, token or plan appears in logs.

The [Phase 8B pilot](dev-environments.md) adds separate opt-ins for supervised desktop pairing and single-file cloud syntax checks. The [Phase 8C pilot](#supervised-changes) adds optional single-file changes, isolated Python builds and tests and separately approved GitHub actions.

## Dev audits and performance

[Phase 8E](dev-audits.md) adds an optional **Audit** tab for pinned source checks, recorded regression evidence and read-only metrics on assigned live sites. Enable `devAuditsEnabled` alongside `devEnabled`. Review the separate administrator approval and exact-target requirements before using k6.

## Champ and Dev handoffs

[Phase 9](champ.md#website-handoffs) adds a separate opt-in for investigating an owned live website from a Champ health report. Review the page and revision, inspect navigation in Dev and approve a private repair. Websites retains verification and publishing decisions. The original report can request one public follow-up within its remaining budget.

## Supervised changes

**Local pilot, off by default.** This increment handles one existing file at a time. It adds an editor and diff to [Dev reviews](dev.md), a local-only replacement workflow, isolated Python jobs and a separately enabled GitHub workflow. It has no general-purpose shell, package installation, multi-file build or production deployment command.

### Choose the scope

In **Admin → Browser → Platform policy and limits**, enable the browser start tool and **Dev read-only project reviews**. The app startup migration creates `dev_change_steps` in PostgreSQL. Reload Dev after changing policy.

| Desired result | Additional settings | Where the change goes |
|---|---|---|
| Edit and download a copy | **Dev file changes and isolated Python builds and tests** | One private draft in the current tab. Applying sends the replacement to the app for validation. |
| Edit a desktop file | Same switch plus **Dev supervised desktop syntax checks** and agent flag `--changes` | An approved directory on the Linux desktop. No Git operations, upload or cloud fallback. |
| Check a browser draft | Same change switch plus **Dev isolated cloud syntax checks** and the [HTTPS runner](dev-environments.md) | Only the approved draft and job metadata go to the runner. Python execution also requires `DEV_PYTHON_JOBS=1` on the runner. |
| Make GitHub changes | Change switch plus **Dev approved GitHub actions on configured repositories**, the owner's eligible GitHub connection and the configuration below | A new branch on a listed repository. Each subsequent operation needs another decision. |

#### Browser draft

Open an owned Website Project or a repository's default branch. Select a current, readable file without masked lines and choose **Edit a private draft**. Pull request comparisons remain read-only. Review the proposed diff. The editor escapes control characters in the diff and preserves uniform CRLF endings. Editing mixed line endings can normalize them. The UI limits original and replacement to 4,000 combined lines and 128 KiB per file. Empty replacements and file deletions are unavailable.

**Review · Apply to private draft** checks the pinned revision, original content digest and permissions. The draft can then be downloaded. Editing again resets the decision. Switching files, leaving the view or reloading clears this tab's draft and remaining controls. Download before navigating away. With the additional [Phase 8D website pilot](#private-websites), the owner can separately save a private website revision. Website Projects retain their history, verification and release process. Applying a draft does not update the hosted site.

#### Local edits only

Install the [trusted agent](dev-environments.md#supervised-desktop) outside the project. Start it in changes mode from the trusted installation.

```sh
venv/bin/python -I -B desktop.py --changes https://assistant.example.org /home/alex/projects/example
```

1. Pair as usual. In Dev select **Request local action**. In the terminal enter the relative path of the original file, then choose `edit`.
2. Enter the relative path of a proposed replacement prepared in the same directory tree. Use the same supported language. Review the terminal diff against the actual file, including any earlier edits. Control characters and line endings are escaped.
3. Type `APPLY` only after reviewing all changes. The agent checks syntax, requests fresh authorization, verifies the inputs and uses Linux atomic file exchange to replace the original. The proposal file stays where it was. Any other answer declines. The two-minute job limit also covers the terminal prompts.
4. Use a private, user-owned project with no other active writers. The agent rejects shared writable destination directories, unsafe paths, linked files and unsupported metadata. The filesystem must support `renameat2` exchange. A conflicting save can abort the change. Follow the terminal recovery message if a second simultaneous save prevents rollback. Check the actual file before retrying after a connection loss.

The CLI transmits control messages and a fixed result. It sends no local content, directory, filename or diff. Without `--changes`, the agent continues to offer syntax checks only.

#### Builds and tests

For a Python module choose `build` or `test` in the changes-enabled terminal. For a browser draft choose **Build Python bytecode** or **Run Python unit tests** and approve the displayed runner destination. Build compiles the supplied source in memory. Test executes the single module and runs its self-contained `unittest` cases. No tests or only skipped tests counts as a failure. Other supported languages retain their syntax checks.

Use the same dedicated Linux runner and disposable child limits as Phase 8B. The child has no project tree, dependencies from the repository, external network or output files. Imports requiring new filesystem reads can fail. Test code executes inside the child and can influence its own result. Treat results as advisory. They never constitute release approval, branch protection or a deployment check.

### Optional GitHub actions

Install the matching app and GitHub connector on the private network. Keep the [existing connector controls](#enable-on-a-test-installation). Supply these two variables to the app and connector only. The Compose connector reads them from the environment.

- `DEV_GITHUB_SECRET` is an independent random signing secret. Use at least 32 random bytes encoded as hex. Do not reuse the connector identity secret or the sandbox key.
- `DEV_GITHUB_REPOSITORIES` is a comma-separated list of numeric repository IDs, for example `123456,789012`. Leave empty to disable. Start with a disposable private repository. Keep one connector instance for this pilot.

Dev checks account scope, category, organization and repository eligibility. The connector rechecks repository ID, name, push access, default branch and revision. GitHub still enforces token permissions and repository rules. The private write endpoint requires a signed user identity, connector bearer and a separate short-lived signature over the action. It is absent from model tools. Keep the internal service network private. The connector's short replay cache lives in memory.

| Decision | Effect |
|---|---|
| Apply | Validate one proposed replacement. No provider write. |
| Create branch | Create a generated `dev-change-…` branch at the pinned default tip. |
| Commit | Send the approved replacement to GitHub, preserve file mode and create a tree and detached commit. No branch moves. |
| Push | Advance the generated branch to that commit without force. |
| Open pull request | Propose the generated branch against the pinned default branch. This may notify collaborators. |
| Merge | Recheck both branches and the open pull request, then request a merge with the expected head SHA. |
| Request staging deployment | Verify the merged revision is still current and has the reviewed file. Request a GitHub deployment for that SHA in `staging` with automatic merging disabled. A request ID is not proof that deployment finished. |

Branch names with slashes, hidden paths, unsupported filenames, forks and direct default-branch pushes are outside the pilot. GitHub workflows can run on branch creation, push, pull request or merge independently of Dev's staging decision. Before enabling writes, check automation, protected environments, required reviews and branch protection. Provider reads and writes are separate calls. The merge request pins the PR head, while the base check occurs immediately beforehand. Require up-to-date branches on GitHub to guard against concurrent changes.

Every next step requires a matching one-use continuation. It expires after 15 minutes and binds the user, context, repository, path, original and proposed bytes, revision, branch target and expected action. Dev stores the fingerprint and provider receipts without source. Task audit records actor, organization, operation, opaque request ID and outcome. No automatic retries or cleanup of provider objects occur. Inspect GitHub after a timeout or unconfirmed result. Leaving the workflow does not undo completed actions.

### Release checks and rollback

- Run the [Dev database and browser tests](#verification-before-release) and [environment tests](dev-environments.md#verification-and-shutdown). The provider is simulated. Include `DEV_TEST_PYTHON` for real loopback HTTPS tests and run `venv/bin/python -B -m unittest -v test_environments` from the trusted service directory.
- Before rollout, exercise the real pairing flow on disposable files and verify decline, stale inputs and file permissions. On a separate sandbox host, verify resource limits and network isolation. Check logs for unintended source or credential retention.
- In a separately authorized disposable repository, verify OAuth permissions, provider responses, concurrent changes, branch protection, alerts, independent deployment approval and environment rules. Confirm the production release path stays disabled.
- To stop, disable GitHub actions and the change switch. Disconnect desktop agents and remove `DEV_PYTHON_JOBS` from the runner configuration before restarting it. Remove the two GitHub variables from both services. In-flight actions can complete. Review external state separately.

## Private websites

**Local pilot, disabled by default.** Start a single-page Website Project or change one file in an owned project. Dev saves a private revision. Websites retains the live preview checks, owner approval, deployment, rollback and visitor data controls.

### Enable private revisions

Use the existing [Website Projects hosting setup](../features/site-hosting.md) with `site_project` enabled. Under **Admin → Browser → Platform policy and limits**, enable the browser start tool and these switches.

- **Dev read-only project reviews**
- **Dev file changes and isolated Python builds and tests**
- **Dev website creation and private revisions**

Reload `/dev`. Creating and maintaining sites does not require GitHub, a desktop agent or a Python runner. The optional **Reference URL** tab requires Cloud sessions, screenshots, Cloud layout reviews for website owners, a working browser worker and an approved host list.

### Create a private website

Choose **Create website**. Enter a site name and optional available subdomain. A blank subdomain requests a generated name. The generated page displays your brief as introductory copy, so enter text intended for visitors. Each optional line in **Sections** can contain a heading and a description separated by `|`, such as `Opening hours | Tuesday through Saturday, 10 am to 4 pm.` Descriptions become expandable sections. The page includes navigation, a call to action, responsive styling and a back-to-top link.

| Starting point | Behavior |
|---|---|
| Brief | Choose a split, centered or editorial layout, accent and light or dark background. |
| Screenshot | Confirm permission to use a PNG, JPEG or WebP up to 5 MiB. Sample the image locally. The original stays in the tab. |
| Reference URL | Confirm permission and explicitly request a public HTTPS capture. Use a URL without credentials, custom port, query or fragment. The app reserves a budgeted, short-lived, read-only Cloud session for that host. It uses no account profile, desktop share or file transfers. |
| My HTML | Paste a complete authorized `index.html` document up to 128 KiB with one navigation landmark and one main landmark. Review the source and its assets. Use a self-contained document. This input does not import a directory. |

Visual sampling uses color, brightness and contrast distribution from a thumbnail. Adjust the suggestions manually. Reference text, markup, logos, images and application logic are excluded from generation. The builder uses original templates. It does not infer a site's backend or generate an exact replica.

Choose **Preview website** to compare the page with the reference at desktop, tablet and mobile sizes. The preview runs the existing isolated static layout viewer. It disables site scripts and external resources. Inspect any supplied HTML before saving it. **Save private website** submits the name, project brief, optional subdomain and exact HTML. The server checks permissions, quota and document structure before attaching the first preview. Recognizable credentials are rejected. Keep secrets out of the brief and source.

### Maintain a website

1. Open an owned build in Dev. Select a current, unmasked file and **Edit a private draft**. The [8C draft limits](#supervised-changes) apply.
2. For HTML, **Propose mobile layout fixes** adds a missing viewport declaration and proposes responsive media and wrapping rules. Review the diff, especially if the site already has custom styles. **Compare layouts** shows the pinned and proposed page side by side. A CSS comparison uses `index.html` and the selected stylesheet if linked there.
3. Check the width indicators at 1280, 768 and 390 pixels. These measurements cover horizontal overflow in the static document. They cannot verify scripts, logged-in flows, form behavior or every accessibility requirement.
4. Apply the replacement to the tab's private draft. Separately review and approve **Save private revision**. The one-use continuation binds the project version, file, original bytes and replacement. A competing change requires a fresh review. After rollback, maintenance uses the restored live revision. Unchanged pages, assets, collection definitions, seeds and login policy carry forward. No visitor accounts or live records are copied into the preview.
5. **Draft a change request in Chat** prepares an editable prompt with the project, version, revision and file. Add your instructions and review before sending. The button sends no chat message or screenshot.

### Release and shutdown

**Review in Websites** opens the project with its revision and page selected. Confirm that the linked revision is still current. Test the interactive private preview. Run the server preview check, approve that exact revision, then separately choose **Deploy approved revision** and confirm. A new revision clears earlier approval. Static comparisons and Cloud layout screenshots never supply verification evidence.

To disable new Dev website work, switch off **Dev website creation and private revisions**. Existing drafts and hosted sites stay under the Website Projects lifecycle. The separate read-only review and downloadable draft features keep their own settings.

### Verification before rollout

- Run `src/lib/dev/*.test.ts` with the [disposable PostgreSQL setup](champ.md#verification-and-release-gates). Tests cover disabled policy, host restrictions, changed access, session cleanup, source validation and stale approvals.
- Use `scripts/test-site-consistency.sh` with PostgreSQL 16 tooling and a Node version matching the SQLite binding. Confirm concurrency, rollback, data policy retention, failed approval before verification and backup behavior.
- Run `node scripts/test-dev.cjs`, `node scripts/test-browser-operations.cjs` and `node scripts/site-review-browser.cjs` with compatible Chromium. Browser fixtures intercept service calls.
- On the target installation, test a permitted public reference, a denied host, browser limits, actual preview routing, authentication and verification with disposable sites. Verify the live site stays unchanged until separate deployment approval. Confirm audit entries exclude source and reference images.

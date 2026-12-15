# Dev · Phase 8C supervised changes

**Local pilot, off by default.** This increment handles one existing file at a time. It adds an editor and diff to [Dev reviews](dev.md), a local-only replacement workflow, isolated Python jobs and a separately enabled GitHub workflow. It has no general-purpose shell, package installation, multi-file build or production deployment command.

## Choose the scope

In **Admin → Browser → Platform policy and limits**, enable the browser start tool and **Dev read-only project reviews**. The app startup migration creates `dev_change_steps` in PostgreSQL. Reload Dev after changing policy.

| Desired result | Additional settings | Where the change goes |
|---|---|---|
| Edit and download a copy | **Dev file changes and isolated Python builds and tests** | One private draft in the current tab. Applying sends the replacement to the app for validation. |
| Edit a desktop file | Same switch plus **Dev supervised desktop syntax checks** and agent flag `--changes` | An approved directory on the Linux desktop. No Git operations, upload or cloud fallback. |
| Check a browser draft | Same change switch plus **Dev isolated cloud syntax checks** and the [HTTPS runner](dev-environments.md) | Only the approved draft and job metadata go to the runner. Python execution also requires `DEV_PYTHON_JOBS=1` on the runner. |
| Make GitHub changes | Change switch plus **Dev approved GitHub actions on configured repositories**, the owner's eligible GitHub connection and the configuration below | A new branch on a listed repository. Each subsequent operation needs another decision. |

### Browser draft

Open an owned Website Project or a repository's default branch. Select a current, readable file without masked lines and choose **Edit a private draft**. Pull request comparisons remain read-only. Review the proposed diff. The editor escapes control characters in the diff and preserves uniform CRLF endings. Editing mixed line endings can normalize them. The UI limits original and replacement to 4,000 combined lines and 128 KiB per file. Empty replacements and file deletions are unavailable.

**Review · Apply to private draft** checks the pinned revision, original content digest and permissions. The draft can then be downloaded. Editing again resets the decision. Switching files, leaving the view or reloading clears this tab's draft and remaining controls. Download before navigating away. With the additional [Phase 8D website pilot](dev-websites.md), the owner can separately save a private website revision. Website Projects retain their history, verification and release process. Applying a draft does not update the hosted site.

### Local edits only

Install the [trusted agent](dev-environments.md#supervised-desktop) outside the project. Start it in changes mode from the trusted installation.

```sh
venv/bin/python -I -B desktop.py --changes https://assistant.example.org /home/alex/projects/example
```

1. Pair as usual. In Dev select **Request local action**. In the terminal enter the relative path of the original file, then choose `edit`.
2. Enter the relative path of a proposed replacement prepared in the same directory tree. Use the same supported language. Review the terminal diff against the actual file, including any earlier edits. Control characters and line endings are escaped.
3. Type `APPLY` only after reviewing all changes. The agent checks syntax, requests fresh authorization, verifies the inputs and uses Linux atomic file exchange to replace the original. The proposal file stays where it was. Any other answer declines. The two-minute job limit also covers the terminal prompts.
4. Use a private, user-owned project with no other active writers. The agent rejects shared writable destination directories, unsafe paths, linked files and unsupported metadata. The filesystem must support `renameat2` exchange. A conflicting save can abort the change. Follow the terminal recovery message if a second simultaneous save prevents rollback. Check the actual file before retrying after a connection loss.

The CLI transmits control messages and a fixed result. It sends no local content, directory, filename or diff. Without `--changes`, the agent continues to offer syntax checks only.

### Builds and tests

For a Python module choose `build` or `test` in the changes-enabled terminal. For a browser draft choose **Build Python bytecode** or **Run Python unit tests** and approve the displayed runner destination. Build compiles the supplied source in memory. Test executes the single module and runs its self-contained `unittest` cases. No tests or only skipped tests counts as a failure. Other supported languages retain their syntax checks.

Use the same dedicated Linux runner and disposable child limits as Phase 8B. The child has no project tree, dependencies from the repository, external network or output files. Imports requiring new filesystem reads can fail. Test code executes inside the child and can influence its own result. Treat results as advisory. They never constitute release approval, branch protection or a deployment check.

## Optional GitHub actions

Install the matching app and GitHub connector on the private network. Keep the [existing connector controls](dev.md#enable-on-a-test-installation). Supply these two variables to the app and connector only. The Compose connector reads them from the environment.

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

## Release checks and rollback

- Run the [Dev database and browser tests](dev.md#verification-before-release) and [environment tests](dev-environments.md#verification-and-shutdown). The provider is simulated. Include `DEV_TEST_PYTHON` for real loopback HTTPS tests and run `venv/bin/python -B -m unittest -v test_environments` from the trusted service directory.
- Before rollout, exercise the real pairing flow on disposable files and verify decline, stale inputs and file permissions. On a separate sandbox host, verify resource limits and network isolation. Check logs for unintended source or credential retention.
- In a separately authorized disposable repository, verify OAuth permissions, provider responses, concurrent changes, branch protection, alerts, independent deployment approval and environment rules. Confirm the production release path stays disabled.
- To stop, disable GitHub actions and the change switch. Disconnect desktop agents and remove `DEV_PYTHON_JOBS` from the runner configuration before restarting it. Remove the two GitHub variables from both services. In-flight actions can complete. Review external state separately.

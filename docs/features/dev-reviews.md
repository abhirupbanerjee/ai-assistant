# Dev review pilot

## Enable locally

Use the browser settings in the admin dashboard with the browser start tool and Dev enabled. Each new switch defaults to off. The existing Dev pilot preset leaves the additional switches unchanged. Enable these individually only in a workspace intended for the pilot.

| Setting | Behavior |
| --- | --- |
| `devReviewsEnabled` | Adds the review queue and project actions to Dev. Technical design and manual cyber reviews work without a repository. |
| `devReviewChatEnabled` | Adds selected excerpt import and the version-specific review panel in Chat. Requires reviews. |
| `devReviewChampEnabled` | Adds a Champ follow-up and links to the owner's current public health reports. Requires reviews and an eligible Champ configuration, including schedules, cloud browsing, an allowed host, background tasks and browser continuation. |
| `sitePrototypesEnabled` | Shows the existing builder and a synthetic dashboard in Sites. Requires the existing website, Dev change, Sites tool and hosting gates. Linking to a design also requires reviews. |

The flags use the application's browser policy. They are instance settings. Use a separate test instance for a restricted pilot. Disabling the features restores the prior entry points. No existing Site, repository or review history is moved or removed when flags change.

## Try a review

1. Open Dev and choose **Design or review a system**. Give the project a name and enter its scope. Select any additional required review types.
2. Open **Technical design**, use the dashboard example and review the components, flows and field mappings. The example deliberately leaves data-owner confirmation blank. Enter a reference to the actual decision or use a clearly marked fixture for testing. Save the draft.
3. For a source review, pin an authorized repository, pull request or eligible Site. Open the file, mark it inspected and record test evidence, limitations and the expected behavior. Record any optional audit sample separately. Selecting a new pin resets coverage and test text. A private Site remains owner-only. A formal multi-user code review requires all participants to have their own source access.
4. For cyber review, state the assessment target, control requirements and owners. Required controls need dated supporting evidence for that target. An optional documented gap can be accepted temporarily by the assigned risk owner. Enter only approved references and summaries. Dev does not independently validate an external attestation.
5. In **Decisions**, assign an independent active organization member by email and optionally a different risk owner. Assignments replace both roles and grant access to project history, subject to current permissions. Submit the draft. A personal or unassigned review permits self-review without formal approval.
6. The reviewer opens **Needs my review**, records anchored findings, requests changes or approves each selected review. The owner starts a new draft to correct a submission. New submissions require fresh decisions for all selected tracks. A reviewer verifies the correction and records its supporting evidence.
7. Open **History** to compare fields and return to older snapshots. Under **Decisions** export internal HTML, JSON or an action CSV. The client summary omits user-entered text, evidence and source metadata. Check the scope of an export before sharing it.
8. For an approved design, open **Build a prototype in Sites**. The design brief serves as a reference. The interactive example uses only fictional cases. Select Steward, confirm day eight and verify that two of three becomes two of four. Reset restores the original inputs. Saving a private project and linking the saved revision are separate actions. Publication remains a separate owner operation.

## Changes during a review

- The queue tracks approvals still needed for the current submission. An approved track returns for review when a finding clears its decision.
- Switching review tabs keeps unfinished observations and rationale on the current record. If a save conflicts with another update, compare the changed fields. For overlapping edits, choose your value or the latest saved value. Your value is selected initially. Lists stay together. Independent edits are preserved. Expand **View full copies (JSON)** to retrieve either copy. Review the merged draft before saving. If the review was submitted elsewhere, copy any work you want to keep before discarding your edits.
- History uses the assignments recorded at the time. Older events without this information display an unavailable label. Current membership and source access still govern access. Internal exports include current tracks and project-wide comments.
- A closed pull request keeps authorized evidence available with readiness suspended. Start a new draft and pin another candidate in the same repository. Replacing a pin reopens code findings and clears inspection and test evidence. Reviewers must verify the new evidence or document a removed range.
- Keep private Site code in an owner-only review. Shared designs can link a private prototype without giving collaborators Site access.

## Storage and operating limits

The additive PostgreSQL migration `2026-12-16-dev-reviews-v1` creates `dev_review_projects` and `dev_review_events`. Fresh schema and upgrade definitions must stay synchronized. Each project holds one versioned JSON document with one or more review types, one reviewer and one optional risk owner. The project version protects all writes against concurrent edits. The submission number changes on submission. A successful action writes an event snapshot in the same transaction. Retries use a request UUID. Review actions use the native, authenticated, same-origin `POST /api/dev/reviews` route and the current Dev context.

The queue shows up to 50 projects per page and filters that page. History shows up to 250 recent events. The request limit is 192 KiB and the stored document limit is 384 KiB. Review history grows with saved actions. Size backups accordingly. Decisions, evidence expiry and source checks are evaluated on access. Refresh after an external change. Dates use UTC with exclusive end dates. This release has no continuous repository monitor or automated reviewer messaging.

Source content is fetched with the viewer's permissions. The review stores revision identifiers, paths, fingerprints, checks and user-entered notes. Chat imports copy the confirmed text into a separately retained project. Removing a chat removes access to the original message. It does not erase deliberately copied text. Keep client rows, secrets, signed URLs and restricted material out of all free-text fields. Use the owner action in History to delete a review and its event snapshots. There is no automatic age-based project purge in this pilot. Existing chat policies apply to chat records.

## Local verification and recovery

Run the TypeScript check and the existing Dev, Champ and workspace fixtures. The database tests require an isolated, disposable PostgreSQL Unix socket at `TASK_TEST_SOCKET` with a test user named `pilot` and permission to create a schema. Use a test instance with no client data. The new tests use synthetic identities and connector responses.

```sh
npx tsc --noEmit
npx tsx --test src/lib/dev/*.test.ts src/lib/dev/reviews/*.test.ts src/lib/browser/phase-four.test.ts
npx tsx scripts/test-dev-reviews.cjs
npx tsx scripts/test-dev-review-sites.cjs
node scripts/test-dev.cjs
node scripts/test-champ.cjs
node scripts/test-workspace-ui.cjs
```

Set `REVIEW_CSS` to a local Tailwind build of `src/app/globals.css` to include width assertions and `REVIEW_CAPTURES` to an existing temporary directory for screenshots. The browser fixture intercepts network requests and calls the review service against the disposable database. It covers the synthetic prototype in memory. It does not publish or contact a provider.

Before wider use, verify the migration, backup and restore in staging. Confirm permissions and retention with the data owner, test real connector eligibility and get reviewer acceptance. For rollback, disable affected switches first, verify the old project and builder paths, and retain the additive tables. Check event counts by action and version without copying snapshots to logs. Recheck the current candidate after any failed integration action before retrying.

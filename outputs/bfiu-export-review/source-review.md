# AI Assistant review — KPI architecture and project export

19 December 2026 · Local source at 6528cc7e · BFIU private preview 12f8b4c1

**Decision.** Add an explicit performance architecture output and a single project export action. The current system can render native diagrams, commit a change to an existing file, upload individual documents and download Site files. It does not yet assemble these into a versioned project handover. Keep the existing single-file approval path intact.

## 1. What failed in the deck

The original six-slide run exceeded its limit after pagination. The retry explicitly requested compact tables. The four-slide deck has one native table per slide, no charts and no native connectors. Its calculations are correct. It omits the relationship between portfolio objectives, measures, inputs, review decisions and accountability.

| Current slide | Recommended replacement |
|---|---|
| 1. Review cadence | Performance map showing intake, controls, reporting coverage, analysis, dissemination and governance. Group the nine KPI codes by owner. Mark seven as unpopulated |
| 2. Formula table | Editable branching diagram from R03 through D03 to K05 and K06, including counts, shared denominator, window and snapshot |
| 3. Five-column comparison | Two same-scale quarterly bars split into timely, late and missing. Label counts and show that the timely share fell 10 percentage points |
| 4. Exception table | Decision path for confirmed close, valid cohort and strict K05 threshold. Show A02 investigation, A05 quarterly review, evidence and closure |

Keep detailed tables in the workbook. The performance map should make it clear that volume, control and coverage measures answer different questions. A single composite FIU score would be misleading.

**Reproduction.** Extracted the actual four PowerPoint tables and titles, passed them to the local storyboard planner with an explicit request for an editable KPI tree and received four tables, zero blocking issues and only generic source and audience warnings. The original generation trace was not replayed. The local constraint, diagram and storyboard suites passed 29 tests. These tests do not establish semantic completeness.

**Change points.** In the Chat path, update `src/lib/tools/pptx-gen.ts:232–266` and carry the requested architecture objective through retries. In the project path, extend the two choices at `src/app/(workspace)/projects/page.tsx:700–701`, `src/app/api/projects/route.ts:342–376`, `src/lib/projects/deck.ts:7` and `src/lib/projects/refresh.ts:126`. Persist the new purpose when refreshing. Reuse `src/lib/pptxgen/diagram.ts` for editable process and swimlane objects. At `src/lib/pptxgen/storyboard.ts:325–345`, check that required relationships survive pagination. Existing checks in `diagram-review.ts:127` count wires for an already planned diagram. Add a test for a missing diagram and a separate test for a diagram with incorrect KPI links.

**Acceptance.** The final PowerPoint must contain an editable overview and at least one complete source-to-decision path. Compare labels, connectors and values to the selected catalogue version. A table-only retry must keep draft status and state the missing view. Render and inspect the output at its final slide count.

## 2. Export scope and findings

| Priority | Evidence | Change and acceptance |
|---|---|---|
| High | `src/app/(workspace)/sites/page.tsx:80–90` sends no revision. `src/lib/site-hosting/lifecycle.ts:131–147` prefers live over draft when unspecified. The actual BFIU ZIP held only HTML, CSS, JavaScript and the Site manifest | Require an explicit revision in project export. Test with a newer private draft and older live copy. Reject a stale selection instead of silently substituting a different build |
| High | `src/lib/dev/changes.ts:32–78` expects a reviewed existing file. `services/github-connector/src/changes.ts:19–33,62–106` requires an allowed numeric repository ID, current head and an existing blob. The simulated commit rejected an absent docs/design.md with 409. The existing-file control created a mock tree and commit. No repository creation operation was found in `services/github-connector/src/ops.ts:606` or its tool registry | Add separate approved creation and multi-file commit operations. Authorise owner and proposed name before creation, then bind the returned ID to the project through policy. Preserve existing restrictions for unrelated repositories. Test fresh repositories, protected branches, name collisions, lost responses and retries |
| High | `src/lib/projects/store.ts:64–103` stores project-scoped UUIDs, revisions and digests. `src/app/api/projects/route.ts:82–88` serves individual files. The Drive routes currently resolve individual chat or workspace outputs or use supplied bytes | Build the export on the server from authorised project files and the exact Site revision. Check identities, versions, digests and visibility again before sending. A file from another project must fail |
| High | `src/app/api/onedrive/upload/route.ts:35,255–275` allows 25 MiB in its client byte mode and calls /ms_drive_upload_file. `services/drive-connector/src/server.ts:78–92,534–542` omits this path from the larger envelope allowance. A 750,000-byte fixture became 1,000,071 JSON bytes, above the 1,000,000-byte default | Align the route and connector size policies, account for base64 overhead and use chunked delivery where supported. Exercise both upload paths at their boundaries. This is a local size calculation, not a remote rejection test |
| High | `services/drive-connector/src/ops.ts:1169–1186` defaults OneDrive conflicts to replace. Its app bridge omits the conflict setting. The Google path at lines 394–415 can convert Office files | Default to a new versioned folder and fail or rename on conflict. Preserve Office bytes by default. Make conversion an explicit secondary copy. Test name collisions and compare original downloads |
| Medium | A draft may reference an old design even when newer files appear in the project. The current BFIU front end embeds six rows and a reference to review v2 | Include definition status, document revisions, Dev review version and Site revision in a manifest. Label unverified inputs. Block a verified release when sources change |

## 3. Recommended user flow

1. Open **Export project** in Projects, with links from Dev and Sites. Show the exact draft or live build, linked design version, catalogue, source paths, documents, sizes and stale references.
2. Offer **Source and Markdown**, **Documents**, or **Both**. Generate the README, solution architecture, design, performance architecture, data catalogue, UI, roadmap and acceptance notes from the same source versions. Exclude secrets, sign-in links, account data, SQLite files, operational records, internal chat history and unrelated source.
3. Choose a destination. For GitHub, default to a new private repository with an explicit owner and name. Show the proposed path list and diff before approval. For an existing approved repository, pin the base commit, create a branch and open a pull request. Avoid automatic merge, deployment and force updates.
4. For a new repository, handle the missing base commit explicitly. Create a single reviewed content commit and record the resulting repository ID, reference and commit SHA. If content upload fails after creation, retain the repository ID and resume after rechecking permissions and head. Never silently adopt a name collision.
5. For Google Drive or OneDrive, choose the account and destination folder and preview the exact documents or ZIP. Track each returned file ID and destination. Resume only failed files. For local ZIP, return an authenticated attachment and checksums without any provider connection.
6. Save an export receipt with the selected versions, manifest digest, successful paths and failures. Reconcile uncertain remote success before retrying. Treat export, repository creation, merge and publication as separate actions.

## 4. Delivery order and validation

First add the architecture acceptance test and immutable export selection. Ship the ZIP path as the reference format. Next add the cloud adapters and address collisions and size limits. Then add repository creation and atomic source check-in with a policy for newly created repository IDs. Verify that the same approved file bytes reach each destination. Test modified documents, missing inputs, revoked permissions, mixed projects, interrupted transfers and repeated submissions.

The sample package was assembled locally from the actual exported front end and original project files. It illustrates the proposed result. No remote writes were tested. The source checkout was reviewed independently of the running deployment.

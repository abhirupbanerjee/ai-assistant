# Dev · Phase 8D website creation and maintenance

**Local pilot, disabled by default.** Start a single-page Website Project or change one file in an owned project. Dev saves a private revision. Websites retains the live preview checks, owner approval, deployment, rollback and visitor data controls.

## Enable on a test installation

Use the existing [Website Projects hosting setup](../features/site-hosting.md) with `site_project` enabled. Under **Admin → Browser → Platform policy and limits**, enable the browser start tool and these switches.

- **Dev read-only project reviews**
- **Dev file changes and isolated Python builds and tests**
- **Dev website creation and private revisions**

Reload `/dev`. Creating and maintaining sites does not require GitHub, a desktop agent or a Python runner. The optional **Reference URL** tab requires Cloud sessions, screenshots, Cloud layout reviews for website owners, a working browser worker and an approved host list.

## Create a private website

Choose **Create website**. Enter a site name and optional available subdomain. A blank subdomain requests a generated name. The generated page displays your brief as introductory copy, so enter text intended for visitors. Each optional line in **Sections** can contain a heading and a description separated by `|`, such as `Opening hours | Tuesday through Saturday, 10 am to 4 pm.` Descriptions become expandable sections. The page includes navigation, a call to action, responsive styling and a back-to-top link.

| Starting point | Behavior |
|---|---|
| Brief | Choose a split, centered or editorial layout, accent and light or dark background. |
| Screenshot | Confirm permission to use a PNG, JPEG or WebP up to 5 MiB. Sample the image locally. The original stays in the tab. |
| Reference URL | Confirm permission and explicitly request a public HTTPS capture. Use a URL without credentials, custom port, query or fragment. The app reserves a budgeted, short-lived, read-only Cloud session for that host. It uses no account profile, desktop share or file transfers. |
| My HTML | Paste a complete authorized `index.html` document up to 128 KiB with one navigation landmark and one main landmark. Review the source and its assets. Use a self-contained document. This input does not import a directory. |

Visual sampling uses color, brightness and contrast distribution from a thumbnail. Adjust the suggestions manually. Reference text, markup, logos, images and application logic are excluded from generation. The builder uses original templates. It does not infer a site's backend or generate an exact replica.

Choose **Preview website** to compare the page with the reference at desktop, tablet and mobile sizes. The preview runs the existing isolated static layout viewer. It disables site scripts and external resources. Inspect any supplied HTML before saving it. **Save private website** submits the name, project brief, optional subdomain and exact HTML. The server checks permissions, quota and document structure before attaching the first preview. Recognizable credentials are rejected. Keep secrets out of the brief and source.

## Maintain a website

1. Open an owned build in Dev. Select a current, unmasked file and **Edit a private draft**. The [8C draft limits](dev-changes.md) apply.
2. For HTML, **Propose mobile layout fixes** adds a missing viewport declaration and proposes responsive media and wrapping rules. Review the diff, especially if the site already has custom styles. **Compare layouts** shows the pinned and proposed page side by side. A CSS comparison uses `index.html` and the selected stylesheet if linked there.
3. Check the width indicators at 1280, 768 and 390 pixels. These measurements cover horizontal overflow in the static document. They cannot verify scripts, logged-in flows, form behavior or every accessibility requirement.
4. Apply the replacement to the tab's private draft. Separately review and approve **Save private revision**. The one-use continuation binds the project version, file, original bytes and replacement. A competing change requires a fresh review. After rollback, maintenance uses the restored live revision. Unchanged pages, assets, collection definitions, seeds and login policy carry forward. No visitor accounts or live records are copied into the preview.
5. **Draft a change request in Chat** prepares an editable prompt with the project, version, revision and file. Add your instructions and review before sending. The button sends no chat message or screenshot.

## Release and shutdown

**Review in Websites** opens the project with its revision and page selected. Confirm that the linked revision is still current. Test the interactive private preview. Run the server preview check, approve that exact revision, then separately choose **Deploy approved revision** and confirm. A new revision clears earlier approval. Static comparisons and Cloud layout screenshots never supply verification evidence.

To disable new Dev website work, switch off **Dev website creation and private revisions**. Existing drafts and hosted sites stay under the Website Projects lifecycle. The separate read-only review and downloadable draft features keep their own settings.

## Verification before rollout

- Run `src/lib/dev/*.test.ts` with the [disposable PostgreSQL setup](background-tasks.md#verification-and-release-gates). Tests cover disabled policy, host restrictions, changed access, session cleanup, source validation and stale approvals.
- Use `scripts/test-site-consistency.sh` with PostgreSQL 16 tooling and a Node version matching the SQLite binding. Confirm concurrency, rollback, data policy retention, failed approval before verification and backup behavior.
- Run `node scripts/test-dev.cjs`, `node scripts/test-browser-operations.cjs` and `node scripts/site-review-browser.cjs` with compatible Chromium. Browser fixtures intercept service calls.
- On the target installation, test a permitted public reference, a denied host, browser limits, actual preview routing, authentication and verification with disposable sites. Verify the live site stays unchanged until separate deployment approval. Confirm audit entries exclude source and reference images.

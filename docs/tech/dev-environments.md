# Dev · Phase 8B environments

**Local pilot, off by default.** This guide describes the syntax-only configuration. See [Phase 8C supervised changes](dev-changes.md) for additional opt-ins that permit edits or Python execution. Dev can check the syntax of one UTF-8 file up to 128 KiB. A pass means the parser found no syntax errors. It does not establish type correctness, test coverage, build success or release readiness. Project code, build scripts and shell commands never run. Neither option edits files or performs Git operations.

| Choice | How the file is selected | What crosses the network |
|---|---|---|
| Desktop · Local only | Approve a directory on the Linux desktop. Type a relative filename there for every check. | Pairing, session and job messages and a fixed outcome. The agent sends no filename, directory or file content. |
| Cloud sandbox | Inspect an eligible current file in a [Dev review](dev.md). Approve its path, pinned revision and the displayed runner origin. | The app sends that version's source, parser name and signed job metadata to the configured runner. The job carries no project credentials, repository identifier or path. |

There is no automatic fallback between environments. A desktop check is independent of the project open in Dev. The browser extension and Chromium worker receive no file access. A result appears separately from recorded provider checks.

## Prepare a test installation

1. Install the matching app with its normal PostgreSQL startup migrations. Verify `dev_desktop_sessions` and `dev_cloud_leases` exist. Use a trusted HTTPS app origin and configure `NEXTAUTH_URL` accordingly.
2. In **Admin → Browser → Platform policy and limits**, enable the browser start tool and **Dev read-only project reviews**. Enable **Dev supervised desktop syntax checks** or **Dev isolated cloud syntax checks** independently after preparing each environment. If **Desktop organization IDs** is populated, only listed active organizations can pair or use the desktop agent. Reload Dev at `/dev`.
3. For each enabled environment, install the trusted [service files](../../services/dev-environments/) outside all reviewed directories. Keep the installation and virtual environment protected from project writes. Use a non-root account, Linux with `libseccomp.so.2`, and Python 3.12. The desktop also requires 64-bit x86-64 or ARM64 with `openat2` available. The agent has no path-based compatibility mode.

Example installation from the trusted service directory on each machine

```sh
python3 -m venv venv
venv/bin/python -m pip install --only-binary=:all: -r requirements.txt
venv/bin/python -B -m unittest -v test_environments
```

Supported inputs include Python and JSON using the Python standard library, plus JavaScript, JSX, TypeScript, TSX, HTML and CSS using tree-sitter. The child loads trusted grammars, applies resource limits and a default-deny seccomp filter, then reads the input pipe. Each invocation gets two CPU seconds, 128 MiB of address space, zero file growth and five seconds of elapsed time. No project mount, scratch file or inherited credentials are needed. Missing isolation support or child failure yields an unavailable result.

## Supervised desktop

1. Choose **Pair desktop** in Dev. From the trusted installation, substitute your app origin and the absolute project directory in this example.

   ```sh
   venv/bin/python -I -B desktop.py https://assistant.example.org /home/alex/projects/example
   ```

2. Check the displayed directory and app origin, type `PAIR` and paste the one-time code at the hidden prompt. Enter the terminal's six-digit number in Dev and confirm. Pairing expires after three minutes. If the code is lost on reload, disconnect and start again.
3. Select **Request local check**. In the terminal enter a relative path such as `src/main.ts` or press Enter to decline. The agent rechecks authorization before reading. It rejects traversal, hidden paths, symlinks, mount crossings, hard-linked files and unsupported file types. Use a dedicated project directory, never your home directory or the filesystem root.
4. Choose **Disconnect** or press Ctrl+C when finished. Closing the tab alone does not disconnect the terminal. The agent polls every four seconds and appears offline after 15 seconds without contact, including when awaiting input. Each request expires within two minutes. The session ends after 30 minutes at most. A lost connection may require a new pairing.

## Isolated cloud runner

Use a dedicated Linux host separate from the application, browser worker and project stores. Restrict inbound traffic to the app on a private interface, deny unnecessary outbound access, disable request-body logging and core dumps, and provide no database, cloud, OAuth or project credentials. Use a dedicated non-root service account with read-only access to the installation and its TLS key. Host placement and firewall rules require operator verification. The app cannot attest to them.

- On the **runner**, configure `DEV_BIND` with the private interface address (default `127.0.0.1`), `DEV_PORT` (default `9443`), `DEV_TLS_CERT` and `DEV_TLS_KEY` with certificate chain and key paths. The certificate must match the runner hostname and be trusted by the app.
- On **both sides**, supply the same independent high-entropy `DEV_SANDBOX_SECRET` through protected service configuration. Use at least 32 random bytes encoded as hex. Keep it out of the browser and unrelated services.
- On the **app**, set `DEV_SANDBOX_URL` to an HTTPS origin such as `https://dev-sandbox.example.org:9443`. Use a different hostname from the app, without a path, credentials or query. Missing or invalid configuration hides cloud checks.
- Start one runner process with `venv/bin/python -I -B runner.py` from the trusted installation. Keep both clocks synchronized. The pilot serves jobs serially. Each restart invalidates previously signed jobs.

Open a Website Project or connected GitHub review, select a supported current file and choose **Review cloud check**. Check the destination, revision and file contents before selecting **Approve cloud check**. Files with masked lines are excluded. Masking can miss secrets, so only approve content authorized for that runner.

The app re-fetches the pinned file through the owner's provider access. It verifies an HMAC challenge over HTTPS before sending source, rechecks the policy context and lease, and signs a single-use job valid for 20 seconds. Redirects are rejected. A per-user lease prevents concurrent cloud checks and expires after 90 seconds if cleanup is interrupted. The runner consumes the job ID before parsing and returns only its ID and status.

## Verification and shutdown

- Use the [disposable PostgreSQL setup](background-tasks.md#verification-and-release-gates) with `TASK_TEST_SOCKET` for `src/lib/dev/environments.test.ts`. Set `DEV_TEST_PYTHON` to the absolute virtual environment interpreter path and provide OpenSSL to exercise the actual HTTPS runner on loopback. Include `src/lib/dev/route.test.ts` and run `node scripts/test-dev.cjs` with Playwright and Chromium. Browser fixtures simulate owner responses.
- Before rollout, pair a real terminal against the test app and inspect traffic for paths and source. Test a declined request, a second account, changed organization, revoked access and expired sessions. Verify that disconnect blocks further requests. An already running parser may finish within its time limit.
- On the dedicated runner, test a disposable project, a changed revision, a wrong signing secret and a runner restart. Verify the network boundary, resource limits and absence of source or credentials in service logs. Inspect `task_operations` for actor, organization, operation, opaque IDs and outcomes. Check that no file contents or pairing codes appear there.
- To stop, disconnect desktops, disable the relevant switches, stop the runner and remove its app configuration. Rotate the signing secret on both sides before reuse if compromised. Disabling access cannot recall a file already sent.

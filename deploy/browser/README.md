# Chromium worker release gate

The browser worker runs as a non-root user, with all container capabilities dropped, a read-only root, writable private temporary storage and Chromium sandboxing enabled. Only this service receives the custom seccomp profile. Keep the default AppArmor confinement.

The local profile adapts [Moby’s default profile](https://github.com/moby/profiles/blob/main/seccomp/default.json) (Apache 2.0, see LICENSE, upstream SHA-256 `3320527d4568265ac97a077609b1bfd4cfd0d789eeb9239b7e094b1526675406`). Following [Playwright’s sandbox guidance](https://playwright.dev/docs/docker), the worker can create the namespaces needed by Chromium. The profile changes the clone mask from 0x7e020000 to 0x0e020000 for user, PID and network namespaces. It allows unshare only with CLONE_NEWUSER. It also permits the chroot syscall for Chromium’s internal sandbox while retaining zero container capabilities. The default restrictions on setns, clone3, mount and other calls remain in effect. These changes increase what processes in this container can request. Review the policy when updating Docker or Playwright. Never apply it globally.

Include this directory with the Compose file. From the project root, validate the candidate worker before replacing any running container.

```sh
docker compose config --quiet
docker compose build browser-worker
docker compose run --rm --no-deps -T browser-worker node dist/preflight.js
```

The check starts a sandboxed browser and opens an offline blank page, captures a blank screenshot in memory and cleans up without creating an application session. Exit code zero and ready true are required. If it fails, keep the pilot closed. Check deployment paths, host namespace restrictions and matching kernel audit messages. Do not disable the sandbox, relax host-wide controls or grant SYS_ADMIN. Roll back the worker image and Compose policy together if needed.

After the owner deploys, verify Admin → Browser shows “Blank page opened”, then open an approved public page, capture a screenshot and end the session. Confirm an unlisted origin is denied once with no web fallback. The HTTP health endpoint only reports the worker process.

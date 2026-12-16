// Playwright errors may contain page data, credentials, paths and launch arguments.
// Only return fixed diagnostic labels, even for unexpected failures.
export function browserFailure(error: unknown): string {
  const message = error instanceof Error ? error.message : '';
  if (/executable doesn't exist|executable not found|spawn .*ENOENT/i.test(message)) return 'missing_executable';
  if (/missing dependencies|loading shared libraries/i.test(message)) return 'missing_library';
  if (/failed to move to new namespace|no usable sandbox|sandboxing failed|user namespaces|zygote_host_impl_linux/i.test(message)) return 'sandbox_unavailable';
  if (/EROFS|read-only file system/i.test(message)) return 'read_only_storage';
  if (/ENOSPC|no space left/i.test(message)) return 'storage_full';
  if (/ENOMEM|out of memory|cannot allocate memory/i.test(message)) return 'memory_unavailable';
  if (/EPERM|EACCES|permission denied|operation not permitted/i.test(message)) return 'permission_denied';
  if (/timeout|timed out/i.test(message)) return 'timeout';
  if (/target .*closed|browser .*closed|browser .*disconnected/i.test(message)) return 'browser_closed';
  return 'unknown';
}

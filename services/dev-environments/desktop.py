"""Supervised local-only Dev agent. No inbound listener or server-selected paths."""
import argparse
import ctypes
import getpass
import http.client
import json
import os
from pathlib import Path
import re
import stat
import sys
from time import sleep
from urllib.parse import urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parent))
from sandbox import LANGUAGES, LIMIT, run_check


def read_local(root, relative):
    parts = relative.split('/')
    if len(parts) > 32 or len(relative) > 500 or any(
        not re.fullmatch(r'[A-Za-z0-9_-][A-Za-z0-9_. -]*', part)
        or re.match(r'(?:credentials?|secrets?|id_rsa|id_ed25519)(?:\.|$)', part, re.I)
        for part in parts
    ):
        raise ValueError()
    ext = Path(relative).suffix[1:].lower()
    lang = {'jsx': 'js', 'mjs': 'js', 'cjs': 'js', 'mts': 'ts', 'cts': 'ts', 'htm': 'html'}.get(ext, ext)
    if lang not in LANGUAGES:
        raise ValueError()
    # One kernel path resolution relative to the approved descriptor, including
    # a mount boundary check. No fallback to path concatenation on older hosts.
    if os.uname().machine not in ('x86_64', 'aarch64') or ctypes.sizeof(ctypes.c_void_p) != 8:
        raise ValueError()
    # Linux openat2: RESOLVE_BENEATH | RESOLVE_NO_SYMLINKS | RESOLVE_NO_XDEV.
    how = (ctypes.c_uint64 * 3)(os.O_RDONLY | os.O_CLOEXEC | os.O_NONBLOCK | os.O_NOCTTY, 0, 0x0D)
    fd = ctypes.CDLL(None, use_errno=True).syscall(437, root, os.fsencode(relative),
                                                  ctypes.byref(how), ctypes.sizeof(how))
    if fd < 0:
        raise OSError(ctypes.get_errno(), 'File unavailable')
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_size > LIMIT:
            raise ValueError()
        with os.fdopen(os.dup(fd), 'rb') as stream:
            data = stream.read(LIMIT + 1)
        if len(data) != info.st_size or os.fstat(fd).st_mtime_ns != info.st_mtime_ns:
            raise ValueError()
        return lang, data
    finally:
        os.close(fd)


def endpoint(origin):
    parsed = urlsplit(origin)
    if (parsed.scheme != 'https' or not parsed.hostname or parsed.username is not None
            or parsed.path not in ('', '/') or parsed.query or parsed.fragment):
        raise ValueError()

    def post(token, action, job=None, status=None):
        # This protocol has no field for a directory, filename, source or logs.
        body = {'action': action}
        if job:
            body['job'] = job
        if status:
            body['status'] = status
        conn = http.client.HTTPSConnection(parsed.hostname, parsed.port, timeout=10)
        try:
            conn.request('POST', '/api/dev/agent', json.dumps(body),
                         {'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json'})
            reply = conn.getresponse()
            if reply.status != 200:
                raise ValueError()
            return json.loads(reply.read(2048))
        finally:
            conn.close()
    return post


def session(root, post, changes=False):
    code = getpass.getpass('Paste the one-time code from Dev: ').strip()
    if not re.fullmatch('[a-f0-9]{64}', code):
        raise ValueError()
    paired = post(code, 'pair')
    del code
    token = paired['token']
    print('Confirm this number in your Dev tab:', paired['confirmation'])
    print('Keep this terminal open. Press Ctrl+C to disconnect.')
    try:
        while True:
            state = post(token, 'poll')
            if state.get('job'):
                job = state['job']
                relative = input('Dev request. Enter a relative filename or press Enter to decline: ')
                if not relative:
                    post(token, 'finish', job, 'declined')
                else:
                    # Recheck online authority after the human decision, before reading.
                    grant = post(token, 'claim', job)
                    try:
                        lang, data = read_local(root, relative)
                        if changes and grant.get('changes') is True:
                            from changes import local_action
                            status = local_action(root, relative, lang, data, read_local,
                                                  lambda: post(token, 'authorize', job))
                        else:
                            status = run_check(lang, data)
                    except (ValueError, OSError):
                        status = 'unavailable'
                    print('Local result:', status)
                    post(token, 'finish', job, status)
            sleep(4)
    finally:
        try:
            post(token, 'close')
        except (ValueError, OSError, http.client.HTTPException):
            pass


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--changes', action='store_true', help='Enable supervised local edits and Python jobs')
    parser.add_argument('origin')
    parser.add_argument('directory')
    args = parser.parse_args()
    if not sys.platform.startswith('linux') or os.geteuid() == 0 or not sys.stdin.isatty():
        raise SystemExit('Use an interactive non-root Linux terminal')
    post = endpoint(args.origin)
    root = os.open(args.directory, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        directory = Path(os.readlink('/proc/self/fd/' + str(root)))
        if directory in (Path('/'), Path.home()) or any(p.startswith('.') for p in directory.parts):
            raise ValueError()
        print('Dev app:', ascii(args.origin), '\nLocal directory:', ascii(str(directory)))
        print('Only check status is returned. No files, names or paths are uploaded.')
        if args.changes:
            print('Changes mode. Local file replacement and isolated Python jobs require terminal approval.')
        if input('Type PAIR to approve this directory: ') == 'PAIR':
            session(root, post, args.changes)
    finally:
        os.close(root)


if __name__ == '__main__':
    try:
        main()
    except (ValueError, OSError, EOFError, KeyError, http.client.HTTPException, KeyboardInterrupt):
        sys.exit('Dev disconnected. Check your directory and pairing before trying again.')

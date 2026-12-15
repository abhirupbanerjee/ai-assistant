"""Terminal-only local changes. No remote paths, source, commands or Git."""
import ctypes
import difflib
import os
import secrets
import stat

from sandbox import run_check


def exchange(folder, first, second):
    result = ctypes.CDLL(None, use_errno=True).renameat2(
        folder, os.fsencode(first), folder, os.fsencode(second), 2)
    if result:
        raise OSError(ctypes.get_errno(), 'Atomic file exchange unavailable')


def replace(root, relative, original, proposed, read):
    # read() has already checked openat2 boundaries and the path components.
    if read(root, relative)[1] != original:
        return 'stale'
    parent, _, name = relative.rpartition('/')
    folder = os.dup(root)
    temporary = '.dev-' + secrets.token_hex(16)
    cleanup = False
    try:
        for part in parent.split('/') if parent else ():
            child = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=folder)
            os.close(folder)
            folder = child
        if os.fstat(folder).st_mode & 0o022:
            raise ValueError('Choose a private project directory')
        fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=folder)
        with os.fdopen(fd, 'rb') as current:
            info = os.fstat(fd)
            if (info.st_uid != os.geteuid() or info.st_gid != os.fstat(folder).st_gid
                    or not stat.S_ISREG(info.st_mode) or info.st_nlink != 1
                    or info.st_mode & 0o7022 or os.listxattr(fd)
                    or current.read(len(original) + 1) != original):
                raise ValueError()
            staged = os.open(temporary, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600, dir_fd=folder)
            cleanup = True
            with os.fdopen(staged, 'wb') as output:
                if os.fstat(staged).st_gid != info.st_gid or os.listxattr(staged):
                    raise ValueError()
                output.write(proposed)
                output.flush()
                os.fchmod(staged, stat.S_IMODE(info.st_mode))
                os.fsync(staged)
                new = os.fstat(staged)
            if (not os.path.samestat(info, os.stat(relative, dir_fd=root, follow_symlinks=False))
                    or read(root, relative)[1] != original):
                return 'stale'
            exchange(folder, temporary, name)
            cleanup = False
            # Preserve a concurrent save even between the last read and exchange.
            displaced = os.stat(temporary, dir_fd=folder, follow_symlinks=False)
            if (not os.path.samestat(info, displaced) or displaced.st_mode != info.st_mode
                    or displaced.st_nlink != 1 or os.pread(fd, len(original) + 1, 0) != original):
                if os.path.samestat(new, os.stat(name, dir_fd=folder, follow_symlinks=False)):
                    exchange(folder, temporary, name)
                    cleanup = True
                else:
                    print('Concurrent change. Recover the displaced file from', temporary)
                return 'stale'
            cleanup = True
            return 'applied'
    finally:
        try:
            if cleanup:
                os.unlink(temporary, dir_fd=folder)
        finally:
            os.close(folder)


def local_action(root, relative, lang, data, read, authorize):
    choices = 'edit, syntax' + (', build, test' if lang == 'py' else '')
    action = input('Choose ' + choices + ' or Enter to decline: ')
    if action == 'syntax':
        return run_check(lang, data)
    if action in ('build', 'test') and lang == 'py':
        print('Build compiles Python. Test executes this file in the isolated unittest process.')
        if input('Type ' + action.upper() + ' to continue: ') != action.upper():
            return 'declined'
        authorize()
        status = run_check(lang, data, action)
        if status == 'passed':
            return 'built' if action == 'build' else 'tested'
        return 'failed' if status == 'issues' else status
    if action != 'edit':
        return 'declined'
    candidate = input('Relative path of proposed replacement in this project: ')
    new_lang, proposed = read(root, candidate)
    if new_lang != lang or data == proposed or not proposed or b'\0' in data + proposed:
        return 'unavailable'
    # Escape control characters (including terminal sequences) and show line endings.
    before, after = (s.decode('utf8').splitlines(keepends=True) for s in (data, proposed))
    if len(before) + len(after) > 4000:
        return 'unavailable'
    for line in difflib.unified_diff(before, after, relative, candidate):
        print(line[:1], ascii(line[1:]))
    if run_check(lang, proposed) != 'passed':
        print('Replacement must pass syntax checks.')
        return 'failed'
    if input('Type APPLY to replace ' + relative + ' with the reviewed bytes: ') != 'APPLY':
        return 'declined'
    authorize()
    if read(root, candidate)[1] != proposed:
        return 'stale'
    return replace(root, relative, data, proposed, read)

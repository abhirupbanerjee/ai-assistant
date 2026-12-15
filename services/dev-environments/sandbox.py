"""The only child operation shared by the desktop agent and remote runner."""
from pathlib import Path
import subprocess
import sys

LANGUAGES = frozenset(('py', 'json', 'js', 'ts', 'tsx', 'html', 'css'))
LIMIT = 128 * 1024
CHECKER = Path(__file__).resolve().with_name('check.py')


def run_check(lang, data, operation='syntax'):
    if operation != 'syntax' and (operation not in ('build', 'test') or lang != 'py'):
        return 'unavailable'
    if lang not in LANGUAGES or len(data) > LIMIT or not sys.platform.startswith('linux'):
        return 'unavailable'
    try:
        child = subprocess.run(
            [sys.executable, '-I', '-B', str(CHECKER), lang, operation],
            cwd='/', env={}, close_fds=True, input=data, stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL, timeout=5, start_new_session=True,
        )
        return {20: 'passed', 21: 'issues'}.get(child.returncode, 'unavailable')
    except (OSError, subprocess.SubprocessError):
        pass
    return 'unavailable'


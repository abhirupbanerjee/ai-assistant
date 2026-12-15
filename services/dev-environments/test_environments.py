"""Offline fixtures. Run with the environment's Python interpreter."""
from contextlib import redirect_stdout
import hashlib
import hmac
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import patch
from uuid import uuid4

import changes
import desktop
import runner
from sandbox import run_check, LIMIT


class Environments(unittest.TestCase):
    def test_supported_languages(self):
        for lang, data in {
            'html': b'<main>News</main>', 'js': b'const answer = 42;',
            'css': b'body { color: blue }', 'ts': b'let id: string;',
            'tsx': b'const Page = () => <main/>;', 'json': b'{}',
            'py': b'raise RuntimeError("never execute me")',
        }.items():
            self.assertEqual(run_check(lang, data), 'passed', lang)
        for lang, data in [('py', b'def x('), ('json', b'NaN'), ('js', b'let = ;')]:
            self.assertEqual(run_check(lang, data), 'issues')
        self.assertEqual(run_check('shell', b''), 'unavailable')
        self.assertEqual(run_check('py', b'x' * (LIMIT + 1)), 'unavailable')

    def test_child_denies_files_network_and_subprocesses(self):
        # Probe only this disposable process. The production child has no probe endpoint.
        script = """
import os, resource, socket, check
limits = {}
apply_limit = resource.setrlimit
def apply(key, value):
    apply_limit(key, value)
    limits[key] = resource.getrlimit(key)
resource.setrlimit = apply
check.isolate()
assert limits[resource.RLIMIT_FSIZE] == (0,0)
assert limits[resource.RLIMIT_CPU] == (2,2)
assert limits[resource.RLIMIT_AS] == (128 << 20,128 << 20)
for attempt in [lambda: open('check.py'), lambda: socket.socket(), lambda: os.fork()]:
    try:
        attempt()
    except PermissionError:
        continue
    raise AssertionError('operation succeeded')
"""
        child = subprocess.run([sys.executable, '-B', '-c', script], cwd=Path(__file__).parent,
                               env={}, timeout=5, capture_output=True)
        self.assertEqual(child.returncode, 0, child.stderr)

    def test_descriptor_stays_in_approved_directory(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder) / 'app'
            root.mkdir()
            (root / 'src').mkdir()
            (root / 'src/main.js').write_text('let x;')
            (root / 'src/credentials.json').write_text('{}')
            outside = Path(folder) / 'other.js'
            outside.write_text('other')
            (root / 'linked').symlink_to(folder)
            (root / 'copy.js').symlink_to(outside)
            os.link(outside, root / 'hard.js')
            fd = os.open(root, os.O_RDONLY | os.O_DIRECTORY)
            try:
                self.assertEqual(desktop.read_local(fd, 'src/main.js'), ('js', b'let x;'))
                for name in (str(outside), '../other.js', 'copy.js', 'linked/other.js',
                             'hard.js', '.env', 'src/credentials.json', 'src/../copy.js'):
                    with self.assertRaises((ValueError, OSError)):
                        desktop.read_local(fd, name)
                calls = []

                def post(token, action, job=None, status=None):
                    calls.append((action, job, status))
                    if action == 'pair':
                        return {'token': 'dummy', 'confirmation': '123456'}
                    return {'job': 'job'}

                with patch('getpass.getpass', return_value='a' * 64), \
                        patch('builtins.input', return_value='src/main.js'), \
                        patch('desktop.sleep', side_effect=KeyboardInterrupt), redirect_stdout(io.StringIO()):
                    with self.assertRaises(KeyboardInterrupt):
                        desktop.session(fd, post)
                self.assertEqual(calls, [('pair', None, None), ('poll', None, None),
                                         ('claim', 'job', None), ('finish', 'job', 'passed'),
                                         ('close', None, None)])
            finally:
                os.close(fd)

    def test_build_and_test(self):
        self.assertEqual(run_check('py', b'raise RuntimeError()', 'build'), 'passed')
        self.assertEqual(run_check('py', b'return 42', 'build'), 'issues')
        self.assertEqual(run_check('py', b'x=1', 'test'), 'issues')
        self.assertEqual(run_check('js', b'a()', 'test'), 'unavailable')
        case = b'import unittest\nclass T(unittest.TestCase):\n def test_math(self): self.assertEqual(2+2,'
        self.assertEqual(run_check('py', case + b'4)', 'test'), 'passed')
        self.assertEqual(run_check('py', case + b'5)', 'test'), 'issues')

    def test_local_edits_require_approval_and_unchanged_inputs(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            file = root / 'main.py'
            draft = root / 'proposal.py'
            original, proposed = b'print(1)', b'print(2)'
            file.write_bytes(original)
            file.chmod(0o600)
            draft.write_bytes(proposed)
            fd = os.open(root, os.O_RDONLY | os.O_DIRECTORY)
            def run(approve='APPLY', authorize=lambda: None):
                with patch('builtins.input', side_effect=['edit', 'proposal.py', approve]), redirect_stdout(io.StringIO()):
                    return changes.local_action(fd, 'main.py', 'py', original, desktop.read_local, authorize)
            try:
                self.assertEqual(run('no'), 'declined')
                self.assertEqual(file.read_bytes(), original)
                self.assertEqual(run(authorize=lambda: file.write_bytes(b'new edit')), 'stale')
                self.assertEqual(file.read_bytes(), b'new edit')
                file.write_bytes(original)
                self.assertEqual(run(authorize=lambda: draft.write_bytes(b'changed')), 'stale')
                self.assertEqual(file.read_bytes(), original)
                draft.write_bytes(proposed)
                self.assertEqual(run(), 'applied')
                self.assertEqual(file.read_bytes(), proposed)
                self.assertEqual(file.stat().st_mode & 0o777, 0o600)
                self.assertEqual(set(root.iterdir()), {file, draft})
            finally:
                os.close(fd)

    def test_single_use_signed_job(self):
        key = b'x' * 32
        job = {'boot': runner.BOOT, 'id': str(uuid4()), 'until': int(time.time()) + 20,
               'source': 'let id = 42;', 'language': 'js'}

        def submit(payload, secret=key):
            data = json.dumps(payload).encode()
            signature = hmac.new(secret, data, hashlib.sha256).hexdigest()
            return runner.process(key, signature, data)
        build = {**job, 'operation': 'build', 'language': 'py', 'source': 'x=1', 'id': str(uuid4())}
        with patch.dict(os.environ, DEV_PYTHON_JOBS='0'), self.assertRaises(ValueError):
            submit(build)
        with patch.dict(os.environ, DEV_PYTHON_JOBS='1'):
            self.assertEqual(submit(build)['status'], 'passed')
        with self.assertRaises(ValueError):
            submit(job, b'wrong')
        for change in [{'until': 1}, {'boot': 'stale'}, {'language': 'shell'}, {'path': 'outside'}]:
            with self.assertRaises(ValueError):
                submit({**job, **change})
        self.assertEqual(submit(job), {'id': job['id'], 'status': 'passed'})
        with self.assertRaises(ValueError):
            submit(job)


if __name__ == '__main__':
    unittest.main()

#!/usr/bin/env python3
"""Disposable release regressions. No real containers, env, DNS, TLS or source control."""
import copy
import importlib.util
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

ROOT = Path(__file__).resolve().parent.parent
SCRIPTS = ROOT / 'scripts'
if str(SCRIPTS) not in sys.path:
    sys.path.insert(0, str(SCRIPTS))

def load_module(name, filename):
    module_spec = importlib.util.spec_from_file_location(name, SCRIPTS / filename)
    module = importlib.util.module_from_spec(module_spec)
    module_spec.loader.exec_module(module)
    return module


release = load_module('release_compose', 'release-compose.py')
diagnose = load_module('site_diagnose', 'site-diagnose.py')

BASE = 'docker-compose.yml'
CONNECTOR = 'services/drive-connector/docker-compose.connector.yml'
SITES = 'deploy/site-hosting.compose.yml'
TOKEN = 'synthetic-only-DNS-token-NEVER-log-71a3'
SECRET = 'synthetic-only-signing-secret-71a3-not-for-use'
APP_SECRET = 'synthetic-worker-shared-secret-71a3'
ALL_SENTINELS = (TOKEN, SECRET, APP_SECRET)


def base_model():
    return {
        'name': 'synthetic-release',
        'services': {
            'app': {
                'container_name': 'policy-bot-app',
                'environment': {
                    'NODE_ENV': 'production',
                    'CF_DNS_API_TOKEN': '',
                    'SITE_HOSTING_ENABLED': 'false',
                    'SITE_BASE_URL': '',
                    'SITE_SIGNING_SECRET': '',
                    'NEXTAUTH_URL': '',
                    'BROWSER_WORKER_URL': 'http://browser-worker:8780',
                    'BROWSER_WORKER_SHARED_SECRET': APP_SECRET,
                },
                'labels': {
                    'traefik.enable': 'true',
                    'traefik.http.routers.app.rule': 'Host(`app.example.test`)',
                    'traefik.http.routers.app.entrypoints': 'websecure',
                    'traefik.http.routers.app.tls.certresolver': 'letsencrypt',
                    'traefik.http.routers.app.middlewares': 'sse-timeout',
                    'traefik.http.middlewares.sse-timeout.headers.customRequestHeaders.Connection': 'keep-alive',
                    'traefik.http.services.app.loadbalancer.responseForwarding.flushInterval': '100ms',
                },
                'volumes': [{'type': 'bind', 'source': './data/app', 'target': '/app/data'}],
                'networks': {'policy-bot-network': None},
            },
            'traefik': {
                'container_name': 'policy-bot-traefik',
                'command': [
                    '--entrypoints.web.address=:80',
                    '--entrypoints.websecure.address=:443',
                    '--certificatesresolvers.letsencrypt.acme.httpchallenge=true',
                    '--certificatesresolvers.letsencrypt.acme.httpchallenge.entrypoint=web',
                    '--certificatesresolvers.letsencrypt.acme.storage=/letsencrypt/acme.json',
                    '--entrypoints.websecure.transport.respondingTimeouts.readTimeout=1800s',
                    '--entrypoints.websecure.transport.respondingTimeouts.writeTimeout=1800s',
                    '--entrypoints.websecure.transport.respondingTimeouts.idleTimeout=1800s',
                ],
                'volumes': [{'type': 'volume', 'source': 'letsencrypt', 'target': '/letsencrypt'}],
            },
            'postgres': {
                'profiles': ['postgres'],
                'volumes': [{'type': 'volume', 'source': 'policybot-pgdata', 'target': '/var/lib/postgresql/data'}],
            },
            'browser-worker': {'environment': {'BROWSER_WORKER_SHARED_SECRET': APP_SECRET}},
            'gotenberg': {'profiles': ['gotenberg']},
            'redis': {},
        },
        'networks': {'policy-bot-network': {'name': 'policy-bot-network'}},
        'volumes': {
            'letsencrypt': {'name': 'policy-bot-letsencrypt'},
            'policybot-pgdata': {'name': 'policybot-pgdata'},
        },
    }


def hosting_model():
    model = base_model()
    app = model['services']['app']
    app['environment'].update({
        'SITE_HOSTING_ENABLED': 'true',
        'SITE_BASE_URL': 'https://sites.example.test',
        'SITE_SIGNING_SECRET': SECRET,
        'NEXTAUTH_URL': 'https://app.example.test',
    })
    app['labels'].update({
        'traefik.http.routers.sites.rule': 'HostRegexp(`^[a-z0-9-]+[.]sites[.]example[.]test$`)',
        'traefik.http.routers.sites.entrypoints': 'websecure',
        'traefik.http.routers.sites.tls.certresolver': 'sites',
        'traefik.http.routers.sites.tls.domains[0].main': 'sites.example.test',
        'traefik.http.routers.sites.tls.domains[0].sans': '*.sites.example.test',
        'traefik.http.routers.sites.service': 'app',
    })
    traefik = model['services']['traefik']
    traefik['environment'] = {'CF_DNS_API_TOKEN': TOKEN}
    traefik['command'].extend([
        '--certificatesresolvers.sites.acme.dnschallenge=true',
        '--certificatesresolvers.sites.acme.dnschallenge.provider=cloudflare',
        '--certificatesresolvers.sites.acme.email=owner@example.test',
        '--certificatesresolvers.sites.acme.storage=/letsencrypt/sites-acme.json',
    ])
    model['services']['drive-connector'] = {'environment': {'APP_BASE_URL': 'http://app:3000'}}
    return model


def fixture_files(root):
    (root / 'services/drive-connector').mkdir(parents=True)
    (root / 'deploy').mkdir()
    (root / BASE).write_text(json.dumps(base_model()))
    (root / CONNECTOR).write_text(json.dumps({'services': {'drive-connector': {
        'container_name': 'policy-bot-drive-connector', 'image': 'unused'}}}))
    (root / SITES).write_text(json.dumps({'services': {'traefik': {}, 'app': {}}}))
    shutil.copy(ROOT / 'Makefile', root / 'Makefile')
    (root / 'scripts').mkdir()
    for name in ('release-compose.py', 'release_compose_helpers.py', 'site-diagnose.py', 'site_routing_checks.py'):
        shutil.copy(SCRIPTS / name, root / 'scripts' / name)


def env_for(root, extra=None):
    env = {
        'PATH': str(root / 'bin') + ':/usr/bin:/bin',
        'RELEASE_RECORD': str(root / 'record.jsonl'),
        'RELEASE_RENDER_MODE': 'stub',
    }
    env.update(extra or {})
    return env


def recording_stub(root):
    (root / 'bin').mkdir()
    script = root / 'bin' / 'docker'
    script.write_text(r'''#!/usr/bin/env python3
import json, os, sys
from pathlib import Path
args=sys.argv[1:]
with open(os.environ['RELEASE_RECORD'],'a') as f:
    f.write(json.dumps(args)+'\n')
if args[:2] == ['compose','config'] or (len(args)>2 and args[0]=='compose' and 'config' in args):
    if os.environ.get('RELEASE_RENDER_MODE') == 'real':
        r=subprocess.run([os.environ['REAL_DOCKER']]+args, capture_output=True)
        # Only pass a private model back to the wrapper. Never print it.
        sys.stdout.buffer.write(r.stdout);sys.exit(r.returncode)
    if '-' in args:
        cfg={k:os.environ.get(k, d) for k,d in {
            'SITE_HOSTING_ENABLED':'false','SITE_HOSTING_PROXY':'traefik',
            'COMPOSE_FILE':'','COMPOSE_PATH_SEPARATOR':':',
            'COMPOSE_PROFILES':''}.items()}
        name=next(iter(json.loads(sys.stdin.read())['services']))
        model={'services':{name:{'environment':cfg}}}
    else:
        model=json.loads(Path(os.environ['RELEASE_MODEL']).read_text())
    sys.stdout.write(json.dumps(model));sys.exit(0)
if args[:2] == ['compose','config']:
    sys.exit(1)
sys.exit(0)
'''.replace('import json, os, sys', 'import json, os, sys, subprocess'))
    script.chmod(0o700)


def model_path(root, model):
    path = root / 'private-render.json'
    path.write_text(json.dumps(model))
    path.chmod(0o600)
    return str(path)


def files_of(args):
    files = []
    for i, arg in enumerate(args[:-1]):
        if arg == '-f':
            files.append(args[i + 1])
    return files


def action_calls(root):
    calls = []
    for line in (root / 'record.jsonl').read_text().splitlines():
        args = json.loads(line)
        if args[0] == 'env':
            args = args[1:]
        if args[0].startswith('COMPOSE_PROFILES='):
            args = args[1:]
        if 'config' in args:
            continue
        if args[:1] == ['stats']:
            calls.append(['docker'] + args)
        elif args[:1] == ['compose']:
            calls.append(args)
    return calls


class StubReleaseTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='site-release-test-')
        self.root = Path(self.temp.name)
        fixture_files(self.root)
        recording_stub(self.root)
        (self.root / 'record.jsonl').write_text('')
        self.old_cwd = Path.cwd()
        os.chdir(self.root)

    def tearDown(self):
        os.chdir(self.old_cwd)
        self.temp.cleanup()

    def run_target(self, target, model=None, extra=None, expected=0):
        extra = {'SITE_HOSTING_ENABLED': 'true', **(extra or {})}
        path = model_path(self.root, model if model is not None else hosting_model())
        env = env_for(self.root, {'RELEASE_MODEL': path, **extra})
        result = subprocess.run(
            ['make', '--no-print-directory', target], cwd=self.root, env=env,
            text=True, capture_output=True,
        )
        combined = result.stdout + result.stderr
        for sentinel in ALL_SENTINELS:
            self.assertNotIn(sentinel, combined)
        actual = 1 if expected and result.returncode else result.returncode
        self.assertEqual(actual, expected, combined)
        return result, action_calls(self.root)

    def clear_record(self):
        (self.root / 'record.jsonl').write_text('')

    def test_disabled_requires_no_token_and_retains_connector(self):
        model = base_model()
        model['services']['traefik']['environment'] = {'CF_DNS_API_TOKEN': ''}
        result, calls = self.run_target('build', model, {
            'SITE_HOSTING_ENABLED': 'false', 'CF_DNS_API_TOKEN': ''})
        self.assertEqual(calls, [['compose', '-f', BASE, '-f', CONNECTOR, 'up', '-d', '--build']])
        self.assertNotIn('DNS token', result.stdout)

    def test_full_app_nocache_connector_preview_and_stats(self):
        expectations = {
            'up': ([BASE, CONNECTOR, SITES], ['up', '-d']),
            'build': ([BASE, CONNECTOR, SITES], ['up', '-d', '--build']),
            'up-app': ([BASE, SITES], ['up', '-d']),
            'build-app': ([BASE, SITES], ['up', '-d', '--build']),
            'build-app-nocache': ([BASE, SITES], ['build', '--no-cache']),
            'up-connector': ([BASE, CONNECTOR], ['up', '-d', '--no-deps', 'drive-connector']),
            'down-connector': ([BASE, CONNECTOR], ['down', 'drive-connector']),
            'build-connector': ([BASE, CONNECTOR], ['up', '-d', '--no-deps', '--build', 'drive-connector']),
            'up-preview': ([BASE, SITES], ['up', '-d']),
            'build-preview': ([BASE, SITES], ['up', '-d', '--build']),
            'down-preview': ([BASE, SITES], ['stop', 'gotenberg']),
        }
        for target, (expected_files, expected_action) in expectations.items():
            with self.subTest(target=target):
                self.clear_record()
                _, calls = self.run_target(target)
                self.assertEqual(files_of(calls[0]), expected_files)
                self.assertEqual(calls[0][-len(expected_action):], expected_action)
                self.assertEqual(calls[0].count('-f'), len(expected_files))
                if target == 'build-app-nocache':
                    self.assertEqual(calls, [calls[0], calls[0][:-2] + ['up', '-d']])
        self.clear_record()
        _, calls = self.run_target('build-nocache')
        self.assertEqual(len(calls), 2)
        self.assertEqual(calls[0][-2:], ['build', '--no-cache'])
        self.assertEqual(calls[1][-2:], ['up', '-d'])
        self.assertEqual(files_of(calls[0]), files_of(calls[1]))
        self.assertEqual(calls[0][:-2], calls[1][:-2])

    def test_preview_profiles_are_retained(self):
        self.clear_record()
        _, calls = self.run_target('build-preview', extra={'COMPOSE_PROFILES': 'postgres,qdrant'})
        raw = [json.loads(line) for line in (self.root / 'record.jsonl').read_text().splitlines()]
        actions = [args for args in raw if 'config' not in args]
        self.assertEqual(actions[0][:2], ['compose', '-f'])
        self.assertEqual(calls[0][-3:], ['up', '-d', '--build'])
        with mock.patch.dict(os.environ, {'COMPOSE_PROFILES': 'postgres,qdrant', 'SITE_HOSTING_ENABLED': 'true'}, clear=True), \
                mock.patch.object(release, 'settings', return_value={'SITE_HOSTING_ENABLED': 'true', 'SITE_HOSTING_PROXY': 'traefik'}), \
                mock.patch.object(release, 'render', side_effect=[
                    {'services': {'profiles': {'environment': {'COMPOSE_PROFILES': 'postgres,qdrant'}}}},
                    hosting_model(),
                ]), mock.patch.object(release.subprocess, 'run', return_value=subprocess.CompletedProcess([], 0)) as run:
            release.main('build-preview')
            self.assertEqual(run.call_args.args[0][:2], ['env', 'COMPOSE_PROFILES=postgres,qdrant,gotenberg'])
        self.clear_record()
        _, calls = self.run_target('stats-preview')
        self.assertEqual(calls, [['docker', 'stats', 'policy-bot-gotenberg']])

    def test_stop_down_and_status_use_selected_files_without_mutation_preflight(self):
        for target, action in [('down', ['down']), ('down-app', ['down']), ('status', ['ps'])]:
            self.clear_record()
            _, calls = self.run_target(target)
            self.assertEqual(calls[0][-len(action):], action)
            self.assertIn(SITES, files_of(calls[0]))

    def test_compose_file_order_duplicates_and_alternate_proxy(self):
        (self.root / 'alternate.yml').write_text(json.dumps({'services': {'external-proxy': {'image': 'unused'}}}))
        self.clear_record()
        _, calls = self.run_target('build-app', extra={
            'SITE_HOSTING_ENABLED': 'true', 'SITE_HOSTING_PROXY': 'traefik',
            'COMPOSE_FILE': BASE + ':alternate.yml:' + SITES + ':' + BASE,
        })
        self.assertEqual(files_of(calls[0]), [BASE, 'alternate.yml', SITES])
        self.clear_record()
        _, calls = self.run_target('build-app', hosting_model(), {
            'SITE_HOSTING_ENABLED': 'true', 'SITE_HOSTING_PROXY': 'external',
            'COMPOSE_FILE': BASE + ':alternate.yml',
        })
        self.assertEqual(files_of(calls[0]), [BASE, 'alternate.yml'])

    def test_external_shell_override_disables_hosting_without_token(self):
        _, calls = self.run_target('build-app', base_model(), {
            'SITE_HOSTING_ENABLED': 'false', 'CF_DNS_API_TOKEN': TOKEN,
            'COMPOSE_FILE': BASE + ':' + SITES,
        })
        self.assertEqual(files_of(calls[0]), [BASE])

    def test_failures_precede_every_service_mutation(self):
        mutations = [
            ('missing_token', lambda m: m['services']['traefik'].__setitem__('environment', {})),
            ('missing_router', lambda m: m['services']['app']['labels'].pop('traefik.http.routers.sites.rule')),
            ('bad_base', lambda m: m['services']['app']['environment'].__setitem__('SITE_BASE_URL', 'https://other.example.test')),
            ('bad_assistant', lambda m: m['services']['app']['environment'].__setitem__('NEXTAUTH_URL', 'https://wrong.example.test')),
            ('bad_regex', lambda m: m['services']['app']['labels'].__setitem__('traefik.http.routers.sites.rule', 'HostRegexp(`^.*sites[.]example[.]test$`)')),
            ('bad_store', lambda m: m['services']['traefik']['command'].__setitem__(-1, '--certificatesresolvers.sites.acme.storage=/letsencrypt/acme.json')),
            ('bad_volume', lambda m: m['services']['app']['volumes'].__setitem__(0, {'type': 'volume', 'source': 'other', 'target': '/app/data'})),
            ('app_token_leak', lambda m: m['services']['app']['environment'].__setitem__('CF_DNS_API_TOKEN', TOKEN)),
            ('worker_token_leak', lambda m: m['services']['browser-worker']['environment'].__setitem__('OTHER', TOKEN)),
            ('short_signing_secret', lambda m: m['services']['app']['environment'].__setitem__('SITE_SIGNING_SECRET', 'short')),
        ]
        for name, mutate in mutations:
            for target in ['build', 'build-nocache', 'build-app-nocache', 'build-preview']:
                with self.subTest(case=name, target=target):
                    self.clear_record()
                    model = hosting_model()
                    mutate(model)
                    self.run_target(target, model, expected=1)
                    self.assertEqual(action_calls(self.root), [])
        self.clear_record()
        (self.root / SITES).unlink()
        self.run_target('build-app', expected=1)
        self.assertEqual(action_calls(self.root), [])

    def test_compose_render_failure_is_redacted_and_precedes_mutation(self):
        (self.root / 'bin/docker').write_text('''#!/usr/bin/env python3
import json, os, sys
with open(os.environ['RELEASE_RECORD'], 'a') as f:
    f.write(json.dumps(sys.argv[1:]) + '\\n')
print('synthetic-only-DNS-token-NEVER-log-71a3', file=sys.stderr)
sys.exit(1)
''')
        (self.root / 'bin/docker').chmod(0o700)
        self.run_target('build-app', expected=1)
        self.assertEqual(action_calls(self.root), [])

    def test_missing_base_is_not_silently_skipped(self):
        (self.root / BASE).unlink()
        self.run_target('build-app', expected=1)
        self.assertEqual(action_calls(self.root), [])

    def test_site_preflight_has_no_actions(self):
        _, calls = self.run_target('site-preflight')
        self.assertEqual(calls, [])


class SemanticTests(unittest.TestCase):
    def test_rendered_anchor_only(self):
        model = hosting_model()
        labels = model['services']['app']['labels']
        key = 'traefik.http.routers.sites.rule'
        canonical = labels[key]
        labels[key] = canonical.replace('$`)', '$$`)')
        release.validate(model, True, True)
        with self.assertRaises(release.CheckError):
            release.router(labels, 'sites.example.test')  # live labels remain strict
        for suffix in ('`)', '$$$`)', '$`) || Host(`other.test`)'):
            labels[key] = canonical.replace('$`)', suffix)
            with self.assertRaises(release.CheckError):
                release.validate(model, True, True)

    def test_postgres_profile(self):
        model = base_model()
        release.validate(model, False, False)
        model['volumes']['policybot-pgdata']['name'] = 'other'
        with self.assertRaises(release.CheckError):
            release.validate(model, False, False)
        del model['services']['postgres'], model['volumes']['policybot-pgdata']
        release.validate(model, False, False)
        model = hosting_model()
        del model['services']['postgres']
        with self.assertRaises(release.CheckError):
            release.validate(model, True, True)

    def test_alternate_domain_and_hosts(self):
        model = hosting_model()
        env = model['services']['app']['environment']
        labels = model['services']['app']['labels']
        env['SITE_BASE_URL'] = 'https://apps.alt.example'
        labels['traefik.http.routers.sites.rule'] = 'HostRegexp(`^[a-z0-9-]+[.]apps[.]alt[.]example$`)'
        labels['traefik.http.routers.sites.tls.domains[0].main'] = 'apps.alt.example'
        labels['traefik.http.routers.sites.tls.domains[0].sans'] = '*.apps.alt.example'
        release.validate(model, True, True)
        for host, match in [('preview--pocket-notes.apps.alt.example', True),
                            ('pocket-notes.apps.alt.example', True), ('apps.alt.example', False),
                            ('a.b.apps.alt.example', False), ('nested.apps.alt.example.invalid', False)]:
            import re
            self.assertEqual(bool(re.fullmatch(r'^[a-z0-9-]+[.]apps[.]alt[.]example$', host)), match)

    def test_unrelated_services_and_token_isolation(self):
        model = hosting_model()
        release.validate(model, True, True)
        self.assertIn('browser-worker', model['services'])
        self.assertIn('drive-connector', model['services'])
        self.assertEqual(model['services']['app']['environment']['CF_DNS_API_TOKEN'], '')

    def test_render_errors_are_suppressed(self):
        with mock.patch.object(release, 'run_capture', return_value=subprocess.CompletedProcess([], 1, b'', TOKEN.encode())):
            with self.assertRaises(release.CheckError) as caught:
                release.render(['docker', 'compose'], 'Private render failed.')
            self.assertNotIn(TOKEN, str(caught.exception))


class DiagnosticTests(unittest.TestCase):
    def setUp(self):
        self.preview = 'preview--pocket-notes.sites.example.test'
        self.model = hosting_model()
        self.app_env = self.model['services']['app']['environment']
        self.labels = self.model['services']['app']['labels']
        self.cmd = self.model['services']['traefik']['command']
        self.worker_env = {
            'BROWSER_WORKER_SHARED_SECRET': APP_SECRET,
            'BROWSER_ALLOWLIST': '*.sites.example.test',
        }
        self.docker = mock.Mock()
        self.docker.inspect.side_effect = self.inspect
        self.docker.worker_health.return_value = {'ok': True, 'siteSmoke': True}

    def inspect(self, name, field):
        if name == diagnose.APP:
            return self.labels if field == 'Config.Labels' else ['%s=%s' % x for x in self.app_env.items()]
        if name == diagnose.TRAEFIK:
            return {'Running': True} if field == 'State' else self.cmd
        if name == diagnose.WORKER:
            return {'Running': True} if field == 'State' else ['%s=%s' % x for x in self.worker_env.items()]
        raise AssertionError(name)

    def check(self, status=403, error=None):
        lines, ready = diagnose.diagnose(self.preview, self.docker, lambda host: (status, error))
        text = '\n'.join(lines)
        for sentinel in ALL_SENTINELS + (self.preview, 'https://'):
            self.assertNotIn(sentinel, text)
        return lines, ready

    def test_unsigned_preview_statuses(self):
        for status in (200, 302, 401, 403, 429, 500, 501, 503):
            self.assertEqual(self.check(status)[1], status in (401, 403), status)

    def test_ready_403_is_not_smoke_pass(self):
        lines, ready = self.check()
        self.assertTrue(ready)
        self.assertIn('tls=verified_sni_and_hostname', lines)
        self.assertIn('http=response_403', lines)
        self.assertIn('smoke=not_run_by_this_diagnostic', lines)

    def test_missing_config_and_invalid_tls_are_distinct(self):
        self.app_env['SITE_HOSTING_ENABLED'] = 'false'
        lines, ready = self.check(error='invalid_or_untrusted')
        self.assertFalse(ready)
        self.assertIn('configuration=missing', lines)
        self.assertIn('tls=invalid_or_untrusted', lines)
        self.assertIn('worker=ready_not_smoke_passed', lines)

    def test_worker_scoped_preview_host(self):
        self.worker_env.update(SITE_BASE_URL='https://sites.example.test', SITE_HOSTING_ENABLED='true', BROWSER_ALLOWLIST='')
        self.assertTrue(self.check()[1])
        self.worker_env['SITE_BASE_URL'] = 'https://other.example.test'
        self.assertFalse(self.check()[1])

    def test_worker_allowlist_is_distinct(self):
        self.worker_env['BROWSER_ALLOWLIST'] = 'example.invalid'
        lines, ready = self.check()
        self.assertFalse(ready)
        self.assertIn('worker=preview_host_not_allowed', lines)

    def test_missing_router_and_upstream_are_distinct(self):
        self.labels.pop('traefik.http.routers.sites.rule')
        lines, ready = self.check(status=404)
        self.assertFalse(ready)
        self.assertIn('router=missing_or_invalid', lines)
        self.assertIn('http=no_matching_router', lines)

    def test_missing_resolver_is_distinct(self):
        self.cmd[:] = [x for x in self.cmd if '.sites.acme.' not in x]
        lines, ready = self.check()
        self.assertFalse(ready)
        self.assertIn('resolver=missing_or_invalid', lines)

    def test_outdated_worker_is_distinct(self):
        self.docker.worker_health.return_value = {'ok': True, 'siteSmoke': False}
        lines, ready = self.check()
        self.assertFalse(ready)
        self.assertIn('worker=rebuild_required_for_site_smoke_protocol', lines)

    def test_worker_secret_mismatch_is_distinct(self):
        self.worker_env['BROWSER_WORKER_SHARED_SECRET'] = 'different-synthetic-secret'
        lines, ready = self.check()
        self.assertFalse(ready)
        self.assertIn('worker=shared_secret_mismatch', lines)


class RealRenderTests(unittest.TestCase):
    """Render with Compose only when explicitly available; never call up/build/ps."""
    def test_real_render(self):
        docker = os.environ.get('REAL_DOCKER') or shutil.which('docker')
        if not docker:
            if os.environ.get('REQUIRE_REAL_COMPOSE') == '1':
                self.fail('Release gate requires Docker Compose v2.')
            self.skipTest('Docker Compose is not installed; stub regressions cover selection and semantics.')
        docker = str(Path(shutil.which(docker) or docker).absolute())
        version = subprocess.run([docker, 'compose', 'version'], capture_output=True)
        if version.returncode:
            if os.environ.get('REQUIRE_REAL_COMPOSE') == '1':
                self.fail('Release gate requires a working Docker Compose v2.')
            self.skipTest('Docker Compose v2 is unavailable; no real render performed.')
        with tempfile.TemporaryDirectory(prefix='site-release-render-') as tmp:
            root = Path(tmp)
            fixture_files(root)
            # Real Compose validates the repository production files plus a synthetic
            # connector build context and env_file. No real project dotenv is read.
            shutil.copy(ROOT / BASE, root / BASE)
            shutil.copy(ROOT / SITES, root / SITES)
            shutil.copy(ROOT / CONNECTOR, root / CONNECTOR)
            (root / 'services/drive-connector/Dockerfile').write_text('FROM scratch\n')
            (root / '.env').write_text(
                'SITE_HOSTING_ENABLED=true\nSITE_HOSTING_PROXY=traefik\n'
                'SITE_BASE_URL=https://sites.example.test\nNEXTAUTH_URL=https://app.example.test\n'
                'DOMAIN=app.example.test\nSITE_BASE_HOST=sites.example.test\n'
                'SITE_BASE_DOMAIN_REGEX=sites[.]example[.]test\n'
                'SITE_SIGNING_SECRET=' + SECRET + '\nCF_DNS_API_TOKEN=' + TOKEN + '\n'
                'ACME_EMAIL=owner@example.test\nPOSTGRES_PASSWORD=synthetic-postgres\n'
                'BROWSER_WORKER_SHARED_SECRET=' + APP_SECRET + '\nCOMPOSE_PROFILES=postgres\n'
            )
            env = {'PATH': '/usr/bin:/bin', 'HOME': str(root)}
            script = ('import sys;sys.path.insert(0,' + repr(str(SCRIPTS)) + ');'
                      'import importlib.util;s=importlib.util.spec_from_file_location("r",sys.argv[1]);'
                      'r=importlib.util.module_from_spec(s);s.loader.exec_module(r);'
                      'r.CLI[0]=sys.argv[2];p,e,m=r.select("build",r.settings());'
                      'assert p[3::2]==sys.argv[3:];model=r.render(p,"render failed");r.validate(model,e,m)')
            for enabled, profiles in [('true', 'postgres'), ('false', 'postgres'), ('false', '')]:
                overrides = {'SITE_HOSTING_ENABLED': enabled, 'COMPOSE_PROFILES': profiles}
                if enabled == 'false':
                    overrides['CF_DNS_API_TOKEN'] = ''
                files = [BASE, CONNECTOR] + ([SITES] if enabled == 'true' else [])
                with self.subTest(enabled=enabled, profiles=profiles):
                    result = subprocess.run([sys.executable, '-c', script, str(SCRIPTS / 'release-compose.py'), docker, *files],
                                            cwd=root, env={**env, **overrides}, capture_output=True, text=True)
                    self.assertEqual(result.returncode, 0, 'Private real render failed (details intentionally suppressed).')
                    for sentinel in ALL_SENTINELS:
                        self.assertNotIn(sentinel, result.stdout + result.stderr)


if __name__ == '__main__':
    unittest.main(verbosity=2)

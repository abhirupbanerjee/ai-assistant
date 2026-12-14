"""Compose release wrapper. Never source dotenv or print an interpolated model."""
import json
import os
from pathlib import Path
import subprocess
import sys
from urllib.parse import urlsplit

from site_routing_checks import CheckError, hostname, require, resolver, router
from release_compose_helpers import command_args

BASE = Path('docker-compose.yml')
CONNECTOR = Path('services/drive-connector/docker-compose.connector.yml')
SITES = Path('deploy/site-hosting.compose.yml')
CLI = ['docker', 'compose']
MUTATING = {'up', 'build'}
ACTIONS = {
    'site-preflight': [],
    'status': ['ps'],
    'up': ['up -d'],
    'down': ['down'],
    'build': ['up -d --build'],
    'build-nocache': ['build --no-cache', 'up -d'],
    'up-app': ['up -d'],
    'down-app': ['down'],
    'build-app': ['up -d --build'],
    'build-app-nocache': ['build --no-cache', 'up -d'],
    'up-connector': ['up -d --no-deps drive-connector'],
    'down-connector': ['down drive-connector'],
    'build-connector': ['up -d --no-deps --build drive-connector'],
    'logs-connector': ['logs -f drive-connector'],
    'up-preview': ['up -d'],
    'build-preview': ['up -d --build'],
    'down-preview': ['stop gotenberg'],
    'logs-preview': ['logs -f gotenberg'],
    'stats-preview': [],
}


def run_capture(argv, **kwargs):
    """Capture output so Compose errors cannot disclose an interpolated value."""
    return subprocess.run(argv, capture_output=True, **kwargs)


def render(prefix, error, stdin=None):
    result = run_capture(prefix + ['config', '--format', 'json'], input=stdin)
    require(result.returncode == 0, error)
    try:
        model = json.loads(result.stdout)
    except (json.JSONDecodeError, UnicodeDecodeError):
        raise CheckError('Compose did not return a usable private configuration model.')
    require(isinstance(model, dict) and isinstance(model.get('services'), dict),
            'Compose returned an incomplete configuration model.')
    return model


def settings(proxy='traefik'):
    """Ask Compose, not a shell parser, for dotenv/shell precedence without a daemon."""
    defaults = {
        'SITE_HOSTING_ENABLED': 'false',
        'SITE_HOSTING_PROXY': proxy,
        'COMPOSE_FILE': '',
        'COMPOSE_PATH_SEPARATOR': os.pathsep,
    }
    probe = {'services': {'selector': {'image': 'unused', 'environment': {
        key: '${' + key + ':-' + default + '}' for key, default in defaults.items()
    }}}}
    model = render(
        CLI + ['--project-directory', '.', '-f', '-'],
        'Cannot resolve Compose release settings; check Docker Compose v2 and the project directory.',
        json.dumps(probe).encode(),
    )
    values = model['services']['selector']['environment']
    require(isinstance(values, dict), 'Cannot resolve Compose release settings.')
    return values


def _canonical(path):
    return str(Path(path).resolve())


def select(target, cfg):
    """Return the exact argv prefix shared by validation and every action step."""
    enabled = cfg.get('SITE_HOSTING_ENABLED', 'false') == 'true'
    require(cfg.get('SITE_HOSTING_ENABLED', 'false') in ('true', 'false'),
            'SITE_HOSTING_ENABLED must be true or false.')
    proxy = cfg.get('SITE_HOSTING_PROXY', 'traefik')
    require(proxy in ('traefik', 'external'), 'SITE_HOSTING_PROXY must be traefik or external.')
    managed = enabled and proxy == 'traefik'
    connector_only = target in {'up-connector', 'down-connector', 'build-connector', 'logs-connector'}
    full = connector_only or not ('-app' in target or '-preview' in target)

    separator = cfg.get('COMPOSE_PATH_SEPARATOR') or os.pathsep
    configured = cfg.get('COMPOSE_FILE', '')
    requested = configured.split(separator) if configured else [str(BASE)]
    require(all(requested), 'COMPOSE_FILE contains an empty path.')
    require(_canonical(requested[0]) == _canonical(BASE),
            'The first Compose file must be docker-compose.yml in this checkout.')

    # Canonical production order is base, connector (full only), custom overlays,
    # then managed hosting last. Dedupe resolved paths, never shell-parse a file.
    standard = {_canonical(BASE), _canonical(CONNECTOR), _canonical(SITES)}
    custom = []
    seen = set()
    for raw in requested:
        resolved = _canonical(raw)
        if resolved in standard or resolved in seen:
            continue
        custom.append(Path(raw))
        seen.add(resolved)
    files = [BASE]
    if full:
        files.append(CONNECTOR)
    files.extend(custom)
    if managed and not connector_only:
        files.append(SITES)

    prefix = CLI.copy()
    for path in files:
        require(path.is_file(),
                'Missing required Compose file: base, connector, custom overlay, or site-hosting overlay.')
        prefix.extend(['-f', str(path)])
    return prefix, enabled, managed


def origin(value, setting):
    try:
        url = urlsplit(value)
        host = url.hostname
    except ValueError:
        raise CheckError('Invalid ' + setting + ' origin.')
    require(url.scheme == 'https' and host and hostname(host) and
            url.netloc in (host, host + ':443') and url.path in ('', '/') and
            not url.query and not url.fragment and not url.username and not url.password,
            'Hosting requires a valid HTTPS ' + setting + ' origin without a path or port.')
    return host


def labels(service):
    value = service.get('labels', {})
    if isinstance(value, dict):
        return value
    result = {}
    for item in value:
        key, separator, val = item.partition('=')
        result[key] = val if separator else ''
    return result


def command(service):
    return command_args(service.get('command', []))


def mounts(service, target):
    result = []
    for mount in service.get('volumes', []):
        if isinstance(mount, str):
            # Compose JSON normally uses objects; support short syntax for test doubles.
            parts = mount.split(':')
            if len(parts) >= 2 and parts[1] == target:
                result.append({'type': 'volume' if not parts[0].startswith(('.', '/')) else 'bind',
                               'source': parts[0], 'target': target})
        elif mount.get('target') == target:
            result.append(mount)
    return result


def base_invariants(model):
    services = model['services']
    require('app' in services and 'traefik' in services, 'Merged configuration is missing app or Traefik.')
    app = services['app']
    traefik = services['traefik']
    app_labels = labels(app)
    cmd = command(traefik)

    require(app_labels.get('traefik.http.routers.app.tls.certresolver') == 'letsencrypt' and
            '--certificatesresolvers.letsencrypt.acme.httpchallenge=true' in cmd and
            '--certificatesresolvers.letsencrypt.acme.httpchallenge.entrypoint=web' in cmd and
            '--certificatesresolvers.letsencrypt.acme.storage=/letsencrypt/acme.json' in cmd,
            'Assistant HTTP-01 resolver was not preserved.')
    for timeout in ('readTimeout', 'writeTimeout', 'idleTimeout'):
        require('--entrypoints.websecure.transport.respondingTimeouts.' + timeout + '=1800s' in cmd,
                'Traefik SSE timeouts were not preserved.')
    require(app_labels.get('traefik.http.routers.app.middlewares') == 'sse-timeout' and
            app_labels.get('traefik.http.middlewares.sse-timeout.headers.customRequestHeaders.Connection') == 'keep-alive' and
            app_labels.get('traefik.http.services.app.loadbalancer.responseForwarding.flushInterval') == '100ms',
            'Assistant SSE labels were not preserved.')

    require('policy-bot-network' in app.get('networks', {}), 'App is not on policy-bot-network.')
    app_data = mounts(app, '/app/data')
    require(len(app_data) == 1 and app_data[0].get('type') == 'bind' and
            _canonical(app_data[0].get('source', '')) == _canonical(Path('data/app')),
            'App data must remain the ./data/app bind mount.')
    cert_mounts = mounts(traefik, '/letsencrypt')
    require(len(cert_mounts) == 1 and cert_mounts[0].get('type') == 'volume' and
            cert_mounts[0].get('source') == 'letsencrypt',
            'Traefik must retain the letsencrypt certificate volume.')
    volumes = model.get('volumes', {})
    require(volumes.get('letsencrypt', {}).get('name') == 'policy-bot-letsencrypt',
            'Existing policy-bot-letsencrypt volume name was not preserved.')
    if 'postgres' in services:
        require(volumes.get('policybot-pgdata', {}).get('name') == 'policybot-pgdata',
                'Existing policybot-pgdata volume name was not preserved.')
        pg_mounts = mounts(services['postgres'], '/var/lib/postgresql/data')
        require(len(pg_mounts) == 1 and pg_mounts[0].get('type') == 'volume' and
                pg_mounts[0].get('source') == 'policybot-pgdata',
                'PostgreSQL must retain policybot-pgdata.')


def validate(model, enabled, managed):
    base_invariants(model)
    services = model['services']
    app = services['app']
    env = app.get('environment', {})
    require(env.get('SITE_HOSTING_ENABLED') == ('true' if enabled else 'false'),
            'App and release hosting flags disagree; check explicit environment overrides.')
    require(not env.get('CF_DNS_API_TOKEN'), 'App must not inherit the DNS token.')
    if not enabled:
        return
    base = origin(env.get('SITE_BASE_URL', ''), 'SITE_BASE_URL')
    assistant = origin(env.get('NEXTAUTH_URL', ''), 'NEXTAUTH_URL')
    require(len(env.get('SITE_SIGNING_SECRET') or '') >= 32, 'Missing or short SITE_SIGNING_SECRET.')
    if not managed:
        return  # An explicit external proxy owns hosted-site routing and TLS.

    require('postgres' in services, 'Managed hosting requires the PostgreSQL service.')
    app_labels = dict(labels(app))
    # Some Compose versions re-escape literal dollars when serializing config.
    # Adapt only this label, only here; router() also checks live Docker labels.
    key = 'traefik.http.routers.sites.rule'
    rule = app_labels.get(key, '')
    if rule.endswith('$$`)'):
        app_labels[key] = rule[:-4] + '$`)'
    require(app_labels.get('traefik.http.routers.app.rule') == 'Host(`' + assistant + '`)',
            'DOMAIN and NEXTAUTH_URL disagree.')
    router(app_labels, base, assistant)
    traefik = services['traefik']
    cmd = command(traefik)
    resolver(cmd)
    require(any(x.startswith('--certificatesresolvers.sites.acme.email=') and x.split('=', 1)[1].strip()
                for x in cmd), 'Missing ACME_EMAIL for the sites resolver.')
    token = traefik.get('environment', {}).get('CF_DNS_API_TOKEN')
    require(isinstance(token, str) and token.strip(), 'Missing Traefik DNS token.')
    for name, service in services.items():
        private = json.dumps(service, sort_keys=True)
        if name != 'traefik':
            require(token not in private, 'DNS token exposed outside Traefik.')
        else:
            require(token not in json.dumps({k: v for k, v in service.items() if k != 'environment'}),
                    'DNS token must only be in the Traefik environment.')


def main(target):
    require(target in ACTIONS, 'Unknown release target.')
    external_proxy = target in {'up-connector', 'down-connector', 'build-connector', 'logs-connector'}
    prefix, enabled, managed = select(target, settings('external' if external_proxy else 'traefik'))
    actions = ACTIONS[target]
    if target == 'stats-preview':
        return subprocess.run(['docker', 'stats', 'policy-bot-gotenberg']).returncode
    if target.endswith('-preview'):
        # --profile would override COMPOSE_PROFILES. Pass the same profiles to
        # validation and action, retaining all already enabled profile names.
        probe = {'services': {'profiles': {'image': 'unused', 'environment': {
            'COMPOSE_PROFILES': '${COMPOSE_PROFILES:-}'}}}}
        profiles = render(prefix + ['-f', '-'], 'Cannot resolve Compose profiles.',
                          json.dumps(probe).encode())['services']['profiles']['environment']['COMPOSE_PROFILES']
        names = [name.strip() for name in profiles.split(',') if name.strip()]
        if 'gotenberg' not in names:
            names.append('gotenberg')
        prefix = ['env', 'COMPOSE_PROFILES=' + ','.join(names)] + prefix
    connector_only = external_proxy and target != 'logs-connector'
    if not actions or (not connector_only and any(action.split()[0] in MUTATING for action in actions)):
        model = render(
            prefix,
            'Compose render failed. Check selected files, required settings and DNS token; no service action was taken.',
        )
        validate(model, enabled, managed)
        print('Merged release configuration validated; no secrets displayed.', flush=True)
    for action in actions:
        result = subprocess.run(prefix + action.split())
        if result.returncode:
            return result.returncode
    return 0


if __name__ == '__main__':
    try:
        sys.exit(main(sys.argv[1]))
    except CheckError as exc:
        sys.exit(str(exc))
    except (ValueError, IndexError, KeyError, TypeError, OSError):
        sys.exit('Cannot validate release. Check Compose v2, files and settings (details suppressed).')

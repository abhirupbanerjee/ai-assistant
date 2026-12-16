"""Owner-only, read-only running diagnostic. No secret/full-config logging."""
import http.client
import json
import os
import re
import socket
import ssl
import subprocess
import sys

from site_routing_checks import CheckError, hostname, require, resolver, router
from release_compose_helpers import command_args

APP = 'policy-bot-app'
TRAEFIK = 'policy-bot-traefik'
WORKER = 'policy-bot-browser-worker'


class Docker:
    """Read-only Docker adapter; subprocess output is always captured."""

    def inspect(self, name, field):
        result = subprocess.run(
            ['docker', 'inspect', '--format', '{{json .' + field + '}}', name],
            capture_output=True,
            timeout=10,
        )
        require(result.returncode == 0, 'Cannot inspect ' + name + '.')
        try:
            return json.loads(result.stdout)
        except (json.JSONDecodeError, UnicodeDecodeError):
            raise CheckError('Cannot read redacted Docker metadata for ' + name + '.')

    def worker_health(self):
        # No secret is placed on a command line. The health endpoint is deliberately
        # unauthenticated and returns only a boolean capability, never configuration.
        script = """fetch('http://127.0.0.1:8780/health',{signal:AbortSignal.timeout(5000)})
.then(async r=>{const j=await r.json();console.log(JSON.stringify({ok:r.ok&&j.ok===true,siteSmoke:j.capabilities?.siteSmoke===true}))})
.catch(()=>console.log(JSON.stringify({ok:false,siteSmoke:false})))"""
        result = subprocess.run(
            ['docker', 'exec', WORKER, 'node', '-e', script],
            capture_output=True,
            timeout=10,
        )
        require(result.returncode == 0, 'Worker health request failed.')
        try:
            value = json.loads(result.stdout)
        except (json.JSONDecodeError, UnicodeDecodeError):
            raise CheckError('Worker returned an unreadable health status.')
        return value


def environment(items):
    result = {}
    for item in items or []:
        key, separator, value = item.partition('=')
        if separator:
            result[key] = value
    return result


def host_allowed(host, raw):
    """Mirror the worker's nonsecret allowlist matching for this one hostname."""
    for entry in re.split(r'[,\s]+', raw.strip().lower()):
        if not entry:
            continue
        entry = re.sub(r'^https?://', '', entry).split('/')[0]
        if entry.startswith('*.'):
            base = entry[2:]
            if host == base or host.endswith('.' + base):
                return True
        elif host == entry:
            return True
    return False


def https_probe(host):
    """Strict CA/SNI/hostname validation; never follow redirects or log the URL."""
    try:
        context = ssl.create_default_context()
        require(context.check_hostname and context.verify_mode == ssl.CERT_REQUIRED,
                'TLS verification is unavailable.')
        connection = http.client.HTTPSConnection(host, 443, timeout=10, context=context)
        connection.request('HEAD', '/', headers={'Host': host, 'User-Agent': 'site-release-diagnostic/1'})
        response = connection.getresponse()
        status = response.status
        response.read(1024)
        connection.close()
        return status, None
    except (ssl.SSLCertVerificationError, ssl.SSLError):
        return None, 'invalid_or_untrusted'
    except (socket.gaierror, ConnectionError, TimeoutError, OSError, http.client.HTTPException):
        return None, 'unavailable'


def router_status(app_labels, app_env, preview):
    base = app_env.get('SITE_BASE_URL', '')
    try:
        from urllib.parse import urlsplit
        url = urlsplit(base)
        base_host = url.hostname or ''
        assistant_url = urlsplit(app_env.get('NEXTAUTH_URL', ''))
        assistant = assistant_url.hostname or ''
        require(url.scheme == 'https' and hostname(base_host) and url.path in ('', '/') and not url.query,
                'Invalid running SITE_BASE_URL.')
        require(preview.endswith('.' + base_host) and preview[:-len(base_host) - 1].startswith('preview--') and
                preview[:-len(base_host) - 1].count('.') == 0,
                'PREVIEW_HOST is not a direct preview child of the running site base.')
        router(app_labels, base_host, assistant)
        return base_host, 'valid', None
    except CheckError as exc:
        return None, 'missing_or_invalid', str(exc)


def resolver_status(args):
    try:
        resolver(command_args(args))
        return 'present'
    except CheckError:
        return 'missing_or_invalid'


def worker_status(docker, app_env, preview):
    try:
        state = docker.inspect(WORKER, 'State')
        if not state.get('Running'):
            return 'unavailable'
        worker_env = environment(docker.inspect(WORKER, 'Config.Env'))
        if app_env.get('BROWSER_WORKER_URL') != 'http://browser-worker:8780':
            return 'configuration_mismatch'
        app_secret = app_env.get('BROWSER_WORKER_SHARED_SECRET', '')
        if len(app_secret) < 16 or app_secret != worker_env.get('BROWSER_WORKER_SHARED_SECRET'):
            return 'shared_secret_mismatch'
        base = worker_env.get('SITE_BASE_URL') if worker_env.get('SITE_HOSTING_ENABLED') == 'true' else None
        if base:
            label, _, domain = preview.partition('.')
            if (base.rstrip('/').lower() != 'https://' + domain or '--' in label[9:] or
                    not re.fullmatch(r'preview--[a-z][a-z0-9-]{1,38}[a-z0-9]', label)):
                return 'preview_host_not_allowed'
        elif not host_allowed(preview, worker_env.get('BROWSER_ALLOWLIST', '')):
            return 'preview_host_not_allowed'
        health = docker.worker_health()
        if not health.get('ok'):
            return 'unavailable'
        if not health.get('siteSmoke'):
            return 'rebuild_required_for_site_smoke_protocol'
        return 'ready_not_smoke_passed'
    except (CheckError, OSError, subprocess.SubprocessError):
        return 'unavailable'


def diagnose(preview, docker, probe=https_probe):
    """Return redacted lines and readiness for an owner-initiated smoke test."""
    require(hostname(preview) and preview.startswith('preview--') and preview.count('.') >= 2,
            'PREVIEW_HOST must be a hostname such as preview--name.example.test (no URL).')
    lines = []
    ready = False
    try:
        app_labels = docker.inspect(APP, 'Config.Labels') or {}
        app_env = environment(docker.inspect(APP, 'Config.Env'))
        traefik_state = docker.inspect(TRAEFIK, 'State')
        traefik_args = docker.inspect(TRAEFIK, 'Config.Cmd') or []
    except (CheckError, OSError, subprocess.SubprocessError):
        return ['configuration=missing', 'router=unknown', 'resolver=unknown',
                'worker=unknown', 'tls=not_checked', 'overall=not_ready'], False

    missing = app_env.get('SITE_HOSTING_ENABLED') != 'true' or not app_env.get('SITE_BASE_URL')
    lines.append('configuration=missing' if missing else 'configuration=present')
    _, route, route_error = router_status(app_labels, app_env, preview)
    lines.append('router=' + route)
    if route_error and not missing:
        # Fixed categories only; the detailed rule checker message has no values.
        lines.append('router_detail=check_labels_base_domain_and_assistant_host')
    resolved = resolver_status(traefik_args) if traefik_state.get('Running') else 'traefik_unavailable'
    lines.append('resolver=' + resolved)

    if route_error == 'PREVIEW_HOST is not a direct preview child of the running site base.':
        status, tls_error = None, 'hostname_outside_site_base'
    else:
        status, tls_error = probe(preview)
    if tls_error:
        lines.extend(['tls=' + tls_error, 'http=not_checked'])
    else:
        lines.append('tls=verified_sni_and_hostname')
        if status in (404,):
            lines.append('http=no_matching_router')
        elif status in (502, 503, 504):
            lines.append('http=app_or_upstream_unavailable')
        else:
            # In particular, 401/403 is expected for an unsigned private preview.
            lines.append('http=response_' + str(status))

    worker = worker_status(docker, app_env, preview)
    lines.append('worker=' + worker)
    ready = (not missing and route == 'valid' and resolved == 'present' and not tls_error and
             status in (401, 403) and worker == 'ready_not_smoke_passed')
    lines.append('overall=ready_for_owner_smoke' if ready else 'overall=not_ready')
    lines.append('smoke=not_run_by_this_diagnostic')
    return lines, ready


def main():
    preview = os.environ.get('PREVIEW_HOST', '').strip().lower()
    try:
        lines, ready = diagnose(preview, Docker())
    except CheckError as exc:
        sys.exit(str(exc))
    for line in lines:
        print(line)
    return 0 if ready else 1


if __name__ == '__main__':
    try:
        sys.exit(main())
    except (OSError, subprocess.SubprocessError):
        sys.exit('Diagnostic could not inspect local Docker state; no details displayed.')

"""Checks shared by the release renderer and read-only running diagnostic."""
import re


class CheckError(Exception):
    """Only fixed, nonsecret messages are safe to display."""


def require(condition, message):
    if not condition:
        raise CheckError(message)


def hostname(value):
    return len(value) <= 253 and all(re.fullmatch(r'[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?', x)
                                     for x in value.split('.'))


def router(labels, base, assistant=None):
    require(hostname(base), 'Invalid website base hostname.')
    prefix = 'traefik.http.routers.sites.'
    for key, value in {'entrypoints': 'websecure', 'service': 'app', 'tls.certresolver': 'sites',
                       'tls.domains[0].main': base, 'tls.domains[0].sans': '*.' + base}.items():
        require(labels.get(prefix + key) == value, 'Missing or inconsistent sites router: ' + key)
    rule = labels.get(prefix + 'rule', '')
    # Require a single anchored DNS label and a literal suffix, not merely a regex
    # that happens to accept two examples. Allow either spelling of literal dots.
    normalized = rule.replace(r'\.', '[.]')
    require(normalized == 'HostRegexp(`^[a-z0-9-]+[.]' + base.replace('.', '[.]') + '$`)',
            'Missing or unsafe sites rule; check SITE_BASE_DOMAIN_REGEX and SITE_BASE_URL.')
    pattern = rule[len('HostRegexp(`'):-2]
    for host, expected in [('preview--pocket-notes.' + base, True), ('pocket-notes.' + base, True),
                           (base, False), ('a.b.' + base, False), (base + '.invalid', False)]:
        require(bool(re.fullmatch(pattern, host)) == expected, 'Sites rule hostname mismatch.')
    if assistant:
        require(not re.fullmatch(pattern, assistant), 'Sites rule overlaps assistant hostname.')


def resolver(command):
    for flag in ('dnschallenge=true', 'dnschallenge.provider=cloudflare', 'storage=/letsencrypt/sites-acme.json'):
        require('--certificatesresolvers.sites.acme.' + flag in command,
                'Missing or invalid sites DNS-01 provider/store.')

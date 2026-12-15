"""Standalone HTTPS service for a dedicated Linux sandbox host."""
import hashlib
import hmac
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
import os
import re
import secrets
import ssl
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from sandbox import LANGUAGES, LIMIT, run_check

# A new process invalidates all previously signed requests. Serial execution
# bounds capacity and makes nonce consumption atomic.
BOOT = secrets.token_hex(24)
used = {}


def process(secret, signature, body):
    if not hmac.compare_digest(hmac.new(secret, body, hashlib.sha256).hexdigest(), signature):
        raise ValueError()
    payload = json.loads(body)
    operation = payload.pop('operation', 'syntax')
    if operation != 'syntax' and (operation not in ('build', 'test') or payload.get('language') != 'py'
                                  or os.environ.get('DEV_PYTHON_JOBS') != '1'):
        raise ValueError()
    if set(payload) != {'boot', 'id', 'until', 'language', 'source'} or payload['boot'] != BOOT:
        raise ValueError()
    job, until = payload['id'], payload['until']
    now = time.time()
    if not re.fullmatch('[a-f0-9-]{36}', job) or type(until) is not int or not now < until <= now + 30:
        raise ValueError()
    for key in list(used):
        if used[key] <= now:
            del used[key]
    if job in used or len(used) >= 512 or payload['language'] not in LANGUAGES:
        raise ValueError()
    source = payload['source'].encode('utf-8')
    if len(source) > LIMIT:
        raise ValueError()
    used[job] = until
    return {'id': job, 'status': run_check(payload['language'], source, operation)}


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def reply(self, status, data):
        raw = json.dumps(data).encode()
        self.send_response(status)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Content-Length', str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self):
        challenge = self.headers.get('X-Dev-Challenge', '')
        if self.path != '/v1/boot' or not re.fullmatch('[a-f0-9]{64}', challenge):
            return self.reply(404, {})
        proof = hmac.new(self.server.secret, ('dev-boot/' + challenge + '/' + BOOT).encode(),
                         hashlib.sha256).hexdigest()
        self.reply(200, {'boot': BOOT, 'proof': proof, 'pythonJobs': os.environ.get('DEV_PYTHON_JOBS') == '1'})

    def do_POST(self):
        try:
            size = int(self.headers.get('Content-Length', '0'))
            if self.path != '/v1/check' or 'Transfer-Encoding' in self.headers or not 0 < size <= LIMIT * 6 + 512:
                raise ValueError()
            result = process(self.server.secret, self.headers.get('X-Dev-Signature', ''), self.rfile.read(size))
        except (ValueError, TypeError, AttributeError, KeyError, RecursionError):
            return self.reply(403, {})
        self.reply(200, result)


class Runner(HTTPServer):
    def get_request(self):
        connection, addr = super().get_request()
        connection.settimeout(6)
        try:
            return self.tls.wrap_socket(connection, server_side=True), addr
        except OSError:
            connection.close()
            raise


if __name__ == '__main__':
    if os.geteuid() == 0:
        raise SystemExit('Run as a dedicated non-root user')
    key = os.environ.pop('DEV_SANDBOX_SECRET').encode()
    if len(key) < 32:
        raise SystemExit('Set a strong independent signing secret')
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.load_cert_chain(os.environ['DEV_TLS_CERT'], os.environ['DEV_TLS_KEY'])
    server = Runner((os.getenv('DEV_BIND', '127.0.0.1'), int(os.getenv('DEV_PORT', '9443'))), Handler)
    server.tls = tls
    server.secret = key
    server.serve_forever()

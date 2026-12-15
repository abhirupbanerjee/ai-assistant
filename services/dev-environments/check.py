"""Single-use Linux syntax checker. Load trusted grammars before sealing the child."""
import ast
import ctypes
import errno
import json
import os
import resource
import sys

MAX_BYTES = 128 * 1024


def isolate():
    # No project mounts or scratch space. Allow memory management and the
    # existing stdio pipes only. A missing filter or resource limit is fatal.
    lib = ctypes.CDLL('libseccomp.so.2')
    for key, value in (
        (resource.RLIMIT_CORE, 0), (resource.RLIMIT_FSIZE, 0),
        (resource.RLIMIT_CPU, 2), (resource.RLIMIT_AS, 128 << 20),
        (resource.RLIMIT_NOFILE, 3),
    ):
        resource.setrlimit(key, (value, value))
    lib.seccomp_init.restype = ctypes.c_void_p
    lib.seccomp_rule_add.argtypes = [ctypes.c_void_p, ctypes.c_uint32, ctypes.c_int, ctypes.c_uint]
    lib.seccomp_load.argtypes = [ctypes.c_void_p]
    lib.seccomp_release.argtypes = [ctypes.c_void_p]
    lib.seccomp_syscall_resolve_name.argtypes = [ctypes.c_char_p]
    ctx = lib.seccomp_init(0x00050000 | errno.EPERM)  # SCMP_ACT_ERRNO
    if not ctx:
        raise RuntimeError('Isolation unavailable')
    try:
        for name in (b'read write close exit exit_group brk mmap munmap mremap mprotect '
                     b'madvise futex clock_gettime rt_sigaction rt_sigprocmask rt_sigreturn '
                     b'sigaltstack gettid getpid').split():
            number = lib.seccomp_syscall_resolve_name(name)
            if number < 0 or lib.seccomp_rule_add(ctx, 0x7fff0000, number, 0):
                raise RuntimeError('Cannot install filter')
        if lib.seccomp_load(ctx):
            raise RuntimeError('Cannot activate filter')
    finally:
        lib.seccomp_release(ctx)


def grammar(lang):
    if lang in ('json', 'py'):
        return None
    from tree_sitter import Language, Parser
    import tree_sitter_typescript as ts
    import tree_sitter_html as html
    import tree_sitter_css as css
    import tree_sitter_javascript as js
    build = {'js': js.language, 'ts': ts.language_typescript, 'tsx': ts.language_tsx,
             'html': html.language, 'css': css.language}[lang]
    return Parser(Language(build()))


def reject_constant(_):
    raise ValueError('Non-JSON value')


def python_job(text, operation):
    # Load the standard test harness before sealing. Only the supplied module
    # is available, without project files, shell access or dependency loading.
    import unittest
    code = compile(text, '<input>', 'exec', dont_inherit=True)
    if operation == 'build':
        return 'passed'
    import types
    module = types.ModuleType('dev_tests')
    try:
        exec(code, module.__dict__)
        tests = unittest.defaultTestLoader.loadTestsFromModule(module)
        result = unittest.TestResult()
        tests.run(result)
    except (Exception, SystemExit):
        return 'issues'
    return 'passed' if result.wasSuccessful() and result.testsRun > len(result.skipped) else 'issues'


def check(lang, operation='syntax'):
    if operation != 'syntax':
        if lang != 'py' or operation not in ('build', 'test'):
            return 'unavailable'
        import unittest  # preload before the filter disallows file opens
        import types
    parser = grammar(lang)
    isolate()
    data = sys.stdin.buffer.read(MAX_BYTES + 1)
    if len(data) > MAX_BYTES or b'\0' in data:
        return 'unavailable'
    try:
        text = data.decode('utf-8')
        if operation != 'syntax':
            return python_job(text, operation)
        if lang == 'json':
            json.loads(text, parse_constant=reject_constant)
        elif lang == 'py':
            ast.parse(text, filename='<input>')
        elif parser.parse(data).root_node.has_error:
            return 'issues'
        return 'passed'
    except (ValueError, SyntaxError):
        return 'issues'


if __name__ == '__main__':
    result = check(sys.argv[1], sys.argv[2] if len(sys.argv) > 2 else 'syntax')
    os._exit({'passed': 20, 'issues': 21}.get(result, 22))


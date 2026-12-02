#!/usr/bin/env python3
"""Run one shell command that can open files only under an allowlist (Linux Landlock, needs no privileges; inherited by
its children). FENCE_DIR: the folder to work in. FENCE_RW: more writable paths, FENCE_RO: more readable ones (":" between).
Usage: fence.py '<command>'. It limits files only: the network stays as it is."""
import ctypes, os, sys

HOME = os.environ['HOME']
paths = lambda name: [p for p in os.environ.get(name, '').split(':') if p]
READABLE = ['/usr', '/bin', '/sbin', '/lib', '/lib64', '/etc', '/proc', '/sys', '/run', '/opt', '/var/lib'] + [
    f'{HOME}/{p}' for p in ('.nvm', '.local/bin', '.local/share/pnpm', '.local/share/claude', '.cache', '.npm', '.npmrc',
                            '.gitconfig', '.config/git', '.agents/skills', '.claude/skills')] + paths('FENCE_RO')
WRITABLE = ['/dev', os.environ['FENCE_DIR']] + paths('FENCE_RW')

EXECUTE, WRITE_FILE, READ_FILE, READ_DIR, TRUNCATE = 1 << 0, 1 << 1, 1 << 2, 1 << 3, 1 << 14
libc = ctypes.CDLL(None, use_errno=True)
abi = libc.syscall(444, None, 0, 1)
if abi < 1: sys.exit('fence: Landlock is not available')
ALL = (1 << (13 + (abi >= 2) + (abi >= 3))) - 1
FILE_ACCESS = EXECUTE | WRITE_FILE | READ_FILE | (TRUNCATE if abi >= 3 else 0)


class Attributes(ctypes.Structure):
    _fields_ = [('access', ctypes.c_uint64)]


class PathRule(ctypes.Structure):
    _pack_ = 1
    _fields_ = [('access', ctypes.c_uint64), ('fd', ctypes.c_int32)]


ruleset = libc.syscall(444, ctypes.byref(Attributes(ALL)), 8, 0)
if ruleset < 0: sys.exit('fence: no ruleset')


def allow(path, access):
    try: fd = os.open(path, os.O_PATH | os.O_CLOEXEC)
    except OSError: return
    if not os.path.isdir(path): access &= FILE_ACCESS
    if libc.syscall(445, ruleset, 1, ctypes.byref(PathRule(access, fd)), 0): sys.exit(f'fence: cannot allow {path}')
    os.close(fd)


for path in READABLE: allow(path, EXECUTE | READ_FILE | READ_DIR)
for path in WRITABLE: allow(path, ALL)
libc.prctl(38, 1, 0, 0, 0)
if libc.syscall(446, ruleset, 0): sys.exit('fence: cannot restrict')
os.execvp('bash', ['bash', '-c', ' '.join(sys.argv[1:])])

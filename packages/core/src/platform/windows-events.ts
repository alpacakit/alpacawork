import { check, kernel32, native, windowsError, type Handle } from './windows-native.js';
import { withUserSecurity } from './windows-security.js';

let api: ReturnType<typeof load> | undefined;
function load() {
  const dll = native('kernel32.dll');
  return {
    boundary: dll.func('intptr_t CreateBoundaryDescriptorW(str16, uint32_t)'),
    addSid: dll.func('int AddSIDToBoundaryDescriptor(void *, uintptr_t)'),
    deleteBoundary: dll.func('void DeleteBoundaryDescriptor(intptr_t)'),
    createNamespace: dll.func('intptr_t CreatePrivateNamespaceW(void *, intptr_t, str16)'),
    openNamespace: dll.func('intptr_t OpenPrivateNamespaceW(intptr_t, str16)'),
    closeNamespace: dll.func('int ClosePrivateNamespace(intptr_t, uint32_t)'),
    create: dll.func('intptr_t CreateEventW(void *, int, int, str16)'),
    open: dll.func('intptr_t OpenEventW(uint32_t, int, str16)'),
    set: dll.func('int SetEvent(intptr_t)'),
  };
}

/** The listener owns its namespace. Another Windows account cannot reserve its stop events. */
function namespace(name: string, create: boolean): Handle | null {
  if (!/^[a-z0-9-]{1,120}$/.test(name)) throw new Error('Invalid Windows stop identity');
  const win = api ??= load();
  return withUserSecurity((sid, security) => {
    const address = Buffer.alloc(8);
    address.writeBigUInt64LE(BigInt(check(win.boundary(name, 0), 'CreateBoundaryDescriptorW')));
    try {
      check(win.addSid(address, sid), 'AddSIDToBoundaryDescriptor');
      const descriptor = address.readBigUInt64LE();
      const handle = create ? win.createNamespace(security, descriptor, name) : win.openNamespace(descriptor, name);
      if (handle) return handle;
      const code = kernel32().error();
      if (!create && (code === 2 || code === 3 || code === 1168)) return null;
      throw windowsError(create ? 'CreatePrivateNamespaceW' : 'OpenPrivateNamespaceW', code);
    } finally { win.deleteBoundary(address.readBigUInt64LE()); }
  });
}
function signaled(event: Handle): boolean {
  const state = kernel32().wait(event, 0);
  if (state === 0 || state === 258) return state === 0;
  throw windowsError('WaitForSingleObject');
}

export function listenForStop(name: string, stop: () => void) {
  const win = api ??= load(), owned = namespace(name, true)!;
  const begin = (kind: string) => check(win.create(null, 1, 0, name + '\\' + kind), 'CreateEventW');
  const [stopHandle, drained] = (() => {
    try {
      const request = begin('stop');
      try { return [request, begin('drained')] as const; }
      catch (error) { kernel32().close(request); throw error; }
    } catch (error) {
      win.closeNamespace(owned, 1);
      throw error;
    }
  })();
  const requested = () => signaled(stopHandle);
  function acknowledge() {
    if (requested()) check(win.set(drained), 'SetEvent');
  }
  const timer = setInterval(() => {
    if (!requested()) return;
    clearInterval(timer);
    stop();
  }, 30).unref();
  return {
    requested, acknowledge,
    close(finished = false) {
      clearInterval(timer);
      try { if (finished) acknowledge(); }
      finally {
        kernel32().close(drained);
        kernel32().close(stopHandle);
        win.closeNamespace(owned, 1);
      }
    },
  };
}

export function requestWindowsStop(name: string) {
  const win = api ??= load(), opened = namespace(name, false);
  if (!opened) return null;
  const open = (kind: string, access: number) => {
    const handle = win.open(access, 0, name + '\\' + kind);
    if (handle) return handle;
    const code = kernel32().error();
    if (code === 2 || code === 3) return null;
    throw windowsError('OpenEventW', code);
  };
  let request: Handle | null = null, drained: Handle | null = null;
  let retain = false;
  try {
    request = open('stop', 2);
    if (!request) return null;
    drained = open('drained', 0x100000);
    if (!drained) return null;
    check(win.set(request), 'SetEvent');
    retain = true;
    const acknowledgment = drained;
    return {
      drained: () => signaled(acknowledgment),
      listening() {
        const handle = open('stop', 0x100000);
        if (!handle) return false;
        kernel32().close(handle);
        return true;
      },
      close() {
        kernel32().close(acknowledgment);
        win.closeNamespace(opened, 0);
      },
    };
  } finally {
    if (request) kernel32().close(request);
    if (!retain) {
      if (drained) kernel32().close(drained);
      win.closeNamespace(opened, 0);
    }
  }
}

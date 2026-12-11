import { koffi } from './windows-native.js';

// These functions are also embedded in the Node bootstrap which owns a Run's Job.
export function stopEventApi(ffi: typeof import('koffi')) {
  const dll = ffi.load('kernel32.dll');
  const create = dll.func('intptr_t CreateEventW(void *, int, int, str16)');
  const open = dll.func('intptr_t OpenEventW(uint32_t, int, str16)');
  const wait = dll.func('uint32_t WaitForSingleObject(intptr_t, uint32_t)');
  const close = dll.func('int CloseHandle(intptr_t)');
  const set = dll.func('int SetEvent(intptr_t)');
  const error = dll.func('uint32_t GetLastError()');
  return { create, open, wait, close, set, error };
}
export function listenForStop(api: ReturnType<typeof stopEventApi>, name: string, stop: () => void) {
  const begin = (kind: string) => {
    const handle = api.create(null, 1, 0, name + '-' + kind);
    if (!handle) throw new Error(`CreateEventW: Windows error ${api.error()}`);
    if (api.error() === 183) {
      api.close(handle);
      throw new Error('A stop listener already owns this identity');
    }
    return handle;
  };
  const request = begin('stop');
  let drained: ReturnType<typeof begin>;
  try { drained = begin('drained'); }
  catch (error) { api.close(request); throw error; }
  function requested() {
    const state = api.wait(request, 0);
    if (state === 0 || state === 258) return state === 0;
    throw new Error(`WaitForSingleObject: Windows error ${api.error()}`);
  }
  function acknowledge() {
    if (requested() && !api.set(drained)) throw new Error(`SetEvent: Windows error ${api.error()}`);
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
      finally { api.close(drained); api.close(request); }
    },
  };
}

export function requestWindowsStop(name: string) {
  const api = stopEventApi(koffi());
  const open = (kind: string, access: number) => {
    const handle = api.open(access, 0, name + '-' + kind);
    if (handle) return handle;
    const code = api.error();
    if (code === 2) return null;
    throw new Error(`OpenEventW: Windows error ${code}`);
  };
  const request = open('stop', 2);
  if (!request) return null;
  let drained;
  try {
    drained = open('drained', 0x100000);
    if (!drained) return null;
    if (!api.set(request)) {
      api.close(drained);
      throw new Error(`SetEvent: Windows error ${api.error()}`);
    }
    const acknowledgment = drained;
    return {
      drained() {
        const state = api.wait(acknowledgment, 0);
        if (state === 0 || state === 258) return state === 0;
        throw new Error(`WaitForSingleObject: Windows error ${api.error()}`);
      },
      listening() {
        // Holding only the acknowledgement lets the listener's stop event disappear when it closes.
        const handle = open('stop', 0x100000);
        if (!handle) return false;
        api.close(handle);
        return true;
      },
      close: () => api.close(acknowledgment),
    };
  } finally { api.close(request); }
}

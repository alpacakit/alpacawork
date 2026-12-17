import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const koffi = require('koffi');
const user = koffi.load('user32.dll'), kernel = koffi.load('kernel32.dll');
const callback = koffi.proto('int EnumWindowCallback(intptr_t, intptr_t)');
const enumerate = user.func('int EnumWindows(EnumWindowCallback *, intptr_t)');
const visible = user.func('int IsWindowVisible(intptr_t)');
const className = user.func('int GetClassNameW(intptr_t, void *, int)');
const station = user.func('intptr_t GetProcessWindowStation()')();
const info = user.func('int GetUserObjectInformationW(intptr_t, int, void *, uint32_t, _Out_ uint32_t *)');
const sessionId = [0];
if (!kernel.func('int ProcessIdToSessionId(uint32_t, _Out_ uint32_t *)')(process.pid, sessionId)) throw Error('Cannot identify the test session');
const name = Buffer.alloc(128);
if (!info(station, 2, name, name.length, [0])) throw Error('Cannot identify the window station');
const stationName = name.toString('utf16le').split('\0')[0];
function windows() {
  const found = [];
  if (!enumerate(handle => {
    if (visible(handle)) {
      const length = className(handle, name, name.length / 2);
      const type = name.toString('utf16le', 0, length * 2);
      if (/ConsoleWindowClass|CASCADIA_HOSTING_WINDOW_CLASS/i.test(type)) found.push(String(handle));
    }
    return 1;
  }, 0)) throw Error('Cannot enumerate desktop windows');
  return found;
}

const baseline = new Set(windows()), newWindows = new Set();
let samples = 0;
const timer = setInterval(() => {
  for (const handle of windows()) if (!baseline.has(handle)) newWindows.add(handle);
  samples++;
}, 10);
process.send({ stationName, session: sessionId[0], baseline: baseline.size });
process.on('message', () => {
  clearInterval(timer);
  process.send({ samples, visible: newWindows.size });
  process.disconnect();
});

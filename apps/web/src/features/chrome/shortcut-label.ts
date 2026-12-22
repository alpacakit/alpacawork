/** ⌘ on a Mac, Ctrl elsewhere: the shortcut the interface names. */
export const commandKey = () => /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl+";

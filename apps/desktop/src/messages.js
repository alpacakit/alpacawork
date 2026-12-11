const en = {
  welcome: 'Welcome to alpacawork',
  chooseHint: 'Choose how you want to get started',
  local: 'Use on this PC',
  localHint: 'Install alpacawork and get started (a few minutes)',
  remote: 'Use alpacawork on another PC',
  remoteChoiceHint: 'Connect to alpacawork using its address',
  installing: 'Getting things ready',
  installingHint: 'This takes a few minutes. Please wait.',
  download: 'Downloading',
  install: 'Installing alpacawork',
  setup: 'Setting up alpacawork',
  cancel: 'Cancel',
  failed: 'Setup couldn’t finish',
  network: 'Check your internet connection and try again.',
  disk: 'Free up some space on this PC and try again.',
  other: 'Try again or open the log for details.',
  unsupported: 'This PC can’t run alpacawork',
  unsupportedHint: 'This PC can’t run alpacawork with its current setup. You can use alpacawork on another PC.',
  log: 'View log',
  logFailed: 'The log couldn’t be opened.',
  back: 'Back',
  retry: 'Try again',
  remoteHint: 'On the other PC, find the address in alpacawork under Settings → Apps & mobile.',
  address: 'Address',
  connect: 'Connect',
  invalid: 'Enter the alpacawork address.',
  unreachable: 'Couldn’t connect. Check the address and make sure the other PC is running.',
  notAlpacawork: 'This address doesn’t lead to alpacawork. Check the address and try again.',
  starting: 'Starting alpacawork',
  startingHint: 'It will open automatically when it’s ready.',
  changeAddress: 'Change connection',
  settingsFailed: 'Couldn’t open connection settings. Try again.',
};

const ja = {
  welcome: 'alpacawork へようこそ',
  chooseHint: '使い方を選んでください',
  local: 'この PC で使う',
  localHint: 'alpacawork を入れて使い始めます（数分）',
  remote: '別の PC の alpacawork を使う',
  remoteChoiceHint: '動いている alpacawork にアドレスでつなぎます',
  installing: '準備しています',
  installingHint: '数分かかります。そのままお待ちください。',
  download: 'ダウンロードしています',
  install: 'alpacawork を入れています',
  setup: 'alpacawork を設定しています',
  cancel: 'やめる',
  failed: '準備できませんでした',
  network: 'インターネットにつながっているか確かめて、もう一度お試しください。',
  disk: 'この PC の空き容量を増やして、もう一度お試しください。',
  other: 'もう一度お試しください。詳しくは記録で確認できます。',
  unsupported: 'この PC では使えません',
  unsupportedHint: 'この PC の設定では、alpacawork を動かせません。別の PC で動かしている alpacawork なら使えます。',
  log: '記録を見る',
  logFailed: '記録を開けませんでした。',
  back: '戻る',
  retry: 'もう一度',
  remoteHint: 'アドレスは、その PC の alpacawork の「設定 → アプリ・スマホ」にあります。',
  address: 'アドレス',
  connect: 'つなぐ',
  invalid: 'alpacawork のアドレスを入力してください。',
  unreachable: 'つながりませんでした。アドレスと、その PC が動いているかを確かめてください。',
  notAlpacawork: 'このアドレスは alpacawork につながりません。アドレスを確かめてください。',
  starting: 'alpacawork を起動しています',
  startingHint: '準備ができたら自動で開きます。',
  changeAddress: 'つなぐ先を変える',
  settingsFailed: '接続先の設定を開けませんでした。もう一度押してください。',
};

const messages = { en, ja, es: en, pt: en, zh: en };
const locales = { en: 'en', ja: 'ja', es: 'es', pt: 'pt-BR', zh: 'zh-CN' };

/** Apply the opener's language and theme, falling back to the system settings. */
export function pageSettings(params) {
  const requested = (params.get('lang') || navigator.language).split('-')[0].toLowerCase();
  const language = Object.prototype.hasOwnProperty.call(messages, requested) ? requested : 'en';
  document.documentElement.lang = language === 'ja' ? 'ja' : 'en';
  const theme = params.get('theme');
  if (theme === 'light' || theme === 'dark') document.documentElement.dataset.theme = theme;
  const text = messages[language];
  for (const node of document.querySelectorAll('[data-text]')) node.textContent = text[node.dataset.text];
  return { text, locale: locales[language], theme };
}

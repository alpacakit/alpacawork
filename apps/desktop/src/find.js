const shell = window.alpacaworkFindBar;
const form = document.getElementById('find');
const query = document.getElementById('query');
const count = document.getElementById('count');
const buttons = {
  previous: document.getElementById('previous'),
  next: document.getElementById('next'),
  close: document.getElementById('close'),
};

function name(element, label) {
  element.setAttribute('aria-label', label);
  element.title = label;
}

shell.onShow(({ language, find, previous, next, close }) => {
  document.documentElement.lang = language;
  query.setAttribute('aria-label', find);
  query.placeholder = find;
  name(buttons.previous, previous);
  name(buttons.next, next);
  name(buttons.close, close);
  query.focus();
  query.select();
  shell.search(query.value);
});
shell.onResult(result => {
  count.textContent = result ? `${result.current}/${result.total}` : '';
  buttons.previous.disabled = buttons.next.disabled = !result?.total;
});

query.addEventListener('input', () => shell.search(query.value));
// Pressing a button leaves the keyboard in the field, so typing can go on.
form.addEventListener('mousedown', event => { if (event.target !== query) event.preventDefault(); });
form.addEventListener('submit', event => event.preventDefault());
window.addEventListener('keydown', event => {
  // Enter and Escape also settle or cancel an input method's conversion.
  if (event.isComposing) return;
  if (event.key === 'Escape') shell.close();
  else if (event.key === 'Enter' && event.target === query) shell.step(!event.shiftKey);
});
buttons.previous.addEventListener('click', () => shell.step(false));
buttons.next.addEventListener('click', () => shell.step(true));
buttons.close.addEventListener('click', shell.close);
shell.ready();

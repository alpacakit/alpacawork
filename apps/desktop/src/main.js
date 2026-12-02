// The start page asks the app to open the typed address; the app decides which addresses are allowed.
const { invoke } = window.__TAURI__.core;

const form = document.getElementById('open-form');
const address = document.getElementById('address');
const error = document.getElementById('error');

// Set by the app when the address it was started with cannot be opened.
error.textContent = new URLSearchParams(location.search).get('error') ?? '';

form.addEventListener('submit', async event => {
  event.preventDefault();
  error.textContent = '';
  try {
    await invoke('open_url', { url: address.value });
  } catch (message) {
    error.textContent = String(message);
  }
});

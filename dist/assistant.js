import { auth, showAccount } from './customer-account.js';
import { onAuthStateChanged } from './vendor/firebase/firebase-auth.js';

const dialog = document.querySelector('#assistant-modal');
const signIn = dialog.querySelector('#assistant-sign-in');
const messages = dialog.querySelector('#assistant-messages');
const form = dialog.querySelector('#assistant-form');
const questionInput = dialog.querySelector('#assistant-question');
const send = form.querySelector('button');
const status = dialog.querySelector('#assistant-status');

const errors = {
  sign_in_required: 'Please sign in again with your shop account.',
  assistant_not_configured: 'The assistant is being set up. You can still use the catalogue or contact Valeria.',
  assistant_model_unavailable: 'The assistant is temporarily unavailable. Please try again later.',
  assistant_busy: 'The assistant is busy. Please wait a moment and try again.',
  invalid_question: 'Enter a question of up to 1,000 characters.',
  conversation_unavailable: 'This chat has expired. Send your question again to start a new chat.'
};
const unavailable = 'The assistant couldn’t reply. Please try again or use the Contact section.';

let customer;
let conversationId;
let pending;

function clearChat() {
  conversationId = undefined;
  messages.replaceChildren();
  messages.hidden = true;
}

function addMessage(label, text, sender) {
  const row = document.createElement('li');
  row.className = 'assistant-message ' + sender;
  const name = document.createElement('strong');
  name.textContent = label;
  const content = document.createElement('p');
  content.dir = 'auto';
  content.textContent = text;
  row.append(name, content);
  messages.append(row);
  messages.hidden = false;
  messages.scrollTop = messages.scrollHeight;
}

function openAssistant() {
  if (!dialog.open) dialog.showModal();
  if (!form.hidden) questionInput.focus();
}

document.querySelector('#open-assistant').addEventListener('click', openAssistant);
bindClose(dialog);
signIn.addEventListener('click', () => {
  dialog.close();
  showAccount('login', openAssistant);
});

onAuthStateChanged(auth, user => {
  const accountChanged = customer?.uid !== user?.uid;
  if (accountChanged) {
    pending?.abort();
    pending = undefined;
    send.disabled = false;
    clearChat();
    questionInput.value = '';
    status.textContent = '';
  }
  customer = user;
  signIn.hidden = Boolean(user);
  form.hidden = !user;
  if (accountChanged && user && dialog.open) questionInput.focus();
});

form.addEventListener('submit', async event => {
  event.preventDefault();
  const question = questionInput.value.trim();
  const signedInCustomer = auth.currentUser;
  if (!question || !signedInCustomer || signedInCustomer.uid !== customer?.uid || pending) return;

  const controller = new AbortController();
  pending = controller;
  send.disabled = true;
  status.textContent = 'Finding an answer…';
  const deadline = setTimeout(() => {
    if (pending !== controller) return;
    controller.abort();
    pending = undefined;
    send.disabled = false;
    status.textContent = unavailable;
  }, 45_000);

  try {
    const token = await signedInCustomer.getIdToken();
    if (controller.signal.aborted || auth.currentUser?.uid !== signedInCustomer.uid) return;
    const response = await fetch('/api/assistant', {
      method: 'POST',
      signal: controller.signal,
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify({ question, conversationId, locale: navigator.language })
    });
    const data = await response.json().catch(() => ({}));
    if (controller.signal.aborted || auth.currentUser?.uid !== signedInCustomer.uid) return;
    if (!response.ok) {
      if (data.error === 'conversation_unavailable') clearChat();
      status.textContent = errors[data.error] || unavailable;
      return;
    }
    if (typeof data.answer !== 'string' || typeof data.conversationId !== 'string') {
      status.textContent = unavailable;
      return;
    }
    conversationId = data.conversationId;
    addMessage('You', question, 'assistant-customer');
    addMessage(data.mock ? 'Valeria · Demo reply' : 'Valeria', data.answer, 'assistant-reply');
    if (questionInput.value.trim() === question) questionInput.value = '';
    status.textContent = '';
  } catch {
    if (!controller.signal.aborted) status.textContent = unavailable;
  } finally {
    clearTimeout(deadline);
    if (pending === controller) {
      pending = undefined;
      send.disabled = false;
    }
  }
});

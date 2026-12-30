// The access code a playback service may ask for before it hands out a video address. It is
// kept on this device after it worked once, and forgotten when the service rejects it.
import { h } from '../core/dom.js';
import { accessCode } from '../api/hosted-playback.js';
import { button, field, formValues, openModal } from '../ui/components.js';

export const needsAccessCode = (err) => err?.code === 'ACCESS_CODE_REQUIRED' || err?.code === 'ACCESS_CODE_INVALID';

/** Resolves true once a code was entered, false when the viewer closed the dialog. */
export function askForAccessCode(err) {
  const input = field({ label: 'Access code', name: 'code', type: 'password', autocomplete: 'off', required: true });
  const status = h('p', { class: 'lm-form-error', role: 'alert' }, err.code === 'ACCESS_CODE_INVALID' ? 'That code is not valid. Check it and try again.' : '');
  const form = h('form', { class: 'lm-stack', novalidate: true },
    h('p', { class: 'lm-muted' }, 'Watching on Lumina needs an access code. You only enter it once on this device.'),
    input, status, button('Watch', { variant: 'primary', type: 'submit', block: true }));
  let entered = false;
  const modal = openModal({ title: 'Enter your access code', content: form, size: 'sm' });
  setTimeout(() => input.control.focus(), 40);
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const code = String(formValues(form).code || '').trim();
    if (!code) {
      status.textContent = 'Enter your access code.';
      return;
    }
    accessCode.set(code);
    entered = true;
    modal.close();
  });
  return modal.closed.then(() => entered);
}

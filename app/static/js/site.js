import { convertRepository } from './converter.js';

const form = document.querySelector('#conversion-form');
if (!form) throw new Error('GitBookify conversion form is missing.');

const button = form.querySelector('.submit-button');
const buttonLabel = form.querySelector('.button-label');
const input = form.querySelector('[name="repository_url"]');
const status = form.querySelector('#form-status');
const originalLabel = buttonLabel.textContent;

function showMessage(message, kind) {
  status.textContent = message;
  status.className = `feedback${kind ? ` feedback-${kind}` : ''}`;
  status.setAttribute('role', kind === 'error' ? 'alert' : 'status');
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!form.reportValidity()) return;

  button.disabled = true;
  button.classList.add('is-loading');
  buttonLabel.textContent = 'Building your EPUB…';
  form.setAttribute('aria-busy', 'true');
  showMessage('Connecting to GitHub and checking the repository.', 'pending');

  try {
    const { filename, epub } = await convertRepository(input.value, {
      onProgress(progress) {
        if (progress.stage === 'metadata') showMessage('Checking the public repository…', 'pending');
        if (progress.stage === 'tree') showMessage('Reading the repository file list…', 'pending');
        if (progress.stage === 'markdown') {
          showMessage(`Fetching Markdown (${progress.completed} of ${progress.total})…`, 'pending');
        }
        if (progress.stage === 'assemble') showMessage('Assembling your EPUB…', 'pending');
      },
    });
    const blob = new Blob([epub], { type: 'application/epub+zip' });
    const objectUrl = URL.createObjectURL(blob);
    const download = document.createElement('a');
    download.href = objectUrl;
    download.download = filename;
    download.hidden = true;
    document.body.append(download);
    download.click();
    download.remove();
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
    showMessage('Your EPUB is ready. The download should begin shortly.', 'success');
  } catch (error) {
    showMessage(error instanceof Error ? error.message : 'Could not reach GitHub. Check your connection and try again.', 'error');
  } finally {
    button.disabled = false;
    button.classList.remove('is-loading');
    buttonLabel.textContent = originalLabel;
    form.removeAttribute('aria-busy');
    input.focus({ preventScroll: true });
  }
});

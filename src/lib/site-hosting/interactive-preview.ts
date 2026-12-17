/**
 * Preview documents keep an opaque origin and native form submissions disabled.
 * Browsers block even the submit event in this sandbox. Deliver a local event
 * to the document's handlers without navigating or forwarding data to a parent.
 * This script only belongs in sandboxed srcDoc, never in the hosted export.
 */
export const previewSandbox = 'allow-scripts';
const localForms = `<script>
(() => {
  function notify(form, button) {
    if (!form.noValidate && !button?.formNoValidate && !form.reportValidity()) return;
    form.dispatchEvent(new SubmitEvent('submit', {
      bubbles: true, cancelable: true, submitter: button || null
    }));
  }
  window.addEventListener('click', event => {
    const button = event.target.closest?.('button,input');
    if (event.defaultPrevented || !button?.form || button.matches(':disabled') ||
        !['submit','image'].includes(button.type)) return;
    event.preventDefault();
    notify(button.form, button);
  });
  window.addEventListener('keydown', event => {
    const field = event.target;
    if (event.key !== 'Enter' || event.defaultPrevented || event.isComposing ||
        event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
        !(field instanceof HTMLInputElement) || !field.form ||
        !['text','search','email','url','tel','number','password'].includes(field.type)) return;
    const controls = Array.from(field.form.elements);
    const button = controls.find(c => c.type === 'submit');
    if (!button && controls.filter(c => c instanceof HTMLInputElement &&
        ['text','search','email','url','tel','number','password'].includes(c.type)).length !== 1) return;
    event.preventDefault();
    if (button) button.click();
    else notify(field.form, null);
  });
})();
</script>`;

export function interactivePreview(html: string) {
  // Append after document scripts so existing handlers can cancel their own events.
  return html ? html + localForms : '';
}

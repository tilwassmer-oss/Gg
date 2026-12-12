// The step-by-step guide is offered after every import. Scripts that set up the model themselves decline it:
// a watcher clicks "no, I'll set it up myself" as soon as the offer appears.
export async function declineGuide(page) {
  await page.addInitScript(() => {
    new MutationObserver(() => {
      const b = document.querySelector('.guide [data-guide-exit]');
      if (b) b.click();
    }).observe(document, { childList: true, subtree: true });
  });
}

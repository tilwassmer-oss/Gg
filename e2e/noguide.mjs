// The step-by-step guide is offered after every import. Scripts that set up the model themselves decline it:
// a watcher clicks "continue on my own" as soon as the offer appears.
export async function declineGuide(page) {
  await page.addInitScript(() => {
    new MutationObserver(() => {
      const b = document.querySelector('.guide .guide-foot .link.muted');
      if (b) b.click();
    }).observe(document, { childList: true, subtree: true });
  });
}

document.querySelectorAll('.qa').forEach((item) => {
  const summary = item.querySelector('summary');
  const sync = () => summary?.setAttribute('aria-expanded', String(item.open));
  item.addEventListener('toggle', sync);
  sync();
});

const filterLinks = [...document.querySelectorAll('[data-filter]')];
const questions = [...document.querySelectorAll('.qa[data-category]')];
filterLinks.forEach((link) => {
  link.addEventListener('click', () => {
    const filter = link.dataset.filter;
    filterLinks.forEach((item) => {
      const active = item === link;
      item.classList.toggle('is-active', active);
      item.setAttribute('aria-pressed', String(active));
    });
    questions.forEach((item) => {
      item.hidden = !item.dataset.category.split(' ').includes(filter);
    });
  });
});

const tocLinks = [...document.querySelectorAll('.toc--desktop a')];
const legalSections = tocLinks.map((link) => document.querySelector(link.hash)).filter(Boolean);
if ('IntersectionObserver' in window && legalSections.length > 0) {
  const observer = new IntersectionObserver((entries) => {
    const visible = entries.filter((entry) => entry.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
    if (!visible) return;
    tocLinks.forEach((link) => link.toggleAttribute('aria-current', link.hash === `#${visible.target.id}`));
  }, { rootMargin: '-96px 0px -65% 0px', threshold: [0, 0.1] });
  legalSections.forEach((section) => observer.observe(section));
}

const backToTop = document.querySelector('.back-to-top');
if (backToTop && document.querySelector('.legal-main')) {
  const syncBackToTop = () => backToTop.classList.toggle('is-visible', window.scrollY > 400);
  window.addEventListener('scroll', syncBackToTop, { passive: true });
  syncBackToTop();
}

document.querySelectorAll('[data-print]').forEach((button) => {
  button.hidden = false;
  button.addEventListener('click', () => window.print());
});

const policyMenu = document.querySelector('.policy-menu');
if (policyMenu) {
  document.addEventListener('click', (event) => {
    if (!policyMenu.contains(event.target)) policyMenu.open = false;
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') policyMenu.open = false;
  });
}

const currentTab = document.querySelector('.legal-tabs a[aria-current]');
if (currentTab) currentTab.parentElement.scrollLeft = currentTab.offsetLeft - currentTab.parentElement.offsetLeft - 18;

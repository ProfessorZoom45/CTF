(function () {
  const initialized = new WeakSet();

  function init(nav = document.querySelector('nav.ctf-unified')) {
    if (!nav || initialized.has(nav)) return;
    const button = nav.querySelector('.menu-toggle');
    const list = nav.querySelector('.nav-links');
    if (!button || !list) return;
    initialized.add(nav);

    function setOpen(open) {
      list.classList.toggle('open', open);
      button.setAttribute('aria-expanded', String(open));
      document.body.classList.toggle('ctf-nav-open', open);
    }

    button.addEventListener('click', () => setOpen(!list.classList.contains('open')));
    list.addEventListener('click', event => {
      if (event.target.closest('a')) setOpen(false);
    });
    document.addEventListener('click', event => {
      if (list.classList.contains('open') && !nav.contains(event.target)) setOpen(false);
    });
    document.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || !list.classList.contains('open')) return;
      setOpen(false);
      if (nav.contains(document.activeElement)) button.focus();
    });
    function closeIfHidden() {
      if (list.classList.contains('open') && !button.getClientRects().length) setOpen(false);
    }

    if ('ResizeObserver' in window) {
      new ResizeObserver(closeIfHidden).observe(button);
    } else {
      window.addEventListener('resize', closeIfHidden);
    }
  }

  window.CTF_INIT_NAV = init;
  init();
})();

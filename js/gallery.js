window.Theatre = window.Theatre || {};

/**
 * Lightbox & Interactive Stained-Glass Murals (Chapter II)
 */
class GalleryController {
  constructor() {
    this.el = document.getElementById('lightbox');
    this.img = document.getElementById('lightbox-img');
    this.caption = document.getElementById('lightbox-caption');
    this.btnClose = document.getElementById('lightbox-close');
    this.btnPrev = document.getElementById('lightbox-prev');
    this.btnNext = document.getElementById('lightbox-next');

    this.items = [];
    this.index = 0;
    this.isOpen = false;

    this._bindEvents();
  }

  open(items, startIndex = 0) {
    this.items = items;
    this.index = startIndex;
    this.isOpen = true;
    this._render();
    this.el.classList.add('is-open');
    this.el.setAttribute('aria-hidden', 'false');
    this.btnClose.focus();
  }

  close() {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.el.classList.remove('is-open');
    this.el.setAttribute('aria-hidden', 'true');
  }

  step(delta) {
    if (!this.isOpen || this.items.length <= 1) return;
    this.index = (this.index + delta + this.items.length) % this.items.length;
    this._render();
  }

  _render() {
    const item = this.items[this.index];
    if (!item) return;
    this.img.src = item.src;
    this.img.alt = item.alt || item.caption || '';
    this.caption.textContent = item.caption || '';

    const hasMultiple = this.items.length > 1;
    this.btnPrev.classList.toggle('is-hidden', !hasMultiple);
    this.btnNext.classList.toggle('is-hidden', !hasMultiple);
  }

  _bindEvents() {
    this.btnClose.addEventListener('click', () => this.close());
    this.btnPrev.addEventListener('click', (e) => {
      e.stopPropagation();
      this.step(-1);
    });
    this.btnNext.addEventListener('click', (e) => {
      e.stopPropagation();
      this.step(1);
    });
    this.el.addEventListener('click', (e) => {
      if (e.target === this.el) this.close();
    });

    window.addEventListener('keydown', (e) => {
      if (!this.isOpen) return;
      if (e.key === 'Escape') this.close();
      else if (e.key === 'ArrowLeft') this.step(-1);
      else if (e.key === 'ArrowRight') this.step(1);
    });
  }

  bindInteractiveMurals(sceneEl, murals) {
    const cards = Array.from(sceneEl.querySelectorAll('.mural-card'));
    const lines = Array.from(sceneEl.querySelectorAll('.mural-line-btn'));

    const highlight = (key) => {
      cards.forEach((c) => c.classList.toggle('is-highlighted', c.dataset.mural === key));
      lines.forEach((l) => l.classList.toggle('is-highlighted', l.dataset.mural === key));
    };

    const clearHighlight = () => {
      cards.forEach((c) => c.classList.remove('is-highlighted'));
      lines.forEach((l) => l.classList.remove('is-highlighted'));
    };

    const galleryItems = murals.map((m) => ({
      src: m.src,
      alt: m.label,
      caption: m.text.replace(/^—\s*/, ''),
    }));

    cards.forEach((card, idx) => {
      card.addEventListener('mouseenter', () => highlight(card.dataset.mural));
      card.addEventListener('mouseleave', clearHighlight);
      card.addEventListener('click', () => this.open(galleryItems, idx));
    });

    lines.forEach((btn, idx) => {
      btn.addEventListener('mouseenter', () => highlight(btn.dataset.mural));
      btn.addEventListener('mouseleave', clearHighlight);
      btn.addEventListener('click', () => {
        highlight(btn.dataset.mural);
        this.open(galleryItems, idx);
      });
    });
  }
}

window.Theatre.GalleryController = GalleryController;

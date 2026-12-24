(function () {
  const { SCENES, AudioOrchestrator, AtmosphereEngine, GalleryController } = window.Theatre;

  const stageEl = document.getElementById('stage');
  const railEl = document.getElementById('chapter-rail');
  const mobileChapterEl = document.getElementById('topbar-chapter-mobile');
  const btnPrev = document.getElementById('btn-prev');
  const btnNext = document.getElementById('btn-next');
  const btnSound = document.getElementById('btn-sound');
  const btnMixer = document.getElementById('btn-mixer');
  const mixerPanel = document.getElementById('mixer-panel');
  const btnFullscreen = document.getElementById('btn-fullscreen');
  const brandBtn = document.getElementById('brand-btn');

  const audio = new AudioOrchestrator();
  const atmosphere = new AtmosphereEngine(document.getElementById('atmosphere-canvas'));
  const gallery = new GalleryController();

  let currentIndex = 0;
  let isDesktop = window.innerWidth >= 960;
  let wheelLock = false;
  let sceneEls = [];
  let railDots = [];

  // -------------------------------------------------------
  // 1. Render all scenes from story-data.js
  // -------------------------------------------------------
  function buildSceneMarkup(scene, index) {
    const section = document.createElement('section');
    section.className = `scene ${scene.layout === 'cover' ? 'scene-cover' : 'scene-chapter'}`;
    section.dataset.sceneId = scene.id;
    section.dataset.index = String(index);
    section.id = `scene-${scene.id}`;

    if (scene.layout === 'cover') {
      section.innerHTML = `
        <div class="cover-artwork">
          <img src="${scene.image}" alt="${scene.title}" loading="eager" decoding="async" />
        </div>
        <div class="cover-frame reveal-item">
          <p class="cover-kicker">Графическая новелла</p>
          <h1 class="cover-title">${scene.title}</h1>
          <div class="cover-divider"></div>
          <p class="cover-subtitle">${scene.subtitle}</p>
          <div class="cover-actions">
            <button type="button" class="btn-primary" id="enter-with-sound">
              <span>Войти со звуком</span>
              <span aria-hidden="true">→</span>
            </button>
            <button type="button" class="btn-ghost" id="enter-silent">
              Читать в тишине
            </button>
          </div>
        </div>
      `;
      return section;
    }

    // Build visual side
    let visualHtml = '';
    if (scene.layout === 'single') {
      const img = scene.images[0];
      visualHtml = `
        <div class="frame-box frame-single reveal-item" data-lightbox-index="0" role="button" tabindex="0" aria-label="Открыть иллюстрацию крупно">
          <img src="${img.src}" alt="${img.alt}" loading="${index <= 2 ? 'eager' : 'lazy'}" decoding="async" />
        </div>
      `;
    } else if (scene.layout === 'murals') {
      const cards = scene.murals.map((m) => `
        <div class="frame-box mural-card" data-mural="${m.key}" role="button" tabindex="0" aria-label="Витраж: ${m.label}">
          <img src="${m.src}" alt="${m.label}" loading="lazy" decoding="async" />
          <span class="mural-label">${m.label}</span>
        </div>
      `).join('');
      visualHtml = `<div class="murals-grid reveal-item">${cards}</div>`;
    } else if (scene.layout === 'stack-crack' || scene.layout === 'stack-steps') {
      const frames = scene.images.map((img, i) => {
        const cls = img.role === 'wide'
          ? 'frame-wide'
          : (img.role === 'top-portrait' ? 'frame-top-portrait' : 'frame-bottom-portrait');
        return `
          <div class="frame-box ${cls}" data-lightbox-index="${i}" role="button" tabindex="0" aria-label="Открыть кадр крупно">
            <img src="${img.src}" alt="${img.alt}" loading="lazy" decoding="async" />
          </div>
        `;
      }).join('');
      visualHtml = `<div class="frames-stack reveal-item">${frames}</div>`;
    }

    // Build editorial text side
    let proseHtml = '';
    if (scene.layout === 'murals') {
      const listItems = scene.murals.map((m) => `
        <li>
          <button type="button" class="mural-line-btn" data-mural="${m.key}">${m.text}</button>
        </li>
      `).join('');
      proseHtml = `
        <p class="reveal-item reveal-delay-2">${scene.intro}</p>
        <ul class="mural-lines reveal-item reveal-delay-3">${listItems}</ul>
        <p class="lead-italic reveal-item reveal-delay-4">${scene.outro}</p>
      `;
    } else {
      proseHtml = scene.paragraphs.map((p, i) => {
        const cls = [p.className || '', 'reveal-item', `reveal-delay-${Math.min(i + 2, 4)}`].filter(Boolean).join(' ');
        return `<p class="${cls}">${p.text}</p>`;
      }).join('');
    }

    const voiceBtnHtml = scene.voice ? `
      <button type="button" class="voice-control reveal-item reveal-delay-4" data-voice-scene="${scene.id}" aria-label="Воспроизвести или поставить на паузу озвучку главы">
        <span class="voice-bars" aria-hidden="true"><span></span><span></span><span></span><span></span></span>
        <span class="voice-label">Озвучка</span>
      </button>
    ` : '';

    const epilogueHtml = scene.isEpilogue ? `
      <div class="epilogue-actions reveal-item reveal-delay-4">
        <button type="button" class="btn-ghost" id="btn-restart">Вернуться к началу</button>
      </div>
    ` : '';

    section.innerHTML = `
      <div class="scene-inner">
        <div class="visual-stage">${visualHtml}</div>
        <article class="story-column">
          <div class="chapter-meta reveal-item">
            <span class="chapter-roman">${scene.roman}</span>
            <span class="chapter-line" aria-hidden="true"></span>
          </div>
          <h2 class="chapter-title reveal-item reveal-delay-1">${scene.title}</h2>
          <div class="chapter-prose">${proseHtml}</div>
          ${voiceBtnHtml}
          ${epilogueHtml}
        </article>
      </div>
    `;

    return section;
  }

  function renderAll() {
    stageEl.innerHTML = '';
    railEl.innerHTML = '';

    SCENES.forEach((scene, idx) => {
      const el = buildSceneMarkup(scene, idx);
      stageEl.appendChild(el);
      sceneEls.push(el);

      // Bind lightbox for non-mural frames
      if (scene.layout === 'murals') {
        gallery.bindInteractiveMurals(el, scene.murals);
      } else if (scene.images && scene.images.length) {
        const frames = el.querySelectorAll('[data-lightbox-index]');
        frames.forEach((box) => {
          const openBox = () => {
            const startIdx = Number(box.dataset.lightboxIndex) || 0;
            gallery.open(scene.images, startIdx);
          };
          box.addEventListener('click', openBox);
          box.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              openBox();
            }
          });
        });
      }

      // Bind voice button
      const vBtn = el.querySelector('.voice-control');
      if (vBtn) {
        vBtn.addEventListener('click', async () => {
          if (currentIndex !== idx) {
            goToScene(idx, { scrollIntoView: false });
          }
          const played = await audio.toggleCurrentVoice();
          updateSoundUI();
          if (!played && !audio.voicePlaying) {
            const lbl = vBtn.querySelector('.voice-label');
            const prev = lbl.textContent;
            lbl.textContent = 'Файл озвучки не добавлен';
            setTimeout(() => { lbl.textContent = prev; }, 2200);
          }
        });
      }

      // Rail dot
      const dot = document.createElement('button');
      dot.type = 'button';
      dot.className = 'rail-dot';
      dot.title = scene.roman ? `${scene.roman}. ${scene.title}` : scene.title;
      dot.innerHTML = `<span>${scene.railLabel}</span><span class="rail-pip"></span>`;
      dot.addEventListener('click', () => goToScene(idx));
      railEl.appendChild(dot);
      railDots.push(dot);
    });

    // Cover entry buttons
    const enterSound = document.getElementById('enter-with-sound');
    const enterSilent = document.getElementById('enter-silent');
    if (enterSound) {
      enterSound.addEventListener('click', async () => {
        await audio.enable();
        updateSoundUI();
        goToScene(1);
      });
    }
    if (enterSilent) {
      enterSilent.addEventListener('click', () => {
        goToScene(1);
      });
    }

    const restartBtn = document.getElementById('btn-restart');
    if (restartBtn) {
      restartBtn.addEventListener('click', () => goToScene(0));
    }
  }

  // -------------------------------------------------------
  // 2. Scene Navigation (Adaptive Desktop / Mobile)
  // -------------------------------------------------------
  function goToScene(index, opts = { scrollIntoView: true }) {
    const clamped = Math.max(0, Math.min(SCENES.length - 1, index));
    currentIndex = clamped;
    const scene = SCENES[clamped];

    sceneEls.forEach((el, i) => {
      el.classList.toggle('is-active', i === clamped);
      if (i === clamped) el.classList.add('is-visible');
    });

    railDots.forEach((dot, i) => {
      dot.classList.toggle('is-active', i === clamped);
    });

    btnPrev.disabled = clamped === 0;
    btnNext.disabled = clamped === SCENES.length - 1;

    mobileChapterEl.textContent = scene.roman ? `${scene.roman} / VIII` : 'ТЕАТР ПАМЯТИ';

    atmosphere.setPreset(scene.atmosphere);
    audio.applyScene(scene, { allowVoice: true });

    if (!isDesktop && opts.scrollIntoView) {
      sceneEls[clamped].scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }

  function syncMode() {
    isDesktop = window.innerWidth >= 960;
    document.body.classList.toggle('mode-desktop', isDesktop);
    document.body.classList.toggle('mode-mobile', !isDesktop);
  }

  // Mobile IntersectionObserver for smooth scrollytelling
  function setupMobileObserver() {
    const observer = new IntersectionObserver(
      (entries) => {
        if (isDesktop) return;
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            entry.target.classList.add('is-visible');
            const idx = Number(entry.target.dataset.index);
            if (idx !== currentIndex) {
              currentIndex = idx;
              const scene = SCENES[idx];
              mobileChapterEl.textContent = scene.roman ? `${scene.roman} / VIII` : 'ТЕАТР ПАМЯТИ';
              atmosphere.setPreset(scene.atmosphere);
              audio.applyScene(scene, { allowVoice: true });
            }
          }
        });
      },
      { threshold: 0.42 }
    );
    sceneEls.forEach((el) => observer.observe(el));
  }

  // -------------------------------------------------------
  // 3. UI & Controls Binding
  // -------------------------------------------------------
  function updateSoundUI() {
    btnSound.classList.toggle('is-sound-on', audio.enabled);
    const label = btnSound.querySelector('.sound-label');
    if (label) label.textContent = audio.enabled ? 'Звук вкл' : 'Звук';
  }

  audio.onVoiceStateChange((playing, sceneId) => {
    document.querySelectorAll('.voice-control').forEach((btn) => {
      const match = playing && btn.dataset.voiceScene === sceneId;
      btn.classList.toggle('is-playing', match);
      const lbl = btn.querySelector('.voice-label');
      if (lbl) lbl.textContent = match ? 'Пауза' : 'Озвучка';
    });
  });

  btnSound.addEventListener('click', async () => {
    await audio.toggle();
    updateSoundUI();
  });

  btnMixer.addEventListener('click', (e) => {
    e.stopPropagation();
    const open = mixerPanel.classList.toggle('is-open');
    btnMixer.classList.toggle('is-active', open);
  });

  document.addEventListener('click', (e) => {
    if (!mixerPanel.contains(e.target) && e.target !== btnMixer && !btnMixer.contains(e.target)) {
      mixerPanel.classList.remove('is-open');
      btnMixer.classList.remove('is-active');
    }
  });

  // Mixer sliders
  ['music', 'ambience', 'sfx', 'voice'].forEach((bus) => {
    const input = document.getElementById(`vol-${bus}`);
    const readout = document.getElementById(`val-${bus}`);
    if (!input) return;
    input.addEventListener('input', () => {
      const val = Number(input.value) / 100;
      audio.setBusVolume(bus, val);
      if (readout) readout.textContent = `${input.value}%`;
    });
  });

  const autoVoiceCheckbox = document.getElementById('toggle-autovoice');
  if (autoVoiceCheckbox) {
    autoVoiceCheckbox.addEventListener('change', () => {
      audio.setAutoPlayVoice(autoVoiceCheckbox.checked);
    });
  }

  btnPrev.addEventListener('click', () => goToScene(currentIndex - 1));
  btnNext.addEventListener('click', () => goToScene(currentIndex + 1));
  brandBtn.addEventListener('click', () => goToScene(0));

  if (btnFullscreen) {
    btnFullscreen.addEventListener('click', () => {
      if (!document.fullscreenElement) {
        document.documentElement.requestFullscreen?.().catch(() => {});
      } else {
        document.exitFullscreen?.().catch(() => {});
      }
    });
  }

  // Keyboard navigation (Desktop)
  window.addEventListener('keydown', (e) => {
    if (gallery.isOpen) return;
    if (e.target.tagName === 'INPUT') return;

    if (e.key === 'ArrowRight' || e.key === 'PageDown') {
      if (isDesktop) {
        e.preventDefault();
        goToScene(currentIndex + 1);
      }
    } else if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
      if (isDesktop) {
        e.preventDefault();
        goToScene(currentIndex - 1);
      }
    } else if (e.code === 'Space' && currentIndex > 0) {
      e.preventDefault();
      audio.toggleCurrentVoice().then(updateSoundUI);
    }
  });

  // Gentle debounced wheel navigation on Desktop
  window.addEventListener('wheel', (e) => {
    if (!isDesktop || gallery.isOpen || mixerPanel.classList.contains('is-open')) return;
    if (Math.abs(e.deltaY) < 24 || wheelLock) return;
    wheelLock = true;
    if (e.deltaY > 0) goToScene(currentIndex + 1);
    else goToScene(currentIndex - 1);
    setTimeout(() => { wheelLock = false; }, 760);
  }, { passive: true });

  window.addEventListener('resize', syncMode);

  // Boot
  renderAll();
  syncMode();
  setupMobileObserver();
  goToScene(0, { scrollIntoView: false });
})();

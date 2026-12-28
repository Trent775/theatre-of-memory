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
  const gallery = new GalleryController(audio);

  const STORAGE_KEY = 'theatre_of_memory_state_v1';
  let currentIndex = 0;
  let isDesktop = window.innerWidth >= 960;
  let wheelLock = false;
  let sceneEls = [];
  let railDots = [];
  const preloadedAssets = new Set();

  function loadState() {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      return raw ? JSON.parse(raw) : {};
    } catch {
      return {};
    }
  }

  function saveState(patch) {
    try {
      const prev = loadState();
      const next = { ...prev, ...patch };
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {}
  }

  function preloadSceneAssets(index) {
    const scene = SCENES[index];
    if (!scene) return;
    const imgUrls = [];
    if (scene.image) imgUrls.push(scene.image);
    if (scene.images) scene.images.forEach((im) => im.src && imgUrls.push(im.src));
    if (scene.murals) scene.murals.forEach((m) => m.src && imgUrls.push(m.src));

    imgUrls.forEach((url) => {
      if (preloadedAssets.has(url)) return;
      preloadedAssets.add(url);
      const img = new Image();
      img.decoding = 'async';
      img.src = url;
    });

    const audioUrls = [];
    if (scene.voice) audioUrls.push(scene.voice);
    if (scene.murals) scene.murals.forEach((m) => m.voice && audioUrls.push(m.voice));
    audioUrls.forEach((url) => {
      if (preloadedAssets.has(url)) return;
      preloadedAssets.add(url);
      const a = new Audio();
      a.preload = 'metadata';
      a.src = url;
    });
  }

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
          <div class="cover-resume-wrap" id="cover-resume-wrap" hidden>
            <button type="button" class="cover-resume-btn" id="enter-resume"></button>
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
        <button type="button" class="btn-primary" id="btn-colophon">
          <span>Занавес</span>
          <span aria-hidden="true">→</span>
        </button>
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
          if (!audio.enabled) {
            await audio.enable();
            updateSoundUI();
          }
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
    const colophonBtn = document.getElementById('btn-colophon');
    if (colophonBtn) {
      colophonBtn.addEventListener('click', () => openColophon());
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

    if (clamped > 0) {
      saveState({ lastSceneId: scene.id });
    }

    if (opts.updateHash !== false) {
      const targetHash = clamped === 0 ? '' : `#${scene.id}`;
      if (window.location.hash !== targetHash) {
        try {
          if (targetHash) {
            window.history.replaceState(null, '', targetHash);
          } else {
            window.history.replaceState(null, '', window.location.pathname + window.location.search);
          }
        } catch {}
      }
    }

    preloadSceneAssets(clamped + 1);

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
      if (!match) btn.style.setProperty('--voice-progress', '0%');
      const lbl = btn.querySelector('.voice-label');
      if (lbl) lbl.textContent = match ? 'Пауза' : 'Озвучка';
    });
  });

  audio.onVoiceProgress((ratio, sceneId) => {
    const pct = `${(ratio * 100).toFixed(1)}%`;
    document.querySelectorAll('.voice-control').forEach((btn) => {
      if (btn.dataset.voiceScene === sceneId) {
        btn.style.setProperty('--voice-progress', pct);
      }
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

  // Restore & persist mixer sliders
  const savedState = loadState();
  const savedVolumes = savedState.volumes || {};
  ['music', 'ambience', 'sfx', 'voice'].forEach((bus) => {
    const input = document.getElementById(`vol-${bus}`);
    const readout = document.getElementById(`val-${bus}`);
    if (!input) return;
    if (typeof savedVolumes[bus] === 'number') {
      const pct = Math.round(Math.max(0, Math.min(1, savedVolumes[bus])) * 100);
      input.value = String(pct);
      audio.setBusVolume(bus, pct / 100);
      if (readout) readout.textContent = `${pct}%`;
    }
    input.addEventListener('input', () => {
      const val = Number(input.value) / 100;
      audio.setBusVolume(bus, val);
      if (readout) readout.textContent = `${input.value}%`;
      const cur = loadState().volumes || { ...audio.volumes };
      cur[bus] = val;
      saveState({ volumes: cur });
    });
  });

  const autoVoiceCheckbox = document.getElementById('toggle-autovoice');
  if (autoVoiceCheckbox) {
    if (typeof savedState.autoPlayVoice === 'boolean') {
      autoVoiceCheckbox.checked = savedState.autoPlayVoice;
      audio.setAutoPlayVoice(savedState.autoPlayVoice);
    }
    autoVoiceCheckbox.addEventListener('change', () => {
      audio.setAutoPlayVoice(autoVoiceCheckbox.checked);
      saveState({ autoPlayVoice: autoVoiceCheckbox.checked });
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

  const colophonEl = document.getElementById('colophon-overlay');
  let colophonLastFocus = null;
  function openColophon() {
    if (!colophonEl) return;
    if (audio.voiceAutoTimer) {
      clearTimeout(audio.voiceAutoTimer);
      audio.voiceAutoTimer = null;
    }
    audio.stopCue(false);
    audio.stopVoice();
    colophonLastFocus = document.activeElement;
    colophonEl.classList.add('is-open');
    colophonEl.setAttribute('aria-hidden', 'false');
    document.getElementById('colophon-restart')?.focus();
  }
  function closeColophon() {
    if (!colophonEl || !colophonEl.classList.contains('is-open')) return;
    colophonEl.classList.remove('is-open');
    colophonEl.setAttribute('aria-hidden', 'true');
    if (colophonLastFocus && typeof colophonLastFocus.focus === 'function') {
      colophonLastFocus.focus();
      colophonLastFocus = null;
    }
  }
  document.getElementById('colophon-close')?.addEventListener('click', closeColophon);
  document.getElementById('colophon-restart')?.addEventListener('click', () => {
    closeColophon();
    goToScene(0);
  });

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (colophonEl?.classList.contains('is-open')) {
        closeColophon();
      } else if (mixerPanel.classList.contains('is-open')) {
        mixerPanel.classList.remove('is-open');
        btnMixer.classList.remove('is-active');
      }
    } else if (e.key === 'Tab' && colophonEl?.classList.contains('is-open')) {
      const btns = Array.from(colophonEl.querySelectorAll('button'));
      if (!btns.length) return;
      const first = btns[0];
      const last = btns[btns.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
  });

  document.addEventListener('visibilitychange', () => {
    audio.setTabHidden(document.hidden);
  });

  window.addEventListener('hashchange', () => {
    const id = window.location.hash.replace(/^#/, '');
    const idx = id ? SCENES.findIndex((s) => s.id === id) : 0;
    if (idx >= 0 && idx !== currentIndex) {
      goToScene(idx, { scrollIntoView: true, updateHash: false });
    }
  });

  // Boot
  renderAll();
  syncMode();
  setupMobileObserver();

  // Offer "Continue from chapter X" on cover if returning reader
  const resumeWrap = document.getElementById('cover-resume-wrap');
  const resumeBtn = document.getElementById('enter-resume');
  if (resumeWrap && resumeBtn && savedState.lastSceneId) {
    const resumeIdx = SCENES.findIndex((s) => s.id === savedState.lastSceneId);
    if (resumeIdx > 0) {
      const targetScene = SCENES[resumeIdx];
      resumeBtn.textContent = `Продолжить с главы ${targetScene.roman} · ${targetScene.title}`;
      resumeWrap.hidden = false;
      resumeBtn.addEventListener('click', () => goToScene(resumeIdx));
    }
  }

  // Deep link initial scene from URL hash (#ch01..#ch08)
  const initialHashId = window.location.hash.replace(/^#/, '');
  const initialIdx = initialHashId ? SCENES.findIndex((s) => s.id === initialHashId) : 0;
  goToScene(initialIdx >= 0 ? initialIdx : 0, { scrollIntoView: initialIdx > 0, updateHash: false });
})();

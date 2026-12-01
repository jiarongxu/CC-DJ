import { CokeAudioEngine } from './audio-engine.js';

const engine = new CokeAudioEngine();

const STEM_CONFIG = [
  { key: 'drums',  label: 'DRUMS',  icon: '#icon-drums',  idleL: 16, idleR: 13 },
  { key: 'bass',   label: 'BASS',   icon: '#icon-bass',   idleL: 17, idleR: 17 },
  { key: 'chords', label: 'CHORDS', icon: '#icon-chords', idleL: 16, idleR: 13 },
  { key: 'melody', label: 'MELODY', icon: '#icon-melody', idleL: 14, idleR: 14 },
];

const GENRE_WORDMARK = {
  'COUNTRY':    '#wordmark-country',
  'EDM':        '#wordmark-edm',
  'HIP HOP':    '#wordmark-hiphop',
  'DISCO FUNK': '#wordmark-discofunk',
  'REGGAETON':  '#wordmark-reggaeton',
  'LO-FI':      '#wordmark-lofi',
};

// Ordered so EDM (index 1) sits naturally between COUNTRY (top, index 0) and HIP HOP (bottom, index 2)
const GENRE_ORDER = ['COUNTRY', 'EDM', 'HIP HOP', 'DISCO FUNK', 'REGGAETON', 'LO-FI'];

const STYLE_PACKS = {
  classic: ['COUNTRY', 'HIP HOP', 'EDM'],
  groove:  ['DISCO FUNK', 'REGGAETON', 'LO-FI'],
};

let activeStylePack = 'classic';

// UI references for fast 60fps loop
const meterRefs = {};
let jogAngle = 0;
let isScratching = false;
let lastPointerAngle = 0;
let lastPointerTime = 0;
let fxFlashBoost = 0;

// Rolling waveform envelope buffer for full-width symmetric magma soundwave
const WAVE_POINTS = 220;
const waveEnvelope = new Float32Array(WAVE_POINTS);
const timeDomainBuf = new Uint8Array(1024);

(function seedInitialWaveform() {
  for (let i = 0; i < WAVE_POINTS; i++) {
    const x = i / (WAVE_POINTS - 1);
    const fadeEnds = Math.sin(Math.pow(x, 0.8) * Math.PI);
    const phrase =
      0.38 * Math.sin(x * 37) * Math.sin(x * 7.5) +
      0.34 * Math.cos(x * 63 + 1.2) +
      0.28 * Math.sin(x * 119);
    const spike = Math.abs(x - 0.43) < 0.045 ? 0.55 * (1 - Math.abs(x - 0.43) / 0.045) : 0;
    waveEnvelope[i] = Math.max(0.05, Math.min(0.95, (0.22 + Math.abs(phrase) * 0.52 + spike) * fadeEnds));
  }
})();

// ============================================================================
// FLOATING LIVE DIGITAL PARAMETER TOOLTIP HUD
// ============================================================================

let hudHideTimer = null;

function showValueHud(text, anchorOrX, maybeY) {
  const hud = document.getElementById('value-hud');
  if (!hud) return;

  let x = 0;
  let y = 0;
  if (typeof anchorOrX === 'number' && typeof maybeY === 'number') {
    x = anchorOrX;
    y = maybeY;
  } else if (anchorOrX && anchorOrX.getBoundingClientRect) {
    const r = anchorOrX.getBoundingClientRect();
    x = r.left + r.width / 2;
    y = r.top;
  } else {
    x = window.innerWidth / 2;
    y = 80;
  }

  const clampedX = Math.max(105, Math.min(window.innerWidth - 105, x));
  const clampedY = Math.max(48, Math.min(window.innerHeight - 24, y));

  hud.textContent = text;
  hud.style.left = `${clampedX}px`;
  hud.style.top = `${clampedY}px`;
  hud.classList.add('is-visible');

  clearTimeout(hudHideTimer);
  hudHideTimer = setTimeout(() => {
    hud.classList.remove('is-visible');
  }, 950);
}

// ============================================================================
// 1. TRACK MIXER, 3D BARREL TUMBLERS, STYLE PACKS & MASHUP BADGE
// ============================================================================

function getTumblerTriplet(selectedGenre) {
  const idx = Math.max(0, GENRE_ORDER.indexOf(selectedGenre));
  const prev = GENRE_ORDER[(idx - 1 + GENRE_ORDER.length) % GENRE_ORDER.length];
  const next = GENRE_ORDER[(idx + 1) % GENRE_ORDER.length];
  return [prev, GENRE_ORDER[idx], next];
}

function buildTrackMixer() {
  const container = document.getElementById('mixer-strips');
  container.innerHTML = '';

  for (const cfg of STEM_CONFIG) {
    const stemState = engine.stems[cfg.key];
    const strip = document.createElement('div');
    strip.className = 'channel-strip';
    strip.dataset.stem = cfg.key;

    // 1. Top illuminated silicone stem pad
    const padUnit = document.createElement('div');
    padUnit.className = 'pad-unit';
    const padBtn = document.createElement('button');
    padBtn.type = 'button';
    padBtn.className = `silicone-pad stem-pad ${stemState.active ? 'is-active' : ''}`;
    padBtn.setAttribute('aria-label', `${cfg.label} Mute or Enable`);
    padBtn.innerHTML = `<svg class="pad-icon"><use href="${cfg.icon}" /></svg>`;
    const padLabel = document.createElement('span');
    padLabel.className = 'pad-label';
    padLabel.textContent = cfg.label;
    padUnit.append(padBtn, padLabel);

    padBtn.addEventListener('click', () => {
      const nextActive = !engine.stems[cfg.key].active;
      engine.setStemActive(cfg.key, nextActive);
      padBtn.classList.toggle('is-active', nextActive);
      showValueHud(`${cfg.label}: ${nextActive ? 'ON' : 'MUTED'}`, padBtn);
      syncMasterGenreButtons();
      syncPlayStateUI();
    });

    // 2. 3D Barrel Genre Tumbler Switch with Hover Chevrons & Drum-Roll Animation
    const tumbler = document.createElement('div');
    tumbler.className = 'genre-tumbler';
    tumbler.title = 'Click or scroll to spin through all 6 music styles';

    const chevUp = document.createElement('span');
    chevUp.className = 'tumbler-chevron up';
    chevUp.textContent = '▴';
    const chevDown = document.createElement('span');
    chevDown.className = 'tumbler-chevron down';
    chevDown.textContent = '▾';
    const drum = document.createElement('div');
    drum.className = 'tumbler-drum';
    tumbler.append(chevUp, drum, chevDown);

    const renderTumbler = (rollDir = 0) => {
      const [topG, midG, botG] = getTumblerTriplet(engine.stems[cfg.key].genre);
      drum.innerHTML = `
        <button type="button" class="tumbler-slot slot-top" data-genre="${topG}" data-dir="-1" aria-label="${cfg.label} ${topG}">
          <svg><use href="${GENRE_WORDMARK[topG]}" /></svg>
        </button>
        <button type="button" class="tumbler-slot slot-center" data-genre="${midG}" data-dir="1" aria-label="${cfg.label} ${midG} Selected">
          <svg><use href="${GENRE_WORDMARK[midG]}" /></svg>
        </button>
        <button type="button" class="tumbler-slot slot-bottom" data-genre="${botG}" data-dir="1" aria-label="${cfg.label} ${botG}">
          <svg><use href="${GENRE_WORDMARK[botG]}" /></svg>
        </button>
      `;
      if (rollDir !== 0) {
        drum.classList.remove('roll-next', 'roll-prev');
        void drum.offsetWidth; // Reflow to retrigger 3D animation cleanly
        drum.classList.add(rollDir > 0 ? 'roll-next' : 'roll-prev');
      }
    };
    renderTumbler(0);

    // Touch-swipe & pointer-drag spinning for iPad / tablet fingers + tap fallback
    let tumblerStartY = 0;
    let tumblerStepAccum = 0;
    let tumblerDidSwipe = false;

    tumbler.addEventListener('pointerdown', (e) => {
      tumblerStartY = e.clientY;
      tumblerStepAccum = 0;
      tumblerDidSwipe = false;
      tumbler.setPointerCapture(e.pointerId);
    });

    tumbler.addEventListener('pointermove', (e) => {
      if (!tumbler.hasPointerCapture(e.pointerId)) return;
      const dy = tumblerStartY - e.clientY;
      const stepDelta = Math.trunc(dy / 22) - tumblerStepAccum;
      if (stepDelta !== 0) {
        tumblerDidSwipe = true;
        tumblerStepAccum += stepDelta;
        const dir = stepDelta > 0 ? 1 : -1;
        const idx = GENRE_ORDER.indexOf(engine.stems[cfg.key].genre);
        const next = GENRE_ORDER[(idx + dir + GENRE_ORDER.length) % GENRE_ORDER.length];
        engine.setStemGenre(cfg.key, next);
        renderTumbler(dir);
        showValueHud(`${cfg.label}: ${next}`, tumbler);
        syncMasterGenreButtons();
        syncPlayStateUI();
      }
    });

    tumbler.addEventListener('click', (e) => {
      if (tumblerDidSwipe) {
        tumblerDidSwipe = false;
        return;
      }
      const slot = e.target.closest('.tumbler-slot');
      if (!slot) return;
      let targetGenre = slot.dataset.genre;
      let dir = Number(slot.dataset.dir) || 1;
      if (slot.classList.contains('slot-center')) {
        const idx = GENRE_ORDER.indexOf(targetGenre);
        targetGenre = GENRE_ORDER[(idx + 1) % GENRE_ORDER.length];
        dir = 1;
      }
      engine.setStemGenre(cfg.key, targetGenre);
      renderTumbler(dir);
      showValueHud(`${cfg.label}: ${targetGenre}`, tumbler);
      syncMasterGenreButtons();
      syncPlayStateUI();
    });

    tumbler.addEventListener('wheel', (e) => {
      e.preventDefault();
      const idx = GENRE_ORDER.indexOf(engine.stems[cfg.key].genre);
      const dir = e.deltaY > 0 ? 1 : -1;
      const next = GENRE_ORDER[(idx + dir + GENRE_ORDER.length) % GENRE_ORDER.length];
      engine.setStemGenre(cfg.key, next);
      renderTumbler(dir);
      showValueHud(`${cfg.label}: ${next}`, tumbler);
      syncMasterGenreButtons();
      syncPlayStateUI();
    }, { passive: false });

    // 3. Stereo 24-Segment Vertical LED Meter + Fader Track + dB Scale
    const faderAssembly = document.createElement('div');
    faderAssembly.className = 'fader-assembly';

    const meterAndSlot = document.createElement('div');
    meterAndSlot.className = 'meter-and-slot';

    const peakRow = document.createElement('div');
    peakRow.className = 'peak-cells-row';
    peakRow.innerHTML = `
      <div class="peak-eight"><span></span><span></span></div>
      <div class="peak-eight"><span></span><span></span></div>
    `;

    const stereoCols = document.createElement('div');
    stereoCols.className = 'stereo-led-columns';
    const colL = document.createElement('div');
    colL.className = 'led-col';
    const colR = document.createElement('div');
    colR.className = 'led-col';

    const segsL = [];
    const segsR = [];
    for (let i = 0; i < 24; i++) {
      const sL = document.createElement('div');
      sL.className = 'led-seg';
      const sR = document.createElement('div');
      sR.className = 'led-seg';
      colL.appendChild(sL);
      colR.appendChild(sR);
      segsL.push(sL);
      segsR.push(sR);
    }
    stereoCols.append(colL, colR);

    const faderCap = document.createElement('div');
    faderCap.className = 'channel-fader-cap';

    meterAndSlot.append(peakRow, stereoCols, faderCap);

    const dbScale = document.createElement('div');
    dbScale.className = 'db-scale';
    for (const mark of ['0', '-3', '-6', '-9', '-12', '-15', '-18', '-21', '-24']) {
      const sp = document.createElement('span');
      sp.textContent = mark;
      dbScale.appendChild(sp);
    }

    faderAssembly.append(meterAndSlot, dbScale);
    strip.append(padUnit, tumbler, faderAssembly);
    container.appendChild(strip);

    const positionFaderCap = () => {
      const norm = (engine.stems[cfg.key].db + 24) / 24;
      const topOffsetPx = stereoCols.offsetTop;
      const trackH = stereoCols.clientHeight;
      if (trackH > 0) {
        const y = topOffsetPx + (1 - norm) * trackH;
        faderCap.style.top = `${y}px`;
      } else {
        faderCap.style.top = `${16 + (1 - norm) * 80}%`;
      }
    };

    const updateFromPointer = (clientY) => {
      const rect = stereoCols.getBoundingClientRect();
      if (rect.height <= 0) return;
      const clamped = Math.max(0, Math.min(1, 1 - (clientY - rect.top) / rect.height));
      const db = -24 + clamped * 24;
      engine.setStemDb(cfg.key, db);
      if (!engine.isPlaying) engine.start();
      syncPlayStateUI();
      positionFaderCap();

      const capRect = faderCap.getBoundingClientRect();
      const dbText = db <= -23.8 ? 'MUTED (-24 dB)' : `${db >= -0.05 ? '0.0' : db.toFixed(1)} dB`;
      showValueHud(`${cfg.label}: ${dbText}`, capRect.left + capRect.width / 2, capRect.top);
    };

    faderAssembly.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      faderAssembly.setPointerCapture(e.pointerId);
      updateFromPointer(e.clientY);
    });
    faderAssembly.addEventListener('pointermove', (e) => {
      if (faderAssembly.hasPointerCapture(e.pointerId)) {
        updateFromPointer(e.clientY);
      }
    });

    meterRefs[cfg.key] = {
      segsL,
      segsR,
      peaks: peakRow.querySelectorAll('.peak-eight'),
      idleL: cfg.idleL,
      idleR: cfg.idleR,
      renderTumbler,
      positionFaderCap,
      padBtn,
    };

    requestAnimationFrame(positionFaderCap);
  }

  window.addEventListener('resize', () => {
    for (const k of Object.keys(meterRefs)) {
      meterRefs[k].positionFaderCap();
    }
  });

  renderMasterGenreRow();

  // Top Bar Style Pack Switcher (CLASSIC vs GROOVE)
  document.querySelectorAll('.pack-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const nextPack = btn.dataset.pack;
      activeStylePack = nextPack;
      document.querySelectorAll('.pack-btn').forEach((b) => {
        b.classList.toggle('is-active', b.dataset.pack === nextPack);
      });

      const packGenres = STYLE_PACKS[nextPack];
      // Switch all stems to flagship genre of selected pack for instant musical preview!
      const defaultGenre = nextPack === 'groove' ? 'DISCO FUNK' : 'EDM';
      engine.setAllGenres(defaultGenre);
      for (const k of Object.keys(meterRefs)) {
        meterRefs[k].renderTumbler(1);
      }
      renderMasterGenreRow();
      syncMasterGenreButtons();
      syncPlayStateUI();
      showValueHud(`STYLE PACK: ${nextPack.toUpperCase()} (${packGenres.join(' • ')})`, btn);
    });
  });
}

function renderMasterGenreRow() {
  const row = document.getElementById('master-genre-row');
  const genres = STYLE_PACKS[activeStylePack];
  row.innerHTML = genres
    .map(
      (g) => `
      <button class="master-genre-btn" data-master-genre="${g}" type="button" aria-label="All Stems ${g}">
        <svg class="genre-svg"><use href="${GENRE_WORDMARK[g]}" /></svg>
      </button>
    `
    )
    .join('');

  row.querySelectorAll('.master-genre-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const genre = btn.dataset.masterGenre;
      engine.setAllGenres(genre);
      for (const k of Object.keys(meterRefs)) {
        meterRefs[k].renderTumbler(1);
      }
      syncMasterGenreButtons();
      syncPlayStateUI();
      showValueHud(`FULL MIX STYLE: ${genre}`, btn);
    });
  });

  syncMasterGenreButtons();
}

function syncMasterGenreButtons() {
  const activeStems = Object.values(engine.stems).filter((s) => s.active);
  const pool = activeStems.length > 0 ? activeStems : Object.values(engine.stems);
  const uniqueGenres = [...new Set(pool.map((s) => s.genre))];
  const isMashup = uniqueGenres.length > 1;
  const uniformGenre = uniqueGenres.length === 1 ? uniqueGenres[0] : null;

  const mashupBadge = document.getElementById('mashup-badge');
  if (mashupBadge) {
    mashupBadge.hidden = !isMashup;
  }

  // Auto-switch visible Master Genre Preset Pack if uniform genre belongs to the other pack
  if (uniformGenre) {
    const belongsToGroove = STYLE_PACKS.groove.includes(uniformGenre);
    const targetPack = belongsToGroove ? 'groove' : 'classic';
    if (targetPack !== activeStylePack) {
      activeStylePack = targetPack;
      document.querySelectorAll('.pack-btn').forEach((b) => {
        b.classList.toggle('is-active', b.dataset.pack === activeStylePack);
      });
      renderMasterGenreRow();
      return;
    }
  }

  document.querySelectorAll('.master-genre-btn').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.masterGenre === uniformGenre);
  });
}

// ============================================================================
// 2. COCA-COLA REMIXER + CUSTOM MP3 TURNTABLE UPLOAD / DRAG-AND-DROP
// ============================================================================

function setupRemixer() {
  const bezel = document.getElementById('jog-notches');
  for (let i = 0; i < 12; i++) {
    const notch = document.createElement('div');
    notch.className = 'jog-notch';
    bezel.appendChild(notch);
  }
  const positionNotches = () => {
    const r = bezel.clientWidth * 0.455;
    bezel.querySelectorAll('.jog-notch').forEach((n, idx) => {
      const deg = idx * 30 + 15;
      n.style.transform = `rotate(${deg}deg) translateX(${r}px)`;
    });
  };
  requestAnimationFrame(positionNotches);
  window.addEventListener('resize', positionNotches);

  const fxPads = document.querySelectorAll('.fx-pad');
  const centerUse = document.getElementById('jog-center-use');

  const selectAndFireFx = (fxName, anchorEl) => {
    engine.init();
    if (!engine.isPlaying) engine.start();
    engine.triggerFx(fxName, 0.95);
    fxFlashBoost = 1.0;

    fxPads.forEach((p) => {
      const match = p.dataset.fx === fxName;
      p.classList.toggle('is-active', match);
      if (match) {
        p.classList.add('flash-hit');
        setTimeout(() => p.classList.remove('flash-hit'), 160);
      }
    });
    centerUse.setAttribute('href', `#icon-${fxName}`);
    if (anchorEl) showValueHud(`COKE FX: ${fxName.toUpperCase()}`, anchorEl);
    syncPlayStateUI();
  };

  fxPads.forEach((pad) => {
    pad.addEventListener('click', () => selectAndFireFx(pad.dataset.fx, pad));
  });

  const centerBtn = document.getElementById('jog-center-btn');
  centerBtn.addEventListener('pointerdown', (e) => e.stopPropagation());
  centerBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    selectAndFireFx(engine.selectedFx, centerBtn);
  });

  // Turntable Scratch Interaction
  const jogWheel = document.getElementById('jog-wheel');
  const getAngleFromCenter = (clientX, clientY) => {
    const rect = jogWheel.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    return Math.atan2(clientY - cy, clientX - cx);
  };

  jogWheel.addEventListener('pointerdown', (e) => {
    if (e.target.closest('#jog-center-btn')) return;
    e.preventDefault();
    engine.init();
    if (!engine.isPlaying) engine.start();
    syncPlayStateUI();

    isScratching = true;
    jogWheel.setPointerCapture(e.pointerId);
    lastPointerAngle = getAngleFromCenter(e.clientX, e.clientY);
    lastPointerTime = performance.now();
    fxFlashBoost = 0.7;
  });

  jogWheel.addEventListener('pointermove', (e) => {
    if (!isScratching || !jogWheel.hasPointerCapture(e.pointerId)) return;
    const angle = getAngleFromCenter(e.clientX, e.clientY);
    const now = performance.now();
    let delta = angle - lastPointerAngle;
    if (delta > Math.PI) delta -= Math.PI * 2;
    if (delta < -Math.PI) delta += Math.PI * 2;

    const dt = Math.max(0.008, (now - lastPointerTime) / 1000);
    const angularVel = delta / dt;
    jogAngle += delta;
    lastPointerAngle = angle;
    lastPointerTime = now;
    fxFlashBoost = Math.min(1, Math.abs(angularVel) * 0.12);

    engine.scratch(angularVel);
    const dirLabel = angularVel < 0 ? 'REV' : 'FWD';
    showValueHud(`SCRATCH: ${engine.playbackRate.toFixed(2)}x ${dirLabel}`, jogWheel);
  });

  const endScratch = () => {
    if (!isScratching) return;
    isScratching = false;
    engine.releaseScratch();
  };
  jogWheel.addEventListener('pointerup', endScratch);
  jogWheel.addEventListener('pointercancel', endScratch);

  // REV (-) and FWD (+) Hold Buttons
  const bindNudge = (btn, mode) => {
    btn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      btn.setPointerCapture(e.pointerId);
      btn.classList.add('is-active');
      engine.setNudge(mode);
      fxFlashBoost = 0.85;
      showValueHud(mode === 'rev' ? 'PLATTER: REVERSE SPIN' : 'PLATTER: +1.24x FWD BOOST', btn);
      syncPlayStateUI();
    });
    const release = () => {
      if (!btn.classList.contains('is-active')) return;
      btn.classList.remove('is-active');
      engine.setNudge(null);
    };
    btn.addEventListener('pointerup', release);
    btn.addEventListener('pointercancel', release);
  };
  bindNudge(document.getElementById('btn-rev'), 'rev');
  bindNudge(document.getElementById('btn-fwd'), 'fwd');

  // Horizontal 20-Segment LED Slider (Remixer DJ Filter)
  setupHorizontalLedSlider('remixer-slider', engine.remixerSlider, (val, capEl) => {
    engine.init();
    engine.updateRemixerSlider(val);
    showValueHud(engine.getRemixerFilterReadout(), capEl);
  });

  // Custom MP3 / WAV File Upload & Drag-and-Drop onto Turntable
  setupMp3Deck(jogWheel);
}

function setupMp3Deck(jogWheel) {
  const fileInput = document.getElementById('mp3-file-input');
  const loadBtn = document.getElementById('btn-load-mp3');
  const trackPill = document.getElementById('loaded-track-pill');
  const trackNameEl = document.getElementById('loaded-track-name');
  const ejectBtn = document.getElementById('btn-eject-mp3');

  const handleAudioFile = async (file) => {
    if (!file) return;
    try {
      loadBtn.textContent = 'DECODING...';
      const title = await engine.loadCustomTrack(file);
      loadBtn.textContent = '+ CHANGE MP3';
      trackNameEl.textContent = title;
      trackPill.hidden = false;
      fxFlashBoost = 1.0;
      syncPlayStateUI();
      showValueHud(`DECK LOADED: ${title.toUpperCase()}`, jogWheel);
    } catch {
      loadBtn.textContent = '+ LOAD MP3 DECK';
      showValueHud('UNSUPPORTED AUDIO FILE', loadBtn);
    }
  };

  loadBtn.addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', () => {
    if (fileInput.files && fileInput.files[0]) {
      handleAudioFile(fileInput.files[0]);
      fileInput.value = '';
    }
  });

  ejectBtn.addEventListener('click', () => {
    engine.ejectCustomTrack();
    trackPill.hidden = true;
    loadBtn.textContent = '+ LOAD MP3 DECK';
    showValueHud('CUSTOM TRACK EJECTED', loadBtn);
  });

  // Window-wide Drag & Drop onto Console / Turntable
  let dragDepth = 0;
  window.addEventListener('dragenter', (e) => {
    if (e.dataTransfer && Array.from(e.dataTransfer.types).includes('Files')) {
      e.preventDefault();
      dragDepth += 1;
      document.body.classList.add('is-dragging-file');
      jogWheel.classList.add('is-dragover');
    }
  });

  window.addEventListener('dragover', (e) => {
    e.preventDefault();
  });

  window.addEventListener('dragleave', () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) {
      document.body.classList.remove('is-dragging-file');
      jogWheel.classList.remove('is-dragover');
    }
  });

  window.addEventListener('drop', (e) => {
    e.preventDefault();
    dragDepth = 0;
    document.body.classList.remove('is-dragging-file');
    jogWheel.classList.remove('is-dragover');
    const file = e.dataTransfer?.files?.[0];
    if (file) {
      handleAudioFile(file);
    }
  });
}

// ============================================================================
// 3. 8-STEP SEQUENCER
// ============================================================================

function setupSequencer() {
  const grid = document.getElementById('seq-grid');
  grid.innerHTML = '';
  const padEls = [];

  for (let i = 0; i < 8; i++) {
    const pad = document.createElement('button');
    pad.type = 'button';
    pad.className = 'seq-pad';
    pad.setAttribute('aria-label', `Sequencer Step ${i + 1}`);
    pad.innerHTML = `<span class="seq-pad-num">${i + 1}</span>`;

    pad.addEventListener('click', () => {
      engine.seqSteps[i] = !engine.seqSteps[i];
      refreshSeqPads();
      engine.previewSeqStep(i);
      if (!engine.isPlaying) {
        engine.start();
        syncPlayStateUI();
      }
    });

    grid.appendChild(pad);
    padEls.push(pad);
  }

  const refreshSeqPads = () => {
    padEls.forEach((pad, idx) => {
      const isPlayhead = idx === engine.currentSeqStep8;
      pad.classList.toggle('is-on', engine.seqSteps[idx]);
      pad.classList.toggle('is-playhead', isPlayhead);
    });
  };
  refreshSeqPads();

  engine.onStepChange = () => {
    refreshSeqPads();
  };

  const instBtns = document.querySelectorAll('.seq-inst-btn');
  instBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      engine.init();
      engine.seqInstrument = btn.dataset.inst;
      instBtns.forEach((b) => b.classList.toggle('is-active', b === btn));
      showValueHud(`SEQUENCER: ${btn.dataset.inst.toUpperCase()}`, btn);
      if (!engine.isPlaying) {
        engine.start();
        syncPlayStateUI();
      }
    });
  });

  setupHorizontalLedSlider('seq-slider', engine.seqSlider, (val, capEl) => {
    engine.init();
    engine.updateSeqSlider(val);
    showValueHud(engine.getSeqSliderReadout(), capEl);
  });

  return refreshSeqPads;
}

// ============================================================================
// SHARED HORIZONTAL 20-SEGMENT LED SLIDER BUILDER
// ============================================================================

function setupHorizontalLedSlider(elementId, initialVal, onChange) {
  const slider = document.getElementById(elementId);
  const cellsWrap = slider.querySelector('.horiz-led-cells');
  const cap = slider.querySelector('.horiz-fader-cap');
  cellsWrap.innerHTML = '';

  const cells = [];
  for (let i = 0; i < 20; i++) {
    const c = document.createElement('div');
    c.className = 'horiz-led-cell';
    cellsWrap.appendChild(c);
    cells.push(c);
  }

  let currentVal = initialVal;
  const render = (val) => {
    currentVal = Math.max(0, Math.min(1, val));
    const litCount = Math.round(currentVal * 20);
    cells.forEach((c, idx) => c.classList.toggle('is-lit', idx < litCount));
    cap.style.left = `${6 + currentVal * (slider.clientWidth - 12)}px`;
    if (slider.clientWidth === 0) {
      cap.style.left = `${currentVal * 100}%`;
    }
  };

  const updateFromClientX = (clientX) => {
    const rect = slider.getBoundingClientRect();
    if (rect.width <= 0) return;
    const norm = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    render(norm);
    onChange(norm, cap);
  };

  slider.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    slider.setPointerCapture(e.pointerId);
    updateFromClientX(e.clientX);
  });
  slider.addEventListener('pointermove', (e) => {
    if (slider.hasPointerCapture(e.pointerId)) {
      updateFromClientX(e.clientX);
    }
  });

  window.addEventListener('resize', () => render(currentVal));
  requestAnimationFrame(() => render(initialVal));

  return render;
}

// ============================================================================
// 4. EQUALIZER — 21-CRIMP COCA-COLA BOTTLE CAP KNOBS + 15-LED ARC
// ============================================================================

function buildBottleCapSvg(svgEl, uniqueId) {
  const cx = 100;
  const cy = 100;
  const teeth = 21;
  const outerR = 95;
  const innerCrimpR = 85;
  const pts = [];
  const totalSteps = teeth * 4;
  for (let i = 0; i < totalSteps; i++) {
    const a = (i / totalSteps) * Math.PI * 2;
    const wave = Math.cos(i * (Math.PI / 2));
    const r = (outerR + innerCrimpR) * 0.5 + wave * ((outerR - innerCrimpR) * 0.5);
    pts.push(`${(cx + Math.cos(a) * r).toFixed(2)},${(cy + Math.sin(a) * r).toFixed(2)}`);
  }

  svgEl.innerHTML = `
    <defs>
      <radialGradient id="cap-metal-${uniqueId}" cx="38%" cy="32%" r="68%">
        <stop offset="0%" stop-color="#ff5a45" />
        <stop offset="48%" stop-color="#e31c12" />
        <stop offset="85%" stop-color="#9c0d06" />
        <stop offset="100%" stop-color="#5e0703" />
      </radialGradient>
      <linearGradient id="cap-face-${uniqueId}" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="#ff4936" />
        <stop offset="30%" stop-color="#dc1910" />
        <stop offset="50%" stop-color="#ff523e" />
        <stop offset="72%" stop-color="#c9130a" />
        <stop offset="100%" stop-color="#8f0b05" />
      </linearGradient>
    </defs>
    <polygon points="${pts.join(' ')}" fill="url(#cap-metal-${uniqueId})" stroke="#490704" stroke-width="2" />
    <circle cx="100" cy="100" r="80" fill="none" stroke="rgba(255,195,180,0.42)" stroke-width="2.2" />
    <circle cx="100" cy="100" r="76" fill="url(#cap-face-${uniqueId})" stroke="#7c0a05" stroke-width="2" />
    <g opacity="0.14" clip-path="circle(74px at 100px 100px)">
      <rect x="15" y="35" width="170" height="12" transform="rotate(-24 100 100)" fill="#ffffff" />
      <rect x="15" y="68" width="170" height="9" transform="rotate(-24 100 100)" fill="#ffffff" />
      <rect x="15" y="98" width="170" height="14" transform="rotate(-24 100 100)" fill="#ffffff" />
      <rect x="15" y="132" width="170" height="10" transform="rotate(-24 100 100)" fill="#ffffff" />
    </g>
    <g color="#ffffff" transform="translate(100,100) rotate(32) translate(-70,-22)">
      <svg width="140" height="44" viewBox="0 0 306 96">
        <use href="#logo-cocacola" />
      </svg>
    </g>
  `;
}

function buildArcLeds(arcSvg) {
  arcSvg.innerHTML = '';
  const segCount = 15;
  const startDeg = -212;
  const endDeg = 32;
  const cx = 110;
  const cy = 116;
  const rInner = 80;
  const rOuter = 95;
  const segSpanDeg = (endDeg - startDeg) / segCount;
  const gapDeg = 3.6;

  const segEls = [];
  for (let i = 0; i < segCount; i++) {
    const a1 = ((startDeg + i * segSpanDeg + gapDeg / 2) * Math.PI) / 180;
    const a2 = ((startDeg + (i + 1) * segSpanDeg - gapDeg / 2) * Math.PI) / 180;

    const x1 = cx + Math.cos(a1) * rInner;
    const y1 = cy + Math.sin(a1) * rInner;
    const x2 = cx + Math.cos(a1) * rOuter;
    const y2 = cy + Math.sin(a1) * rOuter;
    const x3 = cx + Math.cos(a2) * rOuter;
    const y3 = cy + Math.sin(a2) * rOuter;
    const x4 = cx + Math.cos(a2) * rInner;
    const y4 = cy + Math.sin(a2) * rInner;

    const poly = document.createElementNS('http://www.w3.org/2000/svg', 'polygon');
    poly.setAttribute(
      'points',
      `${x1.toFixed(1)},${y1.toFixed(1)} ${x2.toFixed(1)},${y2.toFixed(1)} ${x3.toFixed(1)},${y3.toFixed(1)} ${x4.toFixed(1)},${y4.toFixed(1)}`
    );
    poly.setAttribute('class', 'arc-seg');
    arcSvg.appendChild(poly);
    segEls.push(poly);
  }
  return segEls;
}

function setupBottleCapKnob(elementId, initialVal, onChange) {
  const dial = document.getElementById(elementId);
  const arcSvg = dial.querySelector('.knob-led-arc');
  const rotor = dial.querySelector('.bottlecap-rotor');
  const capSvg = dial.querySelector('.bottlecap-svg');

  buildBottleCapSvg(capSvg, elementId);
  const segEls = buildArcLeds(arcSvg);

  let val = initialVal;
  let startY = 0;
  let startVal = initialVal;

  const render = (v) => {
    val = Math.max(0, Math.min(1, v));
    const lit = Math.round(val * segEls.length);
    segEls.forEach((s, idx) => s.classList.toggle('is-lit', idx < lit));
    const rotDeg = -130 + val * 260;
    rotor.style.transform = `rotate(${rotDeg}deg)`;
  };
  render(initialVal);

  dial.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    engine.init();
    dial.setPointerCapture(e.pointerId);
    startY = e.clientY;
    startVal = val;
    onChange(val, dial);
  });

  dial.addEventListener('pointermove', (e) => {
    if (!dial.hasPointerCapture(e.pointerId)) return;
    const dy = startY - e.clientY;
    const next = Math.max(0, Math.min(1, startVal + dy / 140));
    render(next);
    onChange(next, dial);
  });

  dial.addEventListener('dblclick', () => {
    render(0.5);
    onChange(0.5, dial);
  });

  dial.addEventListener('wheel', (e) => {
    e.preventDefault();
    const next = Math.max(0, Math.min(1, val - e.deltaY * 0.0018));
    render(next);
    onChange(next, dial);
  }, { passive: false });

  return render;
}

function setupEqualizer() {
  const eqPanel = document.querySelector('.panel-equalizer');
  const stompBtn = document.getElementById('btn-eq-toggle');

  const setBassUI = setupBottleCapKnob('knob-bass', engine.eqBass, (v, el) => {
    engine.eqBass = v;
    engine.updateEq();
    showValueHud(engine.getEqReadout('BASS', v), el);
  });

  const setTrebleUI = setupBottleCapKnob('knob-treble', engine.eqTreble, (v, el) => {
    engine.eqTreble = v;
    engine.updateEq();
    showValueHud(engine.getEqReadout('TREBLE', v), el);
  });

  stompBtn.addEventListener('click', () => {
    engine.init();
    engine.eqEnabled = !engine.eqEnabled;
    engine.updateEq();
    stompBtn.classList.toggle('is-on', engine.eqEnabled);
    stompBtn.setAttribute('aria-pressed', String(engine.eqEnabled));
    eqPanel.classList.toggle('eq-bypassed', !engine.eqEnabled);
    showValueHud(`EQUALIZER: ${engine.eqEnabled ? 'ACTIVE' : 'BYPASSED'}`, stompBtn);
  });

  return { setBassUI, setTrebleUI };
}

// ============================================================================
// 5. TRANSPORT, BPM, KEYBOARD SHORTCUTS & PUBLISH MODAL
// ============================================================================

function isTouchDevice() {
  return window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
}

function syncPlayStateUI() {
  document.body.classList.toggle('is-playing', engine.isPlaying);
  const label = document.getElementById('live-status-label');
  const touch = isTouchDevice();
  if (engine.isRecording) {
    label.textContent = 'RECORDING LIVE STUDIO MIX...';
  } else if (engine.isPlaying) {
    const deckSuffix = engine.customTrackName ? ' • MP3' : '';
    label.textContent = touch
      ? `LIVE ON AIR${deckSuffix} • TAP TO PAUSE`
      : `RECORDING • LIVE ON AIR${deckSuffix} (SPACE TO PAUSE)`;
  } else {
    if (touch) {
      label.textContent = engine.hasStartedOnce
        ? 'PAUSED • TAP TO RESUME'
        : 'TAP ANY CONTROL TO DROP BEAT';
    } else {
      label.textContent = engine.hasStartedOnce
        ? 'PAUSED • CLICK OR PRESS SPACE TO RESUME'
        : 'CLICK ANY CONTROL OR PRESS SPACE TO DROP BEAT';
    }
  }
}

function setupTransportAndPublish() {
  const btnRestart = document.getElementById('btn-restart');
  const btnPublish = document.getElementById('btn-publish');
  const btnLiveStatus = document.getElementById('btn-live-status');
  const waveScreen = document.getElementById('waveform-screen');

  btnRestart.addEventListener('click', () => {
    engine.restart();
    fxFlashBoost = 0.9;
    showValueHud('RESTARTED • BAR 1.1', btnRestart);
    syncPlayStateUI();
  });

  btnLiveStatus.addEventListener('click', () => {
    engine.togglePlay();
    syncPlayStateUI();
  });

  waveScreen.addEventListener('click', (e) => {
    if (e.target.closest('.bpm-interactive')) return;
    engine.togglePlay();
    syncPlayStateUI();
  });

  const adjustBpm = (delta, el) => {
    engine.init();
    engine.bpm = Math.max(88, Math.min(152, engine.bpm + delta));
    showValueHud(`TEMPO: ${engine.bpm} BPM`, el);
  };
  ['bpm-control-left', 'bpm-control-right'].forEach((id) => {
    const el = document.getElementById(id);
    let bpmStartY = 0;
    let bpmStartVal = 120;
    let bpmDragged = false;

    el.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      bpmStartY = e.clientY;
      bpmStartVal = engine.bpm;
      bpmDragged = false;
      el.setPointerCapture(e.pointerId);
    });

    el.addEventListener('pointermove', (e) => {
      if (!el.hasPointerCapture(e.pointerId)) return;
      const dy = bpmStartY - e.clientY;
      if (Math.abs(dy) >= 6) {
        bpmDragged = true;
        engine.init();
        engine.bpm = Math.max(88, Math.min(152, Math.round(bpmStartVal + dy / 5)));
        showValueHud(`TEMPO: ${engine.bpm} BPM`, el);
      }
    });

    el.addEventListener('click', (e) => {
      e.stopPropagation();
      if (bpmDragged) {
        bpmDragged = false;
        return;
      }
      const presets = [95, 105, 115, 120, 128, 138];
      const next = presets.find((p) => p > engine.bpm) || presets[0];
      engine.bpm = next;
      showValueHud(`TEMPO: ${engine.bpm} BPM`, el);
    });
    el.addEventListener('wheel', (e) => {
      e.preventDefault();
      e.stopPropagation();
      adjustBpm(e.deltaY < 0 ? 1 : -1, el);
    }, { passive: false });
  });

  window.addEventListener('keydown', (e) => {
    if (e.target.tagName === 'INPUT') return;
    if (e.code === 'Space') {
      e.preventDefault();
      engine.togglePlay();
      syncPlayStateUI();
    }
  });

  // PUBLISH MODAL
  const modal = document.getElementById('publish-modal');
  const closeModal = document.getElementById('btn-close-modal');
  const summaryEl = document.getElementById('mix-summary');
  const btnRecord = document.getElementById('btn-record-mix');
  const recLabel = document.getElementById('record-btn-label');
  const btnDownload = document.getElementById('btn-download-mix');
  const btnCopyPreset = document.getElementById('btn-copy-preset');
  const toastEl = document.getElementById('modal-toast');
  const trackInput = document.getElementById('dj-track-name');

  const openPublishModal = () => {
    const seqActive = engine.seqSteps
      .map((on, idx) => (on ? idx + 1 : null))
      .filter(Boolean)
      .join(', ') || 'None';

    summaryEl.innerHTML = `
      <div>DRUMS: <span>${engine.stems.drums.active ? engine.stems.drums.genre : 'MUTED'}</span></div>
      <div>BASS: <span>${engine.stems.bass.active ? engine.stems.bass.genre : 'MUTED'}</span></div>
      <div>CHORDS: <span>${engine.stems.chords.active ? engine.stems.chords.genre : 'MUTED'}</span></div>
      <div>MELODY: <span>${engine.stems.melody.active ? engine.stems.melody.genre : 'MUTED'}</span></div>
      <div>SEQUENCER: <span>${engine.seqInstrument.toUpperCase()} [${seqActive}]</span></div>
      <div>TEMPO &amp; DECK: <span>${engine.bpm} BPM • ${engine.customTrackName || engine.selectedFx.toUpperCase()}</span></div>
    `;
    toastEl.textContent = '';
    modal.hidden = false;
  };

  btnPublish.addEventListener('click', openPublishModal);
  closeModal.addEventListener('click', () => {
    modal.hidden = true;
  });
  modal.addEventListener('click', (e) => {
    if (e.target === modal) modal.hidden = true;
  });

  let recTimer = null;
  btnRecord.addEventListener('click', async () => {
    if (engine.isRecording) {
      clearInterval(recTimer);
      const blob = await engine.stopRecording();
      finishRecordingUI(blob);
      return;
    }

    btnDownload.hidden = true;
    const ok = engine.startRecording();
    syncPlayStateUI();
    if (!ok) {
      toastEl.textContent = 'Live audio recording is unavailable in this browser.';
      return;
    }

    btnRecord.classList.add('is-recording');
    let remaining = 8;
    recLabel.textContent = `STOP RECORDING (${remaining}s)...`;
    toastEl.textContent = 'Scratch, trigger FX, or tweak EQ while recording!';

    recTimer = setInterval(async () => {
      remaining -= 1;
      if (remaining <= 0) {
        clearInterval(recTimer);
        const blob = await engine.stopRecording();
        finishRecordingUI(blob);
      } else {
        recLabel.textContent = `STOP RECORDING (${remaining}s)...`;
      }
    }, 1000);
  });

  function finishRecordingUI(blob) {
    btnRecord.classList.remove('is-recording');
    recLabel.textContent = 'RECORD 8s LIVE AUDIO CLIP';
    syncPlayStateUI();
    if (blob) {
      const url = URL.createObjectURL(blob);
      const safeTitle = (trackInput.value || 'coca-cola-remix')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '');
      const ext = blob.type.includes('mp4') ? 'm4a' : 'webm';
      btnDownload.href = url;
      btnDownload.download = `${safeTitle || 'coca-cola-remix'}.${ext}`;
      btnDownload.hidden = false;
      toastEl.textContent = 'Mix captured! Click DOWNLOAD AUDIO MIX below to save your track.';
    }
  }

  btnCopyPreset.addEventListener('click', async () => {
    const preset = {
      b: engine.bpm,
      s: Object.fromEntries(
        Object.entries(engine.stems).map(([k, v]) => [k, [v.active ? 1 : 0, v.genre, Math.round(v.db)]])
      ),
      q: engine.seqSteps.map((x) => (x ? 1 : 0)),
      i: engine.seqInstrument,
      eb: Number(engine.eqBass.toFixed(2)),
      et: Number(engine.eqTreble.toFixed(2)),
    };
    const hash = `#remix=${encodeURIComponent(btoa(JSON.stringify(preset)))}`;
    window.history.replaceState(null, '', hash);
    try {
      await navigator.clipboard.writeText(window.location.href);
      toastEl.textContent = 'Shareable remix link copied to clipboard!';
    } catch {
      toastEl.textContent = 'Remix preset saved to page URL bar!';
    }
  });
}

function restorePresetFromHash(refreshSeqPads, eqSetters) {
  if (!window.location.hash.startsWith('#remix=')) return;
  try {
    const raw = atob(decodeURIComponent(window.location.hash.slice(7)));
    const p = JSON.parse(raw);
    if (p.b) engine.bpm = p.b;
    if (p.s) {
      for (const [k, arr] of Object.entries(p.s)) {
        if (engine.stems[k] && Array.isArray(arr)) {
          engine.stems[k].active = Boolean(arr[0]);
          engine.stems[k].genre = GENRE_WORDMARK[arr[1]] ? arr[1] : 'EDM';
          engine.stems[k].db = typeof arr[2] === 'number' ? arr[2] : -3;
          meterRefs[k]?.padBtn.classList.toggle('is-active', engine.stems[k].active);
          meterRefs[k]?.renderTumbler(0);
          meterRefs[k]?.positionFaderCap();
        }
      }
      syncMasterGenreButtons();
    }
    if (Array.isArray(p.q) && p.q.length === 8) {
      engine.seqSteps = p.q.map(Boolean);
      refreshSeqPads();
    }
    if (p.i) {
      engine.seqInstrument = p.i;
      document.querySelectorAll('.seq-inst-btn').forEach((b) => {
        b.classList.toggle('is-active', b.dataset.inst === p.i);
      });
    }
    if (typeof p.eb === 'number') {
      engine.eqBass = p.eb;
      eqSetters.setBassUI(p.eb);
    }
    if (typeof p.et === 'number') {
      engine.eqTreble = p.et;
      eqSetters.setTrebleUI(p.et);
    }
  } catch {
    // Ignore malformed hash
  }
}

// ============================================================================
// 6. 60FPS HARDWARE ANIMATION LOOP
// ============================================================================

function startRenderLoop() {
  const jogCanvas = document.getElementById('jog-canvas');
  const jogCtx = jogCanvas.getContext('2d');
  const waveCanvas = document.getElementById('waveform-canvas');
  const waveCtx = waveCanvas.getContext('2d');

  const beatL = document.getElementById('beat-left');
  const bpmL = document.getElementById('bpm-left');
  const timeL = document.getElementById('time-left');
  const beatR = document.getElementById('beat-right');
  const bpmR = document.getElementById('bpm-right');
  const timeR = document.getElementById('time-right');

  let lastFrame = performance.now();

  const frame = (now) => {
    const dt = Math.min(0.05, (now - lastFrame) / 1000);
    lastFrame = now;

    if (engine.isPlaying && !isScratching) {
      const dir = engine.reverseMode ? -1 : 1;
      jogAngle += dir * dt * 2.1 * engine.playbackRate;
    }
    fxFlashBoost = Math.max(0, fxFlashBoost - dt * 2.4);

    renderJogPlatter(jogCtx, jogCanvas.width, jogCanvas.height, jogAngle, fxFlashBoost);

    const showIdleSnapshot = !engine.hasStartedOnce && !engine.isPlaying;
    for (const cfg of STEM_CONFIG) {
      const ref = meterRefs[cfg.key];
      if (!ref) continue;

      let litL = 0;
      let litR = 0;
      if (showIdleSnapshot) {
        litL = ref.idleL;
        litR = ref.idleR;
      } else {
        const { left, right } = engine.getStemLevels(cfg.key);
        litL = Math.round(left * 24);
        litR = Math.round(right * 24);
      }

      for (let i = 0; i < 24; i++) {
        const fromBottom = 24 - i;
        const tier = fromBottom <= 9 ? 'lit-low' : fromBottom <= 15 ? 'lit-mid' : 'lit-high';
        ref.segsL[i].className = fromBottom <= litL ? `led-seg ${tier}` : 'led-seg';
        ref.segsR[i].className = fromBottom <= litR ? `led-seg ${tier}` : 'led-seg';
      }

      ref.peaks[0].classList.toggle('is-lit', litL >= 23);
      ref.peaks[1].classList.toggle('is-lit', litR >= 23);
    }

    const td = engine.getTransportDisplay();
    beatL.textContent = td.beat;
    bpmL.textContent = td.bpm;
    timeL.textContent = td.time;
    beatR.textContent = td.beat;
    bpmR.textContent = td.bpm;
    timeR.textContent = td.time;

    renderMasterWaveform(waveCtx, waveCanvas.width, waveCanvas.height, now);

    requestAnimationFrame(frame);
  };

  requestAnimationFrame(frame);
}

function renderJogPlatter(ctx, w, h, angle, flash) {
  const cx = w / 2;
  const cy = h / 2;
  const rMax = w * 0.49;

  ctx.clearRect(0, 0, w, h);

  const discGrad = ctx.createRadialGradient(cx, cy, rMax * 0.15, cx, cy, rMax);
  discGrad.addColorStop(0, '#5a1e1a');
  discGrad.addColorStop(0.55, '#3b2424');
  discGrad.addColorStop(0.88, '#281819');
  discGrad.addColorStop(1, '#181416');

  ctx.beginPath();
  ctx.arc(cx, cy, rMax, 0, Math.PI * 2);
  ctx.fillStyle = discGrad;
  ctx.fill();

  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(angle * 0.35);
  const sheen = ctx.createLinearGradient(-rMax, -rMax, rMax, rMax);
  sheen.addColorStop(0, 'rgba(255,255,255,0.03)');
  sheen.addColorStop(0.45, 'rgba(255,130,115,0.14)');
  sheen.addColorStop(0.5, 'rgba(255,220,210,0.2)');
  sheen.addColorStop(0.55, 'rgba(255,130,115,0.14)');
  sheen.addColorStop(1, 'rgba(0,0,0,0.08)');
  ctx.beginPath();
  ctx.arc(0, 0, rMax * 0.91, 0, Math.PI * 2);
  ctx.fillStyle = sheen;
  ctx.fill();
  ctx.restore();

  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(angle);
  for (let ring = 0; ring < 13; ring++) {
    const r = rMax * (0.37 + ring * 0.041);
    const count = 42 + ring * 6;
    ctx.fillStyle = ring % 2 === 0 ? 'rgba(22, 16, 18, 0.58)' : 'rgba(255, 165, 150, 0.14)';
    for (let k = 0; k < count; k++) {
      const a = (k / count) * Math.PI * 2;
      const px = Math.cos(a) * r;
      const py = Math.sin(a) * r;
      ctx.beginPath();
      ctx.arc(px, py, 2.0, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.restore();

  const outerRingR = rMax * 0.945;
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, outerRingR, 0, Math.PI * 2);
  ctx.strokeStyle = `rgba(255, 38, 8, ${0.58 + flash * 0.35})`;
  ctx.lineWidth = 14;
  ctx.shadowColor = '#ff2400';
  ctx.shadowBlur = 22 + flash * 16;
  ctx.stroke();
  ctx.restore();

  const outerLedCount = 64;
  for (let i = 0; i < outerLedCount; i++) {
    const a = (i / outerLedCount) * Math.PI * 2;
    const chase = 0.72 + 0.28 * Math.cos(a * 2 - angle * 2);
    const lx = cx + Math.cos(a) * outerRingR;
    const ly = cy + Math.sin(a) * outerRingR;

    ctx.save();
    ctx.translate(lx, ly);
    ctx.rotate(a);
    ctx.fillStyle = chase > 0.9
      ? 'rgba(255, 195, 150, 0.95)'
      : `rgba(255, 62, 18, ${0.82 * chase + flash * 0.18})`;
    ctx.fillRect(-3.6, -4.4, 7.2, 8.8);
    ctx.restore();
  }

  const innerRingR = rMax * 0.34;
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, innerRingR, 0, Math.PI * 2);
  ctx.strokeStyle = `rgba(255, 45, 12, ${0.62 + flash * 0.32})`;
  ctx.lineWidth = 10;
  ctx.shadowColor = '#ff2a00';
  ctx.shadowBlur = 16;
  ctx.stroke();
  ctx.restore();

  const innerLedCount = 28;
  for (let i = 0; i < innerLedCount; i++) {
    const a = (i / innerLedCount) * Math.PI * 2 - angle * 0.5;
    const lx = cx + Math.cos(a) * innerRingR;
    const ly = cy + Math.sin(a) * innerRingR;
    ctx.beginPath();
    ctx.arc(lx, ly, 3.2, 0, Math.PI * 2);
    ctx.fillStyle = '#ff7847';
    ctx.fill();
  }
}

function renderMasterWaveform(ctx, w, h, now) {
  ctx.clearRect(0, 0, w, h);
  const midY = h / 2;

  if (engine.isPlaying && engine.ctx) {
    engine.getMasterWaveform(timeDomainBuf);
    let peak = 0;
    for (let i = 0; i < timeDomainBuf.length; i++) {
      const v = Math.abs(timeDomainBuf[i] - 128) / 128;
      if (v > peak) peak = v;
    }
    for (let i = 0; i < WAVE_POINTS - 1; i++) {
      waveEnvelope[i] = waveEnvelope[i + 1];
    }
    waveEnvelope[WAVE_POINTS - 1] = Math.min(0.96, Math.max(0.06, peak * 1.35));
  }

  ctx.save();
  ctx.shadowColor = '#ff2200';
  ctx.shadowBlur = 12;
  drawSymmetricWavePath(ctx, w, midY, h * 0.44, now, 1.0);
  ctx.fillStyle = '#e52306';
  ctx.fill();
  ctx.restore();

  drawSymmetricWavePath(ctx, w, midY, h * 0.24, now, 0.65);
  const coreGrad = ctx.createLinearGradient(0, midY - h * 0.25, 0, midY + h * 0.25);
  coreGrad.addColorStop(0, '#ff4800');
  coreGrad.addColorStop(0.5, '#ff9824');
  coreGrad.addColorStop(1, '#ff4800');
  ctx.fillStyle = coreGrad;
  ctx.fill();

  ctx.beginPath();
  ctx.moveTo(0, midY);
  ctx.lineTo(w, midY);
  ctx.strokeStyle = 'rgba(40, 10, 8, 0.65)';
  ctx.lineWidth = 1.3;
  ctx.stroke();
}

function drawSymmetricWavePath(ctx, w, midY, maxAmp, now, detailScale) {
  ctx.beginPath();
  ctx.moveTo(0, midY);

  for (let i = 0; i < WAVE_POINTS; i++) {
    const x = (i / (WAVE_POINTS - 1)) * w;
    const taper = Math.sin((i / (WAVE_POINTS - 1)) * Math.PI);
    let amp = waveEnvelope[i] * (0.35 + 0.65 * taper);
    if (engine.isPlaying) {
      const sampleIdx = Math.floor((i / WAVE_POINTS) * timeDomainBuf.length);
      const liveOsc = Math.abs(timeDomainBuf[sampleIdx] - 128) / 128;
      amp = amp * 0.68 + liveOsc * 0.55 * detailScale;
    }
    const yOff = Math.max(1.2, amp * maxAmp);
    ctx.lineTo(x, midY - yOff);
  }

  for (let i = WAVE_POINTS - 1; i >= 0; i--) {
    const x = (i / (WAVE_POINTS - 1)) * w;
    const taper = Math.sin((i / (WAVE_POINTS - 1)) * Math.PI);
    let amp = waveEnvelope[i] * (0.35 + 0.65 * taper);
    if (engine.isPlaying) {
      const sampleIdx = Math.floor((i / WAVE_POINTS) * timeDomainBuf.length);
      const liveOsc = Math.abs(timeDomainBuf[sampleIdx] - 128) / 128;
      amp = amp * 0.68 + liveOsc * 0.55 * detailScale;
    }
    const yOff = Math.max(1.2, amp * maxAmp);
    ctx.lineTo(x, midY + yOff);
  }

  ctx.closePath();
}

// ============================================================================
// BOOTSTRAP CONSOLE
// ============================================================================

function initConsole() {
  buildTrackMixer();
  setupRemixer();
  const refreshSeqPads = setupSequencer();
  const eqSetters = setupEqualizer();
  setupTransportAndPublish();
  restorePresetFromHash(refreshSeqPads, eqSetters);
  syncPlayStateUI();

  // Keep faders, sliders, and bezel notches aligned on iPadOS orientation/Safari toolbar resize
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', () => {
      window.dispatchEvent(new Event('resize'));
    });
  }
  window.addEventListener('orientationchange', () => {
    setTimeout(() => window.dispatchEvent(new Event('resize')), 120);
  });

  // Unlock iPadOS / iOS Safari WebAudio cleanly on first touch
  const unlockTouchAudio = () => {
    if (engine.ctx && (engine.ctx.state === 'suspended' || engine.ctx.state === 'interrupted')) {
      engine.ctx.resume();
    }
  };
  window.addEventListener('touchend', unlockTouchAudio, { passive: true });

  if (window.less && window.less.pageLoadFinished) {
    window.less.pageLoadFinished.then(() => {
      window.dispatchEvent(new Event('resize'));
    });
  }
  startRenderLoop();
}

initConsole();

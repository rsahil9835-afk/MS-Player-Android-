(() => {
  const bridge = window.AndroidPlayer || null;
  const K = {
    favs: 'ms_lg_v8_favs',
    recent: 'ms_lg_v8_recent',
    lists: 'ms_lg_v8_lists',
    prefs: 'ms_lg_v81_prefs',
    eq: 'ms_lg_v8_eq'
  };

  const DEFAULT_PREFS = {
    theme: 'pearl',
    font: 'modern',
    primary: '',
    secondary: '',
    glow: '',
    alpha: 48,
    blur: 8,
    glowInt: 85,
    anim: true
  };

  const THEME_BARS = {
    pearl: ['#eceaf6', true],
    midnight: ['#080716', false],
    aqua: ['#e6f4f7', true],
    rose: ['#f6ecf1', true],
    gold: ['#0c0a09', false]
  };

  const EQ_PRESETS = {
    Flat:      [0, 0, 0, 0, 0],
    Bass:      [650, 420, 80, -80, 120],
    Vocal:     [-160, 120, 520, 380, 60],
    Pop:       [200, 320, 100, 260, 340],
    Rock:      [520, 240, -140, 300, 520],
    Jazz:      [340, 180, -80, 220, 380],
    Classical: [420, 240, -60, 260, 440],
    Club:      [720, 480, -120, 220, 420]
  };

  let songs = [];
  let currentId = '';
  let currentTab = 'lib';
  let libSub = 'all';
  let activePlaylist = '';
  let isPlaying = false;
  let shuffleOn = false;
  let repeatMode = 0; // 0=off, 1=all, 2=one
  let seeking = false;
  let speedIdx = 1;
  const SPEEDS = [0.75, 1.0, 1.25, 1.5, 2.0];
  let sleepTimer = null;
  let sleepMins = 0;
  let modalSongId = '';

  let favs = readJson(K.favs, []);
  let recent = readJson(K.recent, []);
  let playlists = readJson(K.lists, { 'Favorites Mix': [] });
  let prefs = Object.assign({}, DEFAULT_PREFS, readJson(K.prefs, {}));
  let eqState = readJson(K.eq, {
    enabled: true, preset: 'Flat', bands: [0, 0, 0, 0, 0], bass: 220, virt: 180
  });
  let eqInfo = { bands: 5, minMB: -1500, maxMB: 1500, freqs: [60, 230, 910, 3600, 14000] };

  function readJson(key, fallback) {
    try { const v = localStorage.getItem(key); return v ? JSON.parse(v) : fallback; } catch (e) { return fallback; }
  }
  function saveJson(key, val) {
    try { localStorage.setItem(key, JSON.stringify(val)); } catch (e) {}
  }
  function esc(s) {
    return String(s || '').replace(/[&<>"']/g, m => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[m]));
  }
  function hexToRgbStr(hex) {
    const clean = String(hex || '').replace('#', '');
    if (clean.length !== 6) return null;
    const n = parseInt(clean, 16);
    if (isNaN(n)) return null;
    return ((n >> 16) & 255) + ', ' + ((n >> 8) & 255) + ', ' + (n & 255);
  }
  function fmtTime(ms) {
    ms = Math.max(0, ms | 0);
    const s = Math.floor(ms / 1000);
    return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
  }
  function artUrl(id) { return 'https://msart.local/art?id=' + encodeURIComponent(id); }

  let toastTimer = null;
  function toast(msg) {
    const el = document.getElementById('toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2100);
  }

  /* ===== Splash Opening Animation ===== */
  let splashTimer = null;
  function runSplash() {
    clearInterval(splashTimer);
    const sp = document.getElementById('splash');
    const fill = document.getElementById('splashFill');
    const pct = document.getElementById('splashPct');
    sp.classList.remove('hide');
    let p = 0;
    fill.style.width = '0%';
    pct.textContent = '0%';
    splashTimer = setInterval(() => {
      p = Math.min(100, p + (p < 70 ? 12 : 10));
      fill.style.width = p + '%';
      pct.textContent = p + '%';
      if (p >= 100) {
        clearInterval(splashTimer);
        setTimeout(() => sp.classList.add('hide'), 220);
      }
    }, 135);
  }

  /* ===== Theme, Color & Font Customization ===== */
  function applyPrefs() {
    const safeBlur = Math.max(0, Math.min(16, Number(prefs.blur) || 0));
    prefs.blur = safeBlur;
    const b = document.body;
    b.className = 'theme-' + prefs.theme + ' font-' + prefs.font + (prefs.anim ? '' : ' anim-off');
    const r = document.documentElement.style;
    r.setProperty('--glass-a', (prefs.alpha / 100).toFixed(2));
    r.setProperty('--blur', safeBlur + 'px');
    r.setProperty('--glow-int', (prefs.glowInt / 100).toFixed(2));

    if (prefs.primary) {
      r.setProperty('--primary', prefs.primary);
      const rgb = hexToRgbStr(prefs.primary);
      if (rgb) r.setProperty('--primary-rgb', rgb);
    } else {
      r.removeProperty('--primary');
      r.removeProperty('--primary-rgb');
    }
    if (prefs.secondary) {
      r.setProperty('--secondary', prefs.secondary);
      const rgb = hexToRgbStr(prefs.secondary);
      if (rgb) r.setProperty('--secondary-rgb', rgb);
    } else {
      r.removeProperty('--secondary');
      r.removeProperty('--secondary-rgb');
    }
    if (prefs.glow) {
      r.setProperty('--glow', prefs.glow);
      const rgb = hexToRgbStr(prefs.glow);
      if (rgb) r.setProperty('--glow-rgb', rgb);
    } else {
      r.removeProperty('--glow');
      r.removeProperty('--glow-rgb');
    }

    document.getElementById('rangeAlpha').value = prefs.alpha;
    document.getElementById('valAlpha').textContent = prefs.alpha + '%';
    document.getElementById('rangeBlur').value = safeBlur;
    document.getElementById('valBlur').textContent = safeBlur + 'px';
    document.getElementById('rangeGlow').value = prefs.glowInt;
    document.getElementById('valGlow').textContent = prefs.glowInt + '%';
    document.getElementById('animToggle').textContent = prefs.anim ? 'ON' : 'OFF';

    document.querySelectorAll('.theme-chip').forEach(c => c.classList.toggle('on', c.dataset.theme === prefs.theme));
    document.querySelectorAll('.font-btn').forEach(c => c.classList.toggle('on', c.dataset.font === prefs.font));

    const tb = THEME_BARS[prefs.theme] || THEME_BARS.pearl;
    if (bridge && bridge.setThemeBars) bridge.setThemeBars(tb[0], tb[1]);
    saveJson(K.prefs, prefs);
  }

  /* ===== Songs & Library ===== */
  function loadSongs() {
    if (bridge) {
      const ok = bridge.hasPermission ? bridge.hasPermission() : true;
      document.getElementById('permCard').style.display = ok ? 'none' : 'block';
      try { songs = JSON.parse(bridge.getSongs() || '[]'); } catch (e) { songs = []; }
    }
    document.getElementById('songCount').textContent = songs.length + ' tracks · Offline';
    renderSongs();
  }

  function getFilteredSongs() {
    let arr = songs.slice();
    if (libSub === 'fav') {
      const set = new Set(favs);
      arr = arr.filter(s => set.has(s.id));
    } else if (libSub === 'recent') {
      const map = new Map(songs.map(s => [s.id, s]));
      arr = recent.map(id => map.get(id)).filter(Boolean);
    } else if (libSub === 'playlists') {
      if (!activePlaylist || !playlists[activePlaylist]) return [];
      const set = new Set(playlists[activePlaylist]);
      arr = arr.filter(s => set.has(s.id));
    }

    const q = document.getElementById('searchInput').value.trim().toLowerCase();
    if (q) {
      arr = arr.filter(s =>
        String(s.title || '').toLowerCase().includes(q) ||
        String(s.artist || '').toLowerCase().includes(q) ||
        String(s.album || '').toLowerCase().includes(q));
    }

    const sort = document.getElementById('sortSelect').value;
    if (libSub !== 'recent') {
      if (sort === 'title') arr.sort((a, b) => String(a.title).localeCompare(String(b.title)));
      else if (sort === 'artist') arr.sort((a, b) => String(a.artist).localeCompare(String(b.artist)));
      else if (sort === 'dur') arr.sort((a, b) => (b.duration || 0) - (a.duration || 0));
    }
    return arr;
  }

  function renderPlaylistBar() {
    const bar = document.getElementById('playlistBar');
    if (libSub !== 'playlists') { bar.style.display = 'none'; return; }
    bar.style.display = 'flex';
    const names = Object.keys(playlists);
    if (!activePlaylist && names.length) activePlaylist = names[0];
    bar.innerHTML = names.map(n =>
      '<button class="preset-pill ' + (n === activePlaylist ? 'on' : '') + '" data-pl="' + esc(n) + '">' + esc(n) + ' (' + playlists[n].length + ')</button>'
    ).join('') + '<button class="preset-pill" id="btnNewPlInline">+ New</button>';

    bar.querySelectorAll('[data-pl]').forEach(btn => {
      btn.onclick = () => { activePlaylist = btn.dataset.pl; renderPlaylistBar(); renderSongs(); };
    });
    const add = document.getElementById('btnNewPlInline');
    if (add) add.onclick = () => openPlaylistModal('');
  }

  function renderSongs() {
    const list = document.getElementById('songList');
    renderPlaylistBar();
    const arr = getFilteredSongs();
    const labels = { all: 'All Tracks', fav: 'Favorites', recent: 'Recently Played', playlists: activePlaylist || 'Playlists' };
    document.getElementById('subLabel').textContent = labels[libSub] + ' · ' + arr.length;

    if (!arr.length) {
      list.innerHTML = '<div class="empty-msg glass">' + (libSub === 'fav' ? 'Koi favorite song nahi hai. Heart icon dabakar add karein.' : 'Koi track nahi mila.') + '</div>';
      return;
    }

    const favSet = new Set(favs);
    list.innerHTML = arr.map(s => (
      '<div class="song-card glass ' + (s.id === currentId ? 'playing' : '') + '" data-id="' + esc(s.id) + '">' +
        '<div class="art-box">' +
          '<span>&#9835;</span>' +
          '<img loading="lazy" src="' + artUrl(s.id) + '" alt="" onerror="this.style.display=\'none\'">' +
        '</div>' +
        '<div class="s-meta">' +
          '<div class="s-title">' + esc(s.title) + '</div>' +
          '<div class="s-sub">' + esc(s.artist) + ' · ' + esc(s.fmt || 'AUDIO') + ' · ' + fmtTime(s.duration) + '</div>' +
        '</div>' +
        '<button class="icon-btn ' + (favSet.has(s.id) ? 'liked' : '') + '" data-fav="' + esc(s.id) + '">' + (favSet.has(s.id) ? '&#9829;' : '&#9825;') + '</button>' +
        '<button class="icon-btn" data-pladd="' + esc(s.id) + '">&#8942;</button>' +
      '</div>'
    )).join('');

    list.querySelectorAll('.song-card').forEach(card => {
      card.onclick = e => {
        if (e.target.closest('[data-fav]') || e.target.closest('[data-pladd]')) return;
        playSongById(card.dataset.id, true);
      };
    });
    list.querySelectorAll('[data-fav]').forEach(btn => {
      btn.onclick = () => toggleFav(btn.dataset.fav);
    });
    list.querySelectorAll('[data-pladd]').forEach(btn => {
      btn.onclick = () => openPlaylistModal(btn.dataset.pladd);
    });
  }

  /* ===== Playback ===== */
  function playSongById(id, openNow) {
    const s = songs.find(x => x.id === id);
    if (!s) return;
    currentId = id;
    if (bridge && bridge.play) bridge.play(id);

    recent = [id, ...recent.filter(x => x !== id)].slice(0, 30);
    saveJson(K.recent, recent);

    document.getElementById('npTitle').textContent = s.title;
    document.getElementById('npArtist').textContent = s.artist + ' · ' + (s.album || 'Local');
    document.getElementById('npMeta').textContent = (s.fmt || 'AUDIO') + ' · NATIVE HI-FI';
    document.getElementById('miniTitle').textContent = s.title;
    document.getElementById('miniArtist').textContent = s.artist;
    document.getElementById('heroKicker').textContent = 'Now Playing';
    document.getElementById('heroTitle').textContent = s.title;
    document.getElementById('heroDesc').textContent = s.artist + ' · ' + fmtTime(s.duration);

    const npImg = document.getElementById('npArtImg');
    const npFb = document.getElementById('npArtFallback');
    npFb.style.display = 'block';
    npImg.style.display = 'block';
    npImg.onload = () => { npFb.style.display = 'none'; };
    npImg.src = artUrl(id);

    const mArt = document.getElementById('miniArt');
    mArt.style.display = 'block';
    mArt.src = artUrl(id);

    updateFavButton();
    renderSongs();
    updateMini();
    if (openNow) switchTab('now');
  }

  window.togglePlay = function() {
    if (!currentId) {
      if (songs.length) playSongById(songs[0].id, false);
      return;
    }
    if (bridge && bridge.toggle) bridge.toggle();
  };

  function getQueue() {
    const filtered = getFilteredSongs();
    return filtered.length ? filtered : songs;
  }

  window.nextTrack = function() {
    const q = getQueue();
    if (!q.length) return;
    if (shuffleOn && q.length > 1) {
      let r = q[Math.floor(Math.random() * q.length)];
      if (r.id === currentId) r = q[(q.indexOf(r) + 1) % q.length];
      playSongById(r.id, false);
      return;
    }
    const i = q.findIndex(x => x.id === currentId);
    playSongById(q[(i + 1 + q.length) % q.length].id, false);
  };

  function prevTrack() {
    const q = getQueue();
    if (!q.length) return;
    const i = q.findIndex(x => x.id === currentId);
    playSongById(q[(i - 1 + q.length) % q.length].id, false);
  }

  window.onTrackEnd = () => {
    if (repeatMode === 2 && currentId) playSongById(currentId, false);
    else if (repeatMode === 1 || shuffleOn) window.nextTrack();
    else {
      const q = getQueue();
      const i = q.findIndex(x => x.id === currentId);
      if (i >= 0 && i < q.length - 1) playSongById(q[i + 1].id, false);
    }
  };
  window.onTrackError = () => toast('Track play nahi ho saka');
  window.onMediaNext = window.nextTrack;
  window.onMediaPrev = prevTrack;
  window.onPermissionUpdated = loadSongs;
  window.requestPerm = () => bridge && bridge.requestPermission && bridge.requestPermission();

  function toggleFav(id) {
    if (!id) return;
    const idx = favs.indexOf(id);
    if (idx >= 0) { favs.splice(idx, 1); toast('Favorites se hataya'); }
    else { favs.unshift(id); toast('Favorites me add hua'); }
    saveJson(K.favs, favs);
    updateFavButton();
    renderSongs();
  }
  function updateFavButton() {
    const b = document.getElementById('npFav');
    const liked = favs.includes(currentId);
    b.innerHTML = liked ? '&#9829;' : '&#9825;';
    b.classList.toggle('liked', liked);
  }

  /* ===== Equalizer ===== */
  function initEq() {
    if (bridge && bridge.getEqInfo) {
      try { eqInfo = JSON.parse(bridge.getEqInfo()); } catch (e) {}
    }
    const presetsEl = document.getElementById('eqPresets');
    presetsEl.innerHTML = Object.keys(EQ_PRESETS).map(name =>
      '<button class="preset-pill ' + (eqState.preset === name ? 'on' : '') + '" data-preset="' + name + '">' + name + '</button>'
    ).join('');
    presetsEl.querySelectorAll('[data-preset]').forEach(btn => {
      btn.onclick = () => {
        const name = btn.dataset.preset;
        eqState.preset = name;
        eqState.bands = EQ_PRESETS[name].slice();
        applyEqToNative();
        buildEqSliders();
        presetsEl.querySelectorAll('.preset-pill').forEach(x => x.classList.toggle('on', x.dataset.preset === name));
      };
    });

    const viz = document.getElementById('eqViz');
    viz.innerHTML = Array.from({ length: 12 }, () => '<div class="eq-vbar"></div>').join('');
    const npBars = document.getElementById('npBars');
    npBars.innerHTML = Array.from({ length: 16 }, () => '<div class="viz-bar"></div>').join('');

    document.getElementById('bassSlider').value = eqState.bass;
    document.getElementById('bassVal').textContent = Math.round(eqState.bass / 10) + '%';
    document.getElementById('virtSlider').value = eqState.virt;
    document.getElementById('virtVal').textContent = Math.round(eqState.virt / 10) + '%';
    document.getElementById('eqToggle').textContent = eqState.enabled ? 'ON' : 'OFF';

    buildEqSliders();
    applyEqToNative();
  }

  function buildEqSliders() {
    const host = document.getElementById('eqBands');
    const count = Math.min(5, (eqInfo.freqs && eqInfo.freqs.length) || 5);
    host.innerHTML = Array.from({ length: count }, (_, i) => {
      const hz = eqInfo.freqs[i] || 1000;
      const lbl = hz >= 1000 ? (hz / 1000).toFixed(hz % 1000 ? 1 : 0) + 'k' : hz + 'Hz';
      const val = eqState.bands[i] || 0;
      return (
        '<div class="band-col">' +
          '<span class="band-db" id="db' + i + '">' + (val / 100).toFixed(0) + 'dB</span>' +
          '<div class="v-slider-wrap">' +
            '<input type="range" min="' + eqInfo.minMB + '" max="' + eqInfo.maxMB + '" value="' + val + '" data-band="' + i + '">' +
          '</div>' +
          '<span class="band-hz">' + lbl + '</span>' +
        '</div>'
      );
    }).join('');

    host.querySelectorAll('[data-band]').forEach(inp => {
      inp.oninput = () => {
        const i = Number(inp.dataset.band);
        const v = Number(inp.value);
        eqState.bands[i] = v;
        eqState.preset = 'Custom';
        document.getElementById('db' + i).textContent = (v / 100).toFixed(0) + 'dB';
        document.querySelectorAll('#eqPresets .preset-pill').forEach(p => p.classList.remove('on'));
        if (bridge && bridge.setEqBand) bridge.setEqBand(i, v);
        saveJson(K.eq, eqState);
      };
    });
  }

  function applyEqToNative() {
    saveJson(K.eq, eqState);
    if (!bridge) return;
    if (bridge.setEqEnabled) bridge.setEqEnabled(eqState.enabled);
    if (bridge.setEqBand) eqState.bands.forEach((v, i) => bridge.setEqBand(i, v));
    if (bridge.setBass) bridge.setBass(eqState.bass);
    if (bridge.setVirtualizer) bridge.setVirtualizer(eqState.virt);
  }

  /* ===== Playlists Modal ===== */
  function openPlaylistModal(songId) {
    modalSongId = songId;
    document.getElementById('plModal').classList.add('open');
    renderModalPlaylists();
  }
  function renderModalPlaylists() {
    const body = document.getElementById('plModalBody');
    const names = Object.keys(playlists);
    body.innerHTML = names.map(n => {
      const has = modalSongId && playlists[n].includes(modalSongId);
      return (
        '<div class="song-card glass" style="padding:10px 14px">' +
          '<div class="s-meta"><div class="s-title">' + esc(n) + '</div><div class="s-sub">' + playlists[n].length + ' songs</div></div>' +
          (modalSongId ? '<button class="btn-pill ' + (has ? 'btn-secondary' : 'btn-primary') + '" style="padding:6px 12px;font-size:11px" data-tgl="' + esc(n) + '">' + (has ? 'Added' : 'Add') + '</button>' : '') +
          '<button class="icon-btn" data-del="' + esc(n) + '">&#10005;</button>' +
        '</div>'
      );
    }).join('');
    body.querySelectorAll('[data-tgl]').forEach(b => {
      b.onclick = () => {
        const n = b.dataset.tgl;
        const arr = playlists[n];
        const idx = arr.indexOf(modalSongId);
        if (idx >= 0) arr.splice(idx, 1); else arr.push(modalSongId);
        saveJson(K.lists, playlists);
        renderModalPlaylists();
        if (libSub === 'playlists') renderSongs();
      };
    });
    body.querySelectorAll('[data-del]').forEach(b => {
      b.onclick = () => {
        const n = b.dataset.del;
        delete playlists[n];
        if (activePlaylist === n) activePlaylist = Object.keys(playlists)[0] || '';
        saveJson(K.lists, playlists);
        renderModalPlaylists();
        if (libSub === 'playlists') renderSongs();
      };
    });
  }

  /* ===== Navigation ===== */
  window.switchTab = function(t) {
    currentTab = t;
    const map = { lib: 'viewLib', now: 'viewNow', eq: 'viewEq', studio: 'viewStudio' };
    Object.keys(map).forEach(k => document.getElementById(map[k]).classList.toggle('active', k === t));
    document.querySelectorAll('.dock-btn').forEach(b => b.classList.toggle('on', b.dataset.tab === t));
    updateMini();
    window.scrollTo({ top: 0, behavior: 'auto' });
  };
  function updateMini() {
    document.getElementById('mini').classList.toggle('show', currentTab !== 'now' && !!currentId);
  }
  window.handleBackPress = () => {
    const m = document.getElementById('plModal');
    if (m.classList.contains('open')) { m.classList.remove('open'); return 'handled'; }
    if (currentTab !== 'lib') { window.switchTab('lib'); return 'handled'; }
    return 'exit';
  };

  /* ===== Wire Events ===== */
  document.querySelectorAll('.dock-btn').forEach(b => b.onclick = () => window.switchTab(b.dataset.tab));
  document.getElementById('igBtnHeader').onclick = () => bridge && bridge.openInstagram && bridge.openInstagram();
  document.getElementById('btnIgCard').onclick = () => bridge && bridge.openInstagram && bridge.openInstagram();
  document.getElementById('heroBtnEq').onclick = () => window.switchTab('eq');
  document.getElementById('btnGoEq').onclick = () => window.switchTab('eq');
  document.getElementById('heroBtnPlay').onclick = () => {
    if (!songs.length) return toast('Pehle audio songs add karein');
    shuffleOn = true;
    document.getElementById('btnShuffle').classList.add('on');
    playSongById(songs[Math.floor(Math.random() * songs.length)].id, true);
  };
  document.getElementById('searchInput').oninput = renderSongs;
  document.getElementById('searchClear').onclick = () => {
    const inp = document.getElementById('searchInput');
    if (inp.value) { inp.value = ''; renderSongs(); } else inp.focus();
  };
  document.getElementById('sortSelect').onchange = renderSongs;

  document.querySelectorAll('.seg-btn').forEach(b => {
    b.onclick = () => {
      libSub = b.dataset.sub;
      document.querySelectorAll('.seg-btn').forEach(x => x.classList.toggle('on', x === b));
      renderSongs();
    };
  });

  document.getElementById('btnPlay').onclick = window.togglePlay;
  document.getElementById('btnNext').onclick = window.nextTrack;
  document.getElementById('btnPrev').onclick = prevTrack;
  document.getElementById('npFav').onclick = () => toggleFav(currentId);
  document.getElementById('btnShuffle').onclick = () => {
    shuffleOn = !shuffleOn;
    document.getElementById('btnShuffle').classList.toggle('on', shuffleOn);
    toast('Shuffle ' + (shuffleOn ? 'ON' : 'OFF'));
  };
  document.getElementById('btnRepeat').onclick = () => {
    repeatMode = (repeatMode + 1) % 3;
    const b = document.getElementById('btnRepeat');
    b.classList.toggle('on', repeatMode > 0);
    b.innerHTML = repeatMode === 2 ? '&#8635;1' : '&#8635;';
    toast(['Repeat OFF', 'Repeat All', 'Repeat One'][repeatMode]);
  };
  document.getElementById('btnSpeed').onclick = () => {
    speedIdx = (speedIdx + 1) % SPEEDS.length;
    const sp = SPEEDS[speedIdx];
    document.getElementById('btnSpeed').textContent = sp.toFixed(sp === 1 || sp === 2 ? 1 : 2).replace(/0$/, '') + 'x';
    if (bridge && bridge.setSpeed) bridge.setSpeed(sp);
    toast('Speed ' + sp + 'x');
  };
  document.getElementById('btnSleep').onclick = () => {
    const opts = [0, 10, 15, 30, 45, 60];
    sleepMins = opts[(opts.indexOf(sleepMins) + 1) % opts.length];
    clearTimeout(sleepTimer);
    document.getElementById('btnSleep').textContent = sleepMins ? sleepMins + 'm' : 'Sleep';
    if (sleepMins > 0) {
      sleepTimer = setTimeout(() => {
        bridge && bridge.pause && bridge.pause();
        toast('Sleep Timer ended');
        sleepMins = 0;
        document.getElementById('btnSleep').textContent = 'Sleep';
      }, sleepMins * 60000);
      toast('Sleep Timer: ' + sleepMins + ' min');
    } else toast('Sleep Timer OFF');
  };
  document.getElementById('btnAddPl').onclick = () => currentId && openPlaylistModal(currentId);
  document.getElementById('plModalClose').onclick = () => document.getElementById('plModal').classList.remove('open');
  document.getElementById('btnCreatePl').onclick = () => {
    const name = document.getElementById('newPlName').value.trim();
    if (!name) return;
    if (!playlists[name]) playlists[name] = modalSongId ? [modalSongId] : [];
    activePlaylist = name;
    document.getElementById('newPlName').value = '';
    saveJson(K.lists, playlists);
    renderModalPlaylists();
    if (libSub === 'playlists') renderSongs();
  };

  const seekBar = document.getElementById('seekBar');
  seekBar.oninput = () => { seeking = true; document.getElementById('tCur').textContent = fmtTime(Number(seekBar.value)); };
  seekBar.onchange = () => { bridge && bridge.seek && bridge.seek(Number(seekBar.value)); seeking = false; };

  document.getElementById('eqToggle').onclick = () => {
    eqState.enabled = !eqState.enabled;
    document.getElementById('eqToggle').textContent = eqState.enabled ? 'ON' : 'OFF';
    applyEqToNative();
  };
  document.getElementById('bassSlider').oninput = e => {
    eqState.bass = Number(e.target.value);
    document.getElementById('bassVal').textContent = Math.round(eqState.bass / 10) + '%';
    if (bridge && bridge.setBass) bridge.setBass(eqState.bass);
    saveJson(K.eq, eqState);
  };
  document.getElementById('virtSlider').oninput = e => {
    eqState.virt = Number(e.target.value);
    document.getElementById('virtVal').textContent = Math.round(eqState.virt / 10) + '%';
    if (bridge && bridge.setVirtualizer) bridge.setVirtualizer(eqState.virt);
    saveJson(K.eq, eqState);
  };
  document.getElementById('eqReset').onclick = () => {
    eqState.preset = 'Flat'; eqState.bands = [0, 0, 0, 0, 0]; eqState.bass = 0; eqState.virt = 0;
    document.getElementById('bassSlider').value = 0; document.getElementById('bassVal').textContent = '0%';
    document.getElementById('virtSlider').value = 0; document.getElementById('virtVal').textContent = '0%';
    applyEqToNative(); buildEqSliders(); toast('EQ Reset to Flat');
  };

  document.querySelectorAll('.theme-chip').forEach(c => {
    c.onclick = () => {
      prefs.theme = c.dataset.theme;
      prefs.primary = ''; prefs.secondary = ''; prefs.glow = '';
      if (prefs.theme === 'midnight' || prefs.theme === 'gold') prefs.alpha = 12;
      else prefs.alpha = 48;
      applyPrefs();
    };
  });
  document.querySelectorAll('.font-btn').forEach(b => b.onclick = () => { prefs.font = b.dataset.font; applyPrefs(); });
  document.getElementById('colPrimary').oninput = e => { prefs.primary = e.target.value; applyPrefs(); };
  document.getElementById('colSecondary').oninput = e => { prefs.secondary = e.target.value; applyPrefs(); };
  document.getElementById('colGlow').oninput = e => { prefs.glow = e.target.value; applyPrefs(); };
  document.getElementById('rangeAlpha').oninput = e => { prefs.alpha = Number(e.target.value); applyPrefs(); };
  document.getElementById('rangeBlur').oninput = e => { prefs.blur = Number(e.target.value); applyPrefs(); };
  document.getElementById('rangeGlow').oninput = e => { prefs.glowInt = Number(e.target.value); applyPrefs(); };
  document.getElementById('animToggle').onclick = () => { prefs.anim = !prefs.anim; applyPrefs(); };
  document.getElementById('btnReplay').onclick = runSplash;
  document.getElementById('btnRescan').onclick = () => { loadSongs(); toast('Library Rescanned'); };
  document.getElementById('btnResetTheme').onclick = () => { prefs = Object.assign({}, DEFAULT_PREFS); applyPrefs(); toast('Default Look Restored'); };

  /* ===== Live State & GPU-scaleY Visualizer Loop (paused when backgrounded) ===== */
  setInterval(() => {
    if (document.hidden) return;
    if (bridge && bridge.getState) {
      try {
        const st = JSON.parse(bridge.getState());
        isPlaying = !!st.playing;
        document.getElementById('btnPlay').innerHTML = isPlaying ? '&#10074;&#10074;' : '&#9654;';
        document.getElementById('miniPlay').innerHTML = isPlaying ? '&#10074;&#10074;' : '&#9654;';
        document.getElementById('npArtFrame').classList.toggle('active-glow', isPlaying);
        if (!seeking && st.dur > 0) {
          seekBar.max = st.dur;
          seekBar.value = st.pos;
          document.getElementById('tCur').textContent = fmtTime(st.pos);
          document.getElementById('tDur').textContent = fmtTime(st.dur);
        }
      } catch (e) {}
    }
    if (currentTab === 'now') {
      document.querySelectorAll('#npBars .viz-bar').forEach(b => {
        const sc = isPlaying ? (0.25 + Math.random() * 0.75) : 0.18;
        b.style.transform = 'scaleY(' + sc.toFixed(2) + ')';
      });
    } else if (currentTab === 'eq') {
      document.querySelectorAll('#eqViz .eq-vbar').forEach((b, i) => {
        const base = eqState.enabled ? 0.25 + Math.max(0, (eqState.bands[i % 5] || 0) / 1600) : 0.14;
        const sc = isPlaying ? Math.min(1.0, base + Math.random() * 0.55) : Math.min(1.0, base);
        b.style.transform = 'scaleY(' + sc.toFixed(2) + ')';
      });
    }
  }, 280);

  applyPrefs();
  initEq();
  loadSongs();
  runSplash();
})();

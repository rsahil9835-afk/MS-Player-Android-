(() => {
  const bridge = window.AndroidPlayer || null;
  const APP_NAME = 'MSPlayer';
  const AUDIUS_FALLBACK_HOSTS = [
    'https://discoveryprovider.audius.co',
    'https://discoveryprovider2.audius.co',
    'https://discoveryprovider3.audius.co'
  ];
  const GENRES = ['All', 'Electronic', 'Hip-Hop/Rap', 'Pop', 'Lo-Fi', 'Rock', 'R&B/Soul', 'Ambient'];

  const K = {
    favs: 'ms_lg_v8_favs',
    recent: 'ms_lg_v8_recent',
    lists: 'ms_lg_v8_lists',
    prefs: 'ms_lg_v81_prefs',
    eq: 'ms_lg_v8_eq',
    cloud: 'ms_lg_v82_cloud',
    jsonUrl: 'ms_lg_v82_jsonurl'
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

  let localSongs = [];
  let savedDownloads = [];
  let onlineTracks = [];
  let cloudTracks = readJson(K.cloud, []);
  let activeQueue = [];
  let currentTrack = null;
  let currentId = '';
  let currentTab = 'lib';
  let prevTab = 'lib';
  let libSub = 'all';
  let onlineSub = 'discover';
  let activeGenre = 'All';
  let activePlaylist = '';
  let audiusHost = '';
  let audiusHostIndex = 0;
  let dlProgressMap = {};
  let httpCallbacks = {};

  let isPlaying = false;
  let isBuffering = false;
  let isLive = false;
  let shuffleOn = false;
  let repeatMode = 0;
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
  function fmtBytes(b) {
    b = Number(b) || 0;
    if (b < 1024) return b + ' B';
    if (b < 1024 * 1024) return (b / 1024).toFixed(0) + ' KB';
    return (b / (1024 * 1024)).toFixed(1) + ' MB';
  }
  function getTrackArt(track) {
    if (!track) return '';
    if (track.source === 'local') return 'https://msart.local/art?id=' + encodeURIComponent(track.id);
    if (track.source === 'download' && track.hasLocalArt) return 'https://msart.local/offart?id=' + encodeURIComponent(track.id);
    if (track.artUrl) return track.artUrl;
    return '';
  }
  function isDownloaded(id) {
    return savedDownloads.some(d => d.id === id);
  }
  function getAllOfflineTracks() {
    const seen = new Set();
    const out = [];
    savedDownloads.forEach(d => {
      if (!seen.has(d.id)) { seen.add(d.id); out.push(d); }
    });
    localSongs.forEach(s => {
      if (!seen.has(s.id)) { seen.add(s.id); out.push(s); }
    });
    return out;
  }

  let toastTimer = null;
  function toast(msg) {
    const el = document.getElementById('toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2300);
  }

  /* ===== Native HTTP Helper (CORS-free via Java HttpURLConnection) ===== */
  function nativeGetJson(url, cb) {
    if (!bridge || !bridge.httpGetAsync) {
      cb({ ok: false, error: 'Native bridge unavailable' });
      return;
    }
    const reqId = bridge.httpGetAsync(url);
    httpCallbacks[reqId] = cb;
  }
  window.onNativeHttp = (reqId) => {
    const cb = httpCallbacks[reqId];
    delete httpCallbacks[reqId];
    if (!cb || !bridge || !bridge.takeHttpResult) return;
    let res = { ok: false, error: 'Empty response' };
    try { res = JSON.parse(bridge.takeHttpResult(reqId) || '{}'); } catch (e) {}
    cb(res);
  };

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
    document.body.className = 'theme-' + prefs.theme + ' font-' + prefs.font + (prefs.anim ? '' : ' anim-off');
    const r = document.documentElement.style;
    r.setProperty('--glass-a', (prefs.alpha / 100).toFixed(2));
    r.setProperty('--blur', safeBlur + 'px');
    r.setProperty('--glow-int', (prefs.glowInt / 100).toFixed(2));

    if (prefs.primary) {
      r.setProperty('--primary', prefs.primary);
      const rgb = hexToRgbStr(prefs.primary);
      if (rgb) r.setProperty('--primary-rgb', rgb);
    } else { r.removeProperty('--primary'); r.removeProperty('--primary-rgb'); }

    if (prefs.secondary) {
      r.setProperty('--secondary', prefs.secondary);
      const rgb = hexToRgbStr(prefs.secondary);
      if (rgb) r.setProperty('--secondary-rgb', rgb);
    } else { r.removeProperty('--secondary'); r.removeProperty('--secondary-rgb'); }

    if (prefs.glow) {
      r.setProperty('--glow', prefs.glow);
      const rgb = hexToRgbStr(prefs.glow);
      if (rgb) r.setProperty('--glow-rgb', rgb);
    } else { r.removeProperty('--glow'); r.removeProperty('--glow-rgb'); }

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

  /* ===== Load Local Songs & Saved Offline Downloads ===== */
  function loadDownloads() {
    if (bridge && bridge.getDownloads) {
      try { savedDownloads = JSON.parse(bridge.getDownloads() || '[]'); } catch (e) { savedDownloads = []; }
    }
    const totalBytes = savedDownloads.reduce((sum, x) => sum + (Number(x.sizeBytes) || 0), 0);
    document.getElementById('savedBadgeCount').textContent = savedDownloads.length + ' saved';
    document.getElementById('storageUsedLabel').textContent = fmtBytes(totalBytes);
    document.getElementById('storageMeta').textContent = savedDownloads.length + ' songs saved inside app for zero-data offline playback.';
    updateCounts();
  }
  function loadSongs() {
    if (bridge) {
      const ok = bridge.hasPermission ? bridge.hasPermission() : true;
      document.getElementById('permCard').style.display = ok ? 'none' : 'block';
      try { localSongs = JSON.parse(bridge.getSongs() || '[]'); } catch (e) { localSongs = []; }
    }
    loadDownloads();
    renderSongs();
  }
  function updateCounts() {
    document.getElementById('songCount').textContent = localSongs.length + ' local · ' + savedDownloads.length + ' saved';
  }

  /* ===== Library Filtering & Rendering ===== */
  function getFilteredSongs() {
    let arr = [];
    if (libSub === 'downloads') {
      arr = savedDownloads.slice();
    } else if (libSub === 'fav') {
      const all = getAllOfflineTracks();
      const set = new Set(favs);
      arr = all.filter(s => set.has(s.id));
    } else if (libSub === 'recent') {
      const map = new Map(getAllOfflineTracks().map(s => [s.id, s]));
      arr = recent.map(id => map.get(id) || onlineTracks.find(t => t.id === id) || cloudTracks.find(t => t.id === id)).filter(Boolean);
    } else if (libSub === 'playlists') {
      if (!activePlaylist || !playlists[activePlaylist]) return [];
      const set = new Set(playlists[activePlaylist]);
      arr = getAllOfflineTracks().filter(s => set.has(s.id));
    } else {
      arr = localSongs.slice();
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
    const labels = {
      all: 'Phone Songs',
      downloads: 'Saved Offline',
      fav: 'Favorites',
      recent: 'Recently Played',
      playlists: activePlaylist || 'Playlists'
    };
    document.getElementById('subLabel').textContent = labels[libSub] + ' · ' + arr.length;

    if (!arr.length) {
      const msg = libSub === 'downloads'
        ? 'Abhi koi online song download nahi hua. Online tab me jaakar save icon dabayein.'
        : (libSub === 'fav' ? 'Koi favorite song nahi hai. Heart icon dabakar add karein.' : 'Koi track nahi mila.');
      list.innerHTML = '<div class="empty-msg glass">' + msg + '</div>';
      return;
    }

    const favSet = new Set(favs);
    list.innerHTML = arr.map(s => {
      const art = getTrackArt(s);
      const isDl = s.source === 'download';
      const badge = isDl ? '<span class="badge-mini saved">Offline</span>' : (s.source === 'online' || s.source === 'cloud' ? '<span class="badge-mini stream">Online</span>' : '');
      const extraBtn = isDl
        ? '<button class="icon-btn" data-deloff="' + esc(s.id) + '" title="Delete">&#10005;</button>'
        : '<button class="icon-btn" data-pladd="' + esc(s.id) + '">&#8942;</button>';
      const subText = isDl
        ? esc(s.artist) + ' · ' + fmtBytes(s.sizeBytes) + (s.duration ? ' · ' + fmtTime(s.duration) : '')
        : esc(s.artist) + ' · ' + esc(s.fmt || 'AUDIO') + (s.duration ? ' · ' + fmtTime(s.duration) : '');
      return (
        '<div class="song-card glass ' + (s.id === currentId ? 'playing' : '') + '" data-id="' + esc(s.id) + '">' +
          '<div class="art-box">' +
            '<span>&#9835;</span>' +
            (art ? '<img loading="lazy" src="' + esc(art) + '" alt="" onerror="this.style.display=\'none\'">' : '') +
          '</div>' +
          '<div class="s-meta">' +
            '<div class="s-title">' + esc(s.title) + badge + '</div>' +
            '<div class="s-sub">' + subText + '</div>' +
          '</div>' +
          '<button class="icon-btn ' + (favSet.has(s.id) ? 'liked' : '') + '" data-fav="' + esc(s.id) + '">' + (favSet.has(s.id) ? '&#9829;' : '&#9825;') + '</button>' +
          extraBtn +
        '</div>'
      );
    }).join('');

    list.querySelectorAll('.song-card').forEach(card => {
      card.onclick = e => {
        if (e.target.closest('[data-fav]') || e.target.closest('[data-pladd]') || e.target.closest('[data-deloff]')) return;
        const tr = arr.find(x => x.id === card.dataset.id);
        if (tr) { activeQueue = arr.slice(); playTrack(tr, true); }
      };
    });
    list.querySelectorAll('[data-fav]').forEach(btn => { btn.onclick = () => toggleFav(btn.dataset.fav); });
    list.querySelectorAll('[data-pladd]').forEach(btn => { btn.onclick = () => openPlaylistModal(btn.dataset.pladd); });
    list.querySelectorAll('[data-deloff]').forEach(btn => {
      btn.onclick = () => {
        if (bridge && bridge.deleteDownload) bridge.deleteDownload(btn.dataset.deloff);
        loadDownloads();
        renderSongs();
        renderOnlineList();
        renderCloudList();
        updateNpDownloadBtn();
        toast('Offline download delete ho gaya');
      };
    });
  }

  /* ===== Online Discovery (Audius Open Catalog) ===== */
  function setOnlineStatus(text, mode) {
    const dot = document.getElementById('onlineDot');
    dot.className = 'status-dot' + (mode === 'off' ? ' off' : (mode === 'load' ? ' load' : ''));
    document.getElementById('onlineStatusText').textContent = text;
  }

  function renderGenres() {
    const row = document.getElementById('genreRow');
    row.innerHTML = GENRES.map(g =>
      '<button class="preset-pill ' + (g === activeGenre ? 'on' : '') + '" data-genre="' + esc(g) + '">' + esc(g) + '</button>'
    ).join('');
    row.querySelectorAll('[data-genre]').forEach(b => {
      b.onclick = () => {
        activeGenre = b.dataset.genre;
        document.getElementById('onlineSearchInput').value = '';
        renderGenres();
        fetchAudiusTrending();
      };
    });
  }

  function resolveAudiusHost(cb) {
    if (audiusHost) { cb(audiusHost); return; }
    if (bridge && bridge.isOnline && !bridge.isOnline()) {
      setOnlineStatus('Internet off hai — Saved tab sunein', 'off');
      cb('');
      return;
    }
    setOnlineStatus('Connecting to Audius network...', 'load');
    nativeGetJson('https://api.audius.co', res => {
      if (res.ok && res.body) {
        try {
          const parsed = JSON.parse(res.body);
          if (parsed && Array.isArray(parsed.data) && parsed.data.length > 0) {
            audiusHost = String(parsed.data[0]).replace(/\/+$/, '');
            cb(audiusHost);
            return;
          }
        } catch (e) {}
      }
      audiusHost = AUDIUS_FALLBACK_HOSTS[audiusHostIndex % AUDIUS_FALLBACK_HOSTS.length];
      audiusHostIndex++;
      cb(audiusHost);
    });
  }

  function normalizeAudiusTracks(data, host) {
    if (!Array.isArray(data)) return [];
    return data.filter(t => t && t.id && t.title).map(t => {
      const artObj = t.artwork || {};
      const art = artObj['480x480'] || artObj['150x150'] || artObj['1000x1000'] || '';
      const userObj = t.user || {};
      const isDl = Boolean(t.is_downloadable || t.downloadable);
      const id = 'aud_' + String(t.id);
      const streamUrl = host + '/v1/tracks/' + encodeURIComponent(t.id) + '/stream?app_name=' + APP_NAME;
      const dlUrl = host + '/v1/tracks/' + encodeURIComponent(t.id) + '/download?app_name=' + APP_NAME;
      return {
        id: id,
        rawId: String(t.id),
        title: String(t.title),
        artist: String(userObj.name || userObj.handle || 'Independent Artist'),
        album: String(t.genre || 'Audius Open Catalog'),
        duration: (Number(t.duration) || 0) * 1000,
        fmt: 'MP3',
        artUrl: art,
        streamUrl: streamUrl,
        downloadUrl: dlUrl,
        downloadable: isDl,
        source: 'online'
      };
    });
  }

  function fetchAudiusTrending(retryCount) {
    retryCount = retryCount || 0;
    document.getElementById('onlineListLabel').textContent = activeGenre === 'All' ? 'India Hits + Trending' : ('India & ' + activeGenre);
    setOnlineStatus('Loading Indian songs first...', 'load');

    let indiaTracks = [];
    let audiusList = [];
    let done = 0;

    function renderMergedTrending() {
      done++;
      onlineTracks = indiaTracks.concat(audiusList);
      if (onlineTracks.length > 0) {
        setOnlineStatus('India First · ' + onlineTracks.length + ' tracks ready', 'ok');
        renderOnlineList();
      } else if (done >= 2) {
        setOnlineStatus('Server slow — Refresh try karein', 'off');
        renderOnlineList('Tracks load nahi hue. Refresh dabayein.');
      }
    }

    const qIndia = activeGenre === 'All' ? 'arijit bollywood hindi punjabi hits' : (activeGenre + ' hindi india');
    const inUrl = 'https://itunes.apple.com/search?term=' + encodeURIComponent(qIndia) + '&country=IN&media=music&entity=song&limit=25';
    nativeGetJson(inUrl, res => {
      if (res.ok && res.body) {
        try { indiaTracks = normalizeITunesTracks(JSON.parse(res.body).results); } catch (e) {}
      }
      renderMergedTrending();
    });

    resolveAudiusHost(host => {
      if (!host) { renderMergedTrending(); return; }
      let url = host + '/v1/tracks/trending?app_name=' + APP_NAME + '&limit=20';
      if (activeGenre && activeGenre !== 'All') url += '&genre=' + encodeURIComponent(activeGenre);
      nativeGetJson(url, res => {
        if (res.ok && res.body) {
          try { audiusList = normalizeAudiusTracks(JSON.parse(res.body).data, host); } catch (e) {}
        }
        renderMergedTrending();
      });
    });
  }

  function normalizeITunesTracks(results) {
    if (!Array.isArray(results)) return [];
    return results.filter(t => t && t.previewUrl).map(t => ({
      id: 'itunes_' + t.trackId,
      title: String(t.trackName || 'Untitled'),
      artist: String(t.artistName || 'Unknown Artist'),
      album: String(t.collectionName || 'iTunes India'),
      duration: t.trackTimeMillis || 30000,
      fmt: '30S',
      streamUrl: t.previewUrl,
      downloadUrl: t.previewUrl,
      downloadable: true,
      artUrl: String(t.artworkUrl100 || '').replace('100x100bb', '600x600bb'),
      source: 'online',
      provider: 'itunes'
    }));
  }

  function searchAudius(query) {
    const q = String(query || '').trim();
    if (!q) { fetchAudiusTrending(); return; }
    document.getElementById('onlineListLabel').textContent = 'India + Search: ' + q;
    setOnlineStatus('Searching India first "' + q + '"...', 'load');

    let itunesResults = [];
    let audiusResults = [];
    let doneCount = 0;

    function finishOne() {
      doneCount++;
      const combined = itunesResults.concat(audiusResults);
      onlineTracks = combined;
      if (doneCount < 2) {
        if (combined.length > 0) {
          setOnlineStatus('Found ' + combined.length + ' tracks (India first)', 'load');
          renderOnlineList();
        }
        return;
      }
      if (combined.length > 0) {
        setOnlineStatus('Found ' + combined.length + ' tracks (iTunes IN + Audius)', 'ok');
        renderOnlineList();
      } else {
        setOnlineStatus('No tracks found', 'off');
        renderOnlineList('Is naam ka koi track nahi mila.');
      }
    }

    const itunesUrl = 'https://itunes.apple.com/search?term=' + encodeURIComponent(q) + '&country=IN&media=music&entity=song&limit=25';
    nativeGetJson(itunesUrl, res => {
      if (res.ok && res.body) {
        try { itunesResults = normalizeITunesTracks(JSON.parse(res.body).results); } catch (e) {}
      }
      finishOne();
    });

    resolveAudiusHost(host => {
      if (!host) { finishOne(); return; }
      const url = host + '/v1/tracks/search?query=' + encodeURIComponent(q) + '&app_name=' + APP_NAME + '&limit=15';
      nativeGetJson(url, res => {
        if (res.ok && res.body) {
          try { audiusResults = normalizeAudiusTracks(JSON.parse(res.body).data, host); } catch (e) {}
        }
        finishOne();
      });
    });
  }

  function renderOnlineCardHtml(s, favSet) {
    const saved = isDownloaded(s.id);
    const pr = dlProgressMap[s.id];
    const art = getTrackArt(s);
    let dlBtn = '';
    if (saved) {
      dlBtn = '<button class="dl-btn saved" data-dl="' + esc(s.id) + '" title="Saved Offline">&#10003;</button>';
    } else if (pr && (pr.status === 'downloading' || pr.status === 'queued')) {
      dlBtn = '<button class="dl-btn busy" data-dl="' + esc(s.id) + '">' + (pr.pct > 0 ? pr.pct + '%' : '...') + '</button>';
    } else if (s.downloadable) {
      dlBtn = '<button class="dl-btn" data-dl="' + esc(s.id) + '" title="Download Offline">&#8595;</button>';
    } else {
      dlBtn = '<button class="dl-btn locked" data-dl="' + esc(s.id) + '" title="Stream Only">&#128274;</button>';
    }
    const badge = saved ? '<span class="badge-mini saved">Saved</span>'
      : (s.downloadable ? '<span class="badge-mini">DL OK</span>' : '<span class="badge-mini stream">Stream</span>');
    const progHtml = (pr && pr.status === 'downloading')
      ? '<div class="dl-prog-wrap"><div class="dl-prog-bar" style="width:' + (pr.pct || 5) + '%"></div></div>' : '';

    return (
      '<div class="song-card glass ' + (s.id === currentId ? 'playing' : '') + '" data-id="' + esc(s.id) + '">' +
        '<div class="art-box">' +
          '<span>&#9835;</span>' +
          (art ? '<img loading="lazy" src="' + esc(art) + '" alt="" onerror="this.style.display=\'none\'">' : '') +
        '</div>' +
        '<div class="s-meta">' +
          '<div class="s-title">' + esc(s.title) + badge + '</div>' +
          '<div class="s-sub">' + esc(s.artist) + (s.duration ? ' · ' + fmtTime(s.duration) : ' · Stream') + '</div>' +
          progHtml +
        '</div>' +
        '<button class="icon-btn ' + (favSet.has(s.id) ? 'liked' : '') + '" data-fav="' + esc(s.id) + '">' + (favSet.has(s.id) ? '&#9829;' : '&#9825;') + '</button>' +
        dlBtn +
      '</div>'
    );
  }

  function renderOnlineList(emptyMsg) {
    const host = document.getElementById('onlineList');
    if (!onlineTracks.length) {
      host.innerHTML = '<div class="empty-msg glass">' + esc(emptyMsg || 'Loading online catalog...') + '</div>';
      return;
    }
    const favSet = new Set(favs);
    host.innerHTML = onlineTracks.map(s => renderOnlineCardHtml(s, favSet)).join('');
    wireOnlineCards(host, onlineTracks);
  }

  function renderCloudList() {
    const host = document.getElementById('cloudList');
    if (!cloudTracks.length) {
      host.innerHTML = '<div class="empty-msg glass">Abhi koi MP3 link ya Live Radio add nahi hai. Upar direct link ya JSON playlist paste karein.</div>';
      return;
    }
    const favSet = new Set(favs);
    host.innerHTML = cloudTracks.map(s => renderOnlineCardHtml(s, favSet)).join('');
    wireOnlineCards(host, cloudTracks);
  }

  function wireOnlineCards(host, arr) {
    host.querySelectorAll('.song-card').forEach(card => {
      card.onclick = e => {
        if (e.target.closest('[data-fav]') || e.target.closest('[data-dl]')) return;
        const tr = arr.find(x => x.id === card.dataset.id);
        if (tr) { activeQueue = arr.slice(); playTrack(tr, true); }
      };
    });
    host.querySelectorAll('[data-fav]').forEach(b => { b.onclick = () => toggleFav(b.dataset.fav); });
    host.querySelectorAll('[data-dl]').forEach(b => {
      b.onclick = () => {
        const tr = arr.find(x => x.id === b.dataset.dl);
        if (tr) triggerDownload(tr);
      };
    });
  }

  function triggerDownload(tr) {
    if (!tr) return;
    if (tr.source === 'local') { toast('Yeh song pehle se phone me hai'); return; }
    if (isDownloaded(tr.id)) {
      toast('Already Saved Offline — Library > Saved me sunein');
      return;
    }
    if (!tr.downloadable) {
      toast('Is artist ne offline download band rakha hai — online free sunein');
      return;
    }
    if (!bridge || !bridge.downloadTrack) { toast('Download bridge unavailable'); return; }
    const url = tr.downloadUrl || tr.streamUrl;
    if (!url) { toast('Download link missing'); return; }
    const ok = bridge.downloadTrack(
      tr.id, tr.title, tr.artist, tr.album || 'MS Offline',
      Math.round(tr.duration || 0), url, tr.artUrl || ''
    );
    if (ok) {
      dlProgressMap[tr.id] = { id: tr.id, status: 'downloading', pct: 1 };
      toast('Downloading offline: ' + tr.title);
      renderOnlineList();
      renderCloudList();
      updateNpDownloadBtn();
    } else {
      toast('Internet off hai ya download shuru nahi hua');
    }
  }

  window.onDownloadDone = () => {
    loadDownloads();
    renderSongs();
    renderOnlineList();
    renderCloudList();
    updateNpDownloadBtn();
    toast('Offline save ho gaya! Zero data playback ready.');
  };
  window.onDownloadError = () => {
    toast('Download failed — internet check karein');
    renderOnlineList();
    renderCloudList();
    updateNpDownloadBtn();
  };

  /* ===== Playback ===== */
  function playTrack(tr, openNow) {
    if (!tr) return;
    currentTrack = tr;
    currentId = tr.id;

    if (tr.source === 'download' || isDownloaded(tr.id)) {
      if (bridge && bridge.playDownload) bridge.playDownload(tr.id);
    } else if (tr.source === 'online' || tr.source === 'cloud') {
      if (bridge && bridge.playUrl) bridge.playUrl(tr.streamUrl, tr.id);
    } else {
      if (bridge && bridge.play) bridge.play(tr.id);
    }

    recent = [tr.id, ...recent.filter(x => x !== tr.id)].slice(0, 30);
    saveJson(K.recent, recent);

    document.getElementById('npTitle').textContent = tr.title;
    document.getElementById('npArtist').textContent = tr.artist + ' · ' + (tr.album || 'MS Player');
    const srcTag = isDownloaded(tr.id) ? 'SAVED OFFLINE' : (tr.source === 'online' ? 'ONLINE · AUDIUS' : (tr.source === 'cloud' ? 'CLOUD STREAM' : (tr.fmt || 'LOCAL') + ' · HI-FI'));
    document.getElementById('npMeta').textContent = srcTag;
    document.getElementById('npBadge').textContent = (tr.source === 'online' || tr.source === 'cloud') && !isDownloaded(tr.id) ? 'Streaming' : 'Now Playing';
    document.getElementById('miniTitle').textContent = tr.title;
    document.getElementById('miniArtist').textContent = tr.artist;
    document.getElementById('heroKicker').textContent = isDownloaded(tr.id) ? 'Offline Saved' : (tr.source === 'online' ? 'Streaming Online' : 'Now Playing');
    document.getElementById('heroTitle').textContent = tr.title;
    document.getElementById('heroDesc').textContent = tr.artist + (tr.duration ? ' · ' + fmtTime(tr.duration) : '');

    const art = getTrackArt(tr);
    const npImg = document.getElementById('npArtImg');
    const npFb = document.getElementById('npArtFallback');
    const mArt = document.getElementById('miniArt');
    if (art) {
      npFb.style.display = 'block';
      npImg.style.display = 'block';
      npImg.onload = () => { npFb.style.display = 'none'; };
      npImg.src = art;
      mArt.style.display = 'block';
      mArt.src = art;
    } else {
      npImg.style.display = 'none';
      npFb.style.display = 'block';
      mArt.style.display = 'none';
    }

    updateFavButton();
    updateNpDownloadBtn();
    renderSongs();
    if (currentTab === 'online') { renderOnlineList(); renderCloudList(); }
    updateMini();
    if (openNow) switchTab('now');
  }

  function updateNpDownloadBtn() {
    const b = document.getElementById('btnNpDownload');
    if (!currentTrack || currentTrack.source === 'local') {
      b.textContent = 'Local';
      b.style.opacity = '0.55';
      return;
    }
    b.style.opacity = '1';
    if (isDownloaded(currentTrack.id)) {
      b.textContent = 'Saved';
    } else if (dlProgressMap[currentTrack.id] && dlProgressMap[currentTrack.id].status === 'downloading') {
      b.textContent = (dlProgressMap[currentTrack.id].pct || 0) + '%';
    } else if (!currentTrack.downloadable) {
      b.textContent = 'Stream';
      b.style.opacity = '0.65';
    } else {
      b.textContent = 'Save';
    }
  }

  window.togglePlay = function() {
    if (!currentId) {
      const q = getActiveQueue();
      if (q.length) playTrack(q[0], false);
      return;
    }
    if (bridge && bridge.toggle) bridge.toggle();
  };

  function getActiveQueue() {
    if (activeQueue && activeQueue.length) return activeQueue;
    const f = getFilteredSongs();
    if (f.length) return f;
    return getAllOfflineTracks();
  }

  window.nextTrack = function() {
    const q = getActiveQueue();
    if (!q.length) return;
    if (shuffleOn && q.length > 1) {
      let r = q[Math.floor(Math.random() * q.length)];
      if (r.id === currentId) r = q[(q.indexOf(r) + 1) % q.length];
      playTrack(r, false);
      return;
    }
    const i = q.findIndex(x => x.id === currentId);
    playTrack(q[(i + 1 + q.length) % q.length], false);
  };

  function prevTrack() {
    const q = getActiveQueue();
    if (!q.length) return;
    const i = q.findIndex(x => x.id === currentId);
    playTrack(q[(i - 1 + q.length) % q.length], false);
  }

  window.onTrackEnd = () => {
    if (repeatMode === 2 && currentTrack) playTrack(currentTrack, false);
    else if (repeatMode === 1 || shuffleOn) window.nextTrack();
    else {
      const q = getActiveQueue();
      const i = q.findIndex(x => x.id === currentId);
      if (i >= 0 && i < q.length - 1) playTrack(q[i + 1], false);
    }
  };
  window.onTrackError = (msg) => toast(msg || 'Track play nahi ho saka — link/internet check karein');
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
    if (currentTab === 'online') { renderOnlineList(); renderCloudList(); }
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

    document.getElementById('eqViz').innerHTML = Array.from({ length: 12 }, () => '<div class="eq-vbar"></div>').join('');
    document.getElementById('npBars').innerHTML = Array.from({ length: 16 }, () => '<div class="viz-bar"></div>').join('');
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
          '<div class="v-slider-wrap"><input type="range" min="' + eqInfo.minMB + '" max="' + eqInfo.maxMB + '" value="' + val + '" data-band="' + i + '"></div>' +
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
    if (t !== 'now') prevTab = t;
    currentTab = t;
    const map = { lib: 'viewLib', online: 'viewOnline', now: 'viewNow', eq: 'viewEq', studio: 'viewStudio' };
    Object.keys(map).forEach(k => document.getElementById(map[k]).classList.toggle('active', k === t));
    document.querySelectorAll('.dock-btn').forEach(b => b.classList.toggle('on', b.dataset.tab === t));
    updateMini();
    if (t === 'online' && onlineSub === 'discover' && !onlineTracks.length) {
      fetchAudiusTrending();
    }
    if (t === 'studio') loadDownloads();
    window.scrollTo({ top: 0, behavior: 'auto' });
  };
  function updateMini() {
    document.getElementById('mini').classList.toggle('show', currentTab !== 'now' && !!currentId);
  }
  window.handleBackPress = () => {
    const m = document.getElementById('plModal');
    if (m.classList.contains('open')) { m.classList.remove('open'); return 'handled'; }
    if (currentTab === 'now') { window.switchTab(prevTab || 'lib'); return 'handled'; }
    if (currentTab !== 'lib') { window.switchTab('lib'); return 'handled'; }
    return 'exit';
  };

  /* ===== Cloud MP3 / Live Radio / JSON Import ===== */
  function addCloudTrack() {
    const title = document.getElementById('cloudTitle').value.trim();
    const artist = document.getElementById('cloudArtist').value.trim() || 'Online Stream';
    const url = document.getElementById('cloudUrl').value.trim();
    if (!title || !url || !/^https?:\/\//i.test(url)) {
      toast('Sahi naam aur https:// MP3/Radio URL daalein');
      return;
    }
    const id = 'cld_' + Date.now();
    const isLikelyMp3 = /\.(mp3|m4a|wav|ogg|flac)(\?|$)/i.test(url);
    cloudTracks.unshift({
      id: id, title: title, artist: artist, album: isLikelyMp3 ? 'Cloud MP3' : 'Live Stream',
      duration: 0, fmt: isLikelyMp3 ? 'MP3' : 'LIVE', artUrl: '',
      streamUrl: url, downloadUrl: url, downloadable: isLikelyMp3, source: 'cloud'
    });
    saveJson(K.cloud, cloudTracks);
    document.getElementById('cloudTitle').value = '';
    document.getElementById('cloudArtist').value = '';
    document.getElementById('cloudUrl').value = '';
    renderCloudList();
    toast('Link add ho gaya!');
  }

  function loadCloudJsonPlaylist() {
    const url = document.getElementById('jsonUrlInput').value.trim();
    if (!/^https?:\/\//i.test(url)) { toast('Valid https:// JSON URL daalein'); return; }
    saveJson(K.jsonUrl, url);
    toast('Playlist loading...');
    nativeGetJson(url, res => {
      if (!res.ok || !res.body) { toast('JSON playlist load nahi hui'); return; }
      try {
        const parsed = JSON.parse(res.body);
        const list = Array.isArray(parsed) ? parsed : (parsed.tracks || parsed.data || []);
        if (!Array.isArray(list) || !list.length) { toast('JSON me songs nahi mile'); return; }
        let added = 0;
        list.forEach((item, idx) => {
          const su = String(item.url || item.streamUrl || '').trim();
          if (!/^https?:\/\//i.test(su)) return;
          const id = 'js_' + String(item.id || (Date.now() + '_' + idx));
          if (cloudTracks.some(x => x.streamUrl === su)) return;
          cloudTracks.push({
            id: id,
            title: String(item.title || ('Track ' + (idx + 1))),
            artist: String(item.artist || 'Cloud Playlist'),
            album: String(item.album || 'Cloud'),
            duration: Number(item.duration || 0) * (Number(item.duration || 0) < 1000 ? 1000 : 1),
            fmt: 'MP3',
            artUrl: String(item.artwork || item.artUrl || ''),
            streamUrl: su,
            downloadUrl: String(item.downloadUrl || su),
            downloadable: item.downloadable !== false,
            source: 'cloud'
          });
          added++;
        });
        saveJson(K.cloud, cloudTracks);
        renderCloudList();
        toast(added + ' songs playlist se add hue!');
      } catch (e) {
        toast('Invalid JSON format');
      }
    });
  }

  /* ===== Wire Events ===== */
  document.querySelectorAll('.dock-btn').forEach(b => b.onclick = () => window.switchTab(b.dataset.tab));
  document.getElementById('npBackBtn').onclick = () => window.switchTab(prevTab || 'lib');
  document.getElementById('igBtnHeader').onclick = () => bridge && bridge.openInstagram && bridge.openInstagram();
  document.getElementById('btnIgCard').onclick = () => bridge && bridge.openInstagram && bridge.openInstagram();
  document.getElementById('heroBtnOnline').onclick = () => window.switchTab('online');
  document.getElementById('btnGoEq').onclick = () => window.switchTab('eq');
  document.getElementById('btnNpDownload').onclick = () => currentTrack && triggerDownload(currentTrack);
  document.getElementById('heroBtnPlay').onclick = () => {
    const all = getAllOfflineTracks();
    if (!all.length) { window.switchTab('online'); toast('Online tab se gaane sunein ya save karein'); return; }
    shuffleOn = true;
    document.getElementById('btnShuffle').classList.add('on');
    activeQueue = all;
    playTrack(all[Math.floor(Math.random() * all.length)], true);
  };
  document.getElementById('searchInput').oninput = renderSongs;
  document.getElementById('searchClear').onclick = () => {
    const inp = document.getElementById('searchInput');
    if (inp.value) { inp.value = ''; renderSongs(); } else inp.focus();
  };
  document.getElementById('sortSelect').onchange = renderSongs;

  document.querySelectorAll('#segTabs .seg-btn').forEach(b => {
    b.onclick = () => {
      libSub = b.dataset.sub;
      document.querySelectorAll('#segTabs .seg-btn').forEach(x => x.classList.toggle('on', x === b));
      loadDownloads();
      renderSongs();
    };
  });

  document.querySelectorAll('#onlineSegTabs .seg-btn').forEach(b => {
    b.onclick = () => {
      onlineSub = b.dataset.osub;
      document.querySelectorAll('#onlineSegTabs .seg-btn').forEach(x => x.classList.toggle('on', x === b));
      document.getElementById('onlineDiscoverPane').style.display = onlineSub === 'discover' ? 'block' : 'none';
      document.getElementById('onlineCloudPane').style.display = onlineSub === 'cloud' ? 'block' : 'none';
      if (onlineSub === 'cloud') renderCloudList();
    };
  });

  document.getElementById('btnRefreshOnline').onclick = () => {
    audiusHost = '';
    const q = document.getElementById('onlineSearchInput').value.trim();
    if (q) searchAudius(q); else fetchAudiusTrending();
  };
  document.getElementById('onlineSearchBtn').onclick = () => searchAudius(document.getElementById('onlineSearchInput').value);
  document.getElementById('onlineSearchInput').onkeydown = e => { if (e.key === 'Enter') searchAudius(e.target.value); };

  document.getElementById('btnAddCloudTrack').onclick = addCloudTrack;
  document.getElementById('btnImportJsonToggle').onclick = () => {
    const c = document.getElementById('jsonImportCard');
    c.style.display = c.style.display === 'none' ? 'block' : 'none';
  };
  document.getElementById('btnLoadJsonUrl').onclick = loadCloudJsonPlaylist;
  document.getElementById('btnClearCloud').onclick = () => {
    cloudTracks = [];
    saveJson(K.cloud, cloudTracks);
    renderCloudList();
    toast('Online links clear ho gaye');
  };

  document.getElementById('btnOpenSaved').onclick = () => {
    libSub = 'downloads';
    document.querySelectorAll('#segTabs .seg-btn').forEach(x => x.classList.toggle('on', x.dataset.sub === 'downloads'));
    loadDownloads();
    renderSongs();
    window.switchTab('lib');
  };
  document.getElementById('btnClearDownloads').onclick = () => {
    if (bridge && bridge.clearAllDownloads) bridge.clearAllDownloads();
    dlProgressMap = {};
    loadDownloads();
    renderSongs();
    renderOnlineList();
    renderCloudList();
    updateNpDownloadBtn();
    toast('All offline downloads cleared');
  };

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
  seekBar.oninput = () => { seeking = true; if (!isLive) document.getElementById('tCur').textContent = fmtTime(Number(seekBar.value)); };
  seekBar.onchange = () => { if (!isLive && bridge && bridge.seek) bridge.seek(Number(seekBar.value)); seeking = false; };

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
      prefs.alpha = (prefs.theme === 'midnight' || prefs.theme === 'gold') ? 12 : 48;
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

  /* ===== Live State, Buffer, Downloads & Visualizer Loop ===== */
  let dlPollTick = 0;
  setInterval(() => {
    if (document.hidden) return;
    if (bridge && bridge.getState) {
      try {
        const st = JSON.parse(bridge.getState());
        isPlaying = !!st.playing;
        isBuffering = !!st.buffering;
        isLive = !!st.live;
        document.getElementById('btnPlay').innerHTML = isBuffering ? '&#8230;' : (isPlaying ? '&#10074;&#10074;' : '&#9654;');
        document.getElementById('miniPlay').innerHTML = isBuffering ? '&#8230;' : (isPlaying ? '&#10074;&#10074;' : '&#9654;');
        document.getElementById('npArtFrame').classList.toggle('active-glow', isPlaying);

        const bufLine = document.getElementById('bufLine');
        bufLine.style.display = st.online ? 'block' : 'none';
        if (st.online) document.getElementById('bufFill').style.width = Math.max(0, Math.min(100, st.bufPct || 0)) + '%';

        if (isLive) {
          document.getElementById('tCur').innerHTML = '<span class="live-pill">LIVE</span>';
          document.getElementById('tDur').textContent = fmtTime(st.pos);
          seekBar.disabled = true;
        } else {
          seekBar.disabled = false;
          if (!seeking && st.dur > 0) {
            seekBar.max = st.dur;
            seekBar.value = st.pos;
            document.getElementById('tCur').textContent = fmtTime(st.pos);
            document.getElementById('tDur').textContent = fmtTime(st.dur);
          }
        }
      } catch (e) {}
    }

    dlPollTick++;
    if (dlPollTick % 3 === 0 && bridge && bridge.getDownloadsProgress) {
      try {
        const list = JSON.parse(bridge.getDownloadsProgress() || '[]');
        let anyActive = false;
        dlProgressMap = {};
        list.forEach(p => {
          dlProgressMap[p.id] = p;
          if (p.status === 'downloading' || p.status === 'queued') anyActive = true;
        });
        if (anyActive) {
          updateNpDownloadBtn();
          if (currentTab === 'online') {
            if (onlineSub === 'discover') renderOnlineList(); else renderCloudList();
          }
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

  const savedJsonUrl = readJson(K.jsonUrl, '');
  if (savedJsonUrl) document.getElementById('jsonUrlInput').value = savedJsonUrl;

  applyPrefs();
  initEq();
  renderGenres();
  loadSongs();
  runSplash();
})();

/* MS_FULL_TRACK_PREFER */
(function(){if(typeof window!=="undefined")window.__MS_PREFER_FULL_AUDIO=true;})();


/* MS_SKIP_30S_PREVIEWS */
(function(){
  if (typeof window === 'undefined') return;
  function isPreviewTrack(t){
    if (!t) return false;
    var u = String(t.url || t.streamUrl || t.previewUrl || t.audio || '').toLowerCase();
    var dur = Number(t.duration || t.durationMs || 0);
    var prov = String(t.provider || t.source || '').toLowerCase();
    if (u.indexOf('mzstatic.com') !== -1 || u.indexOf('itunes.apple.com') !== -1) return true;
    if (prov.indexOf('itunes') !== -1 && dur > 0 && dur <= 35000) return true;
    return false;
  }
  window.__msFilterFullTracks = function(list){
    if (!Array.isArray(list)) return list;
    var full = list.filter(function(t){ return !isPreviewTrack(t); });
    return full.length ? full : list;
  };
})();


/* MS_FORCE_FULL_STREAM_HOOK */
(function(){
  if (typeof window === 'undefined') return;
  window.__msIs30sPreview = function(t){
    if (!t) return false;
    var u = String(t.url || t.streamUrl || t.previewUrl || t.audio || '').toLowerCase();
    var p = String(t.provider || t.source || '').toLowerCase();
    return u.indexOf('mzstatic.com') !== -1 || u.indexOf('itunes.apple.com') !== -1 || (p.indexOf('itunes') !== -1 && (!t.duration || Number(t.duration) <= 35000));
  };
})();


/* MS_INDIA_FIRST_FULL_ORDER */
(function(){
  if (typeof window === 'undefined') return;
  var IND_RE = /(hindi|bollywood|india|indian|arijit|pritam|shreya|neha|jubin|badshah|honey|diljit|sidhu|punjabi|desi|lofi|remix|sufi|tamil|telugu|bhojpuri|kesariya|tum hi ho|heeriye|chaleya|channa)/i;
  function isPreview(t){
    if (!t) return false;
    var u = String(t.url || t.streamUrl || t.previewUrl || t.audio || '').toLowerCase();
    var p = String(t.provider || t.source || '').toLowerCase();
    return u.indexOf('mzstatic.com') !== -1 || u.indexOf('itunes.apple.com') !== -1 || p.indexOf('itunes') !== -1;
  }
  function scoreTrack(t){
    if (!t) return 999;
    var txt = [t.title, t.artist, t.album, t.genre, t.tag].filter(Boolean).join(' ');
    var isInd = IND_RE.test(txt);
    var prev = isPreview(t);
    if (isInd && !prev) return 0;
    if (!prev) return 1;
    if (isInd) return 2;
    return 3;
  }
  window.__msIndiaFirst = function(arr){
    if (!Array.isArray(arr)) return arr;
    var fullOnly = arr.filter(function(t){ return !isPreview(t); });
    var base = fullOnly.length ? fullOnly : arr.slice();
    return base.slice().sort(function(a, b){ return scoreTrack(a) - scoreTrack(b); });
  };
})();


/* MS_SLOWED_REVERB_INDIA_FIRST */
(function(){
  if (typeof window === 'undefined') return;
  var RE_SLOW = /(slowed|reverb|lofi|lo-fi|ambient|chill|nightcore)/i;
  var RE_IND  = /(hindi|bollywood|india|indian|arijit|pritam|shreya|jubin|punjabi|desi|sufi|kesariya|tum hi ho|heeriye|chaleya)/i;
  function isPreview(t){
    if (!t) return false;
    var u = String(t.url || t.streamUrl || t.previewUrl || t.audio || '').toLowerCase();
    var p = String(t.provider || t.source || '').toLowerCase();
    return u.indexOf('mzstatic.com') !== -1 || u.indexOf('itunes.apple.com') !== -1 || p.indexOf('itunes') !== -1;
  }
  function rankTrack(t){
    if (!t) return 999;
    var txt = [t.title, t.artist, t.album, t.genre, t.tag].filter(Boolean).join(' ');
    var prev = isPreview(t);
    var ind = RE_IND.test(txt);
    var slow = RE_SLOW.test(txt);
    if (!prev && ind && slow) return 0;
    if (!prev && slow) return 1;
    if (!prev && ind) return 2;
    if (!prev) return 3;
    return 9;
  }
  window.__msSlowedIndiaFirst = function(arr){
    if (!Array.isArray(arr)) return arr;
    var full = arr.filter(function(t){ return !isPreview(t); });
    var base = full.length ? full : arr.slice();
    return base.slice().sort(function(a, b){ return rankTrack(a) - rankTrack(b); });
  };
})();


/* MS_MULTI_FULL_SOURCES_INDIA_FIRST */
(function(){
  if (typeof window === 'undefined') return;
  var SLOW_RE = /(slowed|reverb|lofi|lo-fi|chill|ambient|nightcore)/i;
  var IND_RE  = /(hindi|bollywood|india|indian|arijit|pritam|shreya|jubin|punjabi|desi|sufi|kesariya|tum hi ho|heeriye|chaleya)/i;
  function isPreview(t){
    if (!t) return false;
    var u = String(t.url || t.streamUrl || t.previewUrl || t.audio || '').toLowerCase();
    var p = String(t.provider || t.source || '').toLowerCase();
    return u.indexOf('mzstatic.com') !== -1 || u.indexOf('itunes.apple.com') !== -1 || p.indexOf('itunes') !== -1;
  }
  function score(t){
    if (!t) return 999;
    var txt = [t.title, t.artist, t.album, t.genre, t.tag].filter(Boolean).join(' ');
    var prev = isPreview(t);
    var ind = IND_RE.test(txt);
    var slow = SLOW_RE.test(txt);
    if (!prev && ind && slow) return 0;
    if (!prev && slow) return 1;
    if (!prev && ind) return 2;
    if (!prev) return 3;
    return 9;
  }
  window.__msMergeFullSources = function(arr){
    if (!Array.isArray(arr)) return arr;
    var full = arr.filter(function(t){ return !isPreview(t); });
    var base = full.length ? full : arr.slice();
    return base.slice().sort(function(a, b){ return score(a) - score(b); });
  };
  function fetchArchiveSlowed(){
    if (window.__msArchiveLoaded || typeof fetch !== 'function') return;
    window.__msArchiveLoaded = true;
    var q = encodeURIComponent('(hindi OR bollywood OR indian OR lofi) AND (slowed OR reverb OR remix) AND mediatype:audio');
    var url = 'https://archive.org/advancedsearch.php?q=' + q + '&fl[]=identifier,title,creator&rows=25&page=1&output=json';
    fetch(url, { cache: 'no-store' })
      .then(function(r){ return r.json(); })
      .then(function(j){
        var docs = (j && j.response && Array.isArray(j.response.docs)) ? j.response.docs : [];
        if (!docs.length || typeof onlineTracks === 'undefined' || !Array.isArray(onlineTracks)) return;
        var extra = docs.map(function(d){
          var id = String(d.identifier || '');
          return {
            id: 'ia_' + id,
            title: String(d.title || id || 'Slowed Track'),
            artist: String(d.creator || 'Archive Full Audio'),
            album: 'India Slowed Reverb',
            provider: 'archive',
            source: 'online',
            url: 'https://archive.org/download/' + encodeURIComponent(id) + '/' + encodeURIComponent(id) + '.mp3'
          };
        });
        var seen = new Set(onlineTracks.map(function(t){ return t && t.id; }));
        extra.forEach(function(t){ if (t.id && !seen.has(t.id)) onlineTracks.unshift(t); });
        onlineTracks = window.__msMergeFullSources(onlineTracks);
        if (typeof renderOnline === 'function') { try { renderOnline(); } catch(_){} }
      })
      .catch(function(){});
  }
  document.addEventListener('DOMContentLoaded', function(){ setTimeout(fetchArchiveSlowed, 1200); });
})();

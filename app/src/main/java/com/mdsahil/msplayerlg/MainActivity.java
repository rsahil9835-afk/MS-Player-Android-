package com.mdsahil.msplayerlg;

import android.Manifest;
import android.app.Activity;
import android.content.BroadcastReceiver;
import android.content.ContentUris;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Color;
import android.media.AudioAttributes;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.media.MediaMetadataRetriever;
import android.media.MediaPlayer;
import android.media.PlaybackParams;
import android.media.audiofx.BassBoost;
import android.media.audiofx.Equalizer;
import android.media.audiofx.Virtualizer;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.NetworkInfo;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.PowerManager;
import android.provider.MediaStore;
import android.util.Log;
import android.util.LruCache;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowInsetsController;
import android.webkit.JavascriptInterface;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedInputStream;
import java.io.BufferedReader;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.FileWriter;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicInteger;

public class MainActivity extends Activity {
    private static final int REQ_AUDIO_PERM = 201;
    private static final byte[] NO_ART = new byte[0];
    private static final String USER_AGENT = "MSPlayer/8.2 (Android; LiquidGlass)";
    private static final int MAX_REDIRECTS = 6;

    private final Object artLock = new Object();
    private final Object dlIndexLock = new Object();
    private final AtomicInteger playTokenGen = new AtomicInteger(0);
    private final AtomicInteger httpReqGen = new AtomicInteger(0);

    private final ExecutorService netPool = Executors.newFixedThreadPool(2);
    private final ExecutorService dlPool = Executors.newSingleThreadExecutor();
    private final ConcurrentHashMap<String, String> httpResults = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<String, String> dlProgress = new ConcurrentHashMap<>();

    private WebView webView;
    private MediaPlayer player;
    private Equalizer equalizer;
    private BassBoost bassBoost;
    private Virtualizer virtualizer;
    private MediaSession mediaSession;
    private AudioManager audioManager;
    private AudioFocusRequest focusRequest;
    private PowerManager.WakeLock wakeLock;

    private volatile String currentId = "";
    private volatile boolean isPrepared = false;
    private volatile boolean isBuffering = false;
    private volatile boolean isOnlineStream = false;
    private volatile int bufferPercent = 0;
    private volatile boolean isPausedByFocusLoss = false;
    private boolean noisyReceiverRegistered = false;
    private volatile float currentSpeed = 1.0f;

    private boolean fxEnabled = true;
    private int[] savedBands = new int[]{0, 0, 0, 0, 0};
    private int savedBass = 220;
    private int savedVirt = 180;
    private short cachedBandCount = 5;
    private short cachedMinMB = -1500;
    private short cachedMaxMB = 1500;

    private LruCache<String, byte[]> artCache;

    private final AudioManager.OnAudioFocusChangeListener focusListener = focusChange -> {
        try {
            if (focusChange == AudioManager.AUDIOFOCUS_LOSS ||
                focusChange == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT) {
                if (player != null && isPrepared && player.isPlaying()) {
                    isPausedByFocusLoss = true;
                    player.pause();
                    releaseWakeLock();
                    updateSessionState(PlaybackState.STATE_PAUSED);
                }
            } else if (focusChange == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK) {
                if (player != null && isPrepared) {
                    player.setVolume(0.28f, 0.28f);
                }
            } else if (focusChange == AudioManager.AUDIOFOCUS_GAIN) {
                if (player != null && isPrepared) {
                    player.setVolume(1.0f, 1.0f);
                    if (isPausedByFocusLoss) {
                        isPausedByFocusLoss = false;
                        player.start();
                        acquireWakeLock();
                        updateSessionState(PlaybackState.STATE_PLAYING);
                    }
                }
            }
        } catch (Throwable ignored) {}
    };

    private final BroadcastReceiver noisyReceiver = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            try {
                if (intent != null && AudioManager.ACTION_AUDIO_BECOMING_NOISY.equals(intent.getAction())) {
                    if (player != null && isPrepared && player.isPlaying()) {
                        player.pause();
                        releaseWakeLock();
                        updateSessionState(PlaybackState.STATE_PAUSED);
                    }
                }
            } catch (Throwable ignored) {}
        }
    };

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        final Thread.UncaughtExceptionHandler prevHandler = Thread.getDefaultUncaughtExceptionHandler();
        Thread.setDefaultUncaughtExceptionHandler((t, e) -> {
            try {
                File dir = getExternalFilesDir(null);
                if (dir != null) {
                    FileWriter fw = new FileWriter(new File(dir, "ms_crash.txt"), false);
                    fw.write(Log.getStackTraceString(e));
                    fw.close();
                }
            } catch (Throwable ignored) {}
            if (prevHandler != null) prevHandler.uncaughtException(t, e);
        });

        super.onCreate(savedInstanceState);

        artCache = new LruCache<String, byte[]>(1024 * 1024) {
            @Override
            protected int sizeOf(String key, byte[] value) {
                return Math.max(1, value.length);
            }
        };

        try {
            audioManager = (AudioManager) getSystemService(Context.AUDIO_SERVICE);
            PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
            if (pm != null) {
                wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "MSPlayer::AudioWakeLock");
                wakeLock.setReferenceCounted(false);
            }
        } catch (Throwable ignored) {}

        setupMediaSession();
        registerNoisyReceiver();
        ensureOfflineDirs();

        webView = new WebView(this);
        webView.setBackgroundColor(Color.parseColor("#ECEAF6"));
        webView.setOverScrollMode(View.OVER_SCROLL_NEVER);
        webView.setVerticalScrollBarEnabled(false);
        webView.setHorizontalScrollBarEnabled(false);

        WebSettings s = webView.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(true);
        s.setAllowContentAccess(true);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        s.setCacheMode(WebSettings.LOAD_DEFAULT);
        s.setTextZoom(100);

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                try {
                    Uri uri = request.getUrl();
                    if (uri != null && "msart.local".equals(uri.getHost())) {
                        String path = uri.getPath();
                        if ("/art".equals(path)) {
                            return serveAlbumArt(uri.getQueryParameter("id"));
                        } else if ("/offart".equals(path)) {
                            return serveOfflineArt(uri.getQueryParameter("id"));
                        }
                    }
                } catch (Throwable ignored) {}
                return super.shouldInterceptRequest(view, request);
            }

            @Override
            public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                runOnUiThread(() -> {
                    try {
                        if (webView == view) webView = null;
                        if (view != null) {
                            if (view.getParent() instanceof ViewGroup) {
                                ((ViewGroup) view.getParent()).removeView(view);
                            }
                            view.destroy();
                        }
                        TextView tv = new TextView(MainActivity.this);
                        tv.setBackgroundColor(Color.parseColor("#ECEAF6"));
                        tv.setTextColor(Color.parseColor("#171726"));
                        tv.setTextSize(16);
                        tv.setGravity(Gravity.CENTER);
                        tv.setPadding(48, 48, 48, 48);
                        tv.setText("Graphics memory low. Tap to reload MS Player.");
                        tv.setOnClickListener(v -> recreate());
                        setContentView(tv);
                    } catch (Throwable ignored) {}
                });
                return true;
            }
        });

        webView.addJavascriptInterface(new PlayerBridge(), "AndroidPlayer");
        setContentView(webView);

        try {
            Window w = getWindow();
            w.setStatusBarColor(Color.parseColor("#ECEAF6"));
            w.setNavigationBarColor(Color.parseColor("#ECEAF6"));
            applySystemBarAppearance(true);
        } catch (Throwable ignored) {}

        webView.loadUrl("file:///android_asset/index.html");

        if (!hasAudioPermission()) {
            try { requestAudioPermissionInternal(); } catch (Throwable ignored) {}
        }
    }

    private File getOfflineRoot() {
        File base = getExternalFilesDir(Environment.DIRECTORY_MUSIC);
        if (base == null) base = getFilesDir();
        return new File(base, "MSOffline");
    }

    private File getOfflineArtDir() {
        return new File(getOfflineRoot(), "art");
    }

    private File getOfflineIndexFile() {
        return new File(getOfflineRoot(), "downloads_index.json");
    }

    private void ensureOfflineDirs() {
        try {
            File root = getOfflineRoot();
            if (!root.exists()) root.mkdirs();
            File art = getOfflineArtDir();
            if (!art.exists()) art.mkdirs();
        } catch (Throwable ignored) {}
    }

    private String safeId(String raw) {
        if (raw == null || raw.isEmpty()) return "track_" + System.currentTimeMillis();
        String s = raw.replaceAll("[^a-zA-Z0-9_-]", "_");
        if (s.length() > 64) s = s.substring(0, 64);
        return s.isEmpty() ? "track_" + System.currentTimeMillis() : s;
    }

    private JSONArray readDownloadsIndex() {
        synchronized (dlIndexLock) {
            File f = getOfflineIndexFile();
            if (!f.exists()) return new JSONArray();
            try (FileInputStream fis = new FileInputStream(f);
                 BufferedReader br = new BufferedReader(new InputStreamReader(fis, StandardCharsets.UTF_8))) {
                StringBuilder sb = new StringBuilder();
                String line;
                while ((line = br.readLine()) != null) sb.append(line);
                String txt = sb.toString().trim();
                return txt.isEmpty() ? new JSONArray() : new JSONArray(txt);
            } catch (Throwable t) {
                return new JSONArray();
            }
        }
    }

    private void writeDownloadsIndex(JSONArray arr) {
        synchronized (dlIndexLock) {
            ensureOfflineDirs();
            File f = getOfflineIndexFile();
            File tmp = new File(getOfflineRoot(), "downloads_index.tmp");
            try (FileOutputStream fos = new FileOutputStream(tmp)) {
                fos.write(arr.toString().getBytes(StandardCharsets.UTF_8));
                fos.flush();
            } catch (Throwable t) {
                return;
            }
            try {
                if (f.exists()) f.delete();
                tmp.renameTo(f);
            } catch (Throwable ignored) {}
        }
    }

    private JSONObject findDownloadEntry(String id) {
        JSONArray arr = readDownloadsIndex();
        for (int i = 0; i < arr.length(); i++) {
            JSONObject o = arr.optJSONObject(i);
            if (o != null && id.equals(o.optString("id"))) {
                return o;
            }
        }
        return null;
    }

    private void upsertDownloadEntry(JSONObject entry) {
        synchronized (dlIndexLock) {
            JSONArray arr = readDownloadsIndex();
            JSONArray next = new JSONArray();
            String id = entry.optString("id");
            next.put(entry);
            for (int i = 0; i < arr.length(); i++) {
                JSONObject o = arr.optJSONObject(i);
                if (o != null && !id.equals(o.optString("id"))) {
                    next.put(o);
                }
            }
            writeDownloadsIndex(next);
        }
    }

    private boolean isNetworkAvailable() {
        try {
            ConnectivityManager cm = (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
            if (cm == null) return false;
            if (Build.VERSION.SDK_INT >= 23) {
                Network nw = cm.getActiveNetwork();
                if (nw == null) return false;
                NetworkCapabilities caps = cm.getNetworkCapabilities(nw);
                return caps != null && (caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)
                        || caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR)
                        || caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)
                        || caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN));
            } else {
                NetworkInfo ni = cm.getActiveNetworkInfo();
                return ni != null && ni.isConnected();
            }
        } catch (Throwable t) {
            return true;
        }
    }

    private HttpURLConnection openWithRedirects(String urlStr, String accept, int timeoutMs) throws Exception {
        String current = urlStr;
        for (int hop = 0; hop <= MAX_REDIRECTS; hop++) {
            URL u = new URL(current);
            String proto = u.getProtocol().toLowerCase();
            if (!"http".equals(proto) && !"https".equals(proto)) {
                throw new IllegalArgumentException("Unsupported protocol: " + proto);
            }
            HttpURLConnection conn = (HttpURLConnection) u.openConnection();
            conn.setInstanceFollowRedirects(false);
            conn.setConnectTimeout(timeoutMs);
            conn.setReadTimeout(timeoutMs);
            conn.setRequestProperty("User-Agent", USER_AGENT);
            if (accept != null && !accept.isEmpty()) {
                conn.setRequestProperty("Accept", accept);
            }
            int code = conn.getResponseCode();
            if (code == HttpURLConnection.HTTP_MOVED_TEMP
                    || code == HttpURLConnection.HTTP_MOVED_PERM
                    || code == HttpURLConnection.HTTP_SEE_OTHER
                    || code == 307 || code == 308) {
                String loc = conn.getHeaderField("Location");
                conn.disconnect();
                if (loc == null || loc.isEmpty()) throw new Exception("Empty redirect");
                current = new URL(u, loc).toString();
                continue;
            }
            return conn;
        }
        throw new Exception("Too many redirects");
    }

    private void evalJs(String js) {
        runOnUiThread(() -> {
            try {
                if (webView != null) webView.evaluateJavascript(js, null);
            } catch (Throwable ignored) {}
        });
    }

    private void applySystemBarAppearance(boolean lightBars) {
        try {
            Window w = getWindow();
            if (Build.VERSION.SDK_INT >= 30) {
                WindowInsetsController ctrl = w.getInsetsController();
                if (ctrl != null) {
                    int mask = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                             | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
                    ctrl.setSystemBarsAppearance(lightBars ? mask : 0, mask);
                }
            } else {
                int flags = w.getDecorView().getSystemUiVisibility();
                if (lightBars) {
                    flags |= View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
                    if (Build.VERSION.SDK_INT >= 26) flags |= View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
                } else {
                    flags &= ~View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
                    if (Build.VERSION.SDK_INT >= 26) flags &= ~View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
                }
                w.getDecorView().setSystemUiVisibility(flags);
            }
        } catch (Throwable ignored) {}
    }

    private boolean hasAudioPermission() {
        try {
            String perm = Build.VERSION.SDK_INT >= 33
                    ? Manifest.permission.READ_MEDIA_AUDIO
                    : Manifest.permission.READ_EXTERNAL_STORAGE;
            return checkSelfPermission(perm) == PackageManager.PERMISSION_GRANTED;
        } catch (Throwable t) {
            return false;
        }
    }

    private void requestAudioPermissionInternal() {
        String perm = Build.VERSION.SDK_INT >= 33
                ? Manifest.permission.READ_MEDIA_AUDIO
                : Manifest.permission.READ_EXTERNAL_STORAGE;
        requestPermissions(new String[]{perm}, REQ_AUDIO_PERM);
    }

    @Override
    public void onRequestPermissionsResult(int req, String[] perms, int[] res) {
        super.onRequestPermissionsResult(req, perms, res);
        if (req == REQ_AUDIO_PERM) {
            evalJs("window.onPermissionUpdated && window.onPermissionUpdated()");
        }
    }

    private void registerNoisyReceiver() {
        if (noisyReceiverRegistered) return;
        try {
            IntentFilter f = new IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY);
            if (Build.VERSION.SDK_INT >= 33) {
                registerReceiver(noisyReceiver, f, Context.RECEIVER_NOT_EXPORTED);
            } else {
                registerReceiver(noisyReceiver, f);
            }
            noisyReceiverRegistered = true;
        } catch (Throwable ignored) {}
    }

    private void setupMediaSession() {
        try {
            mediaSession = new MediaSession(this, "MSPlayerSession");
            mediaSession.setCallback(new MediaSession.Callback() {
                @Override
                public void onPlay() {
                    runOnUiThread(() -> {
                        try {
                            if (player != null && isPrepared && !player.isPlaying()) {
                                requestFocus();
                                player.start();
                                applySpeedIfPlaying();
                                acquireWakeLock();
                                updateSessionState(PlaybackState.STATE_PLAYING);
                            }
                        } catch (Throwable ignored) {}
                    });
                }

                @Override
                public void onPause() {
                    runOnUiThread(() -> {
                        try {
                            if (player != null && isPrepared && player.isPlaying()) {
                                player.pause();
                                releaseWakeLock();
                                updateSessionState(PlaybackState.STATE_PAUSED);
                            }
                        } catch (Throwable ignored) {}
                    });
                }

                @Override
                public void onSkipToNext() {
                    evalJs("window.onMediaNext && window.onMediaNext()");
                }

                @Override
                public void onSkipToPrevious() {
                    evalJs("window.onMediaPrev && window.onMediaPrev()");
                }

                @Override
                public void onSeekTo(long pos) {
                    runOnUiThread(() -> {
                        try {
                            if (player != null && isPrepared) {
                                player.seekTo((int) pos);
                                updateSessionState(player.isPlaying() ? PlaybackState.STATE_PLAYING : PlaybackState.STATE_PAUSED);
                            }
                        } catch (Throwable ignored) {}
                    });
                }
            });
            mediaSession.setActive(true);
        } catch (Throwable ignored) {}
    }

    private void updateSessionState(int state) {
        if (mediaSession == null) return;
        try {
            long pos = (player != null && isPrepared) ? player.getCurrentPosition() : 0L;
            long actions = PlaybackState.ACTION_PLAY | PlaybackState.ACTION_PAUSE
                    | PlaybackState.ACTION_PLAY_PAUSE | PlaybackState.ACTION_SKIP_TO_NEXT
                    | PlaybackState.ACTION_SKIP_TO_PREVIOUS | PlaybackState.ACTION_SEEK_TO;
            PlaybackState ps = new PlaybackState.Builder()
                    .setActions(actions).setState(state, pos, currentSpeed).build();
            mediaSession.setPlaybackState(ps);
        } catch (Throwable ignored) {}
    }

    private boolean requestFocus() {
        if (audioManager == null) return true;
        try {
            if (Build.VERSION.SDK_INT >= 26) {
                if (focusRequest == null) {
                    AudioAttributes attrs = new AudioAttributes.Builder()
                            .setUsage(AudioAttributes.USAGE_MEDIA)
                            .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC).build();
                    focusRequest = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
                            .setAudioAttributes(attrs).setOnAudioFocusChangeListener(focusListener).build();
                }
                return audioManager.requestAudioFocus(focusRequest) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED;
            } else {
                return audioManager.requestAudioFocus(focusListener,
                        AudioManager.STREAM_MUSIC, AudioManager.AUDIOFOCUS_GAIN) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED;
            }
        } catch (Throwable t) {
            return true;
        }
    }

    private void acquireWakeLock() {
        try {
            if (wakeLock != null && !wakeLock.isHeld()) wakeLock.acquire(4 * 60 * 60 * 1000L);
        } catch (Throwable ignored) {}
    }

    private void releaseWakeLock() {
        try {
            if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
        } catch (Throwable ignored) {}
    }

    private void releaseAudioFx() {
        if (equalizer != null) { try { equalizer.release(); } catch (Throwable ignored) {} equalizer = null; }
        if (bassBoost != null) { try { bassBoost.release(); } catch (Throwable ignored) {} bassBoost = null; }
        if (virtualizer != null) { try { virtualizer.release(); } catch (Throwable ignored) {} virtualizer = null; }
    }

    private void applyFxHeadroom() {
        if (player == null) return;
        try {
            if (!fxEnabled) { player.setVolume(1.0f, 1.0f); return; }
            int m = 0;
            for (int b : savedBands) if (b > m) m = b;
            float bd = (Math.min(650, Math.max(0, savedBass)) / 650.0f) * 3.5f;
            float td = Math.min(11.0f, (Math.min(900, m) / 100.0f) + bd);
            float v = Math.max(0.45f, Math.min(0.95f, (float) Math.pow(10.0, (-td * 0.65) / 20.0)));
            player.setVolume(v, v);
        } catch (Throwable ignored) {}
    }

    private void attachAudioFx(int sessionId) {
        releaseAudioFx();
        if (sessionId <= 0) return;
        try {
            equalizer = new Equalizer(0, sessionId);
            short n = equalizer.getNumberOfBands();
            cachedBandCount = n > 0 ? n : 5;
            short[] range = equalizer.getBandLevelRange();
            if (range != null && range.length >= 2) {
                cachedMinMB = range[0];
                cachedMaxMB = range[1];
            }
            if (savedBands.length < cachedBandCount) {
                int[] next = new int[cachedBandCount];
                System.arraycopy(savedBands, 0, next, 0, savedBands.length);
                savedBands = next;
            }
            for (short i = 0; i < cachedBandCount; i++) {
                short lvl = (short) Math.max(cachedMinMB, Math.min(Math.min(cachedMaxMB, 900), savedBands[i]));
                equalizer.setBandLevel(i, lvl);
            }
            equalizer.setEnabled(fxEnabled);
        } catch (Throwable ignored) { equalizer = null; }

        try {
            bassBoost = new BassBoost(0, sessionId);
            if (bassBoost.getStrengthSupported()) {
                bassBoost.setStrength((short) Math.max(0, Math.min(650, savedBass)));
            }
            bassBoost.setEnabled(fxEnabled);
        } catch (Throwable ignored) { bassBoost = null; }

        try {
            virtualizer = new Virtualizer(0, sessionId);
            if (virtualizer.getStrengthSupported()) {
                virtualizer.setStrength((short) Math.max(0, Math.min(1000, savedVirt)));
            }
            virtualizer.setEnabled(fxEnabled);
        } catch (Throwable ignored) { virtualizer = null; }
        applyFxHeadroom();
    }

    private void applySpeedIfPlaying() {
        if (player == null || !isPrepared) return;
        if (isOnlineStream && currentSpeed == 1.0f) return;
        try {
            if (player.isPlaying()) {
                int dur = 0;
                try { dur = player.getDuration(); } catch (Throwable ignored) {}
                if (dur <= 0) return;
                PlaybackParams params = player.getPlaybackParams();
                if (params == null) params = new PlaybackParams();
                params.setSpeed(currentSpeed);
                player.setPlaybackParams(params);
            }
        } catch (Throwable ignored) {}
    }

    private void releasePlayer() {
        isPrepared = false;
        isBuffering = false;
        bufferPercent = 0;
        releaseAudioFx();
        releaseWakeLock();
        if (player != null) {
            MediaPlayer old = player;
            player = null;
            try { old.stop(); } catch (Throwable ignored) {}
            try { old.reset(); } catch (Throwable ignored) {}
            try { old.release(); } catch (Throwable ignored) {}
        }
    }

    private void setupCommonListeners(MediaPlayer mpNew, final int token, final boolean online) {
        mpNew.setOnBufferingUpdateListener((mp, percent) -> {
            if (mp != player || token != playTokenGen.get()) return;
            bufferPercent = Math.max(0, Math.min(100, percent));
        });
        mpNew.setOnInfoListener((mp, what, extra) -> {
            if (mp != player || token != playTokenGen.get()) return false;
            if (what == MediaPlayer.MEDIA_INFO_BUFFERING_START) {
                isBuffering = true;
            } else if (what == MediaPlayer.MEDIA_INFO_BUFFERING_END) {
                isBuffering = false;
            }
            return false;
        });
        mpNew.setOnPreparedListener(mp -> {
            if (mp != player || token != playTokenGen.get()) return;
            try {
                isPrepared = true;
                isBuffering = false;
                if (!online) bufferPercent = 100;
                attachAudioFx(mp.getAudioSessionId());
                mp.start();
                applySpeedIfPlaying();
                acquireWakeLock();
                updateSessionState(PlaybackState.STATE_PLAYING);
            } catch (Throwable ignored) {}
        });
        mpNew.setOnCompletionListener(mp -> {
            if (mp != player || token != playTokenGen.get()) return;
            isBuffering = false;
            releaseWakeLock();
            updateSessionState(PlaybackState.STATE_PAUSED);
            evalJs("window.onTrackEnd && window.onTrackEnd()");
        });
        mpNew.setOnErrorListener((mp, what, extra) -> {
            if (mp == player && token == playTokenGen.get()) {
                releasePlayer();
                evalJs("window.onTrackError && window.onTrackError()");
            }
            return true;
        });
    }

    private WebResourceResponse serveAlbumArt(String id) {
        Map<String, String> headers = new HashMap<>();
        headers.put("Access-Control-Allow-Origin", "*");
        headers.put("Cache-Control", "public, max-age=86400");
        if (id == null || id.isEmpty()) {
            return new WebResourceResponse("text/plain", "UTF-8", 404, "Not Found", headers, new ByteArrayInputStream(new byte[0]));
        }
        byte[] cached = artCache.get(id);
        if (cached != null) {
            if (cached == NO_ART || cached.length == 0) {
                return new WebResourceResponse("text/plain", "UTF-8", 404, "Not Found", headers, new ByteArrayInputStream(new byte[0]));
            }
            return new WebResourceResponse("image/jpeg", null, 200, "OK", headers, new ByteArrayInputStream(cached));
        }

        synchronized (artLock) {
            cached = artCache.get(id);
            if (cached != null) {
                if (cached == NO_ART || cached.length == 0) {
                    return new WebResourceResponse("text/plain", "UTF-8", 404, "Not Found", headers, new ByteArrayInputStream(new byte[0]));
                }
                return new WebResourceResponse("image/jpeg", null, 200, "OK", headers, new ByteArrayInputStream(cached));
            }
            byte[] raw = null;
            MediaMetadataRetriever mmr = null;
            try {
                long songId = Long.parseLong(id);
                if (songId < 0) throw new IllegalArgumentException("bad id");
                Uri uri = ContentUris.withAppendedId(MediaStore.Audio.Media.EXTERNAL_CONTENT_URI, songId);
                mmr = new MediaMetadataRetriever();
                mmr.setDataSource(this, uri);
                raw = mmr.getEmbeddedPicture();
            } catch (Throwable ignored) {
            } finally {
                if (mmr != null) { try { mmr.release(); } catch (Throwable ignored) {} }
            }

            if (raw == null || raw.length == 0) {
                artCache.put(id, NO_ART);
                return new WebResourceResponse("text/plain", "UTF-8", 404, "Not Found", headers, new ByteArrayInputStream(new byte[0]));
            }
            try {
                BitmapFactory.Options bounds = new BitmapFactory.Options();
                bounds.inJustDecodeBounds = true;
                BitmapFactory.decodeByteArray(raw, 0, raw.length, bounds);
                int sample = 1;
                int target = 160;
                while (bounds.outWidth / sample > target * 2 || bounds.outHeight / sample > target * 2) sample *= 2;
                BitmapFactory.Options opts = new BitmapFactory.Options();
                opts.inSampleSize = sample;
                Bitmap bmp = BitmapFactory.decodeByteArray(raw, 0, raw.length, opts);
                if (bmp == null) {
                    artCache.put(id, NO_ART);
                    return new WebResourceResponse("text/plain", "UTF-8", 404, "Not Found", headers, new ByteArrayInputStream(new byte[0]));
                }
                ByteArrayOutputStream bos = new ByteArrayOutputStream();
                bmp.compress(Bitmap.CompressFormat.JPEG, 78, bos);
                bmp.recycle();
                byte[] jpeg = bos.toByteArray();
                artCache.put(id, jpeg);
                return new WebResourceResponse("image/jpeg", null, 200, "OK", headers, new ByteArrayInputStream(jpeg));
            } catch (Throwable t) {
                artCache.put(id, NO_ART);
                return new WebResourceResponse("text/plain", "UTF-8", 404, "Not Found", headers, new ByteArrayInputStream(new byte[0]));
            }
        }
    }

    private WebResourceResponse serveOfflineArt(String id) {
        Map<String, String> headers = new HashMap<>();
        headers.put("Access-Control-Allow-Origin", "*");
        headers.put("Cache-Control", "public, max-age=86400");
        if (id == null || id.isEmpty()) {
            return new WebResourceResponse("text/plain", "UTF-8", 404, "Not Found", headers, new ByteArrayInputStream(new byte[0]));
        }
        try {
            File f = new File(getOfflineArtDir(), safeId(id) + ".jpg");
            if (!f.exists() || f.length() == 0) {
                return new WebResourceResponse("text/plain", "UTF-8", 404, "Not Found", headers, new ByteArrayInputStream(new byte[0]));
            }
            return new WebResourceResponse("image/jpeg", null, 200, "OK", headers, new FileInputStream(f));
        } catch (Throwable t) {
            return new WebResourceResponse("text/plain", "UTF-8", 404, "Not Found", headers, new ByteArrayInputStream(new byte[0]));
        }
    }

    private void putDlState(String id, String status, int pct, long done, long total, String msg) {
        try {
            JSONObject o = new JSONObject();
            o.put("id", id);
            o.put("status", status);
            o.put("pct", pct);
            o.put("done", done);
            o.put("total", total);
            o.put("msg", msg == null ? "" : msg);
            dlProgress.put(id, o.toString());
        } catch (Throwable ignored) {}
    }

    @SuppressWarnings("deprecation")
    @Override
    public void onBackPressed() {
        if (webView != null) {
            try {
                webView.evaluateJavascript("window.handleBackPress ? window.handleBackPress() : 'exit'", value -> {
                    if (value == null || value.contains("exit")) moveTaskToBack(true);
                });
            } catch (Throwable t) {
                moveTaskToBack(true);
            }
        } else {
            moveTaskToBack(true);
        }
    }

    @Override
    protected void onDestroy() {
        playTokenGen.incrementAndGet();
        releasePlayer();
        try { netPool.shutdownNow(); } catch (Throwable ignored) {}
        try { dlPool.shutdownNow(); } catch (Throwable ignored) {}
        if (noisyReceiverRegistered) {
            try { unregisterReceiver(noisyReceiver); } catch (Throwable ignored) {}
            noisyReceiverRegistered = false;
        }
        if (mediaSession != null) {
            try { mediaSession.setActive(false); mediaSession.release(); } catch (Throwable ignored) {}
            mediaSession = null;
        }
        if (audioManager != null) {
            try {
                if (Build.VERSION.SDK_INT >= 26 && focusRequest != null) {
                    audioManager.abandonAudioFocusRequest(focusRequest);
                } else {
                    audioManager.abandonAudioFocus(focusListener);
                }
            } catch (Throwable ignored) {}
        }
        super.onDestroy();
    }

    class PlayerBridge {
        @JavascriptInterface public boolean hasPermission() { return hasAudioPermission(); }
        @JavascriptInterface public boolean isOnline() { return isNetworkAvailable(); }

        @JavascriptInterface public void requestPermission() {
            runOnUiThread(() -> { try { requestAudioPermissionInternal(); } catch (Throwable ignored) {} });
        }

        @JavascriptInterface
        public void setThemeBars(String hexBg, boolean isLight) {
            runOnUiThread(() -> {
                try {
                    int c = Color.parseColor(hexBg);
                    getWindow().setStatusBarColor(c);
                    getWindow().setNavigationBarColor(c);
                    if (webView != null) webView.setBackgroundColor(c);
                    applySystemBarAppearance(isLight);
                } catch (Throwable ignored) {}
            });
        }

        @JavascriptInterface
        public String getSongs() {
            JSONArray arr = new JSONArray();
            if (!hasAudioPermission()) return arr.toString();
            String[] proj = {
                MediaStore.Audio.Media._ID, MediaStore.Audio.Media.TITLE,
                MediaStore.Audio.Media.ARTIST, MediaStore.Audio.Media.ALBUM,
                MediaStore.Audio.Media.DURATION, MediaStore.Audio.Media.MIME_TYPE,
                MediaStore.Audio.Media.DATE_ADDED
            };
            String sel = MediaStore.Audio.Media.IS_MUSIC + "!=0 AND " + MediaStore.Audio.Media.DURATION + ">10000";
            try (Cursor c = getContentResolver().query(
                    MediaStore.Audio.Media.EXTERNAL_CONTENT_URI, proj, sel, null,
                    MediaStore.Audio.Media.DATE_ADDED + " DESC")) {
                if (c != null) {
                    while (c.moveToNext()) {
                        JSONObject o = new JSONObject();
                        String title = c.getString(1);
                        String artist = c.getString(2);
                        String album = c.getString(3);
                        String mime = c.getString(5);
                        if (artist == null || "<unknown>".equalsIgnoreCase(artist)) artist = "Unknown Artist";
                        if (album == null || "<unknown>".equalsIgnoreCase(album)) album = "Local Audio";
                        String fmtLabel = "AUDIO";
                        if (mime != null) {
                            String ml = mime.toLowerCase();
                            if (ml.contains("flac")) fmtLabel = "FLAC";
                            else if (ml.contains("wav")) fmtLabel = "WAV";
                            else if (ml.contains("mp4") || ml.contains("aac") || ml.contains("m4a")) fmtLabel = "AAC";
                            else if (ml.contains("ogg") || ml.contains("opus")) fmtLabel = "OPUS";
                            else if (ml.contains("mpeg") || ml.contains("mp3")) fmtLabel = "MP3";
                        }
                        o.put("id", String.valueOf(c.getLong(0)));
                        o.put("title", title != null ? title : "Untitled Track");
                        o.put("artist", artist);
                        o.put("album", album);
                        o.put("duration", c.getLong(4));
                        o.put("fmt", fmtLabel);
                        o.put("added", c.getLong(6));
                        o.put("source", "local");
                        arr.put(o);
                    }
                }
            } catch (Throwable ignored) {}
            return arr.toString();
        }

        @JavascriptInterface
        public String httpGetAsync(String url) {
            final String reqId = "req_" + httpReqGen.incrementAndGet();
            netPool.execute(() -> {
                JSONObject res = new JSONObject();
                HttpURLConnection conn = null;
                try {
                    if (!isNetworkAvailable()) {
                        res.put("ok", false);
                        res.put("code", 0);
                        res.put("error", "No internet connection");
                    } else {
                        conn = openWithRedirects(url, "application/json,text/plain,*/*", 12000);
                        int code = conn.getResponseCode();
                        InputStream is = (code >= 200 && code < 300) ? conn.getInputStream() : conn.getErrorStream();
                        StringBuilder sb = new StringBuilder();
                        if (is != null) {
                            try (BufferedReader br = new BufferedReader(new InputStreamReader(is, StandardCharsets.UTF_8))) {
                                String line;
                                int maxChars = 1500000;
                                while ((line = br.readLine()) != null && sb.length() < maxChars) {
                                    sb.append(line).append('\n');
                                }
                            }
                        }
                        res.put("ok", code >= 200 && code < 300);
                        res.put("code", code);
                        res.put("body", sb.toString());
                        if (code < 200 || code >= 300) res.put("error", "HTTP " + code);
                    }
                } catch (Throwable t) {
                    try {
                        res.put("ok", false);
                        res.put("code", -1);
                        res.put("error", t.getMessage() != null ? t.getMessage() : "Network error");
                    } catch (Throwable ignored) {}
                } finally {
                    if (conn != null) { try { conn.disconnect(); } catch (Throwable ignored) {} }
                }
                httpResults.put(reqId, res.toString());
                evalJs("window.onNativeHttp && window.onNativeHttp('" + reqId + "')");
            });
            return reqId;
        }

        @JavascriptInterface
        public String takeHttpResult(String reqId) {
            if (reqId == null) return "";
            String v = httpResults.remove(reqId);
            return v == null ? "" : v;
        }

        @JavascriptInterface
        public void play(String id) {
            runOnUiThread(() -> {
                final int token = playTokenGen.incrementAndGet();
                try {
                    releasePlayer();
                    currentId = id;
                    isOnlineStream = false;
                    isBuffering = false;
                    isPausedByFocusLoss = false;
                    requestFocus();
                    Uri uri = ContentUris.withAppendedId(
                            MediaStore.Audio.Media.EXTERNAL_CONTENT_URI, Long.parseLong(id));
                    MediaPlayer mpNew = new MediaPlayer();
                    player = mpNew;
                    mpNew.setAudioAttributes(new AudioAttributes.Builder()
                            .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
                            .setUsage(AudioAttributes.USAGE_MEDIA).build());
                    mpNew.setDataSource(MainActivity.this, uri);
                    setupCommonListeners(mpNew, token, false);
                    mpNew.prepareAsync();
                } catch (Throwable e) {
                    releasePlayer();
                    evalJs("window.onTrackError && window.onTrackError()");
                }
            });
        }

        @JavascriptInterface
        public void playUrl(String url, String id) {
            runOnUiThread(() -> {
                final int token = playTokenGen.incrementAndGet();
                try {
                    releasePlayer();
                    currentId = id == null ? url : id;
                    isPausedByFocusLoss = false;
                    requestFocus();

                    if (id != null && !id.isEmpty()) {
                        JSONObject dl = findDownloadEntry(id);
                        if (dl != null) {
                            File local = new File(getOfflineRoot(), dl.optString("fileName"));
                            if (local.exists() && local.length() > 1024) {
                                isOnlineStream = false;
                                isBuffering = false;
                                MediaPlayer mpLocal = new MediaPlayer();
                                player = mpLocal;
                                mpLocal.setAudioAttributes(new AudioAttributes.Builder()
                                        .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
                                        .setUsage(AudioAttributes.USAGE_MEDIA).build());
                                mpLocal.setDataSource(local.getAbsolutePath());
                                setupCommonListeners(mpLocal, token, false);
                                mpLocal.prepareAsync();
                                return;
                            }
                        }
                    }

                    if (!isNetworkAvailable()) {
                        evalJs("window.onTrackError && window.onTrackError('Internet off hai')");
                        return;
                    }
                    isOnlineStream = true;
                    isBuffering = true;
                    bufferPercent = 0;

                    MediaPlayer mpNew = new MediaPlayer();
                    player = mpNew;
                    mpNew.setAudioAttributes(new AudioAttributes.Builder()
                            .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
                            .setUsage(AudioAttributes.USAGE_MEDIA).build());
                    Map<String, String> headers = new HashMap<>();
                    headers.put("User-Agent", USER_AGENT);
                    mpNew.setDataSource(MainActivity.this, Uri.parse(url), headers);
                    setupCommonListeners(mpNew, token, true);
                    mpNew.prepareAsync();
                } catch (Throwable e) {
                    releasePlayer();
                    evalJs("window.onTrackError && window.onTrackError()");
                }
            });
        }

        @JavascriptInterface
        public void playDownload(String id) {
            runOnUiThread(() -> {
                final int token = playTokenGen.incrementAndGet();
                try {
                    JSONObject dl = findDownloadEntry(id);
                    if (dl == null) {
                        evalJs("window.onTrackError && window.onTrackError('Download file nahi mili')");
                        return;
                    }
                    File f = new File(getOfflineRoot(), dl.optString("fileName"));
                    if (!f.exists() || f.length() < 1024) {
                        evalJs("window.onTrackError && window.onTrackError('Download file missing')");
                        return;
                    }
                    releasePlayer();
                    currentId = id;
                    isOnlineStream = false;
                    isBuffering = false;
                    isPausedByFocusLoss = false;
                    requestFocus();
                    MediaPlayer mpNew = new MediaPlayer();
                    player = mpNew;
                    mpNew.setAudioAttributes(new AudioAttributes.Builder()
                            .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
                            .setUsage(AudioAttributes.USAGE_MEDIA).build());
                    mpNew.setDataSource(f.getAbsolutePath());
                    setupCommonListeners(mpNew, token, false);
                    mpNew.prepareAsync();
                } catch (Throwable e) {
                    releasePlayer();
                    evalJs("window.onTrackError && window.onTrackError()");
                }
            });
        }

        @JavascriptInterface
        public String getDownloads() {
            JSONArray raw = readDownloadsIndex();
            JSONArray valid = new JSONArray();
            File root = getOfflineRoot();
            for (int i = 0; i < raw.length(); i++) {
                JSONObject o = raw.optJSONObject(i);
                if (o == null) continue;
                File f = new File(root, o.optString("fileName"));
                if (f.exists() && f.length() > 1024) {
                    try {
                        o.put("sizeBytes", f.length());
                        File af = new File(getOfflineArtDir(), safeId(o.optString("id")) + ".jpg");
                        o.put("hasLocalArt", af.exists() && af.length() > 0);
                    } catch (Throwable ignored) {}
                    valid.put(o);
                }
            }
            return valid.toString();
        }

        @JavascriptInterface
        public String getDownloadsProgress() {
            JSONArray arr = new JSONArray();
            for (String json : dlProgress.values()) {
                try { arr.put(new JSONObject(json)); } catch (Throwable ignored) {}
            }
            return arr.toString();
        }

        @JavascriptInterface
        public boolean downloadTrack(String id, String title, String artist, String album,
                                     long durationMs, String downloadUrl, String artUrl) {
            if (id == null || id.isEmpty() || downloadUrl == null || downloadUrl.isEmpty()) return false;
            if (!isNetworkAvailable()) {
                putDlState(id, "error", 0, 0, 0, "Internet off hai");
                return false;
            }
            JSONObject existing = findDownloadEntry(id);
            if (existing != null) {
                File f = new File(getOfflineRoot(), existing.optString("fileName"));
                if (f.exists() && f.length() > 1024) {
                    putDlState(id, "done", 100, f.length(), f.length(), "Already saved");
                    return true;
                }
            }
            putDlState(id, "queued", 0, 0, 0, "Queued");
            dlPool.execute(() -> {
                HttpURLConnection conn = null;
                File partFile = null;
                try {
                    ensureOfflineDirs();
                    String sid = safeId(id);
                    partFile = new File(getOfflineRoot(), sid + ".part");
                    putDlState(id, "downloading", 1, 0, 0, "Connecting...");

                    conn = openWithRedirects(downloadUrl, "audio/*,*/*", 20000);
                    int code = conn.getResponseCode();
                    if (code < 200 || code >= 300) {
                        throw new Exception("Download unavailable (HTTP " + code + ")");
                    }
                    String ct = conn.getContentType();
                    String ext = ".mp3";
                    if (ct != null) {
                        String ctl = ct.toLowerCase();
                        if (ctl.contains("mp4") || ctl.contains("m4a") || ctl.contains("aac")) ext = ".m4a";
                        else if (ctl.contains("ogg") || ctl.contains("opus")) ext = ".ogg";
                        else if (ctl.contains("flac")) ext = ".flac";
                        else if (ctl.contains("wav")) ext = ".wav";
                    }
                    long total = conn.getContentLengthLong();
                    long done = 0;
                    byte[] buf = new byte[16 * 1024];
                    long lastPush = 0;

                    try (InputStream is = new BufferedInputStream(conn.getInputStream());
                         FileOutputStream fos = new FileOutputStream(partFile)) {
                        int n;
                        while ((n = is.read(buf)) != -1) {
                            fos.write(buf, 0, n);
                            done += n;
                            long now = System.currentTimeMillis();
                            if (now - lastPush > 220) {
                                int pct = (total > 0) ? (int) Math.min(99, (done * 100L) / total) : 0;
                                putDlState(id, "downloading", pct, done, total, "Downloading...");
                                lastPush = now;
                            }
                        }
                        fos.flush();
                    }
                    if (done < 2048) throw new Exception("Invalid audio file");

                    String finalName = sid + ext;
                    File finalFile = new File(getOfflineRoot(), finalName);
                    if (finalFile.exists()) finalFile.delete();
                    if (!partFile.renameTo(finalFile)) {
                        throw new Exception("Save failed");
                    }

                    boolean hasArt = false;
                    if (artUrl != null && !artUrl.isEmpty() && artUrl.startsWith("http")) {
                        HttpURLConnection ac = null;
                        try {
                            ac = openWithRedirects(artUrl, "image/*,*/*", 10000);
                            if (ac.getResponseCode() >= 200 && ac.getResponseCode() < 300) {
                                File af = new File(getOfflineArtDir(), sid + ".jpg");
                                try (InputStream ais = ac.getInputStream();
                                     FileOutputStream afos = new FileOutputStream(af)) {
                                    byte[] ab = new byte[8192];
                                    int an;
                                    while ((an = ais.read(ab)) != -1) afos.write(ab, 0, an);
                                    afos.flush();
                                }
                                hasArt = af.exists() && af.length() > 500;
                            }
                        } catch (Throwable ignored) {
                        } finally {
                            if (ac != null) { try { ac.disconnect(); } catch (Throwable ignored) {} }
                        }
                    }

                    JSONObject meta = new JSONObject();
                    meta.put("id", id);
                    meta.put("title", title == null ? "Track" : title);
                    meta.put("artist", artist == null ? "Artist" : artist);
                    meta.put("album", album == null ? "MS Offline" : album);
                    meta.put("duration", durationMs);
                    meta.put("fmt", ext.substring(1).toUpperCase());
                    meta.put("fileName", finalName);
                    meta.put("sizeBytes", finalFile.length());
                    meta.put("artUrl", artUrl == null ? "" : artUrl);
                    meta.put("hasLocalArt", hasArt);
                    meta.put("source", "download");
                    meta.put("added", System.currentTimeMillis() / 1000L);
                    upsertDownloadEntry(meta);

                    putDlState(id, "done", 100, finalFile.length(), finalFile.length(), "Saved Offline");
                    evalJs("window.onDownloadDone && window.onDownloadDone('" + sid + "')");
                } catch (Throwable t) {
                    if (partFile != null && partFile.exists()) {
                        try { partFile.delete(); } catch (Throwable ignored) {}
                    }
                    putDlState(id, "error", 0, 0, 0, t.getMessage() != null ? t.getMessage() : "Download failed");
                    evalJs("window.onDownloadError && window.onDownloadError()");
                } finally {
                    if (conn != null) { try { conn.disconnect(); } catch (Throwable ignored) {} }
                }
            });
            return true;
        }

        @JavascriptInterface
        public boolean deleteDownload(String id) {
            if (id == null || id.isEmpty()) return false;
            synchronized (dlIndexLock) {
                JSONArray arr = readDownloadsIndex();
                JSONArray next = new JSONArray();
                boolean removed = false;
                for (int i = 0; i < arr.length(); i++) {
                    JSONObject o = arr.optJSONObject(i);
                    if (o == null) continue;
                    if (id.equals(o.optString("id"))) {
                        File f = new File(getOfflineRoot(), o.optString("fileName"));
                        if (f.exists()) f.delete();
                        File af = new File(getOfflineArtDir(), safeId(id) + ".jpg");
                        if (af.exists()) af.delete();
                        removed = true;
                    } else {
                        next.put(o);
                    }
                }
                writeDownloadsIndex(next);
                dlProgress.remove(id);
                return removed;
            }
        }

        @JavascriptInterface
        public void clearAllDownloads() {
            synchronized (dlIndexLock) {
                JSONArray arr = readDownloadsIndex();
                for (int i = 0; i < arr.length(); i++) {
                    JSONObject o = arr.optJSONObject(i);
                    if (o == null) continue;
                    File f = new File(getOfflineRoot(), o.optString("fileName"));
                    if (f.exists()) f.delete();
                }
                File artDir = getOfflineArtDir();
                if (artDir.exists() && artDir.listFiles() != null) {
                    for (File af : artDir.listFiles()) af.delete();
                }
                writeDownloadsIndex(new JSONArray());
                dlProgress.clear();
            }
        }

        @JavascriptInterface
        public void toggle() {
            runOnUiThread(() -> {
                if (player != null && isPrepared) {
                    try {
                        if (player.isPlaying()) {
                            player.pause(); releaseWakeLock(); updateSessionState(PlaybackState.STATE_PAUSED);
                        } else {
                            requestFocus(); isPausedByFocusLoss = false;
                            player.start(); applySpeedIfPlaying(); acquireWakeLock();
                            updateSessionState(PlaybackState.STATE_PLAYING);
                        }
                    } catch (Throwable ignored) {}
                }
            });
        }

        @JavascriptInterface
        public void pause() {
            runOnUiThread(() -> {
                try {
                    if (player != null && isPrepared && player.isPlaying()) {
                        player.pause(); releaseWakeLock(); updateSessionState(PlaybackState.STATE_PAUSED);
                    }
                } catch (Throwable ignored) {}
            });
        }

        @JavascriptInterface
        public void seek(int ms) {
            runOnUiThread(() -> {
                try {
                    if (player != null && isPrepared) {
                        int dur = 0;
                        try { dur = player.getDuration(); } catch (Throwable ignored) {}
                        if (dur > 0) {
                            player.seekTo(Math.max(0, Math.min(dur, ms)));
                            updateSessionState(player.isPlaying() ? PlaybackState.STATE_PLAYING : PlaybackState.STATE_PAUSED);
                        }
                    }
                } catch (Throwable ignored) {}
            });
        }

        @JavascriptInterface
        public void setSpeed(float speed) {
            currentSpeed = Math.max(0.5f, Math.min(2.5f, speed));
            runOnUiThread(() -> applySpeedIfPlaying());
        }

        @JavascriptInterface
        public String getState() {
            JSONObject o = new JSONObject();
            try {
                boolean playing = false; int pos = 0, dur = 0;
                if (player != null && isPrepared) {
                    try { playing = player.isPlaying(); pos = player.getCurrentPosition(); dur = player.getDuration(); } catch (Throwable ignored) {}
                }
                boolean isLive = isOnlineStream && isPrepared && dur <= 0;
                o.put("playing", playing);
                o.put("buffering", isBuffering);
                o.put("bufPct", bufferPercent);
                o.put("online", isOnlineStream);
                o.put("live", isLive);
                o.put("pos", Math.max(0, pos));
                o.put("dur", Math.max(0, dur));
                o.put("id", currentId);
                o.put("speed", currentSpeed);
            } catch (Throwable ignored) {}
            return o.toString();
        }

        @JavascriptInterface
        public String getEqInfo() {
            JSONObject o = new JSONObject();
            try {
                JSONArray freqs = new JSONArray();
                if (equalizer != null) {
                    short n = equalizer.getNumberOfBands();
                    cachedBandCount = n > 0 ? n : 5;
                    short[] range = equalizer.getBandLevelRange();
                    if (range != null && range.length >= 2) { cachedMinMB = range[0]; cachedMaxMB = range[1]; }
                    for (short i = 0; i < cachedBandCount; i++) freqs.put(equalizer.getCenterFreq(i) / 1000);
                } else {
                    int[] def = new int[]{60, 230, 910, 3600, 14000};
                    for (int f : def) freqs.put(f);
                }
                o.put("bands", cachedBandCount); o.put("minMB", cachedMinMB); o.put("maxMB", cachedMaxMB);
                o.put("freqs", freqs); o.put("enabled", fxEnabled);
                o.put("bass", savedBass); o.put("virt", savedVirt);
            } catch (Throwable ignored) {}
            return o.toString();
        }

        @JavascriptInterface
        public void setEqEnabled(boolean enabled) {
            fxEnabled = enabled;
            runOnUiThread(() -> {
                try { if (equalizer != null) equalizer.setEnabled(enabled); } catch (Throwable ignored) {}
                try { if (bassBoost != null) bassBoost.setEnabled(enabled); } catch (Throwable ignored) {}
                try { if (virtualizer != null) virtualizer.setEnabled(enabled); } catch (Throwable ignored) {}
            });
        }

        @JavascriptInterface
        public void setEqBand(int band, int levelMB) {
            if (band >= 0 && band < savedBands.length) savedBands[band] = levelMB;
            runOnUiThread(() -> {
                try {
                    if (equalizer != null && band >= 0 && band < equalizer.getNumberOfBands()) {
                        short clamped = (short) Math.max(cachedMinMB, Math.min(Math.min(cachedMaxMB, 900), levelMB));
                        equalizer.setBandLevel((short) band, clamped);
                    }
                } catch (Throwable ignored) {}
            });
        }

        @JavascriptInterface
        public void setBass(int strength) {
            savedBass = Math.max(0, Math.min(1000, strength));
            runOnUiThread(() -> {
                try { if (bassBoost != null && bassBoost.getStrengthSupported()) bassBoost.setStrength((short) Math.min(650, savedBass)); } catch (Throwable ignored) {}
            });
        }

        @JavascriptInterface
        public void setVirtualizer(int strength) {
            savedVirt = Math.max(0, Math.min(1000, strength));
            runOnUiThread(() -> {
                try { if (virtualizer != null && virtualizer.getStrengthSupported()) virtualizer.setStrength((short) savedVirt); } catch (Throwable ignored) {}
            });
        }

        @JavascriptInterface
        public void openInstagram() {
            runOnUiThread(() -> {
                try {
                    Intent ig = new Intent(Intent.ACTION_VIEW, Uri.parse("instagram://user?username=_md__sahil_i"));
                    ig.setPackage("com.instagram.android");
                    startActivity(ig);
                } catch (Throwable e) {
                    try {
                        startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse("https://www.instagram.com/_md__sahil_i/")));
                    } catch (Throwable ignored) {}
                }
            });
        }
    }
}

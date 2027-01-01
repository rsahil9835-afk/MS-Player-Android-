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
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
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

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileWriter;
import java.util.HashMap;
import java.util.Map;

public class MainActivity extends Activity {
    private static final int REQ_AUDIO_PERM = 201;
    private static final byte[] NO_ART = new byte[0];
    private final Object artLock = new Object();

    private WebView webView;
    private MediaPlayer player;
    private Equalizer equalizer;
    private BassBoost bassBoost;
    private Virtualizer virtualizer;
    private MediaSession mediaSession;
    private AudioManager audioManager;
    private AudioFocusRequest focusRequest;
    private PowerManager.WakeLock wakeLock;

    private String currentId = "";
    private boolean isPrepared = false;
    private boolean isPausedByFocusLoss = false;
    private boolean noisyReceiverRegistered = false;
    private float currentSpeed = 1.0f;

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
                    if (uri != null && "msart.local".equals(uri.getHost()) && "/art".equals(uri.getPath())) {
                        return serveAlbumArt(uri.getQueryParameter("id"));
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
        if (req == REQ_AUDIO_PERM && webView != null) {
            runOnUiThread(() -> {
                try {
                    if (webView != null) {
                        webView.evaluateJavascript("window.onPermissionUpdated && window.onPermissionUpdated()", null);
                    }
                } catch (Throwable ignored) {}
            });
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
                    runOnUiThread(() -> {
                        try {
                            if (webView != null) webView.evaluateJavascript("window.onMediaNext && window.onMediaNext()", null);
                        } catch (Throwable ignored) {}
                    });
                }

                @Override
                public void onSkipToPrevious() {
                    runOnUiThread(() -> {
                        try {
                            if (webView != null) webView.evaluateJavascript("window.onMediaPrev && window.onMediaPrev()", null);
                        } catch (Throwable ignored) {}
                    });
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
                short lvl = (short) Math.max(cachedMinMB, Math.min(cachedMaxMB, savedBands[i]));
                equalizer.setBandLevel(i, lvl);
            }
            equalizer.setEnabled(fxEnabled);
        } catch (Throwable ignored) { equalizer = null; }

        try {
            bassBoost = new BassBoost(0, sessionId);
            if (bassBoost.getStrengthSupported()) {
                bassBoost.setStrength((short) Math.max(0, Math.min(1000, savedBass)));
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
    }

    private void applySpeedIfPlaying() {
        if (player == null || !isPrepared) return;
        try {
            if (player.isPlaying()) {
                PlaybackParams params = player.getPlaybackParams();
                if (params == null) params = new PlaybackParams();
                params.setSpeed(currentSpeed);
                player.setPlaybackParams(params);
            }
        } catch (Throwable ignored) {}
    }

    private void releasePlayer() {
        isPrepared = false;
        releaseAudioFx();
        releaseWakeLock();
        if (player != null) {
            try { player.stop(); } catch (Throwable ignored) {}
            try { player.reset(); } catch (Throwable ignored) {}
            try { player.release(); } catch (Throwable ignored) {}
            player = null;
        }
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
        releasePlayer();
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
                        arr.put(o);
                    }
                }
            } catch (Throwable ignored) {}
            return arr.toString();
        }

        @JavascriptInterface
        public void play(String id) {
            runOnUiThread(() -> {
                try {
                    releasePlayer();
                    currentId = id;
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
                    mpNew.setOnPreparedListener(mp -> {
                        if (mp != player) return;
                        try {
                            isPrepared = true;
                            attachAudioFx(mp.getAudioSessionId());
                            mp.start();
                            applySpeedIfPlaying();
                            acquireWakeLock();
                            updateSessionState(PlaybackState.STATE_PLAYING);
                        } catch (Throwable ignored) {}
                    });
                    mpNew.setOnCompletionListener(mp -> {
                        if (mp != player) return;
                        releaseWakeLock();
                        updateSessionState(PlaybackState.STATE_PAUSED);
                        try {
                            if (webView != null) webView.evaluateJavascript("window.onTrackEnd && window.onTrackEnd()", null);
                        } catch (Throwable ignored) {}
                    });
                    mpNew.setOnErrorListener((mp, what, extra) -> {
                        if (mp == player) releasePlayer();
                        try {
                            if (webView != null) webView.evaluateJavascript("window.onTrackError && window.onTrackError()", null);
                        } catch (Throwable ignored) {}
                        return true;
                    });
                    mpNew.prepareAsync();
                } catch (Throwable e) {
                    releasePlayer();
                    try {
                        if (webView != null) webView.evaluateJavascript("window.onTrackError && window.onTrackError()", null);
                    } catch (Throwable ignored) {}
                }
            });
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
                        player.seekTo(Math.max(0, ms));
                        updateSessionState(player.isPlaying() ? PlaybackState.STATE_PLAYING : PlaybackState.STATE_PAUSED);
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
                o.put("playing", playing); o.put("pos", pos); o.put("dur", dur);
                o.put("id", currentId); o.put("speed", currentSpeed);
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
                        short clamped = (short) Math.max(cachedMinMB, Math.min(cachedMaxMB, levelMB));
                        equalizer.setBandLevel((short) band, clamped);
                    }
                } catch (Throwable ignored) {}
            });
        }

        @JavascriptInterface
        public void setBass(int strength) {
            savedBass = Math.max(0, Math.min(1000, strength));
            runOnUiThread(() -> {
                try { if (bassBoost != null && bassBoost.getStrengthSupported()) bassBoost.setStrength((short) savedBass); } catch (Throwable ignored) {}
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

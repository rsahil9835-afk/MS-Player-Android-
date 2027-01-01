package com.mdsahil.msplayerv6;

import android.app.Activity;
import android.os.Bundle;
import android.os.Build;
import android.Manifest;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.provider.MediaStore;
import android.webkit.*;
import android.content.Intent;
import android.net.Uri;
import android.content.res.AssetFileDescriptor;
import android.view.View;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.InputStream;
import java.io.FilterInputStream;
import java.io.IOException;
import java.util.HashMap;
import java.util.Map;

public class MainActivity extends Activity {

    WebView webView;
    ValueCallback<Uri[]> fileCallback;

    static final int FILE_REQUEST = 1001;
    static final int AUDIO_PERMISSION = 1002;
    static final String AUDIO_HOST = "https://msplayer.local/audio/";

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        webView = new WebView(this);

        webView.setVerticalScrollBarEnabled(false);
        webView.setHorizontalScrollBarEnabled(false);
        webView.setOverScrollMode(View.OVER_SCROLL_NEVER);
        webView.setLayerType(View.LAYER_TYPE_HARDWARE, null);

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(true);
        settings.setMediaPlaybackRequiresUserGesture(false);

        webView.addJavascriptInterface(new MusicBridge(), "AndroidMusic");

        webView.setWebViewClient(new WebViewClient() {

            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                scanAndNotify();
            }

            @Override
            public WebResourceResponse shouldInterceptRequest(
                    WebView view, WebResourceRequest request) {

                String url = request.getUrl().toString();

                if (url.startsWith(AUDIO_HOST)) {
                    String id = url.substring(AUDIO_HOST.length());
                    return streamAudio(id,
                        request.getRequestHeaders().get("Range"));
                }

                return super.shouldInterceptRequest(view, request);
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(
                    WebView view,
                    ValueCallback<Uri[]> callback,
                    FileChooserParams params) {

                if (fileCallback != null) {
                    fileCallback.onReceiveValue(null);
                }

                fileCallback = callback;

                try {
                    startActivityForResult(
                        params.createIntent(), FILE_REQUEST);
                } catch (Exception e) {
                    fileCallback = null;
                    callback.onReceiveValue(null);
                }

                return true;
            }
        });

        setContentView(webView);
        webView.loadUrl("file:///android_asset/index.html");
    }

    @Override
    protected void onStart() {
        super.onStart();
        requestAudioPermission();
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (webView != null && Build.VERSION.SDK_INT >= 23) {
            if (checkAudioPermission()) {
                scanAndNotify();
            } else {
                requestAudioPermission();
            }
        }
    }

    boolean checkAudioPermission() {
        String permission = Build.VERSION.SDK_INT >= 33
            ? Manifest.permission.READ_MEDIA_AUDIO
            : Manifest.permission.READ_EXTERNAL_STORAGE;

        return checkSelfPermission(permission)
            == PackageManager.PERMISSION_GRANTED;
    }

    void requestAudioPermission() {
        String permission = Build.VERSION.SDK_INT >= 33
            ? Manifest.permission.READ_MEDIA_AUDIO
            : Manifest.permission.READ_EXTERNAL_STORAGE;

        if (checkSelfPermission(permission)
                != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(
                new String[]{permission}, AUDIO_PERMISSION);
        } else {
            scanAndNotify();
        }
    }

    @Override
    public void onRequestPermissionsResult(
            int requestCode, String[] permissions, int[] results) {

        super.onRequestPermissionsResult(
            requestCode, permissions, results);

        if (requestCode == AUDIO_PERMISSION &&
            results.length > 0 &&
            results[0] == PackageManager.PERMISSION_GRANTED) {
            scanAndNotify();
        }
    }

    void scanAndNotify() {
        if (webView == null) return;

        webView.post(() -> webView.evaluateJavascript(
            "if(window.onDeviceMusicScan) window.onDeviceMusicScan();",
            null));
    }

    class MusicBridge {

        @JavascriptInterface
        public String scanAudio() {
            JSONArray songs = new JSONArray();

            if (!checkAudioPermission()) return "[]";

            Uri collection =
                MediaStore.Audio.Media.EXTERNAL_CONTENT_URI;

            String[] projection = {
                MediaStore.Audio.Media._ID,
                MediaStore.Audio.Media.TITLE,
                MediaStore.Audio.Media.ARTIST,
                MediaStore.Audio.Media.ALBUM,
                MediaStore.Audio.Media.DURATION
            };

            String selection =
                MediaStore.Audio.Media.IS_MUSIC + " != 0";

            try (Cursor cursor = getContentResolver().query(
                    collection, projection, selection, null,
                    MediaStore.Audio.Media.TITLE + " ASC")) {

                if (cursor != null) {
                    while (cursor.moveToNext()) {
                        long id = cursor.getLong(0);

                        JSONObject item = new JSONObject();
                        item.put("id", "device_" + id);
                        item.put("title", cursor.getString(1));
                        item.put("artist", cursor.getString(2));
                        item.put("album", cursor.getString(3));
                        item.put("duration", cursor.getLong(4));
                        item.put("streamUrl", AUDIO_HOST + id);

                        songs.put(item);
                    }
                }

            } catch (Exception e) {
                return "[]";
            }

            return songs.toString();
        }
    }

    WebResourceResponse streamAudio(String id, String range) {
        AssetFileDescriptor afd = null;

        try {
            long mediaId = Long.parseLong(id);

            Uri uri = Uri.withAppendedPath(
                MediaStore.Audio.Media.EXTERNAL_CONTENT_URI,
                String.valueOf(mediaId));

            afd = getContentResolver().openAssetFileDescriptor(uri, "r");

            if (afd == null) return null;

            long total = afd.getLength();
            if (total <= 0) total = afd.getParcelFileDescriptor().getStatSize();
            long start = 0;
            long end = total > 0 ? total - 1 : -1;
            int status = 200;

            if (range != null && total > 0 &&
                range.startsWith("bytes=")) {

                String[] parts = range.substring(6).split("-", 2);
                start = Long.parseLong(parts[0]);
                if (parts.length > 1 && !parts[1].isEmpty()) {
                    end = Long.parseLong(parts[1]);
                }

                if (start >= total || end < start) {
                    afd.close();
                    return new WebResourceResponse(
                        "text/plain", "UTF-8", 416,
                        "Range Not Satisfiable",
                        new HashMap<String, String>(),
                        null);
                }

                end = Math.min(end, total - 1);
                status = 206;
            }

            InputStream input = afd.createInputStream();

            long skipped = 0;
            while (skipped < start) {
                long n = input.skip(start - skipped);
                if (n <= 0) {
                    if (input.read() == -1) break;
                    n = 1;
                }
                skipped += n;
            }

            long length = total > 0 ? end - start + 1 : -1;

            if (length > 0) {
                input = new LimitedInputStream(input, length);
            }

            String mime = getContentResolver().getType(uri);
            if (mime == null) mime = "audio/*";

            Map<String, String> headers = new HashMap<>();
            headers.put("Accept-Ranges", "bytes");
            headers.put("Cache-Control", "no-cache");
            headers.put("Access-Control-Allow-Origin", "*");
            headers.put("Access-Control-Allow-Headers", "Range");
            headers.put("Access-Control-Expose-Headers", "Content-Range, Content-Length, Accept-Ranges");

            if (length > 0) {
                headers.put("Content-Length", String.valueOf(length));
            }

            if (status == 206) {
                headers.put("Content-Range",
                    "bytes " + start + "-" + end + "/" + total);
            }

            return new WebResourceResponse(
                mime, null, status,
                status == 206 ? "Partial Content" : "OK",
                headers, input);

        } catch (Exception e) {
            if (afd != null) {
                try { afd.close(); } catch (Exception ignored) {}
            }
            return null;
        }
    }

    static class LimitedInputStream extends FilterInputStream {
        long remaining;

        LimitedInputStream(InputStream input, long length) {
            super(input);
            remaining = length;
        }

        @Override
        public int read() throws IOException {
            if (remaining <= 0) return -1;
            int value = super.read();
            if (value != -1) remaining--;
            return value;
        }

        @Override
        public int read(byte[] buffer, int offset, int length)
                throws IOException {
            if (remaining <= 0) return -1;
            int count = super.read(
                buffer, offset,
                (int)Math.min(length, remaining));
            if (count > 0) remaining -= count;
            return count;
        }
    }

    @Override
    protected void onActivityResult(
            int requestCode, int resultCode, Intent data) {

        super.onActivityResult(requestCode, resultCode, data);

        if (requestCode == FILE_REQUEST && fileCallback != null) {
            fileCallback.onReceiveValue(
                WebChromeClient.FileChooserParams.parseResult(
                    resultCode, data));
            fileCallback = null;
        }
    }

    @Override
    public void onBackPressed() {
        if (webView.canGoBack()) {
            webView.goBack();
        } else {
            super.onBackPressed();
        }
    }
}

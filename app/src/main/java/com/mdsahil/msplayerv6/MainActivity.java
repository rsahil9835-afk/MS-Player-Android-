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
import org.json.JSONArray;
import org.json.JSONObject;

public class MainActivity extends Activity {
    WebView webView;
    ValueCallback<Uri[]> fileCallback;
    static final int FILE_REQUEST = 1001;
    static final int AUDIO_PERMISSION = 1002;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        webView = new WebView(this);
        webView.getSettings().setJavaScriptEnabled(true);
        webView.getSettings().setDomStorageEnabled(true);
        webView.getSettings().setAllowFileAccess(true);
        webView.getSettings().setMediaPlaybackRequiresUserGesture(false);

        webView.addJavascriptInterface(new MusicBridge(), "AndroidMusic");

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                scanAndNotify();
            }
        });
        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view,
                ValueCallback<Uri[]> callback, FileChooserParams params) {
                fileCallback = callback;
                startActivityForResult(params.createIntent(), FILE_REQUEST);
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

    void requestAudioPermission() {
        String permission = Build.VERSION.SDK_INT >= 33
            ? Manifest.permission.READ_MEDIA_AUDIO
            : Manifest.permission.READ_EXTERNAL_STORAGE;

        if (checkSelfPermission(permission) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{permission}, AUDIO_PERMISSION);
        } else {
            scanAndNotify();
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode,
        String[] permissions, int[] results) {
        super.onRequestPermissionsResult(requestCode, permissions, results);
        if (requestCode == AUDIO_PERMISSION &&
            results.length > 0 &&
            results[0] == PackageManager.PERMISSION_GRANTED) {
            scanAndNotify();
        }
    }

    void scanAndNotify() {
        webView.post(() -> webView.evaluateJavascript(
            "if(window.onDeviceMusicScan) window.onDeviceMusicScan();", null));
    }

    class MusicBridge {
        @JavascriptInterface
        public String scanAudio() {
            JSONArray songs = new JSONArray();
            Uri collection = MediaStore.Audio.Media.EXTERNAL_CONTENT_URI;
            String[] projection = {
                MediaStore.Audio.Media._ID,
                MediaStore.Audio.Media.TITLE,
                MediaStore.Audio.Media.ARTIST,
                MediaStore.Audio.Media.ALBUM,
                MediaStore.Audio.Media.DURATION
            };
            String selection = MediaStore.Audio.Media.IS_MUSIC + " != 0";

            try (Cursor cursor = getContentResolver().query(
                collection, projection, selection, null,
                MediaStore.Audio.Media.TITLE + " ASC")) {

                if (cursor != null) {
                    while (cursor.moveToNext()) {
                        JSONObject item = new JSONObject();
                        long id = cursor.getLong(0);
                        item.put("id", "device_" + id);
                        item.put("title", cursor.getString(1));
                        item.put("artist", cursor.getString(2));
                        item.put("album", cursor.getString(3));
                        item.put("duration", cursor.getLong(4));
                        item.put("uri", Uri.withAppendedPath(collection,
                            String.valueOf(id)).toString());
                        songs.put(item);
                    }
                }
            } catch (Exception e) {
                return "[]";
            }
            return songs.toString();
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == FILE_REQUEST && fileCallback != null) {
            fileCallback.onReceiveValue(
                WebChromeClient.FileChooserParams.parseResult(resultCode, data));
            fileCallback = null;
        }
    }

    @Override
    public void onBackPressed() {
        if (webView.canGoBack()) webView.goBack();
        else super.onBackPressed();
    }
}

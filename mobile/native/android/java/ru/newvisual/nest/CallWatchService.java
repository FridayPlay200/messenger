package ru.newvisual.nest;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;

import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;

/**
 * Keeps one long-lived HTTP connection to the server while Nest is closed.
 *
 * <p>There is no Firebase project for this self-hosted build, so a WebView that Android has
 * frozen cannot be woken by a remote push. A foreground service is the one mechanism Android
 * gives a sideloaded app for staying alive: it keeps a small notification visible, holds the
 * SSE stream open, and posts the same full-screen call notification the in-app plugin uses
 * when a {@code call} event arrives. Tapping Answer or Decline launches MainActivity with the
 * usual deep link, so the page remains the only code that actually joins or rejects a call.
 *
 * <p>This is intentionally not a message sync service. Chat messages still arrive through the
 * socket while the app is open and through Web Push otherwise; this stream exists only so an
 * incoming call can ring a phone whose owner has swiped Nest away.
 */
public class CallWatchService extends Service {

    public static final String ACTION_START = "ru.newvisual.nest.CALL_WATCH_START";
    public static final String ACTION_STOP = "ru.newvisual.nest.CALL_WATCH_STOP";
    public static final String EXTRA_SERVER = "server";
    public static final String EXTRA_TOKEN = "token";

    private static final String CHANNEL_ID = "nest-call-watch";
    private static final int NOTIFICATION_ID = 0x4e455357; // "NESW"
    private static final String PREFS = "nest_call_watch";
    private static final String PREF_SERVER = "server";
    private static final String PREF_TOKEN = "token";

    private volatile boolean running = false;
    private Thread thread = null;
    private HttpURLConnection connection = null;

    public static void start(Context context, String server, String token) {
        if (context == null || server == null || server.isEmpty() || token == null || token.isEmpty()) return;
        SharedPreferences prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        prefs.edit().putString(PREF_SERVER, server).putString(PREF_TOKEN, token).apply();
        Intent intent = new Intent(context, CallWatchService.class);
        intent.setAction(ACTION_START);
        intent.putExtra(EXTRA_SERVER, server);
        intent.putExtra(EXTRA_TOKEN, token);
        try {
            ContextCompat.startForegroundService(context, intent);
        } catch (Exception ignored) {
            /* Android 12+ may refuse a foreground start from the background. The app starts
               this while it is visible, so the only realistic failure is a manufacturer
               restriction; the in-app socket still covers that case. */
        }
    }

    public static void stop(Context context) {
        if (context == null) return;
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().clear().apply();
        try {
            context.stopService(new Intent(context, CallWatchService.class));
        } catch (Exception ignored) {
            /* Already gone. */
        }
    }

    @Override
    public void onDestroy() {
        running = false;
        disconnect();
        stopForeground(true);
        super.onDestroy();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && ACTION_STOP.equals(intent.getAction())) {
            getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().clear().apply();
            running = false;
            disconnect();
            stopForeground(true);
            stopSelf();
            return START_NOT_STICKY;
        }

        String server = intent == null ? null : intent.getStringExtra(EXTRA_SERVER);
        String token = intent == null ? null : intent.getStringExtra(EXTRA_TOKEN);
        if (server == null || server.isEmpty() || token == null || token.isEmpty()) {
            SharedPreferences prefs = getSharedPreferences(PREFS, Context.MODE_PRIVATE);
            server = prefs.getString(PREF_SERVER, "");
            token = prefs.getString(PREF_TOKEN, "");
        }
        if (server == null || server.isEmpty() || token == null || token.isEmpty()) {
            stopSelf();
            return START_NOT_STICKY;
        }

        createChannel();
        startForegroundNotification();

        if (!running) {
            running = true;
            final String watchServer = server;
            final String watchToken = token;
            thread = new Thread(() -> watch(watchServer, watchToken), "nest-call-watch");
            thread.setDaemon(true);
            thread.start();
        }
        return START_STICKY;
    }

    private void startForegroundNotification() {
        Intent open = new Intent(this, MainActivity.class);
        open.setAction(Intent.ACTION_MAIN);
        open.addCategory(Intent.CATEGORY_LAUNCHER);
        open.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);

        int pendingFlags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) pendingFlags |= PendingIntent.FLAG_IMMUTABLE;
        PendingIntent content = PendingIntent.getActivity(this, NOTIFICATION_ID, open, pendingFlags);

        Notification notification = new NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle(getString(R.string.nest_watch_title))
            .setContentText(getString(R.string.nest_watch_text))
            .setContentIntent(content)
            .setOngoing(true)
            .setAutoCancel(false)
            .setSilent(true)
            .setPriority(NotificationCompat.PRIORITY_MIN)
            .setShowWhen(false)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .build();

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            startForeground(NOTIFICATION_ID, notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_REMOTE_MESSAGING);
        } else {
            startForeground(NOTIFICATION_ID, notification);
        }
    }

    private void createChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager manager = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (manager == null) return;
        NotificationChannel channel = new NotificationChannel(
            CHANNEL_ID, getString(R.string.nest_channel_watch), NotificationManager.IMPORTANCE_MIN);
        channel.setDescription(getString(R.string.nest_channel_watch_desc));
        channel.setShowBadge(false);
        channel.setSound(null, null);
        manager.createNotificationChannel(channel);
    }

    private void watch(String server, String token) {
        long backoff = 2000;
        while (running) {
            HttpURLConnection conn = null;
            try {
                String base = server.endsWith("/") ? server.substring(0, server.length() - 1) : server;
                String url = base + "/api/native/watch?token=" + URLEncoder.encode(token, "UTF-8");
                conn = (HttpURLConnection) new URL(url).openConnection();
                conn.setRequestMethod("GET");
                conn.setConnectTimeout(15000);
                /* SSE is an endless response; a finite read timeout would reconnect every few
                   seconds and keep the phone awake for no reason. */
                conn.setReadTimeout(0);
                conn.setRequestProperty("Accept", "text/event-stream");
                conn.setRequestProperty("Cache-Control", "no-cache");
                conn.setRequestProperty("User-Agent", "NestAndroid/4.4");
                /* Tuna's public tunnel serves an HTML warning unless a client opts out. */
                conn.setRequestProperty("tuna-skip-browser-warning", "1");
                conn.connect();
                int code = conn.getResponseCode();
                if (code == 401 || code == 403) {
                    /* The session was revoked (logout on another device, password change).
                       Reconnecting with the same token would only hammer the server, and a
                       sticky service with a dead token would keep an empty "ready" card in
                       the shade forever. Drop the stored credentials and stop. */
                    running = false;
                    getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().clear().apply();
                    new android.os.Handler(getMainLooper()).post(() -> {
                        stopForeground(true);
                        stopSelf();
                    });
                    break;
                }
                if (code < 200 || code >= 300) throw new IllegalStateException("HTTP " + code);

                connection = conn;
                backoff = 2000;
                try (BufferedReader reader = new BufferedReader(
                        new InputStreamReader(conn.getInputStream(), StandardCharsets.UTF_8))) {
                    String event = null;
                    StringBuilder data = new StringBuilder();
                    String line;
                    while (running && (line = reader.readLine()) != null) {
                        if (line.isEmpty()) {
                            if (event != null) dispatch(event, data.toString());
                            event = null;
                            data.setLength(0);
                        } else if (line.startsWith("event:")) {
                            event = line.substring(6).trim();
                        } else if (line.startsWith("data:")) {
                            if (data.length() > 0) data.append('\n');
                            data.append(line.substring(5).trim());
                        }
                        /* A comment (`: ping`) is skipped: it exists only to keep the tunnel
                           from closing an idle response. */
                    }
                }
            } catch (Exception err) {
                /* Network loss, airplane mode and a server restart all land here. Sleep, then
                   reconnect with a capped backoff so a dead tunnel does not drain the battery. */
                if (!running) break;
                try {
                    Thread.sleep(backoff);
                } catch (InterruptedException interrupted) {
                    Thread.currentThread().interrupt();
                    break;
                }
                backoff = Math.min(backoff * 2, 60000);
            } finally {
                disconnect(conn);
            }
        }
    }

    private void dispatch(String event, String data) {
        if (event == null || data == null || data.isEmpty()) return;
        try {
            if ("call".equals(event)) {
                JSONObject obj = new JSONObject(data);
                String callId = obj.optString("callId", "");
                if (callId.isEmpty()) return;
                String title = obj.optString("title", getString(R.string.nest_incoming_call));
                String body = obj.optString("body", getString(R.string.nest_tap_answer));
                String acceptLabel = obj.optString("acceptLabel", getString(R.string.nest_call_answer));
                String declineLabel = obj.optString("declineLabel", getString(R.string.nest_call_decline));
                NestNativePlugin.showCallNotification(
                    this, callId, title, body, acceptLabel, declineLabel);
            } else if ("call-ended".equals(event)) {
                JSONObject obj = new JSONObject(data);
                NestNativePlugin.cancelCallNotification(this, obj.optString("callId", ""));
            }
        } catch (Exception ignored) {
            /* A malformed frame must not kill the watcher; the next call still rings. */
        }
    }

    private void disconnect() {
        disconnect(connection);
        connection = null;
    }

    private void disconnect(HttpURLConnection conn) {
        if (conn == null) return;
        try { conn.disconnect(); } catch (Exception ignored) { /* already closed */ }
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}

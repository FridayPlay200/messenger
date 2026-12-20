package ru.newvisual.nest;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.DownloadManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.media.AudioDeviceInfo;
import android.media.AudioManager;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.provider.Settings;
import android.webkit.WebView;
import android.widget.Toast;

import androidx.core.app.NotificationManagerCompat;
import androidx.core.content.ContextCompat;
import androidx.core.content.FileProvider;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.List;

/**
 * The native half of the features a WebView cannot reach on its own.
 *
 * <p>Everything here has a web fallback (or an honest "not available on this platform"),
 * so the app is fully usable in a browser. On a phone these methods replace a browser
 * approximation with the real system facility:
 *
 * <ul>
 *   <li>{@code showMessageNotification} — a notification with an inline reply action,
 *       grouped by chat, plus a summary group notification for several unread chats.</li>
 *   <li>{@code showIncomingCall} — a full-screen intent that rings over the lock screen.</li>
 *   <li>{@code setAudioRoute} — asking {@link AudioManager} for earpiece/speaker/Bluetooth
 *       instead of hoping {@code setSinkId} exists.</li>
 *   <li>{@code takeSharedFiles} — the share sheet's payload, copied to a readable cache and
 *       served over loopback (see {@link SharedFiles}).</li>
 *   <li>{@code getLaunchLink} — the deep link that started the process, consumed once.</li>
 * </ul>
 */
@CapacitorPlugin(
    name = "NestNative",
    permissions = {
        /* `strings`, not `name`: Capacitor's annotation takes String[] and an optional alias,
           and the alias is what `requestPermissionForAlias` above looks up. */
        @Permission(alias = "notifications", strings = { "android.permission.POST_NOTIFICATIONS" }),
        @Permission(alias = "bluetooth", strings = { "android.permission.BLUETOOTH_CONNECT" }),
    }
)
public class NestNativePlugin extends Plugin {

    private static final String CHANNEL_MESSAGES = "nest-messages";
    private static final String CHANNEL_SILENT = "nest-messages-silent";
    static final String CHANNEL_CALLS = "nest-calls";
    private static final String GROUP_MESSAGES = "ru.newvisual.nest.MESSAGES";

    /** The launch intent's data, kept until the web layer asks for it once. */
    private static String pendingLink = null;

    /** The live plugin, so MainActivity can report a PiP mode change without a bridge call. */
    private static NestNativePlugin instance = null;

    /** The APK download currently in flight, if any. DownloadManager reports completion by
     *  id, so keeping the id is how the receiver knows this is our update and not a media
     *  download the user started from the chat. */
    private long pendingUpdateId = -1;
    private String pendingUpdateName = "";
    private String pendingUpdateSha256 = "";
    private BroadcastReceiver updateReceiver = null;

    static void rememberLink(String url) {
        if (url != null && !url.isEmpty()) pendingLink = url;
    }

    @Override
    public void load() {
        instance = this;
        createChannels();
        watchUpdates();
    }

    @Override
    protected void handleOnDestroy() {
        if (updateReceiver != null) {
            try { getContext().unregisterReceiver(updateReceiver); }
            catch (Exception ignored) { /* already gone with the activity */ }
            updateReceiver = null;
        }
        super.handleOnDestroy();
    }

    /** Called from MainActivity when the system enters or leaves PiP. */
    static void notifyPipChanged(boolean active) {
        if (instance == null) return;
        JSObject out = new JSObject();
        out.put("active", active);
        instance.notifyListeners("pipChanged", out);
    }

    private void createChannels() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager manager = (NotificationManager) getContext().getSystemService(Context.NOTIFICATION_SERVICE);
        if (manager == null) return;

        NotificationChannel messages = new NotificationChannel(
            CHANNEL_MESSAGES, getContext().getString(R.string.nest_channel_messages),
            NotificationManager.IMPORTANCE_HIGH);
        messages.setDescription(getContext().getString(R.string.nest_channel_messages_desc));
        messages.enableVibration(true);
        messages.setShowBadge(true);
        manager.createNotificationChannel(messages);

        /* Silent messages get a channel that makes no sound and does not vibrate. A channel is
           immutable once created, so this one is separate from the normal messages channel
           rather than a flag the user could have flipped to "loud". */
        NotificationChannel quiet = new NotificationChannel(
            CHANNEL_SILENT, getContext().getString(R.string.nest_channel_silent),
            NotificationManager.IMPORTANCE_LOW);
        quiet.setDescription(getContext().getString(R.string.nest_channel_silent_desc));
        quiet.setSound(null, null);
        quiet.enableVibration(false);
        quiet.setShowBadge(true);
        manager.createNotificationChannel(quiet);

        /* Calls get their own channel at maximum importance so the ring is not silenced by
           a user who turned message sounds down. */
        ensureCallChannel(getContext());
    }

    /* ------------------------------------------------------------------ */
    /* notifications                                                       */
    /* ------------------------------------------------------------------ */

    @PluginMethod
    public void requestNotificationPermission(PluginCall call) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
            JSObject out = new JSObject();
            out.put("granted", NotificationManagerCompat.from(getContext()).areNotificationsEnabled());
            call.resolve(out);
            return;
        }
        if (getPermissionState("notifications") == com.getcapacitor.PermissionState.GRANTED) {
            JSObject out = new JSObject();
            out.put("granted", true);
            call.resolve(out);
            return;
        }
        requestPermissionForAlias("notifications", call, "notificationsCallback");
    }

    @PermissionCallback
    private void notificationsCallback(PluginCall call) {
        JSObject out = new JSObject();
        out.put("granted", getPermissionState("notifications") == com.getcapacitor.PermissionState.GRANTED);
        call.resolve(out);
    }

    /**
     * Posts one message notification. `group` is the chat id, which makes every message from
     * one conversation stack together instead of filling the shade; `summary` is set on the
     * last one to draw the "3 messages from Ann" header.
     */
    @PluginMethod
    public void showMessageNotification(PluginCall call) {
        String chatId = call.getString("chatId", "0");
        String title = call.getString("title", "Nest");
        String body = call.getString("body", "");
        String avatarUrl = call.getString("avatarUrl", null);
        Integer count = call.getInt("count", 1);
        Boolean summary = call.getBoolean("summary", false);
        Boolean silent = call.getBoolean("silent", false);

        Intent open = new Intent(getContext(), MainActivity.class);
        open.setAction(Intent.ACTION_VIEW);
        String link = call.getString("link", null);
        if (link != null) open.setData(Uri.parse(link));
        open.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) flags |= PendingIntent.FLAG_IMMUTABLE;

        PendingIntent content = PendingIntent.getActivity(
            getContext(), ("chat:" + chatId).hashCode(), open, flags);

        Notification.Builder builder;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            /* Silence is a property of the channel from Android 8 on, so a silent message goes
               to its own channel instead of trying to mute a ringing one. */
            String channel = silent ? CHANNEL_SILENT : CHANNEL_MESSAGES;
            builder = new Notification.Builder(getContext(), channel);
        } else {
            builder = new Notification.Builder(getContext());
        }

        builder.setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle(summary ? title : (count > 1 ? title + " (" + count + ")" : title))
            .setContentText(body)
            .setStyle(new Notification.BigTextStyle().bigText(body))
            .setContentIntent(content)
            .setAutoCancel(true)
            .setGroup(GROUP_MESSAGES)
            .setGroupSummary(summary)
            .setWhen(System.currentTimeMillis())
            .setShowWhen(true);

        if (silent) {
            /* Below Android 8 the silence is the absence of the DEFAULT_ALL flags, because
               Notification.Builder has no setSilent() at any API level. */
            builder.setOnlyAlertOnce(true);
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
                builder.setDefaults(0).setVibrate(null).setSound(null);
            }
        } else {
            builder.setDefaults(Notification.DEFAULT_ALL);
        }
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O && Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            builder.setPriority(summary ? Notification.PRIORITY_LOW : Notification.PRIORITY_HIGH);
        }

        /* Inline reply: a RemoteInput attached to the activity intent. The typed text lands
           in a bundle that MainActivity reads back, not in the intent's data. */
        String replyKey = call.getString("replyKey", "nest.reply");
        String replyLabel = call.getString("replyLabel", getContext().getString(R.string.nest_reply));
        String replyHint = call.getString("replyPlaceholder", getContext().getString(R.string.nest_reply_hint));
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N && call.getBoolean("inlineReply", true).booleanValue()) {
            android.app.RemoteInput input = new android.app.RemoteInput.Builder(replyKey)
                .setLabel(replyHint)
                .build();
            Intent replyIntent = new Intent(getContext(), MainActivity.class);
            replyIntent.setAction("ru.newvisual.nest.REPLY");
            replyIntent.putExtra("chatId", chatId);
            replyIntent.putExtra("replyKey", replyKey);
            PendingIntent replyPending = PendingIntent.getActivity(
                getContext(), ("reply:" + chatId).hashCode(), replyIntent, flags);
            Notification.Action action = new Notification.Action.Builder(
                android.graphics.drawable.Icon.createWithResource(getContext(), R.mipmap.ic_launcher),
                replyLabel, replyPending).addRemoteInput(input).build();
            builder.addAction(action);
        }

        NotificationManagerCompat manager = NotificationManagerCompat.from(getContext());
        try {
            manager.notify(("chat:" + chatId).hashCode(), builder.build());
        } catch (SecurityException err) {
            /* POST_NOTIFICATIONS was denied between the permission prompt and this message;
               the chat itself must still receive the text, so failing to draw the shade is
               not allowed to reject the plugin call. */
        }
        call.resolve();
    }

    @PluginMethod
    public void cancelNotification(PluginCall call) {
        String chatId = call.getString("chatId", "0");
        /* The page closes a ringing call with the same method, passing `call:<id>`; that is a
           different notification key from a chat, so both forms resolve here instead of
           adding a second plugin method for one line of logic. */
        String key = chatId.startsWith("call:") ? chatId : "chat:" + chatId;
        NotificationManagerCompat.from(getContext()).cancel(key.hashCode());
        call.resolve();
    }

    @PluginMethod
    public void cancelAllNotifications(PluginCall call) {
        NotificationManagerCompat.from(getContext()).cancelAll();
        call.resolve();
    }

    static void ensureCallChannel(Context context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager manager = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (manager == null || manager.getNotificationChannel(CHANNEL_CALLS) != null) return;
        NotificationChannel calls = new NotificationChannel(
            CHANNEL_CALLS, context.getString(R.string.nest_channel_calls),
            NotificationManager.IMPORTANCE_HIGH);
        calls.setDescription(context.getString(R.string.nest_channel_calls_desc));
        calls.enableVibration(true);
        calls.setBypassDnd(true);
        calls.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        manager.createNotificationChannel(calls);
    }

    /**
     * Builds and posts the one notification that represents a ringing call. The in-app plugin
     * and the background watcher service both call this, so a call looks identical whether the
     * page is alive or the phone is asleep.
     */
    static void showCallNotification(Context context, String callId, String title, String body) {
        showCallNotification(context, callId, title, body,
            context.getString(R.string.nest_call_answer),
            context.getString(R.string.nest_call_decline));
    }

    static void showCallNotification(Context context, String callId, String title, String body,
                                     String acceptLabel, String declineLabel) {
        ensureCallChannel(context);
        if (acceptLabel == null || acceptLabel.isEmpty()) {
            acceptLabel = context.getString(R.string.nest_call_answer);
        }
        if (declineLabel == null || declineLabel.isEmpty()) {
            declineLabel = context.getString(R.string.nest_call_decline);
        }

        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) flags |= PendingIntent.FLAG_IMMUTABLE;

        Intent open = new Intent(context, MainActivity.class);
        open.setAction(Intent.ACTION_VIEW);
        open.setData(Uri.parse("nest://call/" + callId));
        open.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent full = PendingIntent.getActivity(context, ("call:" + callId).hashCode(), open, flags);

        Intent answer = new Intent(context, MainActivity.class);
        answer.setAction(Intent.ACTION_VIEW);
        answer.setData(Uri.parse("nest://call/" + callId + "?action=accept"));
        answer.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent answerPending = PendingIntent.getActivity(
            context, ("answer:" + callId).hashCode(), answer, flags);

        Intent decline = new Intent(context, MainActivity.class);
        decline.setAction("ru.newvisual.nest.DECLINE");
        decline.setData(Uri.parse("nest://call/" + callId));
        decline.putExtra("decline", true);
        PendingIntent declinePending = PendingIntent.getActivity(
            context, ("decline:" + callId).hashCode(), decline, flags);

        Notification.Builder builder = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
            ? new Notification.Builder(context, CHANNEL_CALLS)
            : new Notification.Builder(context);

        builder.setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle(title == null || title.isEmpty()
                ? context.getString(R.string.nest_incoming_call) : title)
            .setContentText(body == null || body.isEmpty()
                ? context.getString(R.string.nest_tap_answer) : body)
            .setCategory(Notification.CATEGORY_CALL)
            .setOngoing(true)
            .setAutoCancel(false)
            .setContentIntent(full)
            .setFullScreenIntent(full, true)
            .setVisibility(Notification.VISIBILITY_PUBLIC)
            .setDefaults(Notification.DEFAULT_ALL);

        /* A ring nobody answers must not sit in the shade forever. setTimeoutAfter is API 26;
           below it the server's call timeout and the in-app teardown end it. */
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) builder.setTimeoutAfter(60_000);

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            builder.addAction(new Notification.Action.Builder(
                android.graphics.drawable.Icon.createWithResource(context, R.mipmap.ic_launcher),
                acceptLabel, answerPending).build());
            builder.addAction(new Notification.Action.Builder(
                android.graphics.drawable.Icon.createWithResource(context, R.mipmap.ic_launcher),
                declineLabel, declinePending).build());
        }

        NotificationManagerCompat manager = NotificationManagerCompat.from(context);
        try {
            manager.notify(("call:" + callId).hashCode(), builder.build());
        } catch (SecurityException err) {
            /* POST_NOTIFICATIONS was denied. The in-app ring still runs; only the system
               notification is unavailable. */
        }
    }

    static void cancelCallNotification(Context context, String callId) {
        try {
            NotificationManagerCompat.from(context).cancel(("call:" + callId).hashCode());
        } catch (Exception ignored) { /* already gone */ }
    }

    /**
     * Incoming call: a notification with a full-screen intent, so the phone rings and lights
     * up even when locked. Answer/decline are two activities intents that carry the call id.
     */
    @PluginMethod
    public void showIncomingCall(PluginCall call) {
        String callId = call.getString("callId", "");
        String title = call.getString("title", getContext().getString(R.string.nest_incoming_call));
        String body = call.getString("body", getContext().getString(R.string.nest_tap_answer));
        String acceptLabel = call.getString("acceptLabel", getContext().getString(R.string.nest_call_answer));
        String declineLabel = call.getString("declineLabel", getContext().getString(R.string.nest_call_decline));
        if (callId == null || callId.isEmpty()) {
            call.reject("missing callId");
            return;
        }
        showCallNotification(getContext(), callId, title, body, acceptLabel, declineLabel);
        call.resolve();
    }

    /** Starts the long-lived background watcher that rings when the app is not running. */
    @PluginMethod
    public void startCallWatch(PluginCall call) {
        String server = call.getString("server", "");
        String token = call.getString("token", "");
        if (server == null || server.isEmpty() || token == null || token.isEmpty()) {
            call.resolve();
            return;
        }
        CallWatchService.start(getContext(), server, token);
        call.resolve();
    }

    @PluginMethod
    public void stopCallWatch(PluginCall call) {
        CallWatchService.stop(getContext());
        call.resolve();
    }

    @PluginMethod
    public void vibrate(PluginCall call) {
        Integer ms = call.getInt("ms", 60);
        Vibrator v = (Vibrator) getContext().getSystemService(Context.VIBRATOR_SERVICE);
        if (v != null && v.hasVibrator()) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                v.vibrate(VibrationEffect.createOneShot(ms, VibrationEffect.DEFAULT_AMPLITUDE));
            } else {
                v.vibrate(ms);
            }
        }
        call.resolve();
    }

    /* ------------------------------------------------------------------ */
    /* audio routing                                                       */
    /* ------------------------------------------------------------------ */

    @PluginMethod
    public void setAudioRoute(PluginCall call) {
        String route = call.getString("route", "speaker");
        AudioManager manager = (AudioManager) getContext().getSystemService(Context.AUDIO_SERVICE);
        JSObject out = new JSObject();
        if (manager == null) {
            out.put("route", route);
            out.put("applied", false);
            call.resolve(out);
            return;
        }

        /* `mode` decides which routes the system will actually honour: a call needs
           MODE_IN_COMMUNICATION before Bluetooth SCO becomes available. */
        if ("earpiece".equals(route) || "speaker".equals(route) || "bluetooth".equals(route)) {
            manager.setMode(AudioManager.MODE_IN_COMMUNICATION);
        } else {
            manager.setMode(AudioManager.MODE_NORMAL);
        }

        boolean applied = false;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            /* Android 12 replaced the old boolean setters with a device list. */
            AudioDeviceInfo target = pickDevice(manager, route);
            if (target != null) {
                applied = manager.setCommunicationDevice(target);
            } else if ("speaker".equals(route)) {
                manager.setCommunicationDevice(null);
                applied = true;
            }
        } else {
            manager.setSpeakerphoneOn("speaker".equals(route));
            if ("bluetooth".equals(route)) {
                manager.startBluetoothSco();
                manager.setBluetoothScoOn(true);
                applied = true;
            } else {
                manager.stopBluetoothSco();
                manager.setBluetoothScoOn(false);
                applied = true;
            }
        }

        out.put("route", route);
        out.put("applied", applied);
        call.resolve(out);
    }

    private AudioDeviceInfo pickDevice(AudioManager manager, String route) {
        for (AudioDeviceInfo device : manager.getAvailableCommunicationDevices()) {
            int type = device.getType();
            if ("bluetooth".equals(route)
                && (type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO || type == AudioDeviceInfo.TYPE_BLE_HEADSET)) {
                return device;
            }
            if ("earpiece".equals(route) && type == AudioDeviceInfo.TYPE_BUILTIN_EARPIECE) {
                return device;
            }
            if ("speaker".equals(route) && type == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER) {
                return device;
            }
            if ("wired".equals(route)
                && (type == AudioDeviceInfo.TYPE_WIRED_HEADSET || type == AudioDeviceInfo.TYPE_WIRED_HEADPHONES)) {
                return device;
            }
        }
        return null;
    }

    /** What the phone currently routes call audio to, for the in-call sheet's checkmark. */
    @PluginMethod
    public void getAudioRoute(PluginCall call) {
        AudioManager manager = (AudioManager) getContext().getSystemService(Context.AUDIO_SERVICE);
        JSObject out = new JSObject();
        String route = "speaker";
        boolean bluetooth = false;
        if (manager != null) {
            AudioDeviceInfo active = Build.VERSION.SDK_INT >= Build.VERSION_CODES.S
                ? manager.getCommunicationDevice() : null;
            int type = active != null ? active.getType()
                : (manager.isSpeakerphoneOn() ? AudioDeviceInfo.TYPE_BUILTIN_SPEAKER
                    : AudioDeviceInfo.TYPE_BUILTIN_EARPIECE);
            if (type == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER) route = "speaker";
            else if (type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO || type == AudioDeviceInfo.TYPE_BLE_HEADSET) {
                route = "bluetooth";
                bluetooth = true;
            } else if (type == AudioDeviceInfo.TYPE_WIRED_HEADSET
                || type == AudioDeviceInfo.TYPE_WIRED_HEADPHONES
                || type == AudioDeviceInfo.TYPE_USB_HEADSET) route = "wired";
            else route = "earpiece";
        }
        out.put("route", route);
        out.put("bluetooth", bluetooth);
        call.resolve(out);
    }

    /* ------------------------------------------------------------------ */
    /* share sheet                                                         */
    /* ------------------------------------------------------------------ */

    @PluginMethod
    public void consumeSharedFiles(PluginCall call) {
        /* The URIs come from the activity, not from the caller: the activity saw the actual
           intent, and trusting a string from JavaScript would let the page read any content
           URI it liked. */
        String urls = MainActivity.takeSharedUris();
        JSArray out = new JSArray();
        if (urls == null || urls.isEmpty()) {
            JSObject payload = new JSObject();
            payload.put("files", out);
            call.resolve(payload);
            return;
        }
        String[] parts = urls.split("\\n");
        for (String raw : parts) {
            if (raw.trim().isEmpty()) continue;
            try {
                Uri uri = Uri.parse(raw.trim());
                String mime = getContext().getContentResolver().getType(uri);
                String name = "shared-" + System.currentTimeMillis();
                File dir = new File(getContext().getCacheDir(), "shared");
                if (!dir.exists() && !dir.mkdirs()) continue;
                File target = new File(dir, name);
                try (InputStream in = getContext().getContentResolver().openInputStream(uri);
                     OutputStream fileOut = new FileOutputStream(target)) {
                    if (in == null) continue;
                    byte[] buffer = new byte[8192];
                    int read;
                    while ((read = in.read(buffer)) != -1) fileOut.write(buffer, 0, read);
                }
                String served = SharedFiles.get().publish(target, mime == null ? "application/octet-stream" : mime, name);
                if (served == null) continue;
                JSObject item = new JSObject();
                item.put("url", served);
                item.put("mime", mime == null ? "application/octet-stream" : mime);
                item.put("name", name);
                item.put("size", target.length());
                out.put(item);
            } catch (Exception err) {
                /* One unreadable share target must not lose the others. */
            }
        }
        JSObject payload = new JSObject();
        payload.put("files", out);
        call.resolve(payload);
    }

    /* ------------------------------------------------------------------ */
    /* launch link                                                         */
    /* ------------------------------------------------------------------ */

    /** The last launch link, consumed once. A cold start's link is queued by the activity. */
    @PluginMethod
    public void getLaunchLink(PluginCall call) {
        JSObject out = new JSObject();
        out.put("link", pendingLink);
        pendingLink = null;
        call.resolve(out);
    }

    /** A call declined from the notification's action, so the page can end the ring. */
    @PluginMethod
    public void getDeclinedCall(PluginCall call) {
        JSObject out = new JSObject();
        out.put("callId", MainActivity.takeDeclinedCall());
        call.resolve(out);
    }

    /** The reply text arrives through a RemoteInput bundle, so the notification's reply
     *  action must be an activity (not a broadcast) to be allowed to read it. */
    @PluginMethod
    public void getPendingReply(PluginCall call) {
        String packed = MainActivity.takeReply();
        JSObject out = new JSObject();
        if (packed == null) {
            out.put("text", null);
            out.put("chatId", null);
            call.resolve(out);
            return;
        }
        int split = packed.indexOf('\u0000');
        if (split < 0) {
            out.put("chatId", null);
            out.put("text", packed);
        } else {
            out.put("chatId", packed.substring(0, split));
            out.put("text", packed.substring(split + 1));
        }
        call.resolve(out);
    }

    /**
     * Hands a media URL to Android's DownloadManager. The WebView cannot save a response that
     * needs a bearer token: `download` on an anchor is ignored for a cross-origin request, so
     * the file never reaches the phone. DownloadManager accepts both the URL and the header,
     * and the download keeps going when the app is closed.
     */
    @PluginMethod
    public void downloadFile(PluginCall call) {
        String url = call.getString("url");
        String name = call.getString("name", "nest-file");
        String token = call.getString("token", null);
        JSObject out = new JSObject();
        if (url == null || url.isEmpty()) {
            out.put("started", false);
            call.resolve(out);
            return;
        }
        try {
            android.app.DownloadManager manager = (android.app.DownloadManager)
                getContext().getSystemService(Context.DOWNLOAD_SERVICE);
            if (manager == null) {
                out.put("started", false);
                call.resolve(out);
                return;
            }
            android.app.DownloadManager.Request request =
                new android.app.DownloadManager.Request(Uri.parse(url));
            request.setTitle(name);
            request.setDescription("Nest");
            request.setNotificationVisibility(
                android.app.DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
            request.setDestinationInExternalPublicDir(
                android.os.Environment.DIRECTORY_DOWNLOADS, name);
            if (token != null && !token.isEmpty()) {
                request.addRequestHeader("Authorization", "Bearer " + token);
            }
            manager.enqueue(request);
            out.put("started", true);
        } catch (Exception err) {
            out.put("started", false);
            out.put("error", err.getMessage());
        }
        call.resolve(out);
    }

    /**
     * Downloads the APK that matches the running server and hands it to Android's installer.
     *
     * <p>A sideloaded app cannot replace itself silently: Android always shows the installer
     * screen, and on Android 8+ the user must have allowed "install unknown apps" for Nest.
     * When that permission is missing this opens the system setting instead of failing with
     * a generic error, and the page tells the user to tap Update again afterwards.
     *
     * <p>The file goes to the app's own external files directory, which needs no storage
     * permission on any supported version. FileProvider turns it into a content:// URI, which
     * is the only form an installer intent may carry since Android 7.
     */
    @PluginMethod
    public void installUpdate(PluginCall call) {
        JSObject out = new JSObject();
        Context context = getContext();
        String url = call.getString("url");
        String name = call.getString("name", "Nest-update.apk");
        String sha256 = call.getString("sha256", "");
        if (url == null || url.isEmpty()) {
            out.put("started", false);
            call.resolve(out);
            return;
        }
        /* An APK without a published hash cannot be verified, and an empty hash used to skip
           the check entirely. Refuse before downloading anything. */
        if (sha256 == null || sha256.trim().isEmpty()) {
            out.put("started", false);
            out.put("error", "missing checksum");
            call.resolve(out);
            return;
        }
        /* Never let a server-supplied name escape the downloads folder or keep a path. */
        name = new File(name == null ? "" : name).getName();
        if (name.isEmpty()) name = "Nest-update.apk";
        if (!name.toLowerCase().endsWith(".apk")) name = name + ".apk";

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
            !context.getPackageManager().canRequestPackageInstalls()) {
            try {
                Intent settings = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:" + context.getPackageName()));
                settings.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                context.startActivity(settings);
            } catch (Exception ignored) { /* the page's message still explains the step */ }
            out.put("started", false);
            out.put("needsPermission", true);
            call.resolve(out);
            return;
        }

        try {
            DownloadManager manager = (DownloadManager) context.getSystemService(Context.DOWNLOAD_SERVICE);
            if (manager == null) {
                out.put("started", false);
                call.resolve(out);
                return;
            }
            DownloadManager.Request request = new DownloadManager.Request(Uri.parse(url));
            request.setTitle(context.getString(R.string.nest_update_title));
            request.setDescription(context.getString(R.string.nest_update_desc));
            request.setMimeType("application/vnd.android.package-archive");
            request.setNotificationVisibility(
                DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
            request.setDestinationInExternalFilesDir(
                context, Environment.DIRECTORY_DOWNLOADS, name);
            /* The tunnel's interstitial is HTML; without this header the "APK" would be a
               browser-warning page and the installer would reject it as corrupt. */
            request.addRequestHeader("tuna-skip-browser-warning", "1");
            pendingUpdateId = manager.enqueue(request);
            pendingUpdateName = name;
            pendingUpdateSha256 = sha256 == null ? "" : sha256.trim().toLowerCase();
            out.put("started", true);
        } catch (Exception err) {
            out.put("started", false);
            out.put("error", err.getMessage());
        }
        call.resolve(out);
    }

    /** Listen once for DownloadManager's completion broadcast, for the lifetime of the app. */
    private void watchUpdates() {
        if (updateReceiver != null) return;
        updateReceiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context context, Intent intent) {
                long id = intent.getLongExtra(DownloadManager.EXTRA_DOWNLOAD_ID, -1);
                if (id < 0 || id != pendingUpdateId) return;
                pendingUpdateId = -1;
                finishUpdate(context, id);
            }
        };
        IntentFilter filter = new IntentFilter(DownloadManager.ACTION_DOWNLOAD_COMPLETE);
        try {
            if (Build.VERSION.SDK_INT >= 33) {
                getContext().registerReceiver(updateReceiver, filter, Context.RECEIVER_EXPORTED);
            } else {
                getContext().registerReceiver(updateReceiver, filter);
            }
        } catch (Exception ignored) {
            /* registration is best effort; the download still lands in Downloads */
            updateReceiver = null;
        }
    }

    /** Verify the finished download, then open the package installer. */
    private void finishUpdate(Context context, long id) {
        DownloadManager manager = (DownloadManager) context.getSystemService(Context.DOWNLOAD_SERVICE);
        if (manager == null) {
            updateToast(context.getString(R.string.nest_update_unavailable));
            return;
        }
        File file = null;
        int status = DownloadManager.STATUS_FAILED;
        try (Cursor cursor = manager.query(new DownloadManager.Query().setFilterById(id))) {
            if (cursor != null && cursor.moveToFirst()) {
                status = cursor.getInt(cursor.getColumnIndexOrThrow(DownloadManager.COLUMN_STATUS));
                int uriColumn = cursor.getColumnIndex(DownloadManager.COLUMN_LOCAL_URI);
                if (uriColumn >= 0) {
                    String local = cursor.getString(uriColumn);
                    if (local != null && local.startsWith("file://")) {
                        file = new File(Uri.parse(local).getPath());
                    }
                }
            }
        } catch (Exception ignored) { /* fall back to the known destination below */ }
        if (status != DownloadManager.STATUS_SUCCESSFUL) {
            updateToast(context.getString(R.string.nest_update_failed));
            return;
        }
        if (file == null || !file.exists()) {
            File dir = context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
            if (dir != null) file = new File(dir, pendingUpdateName);
        }
        if (file == null || !file.exists()) {
            updateToast(context.getString(R.string.nest_update_missing));
            return;
        }
        if (pendingUpdateSha256.isEmpty() ||
            !pendingUpdateSha256.equals(fileSha256(file))) {
            //noinspection ResultOfMethodCallIgnored
            file.delete();
            updateToast(context.getString(R.string.nest_update_checksum));
            return;
        }
        try {
            Uri apk = FileProvider.getUriForFile(
                context, context.getPackageName() + ".fileprovider", file);
            Intent install = new Intent(Intent.ACTION_VIEW);
            install.setDataAndType(apk, "application/vnd.android.package-archive");
            install.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
            context.startActivity(install);
        } catch (Exception err) {
            updateToast(context.getString(R.string.nest_update_installer));
        }
    }

    private static String fileSha256(File file) {
        try (InputStream in = new FileInputStream(file)) {
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            byte[] buffer = new byte[8192];
            int read;
            while ((read = in.read(buffer)) > 0) digest.update(buffer, 0, read);
            StringBuilder out = new StringBuilder();
            for (byte b : digest.digest()) out.append(String.format("%02x", b));
            return out.toString();
        } catch (Exception err) {
            return "";
        }
    }

    private void updateToast(String text) {
        try {
            new Handler(Looper.getMainLooper())
                .post(() -> Toast.makeText(getContext(), text, Toast.LENGTH_LONG).show());
        } catch (Exception ignored) { /* no window to show it on */ }
    }

    /** Open a link in the system browser. Used when the server has no matching package. */
    @PluginMethod
    public void openUrl(PluginCall call) {
        String url = call.getString("url");
        if (url != null && !url.isEmpty()) {
            try {
                Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(intent);
            } catch (Exception ignored) { /* no browser, or an invalid URL */ }
        }
        call.resolve();
    }

    @PluginMethod
    public void copyToClipboard(PluginCall call) {
        String text = call.getString("text", "");
        android.content.ClipboardManager cm = (android.content.ClipboardManager)
            getContext().getSystemService(Context.CLIPBOARD_SERVICE);
        if (cm != null) cm.setPrimaryClip(android.content.ClipData.newPlainText("Nest", text));
        call.resolve();
    }

    /** True when a Bluetooth headset is connected, so the call sheet can show the row. */
    @PluginMethod
    public void bluetoothAvailable(PluginCall call) {
        boolean present = false;
        AudioManager manager = (AudioManager) getContext().getSystemService(Context.AUDIO_SERVICE);
        if (manager != null) {
            /* getAvailableCommunicationDevices() returns a List, getDevices() an array; the
               two branches are kept apart rather than coerced into one type. */
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                for (AudioDeviceInfo device : manager.getAvailableCommunicationDevices()) {
                    if (isBluetooth(device.getType())) { present = true; break; }
                }
            } else {
                for (AudioDeviceInfo device : manager.getDevices(AudioManager.GET_DEVICES_OUTPUTS)) {
                    if (isBluetooth(device.getType())) { present = true; break; }
                }
            }
        }
        JSObject out = new JSObject();
        out.put("available", present);
        call.resolve(out);
    }

    /**
     * Tells the activity whether leaving the app should enter Picture-in-Picture, and whether
     * the picture is a video (16:9) or an avatar (1:1). Called when a call becomes active and
     * again when it ends.
     */
    @PluginMethod
    public void setCallActive(PluginCall call) {
        boolean active = Boolean.TRUE.equals(call.getBoolean("active", false));
        boolean video = Boolean.TRUE.equals(call.getBoolean("video", false));
        MainActivity.setCallActive(active, video);
        call.resolve();
    }

    /**
     * Starts the foreground service that keeps a connected call alive when the user switches
     * apps. Separate from {@link #setCallActive} because that one is a PiP flag and must not
     * hold a microphone service for a call that is still ringing.
     */
    @PluginMethod
    public void startCallService(PluginCall call) {
        String title = call.getString("title", getContext().getString(R.string.nest_call_default));
        boolean video = Boolean.TRUE.equals(call.getBoolean("video", false));
        CallForegroundService.start(getContext(), title, video);
        call.resolve();
    }

    @PluginMethod
    public void stopCallService(PluginCall call) {
        CallForegroundService.stop(getContext());
        call.resolve();
    }

    /**
     * Enters the system PiP window now. The explicit button uses this; leaving the app during
     * a call is handled by MainActivity.onUserLeaveHint without a round trip through the page.
     */
    @PluginMethod
    public void enterPictureInPicture(PluginCall call) {
        final boolean video = Boolean.TRUE.equals(call.getBoolean("video", false));
        JSObject out = new JSObject();
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O || !(getActivity() instanceof MainActivity)) {
            out.put("entered", false);
            call.resolve(out);
            return;
        }
        final MainActivity activity = (MainActivity) getActivity();
        activity.runOnUiThread(() -> {
            boolean entered = activity.enterCallPip(video);
            out.put("entered", entered);
            call.resolve(out);
        });
    }

    private static boolean isBluetooth(int type) {
        return type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO
            || type == AudioDeviceInfo.TYPE_BLUETOOTH_A2DP
            || type == AudioDeviceInfo.TYPE_BLE_HEADSET;
    }
}

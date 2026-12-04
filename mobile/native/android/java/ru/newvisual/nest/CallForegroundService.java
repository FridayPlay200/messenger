package ru.newvisual.nest;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.net.Uri;
import android.os.Build;
import android.os.IBinder;

import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;

/**
 * Keeps an active call alive when the app is no longer the foreground activity.
 *
 * <p>A WebView with a live PeerConnection is still a process the system may freeze the moment
 * the user switches to another app. PiP only covers the case where the picture stays visible;
 * an audio call, or a call whose PiP was dismissed, needs a foreground service or Android kills
 * the microphone and the call drops. The notification is deliberately quiet (the ringing one
 * comes from {@link NestNativePlugin#showIncomingCall}) because the user is already on the call.
 *
 * <p>Android 14 requires the service to declare <em>why</em> it is running and to hold the
 * matching runtime permission. Both are in the manifest template; starting without RECORD_AUDIO
 * would throw, so the caller only starts this once a call is actually connected.
 */
public class CallForegroundService extends Service {

    public static final String ACTION_START = "ru.newvisual.nest.CALL_START";
    public static final String ACTION_STOP = "ru.newvisual.nest.CALL_STOP";
    public static final String EXTRA_TITLE = "title";
    public static final String EXTRA_VIDEO = "video";

    private static final String CHANNEL_ID = "nest-call-service";
    private static final int NOTIFICATION_ID = 0x4e455354; // "NEST"

    public static void start(Context context, String title, boolean video) {
        Intent intent = new Intent(context, CallForegroundService.class);
        intent.setAction(ACTION_START);
        intent.putExtra(EXTRA_TITLE, title == null ? context.getString(R.string.nest_call_default) : title);
        intent.putExtra(EXTRA_VIDEO, video);
        try {
            ContextCompat.startForegroundService(context, intent);
        } catch (Exception ignored) {
            /* Starting a microphone service from the background is refused by the system on
               Android 12+. The call itself keeps running in the WebView; this is only the
               guarantee that it survives a switch to another app. */
        }
    }

    public static void stop(Context context) {
        /* stopService is allowed from the background; startService(ACTION_STOP) is not, so a
           call that ended while the app was in another app used to leave the ongoing
           notification and the microphone service running. onDestroy() does the cleanup. */
        try {
            context.stopService(new Intent(context, CallForegroundService.class));
        } catch (Exception ignored) {
            /* Already gone. */
        }
    }

    @Override
    public void onDestroy() {
        stopForeground(true);
        super.onDestroy();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent == null || ACTION_STOP.equals(intent.getAction())) {
            stopForeground(true);
            stopSelf();
            return START_NOT_STICKY;
        }

        createChannel();

        Intent open = new Intent(this, MainActivity.class);
        open.setAction(Intent.ACTION_MAIN);
        open.addCategory(Intent.CATEGORY_LAUNCHER);
        open.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);

        int pendingFlags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            pendingFlags |= PendingIntent.FLAG_IMMUTABLE;
        }
        PendingIntent content = PendingIntent.getActivity(
            this, NOTIFICATION_ID, open, pendingFlags);

        Notification notification = new NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle(intent.getStringExtra(EXTRA_TITLE))
            .setContentText(getString(R.string.nest_call_in_progress))
            .setContentIntent(content)
            .setOngoing(true)
            .setAutoCancel(false)
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setShowWhen(false)
            .build();

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            int type = ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE;
            if (intent.getBooleanExtra(EXTRA_VIDEO, false) && Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                type |= ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA;
            }
            try {
                startForeground(NOTIFICATION_ID, notification, type);
            } catch (Exception err) {
                /* A missing runtime permission must not crash the call. */
                stopSelf();
                return START_NOT_STICKY;
            }
        } else {
            startForeground(NOTIFICATION_ID, notification);
        }
        return START_NOT_STICKY;
    }

    private void createChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager manager = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (manager == null) return;
        NotificationChannel channel = new NotificationChannel(
            CHANNEL_ID, getString(R.string.nest_call_service_channel), NotificationManager.IMPORTANCE_LOW);
        channel.setDescription(getString(R.string.nest_call_service_channel_desc));
        channel.setShowBadge(false);
        channel.setSound(null, null);
        manager.createNotificationChannel(channel);
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}

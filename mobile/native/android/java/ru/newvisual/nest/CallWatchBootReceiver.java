package ru.newvisual.nest;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;

/**
 * Brings the closed-app call watcher back after a reboot or an app update.
 *
 * <p>{@link CallWatchService} is a sticky foreground service, which keeps it alive when the
 * user swipes the task away, but Android does not restart sticky services after a device
 * reboot until something starts them again. Without this receiver a phone that was rebooted
 * would stay silent for incoming calls until Nest was opened by hand — exactly the case the
 * watcher exists to cover. The service remembers its server and token in private
 * preferences, so the receiver only has to hand those back to {@code start()}.
 *
 * <p>Both actions are protected system broadcasts: only the platform can send them, so making
 * the receiver exported lets the system reach it and nobody else.
 */
public class CallWatchBootReceiver extends BroadcastReceiver {

    private static final String PREFS = "nest_call_watch";
    private static final String PREF_SERVER = "server";
    private static final String PREF_TOKEN = "token";

    @Override
    public void onReceive(Context context, Intent intent) {
        if (context == null || intent == null) return;
        String action = intent.getAction();
        if (!Intent.ACTION_BOOT_COMPLETED.equals(action)
                && !Intent.ACTION_MY_PACKAGE_REPLACED.equals(action)) return;
        SharedPreferences prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        String server = prefs.getString(PREF_SERVER, "");
        String token = prefs.getString(PREF_TOKEN, "");
        if (server == null || server.isEmpty() || token == null || token.isEmpty()) return;
        CallWatchService.start(context, server, token);
    }
}

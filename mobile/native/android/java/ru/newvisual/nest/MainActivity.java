package ru.newvisual.nest;

import android.app.PictureInPictureParams;
import android.app.RemoteInput;
import android.content.Intent;
import android.content.res.Configuration;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.util.Rational;

import com.getcapacitor.BridgeActivity;

import java.util.ArrayList;

/**
 * The activity Capacitor generates is an empty shell; this one is the single place where the
 * outside world hands data to the web app.
 *
 * <p>Three kinds of incoming intent matter, and all of them arrive here because the activity
 * is {@code singleTask}: a deep link, a share-sheet payload, and an inline reply. Nothing is
 * routed from here — the page is the only router — so a link that arrives before the page has
 * loaded is queued instead of dropped.
 */
public class MainActivity extends BridgeActivity {

    /** URIs from a share intent, waiting for the page to consume them. */
    private static final ArrayList<String> sharedUris = new ArrayList<>();

    /** Text typed in a notification's inline reply, with the chat it belongs to. */
    private static String replyText = null;
    private static String replyChat = null;

    /** A call the user declined from the notification's action button. */
    private static String declinedCall = null;

    /** The activity that is currently on screen, for the PiP flag pushed from JavaScript. */
    private static MainActivity current = null;

    /** Whether a call is live, and whether it has video, so leaving the app can enter PiP. */
    private static boolean callActive = false;
    private static boolean callVideo = false;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        current = this;
        registerPlugin(NestNativePlugin.class);
        super.onCreate(savedInstanceState);
        inspect(getIntent(), true);
    }

    @Override
    public void onDestroy() {
        if (current == this) current = null;
        super.onDestroy();
    }

    /**
     * Called by the plugin when a call becomes active or ends. Android 12+ can enter PiP on
     * its own when the user swipes home, but only after the activity has declared that it is
     * allowed; older versions go through onUserLeaveHint below. Both paths use the same flag.
     */
    static void setCallActive(boolean active, boolean video) {
        callActive = active;
        callVideo = video;
        final MainActivity activity = current;
        if (activity != null) activity.runOnUiThread(activity::applyPipParams);
    }

    private void applyPipParams() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        try {
            PictureInPictureParams.Builder params = new PictureInPictureParams.Builder()
                .setAspectRatio(new Rational(callVideo ? 16 : 1, callVideo ? 9 : 1));
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                params.setAutoEnterEnabled(callActive);
            }
            setPictureInPictureParams(params.build());
        } catch (Exception err) {
            /* A device without PiP support simply keeps the normal call screen. */
        }
    }

    /** Enter the system PiP window now. Returns false when the platform refuses. */
    boolean enterCallPip(boolean video) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return false;
        if (isInPictureInPictureMode()) return true;
        try {
            PictureInPictureParams.Builder params = new PictureInPictureParams.Builder()
                .setAspectRatio(new Rational(video ? 16 : 1, video ? 9 : 1));
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                params.setSeamlessResizeEnabled(false);
            }
            return enterPictureInPictureMode(params.build());
        } catch (Exception err) {
            return false;
        }
    }

    @Override
    public void onUserLeaveHint() {
        super.onUserLeaveHint();
        /* Pressing Home during a call should keep the picture visible. API 31+ may already
           have entered PiP through auto-enter; the guard makes the two paths idempotent. */
        if (callActive) enterCallPip(callVideo);
    }

    @Override
    public void onPictureInPictureModeChanged(boolean inPip, Configuration config) {
        super.onPictureInPictureModeChanged(inPip, config);
        NestNativePlugin.notifyPipChanged(inPip);
    }

    @Override
    public void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        inspect(intent, false);
    }

    private void inspect(Intent intent, boolean coldStart) {
        if (intent == null) return;

        /* Declining a call from the notification must end it without opening anything: the
           web layer is told once and closes the ring itself. The flag is checked before the
           data URI, because that URI is the very link a tap would follow — routing it as well
           would answer the call the user just refused. */
        if (intent.getBooleanExtra("decline", false)) {
            Uri declineData = intent.getData();
            if (declineData != null) {
                declinedCall = declineData.toString();
                return;
            }
        }

        /* Inline reply first: it carries text *and* a chat id, and its data URI is the same
           link a tap would produce, so it must not be treated as a plain open. */
        Bundle remote = RemoteInput.getResultsFromIntent(intent);
        String replyKey = intent.getStringExtra("replyKey");
        if (remote != null && replyKey != null) {
            CharSequence text = remote.getCharSequence(replyKey);
            if (text != null && text.length() > 0) {
                replyText = text.toString();
                replyChat = intent.getStringExtra("chatId");
            }
        }

        String action = intent.getAction();
        if (Intent.ACTION_SEND.equals(action)) {
            Uri uri = intent.getParcelableExtra(Intent.EXTRA_STREAM);
            if (uri != null && !sharedUris.contains(uri.toString())) sharedUris.add(uri.toString());
        } else if (Intent.ACTION_SEND_MULTIPLE.equals(action)) {
            ArrayList<Uri> list = intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
            if (list != null) {
                for (Uri uri : list) {
                    if (uri != null && !sharedUris.contains(uri.toString())) sharedUris.add(uri.toString());
                }
            }
        }

        Uri data = intent.getData();
        if (data != null) {
            /* A notification's full-screen call intent and a normal link both land here. */
            NestNativePlugin.rememberLink(data.toString());
        } else if (replyChat != null) {
            NestNativePlugin.rememberLink("nest://chat/" + replyChat);
        }
    }

    /** The call id the user declined from a notification, consumed once. */
    static String takeDeclinedCall() {
        String value = declinedCall;
        declinedCall = null;
        return value;
    }

    /** Called by the plugin; the list is handed over once and then cleared. */
    static String takeSharedUris() {
        if (sharedUris.isEmpty()) return null;
        StringBuilder out = new StringBuilder();
        for (String uri : sharedUris) {
            if (out.length() > 0) out.append('\n');
            out.append(uri);
        }
        sharedUris.clear();
        return out.toString();
    }

    static String takeReply() {
        if (replyText == null) return null;
        String value = replyChat == null ? replyText : replyChat + "\u0000" + replyText;
        replyText = null;
        replyChat = null;
        return value;
    }
}

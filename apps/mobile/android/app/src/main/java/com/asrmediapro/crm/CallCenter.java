package com.asrmediapro.crm;

import android.annotation.SuppressLint;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.telecom.CallAudioState;
import android.telecom.DisconnectCause;
import android.telecom.PhoneAccount;
import android.telecom.PhoneAccountHandle;
import android.telecom.TelecomManager;
import android.util.Log;
import androidx.annotation.RequiresApi;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;

/**
 * The phone's side of a call (docs/MOBILE-APP.md "Calls"): it rings, takes Answer and Decline, and keeps the call going
 * while the app is in the background. The call itself (its sound, WebRTC) is the web page's; CallsPlugin joins the two.
 * One call at a time. Everything here runs on the main thread.
 */
final class CallCenter {

    static final String TAG = "AsrCalls";
    /** The caller gives up after 45 seconds; the server says so, and this is for when that never arrives. */
    static final long RING_MS = 60_000;
    /** After Answer, the page has this long to open and take the call. */
    private static final long TAKE_MS = 45_000;

    @SuppressLint("StaticFieldLeak") // the application's context
    private static CallCenter instance;

    static CallCenter get(Context context) {
        if (instance == null) instance = new CallCenter(context.getApplicationContext());
        return instance;
    }

    private final Context context;
    private final Handler main = new Handler(Looper.getMainLooper());
    private Call call;
    private boolean answered;
    /** The page has the call: it ends it, or a new page without a call does. */
    private boolean taken;
    private boolean shown;
    private CallConnection connection;
    private IncomingCallActivity screen;
    private CallsPlugin page;
    private final List<JSObject> waiting = new ArrayList<>();
    /** Calls that are over here: a push about one that comes late (or twice) doesn't ring. */
    private final Set<String> over = new LinkedHashSet<>();

    private CallCenter(Context context) {
        this.context = context;
    }

    static void onMain(Runnable r) {
        if (Looper.myLooper() == Looper.getMainLooper()) r.run();
        else new Handler(Looper.getMainLooper()).post(r);
    }

    // ── From the server ──────────────────────────────────────────────────────────────────────────────────────────

    void ring(Call incoming) {
        if (over.contains(incoming.id) || is(incoming.id)) return;
        if (call != null) {
            if (answered) return; // the server doesn't ring someone who's on a call
            finish(DisconnectCause.MISSED);
        }
        call = incoming;
        answered = taken = shown = false;
        send("ringing", new JSObject());
        after(RING_MS, incoming.id, () -> {
            if (!answered) finish(DisconnectCause.MISSED);
        });
        if (!addToTelecom(incoming)) show(incoming.id);
        // Some phones never answer addNewIncomingCall: it rings without them.
        else after(1500, incoming.id, () -> show(incoming.id));
    }

    /** The server says it stopped ringing: answered on another device, declined, missed or cancelled. */
    void stopped(Call c) {
        // Answered here, and the page is on its way or has it: the page knows better.
        if (is(c.id) && answered && (taken || "answered".equals(c.state))) return;
        if (is(c.id)) finish("answered".equals(c.state) ? DisconnectCause.ANSWERED_ELSEWHERE : "declined".equals(c.state) ? DisconnectCause.REJECTED : DisconnectCause.MISSED);
        else done(c.id);
    }

    // ── From the person ──────────────────────────────────────────────────────────────────────────────────────────

    /** Answer, on the notification, the full screen, a headset or a watch. `open`: the app comes up now (not behind a locked screen). */
    void answer(String id, boolean open) {
        if (!is(id) || answered) return;
        answered = true;
        if (connection != null) connection.setActive();
        CallNotifications.cancelIncoming(context);
        CallService.start(context, call);
        JSObject data = new JSObject();
        data.put("url", call.url);
        send("answered", data);
        after(TAKE_MS, id, () -> {
            if (!taken) finish(DisconnectCause.ERROR);
        });
        if (open) openApp();
    }

    /** Decline while it rings, Hang up once answered. */
    void hangUp(String id, Runnable then) {
        if (!is(id)) {
            // The app was stopped meanwhile and doesn't know the call any more: it's still declined.
            done(id);
            CallNotifications.cancelIncoming(context);
            CallNotifications.decline(context, id, then);
            return;
        }
        send("ended", new JSObject());
        // Only stops a call that's still ringing; one the page has taken is ended by the page.
        CallNotifications.decline(context, id, then);
        finish(answered ? DisconnectCause.LOCAL : DisconnectCause.REJECTED);
    }

    // ── From the page ────────────────────────────────────────────────────────────────────────────────────────────

    void attach(CallsPlugin plugin) {
        page = plugin;
        for (JSObject e : waiting) plugin.send(e.getString("event"), e);
        waiting.clear();
    }

    void detach(CallsPlugin plugin) {
        if (page != plugin) return;
        page = null;
        // The app was closed, and the page with it: so is its call.
        if (taken) finish(DisconnectCause.LOCAL);
    }

    void update(String id, String state) {
        if ("ended".equals(state)) {
            if (is(id)) finish(DisconnectCause.LOCAL);
            else done(id);
            return;
        }
        if (!is(id)) {
            done(id); // answered in the page before its push got here
            return;
        }
        taken = true;
        if (!answered) {
            answered = true;
            if (connection != null) connection.setActive();
            CallNotifications.cancelIncoming(context);
            closeScreen();
        }
        // Again once it's connected: the microphone may only now be allowed.
        CallService.start(context, call);
    }

    /** A fresh page without a call: one the page before it had is over. */
    void idle() {
        if (call != null && taken) finish(DisconnectCause.LOCAL);
    }

    void setSpeaker(boolean on) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && connection != null) {
            connection.setAudioRoute(on ? CallAudioState.ROUTE_SPEAKER : CallAudioState.ROUTE_WIRED_OR_EARPIECE);
        }
    }

    /** The call that rings or is on, or null. */
    Call current() {
        return call;
    }

    // ── The pieces ───────────────────────────────────────────────────────────────────────────────────────────────

    boolean is(String id) {
        return call != null && call.id.equals(id);
    }

    boolean rings(String id) {
        return is(id) && !answered;
    }

    void setScreen(IncomingCallActivity activity) {
        screen = activity;
    }

    void clearScreen(IncomingCallActivity activity) {
        if (screen == activity) screen = null;
    }

    /** Telecom took the call. False when it's over already. */
    @RequiresApi(Build.VERSION_CODES.O)
    boolean connected(CallConnection c) {
        if (!is(c.callId)) return false;
        connection = c;
        if (answered) c.setActive();
        return true;
    }

    /** The ringing notification, with the full screen when the phone is locked. */
    void show(String id) {
        if (!rings(id) || shown) return;
        shown = true;
        CallNotifications.showIncoming(context, call);
    }

    void openApp() {
        Intent open = new Intent(context, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        try {
            (screen != null ? screen : context).startActivity(open);
        } catch (RuntimeException e) {
            Log.w(TAG, "the app couldn't open", e); // the call's notification opens it
        }
    }

    private void finish(int cause) {
        if (call == null) return;
        done(call.id);
        call = null;
        answered = taken = shown = false;
        if (page == null) waiting.clear(); // a page that opens later asks the server
        if (connection != null) {
            connection.setDisconnected(new DisconnectCause(cause));
            connection.destroy();
            connection = null;
        }
        CallNotifications.cancelIncoming(context);
        CallService.stop(context);
        closeScreen();
    }

    private void closeScreen() {
        if (screen != null) screen.finish();
    }

    private void done(String id) {
        over.add(id);
        if (over.size() > 20) over.remove(over.iterator().next());
    }

    private void after(long ms, String id, Runnable r) {
        main.postDelayed(() -> {
            if (is(id)) r.run();
        }, ms);
    }

    private void send(String event, JSObject data) {
        data.put("event", event);
        data.put("callId", call.id);
        if (page != null) page.send(event, data);
        else waiting.add(data);
    }

    /** Tells Android about the call, so it's treated as one: headsets, cars, watches, and other apps' calls. */
    private boolean addToTelecom(Call c) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return false;
        TelecomManager telecom = context.getSystemService(TelecomManager.class);
        if (telecom == null) return false;
        try {
            PhoneAccountHandle handle = new PhoneAccountHandle(new ComponentName(context, CallConnectionService.class), "asr-crm");
            telecom.registerPhoneAccount(
                PhoneAccount.builder(handle, context.getString(R.string.app_name)).setCapabilities(PhoneAccount.CAPABILITY_SELF_MANAGED).build()
            );
            Bundle extras = new Bundle();
            extras.putParcelable(TelecomManager.EXTRA_INCOMING_CALL_ADDRESS, Uri.fromParts("asr", c.id, null));
            telecom.addNewIncomingCall(handle, extras);
            return true;
        } catch (RuntimeException e) {
            Log.w(TAG, "Telecom didn't take the call", e);
            return false;
        }
    }

    static boolean may(Context context, String permission) {
        return ContextCompat.checkSelfPermission(context, permission) == android.content.pm.PackageManager.PERMISSION_GRANTED;
    }
}

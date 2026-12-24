package com.asrmediapro.crm;

import android.app.KeyguardManager;
import android.content.Intent;
import android.os.Build;
import android.os.Bundle;
import android.view.WindowManager;
import android.widget.TextView;
import androidx.activity.ComponentActivity;
import androidx.activity.OnBackPressedCallback;

/**
 * The incoming call, over the lock screen: who's calling, Answer and Decline, and nothing else of the app. Answering
 * asks for the phone's lock (face, finger or PIN) before the app opens: anyone can pick up a ringing phone, but only its
 * owner should see the CRM. An app that's already open behind the lock takes the call at once.
 */
public class IncomingCallActivity extends ComponentActivity {

    static final String SHOW = "com.asrmediapro.crm.SHOW_CALL";
    static final String ANSWER = "com.asrmediapro.crm.ANSWER_CALL";

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
            setShowWhenLocked(true);
            setTurnScreenOn(true);
        } else {
            getWindow().addFlags(WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED | WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON);
        }
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        // Back leaves it ringing; its notification stays.
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                moveTaskToBack(true);
            }
        });
        handle(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handle(intent);
    }

    private void handle(Intent intent) {
        CallCenter center = CallCenter.get(this);
        Call call = Call.from(intent.getExtras());
        if (call == null) {
            finish();
            return;
        }
        center.setScreen(this);
        // The app was stopped while its notification still rang: the page looks at whether the call still is.
        if (center.current() == null && ANSWER.equals(intent.getAction())) center.ring(call);
        if (!center.rings(call.id)) {
            finish();
            return;
        }
        if (ANSWER.equals(intent.getAction())) {
            answer(call);
            return;
        }
        setContentView(R.layout.activity_incoming_call);
        ((TextView) findViewById(R.id.caller)).setText(call.callerName);
        findViewById(R.id.answer).setOnClickListener(v -> answer(call));
        findViewById(R.id.decline).setOnClickListener(v -> {
            center.hangUp(call.id, null);
            finish();
        });
    }

    private void answer(Call call) {
        KeyguardManager lock = getSystemService(KeyguardManager.class);
        boolean open = Build.VERSION.SDK_INT < Build.VERSION_CODES.O || lock == null || !lock.isKeyguardLocked();
        CallCenter.get(this).answer(call.id, open);
        if (open) {
            finish();
            return;
        }
        lock.requestDismissKeyguard(this, new KeyguardManager.KeyguardDismissCallback() {
            @Override
            public void onDismissSucceeded() {
                CallCenter.get(IncomingCallActivity.this).openApp();
                finish();
            }

            @Override
            public void onDismissCancelled() {
                finish(); // still answered: the call's notification opens the app
            }

            @Override
            public void onDismissError() {
                finish();
            }
        });
    }

    @Override
    protected void onDestroy() {
        CallCenter.get(this).clearScreen(this);
        super.onDestroy();
    }
}

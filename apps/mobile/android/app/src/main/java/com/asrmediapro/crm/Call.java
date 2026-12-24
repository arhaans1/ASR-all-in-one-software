package com.asrmediapro.crm;

import android.os.Bundle;
import java.util.UUID;
import org.json.JSONException;
import org.json.JSONObject;

/** An incoming call as the server's push describes it (NativeCallPayload in packages/core/src/push-native.ts). */
final class Call {

    final String id;
    final String callerName;
    /** The page that answers it: a path in the app. */
    final String url;
    /** Why it stopped ringing; empty while it rings. */
    final String state;

    private Call(String id, String callerName, String url, String state) {
        this.id = id;
        this.callerName = callerName;
        this.url = url;
        this.state = state;
    }

    /** Null when it isn't a call this version understands. */
    static Call parse(String json) {
        if (json == null) return null;
        try {
            JSONObject o = new JSONObject(json);
            String id = UUID.fromString(o.getString("callId")).toString();
            String url = o.optString("url");
            if (!url.startsWith("/") || url.startsWith("//") || url.contains("\\")) url = "/";
            String name = o.optString("callerName").trim();
            return new Call(id, name.isEmpty() ? "ASR CRM" : name, url, o.optString("state"));
        } catch (JSONException | IllegalArgumentException e) {
            return null;
        }
    }

    /** For intents and Telecom, which give it back through {@link #from}. */
    Bundle toBundle() {
        Bundle b = new Bundle();
        b.putString("asr.call", toJson());
        return b;
    }

    static Call from(Bundle b) {
        return b == null ? null : parse(b.getString("asr.call"));
    }

    private String toJson() {
        try {
            return new JSONObject().put("callId", id).put("callerName", callerName).put("url", url).put("state", state).toString();
        } catch (JSONException e) {
            return null;
        }
    }
}

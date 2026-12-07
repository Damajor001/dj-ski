package com.skiii.djski;

import android.Manifest;
import android.content.Intent;
import android.os.Build;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

/** Bridge to DjPlaybackService: background playback + lock-screen and notification media controls. */
@CapacitorPlugin(
    name = "DjPlayback",
    permissions = { @Permission(alias = "notifications", strings = { Manifest.permission.POST_NOTIFICATIONS }) }
)
public class DjPlaybackPlugin extends Plugin {
    private static DjPlaybackPlugin instance;
    private boolean askedNotifications = false;

    @Override
    public void load() { instance = this; }

    /** Called by the service when a media button is pressed. */
    static void control(String action, long posMs) {
        DjPlaybackPlugin p = instance; if (p == null) return;
        JSObject d = new JSObject(); d.put("action", action); if (posMs >= 0) d.put("position", posMs / 1000.0);
        p.notifyListeners("control", d);
    }

    @PluginMethod
    public void start(PluginCall call) {
        if (Build.VERSION.SDK_INT >= 33 && !askedNotifications && getPermissionState("notifications") != PermissionState.GRANTED) {
            askedNotifications = true;
            requestPermissionForAlias("notifications", call, "afterNotifications");
            return;
        }
        send(call);
    }

    @PluginMethod
    public void update(PluginCall call) { send(call); }

    @PermissionCallback
    private void afterNotifications(PluginCall call) { send(call); } // runs either way; the permission only makes the controls visible

    private void send(PluginCall call) {
        try {
            Intent i = new Intent(getContext(), DjPlaybackService.class).setAction(DjPlaybackService.ACTION_UPDATE);
            i.putExtra("title", call.getString("title", "DJ.ski"));
            i.putExtra("artist", call.getString("artist", ""));
            if (call.getString("art") != null) i.putExtra("art", call.getString("art"));
            i.putExtra("playing", call.getBoolean("playing", true));
            Double dur = call.getDouble("duration"), pos = call.getDouble("position");
            if (dur != null) i.putExtra("duration", (long) (dur * 1000));
            if (pos != null) i.putExtra("position", (long) (pos * 1000));
            ContextCompat.startForegroundService(getContext(), i);
            call.resolve();
        } catch (Exception e) {
            call.reject("Could not start background playback: " + e.getMessage());
        }
    }

    @PluginMethod
    public void stop(PluginCall call) {
        getContext().stopService(new Intent(getContext(), DjPlaybackService.class));
        call.resolve();
    }
}

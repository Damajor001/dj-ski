package com.skiii.djski;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(DjPlaybackPlugin.class);
        super.onCreate(savedInstanceState);
    }

    @Override
    public void onPause() {
        super.onPause();
        if (getBridge() == null) return;
        // Tell the web app it went to the background: it pauses YouTube songs (YouTube does not allow
        // background play in embedded players) and keeps Audius / phone songs going.
        getBridge().triggerWindowJSEvent("djski:background");
        if (getBridge().getWebView() != null) {
            // keep JS timers and audio running so Audius and phone songs carry on with the screen off
            getBridge().getWebView().onResume();
            getBridge().getWebView().resumeTimers();
        }
    }

    @Override
    public void onResume() {
        super.onResume();
        if (getBridge() != null) getBridge().triggerWindowJSEvent("djski:foreground");
    }
}

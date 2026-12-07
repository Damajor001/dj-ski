package com.skiii.djski;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.support.v4.media.MediaMetadataCompat;
import android.support.v4.media.session.MediaSessionCompat;
import android.support.v4.media.session.PlaybackStateCompat;
import androidx.core.app.NotificationCompat;
import androidx.core.app.ServiceCompat;
import androidx.media.app.NotificationCompat.MediaStyle;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;

/**
 * Media-playback foreground service with a MediaSession, so Android keeps DJ.ski playing with the
 * screen off and shows lock-screen / notification controls (prev, play-pause, next, title, cover).
 * Button presses go back to the web app through DjPlaybackPlugin ("control" events).
 */
public class DjPlaybackService extends Service {
    private static final String CHANNEL = "djski_playback";
    private static final int ID = 4711;
    static final String ACTION_UPDATE = "com.skiii.djski.UPDATE";
    static final String ACTION_CONTROL = "com.skiii.djski.CONTROL";

    private PowerManager.WakeLock wakeLock;
    private MediaSessionCompat session;
    private String title = "DJ.ski", artist = "", artUrl = null, loadedArt = null;
    private boolean playing = true;
    private long duration = 0, position = 0;
    private Bitmap art;
    private final Handler main = new Handler(Looper.getMainLooper());

    @Override
    public void onCreate() {
        super.onCreate();
        session = new MediaSessionCompat(this, "DJski");
        session.setCallback(new MediaSessionCompat.Callback() {
            @Override public void onPlay() { DjPlaybackPlugin.control("play", -1); }
            @Override public void onPause() { DjPlaybackPlugin.control("pause", -1); }
            @Override public void onSkipToNext() { DjPlaybackPlugin.control("next", -1); }
            @Override public void onSkipToPrevious() { DjPlaybackPlugin.control("prev", -1); }
            @Override public void onStop() { DjPlaybackPlugin.control("pause", -1); }
            @Override public void onSeekTo(long pos) { DjPlaybackPlugin.control("seek", pos); }
        });
        Intent open = new Intent(this, MainActivity.class).setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        session.setSessionActivity(PendingIntent.getActivity(this, 0, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT));
        session.setActive(true);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && ACTION_CONTROL.equals(intent.getAction())) {
            String a = intent.getStringExtra("a");
            if (a != null) DjPlaybackPlugin.control(a, -1);
            if ("play".equals(a)) playing = true; else if ("pause".equals(a)) playing = false;
            publish();
            return START_NOT_STICKY;
        }
        if (intent != null) {
            if (intent.getStringExtra("title") != null) title = intent.getStringExtra("title");
            if (intent.hasExtra("artist")) artist = intent.getStringExtra("artist");
            if (intent.hasExtra("art")) artUrl = intent.getStringExtra("art");
            playing = intent.getBooleanExtra("playing", playing);
            duration = intent.getLongExtra("duration", duration);
            position = intent.getLongExtra("position", position);
        }
        publish();
        if (wakeLock == null) {
            PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
            wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "djski:mix");
            wakeLock.setReferenceCounted(false);
            wakeLock.acquire(6 * 60 * 60 * 1000L); // safety cap: 6 hours
        }
        loadArt();
        return START_NOT_STICKY;
    }

    private PendingIntent act(String a, int code) {
        Intent i = new Intent(this, DjPlaybackService.class).setAction(ACTION_CONTROL).putExtra("a", a);
        return PendingIntent.getService(this, code, i, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    private void publish() {
        MediaMetadataCompat.Builder mb = new MediaMetadataCompat.Builder()
            .putString(MediaMetadataCompat.METADATA_KEY_TITLE, title)
            .putString(MediaMetadataCompat.METADATA_KEY_ARTIST, artist)
            .putString(MediaMetadataCompat.METADATA_KEY_ALBUM, "DJ.ski");
        if (duration > 0) mb.putLong(MediaMetadataCompat.METADATA_KEY_DURATION, duration);
        if (art != null) mb.putBitmap(MediaMetadataCompat.METADATA_KEY_ALBUM_ART, art);
        session.setMetadata(mb.build());
        session.setPlaybackState(new PlaybackStateCompat.Builder()
            .setActions(PlaybackStateCompat.ACTION_PLAY | PlaybackStateCompat.ACTION_PAUSE | PlaybackStateCompat.ACTION_PLAY_PAUSE
                | PlaybackStateCompat.ACTION_SKIP_TO_NEXT | PlaybackStateCompat.ACTION_SKIP_TO_PREVIOUS | PlaybackStateCompat.ACTION_SEEK_TO)
            .setState(playing ? PlaybackStateCompat.STATE_PLAYING : PlaybackStateCompat.STATE_PAUSED, position, playing ? 1f : 0f)
            .build());

        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (Build.VERSION.SDK_INT >= 26 && nm.getNotificationChannel(CHANNEL) == null) {
            NotificationChannel ch = new NotificationChannel(CHANNEL, "Music playing", NotificationManager.IMPORTANCE_LOW);
            ch.setDescription("Controls for the song DJ.ski is playing");
            ch.setShowBadge(false);
            nm.createNotificationChannel(ch);
        }
        Intent open = new Intent(this, MainActivity.class).setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent pi = PendingIntent.getActivity(this, 0, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        NotificationCompat.Builder b = new NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_djski)
            .setContentTitle(title)
            .setContentText(artist)
            .setLargeIcon(art)
            .setContentIntent(pi)
            .setOngoing(playing)
            .setOnlyAlertOnce(true)
            .setSilent(true)
            .setShowWhen(false)
            .setCategory(NotificationCompat.CATEGORY_TRANSPORT)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .addAction(android.R.drawable.ic_media_previous, "Previous", act("prev", 1))
            .addAction(playing ? android.R.drawable.ic_media_pause : android.R.drawable.ic_media_play, playing ? "Pause" : "Play", act(playing ? "pause" : "play", 2))
            .addAction(android.R.drawable.ic_media_next, "Next", act("next", 3))
            .setStyle(new MediaStyle().setMediaSession(session.getSessionToken()).setShowActionsInCompactView(0, 1, 2));
        Notification n = b.build();
        int type = Build.VERSION.SDK_INT >= 29 ? ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK : 0;
        try { ServiceCompat.startForeground(this, ID, n, type); } catch (Exception e) { nm.notify(ID, n); }
    }

    private void loadArt() {
        final String u = artUrl;
        if (u == null || u.isEmpty() || u.equals(loadedArt)) return;
        loadedArt = u;
        new Thread(() -> {
            try {
                HttpURLConnection c = (HttpURLConnection) new URL(u).openConnection();
                c.setConnectTimeout(6000); c.setReadTimeout(8000);
                try (InputStream in = c.getInputStream()) {
                    Bitmap bm = BitmapFactory.decodeStream(in);
                    if (bm != null) main.post(() -> { if (u.equals(artUrl)) { art = bm; publish(); } });
                }
            } catch (Exception ignored) {}
        }).start();
    }

    @Override
    public void onDestroy() {
        if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
        wakeLock = null;
        if (session != null) { session.setActive(false); session.release(); }
        super.onDestroy();
    }

    @Override
    public void onTaskRemoved(Intent rootIntent) {
        stopSelf(); // app swiped away: stop the music with it
        super.onTaskRemoved(rootIntent);
    }

    @Override
    public IBinder onBind(Intent intent) { return null; }
}

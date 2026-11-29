package ru.pulsenet.app;

import android.os.Bundle;
import android.webkit.WebSettings;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        // Локальный плагин: должен быть зарегистрирован до super.onCreate()
        registerPlugin(ApkUpdaterPlugin.class);
        registerPlugin(NetworkProbePlugin.class);
        super.onCreate(savedInstanceState);

        // Тест видео запускает <video>.play() из кода, без касания по плееру.
        // По умолчанию WebView требует жест пользователя и глушит такой запуск —
        // тест падал с «видео не начало воспроизводиться» при живом потоке.
        if (getBridge() != null && getBridge().getWebView() != null) {
            WebSettings settings = getBridge().getWebView().getSettings();
            settings.setMediaPlaybackRequiresUserGesture(false);
            settings.setDomStorageEnabled(true);
        }
    }
}

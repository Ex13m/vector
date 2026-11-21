package cz.konsalting.vektor;

import android.os.Bundle;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        // Локальный плагин: исключение из Doze / battery optimization,
        // чтобы фоновый GPS-сервис не замораживался при выключенном экране.
        registerPlugin(BatteryOptimizationPlugin.class);
        // Покупка полной версии — Google Play Billing без серверной части.
        registerPlugin(BillingPlugin.class);
        // Мягкое обновление приложения из Play, не выходя в маркет.
        registerPlugin(AppUpdatePlugin.class);
        // POST_NOTIFICATIONS: без него Android 13+ прячет уведомление поездки.
        registerPlugin(NotificationPermissionPlugin.class);
        super.onCreate(savedInstanceState);
    }
}

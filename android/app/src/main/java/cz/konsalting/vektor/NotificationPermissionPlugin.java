package cz.konsalting.vektor;

import android.Manifest;
import android.os.Build;

import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

/**
 * Разрешение на уведомления (POST_NOTIFICATIONS, Android 13+).
 *
 * Уведомление поездки — это не украшение: оно единственное, что
 * показывает человеку, что запись трека идёт, пока экран выключен, и
 * единственный способ остановить поездку, не разблокируя телефон.
 * Его рисует foreground-сервис геолокации.
 *
 * До Android 13 хватало записи в манифесте. С Android 13 разрешение надо
 * просить явно, иначе система молча прячет уведомление: сервис работает,
 * а человек видит только системную «пилюлю» геолокации без имени приложения.
 * Проверено на Pixel 9 Pro: `POST_NOTIFICATIONS: granted=false` без флага
 * USER_SET — то есть диалог никогда не показывался.
 *
 * Готового плагина в проекте нет: @capacitor/local-notifications тянет целый
 * механизм локальных уведомлений, который нам не нужен, — здесь хватает
 * штатного механизма разрешений Capacitor.
 *
 * Отказ не считаем бедой: поездка едет и без уведомления, просто молча.
 */
@CapacitorPlugin(
        name = "NotificationPermission",
        permissions = {
                @Permission(
                        alias = NotificationPermissionPlugin.ALIAS,
                        strings = { Manifest.permission.POST_NOTIFICATIONS }
                )
        }
)
public class NotificationPermissionPlugin extends Plugin {

    static final String ALIAS = "notifications";

    /**
     * Спросить разрешение, если его ещё нет.
     *
     * Всегда resolve, никогда reject: вызывающему достаточно granted.
     * На Android 12 и ниже разрешения не существует — отвечаем «есть».
     */
    @PluginMethod
    public void request(PluginCall call) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
            call.resolve(new JSObject().put("granted", true));
            return;
        }
        if (getPermissionState(ALIAS) == PermissionState.GRANTED) {
            call.resolve(new JSObject().put("granted", true));
            return;
        }
        requestPermissionForAlias(ALIAS, call, "permissionCallback");
    }

    @PermissionCallback
    private void permissionCallback(PluginCall call) {
        call.resolve(new JSObject()
                .put("granted", getPermissionState(ALIAS) == PermissionState.GRANTED));
    }
}

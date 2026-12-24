-keepattributes *Annotation*
-keep class com.jellyfy.android.bridge.JellyfyJsBridge {
    *;
}
-keepclassmembers class com.jellyfy.android.bridge.JellyfyJsBridge {
    @android.webkit.JavascriptInterface <methods>;
}
-keep class androidx.media3.** { *; }

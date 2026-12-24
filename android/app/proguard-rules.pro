-keepattributes *Annotation*
-keepclassmembers class com.jellyfy.android.bridge.JellyfyJsBridge {
    @android.webkit.JavascriptInterface <methods>;
}
-keep class androidx.media3.** { *; }

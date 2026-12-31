# Keep gomobile-generated Tailscale bridge classes and callbacks
-keep class com.mylightpanel.tsnetbridge.** { *; }
-keep class go.** { *; }
-keepclassmembers class * {
    @androidx.annotation.Keep *;
}

# Keep gomobile-generated Tailscale bridge classes and callbacks
-keep class com.mylightpanel.tsnetbridge.** { *; }
-keep class go.** { *; }
-keep class com.jcraft.jsch.** { *; }
-keepclassmembers class * {
    @androidx.annotation.Keep *;
}

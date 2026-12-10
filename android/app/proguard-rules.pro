# Métodos que la página llama desde JavaScript (window.AndroidWS): R8 no puede ver
# que se usan, así que hay que conservarlos con su nombre.
-keepclassmembers class ar.illobre.controltv.MainActivity$Bridge {
    @android.webkit.JavascriptInterface <methods>;
}
-keepattributes JavascriptInterface

# Control TV

Control remoto para el televisor **LG webOS** de casa, desde el celular Android, conectado a la misma WiFi.

- Cambiar de canal (subir/bajar, por número o desde la lista)
- Abrir YouTube, Netflix y la TV en vivo
- Navegar con flechas, OK, Atrás e Inicio
- Escribir en el buscador del TV (por ejemplo, en YouTube)
- Volumen y silencio (también con los botones de volumen del celular)
- Prender y apagar el TV (prender usa Wake-on-LAN: en el TV activá *Configuración → General → Encender TV con móvil → Encender vía Wi-Fi*)

## Instalar en el celular

1. Desde el celular, abrí
   **https://github.com/carlos-illobre/tv/releases/latest/download/control-tv.apk**
2. Abrí el archivo descargado. Android va a pedir permiso para *instalar apps de origen desconocido* para el navegador: permitilo e instalá.
3. Abrí **Control TV**. La primera vez aparece un cartel en el televisor: aceptalo con el control remoto.

La IP del TV viene configurada como `192.168.0.15`; se cambia desde el engranaje.
Conviene reservar esa IP para el TV en el router para que no cambie.

> Las versiones nuevas se firman con una clave distinta: para actualizar, desinstalá la anterior
> y volvé a aceptar el cartel en el TV.

## Cómo funciona

```
web/       Interfaz (HTML/CSS/JS). Habla el protocolo SSAP del TV por WebSocket (puerto 3000).
android/   App Android: muestra /web en un WebView y le presta WebSockets nativos.
```

El TV rechaza (`invalid origin`) los WebSocket que vienen de una página web con origen
`http`/`https`, por eso no sirve como página en GitHub Pages ni en el navegador. Los WebSocket
abiertos desde Java (OkHttp) no mandan el encabezado `Origin` y el TV los acepta.

El puente entre la página y Java es `window.AndroidWS` (ver `web/app.js`, clase `NativeSocket`,
y `android/app/src/main/java/ar/illobre/controltv/MainActivity.java`).

## Compilar

Cada push a `main` que toque `web/` o `android/` compila el APK en GitHub Actions y lo publica
en la release `latest`. Para compilar localmente hace falta JDK 17, el SDK de Android y Gradle 8.9+:

```
cd android
gradle assembleDebug
```

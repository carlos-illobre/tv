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

La app encuentra sola al TV en la red. Si el router le cambia la IP (por ejemplo después de un
corte de luz o de internet), lo vuelve a buscar y, si es el mismo televisor (mismo certificado),
sigue conectándose sin pedir nada. La IP también se puede cargar a mano desde el engranaje.

Desde la versión 1.2.0 la app está firmada con una clave fija: las versiones nuevas se instalan
encima de la anterior y se conserva el emparejamiento. Si tenías una versión anterior (1.1.x o
menos), desinstalala una única vez antes de instalar esta.

## Cómo funciona

```
web/       Interfaz (HTML/CSS/JS). Habla el protocolo SSAP del TV por WebSocket.
android/   App Android: muestra /web en un WebView y le presta WebSockets nativos.
```

## Seguridad

- **Conexión cifrada:** la app habla con el TV por `wss://` (puerto 3001). El TV usa un certificado
  autofirmado por LG, así que la app confía en él la primera vez y guarda su huella; si después
  aparece otro certificado en esa IP, se niega a conectar (ver `TvTls.java`). Si reseteás o
  cambiás el TV, usá *Configuración → Olvidar emparejamiento*.
- **Permisos mínimos:** al emparejarse, la app pide al TV solo lo que usa (abrir apps, volumen,
  canales, botones, texto, apagar). No puede, por ejemplo, mostrar avisos en pantalla ni cerrar apps.
- **Si el TV cambia de IP**, la app se pasa a la nueva solo si presenta el mismo certificado
  (ver `TvDiscovery.java`); otro aparato que diga ser un TV no recibe la clave de emparejamiento.
- La app solo abre conexiones a direcciones de la red local, no tiene acceso a archivos y sus datos
  (clave de emparejamiento) no se copian al backup de Google.
- Lo que no depende de la app: cualquiera conectado a tu WiFi puede pedirle al TV emparejarse
  (hay que aceptarlo en la pantalla) o prenderlo. Usá una buena contraseña de WiFi.

El TV rechaza (`invalid origin`) los WebSocket que vienen de una página web con origen
`http`/`https`, por eso no sirve como página en GitHub Pages ni en el navegador. Los WebSocket
abiertos desde Java (OkHttp) no mandan el encabezado `Origin` y el TV los acepta.

El puente entre la página y Java es `window.AndroidWS` (ver `web/app.js`, clase `NativeSocket`,
y `android/app/src/main/java/ar/illobre/controltv/MainActivity.java`).

## Compilar

Cada push a `main` que toque `web/` o `android/` compila el APK firmado en GitHub Actions y lo
publica en la release `latest`. Las acciones del workflow están fijadas a un commit exacto.

### Firma

La clave de firma **no está en el repositorio**. El workflow la toma de tres secretos del repo
(*Settings → Secrets and variables → Actions*):

| Secreto | Contenido |
|---|---|
| `ANDROID_KEYSTORE_BASE64` | El archivo `.p12` en base64 |
| `ANDROID_KEYSTORE_PASSWORD` | Su contraseña |
| `ANDROID_KEY_ALIAS` | El alias de la clave |

Guardá una copia del `.p12` y su contraseña fuera de GitHub: si se pierde, las versiones nuevas no
se van a poder instalar encima de la anterior.

Para compilar localmente hace falta JDK 17, el SDK de Android y Gradle 8.9+ (`gradle assembleDebug`
para una versión de prueba, o `assembleRelease` con las variables `ANDROID_KEYSTORE_FILE`,
`ANDROID_KEYSTORE_PASSWORD` y `ANDROID_KEY_ALIAS`).

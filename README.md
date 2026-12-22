# VaultForge

Utilidad de escritorio (Electron, Windows) para **recuperar tu propio vault de
MetaMask** cuando olvidaste la contraseña. Es un *frontend* local sobre las
herramientas de [`cyclone-github/metamask_pwn`](https://github.com/cyclone-github/metamask_pwn)
y sobre [hashcat](https://hashcat.net/hashcat/).

> ⚠️ **Úsalo solo con wallets tuyas.** Recuperar una contraseña que no es tuya es
> ilegal. Esta herramienta existe para que su dueño recupere su propio acceso.

Funciona **en local**: la interfaz no tiene acceso a la red (CSP que bloquea todo),
`contextIsolation` activado, `nodeIntegration` desactivado. El motor de descifrado
por CPU va **integrado** (binario `metamask_decryptor` compilado desde la fuente).

## Instalar

Descarga el instalador y ejecútalo (crea accesos directos; instala por usuario,
sin permisos de administrador).

**CMD:**
```cmd
curl -L -o VaultForge-Setup.exe https://github.com/borj679/vaultforge/releases/latest/download/VaultForge-Setup.exe
```

**PowerShell** (ahí `curl` es un alias, usa `curl.exe` o `irm`):
```powershell
irm https://github.com/borj679/vaultforge/releases/latest/download/VaultForge-Setup.exe -OutFile VaultForge-Setup.exe
```

Luego ejecuta `VaultForge-Setup.exe` (doble clic o desde la terminal).

> El instalador **no está firmado**; SmartScreen puede avisar la primera vez
> (*Más información → Ejecutar de todas formas*).

## Actualizaciones

Dentro de la app, abajo a la derecha: **«Buscar actualizaciones»**. Comprueba
GitHub, descarga la versión nueva y, con **«Reiniciar e instalar»**, la aplica.
Solo contacta con la red al pulsar el botón; el resto de la app sigue offline.

## Qué hace

### Pestaña *Convertir*
Cargas (arrastrando o con *Buscar*) un `.txt` con el volcado de tus vaults. Detecta
y **deduplica** los vaults y exporta:
- `*_decryptor.txt` → JSON por línea, para `metamask_decryptor -h`.
- `*_hashcat.txt` → líneas `$metamask$rounds=<iters>$salt$iv$data`, para hashcat **`-m 26600`**.

### Pestaña *Descifrar*
Prueba candidatas contra tus vaults:
- **Diccionario**: escribes candidatas (una por línea) o eliges un archivo de wordlist.
- **Motor**:
  - **Integrado · CPU** (recomendado): `metamask_decryptor` incluido, sin instalar nada.
    Sin límite de longitud de contraseña.
  - **hashcat · GPU** (avanzado): indicas la ruta de tu `hashcat.exe` y la app lo lanza
    con el formato correcto (`-m 26600`, `-O`). hashcat solo prueba contraseñas de **8+
    caracteres** (límite del kernel; MetaMask ya exige 8+).
- **Un botón Iniciar ⇄ Pausar** y un botón **Guardar y salir** que persiste el escaneo
  de hashcat (`--restore`) para apagar el PC y **reanudarlo otro día**.
- **Preferencias guardadas**: ruta de hashcat, motor, reglas, hilos y carga GPU.
- Progreso en vivo, registro redimensionable, y al acertar una tarjeta con la
  **contraseña** y la **frase semilla** (con copiar al portapapeles).

Los ficheros temporales se borran al terminar; el escaneo guardado vive en la carpeta
de datos de la app hasta que lo descartas o termina.

## hashcat (notas)

- El hashcat **oficial moderno** (v6.2.6+ / v8.x) descifra MetaMask con **`-m 26600`**
  y hash `$metamask$rounds=<iters>$salt$iv$data`. No hace falta un kernel a medida.
- En wallets PBKDF2 el cuello de botella son las iteraciones; pasar de OpenCL a **CUDA**
  en NVIDIA da una mejora pequeña (medido ~+2% a 600k iter). Lo que de verdad acelera
  una fuerza bruta es **recortar el espacio** con máscaras, no el H/s.

## Recompilar

Requisitos: Node.js 18+. El binario `bin/metamask_decryptor.exe` ya va incluido.

```bash
npm install
# si Electron no descargó su binario (entornos restringidos):
node node_modules/electron/install.js

npm run icon     # (opcional) regenera assets/icon.ico + icon.png
npm start        # modo desarrollo
npm run dist     # genera dist/VaultForge.exe (portable x64, con el binario integrado)
```

## Estructura

| Archivo | Rol |
|---|---|
| `main.js` | Ventana sin marco, IPC, I/O, lanzamiento del motor, sesión/ajustes |
| `preload.js` | Puente seguro (`contextBridge`) |
| `parser.js` | Parseo y generación de formatos (puro, sin I/O) |
| `renderer/` | UI (HTML/CSS/JS) + fuentes |
| `bin/metamask_decryptor.exe` | Motor de descifrado integrado (compilado desde metamask_pwn, `-trimpath`) |
| `gen-icon.js` | Genera el icono en JS puro (pngjs + png-to-ico) |

## Licencia

MIT. Las herramientas subyacentes (`metamask_pwn`, hashcat) tienen sus propias licencias.

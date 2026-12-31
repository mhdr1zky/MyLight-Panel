# MyLight Panel — Aplikasi Android (Tailscale Built-in)

Sub-aplikasi Android native untuk mengakses **MyLight Panel** langsung dari HP **tanpa perlu menginstall atau menyalakan aplikasi Tailscale terpisah**.

Node Tailscale dijalankan secara *userspace* langsung di dalam APK menggunakan **`tailscale.com/tsnet`** (dikompilasi ke `.aar` lewat `gomobile bind`), sehingga:
- **Tidak butuh aplikasi Tailscale** terpisah di Android.
- **Tidak memakai izin VPN Android (`VpnService`)**, jadi Anda tetap bisa memakai VPN lain secara bersamaan jika diinginkan.
- **Semua fitur MyLight Panel tetap berjalan penuh**: grafik real-time (WebSocket), Web Terminal (`xterm.js`), File Manager (upload & download), login & kode gerbang (`gateCode`), serta cookies sesi.
- Mendukung **Tailscale resmi** (via **Auth Key** maupun **Login Browser interaktif**) dan **Headscale** (Custom Control URL).
- Mendukung juga mode **Direct / LAN** untuk server lokal tanpa Tailscale.

---

## Struktur Folder `android/`

```text
android/
├── tsnet-bridge/               # Modul Go (tailscale.com/tsnet) + proxy lokal 127.0.0.1
│   ├── go.mod
│   └── bridge.go               # API gomobile + hook netmon Android + relay HTTP/WS/TLS
├── build-tsnet.sh              # Script build tsnetbridge.aar (Linux/macOS)
├── build-tsnet.ps1             # Script build tsnetbridge.aar (Windows PowerShell)
├── build.gradle.kts
├── settings.gradle.kts
├── gradle.properties
└── app/                        # Aplikasi Android Kotlin (Material 3 Dark)
    └── src/main/
        ├── AndroidManifest.xml
        ├── java/com/mylightpanel/app/
        │   ├── data/           # Profil server (tersimpan terenkripsi AES-256)
        │   ├── tailscale/      # Wrapper tsnetbridge + TunnelService + interface provider
        │   └── ui/             # MainActivity, PanelActivity (WebView), SettingsActivity
        └── res/                # Tema gelap MyLight Panel (#0b1120 & #06b6d4)
```

---

## Cara Build APK

### Cara 1: Otomatis via GitHub Actions (Paling Mudah)

Workflow sudah disediakan di `.github/workflows/android-apk.yml`.
1. Push perubahan ke branch `main` (atau buat tag rilis `v1.x.x`), **atau** buka tab **Actions → Build Android APK (Bundled Tailscale) → Run workflow**.
2. GitHub Actions akan otomatis:
   - Mem-build `android/app/libs/tsnetbridge.aar` (Go 1.24 + `gomobile bind` untuk `arm64-v8a` dan `armeabi-v7a`).
   - Mem-build APK Android menggunakan JDK 17 + Android SDK + Gradle 8.10.2.
3. Unduh file **`mylight-panel-android.apk`** dari bagian **Artifacts** (atau langsung dari **Releases** jika lewat tag `v*`).

### Cara 2: Build Lokal (Windows / Linux / macOS)

Pastikan sudah terpasang:
- **Go 1.24+**
- **JDK 17**
- **Android SDK** (`ANDROID_HOME`) + **NDK** (`ANDROID_NDK_HOME`)
- **Gradle 8.10+** (atau Android Studio)

1. Build modul Tailscale internal (`tsnetbridge.aar`):
   - **Linux / macOS:**
     ```bash
     cd android
     chmod +x build-tsnet.sh
     ./build-tsnet.sh
     ```
   - **Windows PowerShell:**
     ```powershell
     cd android
     .\build-tsnet.ps1
     ```
2. Build APK:
   ```bash
   gradle assembleDebug
   ```
   Hasil APK berada di:
   `android/app/build/outputs/apk/debug/app-debug.apk`

> **Catatan:** Jika Anda membuka folder `android/` di Android Studio sebelum menjalankan `build-tsnet`, proyek tetap dapat dikompilasi dan berjalan dalam mode **Direct / LAN**. Tombol Tailscale internal akan otomatis aktif begitu `android/app/libs/tsnetbridge.aar` tersedia.

---

## Cara Menggunakan Aplikasi di HP

1. Install **`mylight-panel-android.apk`** di HP Android Anda (Android 8.0 / API 26 ke atas).
2. Buka **MyLight Panel** → tekan **`+ Tambah Server`**.
3. Isi informasi server:
   - **Nama Server:** bebas (mis. `STB Rumah`)
   - **URL / IP MyLight Panel:** contoh `http://100.x.x.x:4100` atau `https://namaserver.ts.net/panel`
   - **Kode Gerbang:** isi kode gerbang jika fitur gerbang akses aktif (kosongkan jika tidak aktif)
   - **Gunakan Tailscale Internal (`tsnet`):** aktifkan (`ON`)
   - **Tailscale Auth Key (opsional):**
     - **Isi `tskey-auth-...`** jika ingin koneksi otomatis tanpa buka browser (buat di Tailscale Admin Console → Settings → Keys, disarankan *Reusable*).
     - **Kosongkan** jika ingin login manual lewat browser HP (aplikasi akan menampilkan tombol **Login Tailscale**).
   - **Nama Node Android:** opsional (default `mylight-android`)
   - **Custom Control URL (Headscale):** kosongkan jika memakai Tailscale resmi.
4. Tekan **Simpan** → tekan **Hubungkan**.
5. Setelah status berubah menjadi **Terhubung**, aplikasi akan otomatis membuka dashboard MyLight Panel lengkap dengan dukungan WebSocket, upload/download file SFTP, dan Web Terminal.

---

## Troubleshooting

| Masalah | Solusi |
| :--- | :--- |
| Muncul pesan *"Modul Tailscale (tsnet) belum terbundel"* | Gunakan APK hasil build GitHub Actions atau jalankan `build-tsnet.sh` / `build-tsnet.ps1` sebelum build Gradle. |
| Status tertahan di *"Perlu Login"* | Tekan tombol **Login Tailscale** yang muncul di kartu status untuk menyetujui perangkat di browser. |
| Ingin ganti akun / tailnet Tailscale | Buka **Diagnostik** → tekan **Reset Login**, lalu hubungkan ulang dengan akun/Auth Key baru. |
| Tidak bisa konek ke server HTTP/HTTPS | Pastikan URL dan port sudah benar, server MyLight Panel aktif, dan ACL Tailscale mengizinkan akses dari node Android ke server target. |

# MyLight Panel — Aplikasi Android Offline SSH (Tailscale Built-in)

Aplikasi Android **mandiri (offline / standalone)** untuk mengelola server Linux / STB langsung dari HP lewat **SSH & SFTP** — **tanpa perlu menjalankan web panel MyLight di server** dan **tanpa perlu mengaktifkan aplikasi Tailscale terpisah**.

Cukup masukkan parameter SSH (**Host/IP, Port, Username, Password / Private Key**), tekan **Test** untuk menguji koneksi, lalu kelola server langsung dari HP.

---

## Fitur Utama
- **Standalone / Offline SSH Panel** — memakai `JSch` (`com.github.mwiede:jsch`) dengan dukungan Password, Private Key OpenSSH (`ed25519`, `ecdsa`, `rsa`).
- **Test Koneksi SSH Instan** — menampilkan status sukses/gagal, hostname, OS, kernel, uptime, dan latency (`ms`).
- **Dashboard Native** — CPU %, suhu SoC, RAM, Swap, Disk `/`, uptime, load average, serta Quick Actions (*Drop Cache*, *Reboot*, *Shutdown*).
- **Services Manager** — lihat status service `systemd` dan jalankan *Start / Stop / Restart*.
- **File Manager (SFTP)** — jelajahi folder, edit & simpan file teks langsung di HP, serta hapus file/folder.
- **Terminal SSH Interaktif** — shell langsung dengan tombol pintas (`Ctrl+C`, `ls -la`, `free -m`, `df -h`, `clear`).
- **Tailscale Internal Opsional (`tsnet`)** — aktifkan toggle **Lewat Tailscale Internal** di profil server jika ingin SSH ke IP `100.x.x.x` tanpa memasang aplikasi Tailscale di HP (mendukung Auth Key, Login Browser, dan Headscale).
- **Penyimpanan Terenkripsi** — seluruh kredensial SSH disimpan dengan `EncryptedSharedPreferences` (AES-256).

---

## Build APK

Build otomatis tersedia lewat GitHub Actions di `.github/workflows/android-apk.yml`.
- Buka tab **Actions → Build Android APK (Bundled Tailscale) → Run workflow**.
- File APK hasil build (`mylight-panel-android.apk`) akan tersedia di **Artifacts** (atau **Releases**).

Build lokal:
```bash
cd android
chmod +x build-tsnet.sh
./build-tsnet.sh
gradle assembleDebug
```
(Di Windows PowerShell gunakan `.\build-tsnet.ps1`).

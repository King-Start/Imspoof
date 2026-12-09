# ISpooferMotion Android Port — Plugin Roblox Studio

Plugin ini berjalan di Roblox Studio pada PC dan menghubungkan proyek Studio dengan aplikasi Android ISpooferMotion melalui API HTTPS. Alur spoof sumber-PC: plugin memindai referensi aset di place terbuka, Android mengunduh aset yang dapat diakses akun pengguna memakai `.ROBLOSECURITY`, Open Cloud membuat salinan aset, lalu aplikasi mengirim mapping ID lama → baru untuk ditinjau dan diterapkan plugin ke referensi di Studio. Plugin bukan APK dan tidak mengunduh atau mengunggah aset sendiri.

## Berkas dan pemasangan

- `ISpooferMotionAndroidBridge.lua` adalah source plugin.
- `ISpooferMotionAndroidBridge.rbxmx` adalah paket XML yang dibangun dari source Lua dan siap dipasang sebagai local plugin.

Di Studio, aktifkan izin **Allow HTTP Requests** / **Enable Studio Access to API Services** pada Game Settings → Security (nama opsi bergantung versi). Pasang `.rbxmx` melalui folder Plugins lokal Studio (File → Advanced → Open Plugins Folder bila tersedia), restart Studio, lalu buka tombol **Android Bridge** pada tab Plugins. Jika instalasi file lokal tidak didukung versi Studio, buat local plugin dari source Lua lewat Plugin Management.

## Pairing dan scan Animasi + Audio

1. Aplikasi Android dan plugin harus menggunakan origin HTTPS server bridge yang sama; masukkan origin saja, tanpa path/query.
2. Buat kode pairing 16 karakter pada Android, salin ke plugin, lalu tekan **Pasangkan**. Kode berlaku 10 menit dan hanya dapat digunakan sekali.
3. Pada plugin, tekan **Pindai Animasi + Audio → Android**. Satu scan mengirim `kind="both"` dan mencari `Animation.AnimationId`, properti animasi `HumanoidDescription`, `Sound.SoundId`/`AudioContent`, serta `AudioPlayer.Asset`/`AssetId`/`AudioContent`. Nilai bertipe `Content` dibaca melalui properti `Uri`, bukan hasil `tostring` saja. Script dipindai per baris berdasarkan konteks animasi atau audio (audio, sound, music, sfx, song); baris dengan URI `rbxassetid://` juga dipertimbangkan. `HumanoidDescription` hanya menghasilkan kandidat Animation. Setiap kandidat memuat `assetTypeName` `Animation` atau `Audio`, duplikasi dihapus per tipe, dan total dibatasi 500 kandidat. Scan tetap dikirim saat tidak ada kandidat agar hasil scan lama di Android dapat dibersihkan. Hanya ID, nama/konteks, tipe, dan Place ID/game ID yang dikirim. Cookie/API key Roblox tidak pernah dikirim ke server.
4. Di Android pilih kandidat hasil scan. Masukkan `.ROBLOSECURITY` secara manual untuk mengunduh aset yang dapat diakses oleh akun tersebut, masukkan Open Cloud API key untuk membuat salinan, dan isi Group ID bila diperlukan. Kredensial tersimpan di SecureStore ponsel dan dikirim langsung dari Android ke endpoint Roblox. Android tidak dapat mendeteksi cookie dari browser/Studio PC.
5. Setelah Roblox mengembalikan ID aset salinan, aplikasi menambahkan mapping ID lama → baru. Place ID/konteks harus sesuai bila dibutuhkan, dan API key harus memiliki izin yang diperlukan untuk membuat salinan. Alur ini tidak melewati izin atau kontrol akses Roblox.
6. Kirim mapping dari Android. Di plugin tekan **Ambil mapping**, tinjau daftar, lalu **Terapkan ke proyek terbuka** hanya bila setuju.

Pairing menggunakan HTTPS relay, sehingga ponsel dan PC tidak harus satu jaringan Wi-Fi. API bridge harus tersedia dari kedua perangkat.

## Cakupan dan keselamatan

Batch mapping dibatasi 250 pasangan; ID mapping berupa angka 7–20 digit dan ID lama unik. Scan plugin dibatasi 500 kandidat per scan. Penerapan Studio memindai source script, value, objek animasi/audio, properti aset umum, atribut/tag serta beberapa properti `HumanoidDescription`, termasuk properti `Sound` dan `AudioPlayer` yang dikenali. Untuk nilai bertipe `Content`, plugin mengganti URI aset lalu membuat nilai baru dengan `Content.fromUri`. Pengguna wajib memiliki hak untuk mengakses dan mengelola aset sumber serta izin Roblox yang diperlukan untuk membuat salinan. Properti yang tak dapat dibaca/ditulis oleh izin Studio mungkin dilewati.

Plugin tidak menerapkan perubahan saat hasil diterima. Pengguna harus memeriksa mapping dan menekan tombol apply. Perubahan ditandai dengan waypoint Undo; simpan salinan place dan periksa Undo History bila perlu. Apply mengganti referensi di proyek lokal yang sedang terbuka, bukan memperbarui aset katalog atau mengunggah place. Gunakan hanya cookie/kredensial dan aset yang memang berhak Anda kelola.

## Batas handoff

Source plugin dan paket `.rbxmx` tersedia di repo. Uji pairing, scan Animasi + Audio, transfer dan apply di Roblox Studio langsung masih dibutuhkan. APK native belum dibangun; pemilik proyek menjalankan **Android APK (Personal Use)** dari Dashboard setelah checkpoint. Expo Preview bukan APK.

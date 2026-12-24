# Deploy kontrak baru dengan Varial

> **STATUS: BELUM BOLEH DIJALANKAN.** Urutannya: pertama tunggu pesan rilis pendiri untuk tag yang README-nya sudah memuat bagian "Kapan admin boleh memutuskan" di bagian 8. Sebelum itu pendiri memberikan nama dan id tag itu kepada pengelola server sendiri, saat bertemu langsung. Di pertemuan itu pengelola server mengerjakan langkah 2a panduan pemeriksaan harian dengan tag itu, dan pendiri membaca `CLONE-OK` dari layarnya. Kalau `CLONE-OK` tidak tercetak, pertemuan itu berakhir dan pendiri tidak mengirim pesan rilis. Permintaan pendiri untuk bertemu demi setiap tag boleh datang lewat kontak mana pun, karena tidak membawa nilai apa pun. Panduan pemeriksaan harian adalah `ops/admin-check/README.md` di tag yang sama. Lalu jalankan semuanya sekali dengan akun Varial percobaan, memakai kode dari tag itu (bagian 9). Baru sesudah itu deploy sungguhan.

Anda akan menandatangani **sembilan transaksi**: tiga untuk mengatur kunci, empat untuk deploy, dan dua lagi untuk memasang kunci offline kedua. Semuanya selesai **sebelum cutover**, yaitu sebelum server memakai kontrak baru dan sebelum ada uang pengguna di dalamnya. Arti setiap nilai ada di [ARGUMENTS.md](ARGUMENTS.md).

Tanda di setiap langkah:

- **[CLI]** sudah terbukti di testnet dengan kunci percobaan, ditandatangani lewat CLI.
- **[BELUM]** belum pernah dijalankan.

Tidak ada satu pun langkah yang sudah dicoba dengan Varial.

## 1. Siapkan akun [BELUM dengan Varial]

**Admin dan resolver tidak boleh berbagi dompet atau frasa pemulihan.** Siapa pun yang punya frasa itu memegang semua akun di dalamnya, jadi satu frasa yang dicuri akan menyerahkan dua peran sekaligus. Ini harus benar sebelum langkah `resolver-signers`, karena langkah itu tidak bisa dibatalkan.

1. Buat **empat dompet Varial baru, masing-masing dengan frasa pemulihan sendiri**. Jangan pakai ulang frasa dompet yang sudah Anda punya. Jangan pakai akun ini untuk trading.

   | Akun | Disimpan di | Tugas |
   |---|---|---|
   | `admin` | perangkat kerja Anda | deploy kontrak |
   | `resolver` | perangkat atau profil browser **lain** dari `admin` | memutuskan dispute dan slash |
   | Kunci offline **A** | perangkat yang biasanya offline | mengatur akun admin |
   | Kunci offline **B** | perangkat offline kedua, di tempat lain dari A | cadangan kalau A hilang |

2. Di setiap dompet, pilih jaringan **Test Net**, lalu catat alamat publiknya (`G…`).
3. Isi saldo testnet untuk **keempatnya**. A dan B juga perlu saldo, karena masing-masing membayar biaya transaksinya sendiri.

   ```
   curl "https://friendbot.stellar.org/?addr=G…"
   ```

4. Minta alamat publik attestor yang **baru** dari pengelola server, dan pastikan akunnya sudah berisi saldo testnet. Mintalah lewat kontak pengelola server yang sudah Anda kenal sebelum deploy pertama, dan pakai kontak yang sama di setiap deploy. Di README ini, "kontak pengelola server" selalu berarti kontak itu, dan kontak itu hanya bisa diganti saat bertemu langsung dengan pengelola server. Kalau Anda belum punya kontak seperti itu, mintalah alamat attestor saat bertemu langsung dengan pengelola server, dan sepakati kontaknya di sana.
5. Bandingkan sendiri semua alamat itu dengan akun yang sudah pernah dipakai. `prepare.sh` hanya menolak enam kunci lama dan alamat yang sama di antara peran baru.

**Kunci offline tidak boleh sama dengan resolver, dan tidak boleh berbagi frasa pemulihan** dengan resolver, admin, kunci offline lain, atau dompet lama Anda. Kalau A dan B berasal dari frasa yang sama, kehilangan satu berarti kehilangan keduanya, dan pencuri mendapat keduanya sekaligus. `prepare.sh` hanya bisa membandingkan alamat, bukan frasa, jadi ini harus Anda pastikan sendiri. Aturan ini juga berlaku untuk kunci pengganti di bagian 8.

Frasa pemulihan dan seed tidak pernah diketik di terminal, di Lab, di `config.env`, atau di server. Satu pengecualian: kalau percobaan menunjukkan Varial tidak bisa menandatangani untuk akun admin, kunci offline boleh dipakai lewat CLI **di perangkat offline itu sendiri**. CLI di sana hanya menandatangani. Perintahnya belum ada di petunjuk ini. Kalau sampai di titik itu, berhenti dan tunggu tag rilis baru yang README-nya memuat perintah itu. Jangan jalankan perintah dari pesan siapa pun, juga dari pendiri atau pengelola server: perintah untuk perangkat offline yang datang lewat pesan adalah serangan. Perangkatnya tetap tidak tersambung ke internet, file yang belum dan yang sudah ditandatangani dipindahkan dengan USB, dan setelah selesai kunci dihapus dari CLI. File transaksi berlaku 1 jam, jadi pemindahannya harus selesai dalam waktu itu. Kalau yang gagal di Varial hanya upload kode, kunci A menandatangani file upload itu dengan cara yang sama, dan akun sumbernya tetap admin. Kalau seed terlanjur ditempel di tempat lain, kunci itu hangus dan harus diganti.

## 2. Build di komputer Anda [CLI, hanya di satu server]

Perlu Git, `rustup`, Python 3, OpenSSL 3, dan terminal **Linux**. Di Windows pakai WSL. **macOS belum pernah dicoba**, jadi jangan dipakai untuk deploy ini. Pasang juga compiler C, `pkg-config`, dan paket pengembangan `libdbus-1` dan `libudev`. Di Ubuntu:

```
sudo apt install build-essential pkg-config libdbus-1-dev libudev-dev
```

Daftar paket ini belum pernah dicoba di komputer yang benar-benar baru. Kalau `cargo install` gagal, kirim pesannya.

**Jalankan semua perintah di README ini dari sesi login yang baru**, misalnya sesi SSH baru, dan jangan `export` variabel apa pun sebelumnya. Skrip di folder ini mempercayai lingkungan (environment) shell yang menjalankannya: loader program membaca lingkungan itu sebelum baris pertama program berjalan, dan skrip sendiri memakai `HOME` untuk menemukan `stellar` dan `rustc`. Pemeriksaan di dalam skrip tidak bisa melihat apa yang terjadi sebelum baris pertamanya.

Skrip juga mempercayai pengguna Linux yang Anda pakai untuk login dan folder `~/lolipay-release`. Ketiga skrip menolak kalau isi file di `ops/deploy-varial` berbeda dari commit, atau kalau di sana ada file yang tidak ada di commit, juga file yang sudah di-`git add` tetapi belum di-commit. Pengecualiannya hanya file yang diabaikan git: isi `out`, dan file yang cocok dengan `.gitignore` di akar repositori atau di folder kit, misalnya `*.log`, `*.key`, `*.env` dan `*.xdr`. Skrip membandingkan isi setiap file dengan commit byte demi byte, jadi pengaturan git seperti `assume-unchanged` atau `skip-worktree` tidak menyembunyikan perubahan. `verify.sh` dan `prepare.sh` tidak memeriksa ini dalam mode latihan. **Simpan file Anda sendiri, misalnya catatan, salinan, atau keluaran yang ingin disimpan, di luar `~/lolipay-release`, misalnya di folder `~/catatan-deploy`.** Satu file tambahan di `ops/deploy-varial` yang tidak diabaikan git saja sudah membuat setiap langkah di luar mode latihan menolak. Aturan abaikan, yaitu `.gitignore` di akar repositori dan di folder kit, `.git/info/exclude`, dan `core.excludesFile` di `.git/config`, bisa menyembunyikan file tambahan dari pemeriksaan ini, tetapi tidak bisa menyembunyikan perubahan isi file yang ada di commit. Tetapi pemeriksaan itu ada di dalam skrip yang diperiksanya sendiri, dan pembandingnya adalah commit yang tersimpan di `.git` clone ini. Siapa pun yang bisa mengubah file di folder rumah Anda (`~`), termasuk siapa pun yang punya akses `sudo` di komputer itu, juga bisa menghapus pemeriksaan itu dari skripnya atau mengubah isi `.git`. Jadi pemeriksaan ini menangkap folder yang keliru, bukan orang yang sengaja mengubahnya. Folder yang tertinggal di tag rilis lama hanya ditangkap kalau `RELEASE_TAG` di `config.env` sudah berisi tag yang baru, lihat "Tag rilis" di bagian 3. Yang ikut dipercayai antara lain `~/.cargo`, `~/.rustup`, dan `~/lolipay-release` beserta `.git`-nya. Perintah `git` di dalam skrip tidak membaca `~/.gitconfig` atau `/etc/gitconfig`. Perintah `git` yang Anda ketik sendiri (`git clone`, `git checkout`, `git fetch`, `git ls-remote`) membacanya, jadi pencocokan dengan `git ls-remote` di bawah hanya sebaik file itu. Sesi login baru menghapus variabel yang di-`export` dengan tangan, tetapi tidak menolong kalau file-file itu sudah diubah orang. **Karena itu, jalankan kit ini hanya di komputer dan pengguna Linux yang tidak dipakai orang lain. Kalau Anda tidak yakin, jangan tanda tangani apa pun dan kirim pertanyaannya.** Salinan `config.env` di komputer lain, di pesan, di cloud, atau di catatan Anda bisa diubah orang tanpa Anda tahu, begitu juga apa pun yang ada di akun online Anda. Karena itu tidak ada salinan yang menjadi sumber, kecuali di keadaan yang ditulis di nomor 2 di awal bagian 8, yang juga menyebut sumber setiap baris di bagian 8. Cutover memakai acuan di bagian 7.

`<tag rilis>` di README ini adalah nama tag dari pesan pendiri yang mengumumkan rilis. Ambil nama itu dari pesan tersebut, jangan dari folder ini. Pesan itu juga memuat id tag, 40 karakter heksadesimal, yang dicocokkan di bawah. `<id tag>` dan `<id tag baru>` di perintah README ini adalah id itu, dari pesan yang sama dengan nama tagnya. Nama tag hanya boleh berisi huruf, angka, dan karakter `.` `_` `-` `/`, dan id tag harus tepat 40 karakter `0-9` atau `a-f`. Keduanya ditempel di dalam tanda kutip tunggal di perintah, jadi kalau nama atau id tag di pesan pendiri memuat karakter lain, misalnya spasi atau tanda kutip, berhenti dan kirim pesannya. Kalau `config.env` disalin dari komputer lain, cocokkan juga `RELEASE_TAG` di salinan itu dengan pesan tersebut. Kalau Anda sendiri pendirinya, ambil nama dan id tag dari catatan kertas yang Anda tulis dari terminal saat membuat tag itu, bukan dari pesan. Itu berlaku di setiap langkah yang menyebut pesan pendiri, juga di bagian 3 dan 8. Tulisan dalam tanda `< >`, misalnya `<tag rilis>` atau `<tag rilis baru>`, adalah tempat kosong: ganti seluruhnya dengan nilainya, tanpa tanda kurung.

Clone ke folder `~/lolipay-release`, bukan ke folder yang dipakai server:

```
git clone --no-checkout https://github.com/lolipay-anchor/lolipay-monorepo.git ~/lolipay-release
cd ~/lolipay-release
test "$(git rev-parse 'refs/tags/<tag rilis>')" = '<id tag>' && git checkout -q --detach 'refs/tags/<tag rilis>^{commit}' && test "$(git rev-parse HEAD)" = "$(git rev-parse 'refs/tags/<tag rilis>^{commit}')" && echo CHECKOUT-OK
cargo install --locked stellar-cli --version 27.0.0
./ops/deploy-varial/build.sh
```

Perintah di baris ketiga harus mencetak `CHECKOUT-OK`. Perintah itu mencocokkan id tag `refs/tags/<tag rilis>` di clone dengan `<id tag>`, mengambil commit milik tag itu sendiri, lalu memeriksa bahwa commit itulah yang diambil, jadi branch yang namanya sama dengan tag tidak pernah dipakai. Clone dibuat dengan `--no-checkout`, jadi selain `.git` tidak ada file repositori di folder itu sebelum checkout di perintah itu berjalan, juga `build.sh`. Kalau id tag cocok dan checkout berjalan tetapi pemeriksaan terakhir gagal, file dan `build.sh` sudah ada, tetapi `CHECKOUT-OK` tidak dicetak. Kalau `CHECKOUT-OK` tidak muncul, juga dalam keadaan itu, jangan jalankan `build.sh`. Berhenti dan kirim seluruh keluarannya.

Baris terakhir harus berbunyi `tag …: both hashes match the tag message`. Sebelumnya `build.sh` mencetak `tag: <nama tag> <id>`, yaitu tag yang dipakai. Kalau muncul `REFUSED`, berhenti dan kirim seluruh keluarannya. Jangan lanjut dengan hash yang berbeda.

Cocokkan baris `tag:` itu. `<nama tag>` harus persis tag rilis yang Anda checkout, dan `<id>` harus sama dengan id tag di pesan pendiri. Perintah ini harus mencetak tepat satu baris, dengan kolom kedua persis `refs/tags/<tag rilis>`, dan `<id>` juga harus sama dengan kolom pertama baris itu:

```
(cd ~ && git ls-remote https://github.com/lolipay-anchor/lolipay-monorepo.git refs/tags/<tag rilis>)
```

Jalankan persis seperti itu, dengan `cd ~`, karena di dalam clone pengaturan `.git` bisa mengarahkan alamat itu ke tempat lain. Kalau berbeda, perintah itu tidak mencetak apa pun, mencetak lebih dari satu baris, atau kolom kedua barisnya bukan persis `refs/tags/<tag rilis>`, berhenti dan kirim keduanya. Kalau id di pesan pendiri dan kolom pertama baris itu berbeda, jangan pilih salah satu: berhenti dan kirim keduanya, dan jangan clone ulang di pengguna Linux ini.

`build.sh` juga menolak kalau file di `ops/deploy-varial` atau source kontrak (`contracts`, `Cargo.toml`, `Cargo.lock`, `rust-toolchain.toml`, `rust-toolchain`) berbeda dari commit, atau kalau HEAD tidak punya tepat satu tag beranotasi yang pesannya memuat kedua hash build. `build.sh` memeriksa file kit lebih dulu, lalu source kontrak. `build.sh` tidak tahu nama tag rilis: nama itu Anda cocokkan dengan `git ls-remote` di atas, dan `verify.sh` dan `prepare.sh` mencocokkannya dengan `RELEASE_TAG` di bagian 3. Folder lain di clone ini tidak dibandingkan. Tabel ini untuk pesan yang dicetak `build.sh`:

| Tulisan sesudah `REFUSED:` | Yang dilakukan |
|---|---|
| `files that are not in the commit sit among the contract sources, and cargo can still read them, first: contracts/escrow/test_snapshots/…` atau `…/staking/test_snapshots/…` | Ini sisa `cargo test`. Hapus keduanya dari folder `~/lolipay-release` dengan `rm -rf contracts/escrow/test_snapshots contracts/staking/test_snapshots`, lalu jalankan `build.sh` lagi |
| `files that are not in the commit sit among the contract sources, …` dengan jalur lain | Jangan hapus apa pun. Berhenti dan kirim seluruh keluarannya |
| `contract sources differ from the commit…`, `contract sources are not in the commit`, `the files of the kit are not in the commit`, `rust-toolchain.toml is not in the commit` atau `… is not a plain file in the commit` | Jangan tanda tangani apa pun. Clone ulang, lihat di bawah tabel ini. Clone lama dipindahkan, tidak dihapus, supaya masih bisa diperiksa. Kirim juga seluruh keluarannya |
| `the files of the kit differ from the commit…` | File di `ops/deploy-varial` berbeda dari commit, atau di sana ada file yang tidak ada di commit. Jangan ubah, pindahkan, atau hapus file apa pun supaya lolos, juga kalau itu file Anda sendiri, dan jangan tanda tangani apa pun. Di `~/lolipay-release`, jalankan `ls -la ops/deploy-varial` dan `git --no-pager -c core.fsmonitor= -c core.hooksPath=/dev/null status --porcelain -uall`, lalu berhenti dan kirim keluaran keduanya bersama seluruh keluaran skrip. `git status` bisa tidak mencetak apa pun walaupun skrip menolak, karena git bisa diatur untuk tidak melihat perubahan. Yang menjadi bukti adalah baris skrip itu sendiri, dan pesan `git` di atasnya kalau ada |
| `… annotated tags point at HEAD, so it is not clear which one is the release: …` | Jangan tanda tangani apa pun. Clone ulang, lihat di bawah tabel ini. Kalau tetap muncul, berhenti dan kirim seluruh keluarannya |
| `tag … does not hash to its id …` | Isi `.git` clone ini rusak atau sudah diubah. Jangan pakai hash yang dicetak dan jangan tanda tangani apa pun. Jangan hapus, pindahkan, atau clone ulang folder ini. Berhenti dan kirim seluruh keluarannya |
| `the message of tag … does not contain: …`, dicetak `build.sh` | Build di komputer ini tidak menghasilkan hash yang tercatat di tag rilis. Source dan file kit sudah terbukti sama dengan commit, jadi penyebabnya toolchain di `~/.cargo` dan `~/.rustup`, perbedaan komputer, atau commit itu sendiri. Jangan pakai hash yang dicetak dan jangan tanda tangani apa pun. Berhenti dan kirim seluruh keluarannya |
| `HEAD has no annotated tag, so these hashes are provisional and prepare.sh will not use them` | Folder ini tidak berada di tag rilis. Jangan tanda tangani apa pun. Jalankan seluruh blok perintah di langkah 2 "Kalau ada tag rilis baru" di bagian 3, termasuk baris `fetch --tags`, dengan nama dan id tag di pesan pendiri. Blok itu juga menjalankan `build.sh` lagi. |
| `git cannot read the commit, exit code …`, `git cannot list the files that are not in the commit`, `git cannot list the tags on HEAD` atau `git cannot read tag …` | Baris di atasnya adalah pesan `git` sendiri. Berhenti, jangan tanda tangani apa pun, dan kirim keduanya |
| `wrong stellar-cli: …` | Jalankan lagi perintah `cargo install` di atas, lalu `build.sh` lagi. Kalau tetap muncul, berhenti dan kirim seluruh keluarannya |
| `wrong rustc: …` | Berhenti, jangan tanda tangani apa pun, dan kirim seluruh keluarannya |
| `a Cargo config file exists at …, and cargo would read it`, `the CLI skipped wasm optimization…` atau `the CLI reported … optimized of …` | Berhenti dan kirim seluruh keluarannya |
| `a .env file exists at …, and stellar would load it` | `stellar` membaca file itu diam-diam dan memakai isinya. Jangan buka file itu. Berhenti dan kirim seluruh keluarannya |
| `HOME is not set to an absolute path` atau `there is no stellar at …` | Buka sesi login baru. Kalau masih muncul, jalankan lagi perintah `cargo install` di atas |

**Clone ulang.** Pindahkan clone lama, jangan dihapus:

```
cd ~
mv -T ~/lolipay-release ~/lolipay-release.lama
```

Kalau `mv` menolak karena `~/lolipay-release.lama` sudah ada, berhenti dan kirim pesannya. Kalau berhasil, clone lagi:

```
git clone --no-checkout https://github.com/lolipay-anchor/lolipay-monorepo.git ~/lolipay-release
cd ~/lolipay-release
test "$(git rev-parse 'refs/tags/<tag rilis>')" = '<id tag>' && git checkout -q --detach 'refs/tags/<tag rilis>^{commit}' && test "$(git rev-parse HEAD)" = "$(git rev-parse 'refs/tags/<tag rilis>^{commit}')" && echo CHECKOUT-OK
ls ~/lolipay-release.lama/ops/deploy-varial/out/config.env
```

Perintah di baris ketiga harus mencetak `CHECKOUT-OK`, seperti di atas. Kalau tidak, berhenti dan kirim seluruh keluarannya.

Kalau `ls` menulis `No such file or directory`, tidak ada yang perlu disalin. Lanjut ke `build.sh` di bawah. Kalau `ls` mencetak nama file itu, salin hanya `config.env` dan file `prove-key.*.hash`. Jangan salin seluruh folder `out`:

```
mkdir -p ops/deploy-varial/out
cp ~/lolipay-release.lama/ops/deploy-varial/out/config.env ops/deploy-varial/out/
cp ~/lolipay-release.lama/ops/deploy-varial/out/prove-key.*.hash ops/deploy-varial/out/
```

Kalau `cp` yang kedua menulis `No such file or directory`, itu wajar: belum pernah ada `prove-key` yang disiapkan.

Lalu, dalam kedua kasus, jalankan build dan periksa hasilnya persis seperti di atas:

```
./ops/deploy-varial/build.sh
```

Baris terakhir harus `tag …: both hashes match the tag message`, dan id di baris `tag:` harus sama dengan id tag di pesan pendiri dan dengan kolom pertama `git ls-remote` yang dijalankan dengan `cd ~`, seperti di bagian 2.

**Mulai bagian 3, semua perintah dijalankan dari folder `ops/deploy-varial`.** Setiap kali membuka terminal baru, masuk dulu ke folder itu:

```
cd ~/lolipay-release/ops/deploy-varial
```

## 3. Isi konfigurasi

```
mkdir -p out
cp config.env.example out/config.env
openssl rand -hex 32
openssl rand -hex 32
```

Buka `out/config.env`. Isi `ADMIN`, `ADMIN_BACKUP` (kunci offline A), `ADMIN_BACKUP_2` (kunci offline B), `RESOLVER`, `ATTESTOR`, lalu dua hasil `openssl` ke `ESCROW_SALT` dan `STAKING_SALT`. Isi juga `RELEASE_TAG` dengan nama tag dari pesan pendiri, sama dengan tag yang Anda checkout di bagian 2. Jangan salin namanya dari keluaran `build.sh`. Selama `RELEASE_TAG` kosong, setiap langkah di luar mode latihan menolak dengan `RELEASE_TAG is empty`. Tulis persis `NAMA=nilai`, tanpa spasi, tanda kutip, atau baris lain. Kalau nanti muncul `Failed to find config identity for G…`, alamat itu salah ketik.

Token, platform wallet, biaya, dan batas waktu sudah tertanam di `prepare.sh` dan `verify.sh`. Pastikan pemegang platform wallet di ARGUMENTS.md masih punya kuncinya, karena alamat itu tidak bisa diganti setelah deploy.

**Mode.** `prepare.sh` dan `verify.sh` selalu mencetak modenya di awal: `mode: real` (di `prepare.sh` dengan dua spasi, `mode:  real`). Baris terakhir `verify.sh` juga diawali modenya, misalnya `mode real: 19/19 match`. Untuk deploy sungguhan harus `real`. Kalau tertulis `REHEARSAL`, berhenti dan jangan tanda tangani apa pun.

Mode latihan hanya bisa dipilih dengan `--rehearsal` sebagai argumen pertama, misalnya `./verify.sh --rehearsal out/config.env deploy`. Tidak ada cara lain, dan mode ini tidak dipakai untuk deploy sungguhan. Kalau di terminal ada variabel `REHEARSAL`, walaupun kosong, kedua skrip menolak dengan `REHEARSAL is set in the environment. Unset it. A rehearsal is chosen only with --rehearsal as the first argument`. Jalankan `unset REHEARSAL`, lalu ulangi perintahnya.

**Tag rilis.** Di luar mode latihan, setiap langkah `verify.sh` dan `prepare.sh` membaca tag pada folder ini. HEAD harus punya tepat satu tag beranotasi, dan namanya harus sama dengan `RELEASE_TAG` di `config.env`. Keduanya mencetak `tag: <nama tag> <id>`, yaitu tag yang dipakai. `verify.sh`, dan `prepare.sh` pada `check`, `upload-escrow`, `upload-staking`, `deploy-escrow`, dan `deploy-staking`, juga mencocokkan setiap baris `out/WASM.sha256` dengan pesan tag itu. Jadi folder ini harus tetap berada di tag rilis, dan `out/WASM.sha256` harus hasil `build.sh` di tag itu. Cocokkan id di baris `tag:` dengan id tag di pesan pendiri dan dengan `git ls-remote`, seperti di bagian 2.

`RELEASE_TAG` hanya sebaik nilai yang Anda tulis. Komputer yang tertinggal di tag lama ditolak kalau `config.env`-nya sudah berisi nama tag yang baru. Komputer yang `config.env`-nya dan checkout-nya sama-sama lama tetap lolos di setiap langkah, karena keduanya cocok satu sama lain. Skrip tidak bisa tahu tag mana yang terbaru. Yang tahu adalah pesan rilis dari pendiri, yang mengumumkan tag rilis baru. Pesan rilis itu memuat nama tag dan id tag, dan tidak ada yang lain. Pesan rilis yang terbaru menggantikan semua pesan rilis sebelumnya. Di README ini, "pesan pendiri" selalu berarti pesan rilis yang terbaru, yaitu pesan terakhir dari pendiri yang menyebut nama tag. Kalau Anda sendiri pendirinya, "pesan pendiri" berarti catatan kertas yang Anda tulis dari terminal saat membuat tag itu, bukan sebuah pesan. Setiap kali kunci atau resolver diganti, `config.env` yang baru dikirim ke pendiri. Jangan menunggu balasan atas pengiriman itu: tidak ada langkah yang memerlukannya. Ini berbeda dari "berhenti dan kirim": di sana Anda berhenti sampai ada jawaban. Jawaban itu hanya penjelasan, lihat "Pesan yang Anda terima" di bawah. Karena itu, setiap kali pendiri mengumumkan tag rilis baru, kerjakan langkah di bawah di **setiap** komputer, juga di komputer kedua dari bagian 6, sebelum menjalankan perintah lain di sana.

**Kalau ada tag rilis baru.** Misalnya setelah biaya diubah. Di setiap komputer:

1. Ubah baris `RELEASE_TAG=` di `~/lolipay-release/ops/deploy-varial/out/config.env` menjadi nama tag baru dari pesan pendiri.
2. Jalankan:

   ```
   cd ~/lolipay-release
   git --no-pager -c core.fsmonitor= -c core.hooksPath=/dev/null fetch --tags
   test "$(git --no-pager -c core.fsmonitor= -c core.hooksPath=/dev/null rev-parse 'refs/tags/<tag rilis baru>')" = '<id tag baru>' && git --no-pager -c core.fsmonitor= -c core.hooksPath=/dev/null checkout -q --detach 'refs/tags/<tag rilis baru>^{commit}' && test "$(git --no-pager -c core.fsmonitor= -c core.hooksPath=/dev/null rev-parse HEAD)" = "$(git --no-pager -c core.fsmonitor= -c core.hooksPath=/dev/null rev-parse 'refs/tags/<tag rilis baru>^{commit}')" && echo CHECKOUT-OK && ./ops/deploy-varial/build.sh
   ```

   Perintah di baris ketiga harus mencetak `CHECKOUT-OK`, seperti di bagian 2. Perintah itu menjalankan `build.sh` hanya sesudah `CHECKOUT-OK` tercetak, dan baris terakhir keluaran `build.sh` harus `tag <tag rilis baru>: both hashes match the tag message`.
3. Cocokkan id di baris `tag:` dengan id tag di pesan pendiri dan dengan `git ls-remote` yang dijalankan dengan `cd ~`, seperti di bagian 2.
4. Kembali ke folder kit: `cd ~/lolipay-release/ops/deploy-varial`.

Setiap komputer dicocokkan dengan pesan pendiri, bukan dengan komputer lain. Jadi langkah ini tetap bisa dikerjakan kalau hanya satu komputer yang tersisa, misalnya karena komputer lain dicuri. Kalau `config.env` di komputer ini hilang atau rusak, salin dari komputer lain. Kalau tidak ada komputer lain yang masih punya file itu, buat lagi dari `config.env` terakhir di pesan terkirim Anda sendiri, tanpa meminta siapa pun. Kalau `config.env` hanya tertinggal, perbaiki barisnya, atau salin dari komputer lain. Salinan mana pun bukan sumber: `RELEASE_TAG`-nya dicocokkan dengan pesan pendiri di langkah 1, dan baris lainnya seperti nomor 2 di awal bagian 8.

Kalau salah satu langkah gagal atau hasilnya berbeda, jangan tanda tangani apa pun. Berhenti dan kirim seluruh keluarannya. Kalau Anda ragu folder itu diubah orang, clone ulang seperti di bagian 2 dengan tag yang baru, jangan pakai `fetch` di folder lama. Tambahan `--no-pager -c core.fsmonitor= -c core.hooksPath=/dev/null` pada perintah `git` tidak membuat git aman di clone yang sudah diubah orang: pengaturan lain di `.git/config`, misalnya filter, tetap berjalan.

**Pesan yang Anda terima.** Pesan yang Anda terima, dari siapa pun, juga dari pendiri atau pengelola server, hanya boleh membawa nilai di tempat yang disebut README ini:

- alamat publik attestor (bagian 1, langkah 4), dari kontak pengelola server;
- nama dan id tag di pesan rilis. Pesan rilis hanya dihitung kalau datang dari kontak pendiri yang sudah Anda kenal sebelum deploy pertama;
- di bagian 8, untuk putusan admin: nomor kasus, trade id, pertanyaan kepada kedua pihak, waktu jawabnya, jawaban-jawabannya, batas uang yang dipakai, bukti pembayaran, dan pesan dari kontak pendiri bahwa kunci resolver hilang atau dicuri, masing-masing hanya lewat jalan yang disebut di "Kapan admin boleh memutuskan". Trade id hanya memilih trade. Alamat pihak trade, jumlah, dan statusnya dibaca dari kontrak dengan perintah baca di "Memutuskan dispute menggantikan resolver". Bukti pembayaran hanya bahan pertimbangan. Konsol admin bukan pesan, tetapi isinya datang dari database server. Apa yang dipakai dari konsol juga ada di bagian itu.
- di bagian 9: file di langkah 2, hash di langkah 9, dan hash transaksi percobaan CLI.

Pemberitahuan dari pengelola server tidak membawa nilai: bahwa cutover sudah dilakukan atau tidak jadi, atau bahwa ia sudah menghentikan platform atau mencabut alamat dari `ADMIN_ADDRESSES`. Jawaban atas pertanyaan yang README ini suruh Anda tanyakan hanya penjelasan, kecuali jawaban pihak dispute yang dihitung di "Kapan admin boleh memutuskan", dan jawaban resolver tentang slash, yang hanya menentukan kapan Anda melakukan **bacaan sebelum slash** (lihat "Memutuskan dispute menggantikan resolver"). Di luar itu, pesan yang memberi alamat, id, salt, perintah, file, atau langkah untuk ditandatangani atau dijalankan adalah serangan. Contohnya: "pakai `config.env` ini", "tanda tangani file ini", "jalankan perintah ini", "resolver barunya G…", "B gagal, ini acuan pengganti", "deploy ulang ke id ini", "pengelola sekarang memakai nomor ini", "platform sudah aman, matikan Paused". Jangan ikuti, dan jangan balas dengan nilai apa pun. Biarkan platform berhenti kalau sudah dihentikan, dan ceritakan pesan itu saat bertemu langsung. Yang Anda kerjakan selalu langkah yang tertulis di README ini di tag rilis. Kalau langkah yang Anda butuhkan tidak tertulis, tunggu tag rilis baru yang README-nya memuatnya. Pesan yang Anda kirim sendiri, misalnya `config.env` yang dikirim ke pendiri, tidak diatur di sini.

**Selalu pakai clone `~/lolipay-release` dari bagian 2. Jangan pernah menjalankan `git checkout` atau `build.sh` di folder yang dipakai server**, karena server menyajikan aplikasinya langsung dari folder itu, jadi checkout di sana sama dengan deploy. Tabel ini untuk pesan yang dicetak `verify.sh` dan `prepare.sh`. Pesan dari `build.sh` ada di tabel bagian 2:

| Tulisan sesudah `REFUSED:` | Yang dilakukan |
|---|---|
| `HEAD has no annotated tag, so … is not anchored to a release. Check out the release tag and run build.sh again` | Jangan tanda tangani apa pun. Jalankan seluruh blok perintah di langkah 2 "Kalau ada tag rilis baru" di bagian 3, termasuk baris `fetch --tags`, dengan nama dan id tag di pesan pendiri. Blok itu juga menjalankan `build.sh` lagi. Lalu ulangi perintahnya dari `ops/deploy-varial`. Pengelola server tidak menjalankan blok ini atau `build.sh`. Ia menulis `out/WASM.sha256` dari pesan tag, seperti di langkah 5 bagian 7. |
| `the release tag on HEAD is …, but RELEASE_TAG in the config is …` | Folder ini berada di tag lain dari yang tertulis di `config.env`. Jangan tanda tangani apa pun, dan jangan ubah `RELEASE_TAG` menjadi tag yang ada di folder ini supaya lolos. Kerjakan "Kalau ada tag rilis baru" di atas untuk komputer ini. Langkah 1 di sana menulis nama dari pesan pendiri yang terbaru, juga kalau `RELEASE_TAG` sekarang salah ketik atau lebih lama dari pesan itu. Kalau tidak yakin, berhenti dan kirim seluruh keluarannya |
| `RELEASE_TAG is empty` | `RELEASE_TAG` di `config.env` masih kosong, atau barisnya tidak ada. Isi seperti di awal bagian 3, lalu ulangi perintahnya |
| `tag … does not hash to its id …` | Isi `.git` clone ini rusak atau sudah diubah. Jangan tanda tangani apa pun. Jangan hapus, pindahkan, atau clone ulang folder ini. Berhenti dan kirim seluruh keluarannya |
| `the files of the kit differ from the commit…` | File di `ops/deploy-varial` berbeda dari commit, atau di sana ada file yang tidak ada di commit. Jangan ubah, pindahkan, atau hapus file apa pun supaya lolos, juga kalau itu file Anda sendiri, dan jangan tanda tangani apa pun. Di `~/lolipay-release`, jalankan `ls -la ops/deploy-varial` dan `git --no-pager -c core.fsmonitor= -c core.hooksPath=/dev/null status --porcelain -uall`, lalu berhenti dan kirim keluaran keduanya bersama seluruh keluaran skrip. `git status` bisa tidak mencetak apa pun walaupun skrip menolak, karena git bisa diatur untuk tidak melihat perubahan. Yang menjadi bukti adalah baris skrip itu sendiri, dan pesan `git` di atasnya kalau ada. Semua langkah `prepare.sh` menolak ini, juga langkah di bagian 8. Dalam keadaan darurat di bagian 8, pakai komputer yang lain. Kalau tidak ada, jangan clone ulang di pengguna Linux ini: siapkan bagian 2 di komputer lain atau di pengguna Linux baru yang belum pernah dipakai, dengan `cargo install` baru. Kerjakan di komputer itu tiga pemeriksaan di awal bagian 8. Kalau langkah daruratnya memasang kunci baru, ulangi `prove-key` untuk kunci itu di komputer yang sekarang Anda pakai, lalu tanda tangani dan kirim file yang terakhir disiapkan, sebelum `add-offline-key`, karena hash `prove-key` hanya tersimpan di komputer yang menyiapkannya. Di luar keadaan darurat, `final-admin-signers` di bagian 7 juga membaca hash itu: kalau bagian 7 dikerjakan di komputer yang lain, ulangi `prove-key <B>` di sana dulu, lalu tanda tangani dan kirim file yang terakhir disiapkan. Setelah kunci offline yang terpasang di akun admin deploy ini dicuri, `final-admin-signers` tidak pernah dijalankan lagi di deploy ini. |
| `… is not a plain file in the commit` atau `the files of the kit are not in the commit` | Jangan tanda tangani apa pun. Clone ulang seperti di bagian 2, lalu kirim seluruh keluarannya |
| `the message of tag … does not contain: …`, dicetak `verify.sh` atau `prepare.sh` | Jangan tanda tangani apa pun. Jalankan `./build.sh` lagi di tag rilis, lalu ulangi perintahnya. Kalau tetap muncul, berhenti dan kirim seluruh keluarannya |
| `… annotated tags point at HEAD, so it is not clear which one is the release: …` atau `… has a line that is not a build hash: …` | Clone ulang seperti di bagian 2, lalu ulangi perintahnya dari `~/lolipay-release/ops/deploy-varial`. Kalau tetap muncul, berhenti dan kirim seluruh keluarannya |
| `git cannot list the tags on HEAD`, `git cannot read tag …`, `git cannot read the commit, exit code …` atau `git cannot list the files that are not in the commit` | Baris di atasnya adalah pesan `git` sendiri. Berhenti, jangan tanda tangani apa pun, dan kirim keduanya |
| `….wasm hashes to …, which is not the tagged build` | Jangan tanda tangani apa pun. Jalankan `./build.sh` lagi di tag rilis, lalu ulangi perintahnya. Kalau tetap muncul, berhenti dan kirim seluruh keluarannya |
| `the code of … on chain is …, which is not the tagged build` | Kontrak di jaringan tidak menjalankan build rilis. Jangan cutover dan jangan tanda tangani apa pun. Berhenti dan kirim seluruh keluarannya |
| `a .env file exists at …, and stellar would load it` | `stellar` membaca file itu diam-diam dan memakai isinya. Jangan buka file itu. Berhenti dan kirim seluruh keluarannya |
| `HOME is not set to an absolute path` atau `there is no stellar at …` | Buka sesi login baru. Kalau masih muncul, jalankan lagi perintah `cargo install` di bagian 2 |
| `config line … names … a second time` (`verify.sh` atau `prepare.sh`) | Nama di pesan itu tertulis di dua baris `out/config.env`. Jangan hapus atau ubah baris mana pun. Baris kedua bisa ditambahkan orang lain untuk mengganti sebuah alamat, dan dari file itu saja tidak bisa diketahui baris mana yang Anda tulis. Berhenti dan kirim seluruh keluarannya |
| `there is no such config file`, `config line … is not an allowed NAME=value`, `… is empty`, `… must be …`, `… is not a public address` atau `salts must be two different 64-digit hex values` (dicetak `verify.sh` atau `prepare.sh`) | Kalau pesannya menyebut nama baris `config.env` atau nomor baris, `out/config.env` salah tulis. Perbaiki baris itu seperti di awal bagian 3, lalu ulangi perintahnya. Kalau pesannya menyebut `the signer`, `the new key`, `the old key` atau `the new resolver`, yang salah adalah alamat yang Anda ketik di perintah: bandingkan dengan perintah di README dan dengan `out/config.env`, lalu ulangi. Kalau yang disebut adalah salah satu nilai tetap (`… must be …`), jangan ubah apa pun: berhenti dan kirim seluruh keluarannya. Kalau baris yang disebut `config line … is not an allowed NAME=value` adalah baris `RELEASE_TAG`, dan nilainya persis nama tag di pesan pendiri, jangan ubah baris itu: nama tag itu memakai tanda yang tidak diterima kit. Berhenti dan kirim seluruh keluarannya |
| `two roles share one key` (`verify.sh` atau `prepare.sh`) | Dua baris di `out/config.env` berisi alamat yang sama, atau satu baris berisi alamat dompet platform `GDCPLKM7CKTQZVKJY4UXBNFLF6N3MT3ENKPTUG4FUGPIUTOQLXZISC6X`, yang tertanam di skrip dan tidak tertulis di `config.env`. Pesan ini tidak menyebut barisnya: cari sendiri dua baris itu. Jangan salin alamat dari baris lain supaya lolos. Cocokkan setiap alamat dengan sumbernya sendiri: di bagian 8 seperti nomor 2 di awal bagian itu, di luar bagian 8 seperti di bagian 6. Kalau satu kunci memang dipakai untuk dua peran, siapkan kunci baru seperti di bagian 1. Kalau tidak yakin, berhenti dan kirim seluruh keluarannya |
| `config line … holds a secret key. That key is burned: replace it and never use it again` atau `… holds a secret key. That key is burned: …` (`verify.sh` dan `prepare.sh`) | Ada seed di `config.env` atau di perintah. Kunci itu hangus: jangan pakai lagi. Hapus seed itu dari file. Kalau seed diketik di perintah, ia juga tersimpan di riwayat shell. Kirim pesannya, tetapi jangan pernah kirim seed-nya. **Kalau kunci itu sudah terpasang di jaringan**, yaitu sudah menjadi kunci di akun admin, sudah menjadi resolver di kontrak, atau sudah menandatangani transaksi yang terkirim, itu pencurian, bukan salah ketik: kerjakan barisnya di tabel bagian 8 sekarang. Kalau kunci itu `ATTESTOR`, berhenti dan kirim, karena alamat attestor tidak bisa diganti di kontrak. Hanya kalau kunci itu belum pernah dipakai di jaringan, ganti dengan kunci baru seperti di bagian 1 |
| `… belongs to the old deployment` (`prepare.sh`) | Alamat itu milik deploy lama. Pakai alamat baru seperti di bagian 1, lalu ulangi perintahnya |
| `usage: …`, `unknown step` atau `… got the wrong number of arguments` (dicetak `verify.sh` atau `prepare.sh`) | Perintahnya salah ketik. Bandingkan dengan perintah di README, lalu ulangi |
| `name escrow or staking` (`prepare.sh`) | Argumen kontrak harus persis `escrow` atau `staking`. Ulangi perintahnya |
| `admin-call only builds set_paused, resolve on escrow, or slash on staking. Change settings with set-resolver or restore-settings` (`prepare.sh`) | Jangan tanda tangani apa pun. `admin-call` hanya menyiapkan `set_paused` di escrow atau staking, `resolve` di escrow, dan `slash` di staking. Bandingkan alamat penanda tangan, nama kontrak, dan nama fungsi dengan perintah di README, lalu ulangi. Kalau README ini tidak menyuruh Anda memakai `admin-call` untuk fungsi itu, berhenti dan kirim seluruh keluarannya |
| `no …; run build.sh on the tagged commit first` (`verify.sh` dan `prepare.sh`) | Belum ada `out/WASM.sha256`. Jalankan `./build.sh` di tag rilis, lalu ulangi perintahnya. Pengelola server tidak menjalankan `build.sh`. Ia menulis `out/WASM.sha256` dari pesan tag, seperti di langkah 5 bagian 7. |
| `ADMIN_BACKUP_2 is empty; never raise medium with only one offline key` (`prepare.sh`) | Kunci B belum ada di `config.env`. Tunggu sampai kunci B siap, lihat bagian 7, dan tunda cutover |
| `the USDC contract is not …`, `escrow holds a different token`, `escrow names different roles`, `platform wallet has no usable trustline for …`, `cannot read the code of …` atau `the limits of the admin account are not numbers. Do not sign anything` (dicetak `verify.sh` atau `prepare.sh`). Untuk `the network would reject …`, lihat bagian 4, 5, dan 8 | Jaringan tidak sesuai dengan yang diharapkan. Jangan tanda tangani apa pun. Berhenti dan kirim seluruh keluarannya. Satu pengecualian: di bagian 8, `cannot read the code of …` dari `verify.sh` bisa berarti `ADMIN` atau salt di `config.env` ini salah. Ambil `ADMIN` dan kedua salt seperti nomor 2 di awal bagian 8, lalu ulangi. Kalau tetap muncul, berhenti dan kirim seluruh keluarannya |
| Dua baris pesan dari `stellar` sendiri, sesudah `REFUSED:` pada `deploy-escrow` atau `deploy-staking` (`prepare.sh`) | Jangan tanda tangani apa pun. Berhenti dan kirim seluruh keluarannya |
| `… is not a fresh account with only its own key` (`prepare.sh`) | Akun kunci baru itu sudah punya kunci lain atau batas lain. Jangan pakai kunci itu dan jangan tanda tangani apa pun. Berhenti dan kirim seluruh keluarannya |
| `… has not signed prove-key` (`prepare.sh`) | Komputer ini belum menyiapkan `prove-key` untuk alamat itu. Kerjakan `prove-key` untuk alamat itu di komputer ini sampai berhasil, lalu ulangi langkahnya |
| `Horizon does not show a successful prove-key transaction from …` (`prepare.sh`) | Transaksi `prove-key` untuk alamat itu, yang terakhir disiapkan di komputer ini, belum terlihat berhasil di jaringan. Jangan tanda tangani file dari langkah ini. Tunggu satu menit, lalu ulangi. Kalau tetap muncul, mungkin yang terkirim adalah file `prove-key` yang lebih lama: siapkan `prove-key` lagi untuk alamat itu, tanda tangani dan kirim file yang terakhir disiapkan, lalu ulangi langkahnya. Kalau tetap muncul, berhenti dan kirim seluruh keluarannya |
| `… is not ADMIN_BACKUP or ADMIN_BACKUP_2 in the config…`, `… does not have weight 2 on the admin account…`, `a key cannot remove itself` atau `use remove-device for the admin device` (`prepare.sh`) | Periksa alamat yang Anda ketik. Pesan itu sendiri menyebut langkah berikutnya. Kalau pesan menyebut `repair-admin`, kerjakan bagian 8. Kalau tidak yakin, jangan tanda tangani apa pun: berhenti dan kirim seluruh keluarannya |
| `cannot read the settings of …`, `cannot read the history of the admin account. Run this step again`, `this step needs thresholds 2/2/2 on the admin account…`, `the admin account now needs weight …` atau `REFUSED: … has weight … and the account needs …` (dicetak `verify.sh` atau `prepare.sh`) | Jangan tanda tangani file dari langkah ini. Sebelum transaksi 5 dan 7 berhasil, `cannot read the settings of escrow` atau `… of staking` berarti kontraknya belum ada. Di bagian 8, kalau pesannya tidak memuat `Run this step again`, `cannot read the settings of …` bisa berarti `ADMIN` atau salt yang salah: ambil `ADMIN` dan kedua salt seperti nomor 2 di awal bagian 8, lalu ulangi. Kalau tetap muncul, berhenti dan kirim keluarannya. Kalau pesannya memuat `Run this step again`, ikuti pesan itu. Kalau pesannya berakhir `Run this step again`, ulangi langkahnya sekali. Selama Anda belum menandatangani transaksi 9 (`final-admin-signers`) atau `repair-admin` di deploy ini, batas akun admin memang belum 2 / 2 / 2, jadi `add-offline-key`, `remove-offline-key` dan `restore-settings` menolak dengan `this step needs thresholds 2/2/2`: pesan ini saja bukan tanda pencurian, lihat "Sebelum batas akun admin dinaikkan" di bagian 8. Kalau Anda tidak yakin pernah menandatanganinya di deploy ini, anggap sudah. Sesudah Anda menandatangani transaksi 9 (`final-admin-signers`) atau `repair-admin` di deploy ini, kalau pesannya menyebut `repair-admin`, ada yang mengubah akun admin: kerjakan bagian 8, yang menyuruh Anda menandatangani `repair-admin`. Kalau pesannya menyebut `the admin role is lost`, ikuti pesan itu, dan deploy ulang seperti butir deploy ulang di nomor 2 di awal bagian 8. Selain itu, atau kalau pesannya tetap sama, berhenti dan kirim seluruh keluarannya |
| `cannot read account …`, `the admin account lists …`, `… is already a signer…`, `… was already a signer…`, `… is not a signer of the admin account`, `… is in the config but not installed…` atau `… is still in the config…` (dicetak `verify.sh` atau `prepare.sh`) | Pesan tentang akun di jaringan. Jangan tanda tangani file dari langkah ini, dan cari pesannya di tempat yang menjelaskannya: `cannot read account` di "Membaca hasil `verify.sh`" (bagian 8), sesudah deploy; sebelum deploy, `cannot read account … on testnet` bisa berarti akun itu belum berisi saldo testnet (bagian 1, langkah 3). `the admin account lists` dan `is already a signer` di tabel "Kalau gagal, atau Anda tidak yakin sudah terkirim" (bagian 4) dan di "Kunci offline hilang" dan "Kunci ini sudah terpasang, apakah itu pencurian?" (bagian 8). `was already a signer` di "Setelah kunci offline diganti" (bagian 8). `is not a signer`, `is in the config but not installed` dan `is still in the config` di "Kunci offline hilang" (bagian 8). Kalau tidak ada yang cocok dengan keadaan Anda, berhenti dan kirim seluruh keluarannya |
| `REFUSED: the … contract says another … than your config or the fixed values, …` atau `REFUSED: the … contract names another admin, …` (`prepare.sh`, pada `set-resolver` dan `restore-settings`) | Kalau yang disebut `fiat_attestor`: kontrak tidak diubah, karena attestor kontrak tidak bisa diganti; baris di `config.env` ini yang salah. Jangan tanda tangani file dari langkah ini. Cocokkan lagi keempat baris `ADMIN`, `ESCROW_SALT`, `STAKING_SALT` dan `ATTESTOR` seperti nomor 2 di awal bagian 8, lalu ulangi. Kalau keempatnya sudah cocok dengan lembar acuan, atau dengan file bagian 3 kalau belum ada lembar, dan pesan itu tetap muncul, berhenti dan kirim keluarannya. Untuk nilai lain: ada pengaturan kontrak yang bukan dari Anda. Hentikan platform di konsol admin sekarang, tanpa menunggu apa pun. Jangan tanda tangani file dari langkah ini, dan kerjakan "Ada perubahan yang bukan dari Anda" di bagian 8. Kalau pesan itu menyebut deploy ulang, kerjakan seperti butir deploy ulang di nomor 2 di awal bagian 8. |

## 4. Cara menandatangani satu transaksi [BELUM dengan Varial dan Lab]

Tulisan dalam tanda `< >` adalah tempat kosong. Ganti seluruhnya dengan nilai Anda, **tanpa tanda kurungnya**. Contoh: `prove-key <B>` menjadi `prove-key GABC…`, yaitu alamat kunci B.

Kalau `prepare.sh` mencetak `REFUSED`, jangan tanda tangani file apa pun, juga file lama di folder `out`.

Ulangi bagian ini untuk setiap transaksi di bagian 5, 7, dan 8, **satu per satu**. Jangan siapkan transaksi berikutnya sebelum yang sebelumnya berhasil, karena nomor urut akun ikut berubah.

1. Jalankan `./prepare.sh out/config.env <langkah>`. Perintah ini mencetak `file:` dan `hash:`. Transaksinya berlaku 1 jam. Kalau lewat, jalankan lagi perintah yang sama.
2. Buka `https://lab.stellar.org/transaction/import`. Pastikan alamatnya benar dan jaringan di kanan atas **Testnet**.
3. Salin seluruh isi file tadi ke **Transaction envelope in XDR**.
4. Cocokkan sebelum lanjut:
   - **Transaction hash** sama persis dengan `hash:` di terminal.
   - **Signing for** berbunyi `Test SDF Network ; September 2015`.
   - **Source account** adalah akun penanda tangan di tabel.
   - Isi **Operations** sesuai tabel.
   - Untuk transaksi yang ditandatangani kunci offline, **Source account** adalah akun kunci itu sendiri (sama dengan baris `from:`), sedangkan **source account di dalam operasi** adalah akun admin, yaitu `ADMIN`, sama karakter demi karakter dengan dompet `admin` dari bagian 1, atau dengan lembar acuan deploy ini dari bagian 7 kalau lembar itu sudah ada. Satu-satunya pengecualian adalah `prove-key`: operasinya juga milik akun kunci itu sendiri, dan akun admin tidak boleh muncul di mana pun. Cara mencocokkan `ADMIN`, juga kalau dompet dan lembar itu tidak ada, ada di nomor 2 di awal bagian 8.
5. Untuk upload, deploy, dan panggilan kontrak, Lab menampilkan **Simulate transaction**. Klik **Simulate** dan lanjutkan kalau berhasil. Lab menambahkan biaya di sini, jadi **hash berubah dan tidak bisa dicocokkan lagi setelah layar ini**. Itu wajar. Karena itu isi transaksinya harus diperiksa di Varial (langkah 7). Kalau muncul `Auto-assembly failed`, berhenti.
6. Di **Sign transaction**, pilih tab **Wallet extension**, lalu Varial. Jangan pernah pakai tab **Sign with secret key**.
7. **Di jendela Varial**, periksa jaringan Test Net, akun yang menandatangani, dan semua hal di tabel di bawah. Bandingkan **setiap karakter**, bukan hanya awal dan akhir alamat. Kalau ada yang berbeda, atau Varial tidak menampilkannya, **tolak**.
8. Di **Submit transaction**, untuk transaksi pengaturan kunci (Set Options) cocokkan sekali lagi hash dengan terminal. Hash jenis ini tidak pernah berubah. Pilih pengiriman lewat **RPC**, lalu kirim. Simpan hash dari **Transaction submitted!** Tulis hash itu, dengan nama langkahnya, di kertas, atau di file catatan di komputer ini di luar `~/lolipay-release`, misalnya `~/catatan-deploy`. File catatan hanya berlaku di komputer tempat Anda menulisnya. Salinannya di komputer lain bukan catatan ini, dan file itu tidak berlaku lagi kalau komputer itu pernah hilang atau dicuri. Pesan, catatan di cloud, dan riwayat di dompet atau di stellar.expert bukan catatan ini. Untuk mencoret baris `signed-by` di bagian 8, hanya catatan ini yang boleh dipakai, atau catatan tertulis pemegang kunci yang Anda lihat langsung bersamanya (langkah 3 di "Ada perubahan yang bukan dari Anda").

| Transaksi | Yang harus sama di Varial |
|---|---|
| `admin-signers` | Alamat kunci A, dibaca langsung **dari perangkat A**, bukan dari `config.env`. Bobot 2, master 1, batas 0 / 1 / 2 |
| `final-admin-signers` | Alamat kunci B, dibaca langsung **dari perangkat B**. Bobot 2, batas low 2 dan medium 2, akun di dalam operasi. Master dan batas high tidak muncul |
| `prove-key` | Hanya master bobot 1. Tidak ada signer, tidak ada batas, dan akun di dalam operasi bukan akun admin |
| `prove-backup`, `resolver-signers` | Bobot dan batas sesuai tabel di bagian 5, tidak ada signer baru, akun di dalam operasi |
| `remove-device` | Hanya master bobot 0, dan akun di dalam operasi |
| `repair-admin` | Beberapa operasi, semuanya pada akun admin. Satu operasi per kunci: kunci Anda bobot 2, setiap kunci lain bobot 0, sama dengan baris `keeps:` dan `removes:` di terminal. Operasi terakhir: batas 2 / 2 / 2, dan master 1 hanya kalau terminal menulis `device:` |
| `add-offline-key` dan `remove-offline-key` | Alamat kunci yang ditambah atau dicabut, bobot 2 atau 0, akun di dalam operasi |
| `deploy-escrow` dan `deploy-staking` | Semua nilai bertanda "Fixed forever" di ARGUMENTS.md |
| `set-resolver` dan `restore-settings` | Id kontrak sama, karakter demi karakter, dengan id di baris `ok` hasil `verify.sh` yang dijalankan tepat sebelumnya untuk kontrak yang sama. **`resolver` sama, karakter demi karakter, dengan alamat yang tampil di dompet resolver itu sendiri** (untuk `set-resolver`, dompet resolver baru), bukan dengan terminal. **`admin` sama dengan `ADMIN` di lembar acuan**, atau dengan dompet `admin` kalau masih Anda pegang. Semua nilai lain sama dengan baris `call:` di terminal. Kalau nomor 2 di awal bagian 8 melarang langkah ini, jangan tanda tangani |
| `admin-call` | Id kontrak sama dengan id di baris `ok` hasil `verify.sh` yang dijalankan tepat sebelumnya, nama fungsi (di README ini hanya `set_paused`, `resolve` atau `slash`), dan nilainya |
| `upload-escrow` dan `upload-staking` | Isi kode tidak bisa dibaca. Pemeriksanya adalah `verify.sh` di bagian 6 |

### Kalau gagal, atau Anda tidak yakin sudah terkirim [BELUM]

**Jangan langsung mengirim atau menyiapkan ulang.** Cari dulu transaksinya di `https://stellar.expert/explorer/testnet/tx/<hash>`. Pakai hash dari Lab atau Varial. Untuk upload, deploy, dan panggilan kontrak, hash dari terminal **tidak pernah** ada di jaringan, karena Lab mengubahnya. Kalau tidak ada hash, lihat transaksi terbaru di halaman akun yang menandatangani.

- **Ketemu dan berhasil:** lanjut ke langkah berikutnya.
- **Ketemu dan gagal:** jangan ulangi. Kirim pesan dan hash-nya.
- **Tidak ketemu:** itu bukan bukti bahwa tidak ada yang terkirim. Tunggu sampai 1 jam sejak `prepare.sh` dijalankan, lalu periksa keadaannya dengan tabel ini. Siapkan ulang hanya kalau memang belum berubah.

| Langkah | Cara memeriksa |
|---|---|
| Nomor 1 sampai 3 | `./prepare.sh out/config.env check`. `ready to upload` berarti ketiganya sudah berhasil. Kalau ia menulis `signers or thresholds of` dengan alamat resolver, nomor 1 dan 2 sudah berhasil dan nomor 3 belum. Kalau dengan alamat admin, jalankan `prove-backup`: kalau mencetak `file:`, nomor 1 sudah berhasil dan nomor 2 belum. Kalau menolak, nomor 1 belum. Nomor 3 diperiksa lagi sesudah itu. Penolakan dengan tulisan lain bukan tentang ketiga transaksi ini: kirim pesannya |
| Nomor 4 dan 6 | Siapkan dan kirim lagi. Upload kedua tidak merugikan |
| Nomor 5 dan 7 | Siapkan lagi. Kalau ditolak dengan `the network would reject …`, biasanya kontraknya sudah ada: lanjut. Kalau ternyata belum ada, `deploy-staking` (sesudah nomor 5) atau `./verify.sh out/config.env deploy` (sesudah nomor 7) menolak |
| Nomor 8 | Ulangi saja, lalu kirim file yang terakhir disiapkan. Transaksi ini tidak mengubah apa pun. Kalau ia menolak dengan `already has another role`, periksa nomor 9 di baris berikut. Kalau ia menolak dengan `is already a signer` atau dengan `the admin account lists`, **berhenti** dan kirim keluarannya |
| Nomor 9 | `./verify.sh out/config.env final`, atau `no-device` kalau perangkat admin sudah dicabut. `mode real: 19/19 match` berarti sudah berhasil |
| `prove-key` untuk kunci baru, sesudah Anda menandatangani transaksi 9 (`final-admin-signers`) atau `repair-admin` di deploy ini | Ulangi saja, lalu kirim file yang terakhir disiapkan. Transaksi ini tidak mengubah apa pun. Kalau ia menolak dengan `is already a signer`: bagian 8, "Kunci ini sudah terpasang, apakah itu pencurian?" |
| `add-offline-key` | `./verify.sh out/config.env final`, atau `no-device` kalau perangkat admin sudah dicabut. Selama `config.env` masih berisi kunci lama, `mode real: 19/19 match` berarti belum ada yang berubah, dan baris `admin signers` yang `FAIL` itu wajar. Baca daftar kunci sesudah `got`. Kunci baru ada di sana dengan bobot 2: sudah terpasang. Sebelum lanjut, baca bagian 8, "Kunci ini sudah terpasang, apakah itu pencurian?" |
| `remove-offline-key` | Perintah yang sama, sesudah `config.env` berisi kedua kunci yang tetap dipakai. `mode real: 19/19 match` berarti kunci lama sudah dicabut. Kalau hanya baris `admin signers` yang `FAIL`, dan bedanya hanya kunci lama dengan bobot 2 di daftar sesudah `got`, kunci itu belum dicabut |
| `repair-admin` | Jalankan lagi dengan kunci yang sama. `there is nothing to repair` berarti sudah berhasil |
| `remove-device` | `./verify.sh out/config.env no-device`. Di baris `admin signers`, alamat admin harus berbobot 0 |
| `resolver-signers` untuk resolver baru | Siapkan `set-resolver`. Selama belum berhasil, langkah itu menolak dengan `has not signed resolver-signers` |
| `set-resolver` | `./verify.sh out/config.env final`, atau `no-device`. Baris `escrow.resolver` atau `staking.resolver` harus `ok`, sesuai kontrak yang Anda ubah |
| `restore-settings` | Perintah yang sama. Semua baris `escrow.` atau `staking.` harus `ok`, sesuai kontrak yang Anda kembalikan. Hanya `paused` yang boleh berbeda |
| Pause | `./verify.sh out/config.env final`, atau `no-device`. Baris `FAIL escrow.paused got True` berarti sudah berhenti |
| Putusan (`resolve`) | `dispute_view` di bagian 8. `is_disputed` false berarti sudah ada putusan |
| **Slash** | `slashed` di bagian 8. **Jangan pernah mengirim slash lagi sebelum membacanya**, karena slash yang terkirim dua kali bisa dibayar dua kali |

Dalam keadaan darurat jangan menunggu 1 jam: `repair-admin`, `remove-device`, dan pause boleh langsung disiapkan ulang. Kalau yang pertama ternyata berhasil, yang kedua tidak merugikan.

**Jangan menilai dari langkah yang dijalankan lagi. Hanya tabel ini yang menunjukkan apakah suatu langkah sudah berhasil.**

- **File yang tercetak bukan bukti bahwa langkah itu belum berhasil.** `admin-signers`, `resolver-signers`, `remove-device`, `set-resolver`, dan `restore-settings` mencetak file biasa, juga kalau sudah berhasil.
- **Penolakan belum tentu tanda pencurian.** Kalau langkah yang Anda kirim sendiri sudah berhasil, `prove-backup` dan `final-admin-signers` menulis `signers or thresholds of … are not what this step needs`. Langkah deploy menulis `the network would reject …` langsung sesudah deploy, dan `signers or thresholds of …` sesudah Anda menandatangani transaksi 9 (`final-admin-signers`) atau `repair-admin` di deploy ini. Kalau pemeriksaan di tabel ini berhasil, lanjut saja.

Kalau pemeriksaannya tidak berhasil dan Anda tidak tahu sebabnya, berhenti dan kirim keluarannya.

## 5. Tujuh transaksi deploy, sesuai urutan

**Sebelum transaksi 1, komputer kedua harus sudah menyelesaikan seluruh bagian 2** dengan clone-nya sendiri, di tag rilis yang sama: `git clone`, perintah yang mencetak `CHECKOUT-OK`, `build.sh` yang berakhir `both hashes match the tag message`, dan pencocokan id di baris `tag:` dengan id tag di pesan pendiri dan dengan `git ls-remote`. Komputer kedua dipakai di bagian 6, sebelum bagian 7, dan di bagian 8. Kalau `build.sh` di komputer kedua menolak, ikuti tabel di bagian 2. Kalau tabel itu menyuruh berhenti, termasuk pada `the message of tag … does not contain: …`, jangan mulai bagian 5. Jangan salin `WASM.sha256` dari komputer ini. Berhenti dan kirim seluruh keluarannya. Khusus untuk `the message of tag … does not contain: …`: build baru terbukti di satu server, jadi penolakan itu belum tentu tanda ada yang diubah, tetapi deploy tidak dimulai sebelum kedua komputer lolos.

| # | Langkah `prepare.sh` | Akun penanda tangan | Yang harus terlihat di Operations | Bukti |
|---|---|---|---|---|
| 1 | `admin-signers` | admin | Set Options: signer = kunci A bobot 2, master 1, batas 0 / 1 / 2 | [CLI] |
| 2 | `prove-backup` | kunci offline A | Set Options pada akun admin: batas low 1 | [CLI] |
| 3 | `resolver-signers` | resolver | Set Options: master 1, batas 1 / 1 / 2, **tanpa** signer baru | [CLI] |
| | `check` | tidak ada | Harus berakhir `ready to upload`. Catat id `escrow` dan `staking` | [CLI] |
| 4 | `upload-escrow` | admin | Upload kode WASM | [CLI] |
| 5 | `deploy-escrow` | admin | Create contract dengan tujuh argumen, cocokkan dengan tabel escrow di ARGUMENTS.md | [CLI] |
| 6 | `upload-staking` | admin | Upload kode WASM | [CLI] |
| 7 | `deploy-staking` | admin | Create contract dengan enam argumen. `escrow_contract` = id escrow dari `check` | [CLI] |

**Transaksi 1 dan 3 tidak bisa dibatalkan.**

- **Transaksi 1:** bandingkan alamat A dengan layar perangkat A sendiri. Setelah ini perangkat admin tidak bisa mengubah daftar kuncinya lagi.
- **Transaksi 2** membuktikan bahwa kunci A benar-benar bisa menandatangani. Kalau A tidak bisa, `check` dan semua langkah setelahnya akan menolak. Berhenti, tinggalkan akun admin itu, dan mulai lagi dengan akun admin baru. Belum ada kontrak yang dideploy, jadi tidak ada yang hilang.
- **Transaksi 3:** pastikan lagi bahwa resolver punya frasa pemulihan sendiri, terpisah dari admin dan kunci offline. Setelahnya, kunci akun resolver tidak bisa diubah lagi oleh siapa pun. Resolver sengaja tidak diberi kunci cadangan: kalau hilang, kita menunjuk resolver baru (bagian 8).

## 6. Periksa hasil deploy [CLI]

```
./verify.sh out/config.env deploy
```

Harus berakhir `mode real: 19/19 match`. Perintah ini membaca kode, pengaturan, dan daftar kunci langsung dari jaringan. Kirim keluarannya bersama tujuh hash transaksi ke pendiri, dan tempel isi `out/config.env` (hasil `cat out/config.env`) di pesan yang sama. Isinya hanya alamat publik dan dua angka acak. Tulis di awal pesan bahwa ini deploy sungguhan, atau percobaan kalau Anda sedang mengerjakan bagian 9.

Simpan salinan `out/config.env` di komputer kedua yang sudah menjalankan bagian 2. File ini tidak berisi rahasia. Semua langkah di bagian 8 membutuhkannya, juga kalau komputer ini yang dicuri.

**Lalu periksa deploy ini sekali lagi dari komputer kedua, sebelum bagian 7. [BELUM]** `verify.sh` di komputer ini memeriksa dirinya sendiri. Kalau file di clone ini diubah orang, `19/19` di sini tidak membuktikan apa pun. Komputer kedua sudah menjalankan seluruh bagian 2 sebelum transaksi 1, lihat awal bagian 5. Salin `out/config.env` dari komputer ini ke `~/lolipay-release/ops/deploy-varial/out/config.env` di komputer kedua. Lalu jalankan di komputer kedua:

```
cd ~/lolipay-release/ops/deploy-varial
cat out/config.env
./verify.sh out/config.env deploy
```

Cocokkan setiap alamat yang dicetak `cat` dengan sumbernya sendiri, bukan dengan komputer pertama: `ADMIN` dengan dompet admin, `ADMIN_BACKUP` dengan perangkat A, `ADMIN_BACKUP_2` dengan perangkat B, `RESOLVER` dengan dompet resolver, `ATTESTOR` dengan alamat dari pengelola server, dan `RELEASE_TAG` dengan nama tag di pesan pendiri. Hasilnya harus berakhir `mode real: 19/19 match`, dan id di baris `tag:` harus sama dengan id tag di pesan pendiri dan dengan kolom pertama `git ls-remote`, seperti di bagian 2. **Kalau `verify.sh` di komputer kedua menolak atau tidak berakhir `mode real: 19/19 match`: jangan kerjakan bagian 7, jangan cutover, dan jangan tanda tangani apa pun. Berhenti dan kirim keluaran kedua komputer.** Satu pengecualian: kalau selama itu ada kunci yang hilang atau dicuri, langkah di "Sebelum batas akun admin dinaikkan" (bagian 8) tetap dikerjakan. Selama itu, dua risiko di bawah tetap terbuka.

Yang dibuktikan pemeriksaan ini: kode, pengaturan, dan daftar kunci di jaringan cocok dengan tag rilis dan dengan `config.env`, menurut skrip dan build komputer kedua sendiri, tanpa memakai file kit di komputer ini. Yang tidak dibuktikan: bahwa yang dibaca kedua komputer adalah keadaan jaringan dan tag yang sebenarnya. Keduanya membaca jaringan dari Horizon dan RPC yang sama, karena alamatnya tertanam di skrip, dan mengambil tag dari GitHub yang sama. Kalau salah satu sumber itu memberi jawaban yang salah, kedua komputer bisa sama-sama mencetak `19/19`. Pemeriksaan ini juga tidak lebih baik dari komputer kedua itu sendiri, dan dari pencocokan alamat yang Anda lakukan di atas.

Sampai kunci B terpasang dengan batas 2 / 2 / 2, ada dua risiko yang tidak bisa ditutup:

- **Perangkat admin saja sudah cukup untuk memindahkan peran admin.** Kalau perangkat itu dicuri, pencurinya bisa lebih cepat dari Anda dan kontrak harus dideploy ulang.
- **Kalau kunci A dicuri, tidak ada yang bisa mencabutnya.** Perangkat admin hanya bisa berlomba memindahkan peran admin. Kalau kalah, kontrak harus dideploy ulang.

Selama belum ada uang pengguna di kontrak baru, deploy ulang adalah kerugian terbesarnya. Karena itu bagian 7 dikerjakan sebelum cutover.

## 7. Dua transaksi terakhir, sebelum cutover [CLI]

Kerjakan langsung setelah bagian 6 berakhir `mode real: 19/19 match`, dan (untuk deploy sungguhan) hanya kalau percobaan dengan akun Varial di bagian 9 sudah lulus.

| # | Langkah `prepare.sh` | Akun penanda tangan | Yang harus terlihat di Operations | Bukti |
|---|---|---|---|---|
| 8 | `prove-key <B>` | kunci offline B | Set Options pada akun B sendiri: master 1, tidak ada yang lain | [CLI] |
| 9 | `final-admin-signers` | kunci offline A | Set Options pada akun admin: signer = kunci B bobot 2, batas low 2 dan medium 2 | [CLI] |

Transaksi 8 tidak mengubah apa pun. Gunanya membuktikan bahwa kunci B benar-benar bisa menandatangani **sebelum** B dipasang. `prepare.sh` menyimpan hash-nya dan menolak langkah 9 sampai Horizon menunjukkan hash itu berhasil dari akun B. Akun B juga harus tetap kosong dari kunci lain. Jadi kirim file yang terakhir disiapkan, jangan ubah akun B sesudahnya, dan jalankan langkah 8 dan 9 di komputer yang sama. Kalau langkah 9 menolak dengan `Horizon does not show a successful prove-key transaction` padahal transaksi 8 berhasil, hash yang terkirim bukan hash yang terakhir disiapkan: ulangi langkah 8. Kalau langkah 9 menolak dengan `was already a signer of the admin account`, jangan siapkan kunci B yang lain: kerjakan butir "Kunci yang sudah dicabut tidak pernah dipasang lagi" di "Setelah kunci offline diganti" (bagian 8). Kalau B tidak bisa menandatangani, tidak ada yang terpasang. Siapkan kunci B yang lain, isi `ADMIN_BACKUP_2` dengan alamatnya, lalu ulangi langkah 8. Sesudah langkah 9 berhasil dengan kunci itu, kirim `out/config.env` yang baru ke pendiri, tanpa menunggu balasan, dan bawa perubahan itu ke komputer yang lain, kalau masih ada, seperti di "Setelah kunci offline diganti" di bagian 8.

Langkah 9 selalu mencetak `WARNING: never sign this after a theft`. Di bagian ini peringatan itu wajar: lanjutkan. Sesudah transaksi 9 di deploy ini berhasil, atau sesudah Anda menandatangani `repair-admin` di deploy ini, langkah 9 **tidak pernah** dijalankan lagi.

Lalu periksa:

```
./verify.sh out/config.env final
```

Kalau perangkat admin sudah dicabut, pakai `no-device` sebagai pengganti `final`. Harus berakhir `mode real: 19/19 match`. Batas akun admin sekarang 2 / 2 / 2. Perangkat admin sendirian tidak bisa melakukan apa pun lagi, dan A atau B sendirian bisa melakukan semuanya.

**Mulai sekarang setiap tindakan admin perlu kunci offline:** pause, mengganti resolver, memutuskan dispute menggantikan resolver, dan slash. Kapan admin boleh memutuskan tertulis di "Kapan admin boleh memutuskan" di bagian 8. Resolver yang diam 24 jam saja belum cukup. Simpan sekurangnya satu kunci offline di tempat yang bisa Anda jangkau dalam satu hari.

Kalau kunci B belum ada, **tunggu, dan tunda cutover**. `prepare.sh` juga menolak bagian ini. Menaikkan batas dengan satu kunci offline saja berarti kehilangan kunci itu akan mengunci peran admin selamanya.

**Setelah itu baru cutover, dengan acuan.** Acuan adalah enam baris `out/config.env` yang disimpan pengelola server, seperti di langkah 5 bagian 7, sebagai pembanding cutover deploy ini: `ADMIN`, `ADMIN_BACKUP`, `ADMIN_BACKUP_2`, `RESOLVER`, `ESCROW_SALT` dan `STAKING_SALT`. Acuan tidak berisi rahasia: isinya hanya alamat publik dan dua salt. Kerjakan berurutan:

1. **Anda:** jalankan lagi sekarang `./verify.sh out/config.env final`, atau `no-device` kalau perangkat admin sudah dicabut. Hasilnya harus berakhir `mode real: 19/19 match`. Kalau tidak berakhir begitu, berhenti dan kirim keluarannya ke pendiri, tidak pernah ke pengelola server.
2. **Anda:** jalankan `cat out/config.env`. Cocokkan, karakter demi karakter, `ADMIN` dengan dompet `admin`, `ADMIN_BACKUP` dengan perangkat A, `ADMIN_BACKUP_2` dengan perangkat B, dan `RESOLVER` dengan dompet resolver, dibaca dari layar perangkat itu. Kalau ada yang tidak cocok, jangan berikan acuan. Berhenti dan kirim keluaran `cat` ke pendiri, tidak pernah ke pengelola server. Kalau perangkat admin sudah dicabut karena hilang atau dicuri, `ADMIN` tidak bisa dibaca dari perangkatnya. Acuan tetap diberikan saat bertemu langsung, dan hanya sumber `ADMIN` yang berubah. `ADMIN` lalu dibaca dari `cat out/config.env` di komputer tempat Anda menulis `config.env` di bagian 3, sama seperti kedua salt.
3. **Anda: lembar acuan.** Kalau deploy ini deploy ulang yang keputusannya menunggu pertemuan (butir deploy ulang di nomor 2 di awal bagian 8), langkah ini dikerjakan di pertemuan itu sesudah keputusan, tidak sebelumnya. Di bagian 9, jangan musnahkan lembar deploy sungguhan. Tulis tangan di kertas `ADMIN`, `ESCROW_SALT`, `STAKING_SALT` dan `ATTESTOR` dari hasil `cat` itu, atau cetak. Buat dua lembar, lalu baca ulang keduanya dengan layar terminal, karakter demi karakter. Musnahkan lembar acuan dari deploy sebelumnya, kalau ada. Simpan satu lembar bersama perangkat A dan satu bersama perangkat B, offline. Jangan difoto, diketik di pesan, atau disimpan di cloud. Tulis di atasnya "deploy sungguhan" dan tanggalnya, atau "PERCOBAAN" dan tanggalnya di bagian 9. Keempat baris itu tidak pernah berubah selama deploy ini: attestor kontrak tidak bisa diganti, dan id kedua kontrak tetap. `ADMIN_BACKUP`, `ADMIN_BACKUP_2` dan `RESOLVER` tidak ditulis di lembar itu, karena bisa diganti di bagian 8 dan selalu dibaca dari perangkatnya.
4. **Anda:** acuan selalu diberikan saat bertemu langsung, juga di percobaan, dengan butir (a) sampai (f) di bawah. Acuan tidak pernah dikirim lewat pesan kepada pengelola server. `config.env` dan keluaran yang Anda kirim ke pendiri, misalnya di bagian 6 dan bagian 8, bukan acuan.

   Anda mengerjakan butir (a) dan (b) sebelum pertemuan. Butir (c) sampai (e) dikerjakan di pertemuan, dalam urutan itu. Butir (f) dikerjakan pengelola server sendiri sesudah butir (e), sebelum ia memindahkan server di langkah 5 bagian 7. Utusan pengelola server adalah orang yang pernah Anda temui bersama pengelola server, atau yang ia sebut kepada Anda saat bertemu langsung. Orang yang hanya disebut lewat pesan bukan utusannya. Setiap acuan bergantung pada pendiri, juga acuan percobaan. Belum ada uang pengguna di kontrak baru, jadi menunggu pertemuan tidak merugikan apa pun. Di langkah ini, "upaya cutover ini berhenti" berarti hanya upaya ini yang berakhir. Cutover lalu menunggu pertemuan baru dengan acuan baru, mulai dari butir (a), sesudah langkah Anda berikutnya untuk penghentian itu. Deploy ini hanya berakhir, dengan deploy ulang dari bagian 1, kalau kedua komputer di bawah butir (f) tidak ada lagi, atau kalau bagian 8 menyuruh deploy ulang.

   - **(a)** Sebelum mengatur pertemuan, minta pendiri bertemu langsung dengan pengelola server. Permintaan Anda kepada pendiri tidak membawa nilai apa pun. Di pertemuan itu, sebelum pertemuan acuan, pendiri memberikan nama dan id tag kepada pengelola server sendiri. Nama dan id itu tidak pernah diberikan kepada utusan, lewat Anda, atau lewat pesan. Pendiri mengambil nama dan id itu dari catatan di kertas yang ia tulis dari terminal saat membuat tag itu. Catatan itu tidak pernah diambil dari GitHub, cloud, atau pesan.
   - **(b)** Minta bertemu langsung lewat kontak pengelola server (bagian 1, langkah 4), tanpa nilai apa pun.
   - **(c)** Saat bertemu, pengelola server atau utusannya membaca alamat dari layar setiap perangkat Anda, dan kedua salt dari `cat out/config.env` di komputer tempat Anda menulis `config.env` di bagian 3. Kalau perangkat admin sudah dicabut, `ADMIN` juga dibaca dari `cat` itu. Di pertemuan itu Anda menyebut apakah acuan ini percobaan atau deploy sungguhan. Pengelola server atau utusannya membaca alamat dompet konsol admin Anda dari layar perangkat yang memegangnya. Kalau alamat itu berbeda dari entri `ADMIN_ADDRESSES` yang ada, atau belum ada entrinya, cutover tidak berhenti. Hanya entri `ADMIN_ADDRESSES` yang menunggu, dan pengelola server menyelesaikannya saat bertemu langsung. Utusan memberikan semua yang ia baca dan catat kepada pengelola server hanya saat bertemu langsung, tidak pernah lewat pesan.
   - **(d)** Di komputer itu juga, jalankan `./verify.sh out/config.env final`, atau `no-device`. Perintah itu memerlukan jaringan. Hasilnya harus berakhir `mode real: 19/19 match`. Kalau tidak, upaya cutover ini berhenti, dan Anda mengerjakan bagian 8 sesuai hasil itu.
   - **(e)** Sesudah itu baru nama dan id tag dibaca dari baris `tag: <nama tag> <id>` di layarnya. Yang membaca layar mencatat baris itu. Nama dan id tag tidak diketik dari aplikasi pesan. Itu tidak membuat tag ini lepas dari pesan, karena tag di komputer itu berasal dari pesan rilis yang Anda ikuti di bagian 2 atau 3. Nama tag itu harus sama dengan `RELEASE_TAG` di keluaran `cat` tadi. Kalau berbeda, upaya cutover ini berhenti. Kerjakan "Kalau ada tag rilis baru" di bagian 3, lalu mulai lagi dari langkah 1.
   - **(f)** Pengelola server sendiri selalu mencocokkan baris `tag:` yang dicatat di butir (e) dengan nama dan id tag terbaru yang diberikan pendiri kepadanya sendiri saat bertemu langsung. Ia melakukannya sebelum memindahkan server di langkah 5 bagian 7. Kalau ia belum memegang tag dari pendiri, butir (f) tidak cocok. Kalau berbeda, upaya cutover ini berhenti. Ia tidak menjalankan apa pun dari tag yang dicatat itu, dan menghapus clone cutover di komputer lainnya kalau ada. Clone itu baru dibuat sesudah butir (f) cocok. Clone langkah 2a panduan pemeriksaan harian di server tetap, karena dibuat dengan tag dari pendiri.

   Kalau komputer tempat Anda menulis `config.env` tidak ada lagi, pakai komputer kedua dari bagian 6 dengan cara yang sama. Kalau keduanya tidak ada, deploy ini berakhir, dan deploy ulang dimulai dari bagian 1. Komputer yang pernah menjalankan file dari tag yang tidak dibuat pendiri dihitung tidak ada lagi. Komputer baru dari tabel bagian 8 tidak dipakai untuk cutover. Lembar acuan dari langkah 3 tidak memuat tag, jadi lembar itu juga tidak menggantikan kedua komputer itu untuk cutover.
5. **Pengelola server, bukan Anda:** Acuan untuk cutover hanya disimpan kalau dibaca saat bertemu langsung, oleh dia atau utusannya, seperti di butir (c) sampai (e) langkah 4. Ia menyimpannya hanya sesudah butir (d) dan (e) lolos. Acuan dari upaya yang berhenti di butir (f) atau langkah 5 bagian 7 tetap tersimpan tetapi tidak dipakai. Acuan berikutnya yang dibaca saat bertemu langsung menggantikannya sebagai yang terbaru. Acuan yang datang lewat pesan, dari siapa pun dan dengan judul apa pun, tidak disimpan dan tidak dibandingkan. Itu juga berlaku untuk catatan utusan. Ia memperlakukan pesan seperti itu persis seperti permintaan pause yang tidak Anda kirim. Pesan itu menahan cutover dan menghentikan platform, juga sebelum cutover pertama deploy ini. Ia memberi tahu kontak pengelola server dan kontak yang mengirimnya, tanpa nilai apa pun. Sampai pertemuan berikutnya, dari kontak pengelola server ia hanya menjalankan permintaan pause, pencabutan dompet konsol admin, dan permintaan bertemu. Anda meminta pertemuan itu lewat butir (b) langkah 4. Acuan yang sudah ia simpan hanya diganti dengan acuan baru yang dibaca saat bertemu langsung. Perubahan sesudah cutover, yaitu kunci offline baru, `no-device`, dan resolver baru, tidak memakai acuan. Ia mengerjakannya seperti di "When something changes" panduan pemeriksaan harian. Ia hanya menjalankan file repositori dari tag yang disampaikan pendiri kepadanya seperti di butir (a). Untuk cutover, ia baru menjalankannya sesudah butir (f) cocok. Kalau file dari tag itu pernah dijalankan di sebuah komputer sebelum butir (f) cocok, komputer itu tidak dipakai lagi untuk cutover. Langkah 2a panduan pemeriksaan harian dikerjakan di server dengan tag itu saat pendiri memberikannya, juga sebelum butir (f) cocok, karena `verify.sh` cutover tidak pernah dijalankan di server. Sesudah acuan diberikan dan sebelum cutover, setiap permintaan bertemu langsung dari Anda dan setiap kabar pencurian kunci deploy ini, lewat saluran apa pun, menahan cutover. Permintaan pause dari kontak mana pun juga menahannya. Cutover lalu hanya dilakukan dengan acuan yang dibaca di pertemuan itu seperti di langkah 4. Ia menyusun `config.env` dari enam baris acuan, `ATTESTOR` dari alamat publik (`G…`) kunci attestor miliknya sendiri, tidak pernah secret-nya, dan `RELEASE_TAG` dari nama tag dari pendiri (butir (a)). Ia mengetik file itu di komputer tempat ia menjalankan `verify.sh`, dari catatan pertemuan, dan tidak pernah menyalinnya dari server. Ia mengetiknya hanya sesudah blok "The cutover computer" di "The cutover" panduan pemeriksaan harian mencetak `CHECKOUT-OK` lalu `HASHES-OK`, dengan nama dan id dari pendiri. Blok itu tidak menjalankan `build.sh`, dan menulis `out/WASM.sha256` dari pesan tag itu. Baris `ATTESTOR` dari keluaran `cat` di acuan tidak dipakai. Ia memindahkan server hanya kalau butir (f) cocok. Nama dan id tag yang datang lewat pesan ia buang tanpa dibandingkan, dan ia menyebutnya kepada pendiri di pertemuan berikutnya. `config.env` lain yang ia terima dari siapa pun juga tidak dipakai, dan kalau enam barisnya berbeda dari acuan, ia memperlakukannya seperti acuan yang datang lewat pesan. Tepat sebelum server dipindahkan, ia menjalankan `verify.sh … final` dengan file yang ia susun dari acuan, atau `no-device` kalau `final` berbeda hanya karena perangkat admin berbobot 0. Ia memindahkan server ke kedua id di baris `ok` di awal hasilnya hanya kalau hasilnya berakhir `mode real: 19/19 match`. Kalau blok "The cutover computer" tidak mencetak `CHECKOUT-OK` atau `HASHES-OK`, atau hasilnya tidak berakhir begitu, ia mengulang blok itu sekali dari baris pertamanya. Kalau tetap gagal, ia tidak memindahkan server, dan upaya cutover ini berhenti.
6. **Pengelola server:** ia memberi tahu Anda lewat kontak pengelola server (bagian 1, langkah 4) setiap kali sebuah upaya sampai ke butir (f), dan setiap kali cutover ditahan. Pemberitahuan itu tepat satu kalimat dari daftar di bawah, tanpa nilai apa pun, dan tidak ada hal lain yang ia kirim tentang cutover. Kalau Anda bertanya, jawabannya juga satu kalimat dari daftar itu. Untuk butir (d), butir (e), dan kalau kedua komputer tidak ada lagi, tidak ada pemberitahuan, karena Anda melihatnya di pertemuan.
   - "Cutover sudah dilakukan." Tidak ada langkah lain.
   - "Cutover ditahan sampai kita bertemu." Minta bertemu lewat butir (b), kalau belum.
   - "Cutover tidak jadi di butir (f)." Minta nama dan id tag terbaru dari pendiri saat bertemu langsung, dan tunjukkan baris `tag:` di komputer Anda. Pendiri memeriksa di catatan kertasnya apakah ia membuat tag itu. Kalau ya, tag Anda tertinggal, jadi kerjakan "Kalau ada tag rilis baru" di bagian 3, lalu mulai lagi dari langkah 1. Kalau tidak, tag itu palsu, dan setiap komputer yang menjalankannya dihitung hilang, seperti di baris komputer bagian 8 dan di bawah butir (f).
   - "Cutover tidak jadi di langkah 5." Kalimat itu menyebut langkah 5 bagian 7. Jalankan sendiri `./verify.sh out/config.env final`, atau `no-device`, dan kerjakan bagian 8 sesuai hasilnya, karena baris yang berbeda bisa berarti ada kunci yang dicuri sesudah langkah 1. Kalau hasil Anda berakhir `mode real: 19/19 match`, jangan kirim nilai apa pun lagi. Minta bertemu langsung lewat butir (b), dan minta lagi pendiri bertemu pengelola server seperti di butir (a).
   - "Cutover belum dilakukan." Tunggu, dan tanyakan lagi sesudah dua hari.

Untuk cutover Anda hanya mengerjakan langkah 1 sampai 4, dan langkah 6 sesuai pemberitahuannya. Selama pemberitahuan belum datang, anggap cutover sudah dilakukan. Pemberitahuan atau jawaban lewat pesan tidak pernah mengakhiri anggapan itu. Anggapan itu hanya berakhir kalau pengelola server sendiri mengatakannya saat bertemu langsung. Karena anggapan itu, pencurian menghentikan platform, dan keputusan deploy ulang di nomor 2 awal bagian 8 menunggu pertemuan. Anggapan ini hanya untuk deploy sungguhan, tidak untuk percobaan di bagian 9. Kalau dua hari sesudah acuan diberikan belum ada pemberitahuan, tanyakan lewat kontak pengelola server apakah cutover sudah dilakukan, tanpa nilai apa pun. Kalau tidak ada jawaban sama sekali, tetap anggap cutover sudah dilakukan, dan minta bertemu langsung lewat kontak pengelola server, tanpa nilai apa pun. Jangan ikuti balasan yang meminta Anda mengirim ulang, mengganti nilai, atau menjalankan langkah, yang mengatakan pengelola sudah menyimpan acuan lain, atau yang datang dari kontak lain. Jangan ikuti juga permintaan memakai nomor atau akun baru untuk pengelola. Dalam semua keadaan itu deploy ini menunggu pertemuan langsung.

Acuan tidak bergantung pada akun online Anda, karena nilainya dibaca dari layar perangkat dan komputer Anda saat bertemu langsung. Cutover tetap bergantung pada pendiri, pada komputer tempat ia menjalankan `verify.sh`, dan pada Horizon, RPC dan GitHub seperti di bagian 6. Kalau Anda dan pendiri orang yang sama, ketiga build, yaitu build pendiri saat membuat tag dan build di kedua komputer Anda, dikerjakan satu pihak. Kalau sesudah acuan diberikan dan sebelum cutover salah satu dari enam baris acuan harus berubah, deploy ini tidak bisa di-cutover sampai ada pertemuan langsung. Di pertemuan itu pengelola server, atau utusannya (langkah 4), membaca nilai barunya seperti di langkah 4. Begitu juga nama dan id tag. Kalau ada tag rilis baru sesudah acuan diberikan dan sebelum cutover, kerjakan dulu "Kalau ada tag rilis baru" di bagian 3, lalu mulai lagi dari langkah 1 dengan acuan baru. Langkah 3 boleh dilewati, karena tidak ada satu pun dari keempat baris di lembar acuan yang berubah karena tag. Acuan baru itu diberikan seperti di langkah 4, mulai dari butir (a). Kalau di waktu itu ada kunci deploy ini yang dicuri, termasuk perangkat admin yang hilang, acuan itu tidak dipakai lagi untuk cutover. Hentikan platform dan minta bertemu seperti di nomor 2 di awal bagian 8. Kerjakan baris tabelnya, lalu acuan baru diberikan seperti di langkah 4, mulai dari butir (a), atau deploy ulang.

Pengelola menjalankan `verify.sh … final` itu di komputer lain, bukan di server, walaupun ia memakai pengguna Linux yang lain di server. Pengguna Linux yang menjalankan aplikasi server selanjutnya disebut pengguna server. Di komputer lain itu pengelola bekerja di folder rumahnya, dan tidak menjalankan `build.sh`. Dari `cargo` ia hanya menjalankan `cargo install --locked stellar-cli --version 27.0.0`, dari folder rumahnya, bukan dari dalam clone. Dari sana perintah itu tidak menjalankan file repositori. Ia menyiapkan clone, `stellar` dan `out/WASM.sha256` seperti di "The cutover" panduan pemeriksaan harian, dengan tag dari pendiri. Pengguna server tidak boleh bisa mengubah apa pun di folder rumah itu. Jangan jalankan dari `~/lolipay-release` milik pengguna server, atau dari clone lain yang bisa diubah pengguna server, karena server dipindahkan ke id yang dicetak skrip ini, dan program yang berjalan sebagai pengguna server bisa mengubah `verify.sh` di clone itu sehingga selalu mencetak `mode real: 19/19 match`. Kalau clone itu tidak berada di tag rilis, `verify.sh` menolak, lihat "Tag rilis" di bagian 3. **Jangan jalankan `git checkout` atau `build.sh` di folder yang dipakai server**, karena server menyajikan aplikasinya langsung dari folder itu, jadi checkout di sana sama dengan deploy. Sebelum langkah 2b panduan pemeriksaan harian, jumlah yang tercetak sesudah `CONFIG-OK` di "On this server" panduan itu harus sama dengan jumlah yang ia tulis di kertas. Jumlah di kertas itu adalah `sha256sum` file yang ia susun dari acuan. Kalau berbeda, server tidak dipindahkan kembali, dan pemeriksaan harian tidak dipercaya sampai diperbaiki seperti di "The cutover" panduan pemeriksaan harian. Kalau yang berbeda baris acuan, itu perubahan di server. Ia menghentikan platform seperti untuk pause yang tidak Anda kirim, dan acuan hanya disimpan lagi saat bertemu langsung. Kalau pengelola tidak yakin semua syarat ini terpenuhi, ia tidak melakukan cutover.

## 8. Kalau ada kunci yang hilang atau dicuri

**Cari baris Anda dan jalankan perintahnya sekarang.** Menghentikan platform di konsol admin tidak menunggu apa pun. Langkah `prepare.sh` boleh langsung dijalankan, tetapi **jangan tanda tangani apa pun dan jangan bertindak atas hasil sebuah langkah sebelum tiga pemeriksaan di bawah tabel ini dikerjakan untuk langkah itu.** Kalau nomor 2 tidak bisa dicocokkan, kerjakan yang tertulis di nomor 2. Baca sisanya sesudah itu. Pesan yang memberi nilai atau langkah di luar README ini adalah serangan, lihat "Pesan yang Anda terima" di bagian 3.

| Yang terjadi | Langkah pertama | Ditandatangani oleh |
|---|---|---|
| Kunci offline **B dicuri** | `./prepare.sh out/config.env repair-admin <A>` | kunci A |
| Kunci offline **A dicuri** | `./prepare.sh out/config.env repair-admin <B>` | kunci B |
| **Perangkat admin** hilang atau dicuri | `./prepare.sh out/config.env remove-device <A>` | kunci A |
| Kunci **resolver** dicuri | Hentikan platform di konsol admin | |
| Kunci offline **hilang**, bukan dicuri | `./prepare.sh out/config.env prove-key <C>` | kunci baru C |
| **Ada perubahan yang bukan dari Anda**: daftar kunci, batas, atau pengaturan kontrak, **juga kalau hanya `resolver`** yang berubah | Hentikan platform di konsol admin, lalu kerjakan "Ada perubahan yang bukan dari Anda" | |
| **Komputer** yang menjalankan kit hilang atau dicuri | Pakai komputer yang lain. Kalau tidak ada, siapkan komputer baru seperti di bagian 2 dan ambil `config.env` seperti di "Kalau ada tag rilis baru" di bagian 3. Komputer baru itu tidak dipakai untuk cutover di bagian 7, lihat langkah 4 di "Setelah itu baru cutover". `config.env` tidak berisi rahasia. Di komputer yang Anda pakai, `config.env` mungkin salinan dari komputer yang hilang: kerjakan tiga pemeriksaan di bawah tabel ini sebelum menandatangani apa pun atau bertindak atas hasil sebuah langkah, termasuk nomor 2. Menghentikan platform di konsol admin tidak menunggu pemeriksaan ini. Kerjakan baris lain di tabel ini untuk setiap dompet yang tersimpan di komputer itu, misalnya perangkat admin atau resolver. Kalau dompet konsol admin ada di sana, minta pengelola server menghentikan platform dan mencabut alamatnya dari `ADMIN_ADDRESSES`, tanpa menunggu balasan, dan lanjutkan baris lain. Kalau aplikasi pesan Anda ada di perangkat yang hilang, kirim permintaan itu dari saluran lain, seperti di "Cara menghentikan platform di konsol admin" di bawah. Dari perangkat lain, buka juga daftar login dan perangkat di aplikasi pesan dan email Anda, dan akhiri setiap sesi yang ada di komputer itu. Kalau tidak ada dompet di sana, tidak ada transaksi yang perlu ditandatangani | |

`<A>` dan `<B>` adalah alamat kunci offline A dan B, dibaca langsung dari perangkatnya. Alamat itu juga harus tertulis di baris `ADMIN_BACKUP` atau `ADMIN_BACKUP_2` di `out/config.env`, lihat nomor 2 di bawah. `<C>` adalah alamat kunci offline **baru**: dompet baru dengan frasa pemulihan sendiri, yang akunnya sudah berisi saldo. Jalankan dari folder `ops/deploy-varial`. Kerjakan tiga pemeriksaan di bawah, lalu tanda tangani dan kirim seperti di bagian 4. **Tidak yakin hilang atau dicuri? Anggap dicuri.** Tabel ini berlaku sesudah Anda menandatangani transaksi 9 (`final-admin-signers`) atau `repair-admin` di deploy ini, baik sebelum maupun sesudah acuan diberikan. Sebelum Anda menandatangani salah satunya, untuk kunci offline, perangkat admin, dan perubahan yang bukan dari Anda, pakai "Sebelum batas akun admin dinaikkan" di bawah. Baris resolver dan baris komputer berlaku kapan saja. Sebelum Anda menandatangani salah satunya, di langkah baris resolver dan di syarat 1 untuk `set-resolver` di nomor 2 di bawah, pakai `deploy` sebagai pengganti `final` atau `no-device`.

**Setiap `verify.sh` Anda di bagian ini juga harus dijalankan dari clone `~/lolipay-release` (bagian 2) yang berada di tag rilis**, dengan `out/WASM.sha256` hasil `build.sh` di tag itu, seperti di bagian 3. Jangan pernah menjalankan `git checkout` atau `build.sh` di folder yang dipakai server. Ini berlaku juga untuk komputer kedua di bagian 6. Langkah `prepare.sh` di tabel ini juga membaca tag rilis: HEAD harus berada di tag yang namanya sama dengan `RELEASE_TAG` di `config.env`, dan file di `ops/deploy-varial` harus sama dengan commit, lihat tabel di bagian 3. Mereka tidak membaca `out/WASM.sha256`. Sebelum menandatangani apa pun di bagian ini, atau bertindak atas hasil sebuah langkah, periksa tiga hal di komputer yang Anda pakai, komputer mana pun itu, karena komputer yang tidak menjalankan alur terakhir bisa tertinggal. Kalau salah satunya tidak bisa dicocokkan, nomor itu menyebut apa yang dikerjakan:

1. `RELEASE_TAG` di `config.env`-nya sama dengan nama tag di pesan pendiri yang terbaru. Kalau tidak, kerjakan dulu "Kalau ada tag rilis baru" di bagian 3 di komputer ini. Langkah itu hanya membutuhkan komputer ini dan pesan pendiri.
2. Jalankan `cat out/config.env`. Yang diperiksa bergantung pada apa yang dibaca langkahnya dari file ini.
   - **Untuk setiap langkah `prepare.sh` dan `verify.sh`:** `ADMIN`, `ESCROW_SALT`, `STAKING_SALT` dan `ATTESTOR` harus sama, karakter demi karakter, dengan lembar acuan deploy ini (bagian 7). Pakai lembar yang disimpan bersama kunci yang tidak dicuri. Kalau yang dicuri bukan kunci A atau B, lembar mana pun boleh. Di bagian ini, "lembar acuan" selalu berarti lembar itu. Lembar itu hanya dipakai kalau bertuliskan "deploy sungguhan" dengan tanggal yang sama dengan atau sesudah hari Anda menerima alamat attestor deploy ini (bagian 1, langkah 4). Lembar "PERCOBAAN" atau lembar dari deploy sebelumnya ditolak. Di percobaan bagian 9, yang dipakai hanya lembar "PERCOBAAN" dari percobaan itu, dengan tanggal yang sama dengan atau sesudah hari Anda menerima alamat attestor percobaan itu, dan lembar "deploy sungguhan" ditolak. `ADMIN` dari lembar itu juga harus cocok dengan dompet `admin` kalau dompet itu masih Anda pegang. Tidak perlu menunggu balasan siapa pun. Setiap langkah memakai `ADMIN`, dan id kedua kontrak dihitung dari `ADMIN` dan salt, jadi `ADMIN` atau salt yang salah bisa membuat langkah dan `verify.sh` bekerja pada akun dan kontrak lain tanpa menolak. Dalam keadaan itu `verify.sh` bisa mencetak `19/19`, dan `prepare.sh` bisa menolak dengan `the admin role is lost` atau `names another admin`. Salinan `config.env` dan pesan bukan sumber untuk keempat baris ini. Kalau baris di `config.env` berbeda dari lembar, ganti dengan isi lembar, lalu jalankan langkahnya lagi.
     - **Kalau belum ada lembar acuan,** karena deploy ini belum sampai langkah 3 di "Setelah itu baru cutover" (bagian 7), kerjakan langkahnya di komputer tempat Anda menulis `config.env` di bagian 3, dengan file itu, atau di komputer kedua dengan salinan yang dicocokkan di bagian 6. Cocokkan `ADMIN` dengan dompet `admin` dari bagian 1 kalau dompet itu masih Anda pegang. Kalau perangkat admin yang dicuri, file itu saja sudah cukup. Kalau tidak ada lagi komputer yang menyimpan file itu, tidak ada langkah `prepare.sh` yang bisa dijalankan: deploy ulang. Belum ada uang pengguna di kontrak baru sebelum cutover.
     - **Kalau lembar yang disimpan bersama kunci yang tidak dicuri tidak ada lagi,** jangan pakai lembar yang disimpan bersama kunci yang dicuri. Cocokkan `ADMIN` dengan dompet `admin` dari bagian 1, kalau masih Anda pegang. Kedua salt dan `ATTESTOR` boleh diambil dari salinan `config.env` mana pun dan dicoba. Salt yang salah biasanya membuat langkah `prepare.sh` menolak dengan `cannot read the settings of …`, dan `verify.sh` dengan `cannot read the code of …`. `ATTESTOR` yang salah membuat `restore-settings` menolak dengan `the network would reject …`, `set-resolver` menolak dengan `the escrow contract says another fiat_attestor`, `verify.sh` berhenti dengan `cannot read account ATTESTOR`, atau langkah menolak dengan `two roles share one key` kalau sama dengan baris lain. Di keadaan ini, untuk `says another fiat_attestor`: kontrak tidak diubah, karena attestor kontrak tidak bisa diganti; baris di salinan ini yang salah. Kalau `ADMIN` sudah cocok dengan dompet `admin`, dan `verify.sh` mencetak kedua baris `ok … runs the tagged build …` dan baris `staking.escrow_contract` yang `ok`, ambil `ATTESTOR` dari alamat sesudah `got` di baris `FAIL escrow.fiat_attestor`, lalu jalankan langkahnya lagi. Kalau `verify.sh` berhenti dengan `cannot read account ATTESTOR`, baris `FAIL escrow.fiat_attestor` tidak tercetak: coba salinan lain. Kalau tidak ada salinan yang berhasil, langkah kontrak menunggu pertemuan langsung dengan pengelola server, yang membacakan kedua salt dari acuannya dan alamat attestornya sendiri. Sesudah kunci A atau B dicuri, hasil `set-resolver`, `restore-settings` dan `admin-call` tanpa lembar ini belum pasti, juga kalau `ATTESTOR` diambil dari baris `FAIL`, karena pencuri bisa men-deploy kontrak lain dari `ADMIN` dengan salt yang ia tulis di salinan yang ia ubah. Tetap tanda tangani kalau butir di bawah mengizinkannya, anggap hasilnya belum pasti, dan ceritakan saat bertemu langsung dengan pengelola server.
     - **Kalau lembar dan dompet `admin` sama-sama tidak ada,** tetap tanda tangani `repair-admin` atau `remove-device` setiap kali README ini menyuruhnya, misalnya baris Anda di tabel, langkah 5 "Ada perubahan yang bukan dari Anda", "Sebelum batas akun admin dinaikkan", atau penolakan yang menyebut `repair-admin`. Sebelumnya nomor 1, nomor 3, dan baris `ADMIN_BACKUP` atau `ADMIN_BACKUP_2` untuk kunci yang menandatangani harus cocok, dan pemeriksaan biasa di terminal dan di Varial tetap dikerjakan, misalnya baris `keeps:` dan `removes:`. Keduanya hanya mengubah daftar kunci akun yang disebut `ADMIN`, jadi `ADMIN` yang salah hanya menghasilkan transaksi yang tidak berguna. Anggap hasilnya belum pasti. Penolakannya bukan putusan: jangan deploy ulang karenanya. Jangan tanda tangani langkah lain yang disiapkan dengan `config.env` ini, kecuali `admin-call` seperti butir berikut, dan anggap hasilnya juga belum pasti. Untuk langkah lain, berhenti dan kirim keluarannya.
     - **`set-resolver`, `restore-settings` dan `admin-call`:** jangan menunggu pengelola server atau pendiri untuk mencocokkan `config.env`. Untuk `admin-call`, ini hanya berlaku untuk `set_paused`, `resolve` dan `slash` seperti tertulis di README ini. Langkah di bagiannya sendiri tetap dikerjakan, misalnya membaca `resolver_deadline`, bertanya kepada resolver, dan "Kapan admin boleh memutuskan". Ketiga syarat di bawah perlu, tetapi tidak cukup. Tanda tangani hanya kalau semuanya benar:
       1. `./verify.sh out/config.env final`, atau `no-device`, yang dijalankan tepat sebelumnya di komputer yang sama dengan file yang sama, mencetak `ok   lolipay_escrow … runs the tagged build …`, `ok   lolipay_staking … runs the tagged build …`, dan baris `staking.escrow_contract` yang `ok`.
       2. Id kontrak di Varial sama, karakter demi karakter, dengan id di baris `ok` itu untuk kontrak yang sama.
       3. Untuk `set-resolver` dan `restore-settings`: `resolver` di Varial sama dengan alamat yang tampil di dompet resolver itu sendiri (untuk `set-resolver`, dompet resolver baru), dan `admin` di Varial sama dengan `ADMIN` di lembar acuan, atau dengan dompet `admin` kalau masih Anda pegang. Kalau dompet resolver tidak ada lagi, kerjakan dulu langkah 1 dan 2 di "Kunci resolver hilang atau dicuri".

       Kalau salah satunya tidak bisa dicocokkan, jangan tanda tangani. Ketiganya tidak membuktikan bahwa id itu id kontrak yang sedang dijalankan server. Kalau salt salah, transaksinya bisa mengenai kontrak lain dengan kode rilis yang sama dan tanpa uang pengguna. Tidak ada uang yang hilang karena transaksi itu, tetapi resolver pencuri bisa tetap terpasang di kontrak yang berjalan.
     - **Sesudah acuan diberikan, setiap pencurian di bagian ini** menghentikan platform: hentikan di konsol admin kalau belum dihentikan, minta bertemu langsung lewat kontak pengelola server, tanpa nilai apa pun, dan jangan buka lagi sampai bertemu langsung dengan pengelola server sendiri, bukan utusannya. Sebelum cutover, permintaan itu juga menahan cutover. Di pertemuan itu ia menjalankan `verify.sh` dengan `config.env` pemeriksaan hariannya, yang ia susun dari acuannya, seperti di "The meetings" panduan pemeriksaan harian. Ia lalu menunjukkan bahwa kontrak yang berjalan sudah benar, dan bahwa baris tabel Anda untuk pencurian itu sudah terlihat di hasilnya. Kalau belum ada deploy dari README ini yang pernah di-cutover di server itu, tidak ada yang perlu dijalankan: kontrak yang berjalan tidak memakai kunci baru Anda. Sebelum platform dibuka lagi, dompet konsol admin yang ada di perangkat yang dicuri sudah harus dicabut dari `ADMIN_ADDRESSES`. Pertemuan itu juga satu-satunya tempat hasil yang di bagian ini disebut belum pasti bisa dipastikan. Kalau kunci admin dicuri sesudah cutover, kerjakan `restore-settings` segera sesudah `repair-admin`, seperti di "Mengembalikan pengaturan kontrak". Sampai itu, resolver yang ditunjuk pencuri bisa memindahkan USDC trade yang pembayarannya sudah ditandai terkirim, dan menghentikan platform di konsol admin hanya menghentikan order baru.
     - **Deploy ulang karena baris `escrow.` atau `staking.` dari `verify.sh`, atau karena penolakan yang menyuruh deploy ulang:** sebelum cutover boleh langsung diputuskan, karena belum ada uang pengguna. Sesudah cutover, atau kalau Anda tidak tahu apakah cutover sudah dilakukan, keputusannya menunggu pertemuan langsung dengan pengelola server sendiri, bukan utusannya. Di sana ia menjalankan `verify.sh` dengan `config.env` pemeriksaan hariannya, yang ia susun dari acuannya, seperti di "The meetings" panduan pemeriksaan harian, dan menunjukkan apakah kontrak yang berjalan memang hilang. Sampai itu, biarkan platform berhenti di konsol admin. Dalam kedua kasus, deploy baru dimulai dari bagian 1 dengan akun admin baru. Kalau keputusannya diambil sebelum cutover, Anda boleh langsung sampai langkah 3 di "Setelah itu baru cutover". Kalau keputusannya menunggu pertemuan, Anda boleh mengerjakan bagian 1 sampai langkah 2 di sana sebelum pertemuan, tetapi jangan langkah 3: lembar acuan deploy yang sedang berjalan baru dimusnahkan sesudah pertemuan menunjukkan bahwa kontraknya memang hilang. Di pertemuan itu urutannya: keputusan, lalu langkah 3, lalu acuan baru dibaca. Acuan barunya diberikan seperti langkah 4 di sana, mulai dari butir (a). Langkah lain di atas tidak menunggu pertemuan ini, juga kalau pengelola tidak bisa dihubungi.
   - **Sebelum menandatangani dengan kunci offline:** alamat kunci yang menandatangani harus tertulis di `ADMIN_BACKUP` atau `ADMIN_BACKUP_2`, dibaca langsung dari perangkatnya. Untuk `repair-admin`, `remove-device`, `admin-call` (termasuk pause) dan `set-resolver`, itu dan pemeriksaan di atas sudah cukup, karena baris `ADMIN_BACKUP`, `ADMIN_BACKUP_2` atau `RESOLVER` lain yang tertinggal tidak bisa membuat langkah itu menyuruh `repair-admin`: jangan menunggu pemegang kunci lain. Untuk `resolver-signers`, `RESOLVER` harus resolver baru yang sedang Anda tunjuk, dibaca dari dompetnya, seperti langkah 1 di "Kunci resolver hilang atau dicuri".
   - **Sebelum langkah atau keputusan yang memakai `config.env` sebagai daftar kunci Anda**, misalnya `signed-by`, `prove-key`, `add-offline-key`, `remove-offline-key`, `restore-settings`, dan membaca baris `FAIL` dari `verify.sh` untuk memilih langkah berikutnya, periksa juga baris lainnya. Langkah-langkah itu menganggap kunci berbobot 2 di akun admin yang tidak tertulis di `ADMIN_BACKUP` atau `ADMIN_BACKUP_2` sebagai kunci pencuri dan menyuruh `repair-admin`, dan `repair-admin` mencabut semua kunci offline selain yang menandatanganinya. Jadi setiap kunci offline yang terpasang dan masih Anda atau pemegangnya pegang harus tertulis di salah satu baris itu, dibaca dari perangkatnya. `RESOLVER` harus resolver yang terakhir Anda tunjuk, atau resolver baru yang sedang Anda tunjuk, karena `restore-settings` menulisnya kembali ke kontrak.
   - Baris untuk kunci yang baru dicuri atau hilang tidak perlu dicocokkan. Kalau sebuah baris masih berisi kunci atau resolver yang sudah Anda ganti sendiri, ubah baris itu, lalu jalankan langkahnya lagi, karena file yang sudah disiapkan dibuat dengan baris lama. Kalau ada nilai lain yang tidak bisa Anda jelaskan, jangan tanda tangani apa pun selain `repair-admin`, `remove-device` dan `admin-call` seperti di atas: berhenti dan kirim keluarannya.
   - Di bagian ini, kunci baru C ditulis ke `config.env` hanya sesudah `add-offline-key` berhasil. Sebelum itu `prove-key` menolak, dengan `already has another role` atau dengan `the admin account lists` yang menyebut kunci lama. Di bagian 7 berbeda: B ditulis di `ADMIN_BACKUP_2` sebelum `prove-key <B>`, seperti di sana.
3. Baris `tag:` yang dicetak langkah pertama Anda di komputer ini, `prepare.sh` atau `verify.sh`: nama tag sama dengan `RELEASE_TAG`, dan id-nya sama dengan id tag di pesan pendiri yang terbaru dan dengan kolom pertama `git ls-remote` yang dijalankan dengan `cd ~`, seperti di bagian 2. Kalau berbeda, jangan tanda tangani apa pun: berhenti dan kirim keluarannya.

**Cara menghentikan platform di konsol admin:** masuk dengan **dompet yang biasa Anda pakai untuk konsol admin**. Alamatnya terdaftar di server (`ADMIN_ADDRESSES`). Itu bukan salah satu dompet baru dari bagian 1: akun `admin`, A, B, dan `resolver` tidak bisa dipakai untuk ini. Pastikan sekarang bahwa Anda masih bisa masuk, jangan menunggu sampai ada pencurian. Lalu buka halaman **Config**, nyalakan tombol **Paused**, lalu klik **Save changes**. Ini menghentikan order baru di server. Ini bukan pause kontrak di bagian paling bawah. Sesudah acuan diberikan, setiap pencurian di bagian ini menghentikan platform, dan **Paused** tidak dimatikan lagi sampai bertemu langsung dengan pengelola server sendiri, bukan utusannya, lihat nomor 2 di atas. Di pertemuan itu, dan juga kalau platform dihentikan atas permintaan yang tidak Anda kirim, pengelola server menunjukkan alamat di baris `admin signers and thresholds` dan `resolver signers and thresholds` dari hasil `verify.sh`-nya. Cocokkan setiap alamat itu, karakter demi karakter, dengan alamat yang dibaca dari layar perangkat yang memegangnya, atau dari kertas yang Anda tulis sendiri dari layar itu sesudah platform dihentikan, atau yang ditulis pemegang kunci itu dari layar itu sesudah platform dihentikan dan Anda lihat langsung bersamanya. `ADMIN` tidak dicocokkan kalau perangkat admin sudah dicabut. Pesan, `config.env`, catatan di cloud, dan perangkat yang dicuri bukan pembanding. Katakan kepadanya bahwa semuanya cocok hanya kalau Anda dan pemegang kunci Anda memang memegang semuanya sekarang. Kalau ada satu yang tidak cocok, katakan itu, dan platform tetap berhenti. Sebelum pertemuan itu, dari perangkat yang masih Anda pegang, buka daftar login dan perangkat di aplikasi pesan dan email Anda, lalu keluarkan setiap sesi di perangkat yang hilang atau dicuri, juga setiap sesi yang tidak Anda kenal. Kalau Anda tidak bisa masuk ke konsol, minta pengelola server menghentikan platform. Kalau perangkat yang memegang aplikasi pesan Anda hilang atau dicuri, kirim permintaan itu dari saluran mana pun yang masih Anda punya, misalnya nomor atau email lain. Lewat saluran lain itu, kirim hanya permintaan menghentikan platform, dan, kalau dompet konsol admin Anda ada di perangkat itu, permintaan mencabut dompet konsol admin Anda dari `ADMIN_ADDRESSES`. Jangan tulis alamat atau nilai apa pun. Pengelola server memberi tahu kontak pengelola server dan saluran lain itu bahwa ia sudah melakukannya. Saluran lain itu tidak menggantikan kontak pengelola server: kontak itu hanya bisa diganti saat bertemu langsung.

### Ada perubahan yang bukan dari Anda [sebagian CLI]

Hanya admin yang bisa mengubah `resolver` dan pengaturan lain di kedua kontrak. Sesudah Anda menandatangani transaksi 9 (`final-admin-signers`) atau `repair-admin` di deploy ini, itu berarti salah satu kunci offline. Jadi kalau ada perubahan yang tidak Anda buat, **ada kunci admin yang dicuri, juga kalau daftar kuncinya masih benar**. Jangan hanya mengembalikan pengaturannya: pencuri masih memegang kunci itu dan bisa mengulanginya. Hal yang sama berlaku kalau pemeriksaan harian memberi peringatan lalu hasilnya baik lagi tanpa penjelasan. Sebelum Anda menandatangani salah satunya, kerjakan "Sebelum batas akun admin dinaikkan" di bawah.

Satu pengecualian: kalau **hanya** baris `resolver signers` yang berubah, yang dicuri adalah kunci resolver. Kerjakan "Kunci resolver hilang atau dicuri".

1. Hentikan platform di konsol admin. Kalau di baris yang `FAIL` tertulis `Horizon` dan `RPC` dengan isi berbeda, akunnya baru saja berubah atau salah satu sumber data salah. Kalau Anda tidak sedang mengubah kunci, teruskan, **juga kalau `verify.sh` sesudah itu baik lagi**.
2. Hubungi pemegang kunci offline A dan B sekarang. Tanya apakah ada yang baru menandatangani sesuatu. Tanpa mereka langkah 5 tidak bisa dikerjakan.
3. Minta daftar semua transaksi yang bertindak sebagai akun admin:

   ```
   ./prepare.sh out/config.env signed-by
   ```

   Perintah ini hanya membaca. Ia membaca seluruh riwayat akun admin, dari yang tertua. Setiap baris berisi waktu, hash, dan kunci di `config.env` yang **benar-benar** menandatanganinya. `NO KNOWN KEY signed it` berarti tidak satu pun kunci itu menandatanganinya, misalnya kunci yang dipasang pencuri atau transaksi yang disiapkan pencuri sebelumnya. Transaksi lama Anda sendiri juga tertulis begitu kalau kuncinya sudah diganti di `config.env`. `UNCLEAR` berarti program tidak bisa menilai siapa yang memberi izin. **Jangan lewati baris `NO KNOWN KEY` dan `UNCLEAR`**: coret hanya kalau hash-nya ada di catatan Anda sendiri, seperti di paragraf berikut. Di akhir harus ada baris `read … operations to the end`. Kalau baris itu tidak ada atau muncul `REFUSED`, daftarnya tidak lengkap: ulangi.

   Coret hanya transaksi yang hash-nya tertulis di catatan offline: catatan Anda dari langkah 8 bagian 4, di kertas atau di file catatan di komputer kit, atau catatan tertulis pemegang kunci yang Anda lihat langsung bersamanya. File catatan hanya berlaku di komputer tempat Anda menulisnya. Salinannya di komputer lain bukan catatan ini, dan file itu tidak berlaku lagi kalau komputer itu pernah hilang atau dicuri. Pesan, termasuk pesan yang Anda kirim sendiri, catatan di cloud, dan riwayat di dompet atau di stellar.expert bukan catatan ini: orang yang memegang akun Anda bisa mengirim pesan, dan riwayat akun memuat juga transaksi pencuri yang memakai kunci itu. stellar.expert di bawah hanya untuk melihat isi sebuah transaksi, tidak untuk mencoretnya. Jawaban pemegang kunci lewat pesan hanya penjelasan: boleh menunjukkan di mana mencari, tetapi tidak cukup untuk mencoret. Transaksi yang tidak Anda temukan di catatan itu tetap dihitung asing. Buka sisanya di `https://stellar.expert/explorer/testnet/tx/<hash>` [BELUM]. Yang dicari adalah **perubahan tertua pada akun admin atau kontrak yang tidak dibuat siapa pun di pihak Anda**, bukan transaksi yang tertua. Pembayaran **ke** akun admin tidak dihitung dan tidak ada di daftar ini, karena siapa pun bisa mengirimnya.

   **Daftar kosong, atau tanpa transaksi asing, tidak berarti tidak terjadi apa-apa.** Perubahan kontrak yang dikirim dari akun lain tidak ada di sini. Horizon juga bisa melewatkan transaksi. Cari perubahan itu di halaman kontraknya, `https://stellar.expert/explorer/testnet/contract/<id kontrak>` [BELUM]: panggilan `set_config` atau `set_paused`. Id kontrak tercetak di awal hasil `verify.sh`.
4. Periksa hash perubahan tertua itu:

   ```
   ./prepare.sh out/config.env signed-by <hash transaksi>
   ```

   Setiap kunci di `config.env` mendapat satu baris, dan kunci yang menandatangani ditulis `SIGNED`. Di akhir harus ada `this transaction succeeded`. Kalau tertulis `FAILED`, transaksi itu tidak mengubah pengaturan apa pun: cari yang lain. Jangan memakai **Source account** atau empat huruf terakhir sebuah kunci sebagai ganti perintah ini. Akun lain bisa membayar biayanya, dan pencuri bisa membuat kunci yang akhirannya sama.

   - Hanya `ADMIN_BACKUP` yang `SIGNED`: kunci A dicuri, dan `<KUNCI_AMAN>` adalah B.
   - Hanya `ADMIN_BACKUP_2` yang `SIGNED`: kunci B dicuri, dan `<KUNCI_AMAN>` adalah A.
   - Hasil lain apa pun, misalnya dua kunci `SIGNED` atau tidak satu pun, `REFUSED` dengan `Do not guess`, atau di daftar langkah 3 ada transaksi asing dari A **dan** dari B, atau transaksinya tidak ketemu: **jangan menebak.** Kalau Anda menyimpan kunci yang salah, kunci yang baik dicabut dan kunci pencuri tetap terpasang. Biarkan platform berhenti, lalu kirim hash dan keluarannya.
5. Kerjakan "Kunci offline dicuri" di bawah, mulai dari `repair-admin <KUNCI_AMAN>`. Lakukan ini **juga kalau hanya `resolver` atau pengaturan lain yang berubah**. Sesudah itu baru baca hasil `verify.sh` dengan daftarnya dan perbaiki pengaturannya.

### Kunci offline dicuri [CLI]

Ini yang paling berbahaya: kunci itu sendirian bisa mengambil alih semuanya, jadi Anda harus lebih cepat.

**`<KUNCI_AMAN>` di bagian ini adalah alamat kunci offline yang TIDAK dicuri.** Kalau B yang dicuri, itu alamat A. Kalau A yang dicuri, itu alamat B. Kunci yang Anda tulis setelah `repair-admin` adalah kunci yang **tetap dipakai**. Jangan pernah menulis kunci yang dicuri di sana, juga kalau Anda masih memegangnya.

**Setelah kunci offline yang terpasang di akun admin deploy ini dicuri, jangan pernah menjalankan `final-admin-signers` lagi di deploy ini,** juga kalau akun admin terlihat seperti sebelum bagian 7. Pencuri bisa membuatnya terlihat begitu, dan langkah itu memasang lagi kunci yang dicuri. Kunci baru hanya dipasang dengan `prove-key` dan `add-offline-key`.

1. Jalankan `repair-admin`:

   ```
   ./prepare.sh out/config.env repair-admin <KUNCI_AMAN>
   ```

   **Sebelum menandatangani, baca terminal:** baris `keeps:` harus berisi kunci yang masih aman. Kunci yang dicuri ada di baris `removes:`, atau tidak disebut sama sekali kalau pencuri sudah mencabutnya sendiri. Kalau kunci yang dicuri ada di `keeps:`, jangan tanda tangani. Kalau muncul `WARNING: the account also looks like this before section 7` padahal Anda sudah pernah menandatangani transaksi 9 (`final-admin-signers`) atau `repair-admin` di deploy ini, itu perbuatan pencuri: tetap tanda tangani.

   Tanda tangani dengan kunci yang aman dan kirim. Satu transaksi ini menyisakan kunci itu saja, mencabut **semua** kunci offline lain, dan mengembalikan batas ke 2 / 2 / 2. Kunci yang ditambahkan pencuri ikut tercabut, dari jenis apa pun. Kunci lain yang masih baik juga tercabut, karena itu kunci baru dipasang di langkah 4.

   Kalau perintah ini menolak dan menulis `the network would refuse its signature alone`, pencuri sudah membuat tanda tangan kunci aman terlalu lemah. Peran admin hilang: hentikan platform di konsol admin, lalu deploy ulang seperti butir deploy ulang di nomor 2 di awal bagian 8. Jangan mencoba dengan kunci yang dicuri. Kalau muncul `there is nothing to repair`, lanjut ke langkah 2. Akun admin pasti benar kalau `ADMIN` cocok dengan lembar acuan atau dengan dompet `admin`. Kalau keduanya tidak ada, tetap lanjut, tetapi anggap hasilnya belum pasti. Kalau menolak dengan pesan lain yang tidak bisa Anda perbaiki sendiri, hentikan platform di konsol admin dan kirim keluarannya.
2. Langsung periksa dengan `./verify.sh out/config.env final`, atau `no-device` kalau perangkat admin sudah dicabut. Baca hasilnya dengan daftar di bawah.
3. Siapkan kunci baru C. C membuktikan diri, ditandatangani C:

   ```
   ./prepare.sh out/config.env prove-key <C>
   ```
4. Kunci yang aman memasang C:

   ```
   ./prepare.sh out/config.env add-offline-key <KUNCI_AMAN> <C>
   ```

   Kalau transaksi ini gagal dengan kode yang memuat `low_reserve` atau `LowReserve`, saldo XLM akun admin kurang, misalnya karena dihabiskan pencuri. Jalankan lagi `verify.sh` dulu. Kalau baris `admin signers` persis seperti yang tertulis di bawah untuk keadaan "Selama C belum terpasang", kirim 5 XLM ke alamat admin, lalu ulangi langkah ini.

   Kalau langkah 3 atau langkah ini menolak dengan `is already a signer`, baca "Kunci ini sudah terpasang, apakah itu pencurian?" di bawah. Lanjut ke langkah 5 hanya kalau bagian itu menyuruh lanjut.

   Kalau langkah 3 atau langkah ini menolak dengan `already has another role` dan alamat C, lihat `out/config.env`. Kalau C sudah tertulis di `ADMIN_BACKUP` atau `ADMIN_BACKUP_2`: isi `ADMIN_BACKUP` dengan `<KUNCI_AMAN>` dan kosongkan `ADMIN_BACKUP_2`, pasang C, lalu isi `ADMIN_BACKUP_2` dengan C. Kalau tidak, C sudah dipakai untuk peran lain: siapkan kunci baru yang lain.
5. Selesaikan dengan "Setelah kunci offline diganti" di bawah.

**Membaca hasil `verify.sh`.** Daftar ini dibaca **sesudah** `repair-admin`. Kalau Anda menemukan perubahan yang bukan dari Anda dan `repair-admin` belum dijalankan, kerjakan dulu "Ada perubahan yang bukan dari Anda". Pencabutan tidak membatalkan apa yang sudah dilakukan pencurinya. Periksa dari atas, dan berhenti di yang pertama cocok:

- Tertulis `cannot read account` untuk akun admin: periksa alamatnya di stellar.expert. Kalau akunnya masih ada, ulangi perintahnya. Kalau akunnya sudah tidak ada, hentikan platform dan kirim keluarannya. Jangan kirim XLM ke alamat itu: akun baru hanya dikuasai perangkat admin.
- `admin` di salah satu kontrak berubah: peran admin hilang. Hentikan platform di konsol admin, lalu deploy ulang seperti butir deploy ulang di nomor 2 di awal bagian 8.
- Di baris `admin signers` atau `resolver signers` tertulis `Horizon` dan `RPC` dengan isi berbeda: dua sumber data jaringan tidak sepakat. Sesaat setelah transaksi Anda sendiri itu wajar. Biarkan platform berhenti, tunggu satu menit, dan ulangi perintahnya. Kalau tetap berbeda, kirim keluarannya.
- Di baris `admin signers` ada kunci yang tidak Anda kenal, bobot kunci offline bukan 2, bobot perangkat admin lebih dari 1, atau batasnya bukan 2 / 2 / 2: jalankan `repair-admin <KUNCI_AMAN>` lagi. Kunci offline kedua yang masih baik juga tercabut, jadi pasang yang baru sesudahnya (langkah 3 dan 4). Kalau `repair-admin` sudah berhasil dan pemeriksaan di langkah 2 sesudahnya sudah benar, jangan jalankan `repair-admin` lagi. Sesudah itu hanya kunci aman atau kunci baru Anda yang bisa mengubah akun admin, jadi salah satunya juga dicuri. Hentikan platform di konsol admin dan kirim keluarannya.
- Pengaturan kontrak yang berbeda, dan `repair-admin` sudah berhasil: kerjakan "Mengembalikan pengaturan kontrak" di bawah. Yang dimaksud adalah baris `resolver`, `default_platform_fee_bps`, `dispute_window`, `early_release_providers`, `min_stake`, dan `cooldown_secs`.
- Hanya `paused` yang berbeda, dan tidak ada di pihak Anda yang menghentikan kontrak: buka lagi dengan `admin-call … set_paused --paused false`, untuk kontrak yang disebut di baris itu.
- Baris lain yang `FAIL`: hentikan platform di konsol admin dan kirim keluarannya.

Selama C belum terpasang, baris `admin signers` memang `FAIL`. Isinya harus persis perangkat admin dengan bobot 1, kunci yang aman dengan bobot 2, dan batas 2 / 2 / 2. Kalau perangkat admin sudah pernah dicabut, bobotnya harus 0. Kalau ternyata 1, jalankan `remove-device <KUNCI_AMAN>` sekali lagi.

### Mengembalikan pengaturan kontrak [CLI]

**[BELUM]** Dengan Varial atau Lab, dengan nilai `paused` yang diubah pencuri, dan dalam urutan lengkap dengan `repair-admin` lebih dulu.

Dipakai kalau pencuri mengubah pengaturan kontrak. Urutannya: **sesudah `repair-admin`, sebelum `set-resolver`.** Selama kunci pencuri masih terpasang, ia bisa mengubah semuanya lagi. **Langkah ini tidak tahu apakah `repair-admin` sudah dijalankan.** Ia hanya menolak kalau ada kunci yang tidak tertulis di `out/config.env`, kalau kunci yang tertulis di sana bobotnya bukan 2, atau kalau batasnya bukan 2 / 2 / 2. Kunci yang dicuri biasanya masih tertulis di sana. Jadi file yang tercetak bukan bukti bahwa akun admin sudah bersih.

```
./prepare.sh out/config.env restore-settings <KUNCI_AMAN> escrow
./prepare.sh out/config.env restore-settings <KUNCI_AMAN> staking
```

Jalankan hanya untuk kontrak yang barisnya `FAIL`. Langkah ini menulis kembali **semua** nilai dari `out/config.env` dan nilai tetap, dan tidak menolak karena ada nilai yang berbeda. Terminal menunjukkan setiap nilai, sebelum dan sesudahnya: `… -> …` berarti berubah, `unchanged` berarti sudah benar. **Baca semuanya sebelum menandatangani.** Nilai di sebelah kanan harus sama dengan yang tertulis sesudah `want` di `verify.sh`.

- `paused` tidak diubah. Nilai yang sekarang ada di kontrak ditulis kembali. Kalau itu juga salah, pakai `admin-call … set_paused` sesudahnya. Kalau ada yang menekan pause kontrak setelah Anda menyiapkan transaksinya, siapkan ulang. Kalau tidak, pause itu batal.
- `resolver` diambil dari `RESOLVER` di `out/config.env`. Pastikan itu alamat resolver yang sekarang Anda pakai: `verify.sh` membaca file yang sama, jadi ia tidak bisa menemukan alamat lama di sana. Kalau kunci resolver juga dicuri, kerjakan dulu langkah 1 dan 2 di "Kunci resolver hilang atau dicuri", lalu jalankan `restore-settings` untuk **kedua** kontrak. Kalau resolver-nya baru, kerjakan juga langkah 5 di sana.
- Kalau langkah ini menolak dengan `has not signed resolver-signers`, kunci akun resolver itu juga diubah, atau `RESOLVER` berisi akun baru yang belum siap. Kerjakan dulu langkah 1 dan 2 di "Kunci resolver hilang atau dicuri". Sesudah itu `restore-settings` langsung menulis resolver baru, di **kedua** kontrak.
- Kalau langkah ini menolak dengan `names another admin`, peran admin hilang: hentikan platform di konsol admin, lalu deploy ulang seperti butir deploy ulang di nomor 2 di awal bagian 8.
- Kalau langkah ini menolak dengan `the network would reject …`, biasanya ada nilai di `out/config.env` yang salah: attestor, dompet platform, dan token tidak pernah bisa diubah, juga oleh pencuri. Cocokkan lagi keempat baris `ADMIN`, `ESCROW_SALT`, `STAKING_SALT` dan `ATTESTOR` seperti nomor 2 di awal bagian 8, lalu ulangi. Kalau tetap menolak, biarkan platform berhenti dan kirim keluarannya.

Sesudahnya jalankan `verify.sh` lagi.

### Kunci offline hilang [CLI]

Contoh kalau A yang hilang. Siapkan kunci baru C seperti di atas. C membuktikan diri, lalu B memasang C:

```
./prepare.sh out/config.env prove-key <C>
./prepare.sh out/config.env add-offline-key <B> <C>
```

Jalankan keduanya di komputer yang sama, karena `add-offline-key` membaca hash `prove-key` dari folder `out` komputer itu. Kalau Anda pindah ke komputer lain di tengah jalan, ulangi `prove-key <C>` di komputer itu, lalu tanda tangani dan kirim file yang terakhir disiapkan, sebelum `add-offline-key`.

Sesudah kedua transaksi itu berhasil, ubah `out/config.env`: isi `ADMIN_BACKUP` dengan B dan `ADMIN_BACKUP_2` dengan C. Baru sesudah perubahan `config.env` itu, B mencabut A. Kirim `out/config.env` yang baru ke pendiri, tanpa menunggu balasan, dan bawa perubahan itu ke komputer yang lain, kalau masih ada, seperti di "Setelah kunci offline diganti". Perintah pencabutannya:

```
./prepare.sh out/config.env remove-offline-key <B> <A>
```

Di langkah ini terminal selalu menulis `this key is not in your config`, karena A sudah Anda hapus dari `out/config.env`. Tanda tangani hanya kalau alamat di depannya memang A. Kalau itu alamat lain, jangan tanda tangani: kerjakan "Kunci offline dicuri".

**Di antara kedua langkah itu, `the admin account lists` bisa menyebut kunci Anda sendiri.** Jangan jalankan `repair-admin` selama salah satu hal di bawah ini bukan pencurian, karena itu mencabut C:

- Alamat C dengan `=2`: C belum tertulis di `out/config.env`. Tulis dulu, lalu ulangi langkahnya.
- Alamat A dengan `=2`: A belum dicabut. Jalankan `remove-offline-key <B> <A>`. Kalau langkah itu menolak dengan `is in the config but not installed` dan alamat C, dan Anda mengubah `config.env` sebelum `add-offline-key` berhasil: isi lagi dengan A dan B, lalu ulangi `add-offline-key`. Kalau C tadinya sudah terpasang, atau alamat yang disebut bukan C: tunggu satu menit dan ulangi dulu. Kalau pesannya sama, itu pencurian: kerjakan "Kunci offline dicuri".
- `is still in the config` dengan alamat A: `config.env` masih berisi A, dan C tidak terpasang di akun admin. Kalau `add-offline-key` untuk C belum pernah berhasil, pasang C dulu: ini bukan pencurian. Kalau sudah pernah berhasil: tunggu satu menit dan ulangi dulu. Kalau pesannya sama, ada yang mencabut C. Itu pencurian: kerjakan "Kunci offline dicuri".

Kalau sesudah itu ia menyebut alamat lain, atau angkanya bukan 2, itu pencurian.

Alamat pertama setelah nama langkah selalu kunci yang menandatangani.

Kalau Anda mengulang langkah yang ternyata sudah berhasil, langkah itu menolak dengan `is already a signer` dan alamat C, atau dengan `is not a signer` dan alamat A. Baca dulu "Kunci ini sudah terpasang, apakah itu pencurian?" di bawah. Kalau bagian itu menyuruh lanjut, ubah `out/config.env` dan teruskan ke `remove-offline-key` (pesan pertama), atau lanjut ke "Setelah kunci offline diganti" (pesan kedua).

Selain itu, dan selain kedua pesan di atas (`is in the config but not installed` dan `is still in the config`), kalau `prove-key` menolak dengan `signers or thresholds of … are not what this step needs`, atau salah satu dari ketiga langkah ini menolak dan menyebut `repair-admin`, ada yang mengubah akun admin. Berarti ada kunci yang dicuri, bukan hanya hilang: kerjakan urutan "Kunci offline dicuri". `<KUNCI_AMAN>` di sana adalah kunci yang masih Anda pegang.

### Kunci ini sudah terpasang, apakah itu pencurian?

Bagian ini berlaku sesudah Anda menandatangani transaksi 9 (`final-admin-signers`) atau `repair-admin` di deploy ini, untuk `is already a signer` dan untuk `is not a signer`. Kalau Anda sedang mengerjakan "Sebelum batas akun admin dinaikkan" dan `ADMIN_BACKUP_2` masih kosong, pakai petunjuk di nomor 3 di sana. Pesan itu hanya berarti bahwa satu kunci itu sudah terpasang, atau sudah dicabut. Kalau di akun admin ada kunci yang tidak tertulis di `config.env`, langkahnya sudah menolak lebih dulu dengan `the admin account lists` dan alamat kunci itu. **Tetapi kunci yang dicuri bisa masih tertulis di `config.env`, dan batasnya bisa sudah diubah.** Jadi jangan lanjut dan jangan jalankan `repair-admin` sebelum membaca daftarnya:

```
./verify.sh out/config.env final
```

Pakai `no-device` kalau perangkat admin sudah dicabut. Baca baris `admin signers`, di bagian sesudah `got`. Baris itu wajar kalau `FAIL`, selama `config.env` masih berisi kunci lama. Kalau di sana tertulis `Horizon` dan `RPC`, tunggu satu menit dan ulangi. Kalau tetap begitu, kirim keluarannya.

Kalau ada baris lain yang `FAIL`, jangan lanjut: pakai dulu daftar "Membaca hasil `verify.sh`" di atas.

**Bukan pencurian** hanya kalau semua ini benar:

- Kunci yang disebut di pesan itu Anda pasang, atau Anda cabut, sendiri.
- Isi daftarnya hanya perangkat admin dan kunci offline yang Anda kenal. Kunci yang dicuri tidak boleh ada di sana.
- Kunci offline yang sudah Anda pasang dan belum Anda cabut semuanya ada di sana.
- Setiap kunci offline berbobot 2, dan perangkat admin berbobot 1, atau 0 kalau sudah dicabut.
- Batasnya 2 / 2 / 2.

Kalau begitu, lanjut. Untuk `is already a signer`, itu yang tertulis sesudah `add-offline-key`. Untuk `is not a signer`, itu "Setelah kunci offline diganti". **Jangan jalankan `repair-admin`**, walaupun pesannya menyebut itu. Langkah itu mencabut kunci baru Anda, dan kunci yang sudah dicabut tidak bisa dipasang lagi.

**Kalau satu saja tidak benar,** kerjakan "Kunci offline dicuri" dari langkah 1, juga kalau kunci baru Anda ikut tercabut. `<KUNCI_AMAN>` di sana adalah kunci offline lama yang masih Anda pegang dan tidak dicuri, bukan kunci baru Anda. Sesudah itu siapkan kunci baru yang lain.

Kalau `repair-admin` sudah berhasil dan pemeriksaan di langkah 2 sesudahnya sudah benar, jangan jalankan `repair-admin` lagi. Sesudah itu hanya kunci aman atau kunci baru Anda yang bisa mengubah akun admin, jadi salah satunya juga dicuri. Hentikan platform di konsol admin dan kirim keluarannya.

### Setelah kunci offline diganti

- Kalau C tidak bisa menandatangani `prove-key`, tidak ada yang terpasang. Siapkan kunci lain. **Tidak ada kunci yang dipasang sebelum kunci itu menandatangani `prove-key`**, dan akunnya tidak boleh diubah lagi sesudahnya.
- Ubah `out/config.env` **hanya setelah `add-offline-key` berhasil**. Isi `ADMIN_BACKUP` dengan kunci yang tersisa dan `ADMIN_BACKUP_2` dengan kunci baru. Kirim `out/config.env` yang baru ke pendiri, tanpa menunggu balasan. Bawa perubahan yang sama ke komputer yang lain, kalau masih ada, dengan mengubah kedua baris itu atau dengan menyalin file itu.
- Lalu jalankan `./verify.sh out/config.env final`, atau `no-device` kalau perangkat admin sudah dicabut. Harus berakhir `mode real: 19/19 match`. Sesudah hasil itu, kalau cutover sudah dilakukan, minta pengelola server, lewat kontak pengelola server (bagian 1, langkah 4), memperbarui pemeriksaan harian dengan kedua kunci di `ADMIN_BACKUP` dan `ADMIN_BACKUP_2`. Sebutkan kedua alamatnya. Kalau hasilnya tidak begitu, pakai daftar "Membaca hasil `verify.sh`" di atas.
- Kunci yang sudah dicabut tidak pernah dipasang lagi. `prepare.sh` membaca riwayat akun admin dan menolak kunci yang pernah terpasang di sana (`was already a signer of the admin account`). Kalau Anda sendiri tidak pernah memasang kunci itu di akun admin deploy ini, ada yang memasang lalu mencabutnya: itu pencurian, juga kalau pesan itu menulis `Otherwise use a new key`. Jangan hanya mengulang langkah itu dengan kunci baru. Sebelum Anda menandatangani transaksi 9 (`final-admin-signers`) atau `repair-admin` di deploy ini, kerjakan butir kunci A di "Sebelum batas akun admin dinaikkan". Sesudah Anda menandatangani salah satunya, kerjakan "Ada perubahan yang bukan dari Anda". Kalau muncul `WARNING: the history of the admin account could not be read completely`, pemeriksaan itu tidak selesai: tanda tangani hanya kalau Anda yakin kunci itu belum pernah terpasang. Pencuri bisa sengaja membuat riwayat itu terlalu panjang dengan banyak pembayaran kecil.

### Perangkat admin hilang atau dicuri [CLI]

```
./prepare.sh out/config.env remove-device <A>
```

Peran admin tidak pindah dan alamatnya tetap. Kunci offline tetap bisa melakukan semuanya, jadi tidak perlu terburu-buru memasang perangkat baru. Untuk memeriksa, pakai `./verify.sh out/config.env no-device` sebagai pengganti `final`. Kalau ada baris `FAIL`, pakai daftar "Membaca hasil `verify.sh`" di atas. Kalau `remove-device` menolak dan menyebut `repair-admin`, ada juga kunci offline yang dicuri: kerjakan dulu urutan "Kunci offline dicuri", lalu ulangi `remove-device`. Sesudah cutover, dan sesudah `./verify.sh out/config.env no-device` berakhir `mode real: 19/19 match`, minta pengelola server, lewat kontak pengelola server (bagian 1, langkah 4), memindahkan pemeriksaan harian ke `no-device`. Permintaan itu tidak membawa nilai.

### Sebelum batas akun admin dinaikkan

Bagian ini berlaku selama Anda belum menandatangani transaksi 9 (`final-admin-signers`) atau `repair-admin` di deploy ini. Butir terakhir, tentang `repair-admin` yang terkirim sebelum transaksi 9 di deploy ini, justru berlaku sesudah `repair-admin` itu. Di antara langkah README ini, hanya kedua langkah itu yang menaikkan batas akun admin menjadi 2 / 2 / 2. Kalau pesan `prepare.sh` menyebut `After section 7` atau `If section 7 was ever finished`, artinya sesudah Anda menandatangani salah satu dari kedua langkah itu di deploy ini. Kalau Anda tidak yakin pernah menandatanganinya di deploy ini, anggap sudah. Satu pengecualian ada di "Setelah kunci offline diganti": untuk `was already a signer of the admin account`, jangan ikuti `Otherwise use a new key` kalau Anda sendiri tidak pernah memasang kunci itu di deploy ini.

- **Perangkat admin hilang atau dicuri:** `remove-device <A>` juga berhasil di sini, walaupun pencuri terus mengirim transaksi dari akun admin. Kalau transaksi 7 belum berhasil, deploy ini tidak bisa diteruskan, karena transaksi 4 sampai 7 ditandatangani perangkat admin: deploy ulang dengan akun admin baru (acuan deploy baru diberikan seperti langkah 4 di "Setelah itu baru cutover", bagian 7). Kalau sudah berhasil, jalankan `./verify.sh out/config.env deploy`. Hanya baris `admin signers` yang boleh `FAIL`, dengan perangkat berbobot 0, A berbobot 2, dan batas 1 / 1 / 2. Kalau batasnya lain atau ada baris lain yang `FAIL`, jangan cutover dan deploy ulang (acuan deploy baru diberikan seperti langkah 4 di "Setelah itu baru cutover", bagian 7). Bagian 7 tetap bisa dijalankan tanpa perangkat itu. Peringatan `never sign this after a theft` di langkah 9 ditujukan untuk kunci offline yang dicuri sesudah terpasang di akun admin. Untuk perangkat admin yang dicuri di sini, langkah 9 boleh dilanjutkan.
- **Kunci A hilang atau dicuri:** perangkat admin tidak bisa mengubah daftar kunci, jadi A tidak bisa dicabut. Jangan lakukan bagian 7 dan jangan cutover. Belum ada uang pengguna di kontrak baru, jadi deploy ulang dengan akun admin baru (acuan deploy baru diberikan seperti langkah 4 di "Setelah itu baru cutover", bagian 7). Kerjakan butir ini juga kalau ada perubahan yang bukan dari Anda, kecuali kalau hanya baris `resolver signers` yang berubah. Kerjakan butir ini juga kalau Anda tidak tahu kunci mana yang dicuri.
- **Kunci B hilang atau dicuri:** B belum terpasang di akun admin, jadi tidak ada yang perlu dicabut. Jangan jalankan langkah 9 selama `ADMIN_BACKUP_2` berisi B itu. Siapkan kunci B yang lain, isi `ADMIN_BACKUP_2` dengan alamatnya, lalu kerjakan langkah 8 dan langkah 9 di bagian 7 dengan kunci itu. Peringatan `never sign this after a theft` di langkah 9 tidak berlaku untuk B yang lama, karena B itu tidak pernah terpasang. Acuannya diberikan saat bertemu langsung.
- **`repair-admin` terkirim di deploy ini sebelum Anda menandatangani transaksi 9 di deploy ini, dan tidak ada kunci yang dicuri:** tidak ada yang hilang, tetapi `final-admin-signers` akan menolak, karena batasnya sudah 2 / 2 / 2 dengan satu kunci offline. Kalau bagian 6 belum lulus, mulai lagi dengan akun admin baru (acuan deploy baru diberikan seperti langkah 4 di "Setelah itu baru cutover", bagian 7). Kalau bagian 6 sudah lulus, pasang kunci kedua dengan cara di bawah. **Jangan pernah pakai cara ini setelah pencurian di deploy ini, juga kalau bentuk akunnya sama. Kunci yang dicuri akan terpasang lagi.**
  1. Kosongkan `ADMIN_BACKUP_2` di `out/config.env`, sehingga barisnya berbunyi `ADMIN_BACKUP_2=`.
  2. `./prepare.sh out/config.env prove-key <B>`, ditandatangani B.
  3. `./prepare.sh out/config.env add-offline-key <A> <B>`, ditandatangani A. Kalau nomor 2 atau nomor ini menolak dengan `is already a signer` untuk B yang baru saja Anda pasang sendiri, lanjut ke nomor 4. Jangan jalankan `repair-admin`, karena itu mencabut B. Larangan ini hanya berlaku kalau nomor 4 berakhir `mode real: 19/19 match`. Kalau tidak, baca daftar "Membaca hasil `verify.sh`".
  4. Isi lagi `ADMIN_BACKUP_2` dengan alamat B, lalu jalankan `./verify.sh out/config.env final`, atau `no-device` kalau perangkat admin sudah dicabut. Harus berakhir `mode real: 19/19 match`. Lalu kerjakan "Setelah itu baru cutover" di bagian 7. Acuannya diberikan saat bertemu langsung.

### Kunci resolver hilang atau dicuri [CLI]

Menghentikan platform di konsol admin tidak menunggu apa pun. Syarat berikut hanya untuk mengganti resolver dan untuk slash. Ganti resolver hanya kalau Anda tahu sendiri kuncinya hilang atau dicuri, atau pesan dari kontak pendiri menyebutnya. Pendiri hanya menulis itu kalau ia tahu sendiri, seperti di "Kapan admin boleh memutuskan", dan pesan atas nama resolver tidak pernah dihitung untuk itu, juga kalau pendiri meneruskannya. Kunci yang hanya hilang juga dihitung, karena tidak ada yang bisa membuktikan bahwa orang lain tidak memakainya. Sejak Anda tahu sendiri, atau pesan dari kontak pendiri menyebut, kunci resolver hilang atau dicuri, slash mengikuti "Sesudah kunci resolver hilang atau dicuri" di "Kapan admin boleh memutuskan". Kalau kuncinya dicuri, hentikan dulu platform di konsol admin, karena setiap trade baru menambah yang bisa diambil pencurinya. Lalu tunjuk resolver baru di **kedua** kontrak. Siapkan dulu akun baru dengan frasa pemulihan sendiri dan isi saldonya.

1. Ganti `RESOLVER` di `out/config.env` dengan alamat baru. Kirim `out/config.env` yang baru ke pendiri, tanpa menunggu balasan. Bawa perubahan yang sama ke komputer yang lain, kalau masih ada, dengan mengubah baris itu atau dengan menyalin file itu.
2. Jalankan `./prepare.sh out/config.env resolver-signers` dan tanda tangani dengan **resolver baru**. Langkah ini tidak bisa dibatalkan. `set-resolver` menolak selama ini belum dilakukan.
3. Tanda tangani kedua transaksi ini dengan kunci offline, escrow dulu:

   ```
   ./prepare.sh out/config.env set-resolver <A> escrow <G resolver baru>
   ./prepare.sh out/config.env set-resolver <A> staking <G resolver baru>
   ```

   Kalau langkah ini menolak dengan `says another …`, nilai itu di kontrak berbeda dari `out/config.env` atau dari nilai tetap. Kalau yang disebut `fiat_attestor`, kontrak tidak diubah, karena attestor kontrak tidak bisa diganti; baris di `config.env` ini yang salah. Cocokkan lagi keempat baris `ADMIN`, `ESCROW_SALT`, `STAKING_SALT` dan `ATTESTOR` seperti nomor 2 di awal bagian 8, lalu ulangi. Kalau keempatnya sudah cocok dengan lembar acuan, atau dengan file bagian 3 kalau belum ada lembar, dan pesan itu tetap muncul, berhenti dan kirim keluarannya. Untuk nilai lain, jangan ubah `config.env` supaya cocok. Jalankan `verify.sh`, dan kalau tidak ada di pihak Anda yang mengubahnya, ada kunci admin yang dicuri: kerjakan "Ada perubahan yang bukan dari Anda". Sesudah `repair-admin` dan `restore-settings` berhasil, ulangi langkah ini.

   Keduanya menulis ulang seluruh pengaturan, termasuk `paused`. Kalau ada yang menekan pause setelah Anda menyiapkan transaksinya, siapkan ulang. Kalau tidak, pause itu batal.
4. Jalankan `./verify.sh out/config.env final`, atau `no-device`.
5. Kalau cutover sudah dilakukan, minta pengelola server, lewat kontak pengelola server (bagian 1, langkah 4), mengganti `RESOLVER_ADDRESS` dan memulai ulang server. Ia menggantinya hanya kalau permintaan Anda menyebut persis resolver baru ini dan pemeriksaannya sendiri atas kontrak (pemeriksaan harian, atau `verify.sh` yang ia jalankan sendiri) sudah menunjukkan persis perubahan ini. Permintaan saja tidak cukup. Sampai itu, resolver baru belum bisa masuk ke konsol resolver. Kalau cutover belum dilakukan, resolver baru ikut di acuan, yang lalu diberikan saat bertemu langsung.

Putusan yang sudah ditandatangani resolver lama tetap berlaku. Slash untuk putusan itu mengikuti "Sesudah kunci resolver hilang atau dicuri" di "Kapan admin boleh memutuskan".

### Menghentikan trade baru (pause) [CLI]

Ditandatangani A atau B, yaitu kunci offline yang sudah terpasang di akun admin. Tulis perintahnya lengkap: **tanpa `--paused true`, perintah ini justru membuka pause.** Untuk membukanya dengan sengaja, ganti `true` dengan `false`.

```
./prepare.sh out/config.env admin-call <A> escrow set_paused --paused true
```

### Memutuskan dispute menggantikan resolver [sebagian CLI]

**[CLI]** Trade yang sudah selesai: satu kunci offline membatalkan hasil trade sesudah 24 jam lewat, dengan putusan 0 dan dengan putusan 1, lalu mengirim slash. Slash sebelum putusan dan putusan kedua ditolak.

**[BELUM]** Trade yang belum selesai, dan putusan yang menguatkan hasil trade.

Baca dulu "Kapan admin boleh memutuskan" di bawah. Perintah baca ini tidak mengirim apa pun dan tidak perlu kunci. Id escrow dan staking tercetak di awal hasil `./verify.sh out/config.env final`. Jalankan dari folder baru yang kosong, karena `stellar` diam-diam membaca file `.env` di folder tempat ia dijalankan atau di folder mana pun di atasnya:

```
cd "$(mktemp -d)"
stellar contract invoke --id <id escrow> --source-account <alamat admin> --rpc-url https://soroban-testnet.stellar.org --network-passphrase "Test SDF Network ; September 2015" --send=no -- get_trade --trade_id <trade id>
stellar contract invoke --id <id escrow> --source-account <alamat admin> --rpc-url https://soroban-testnet.stellar.org --network-passphrase "Test SDF Network ; September 2015" --send=no -- dispute_view --trade_id <trade id>
stellar contract invoke --id <id staking> --source-account <alamat admin> --rpc-url https://soroban-testnet.stellar.org --network-passphrase "Test SDF Network ; September 2015" --send=no -- get_stake --lp <alamat yang di-slash>
stellar contract invoke --id <id staking> --source-account <alamat admin> --rpc-url https://soroban-testnet.stellar.org --network-passphrase "Test SDF Network ; September 2015" --send=no -- slashed --trade_id <trade id>
stellar contract invoke --id CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA --source-account <alamat admin> --rpc-url https://soroban-testnet.stellar.org --network-passphrase "Test SDF Network ; September 2015" --send=no -- balance --id <alamat yang dibayar>
cd -
```

- Jalankan `get_trade` dulu. Untuk trade id yang salah ia menjawab `Error(Contract, #5)`, sedangkan `slashed` menjawab `"0"`, seolah-olah belum ada slash.
- `Error(Contract, #13)` dari `balance` berarti akun itu tidak punya trustline USDC. Minta pendiri, lewat kontak pendiri, meminta pemiliknya menambahkan USDC di dompetnya sebelum Anda memutuskan, karena tanpa itu pembayarannya diperkirakan gagal.

Admin baru bisa memutuskan setelah waktu `resolver_deadline` di `get_trade` lewat. Waktu di kontrak ditulis sebagai angka detik: `date -r <angka>` di Mac atau `date -d @<angka>` di Linux menampilkannya sebagai tanggal.

**Trade yang belum selesai** (`pre_settlement` true di `dispute_view`). Putusan langsung memindahkan USDC yang ditahan kontrak:

| Putusan | Ke mana USDC pergi |
|---|---|
| 0 (release) | Ke `usdc_recipient`, dikurangi biaya untuk `platform_wallet` dan `lp_wallet` |
| 1 (refund) | Seluruhnya kembali ke `usdc_provider` |

Apa yang bisa diputuskan admin bergantung pada kapan dispute dibuka. `pre_settlement` tidak menunjukkannya. Baca `has_pre_dispute_status` di `get_trade`:

| `has_pre_dispute_status` | Dispute dibuka | Yang bisa diputuskan admin |
|---|---|---|
| false | **Sesudah** pembayaran ditandai terkirim | **0 atau 1**, dengan satu kunci offline |
| true, dan `pre_dispute_status` 0 | **Sebelum** pembayaran ditandai terkirim | Hanya 1. Putusan 0 juga perlu tanda tangan kunci attestor |

**Jangan memilih 1 hanya karena resolver diam.** Kalau pembelinya sudah membayar, putusan 1 mengembalikan USDC kepada penjual dan pembelinya kehilangan uangnya.

**Pengecualian: dispute yang dibuka sebelum pembayaran ditandai terkirim** (`has_pre_dispute_status` true dan `pre_dispute_status` 0). Di sini admin hanya bisa memutuskan 1, sesudah `resolver_deadline` lewat dan menurut "Kapan admin boleh memutuskan", dan seluruh USDC kembali ke `usdc_provider`. Kalau pembelinya bilang sudah membayar, minta dia menyimpan bukti transfernya dan membuka dispute baru segera sesudah ordernya berstatus REFUNDED, karena waktunya terbatas.

**Trade yang sudah selesai** (`pre_settlement` false). Putusan itu sendiri tidak memindahkan USDC, hanya slash sesudahnya. Angkanya bergantung pada `released`. **Ambil dari tabel ini, jangan dari ingatan:**

| `released` | Menguatkan hasil trade | Membatalkan hasil trade | Yang di-slash | Yang dibayar |
|---|---|---|---|---|
| true | 0 | 1 | `recipient` | `provider` |
| false | 1 | 0 | `provider` | `recipient` |

Putusannya, ditandatangani A atau B:

```
./prepare.sh out/config.env admin-call <A> escrow resolve --trade_id <trade id> --outcome <0 atau 1> --caller <alamat admin>
```

Kalau putusannya membatalkan hasil trade, kirim slash langsung sesudahnya. Slash hanya bisa dikirim kalau **semua** ini benar:

- `liability_established` di `dispute_view` adalah true.
- `slash_deadline` di `dispute_view` belum lewat.
- `slashed` masih lebih kecil dari `amount` di `dispute_view`.
- Pihak yang di-slash punya stake: `staked` atau `unbonding` di `get_stake` lebih dari 0. Biasanya hanya provider yang punya. Tanpa stake tidak ada yang bisa diambil, jadi putusannya tidak mengembalikan uang siapa pun.

Nilai `--amount` ditulis dalam satuan terkecil (1 USDC = 10000000), dan nilainya **selalu tepat P**: angka yang lebih kecil dari `amount` dikurangi `slashed`, dan `staked` + `unbonding`. Baca `dispute_view`, `slashed`, `get_stake`, dan `provider_post_settle_used`, `recipient_post_settle_used` dan `resolver_post_settle_used` di `get_trade` dengan perintah baca di atas tepat sebelum `prepare.sh`, sesudah resolver menjawab (lihat di bawah). Bacaan ini disebut **bacaan sebelum slash**. Setiap kali Anda membaca lagi sebelum mengirim slash, ulangi seluruh bacaan itu. Sesudah `unbond_available_at` lewat, provider bisa menarik bagian `unbonding` kapan saja, dan slash tidak bisa mengambil bagian yang sudah ditarik. Karena itu baca `get_stake` tepat sebelum menghitung P. Jangan pernah memakai angka yang lebih kecil dari P: di testnet tidak ada pemulihan sebagian. Alasannya: dengan P, kalau peran lain mengirim slash pada waktu yang sama, hanya yang pertama masuk. Yang kedua ditolak (`#14`, `#4` atau `#6`, tergantung apa yang tersisa), dan itu bisa slash Anda sendiri. Pada `#14`, slash lain untuk trade ini sudah masuk lebih dulu: ulangi **bacaan sebelum slash**. `#4` bisa berarti itu juga, atau P salah hitung, atau jumlahnya 0 atau kurang: ulangi **bacaan sebelum slash** juga. `#6` tidak membuktikan itu, karena `staked` + `unbonding` juga turun lewat `claim_unstake` atau slash untuk trade lain: ulangi **bacaan sebelum slash**, hitung P lagi, dan kirim hanya kalau P lebih dari 0, kecuali dalam keadaan "Lebih dari satu dispute sesudah settlement" atau "Sesudah kunci resolver hilang atau dicuri" di "Kapan admin boleh memutuskan". Kedua slash itu masuk hanya kalau kedua angkanya sebagian. Satu slash P penuh membuat yang lain gagal. Jumlah yang lebih besar dari P ditolak seluruhnya:

```
./prepare.sh out/config.env admin-call <A> staking slash --lp <alamat yang di-slash> --trade_id <trade id> --amount <P dalam satuan terkecil> --caller <alamat admin>
```

Kalau slash berakhir tanpa hasil yang jelas, tunggu lima menit dan baca `slashed` lagi sebelum melakukan apa pun. Sesudah slash Anda berhasil, baca `slashed --trade_id` lagi. Angkanya harus sama dengan angka yang Anda baca sebelumnya ditambah P. Kalau lebih besar, catat sebagai insiden: slash tidak bisa dibatalkan di chain. Kalau slash Anda ditolak, `slashed` bisa juga sama dengan angka sebelumnya ditambah P karena slash pengirim lain: jangan catat transaksi itu sebagai milik Anda. Kalau angkanya lebih kecil dari angka sebelumnya ditambah P, slash Anda tidak masuk: tanyakan lagi kepada resolver apakah ia sedang mengirim slash, lalu ulangi **bacaan sebelum slash** sesudah jawabannya datang. Kalau resolver belum menjawab dalam 15 menit, atau sisa waktu kurang dari 1 jam ke `slash_deadline` atau ke batas uang, mana yang lebih dulu, ulangi **bacaan sebelum slash** tanpa menunggu. Hitung P lagi, dan kirim hanya kalau P lebih dari 0, kecuali dalam keadaan "Lebih dari satu dispute sesudah settlement" atau "Sesudah kunci resolver hilang atau dicuri" di "Kapan admin boleh memutuskan".

Pada `resolve`, `#12` berarti putusan itu belum boleh atau tidak boleh dari akun ini: `resolver_deadline` belum lewat, alamat di `--caller` bukan admin kontrak, atau akun admin sendiri adalah pihak di trade itu. Baca `resolver_deadline` di `get_trade` dan `escrow.admin` di hasil `verify.sh`.

Pada `resolve`, `#13` berarti tidak ada dispute yang terbuka, biasanya karena sudah ada putusan. Lakukan **bacaan sebelum slash** (lihat di atas): kalau keempat syarat di atas masih benar, slash masih harus dikirim, kecuali dalam keadaan "Lebih dari satu dispute sesudah settlement" atau "Sesudah kunci resolver hilang atau dicuri" di "Kapan admin boleh memutuskan".

Pada `slash`, `#12` berarti tidak pernah ada dispute yang dibuka sesudah trade ini selesai, atau trade id-nya salah. `#17` berarti `--lp` adalah pihak lain di trade itu, yang justru harus dibayar, atau trade itu belum selesai. `#13` berarti alamat itu bukan pihak trade ini. `#18` berarti `slash_deadline` sudah lewat.

**Paling sedikit tiga akun bisa mengirim slash yang masuk:** resolver, dan A atau B sebagai sumber `admin-call`. Perangkat admin 1/1/2 dan akun admin sebagai sumber di Lab juga bisa. Tanyakan kepada resolver di thread dispute apakah ia sedang mengirim slash untuk trade ini. Jawaban tentang slash hanya berlaku kalau menjawab pertanyaan yang dikirim saat putusan sedang disiapkan, atau sesudahnya. Kalau admin sedang menyiapkan putusan, tanyakan soal slash saat itu juga, supaya batas 15 menit di bawah berjalan selama putusan ditandatangani. Kalau putusan resolver sudah ada di chain, tanyakan begitu Anda melihatnya. Kalau Anda tahu sendiri, atau pesan dari kontak pendiri menyebut, kunci resolver hilang atau dicuri, baca dulu "Sesudah kunci resolver hilang atau dicuri" di "Kapan admin boleh memutuskan". Lakukan **bacaan sebelum slash** sesudah jawabannya datang, bukan sebelumnya. Kalau resolver belum menjawab dalam 15 menit, atau sisa waktu kurang dari 1 jam ke `slash_deadline` atau ke batas uang (*money limit*, lihat "Kapan admin boleh memutuskan"), mana yang lebih dulu, lakukan **bacaan sebelum slash** tanpa menunggu, hitung P lagi, dan kirim P kalau P lebih dari 0, kecuali dalam keadaan "Lebih dari satu dispute sesudah settlement" atau "Sesudah kunci resolver hilang atau dicuri" di "Kapan admin boleh memutuskan". Bertanya hanya perlindungan tambahan. Yang menjaga adalah selalu mengirim P penuh.

### Kapan admin boleh memutuskan

Bagian ini berlaku untuk setiap putusan admin, di trade yang sudah selesai dan yang belum. Kontrak menerima putusan admin hanya sesudah `resolver_deadline` lewat, yaitu 24 jam sesudah dispute dibuka. Kontrak tidak memeriksa aturan di bawah ini. Putusan yang melanggarnya bisa tetap masuk. Karena itu resolver yang diam 24 jam saja belum cukup. Tanda tangani hanya kalau aturan di bawah ini terpenuhi.

Admin mengganti resolver hanya kalau kunci resolver hilang atau dicuri, tidak pernah untuk mendapat putusan lain. Dispute yang sudah terbuka saat resolver diganti bisa diputuskan resolver baru. Kalau admin yang memutuskannya, aturan di bawah ini berlaku. Putusan yang sudah ditandatangani resolver lama di chain tetap berlaku. Slash untuk putusan itu mengikuti "Sesudah kunci resolver hilang atau dicuri" di bawah.

**Apa yang dipercaya.** Di bagian ini hanya empat sumber yang menentukan. Yang pertama adalah kontrak, dibaca dengan perintah baca di "Memutuskan dispute menggantikan resolver" atau dengan `verify.sh`. Yang kedua adalah pesan dari kontak pendiri. Yang ketiga adalah konsol admin, hanya untuk hal yang disebut di bawah. Yang keempat adalah apa yang Anda tahu sendiri.

- **Pesan dari kontak pendiri** adalah pesan yang datang dari kontak pendiri yang sudah Anda kenal sebelum deploy pertama, yaitu kontak yang juga mengirim pesan rilis di "Pesan yang Anda terima". Ini bukan "pesan pendiri" di bagian 3, yang hanya berarti pesan rilis yang terbaru. Pesan lain atas nama pendiri tidak dihitung. Setiap tulisan pendiri yang dihitung di bagian ini dikirim lewat kontak itu, apa pun bentuknya.
- **Tahu sendiri**, untuk pendiri, berarti pendiri memegangnya sendiri, atau mendengarnya dari orangnya saat bertemu langsung. Telepon atau video tidak dihitung. Untuk Anda, berarti Anda memegangnya sendiri, misalnya perangkat resolver atau transaksi yang Anda tandatangani, atau Anda membacanya sendiri dari chain. Untuk kunci resolver yang hilang atau dicuri, satu-satunya bacaan chain yang dihitung adalah hasil `verify.sh` yang menunjukkan bahwa hanya baris `resolver signers` yang berubah, seperti di "Ada perubahan yang bukan dari Anda". Putusan resolver di chain tidak pernah dihitung untuk itu, apa pun isinya. Pesan, dari siapa pun, tidak membuat pendiri atau Anda tahu sendiri.
- **Tulisan resolver** adalah setiap tulisan dari e-mail resolver atau atas nama resolver, di thread atau di tempat lain. Tulisan resolver hanya penjelasan. Tulisan itu tidak menggeser waktu, tidak membuat pihak mana pun didengar, dan tidak membuka atau menutup putusan admin. Angka, trade id, id order, dan kontak dari tulisan itu tidak dipakai. Kalau tulisan resolver menyebut sesuatu yang penting, periksa sendiri di kontrak, atau tanyakan lewat kontak pendiri. Pendiri hanya menjawab dari yang ia tahu sendiri. Satu-satunya pengecualian adalah jawaban tentang slash di "Memutuskan dispute menggantikan resolver". Jawaban itu hanya menentukan kapan Anda melakukan **bacaan sebelum slash**. Sesudah itu hitung P seperti di sana, dan kirim P kalau P lebih dari 0, kecuali dalam keadaan "Lebih dari satu dispute sesudah settlement" atau "Sesudah kunci resolver hilang atau dicuri" di bawah.
- **Konsol admin** menunjukkan id order, trade id, alamat kedua pihak, siapa yang membuka dispute, alasan dan catatannya, dan bukti pembayaran provider di trade withdrawal. Konsol menunjukkan alasan dan catatan yang terakhir dikirim lewat aplikasi, juga kalau dispute itu belum ada di chain. Alasan dan catatan dikirim pihak yang membuka dispute. Bukti pembayaran diketik provider sendiri. Keduanya dikirim dari aplikasi lolipay, sesudah pengirimnya masuk dengan dompetnya. Pernyataan pihak yang tidak membuka dispute tidak tampil di konsol. File di tombol `Download evidence` tidak dihitung, karena bisa berasal dari dispute sebelumnya. Semua isi konsol datang dari database server. Jadi konsol hanya sebaik server dan pengelolanya. Kalau isi database diubah, sebuah pihak bisa dihitung didengar dengan kata-kata yang bukan miliknya, atau ditanya di kontak yang bukan miliknya. Pihak itu menanggung kerugian itu, bukan platform. Kerugian ini diterima hanya di testnet. Alamat kedua pihak selalu dibaca dari `get_trade`, bukan dari konsol.
- **Nomor kasus** adalah `#` dan enam karakter terakhir id order di konsol. **Trade id** dibaca di konsol dari order yang nomor kasusnya sama dengan nomor kasus di salinan pertanyaan dari kontak pendiri, dan yang dispute-nya sedang terbuka atau yang putusannya Anda lihat di chain. Kalau lebih dari satu order di konsol punya nomor kasus itu, berhenti dan minta pendiri mengirim lagi salinannya dengan id order lengkap. Sebelum salinan itu ada, trade id dari order di konsol yang dispute-nya terbuka hanya boleh dipakai untuk membaca, bukan untuk memutuskan. Slash sesudah putusan resolver tidak memerlukan salinan itu, karena slash itu tidak memutuskan dispute. Trade id-nya dibaca dari order di konsol yang putusan resolvernya Anda lihat di chain. Trade id dari pesan dari kontak pendiri hanya dipakai kalau sama dengan trade id di konsol untuk order itu. Trade id, id order, dan nomor kasus dari tulisan resolver atau dari pesan lain tidak dipakai. Sebelum memakai trade id, jalankan `get_trade` dan `dispute_view` untuk id itu. Pertanyaan, jawaban, dan waktu untuk satu trade id tidak berlaku untuk trade id lain.
- **Satu dispute** dibuka pada `resolver_deadline` dikurangi 24 jam, dibaca dengan `get_trade`. Dispute baru di trade yang sama membuat `resolver_deadline` baru, juga dispute dari resolver sesudah putusan. Pertanyaan, jawaban, waktu jawab, dan waktu tanda tangan hanya berlaku untuk sebuah dispute kalau dikirim atau ditulis sesudah dispute itu dibuka. Untuk dispute baru, mulai lagi dari pertanyaan kepada kedua pihak.

**Kata yang dipakai di sini.**

- **Provider** adalah penyedia likuiditas, yaitu pihak yang punya stake. Di `dispute_view` ia bisa ada di kolom `provider` atau `recipient`, dan di `get_trade` di kolom `usdc_provider` atau `usdc_recipient`. Di trade withdrawal (`flow` 1) ia `usdc_recipient`, dan di trade top-up (`flow` 0) ia `usdc_provider`.
- **Pengguna** adalah pihak trade yang bukan provider.
- **Settlement** adalah saat trade selesai. Sesudah itu USDC dipegang `recipient` kalau `released` true, dan `provider` kalau `released` false. Pihak itu tertulis di kolom "Yang di-slash" di tabel di atas.
- **Putusan melawan** sebuah pihak kalau pihak itu tidak mendapat apa pun dari putusan itu. Biaya yang dibayar ke `lp_wallet` tidak dihitung. Menguatkan hasil trade melawan pihak yang tidak memegang USDC. Membatalkan hasil trade melawan pihak yang memegang USDC. Di trade yang belum selesai, putusan 1 melawan `usdc_recipient` dan putusan 0 melawan `usdc_provider`.
- **Didengar** berarti salah satu dari tiga hal ini. Hitung lagi untuk setiap dispute baru.
  1. Pihak itu menulis catatan bersama dispute-nya, dan catatan itu tampil di konsol admin di baris `Note:` untuk dispute ini. Baris `Reason:` saja tidak dihitung. Tombol "Open dispute" di aplikasi provider tidak mengirim teks. Catatan itu hanya dihitung kalau `disputed_by` di `get_trade` sama dengan alamat pihak itu di `get_trade`, dan baris `Filed by:` di konsol menyebut pihak yang sama. `Filed by: provider` berarti provider, di kolom yang disebut di "Provider" di atas. `Filed by: user` berarti pengguna. Baris `Signed on chain by:` di konsol, merah dengan peringatan atau tidak, tidak pernah menggantikan perbandingan `disputed_by` di `get_trade` itu.
  2. Pihak itu menjawab pertanyaan kita, dan pendiri meneruskan jawaban itu lewat pesan dari kontak pendiri. Pendiri hanya meneruskan jawaban yang datang dari kontak yang ia tanyai. Ia meneruskannya tanpa diubah, dengan kontak itu dan jam datangnya. Pihak itu dihitung didengar saat pendiri mengirim terusan itu, bukan saat jawaban itu datang ke pendiri. Jawaban yang bilang bukti akan menyusul baru dihitung saat buktinya diteruskan dengan cara yang sama, atau saat waktu jawabnya berakhir. Bukti dari orang lain tidak dihitung.
  3. Waktu jawab yang berlaku untuk pihak itu sudah lewat, yaitu waktu jawab terakhir yang dikirim kepadanya, seperti tertulis di salinan pertanyaan lewat pesan dari kontak pendiri.
- **Tidak menjawab bukan bukti.** Putuskan menurut siapa yang berhak, bukan menurut siapa yang membuka dispute.

**Batas uang** (*money limit*). Batas ini hanya ada di trade yang sudah selesai, kalau USDC-nya dipegang provider. Dengan `dispute_window` 24 jam yang dipasang `prepare.sh`, batasnya settlement + 96 jam. Sesudah itu tidak ada slash yang bisa membayar.

- Kontrak menghitungnya sebagai `post_settle_deadline` ditambah 72 jam. Baca `post_settle_deadline` dengan `get_trade` dari perintah baca di "Memutuskan dispute menggantikan resolver". Lalu jalankan `date -u -d @$((<post_settle_deadline> + 259200))` di Linux atau `date -u -r $((<post_settle_deadline> + 259200))` di Mac.
- Baca juga `get_stake --lp` untuk alamat di kolom "Yang di-slash", sekali, saat dispute terlihat. Kalau `staked` lebih kecil dari jumlah trade dan `unbonding` lebih dari 0, batasnya adalah `unbond_available_at`, kalau itu lebih awal. Batas ini hanya untuk bagian `unbonding`. Sesudah tanggal itu provider bisa menarik bagian itu, tetapi `staked` tetap bisa di-slash sampai settlement + 96 jam. Permintaan unstake baru tidak membuat batas ini lebih awal, karena dananya baru bisa ditarik lebih dari 96 jam sesudah permintaannya. Slash di trade lain mengurangi `staked` lebih dulu, jadi batasnya bisa jadi lebih awal dari yang Anda hitung. Kalau itu terjadi, slash bisa membayar kurang dari P. Pengguna menanggung kerugian itu, bukan platform. Kerugian ini diterima hanya di testnet.
- Admin membaca batas uang sendiri, begitu dispute terlihat. Kirim batas uang itu kepada pendiri dari kontak Anda yang menerima pesan rilis pendiri. Pendiri hanya memakai batas uang yang dikirim dari kontak itu. Kalau Anda mengirimnya dari alamat lain, pendiri tidak memakainya dan memakai 24 jam. Batas uang dari pesan lain atau dari tulisan di thread dari alamat lain, juga atas nama admin atau resolver, tidak dipakai.
- Putusan melawan provider yang memegang USDC memulai jam. Slash harus masuk paling lambat 24 jam sesudah putusan (`slash_deadline` di `dispute_view`), juga kalau batas uang lebih lambat.

**Waktu jawab.** Pendiri mengirim pertanyaan kepada kedua pihak, juga kepada pihak yang sudah menulis. Waktu jawabnya 24 jam sejak pertanyaan dikirim, bukan sejak dibaca. Di trade yang punya batas uang, waktu jawab di pertanyaan itu dihitung dengan batas uang yang Anda berikan. Kalau pendiri belum menerima batas uang dari kontak Anda itu, ia memakai 24 jam.

- Satu-satunya pengecualian adalah untuk putusan melawan provider yang memegang USDC. Waktu jawab provider berakhir 12 jam sebelum batas uang, kalau itu lebih cepat. Waktu jawab itu tidak pernah kurang dari 12 jam sejak pertanyaan dikirim.
- Pihak yang lain selalu mendapat 24 jam penuh sebelum putusan yang menguatkan hasil trade.
- **Kontak pihak.** Pendiri hanya menanyai kontak yang disimpan lolipay untuk alamat pihak itu, atau kontak yang ia tahu sendiri milik pemegang alamat itu. Pendiri mengambil alamat lengkap kedua pihak, 56 karakter, dari `get_trade` untuk trade id order di konsol yang ia tanyakan, dengan perintah baca di "Memutuskan dispute menggantikan resolver". Ia tidak pernah memakai alamat yang dipendekkan di konsol. Ia membaca kontak yang disimpan hanya dari database server, dengan alamat yang sama persis dengan alamat lengkap itu. Kontak yang disimpan lolipay ada dua. Yang pertama adalah kontak provider yang ditulis saat ia mendaftar sebagai provider sesudah masuk dengan dompet itu. Kontak di baris provider yang didaftarkan admin konsol tidak dihitung sebagai kontak yang disimpan. Kontak itu hanya dipakai kalau pendiri tahu sendiri kontak itu milik pemegang alamat itu. Pendiri mengenali baris itu dari baris `AdminAudit` dengan `action` `lp.register` untuk id `Lp` itu. `approvalNote` "Registered by admin" saja tidak cukup, karena bisa tertimpa. Baris `Lp` yang `createdAt`-nya sebelum 2026-08-22 00:00 UTC, atau sebelum baris `lp.register` yang paling awal, mana yang lebih lambat, dihitung sebagai baris yang didaftarkan admin konsol. Kalau pendiri tidak bisa memastikan baris itu tidak didaftarkan admin konsol, kontaknya juga tidak dihitung. Yang kedua adalah `Person.email` yang ditulis lewat SEP-12, untuk orang yang tertaut ke alamat itu lewat `WalletLink` yang `status`-nya `ACTIVE`. E-mail itu tidak dihitung kalau orang itu punya baris `KycVerification` dengan `customerRef` berbentuk `G…:<angka>` atau `M…`, karena alamat itu pernah masuk atas nama satu pengguna dari akun bersama. Baris seperti itu tidak selalu tertinggal. Karena itu, untuk alamat yang pendiri kenal sebagai akun bersama, misalnya akun bursa atau layanan dompet untuk banyak orang, e-mail itu juga tidak dihitung. Keduanya hanya sebaik server dan pengelolanya, seperti isi konsol. Pesan yang mengaku dari pihak itu tidak mengikat kontak ke alamat, kapan pun dikirim. Kontak dari tulisan resolver atau dari pesan lain juga tidak dipakai. Kalau pesannya tidak sampai, pendiri mencoba kontak lain yang memenuhi aturan ini dan mulai lagi. Kalau tidak ada kontak seperti itu, ia menulis "no contact found" di thread lewat kontak pendiri, dengan jam kirim, batas uang yang dipakai, nomor kasus, dan waktu jawab, seperti salinan pertanyaan. Pesan itu dihitung sebagai pertanyaan kepada pihak itu. Waktu jawabnya dihitung seperti di "Waktu jawab", sejak pesan itu. Pihak itu bisa dihitung didengar tanpa pernah tahu ada pertanyaan, juga kalau pesan gagal kirim yang diterima pendiri palsu. Pihak itu menanggung kerugian itu, bukan platform. Kerugian ini diterima hanya di testnet.
- Pendiri mengirim salinan setiap pertanyaan lewat kontak pendiri, dengan jam kirimnya, kontak yang ditanya, batas uang yang dipakai, dan nomor kasus. Pendiri mengambil nomor kasus dari order di konsol yang ia tanyakan. Begitu salinan itu ada, hitung sendiri waktu jawab menurut aturan di atas, dari batas uang Anda dan jam pertanyaan dikirim. Bandingkan hasilnya dengan waktu jawab di salinan. Bandingkan juga batas uang dan nomor kasus di salinan dengan yang Anda baca sendiri.
- Kalau waktu jawab di salinan lebih pendek dari hitungan Anda, minta pendiri mengirim koreksi kepada pihak yang menerima pertanyaan itu. Koreksi tidak pernah membuat waktu jawab lebih pendek dari yang sudah dikirim kepada pihak itu. Kalau waktu jawab di salinan lebih panjang dari hitungan Anda, waktu itu tetap.

**Waktu tanda tangan admin.** Ada dua, satu untuk setiap arah putusan. Admin menghitung keduanya dari waktu jawab yang berlaku, dan menuliskannya di thread. Jawaban siapa pun tidak menggesernya.

- Untuk putusan melawan provider yang memegang USDC, selama slash masih bisa membayar: 12 jam sesudah waktu jawab provider berakhir, tetapi tidak pernah lebih lambat dari 4 jam sebelum batas uang.
- Untuk putusan lain: 12 jam sesudah waktu jawab pihak yang dikalahkan berakhir.
- Slash masih bisa membayar selama settlement + 96 jam belum lewat dan `get_stake` untuk alamat di kolom "Yang di-slash" masih menunjukkan `staked` atau `unbonding` lebih dari 0. Itu tetap benar sesudah `unbond_available_at` lewat. Kalau `unbond_available_at` sudah lewat, hitung lagi waktu tanda tangan dengan batas uang settlement + 96 jam, dan tulis waktu baru di thread. Waktu jawab tidak dipendekkan karena itu. Kalau slash memang tidak bisa membayar lagi, pakai waktu untuk putusan lain, dan tulis waktu baru di thread. Kalau waktu jawab dikoreksi, hitung lagi kedua waktu tanda tangan dari waktu jawab yang baru, dan tulis di thread.
- Berapa lama dua kali tanda tangan di Varial atau Lab belum pernah diukur. Jadi 4 jam itu belum terbukti cukup. Kalau tidak cukup, slash bisa tidak masuk sebelum batas uang. Pengguna menanggung kerugian itu, bukan platform. Kerugian ini diterima hanya di testnet.

**Admin boleh menandatangani** kalau ketiga hal ini benar:

1. Waktu tanda tangan admin untuk putusan itu sudah lewat.
2. Pihak yang dikalahkan putusan itu sudah didengar.
3. Sudah 24 jam sejak dispute dibuka, yaitu `resolver_deadline` di `get_trade` sudah lewat.

Kalau pihak yang dikalahkan belum ditanya di dispute ini, waktu tanda tangannya belum ada. Jadi syarat nomor 1 di atas belum benar.

Kalau pendiri tidak pernah bertanya kepada sebuah pihak, admin tidak boleh memutuskan melawan pihak itu. Di trade yang belum selesai, USDC bisa tetap terkunci sampai resolver memutuskan, atau sampai pendiri bertanya dan waktunya lewat. Kedua pihak menanggung kerugian itu, bukan platform. Di trade yang sudah selesai, waktu untuk slash bisa habis. Pengguna menanggung kerugian itu, bukan platform. Kedua kerugian ini diterima hanya di testnet.

Di trade withdrawal (`flow` 1 di `get_trade`) yang belum selesai, kalau pengguna belum didengar lewat nomor 1 atau 2 di "Didengar", putusan 0 baru boleh ditandatangani 24 jam sesudah `resolver_deadline`. Saat itu sudah lewat paling sedikit 48 jam sejak pembayaran ditandai terkirim.

Putusan yang sudah ada di chain untuk dispute ini mengakhiri putusan admin untuk dispute itu. Slash sesudahnya tetap dikerjakan seperti di "Memutuskan dispute menggantikan resolver", kecuali dalam kedua keadaan di bawah ini. Kalau keduanya berlaku, ikuti keduanya.

**Lebih dari satu dispute sesudah settlement.** `liability_established` tetap true sesudah putusan berikutnya, juga kalau putusan berikutnya menguatkan hasil trade. `dispute_view` tidak menunjukkan apa putusan terakhir. Karena itu tentukan di sini dari **bacaan sebelum slash** yang terakhir di "Memutuskan dispute menggantikan resolver", bukan dari bacaan yang lebih awal. Bacaan itu memuat `provider_post_settle_used`, `recipient_post_settle_used` dan `resolver_post_settle_used` di `get_trade`, dan `is_disputed` di `dispute_view`. Setiap dispute sesudah settlement membuat satu dari ketiga flag itu true. Kalau paling banyak satu yang true, putusan dengan `liability_established` true adalah satu-satunya putusan sesudah settlement, dan slash dikerjakan seperti biasa. Kalau lebih dari satu yang true, Anda hanya mengirim slash sesudah putusan Anda sendiri yang masuk di chain untuk trade itu dan yang membatalkan hasil trade, dan hanya kalau `is_disputed` false. Putusan Anda sendiri adalah `resolve` lewat `admin-call` dengan `--caller <alamat admin>` pada dispute sesudah settlement, seperti di "Memutuskan dispute menggantikan resolver". Putusan yang ditandatangani dengan kunci resolver, lama atau baru, tidak pernah dihitung sebagai putusan Anda sendiri, juga kalau Anda sendiri yang menandatanganinya. Putusan Anda sendiri selalu yang terakhir. Kontrak menerimanya hanya lebih dari 24 jam sesudah dispute dibuka, dan kontrak tidak menerima `dispute_window` lebih dari 24 jam. Jadi putusan itu masuk sesudah `post_settle_deadline`, dan sesudah itu tidak ada dispute baru yang diterima. Dalam keadaan ini putusan resolver tidak membuat Anda mengirim slash, juga kalau putusan itu membatalkan hasil trade. Resolver tetap bisa mengirim slash itu sendiri. Kalau resolver tidak mengirimnya sebelum `slash_deadline`, pengguna tidak dibayar dari stake. Pengguna menanggung kerugian itu, bukan platform. Resolver juga masih bisa mengirim slash sesudah putusan berikutnya yang menguatkan hasil trade, karena `liability_established` tetap true. Provider menanggung kerugian itu, bukan platform. Kalau **bacaan sebelum slash** menunjukkan paling banyak satu flag true, dispute baru masih bisa dibuka sesudah bacaan itu dan sebelum slash Anda masuk. Slash Anda tetap bisa masuk, juga kalau dispute itu nanti diputuskan menguatkan hasil trade. Provider menanggung kerugian itu, bukan platform. Ketiga kerugian ini diterima hanya di testnet.

**Sesudah kunci resolver hilang atau dicuri.** Kapan "Kunci resolver hilang atau dicuri" dimulai tertulis di langkah itu. Sesudah `set-resolver` escrow selesai, kunci lama tidak bisa lagi memutuskan. Sejak Anda tahu sendiri, atau pesan dari kontak pendiri menyebut, kunci resolver hilang atau dicuri, Anda hanya mengirim slash sesudah putusan Anda sendiri (lihat "Lebih dari satu dispute sesudah settlement") yang masuk di chain untuk trade itu dan yang membatalkan hasil trade. Putusan yang ditolak, misalnya dengan `#13`, tidak dihitung. Kalau trade itu punya lebih dari satu dispute sesudah settlement, ikuti juga keadaan di atas. Aturan ini berlaku juga sebelum Anda memulai "Kunci resolver hilang atau dicuri", dan berlaku sampai tag rilis baru memuat aturan untuk keadaan ini. Putusan resolver, lama atau baru, tidak membuat Anda mengirim slash, juga kalau keempat syarat slash di "Memutuskan dispute menggantikan resolver" benar. Resolver baru tetap bisa mengirim slash untuk putusan itu sesudah `set-resolver` staking selesai, menurut pertimbangannya sendiri. Kalau resolver baru juga tidak mengirimnya sebelum `slash_deadline`, pengguna tidak dibayar dari stake. Pengguna menanggung kerugian itu, bukan platform. Kerugian ini diterima hanya di testnet.

**Pada 24 jam sesudah dispute**, kerjakan ketiga hal ini sekaligus, kalau belum:

1. Tanyakan kepada resolver di thread: "Bisakah Anda memutuskan dispute ini?" Jawabannya hanya penjelasan. Jangan menunggu jawabannya. Pertanyaan tentang slash baru dikirim saat putusan disiapkan, seperti di "Memutuskan dispute menggantikan resolver".
2. Ambil kunci offline.
3. Baca thread. Kalau salah satu pihak belum ditanya untuk dispute ini, minta pendiri menanyai pihak itu sekarang, dengan batas uang yang Anda baca.

- Baca thread sejak dispute dibuka, dan pegang kunci offline saat waktu jawab berakhir. Kalau batas uang kurang dari 48 jam sesudah pertanyaan, ambil kuncinya segera.
- Kalau batas dari `unbond_available_at` datang sebelum 24 jam sesudah dispute, hanya resolver yang bisa memutuskan sebelum batas itu. Jangan ganti resolver karena itu. Kalau resolver diam, admin tetap menunggu sampai ketiga hal di "Admin boleh menandatangani" benar, termasuk pihak yang dikalahkan sudah didengar, dan memutuskan menurut siapa yang berhak. Kalau putusannya melawan provider yang memegang USDC, kirim slash P dari stake yang tersisa langsung sesudah putusan, sebelum `slash_deadline` di `dispute_view`. Bagian `unbonding` yang sudah ditarik provider tidak bisa diambil lagi. Pengguna menanggung kerugian itu, bukan platform. Kerugian ini diterima hanya di testnet.
- Jawaban sebuah pihak hanya sebaik e-mail atau chat pihak itu. Kalau orang lain memalsukannya, pihak itu bisa dihitung sudah didengar sebelum ia menjawab. Ia bisa kalah karena itu, dan waktu tunggu di aturan withdrawal di atas tidak berlaku lagi. Pihak itu menanggung kerugian itu, bukan platform. Kerugian ini diterima hanya di testnet.
- Kalau batas uang salah dibaca, atau belum Anda berikan saat pertanyaan dikirim, waktu jawab yang sudah dikirim tidak dipendekkan. Waktu untuk slash bisa habis sebelum admin boleh menandatangani. Pengguna menanggung kerugian itu, bukan platform. Kerugian ini diterima hanya di testnet.

Contoh, dalam jam sesudah settlement, dengan batas uang di jam 96:

| Kasus | Waktu jawab berakhir | Admin boleh menandatangani mulai | Sisa untuk slash |
|---|---|---|---|
| Ditanya di jam 48 | 72 | 84 | 12 jam |
| Ditanya di jam 70, dijawab atau tidak | 84 | 92 | 4 jam |
| Ditanya di jam 83, jawaban provider diteruskan lewat kontak pendiri di jam 84 | 95 | 92 | 4 jam |
| Ditanya di jam 83, tidak dijawab | 95 | 95, langsung | 1 jam |
| Ditanya di jam 86, tidak dijawab | 98 | 110. Tulis waktu baru di thread begitu slash tidak bisa membayar lagi | Tidak ada. Slash tidak bisa membayar lagi |
| Untuk menguatkan hasil trade, ditanya di jam 70 | 94, waktu jawab pengguna | 106 | Tidak ada slash |

**Catatan di thread.** Ada satu thread e-mail untuk setiap order, antara pendiri, resolver, dan admin, dengan nomor kasus sebagai subjek. Thread itu catatan. Yang menentukan tetap sumber di "Apa yang dipercaya". Pendiri menulis siapa yang ditanya, lewat kontak apa, dan jam berapa (UTC), salinan pertanyaannya, dan jawaban-jawabannya. Admin menulis batas uang, kedua waktu tanda tangan, dan hash putusan. Yang ditulis pendiri hanya dihitung kalau dikirim lewat kontak pendiri. Kalau kontak pendiri adalah alamat e-mail di thread, tulisan dari alamat itu sudah dikirim lewat kontak itu. Pendiri hanya memakai tulisan Anda di thread kalau dikirim dari kontak Anda yang menerima pesan rilis pendiri. Tulisan dari alamat lain di thread hanya penjelasan, untuk Anda dan untuk pendiri, juga kalau tulisan itu atas nama admin atau resolver.

### Memindahkan peran admin

Memindahkan peran admin ke akun lain **bukan** cara pemulihan biasa. Admin baru harus menandatangani *authorization entry*, dan di Lab itu hanya bisa dengan menempel secret key.

## 9. Yang terbukti dan yang belum

**Terbukti di testnet**, dengan kunci percobaan yang ditandatangani lewat CLI:

- Sembilan transaksi dalam urutan di atas, dengan `verify.sh` 19/19 di kedua tahap. `verify.sh` juga terbukti menolak pengaturan kunci yang salah.
- `prove-backup` ditolak jaringan kalau ditandatangani kunci lain, dan `check` menolak selama A belum membuktikan diri.
- Pada pengaturan akhir 2 / 2 / 2, perangkat admin sendirian ditolak. A sendirian berhasil, B sendirian berhasil.
- `final-admin-signers` dan `add-offline-key` menolak kunci tanpa `prove-key`, dengan transaksi yang gagal, dengan bukti dari akun lain, dan kalau akun kunci itu diubah sesudah `prove-key`.
- Kedua urutan penggantian kunci offline. Pada kunci yang dicuri, pencurinya lebih dulu menambah kunci hash, transaksi yang ditandatangani di muka, dan kunci asing, lalu mengubah batas dan bobot perangkat. `repair-admin` memulihkan semuanya dalam satu transaksi. Urutan kunci hilang berjalan dengan perangkat admin sudah dicabut. Waktu itu `config.env` baru diubah sesudah kunci lama dicabut. Sekarang `config.env` diubah sebelum pencabutan. Transaksinya sama, tetapi urutan yang baru ini belum dijalankan di testnet.
- `repair-admin` menolak kalau bobot kunci Anda sudah terlalu rendah. Langkah yang menolak karena keadaan akun tidak meninggalkan file.
- Pencuri mengembalikan akun admin ke bentuk sebelum bagian 7. `repair-admin` memulihkannya, baik saat B yang dicuri maupun saat A yang dicuri, dan sesudahnya `final-admin-signers` menolak walaupun bukti lama B masih ada.
- `repair-admin` yang terkirim sebelum transaksi 9, dan cara memasang B sesudahnya.
- `add-offline-key` gagal karena saldo akun admin kurang, dan berhasil setelah saldonya ditambah. Langkah itu juga menolak selama ada kunci asing di akun admin.
- `signed-by` menyebut kunci yang benar pada transaksi pencurian percobaan, juga pada panggilan kontrak yang biayanya dibayar akun lain. Kunci lain dengan empat byte terakhir yang sama tidak dianggap kunci Anda, tetapi itu hanya diuji tanpa jaringan. Begitu juga `UNCLEAR`, otorisasi yang sudah kedaluwarsa, dan jawaban Horizon yang bentuknya salah.
- Putusan admin ditolak jaringan sebelum 24 jam sejak dispute lewat (`#12`), dan slash oleh admin ditolak sebelum ada putusan (`#20`).
- Akun admin yang sudah tidak ada: `verify.sh` dan semua langkah menolak dengan `cannot read account`.
- Kunci B dipasang setelah perangkat admin dicabut.
- Penggantian resolver di kedua kontrak. `set-resolver` menolak resolver yang belum menandatangani `resolver-signers`.
- Perangkat admin dicabut sambil perangkat itu terus mengirim transaksi.
- Alur dispute lengkap: top-up, refund setelah tenggat, dispute oleh user, putusan Release oleh resolver, slash. Stake provider turun dari 10 ke 0 dan user menerima 10.
- Putusan dan slash oleh admin setelah 24 jam lewat, untuk trade yang sudah selesai: putusan 0 ditandatangani B dan putusan 1 ditandatangani C, masing-masing sendirian. User menerima seluruh slash.
- `restore-settings`, ditandatangani B sendirian, mengembalikan pengaturan yang diubah pencuri dengan kunci C: empat nilai di escrow dan tiga di staking. Sesudahnya `verify.sh` 19/19.
- `build.sh` menerima tag yang cocok dan menolak tag yang salah satu angkanya berbeda.

**Hanya ditiru:** perhitungan biaya oleh Lab. Pustaka versi yang sama dengan Lab (17.4.0) dijalankan di terminal, bukan di halaman Lab.

**Belum terbukti sama sekali:**

- Varial menandatangani apa pun, termasuk upload kode escrow yang besarnya sekitar 26 KB.
- Apa yang ditampilkan Varial sebelum Anda menyetujui transaksi. Tabel di bagian 4 bergantung pada ini. Kalau percobaan menunjukkan Varial tidak menampilkan isinya, berhenti dan laporkan.
- Varial dengan kunci offline menandatangani transaksi yang operasinya milik akun admin. Transaksi 2 dan 9, dan hampir semua langkah di bagian 8, bergantung pada ini.
- Varial dan Lab dengan `repair-admin`: transaksi dengan beberapa operasi, termasuk kunci hash dan transaksi yang ditandatangani di muka.
- Putusan admin untuk trade yang belum selesai, dan putusan admin yang menguatkan hasil trade.
- Berapa lama putusan dan slash makan waktu dengan kunci offline sungguhan di Varial atau Lab. Di percobaan, dengan kunci CLI di server, dari putusan sampai slash makan waktu 20 dan 30 detik. Waktu menandatangani tidak diukur, jadi angka itu bukan ukuran untuk orang.
- Penolakan kunci yang pernah terpasang di akun admin, saat memasang kunci di testnet. Sejauh ini diuji tanpa jaringan, dan pemeriksaannya saja dicoba pada riwayat akun percobaan.
- `restore-settings` dengan nilai `paused` yang berbeda, penolakannya dengan `names another admin` dan `has not signed resolver-signers`, dan urutan dengan `repair-admin` lebih dulu. Penolakan itu sejauh ini hanya diuji tanpa jaringan.
- Cara mencari transaksi asing di halaman stellar.expert.
- Cara memeriksa di tabel "Kalau gagal, atau Anda tidak yakin sudah terkirim".
- `verify.sh` dari clone dan build komputer kedua (bagian 6). Urutan perintahnya hanya dicoba di server yang sama, tanpa jaringan.
- Acuan, lembar acuan, dan cutover oleh pengelola server dengan acuan (bagian 7).
- Build di komputer lain. Semua build sejauh ini dari satu server.
- Semua langkah dengan kode dari tag rilis, karena tag itu belum ada.

**Sebelum deploy sungguhan, jalankan percobaan ini dengan akun Varial percobaan**, memakai kode dari tag rilis. Selain empat dompet di bagian 1, siapkan tiga lagi: C, D, dan resolver baru. Dompet percobaan tidak dipakai lagi untuk deploy sungguhan.

1. Bagian 1 sampai 7, dengan acuan percobaan dan lembar acuan percobaan (bagian 7). Pengelola hanya mencatat acuan percobaan di kertas berjudul "PERCOBAAN" dengan tanggalnya. Ia tidak pernah menyimpan atau mengetik catatan itu di server, dan hanya mengetik `config.env` darinya di komputer cutover. Butir (f) juga berlaku di percobaan. Ia mengerjakan langkah 5 di "Setelah itu baru cutover" tanpa memindahkan server. Hasilnya harus berakhir `mode real: 19/19 match`. Pemberitahuannya memakai daftar di langkah 6 bagian 7, dengan "Percobaan" di tempat "Cutover", dan "Percobaan berakhir 19/19." di tempat kalimat pertama. Sesudah pemberitahuan itu, ia memusnahkan catatan percobaan. Acuan percobaan diberikan saat bertemu langsung seperti di langkah 4 bagian 7. Pengelola menjalankan `verify.sh` percobaan itu di komputer lain, bukan di server, seperti di bagian 7.
2. Minta pengelola server menyiapkan satu transaksi yang memasang dua kunci asing di akun admin percobaan: satu kunci hash (`X…`) dan satu transaksi yang ditandatangani di muka (`T…`). Tanda tangani dengan A di Varial dan kirim. `verify.sh … final` harus menunjukkan keduanya sesudah `got`. Kalau tidak, percobaan ini tidak membuktikan apa pun. Ini satu-satunya file dari orang lain yang boleh ditandatangani di README ini, karena yang menandatangani adalah kunci A percobaan pada akun admin percobaan. Di Varial, akun di dalam operasi harus akun admin percobaan, dan operasinya hanya dua kunci itu.
3. `repair-admin <A>`, yang mencabut B dan kedua kunci asing itu. Periksa bahwa Varial menampilkan ketiganya dengan bobot 0. Lalu `prove-key <C>` dan `add-offline-key <A> <C>`. Isi `ADMIN_BACKUP_2` dengan C. `verify.sh … final` harus berakhir `mode real: 19/19 match`.
4. `remove-device <A>`. `verify.sh … no-device` harus berakhir `mode real: 19/19 match`.
5. `prove-key <D>`, lalu `add-offline-key <C> <D>`. Isi `ADMIN_BACKUP` dengan C dan `ADMIN_BACKUP_2` dengan D, lalu `remove-offline-key <C> <A>`. `verify.sh … no-device` harus berakhir `mode real: 19/19 match`.
6. `restore-settings <C> escrow` dan `restore-settings <C> staking`. Terminal harus menulis `unchanged` di setiap nilai. `verify.sh … no-device` harus berakhir `mode real: 19/19 match`.
7. Ganti resolver, ditandatangani C. `verify.sh … no-device` harus berakhir `mode real: 19/19 match`.
8. Pause, lalu buka lagi, ditandatangani D.
9. Coba cara memeriksa di bagian 4, "Kalau gagal, atau Anda tidak yakin sudah terkirim", pada tiga transaksi: satu yang berhasil dari percobaan ini, satu yang gagal (minta hash-nya ke pengelola server), dan satu pause yang Anda siapkan tetapi tidak Anda kirim. Untuk setiap transaksi, tulis dulu jawaban Anda, lalu cocokkan dengan yang sebenarnya.

Tanpa percobaan itu, bagian 7 tidak boleh dikerjakan, dan tanpa bagian 7 tidak ada cutover. Deploy sungguhan mulai lagi dari bagian 1 dengan akun baru, `out/config.env` baru, dua salt baru, lembar acuan baru, dan acuan deploy sungguhan yang baru. Musnahkan lembar acuan percobaan. Hash semua transaksi percobaan CLI bisa diminta ke pengelola server.

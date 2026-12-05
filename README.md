<p align="center"><img src="docs/logo.png" width="96" alt=""></p>

# স্রোত (Srot)

**Windows-এর জন্য ফ্রি, ওপেন সোর্স, বাংলা ডাউনলোড ম্যানেজার।**
A free, open-source download manager for Windows with a Bangla interface.

**[⬇ ডাউনলোড (Windows installer)](https://github.com/riaz9191/srot/releases/latest/download/Srot-Setup.exe)** ·
[Portable .exe](https://github.com/riaz9191/srot/releases/latest/download/Srot-Portable.exe) ·
[Browser extension](https://github.com/riaz9191/srot/releases/latest/download/srot-extension.zip) ·
[Website](https://riaz9191.github.io/srot/)

![Srot main window](docs/screenshots/main-bn-1280.jpg)

## বৈশিষ্ট্য / Features

- **একাধিক সংযোগ** — each file is split across up to 32 connections (8 by default); finished connections take over half of the largest remaining range, so all stay busy to the end.
- **BDIX সার্ভার** — `http://` and `ftp://` both work with multiple connections and resume (FTP uses REST offsets).
- **ফোল্ডার ডাউনলোড** — paste a server folder link (Apache/nginx/h5ai index page or FTP folder), optionally include subfolders, filter by name/type, and queue the files you tick. Keeps the subfolder structure.
- **সার্টিফিকেট ত্রুটি** — optional switch to accept self-signed/expired HTTPS certificates (some BDIX servers need it).
- **থামান ও আবার চালু করুন** — pause/resume, survives app restarts and dropped connections (8 retries per connection).
- **ব্রাউজার এক্সটেনশন** — Chrome/Edge extension catches downloads, adds a floating video button and right-click menu, and lists video/audio files found on a page.
- **ক্লিপবোর্ড** — copy a download link and Srot offers to download it. Drag & drop links onto the window.
- **সারি ও সময়সূচি** — queue, start at a set time, stop at a set time, then quit/sleep/shut down.
- **গতিসীমা** — global speed limit; max simultaneous downloads.
- **ধরন অনুযায়ী ফোল্ডার** — Video, Music, Documents, Programs, Compressed, Images.
- **বাংলা ও English**, light and dark theme, tray icon, notifications, update check.

## ব্রাউজার এক্সটেনশন যুক্ত করা

1. Download and unzip `srot-extension.zip` (or open *Settings → Browser → Open extension folder*).
2. Open `chrome://extensions` (Edge: `edge://extensions`) and turn on **Developer mode**.
3. Click **Load unpacked** and choose the folder.

The extension talks to the app on `127.0.0.1:47149` only.
Reload the extension and open pages after updating it. The video button and right-click menu can send direct HTTP(S) media URLs to Srot. Blob, DRM-protected, and segmented streams may not be downloadable as a single file; check the extension's media list for detected direct files.

## Windows SmartScreen

The .exe is not code-signed yet, so Windows may show "unknown publisher". Click **More info → Run anyway**.

## Development

```bash
npm install
npm start          # run the app
npm test           # download engine tests
npm run shots      # regenerate landing-page screenshots (demo data)
npm run icons      # render icons from build/logo.svg
npm run dist:win   # build Windows installer + portable (on Windows)
```

Releases: push a tag like `v1.0.1`; GitHub Actions builds the Windows `.exe` files and publishes them with the extension zip.

## License

MIT

# İŞKUR Timesheet System (Puantaj Sistemi) · Version 1

A web-based timesheet system for university students working part-time under Türkiye's İŞKUR youth employment program. Built with **Google Apps Script** on top of **Google Sheets**, designed for **50 university units and 515 student workers**.

> 🇹🇷 Türkçe özet aşağıda.

![Unit screen: monthly attendance grid](docs/unit-grid.png)

## The problem

Every month, each unit (faculty, library, IT department and so on) has to report which days its student workers worked. The university had been using a system borrowed from another university. When it was dropped, the process was about to fall back to paper forms and manual data entry by the İŞKUR office.

I was working in the office as a part-time student myself, so I proposed and built a replacement on my own initiative: something every unit could use from a browser, that enforced the program rules automatically, and that kept the office's master spreadsheet as the single source of truth.

## Version 1 and what came next

This repository is **Version 1**, the Google Apps Script system I designed and built. The university's Digital Transformation team later took this system as the basis for the official web version on the university's campus site (BANÜ Kampüs), moving it from Apps Script to a full web application. That web version was built by the team, not by me; this repo covers only my Version 1.

## Features

**For units (web app)**
- Login per unit; each unit only sees its own students
- Monthly grid: click a day to mark it worked, then save
- Rule checks while you click: max 3 days per week (Mon–Sun), no weekends, holidays, contract start/end dates, remaining day allowance per student (limits are configurable in the `Ayarlar` sheet)
- Hours are calculated automatically (7.5 h per working day by default)
- Unsaved changes are highlighted and can be undone before saving
- Months that the office has locked become read-only

**For the İŞKUR office (Google Sheets menu)**
- One-click setup of all sheets (`Settings`, `Units`, `Students`, `Months`, `Holidays`, `Log`)
- Generate a new month sheet in the same layout as the official İŞKUR form
- Add students who join mid-month, re-run rule checks for a whole month
- Direct edits in the sheet are checked too: a warning column turns red when a weekly limit is exceeded
- Audit log: who changed which student's days, when, old vs new values

**Security and reliability**
- Unit passwords are stored as **SHA-256 hashes**, never in plain text; a menu command hashes any plain values
- Units can have more than one authorized person, each with their own password
- **Brute-force protection:** 5 failed logins lock that unit for 15 minutes
- **Concurrency:** writes go through `LockService`, so two units saving at the same time cannot overwrite each other
- Session tokens kept in `CacheService` with a 6-hour expiry
- Units never get access to the spreadsheet itself, only to the web app link

## Architecture

```
Browser (Index.html)                Google Apps Script (Code.gs)            Google Sheets
───────────────────                ─────────────────────────────            ─────────────
unit login, monthly grid  ──────►  giris()  / ayGetir() / kaydet()  ──────►  Units, Students,
client-side rule hints    google.  rule checks, LockService, hashing         month sheets (2026-11 …),
                          script.  CacheService sessions                    Holidays, Settings, Log
                          run      onOpen() menu, onEdit() checks   ◄──────  office edits directly
```

- `src/Code.gs` – server side: web app entry point, authentication, reading/writing month sheets, rule engine, office menu commands
- `src/Index.html` – single-page client (HTML/CSS/vanilla JS), talks to the server through `google.script.run`
- `src/appsscript.json` – project manifest (V8 runtime, Europe/Istanbul time zone)
- `demo/index.html` – a self-contained demo that replaces Apps Script with a fake in-browser server so it runs without a Google account

## Try the demo

Download `demo/index.html` and open it in a browser. Pick any unit and log in with `12345678901`. All names and numbers in the demo are fictional, and changes are saved only in your browser's local storage.

| Login | Office view (master sheet) |
|---|---|
| ![Login](docs/login.png) | ![Office table](docs/office-table.png) |

## Setup (on your own Google account)

1. Create a new Google Sheet and open **Extensions › Apps Script**.
2. Paste `src/Code.gs` into the default script file and add an HTML file named `Index` with the contents of `src/Index.html`.
3. Reload the sheet. A **Puantaj** menu appears; run **İlk kurulum** (initial setup) and accept the permissions.
4. Fill in the `Birimler` (units) and `Ogrenciler` (students) sheets, then run **Boş birim şifrelerini üret** to generate unit passwords.
5. **Deploy › New deployment › Web app**, execute as *Me*, access *Anyone*. Send the link to the units.
6. Each month run **Yeni ay sayfası oluştur** to create the month sheet. After the office submits to İŞKUR, set the month to `KİLİTLİ` (locked) in the `Aylar` sheet.

## What I learned

- Designing around real users: unit staff with very different levels of computer experience, and an office that wanted to keep working in a spreadsheet
- Turning written program rules into code that both blocks mistakes in the UI and re-checks on the server
- Basic security practices: hashing, rate limiting, session expiry, least privilege
- Handling concurrent writes in a platform without a real database

I used AI coding assistants while writing the code; the problem analysis, workflow, rules and testing with the office were my work.

---

## 🇹🇷 Türkçe özet

Üniversitede İŞKUR kapsamında kısmi zamanlı çalışan öğrencilerin aylık puantajını birimlerin web üzerinden girmesini sağlayan sistem. Google Apps Script + Google E-Tablolar ile yazıldı; 50 birim ve 515 öğrenci için tasarlandı.

Önceki sistem bırakılınca süreç elle yürümeye başlıyordu; ofiste kısmi zamanlı öğrenci olarak çalışırken kendi girişimimle bu sistemi geliştirdim. Bu repo sistemin **1. sürümüdür** (Apps Script). Üniversitenin Dijital Dönüşüm ekibi daha sonra bu sistemi temel alarak BANÜ Kampüs sitesindeki resmi web sürümünü geliştirdi. Web sürümünü ekip yazdı; bu repo yalnızca benim geliştirdiğim 1. sürümü içerir.

Öne çıkanlar: birim bazlı giriş, haftalık gün/saat sınırı kontrolleri, tatil ve sözleşme tarihi kontrolü, ay kilitleme, değişiklik kaydı (log), SHA-256 ile saklanan şifreler, 5 hatalı denemede 15 dakika kilit, LockService ile eşzamanlı kayıt güvenliği.

Demo: `demo/index.html` dosyasını tarayıcıda açın, herhangi bir birimi seçip `12345678901` ile giriş yapın. Demodaki tüm veriler kurgusaldır.

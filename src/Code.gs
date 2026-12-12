/**
 * İŞKUR Puantaj Sistemi — sunucu tarafı (Google Apps Script)
 *
 * Bu kod, ofisin ANA Google Sheets dosyasına bağlı (Uzantılar > Apps Script) çalışır.
 * - Birimler web uygulamasına "birim + şifre" ile girer, sadece kendi öğrencilerini görür.
 * - Yaptıkları değişiklikler doğrudan bu dosyadaki ay sayfasına (ör. "2026-11") yazılır.
 * - Ofis, ay sayfalarını doğrudan düzenleyebilir; kural kontrolü otomatik çalışır.
 */

var SAYFA = { AYAR: 'Ayarlar', BIRIM: 'Birimler', OGR: 'Ogrenciler', AYLAR: 'Aylar', TATIL: 'Tatiller', LOG: 'Log' };
var BILGI_SUTUN = 4;            // A: Öğrenci No, B: Ad Soyad, C: Birim Kodu, D: Birim
var ISARET = 'X';               // çalıştığı gün
var GUN_ADLARI = ['Pt', 'Sa', 'Ça', 'Pe', 'Cu', 'Ct', 'Pz'];
var OTURUM_SURESI = 6 * 60 * 60; // saniye
var GUN_MS = 86400000;

/* =========================================================
 * WEB UYGULAMASI
 * ========================================================= */

function doGet() {
  var baslik = ayarlar_().baslik;
  var t = HtmlService.createTemplateFromFile('Index');
  t.baslik = baslik;
  return t.evaluate()
    .setTitle(baslik)
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

/** Giriş ekranındaki birim listesi (combobox). */
function birimListesi() {
  return birimler_()
    .filter(function (b) { return b.aktif; })
    .map(function (b) { return { kod: b.kod, ad: b.ad }; })
    .sort(function (a, b) { return a.ad.localeCompare(b.ad, 'tr'); });
}

function giris(kod, sifre) {
  kod = str_(kod);
  var cache = CacheService.getScriptCache();
  var hataAnahtar = 'hata_' + kod;
  var hataSayisi = Number(cache.get(hataAnahtar) || 0);
  if (hataSayisi >= 5) {
    throw new Error('Çok fazla hatalı deneme yapıldı. Lütfen 15 dakika sonra tekrar deneyin.');
  }
  var b = birimler_().filter(function (x) { return x.kod === kod && x.aktif; })[0];
  var sira = b ? sifreSirasi_(b.sifre, sifre) : -1;
  if (sira < 0) {
    cache.put(hataAnahtar, String(hataSayisi + 1), 900);
    throw new Error('Birim veya şifre hatalı.');
  }
  cache.remove(hataAnahtar);
  // Birden fazla yetkili: C sütunundaki adlar da aynı sırayla ";" ile ayrılır.
  b.kisi = parcala_(b.yetkili, false)[sira] || '';
  var token = Utilities.getUuid();
  cache.put('oturum_' + token, kod + '|' + b.kisi, OTURUM_SURESI);
  return oturumCevabi_(token, b);
}

/**
 * Şifre kontrolü. Birimler sayfasındaki şifre düz metin (ör. TC) ya da
 * "Şifreleri gizle" komutuyla üretilmiş "sha256:..." özeti olabilir.
 */
function sifreDogru_(kayitli, girilen) {
  return sifreSirasi_(kayitli, girilen) >= 0;
}

/**
 * Bir birimin birden fazla yetkilisi olabilir: Şifre hücresine TC'ler ";" ile ayrılarak yazılır
 * (ör. "11111111111; 22222222222"). Eşleşen şifrenin sırasını döndürür, eşleşme yoksa -1.
 */
function sifreSirasi_(kayitli, girilen) {
  girilen = str_(girilen).replace(/\s+/g, '');
  if (!girilen) return -1;
  var parcalar = parcala_(kayitli, true);
  var ozet = null;
  for (var i = 0; i < parcalar.length; i++) {
    var p = parcalar[i];
    if (p.indexOf('sha256:') === 0) {
      if (ozet === null) ozet = sifreOzeti_(girilen);
      if (p === ozet) return i;
    } else if (p === girilen) {
      return i;
    }
  }
  return -1;
}

/** "a; b" biçimindeki hücreyi parçalara ayırır. bosluksuz: şifreler için boşlukları da siler. */
function parcala_(deger, bosluksuz) {
  return str_(deger).split(/[;\n]/).map(function (x) {
    x = String(x).trim();
    return bosluksuz ? x.replace(/\s+/g, '') : x;
  }).filter(function (x) { return x !== ''; });
}

function sifreOzeti_(s) {
  var bayt = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, 'iskur-puantaj:' + s, Utilities.Charset.UTF_8);
  return 'sha256:' + bayt.map(function (b) { return ('0' + (b & 255).toString(16)).slice(-2); }).join('');
}

/** Sayfa yenilendiğinde oturumu sürdürmek için. */
function oturumBilgisi(token) {
  var b = oturum_(token);
  return oturumCevabi_(token, b);
}

function cikis(token) {
  CacheService.getScriptCache().remove('oturum_' + token);
  return true;
}

function oturumCevabi_(token, b) {
  var aylar = aylar_();
  var buAy = Utilities.formatDate(new Date(), tz_(), 'yyyy-MM');
  var varsayilan = '';
  aylar.forEach(function (a) { if (a.ay === buAy) varsayilan = a.ay; });
  if (!varsayilan) {
    var acik = aylar.filter(function (a) { return !a.kilitli; });
    varsayilan = acik.length ? acik[0].ay : (aylar.length ? aylar[0].ay : '');
  }
  return { token: token, birim: { kod: b.kod, ad: b.ad, yetkili: b.yetkili }, aylar: aylar, varsayilanAy: varsayilan };
}

/** Bir ayın, giriş yapan birime ait öğrenci puantajları. */
function ayGetir(token, ay) {
  var b = oturum_(token);
  var a = ayBul_(ay);
  var c = baglam_(ay);
  var ogrenciler = [];
  c.veri.satirlar.forEach(function (s) {
    if (s.birim !== b.kod) return;
    var kapali = [];
    for (var d = 1; d <= c.n; d++) {
      if (sozlesmeDisi_(c.ogr[s.no], tarih_(c.y, c.m, d))) kapali.push(d);
    }
    var o = c.ogr[s.no];
    ogrenciler.push({ no: s.no, ad: s.ad, gunler: s.gunler, kapali: kapali, komsu: komsuTarihler_(s.no, c),
      hak: o && o.hak !== null ? o.hak : null, diger: c.digerKullanim[s.no] || 0 });
  });
  ogrenciler.sort(function (x, y) { return x.ad.localeCompare(y.ad, 'tr'); });

  var haftaGunleri = [];
  for (var g = 1; g <= c.n; g++) haftaGunleri.push(haftaGunu_(tarih_(c.y, c.m, g)));

  return {
    ay: ay, yil: c.y, ayNo: c.m, gunSayisi: c.n,
    haftaGunleri: haftaGunleri,
    tatiller: c.tatilGunleri,
    haftaSonuIzinli: c.ayr.haftaSonu,
    maxGun: c.ayr.maxGun,
    gunlukSaat: c.ayr.saat,
    kilitli: a.kilitli,
    kalanBaslangic: c.ayr.kalanBaslangic,
    ogrenciler: ogrenciler
  };
}

/**
 * Birimin değişikliklerini kaydeder.
 * degisiklikler: [{ no, eski:[gün], yeni:[gün] }]
 * "eski", birimin ekranı açtığı andaki hâlidir; o arada ofis değiştirdiyse kayıt reddedilir (çakışma).
 */
function kaydet(token, ay, degisiklikler) {
  var b = oturum_(token);
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) throw new Error('Sistem şu an meşgul, lütfen birkaç saniye sonra tekrar deneyin.');
  try {
    var a = ayBul_(ay);
    if (a.kilitli) throw new Error('Bu ay kilitlenmiş, değişiklik yapılamaz. Lütfen İŞKUR ofisiyle iletişime geçin.');
    var c = baglam_(ay);
    var zaman = new Date();
    var sonuc = [], loglar = [];

    (degisiklikler || []).forEach(function (dg) {
      var no = str_(dg.no);
      var s = c.veri.satirMap[no];
      if (!s || s.birim !== b.kod) {
        sonuc.push({ no: no, durum: 'hata', mesaj: 'Öğrenci biriminizde bulunamadı.' });
        return;
      }
      var eski = gunNormalize_(dg.eski, c.n);
      var yeni = gunNormalize_(dg.yeni, c.n);
      if (eski.join(',') !== s.gunler.join(',')) {
        sonuc.push({ no: no, durum: 'cakisma', gunler: s.gunler,
          mesaj: s.ad + ': kayıt siz sayfayı açtıktan sonra ofis tarafından değiştirilmiş. Güncel hâli yüklendi, lütfen kontrol edip tekrar kaydedin.' });
        return;
      }
      if (yeni.join(',') === s.gunler.join(',')) {
        sonuc.push({ no: no, durum: 'ok', gunler: s.gunler });
        return;
      }
      // Yeni eklenen günler izinli mi?
      var hatalar = [];
      yeni.forEach(function (d) {
        if (s.gunler.indexOf(d) >= 0) return;
        var neden = gunEngeli_(d, c, c.ogr[s.no]);
        if (neden) hatalar.push(neden);
      });
      // Haftalık sınır (aylar arası haftalar dahil)
      var tarihler = yeni.map(function (d) { return tarih_(c.y, c.m, d); }).concat(komsuTarihler_(no, c));
      haftaIhlalleri_(tarihler, c.y, c.m, c.ayr.maxGun).forEach(function (h) {
        hatalar.push(haftaMetni_(h, c.ayr.maxGun));
      });
      // Kalan gün hakkı: sadece gün sayısı artıyorsa engelle (silmeye her zaman izin ver)
      var hak = c.ogr[no] ? c.ogr[no].hak : null;
      if (hak !== null) {
        var yeniToplam = toplamKullanim_(no, yeni, c), eskiToplam = toplamKullanim_(no, s.gunler, c);
        if (yeniToplam > hak && yeniToplam > eskiToplam) {
          hatalar.push('Gün hakkı yetersiz: toplam hakkı ' + hak + ' gün, şu ana kadar ' + eskiToplam +
            ' gün işaretli; en fazla ' + Math.max(0, hak - eskiToplam) + ' gün daha eklenebilir.');
        }
      }
      if (hatalar.length) {
        sonuc.push({ no: no, durum: 'hata', mesaj: s.ad + ': ' + hatalar.join(' ') });
        return;
      }
      var satir = [];
      for (var d = 1; d <= c.n; d++) satir.push(yeni.indexOf(d) >= 0 ? ISARET : '');
      c.veri.sh.getRange(s.satir, BILGI_SUTUN + 1, 1, c.n).setValues([satir]);
      c.veri.sh.getRange(s.satir, BILGI_SUTUN + c.n + 3, 1, 3).setValues([['', zaman, 'Birim: ' + b.ad + (b.kisi ? ' · ' + b.kisi : '')]]);
      loglar.push([zaman, b.kisi ? 'Birim (' + b.kisi + ')' : 'Birim', b.kod, no, s.ad, ay, s.gunler.join(','), yeni.join(',')]);
      s.gunler = yeni;
      sonuc.push({ no: no, durum: 'ok', gunler: yeni });
    });

    if (loglar.length) {
      var log = sayfa_(SAYFA.LOG);
      log.getRange(log.getLastRow() + 1, 1, loglar.length, loglar[0].length).setValues(loglar);
    }
    SpreadsheetApp.flush();
    return { sonuc: sonuc };
  } finally {
    lock.releaseLock();
  }
}

/* =========================================================
 * OFİS TARAFI: MENÜ, KURULUM, AY SAYFALARI
 * ========================================================= */

function onOpen() {
  SpreadsheetApp.getUi().createMenu('Puantaj')
    .addItem('İlk kurulum (sayfaları oluştur)', 'kurulum')
    .addItem('Boş birim şifrelerini üret', 'sifreUret')
    .addItem('Şifreleri gizle (TC\'leri tabloda gizle)', 'sifreleriGizle')
    .addItem('Öğrencilerin kalan günlerini hesapla', 'kalanGunleriHesapla')
    .addSeparator()
    .addItem('Yeni ay sayfası oluştur', 'yeniAy')
    .addItem('Bu ay sayfasına eksik öğrencileri ekle', 'ayEsitle')
    .addItem('Bu ay sayfasında kural kontrolü yap', 'kuralKontrolu')
    .addToUi();
}

function kurulum() {
  var ss = ss_();
  var olustur = function (ad, basliklar, ornek) {
    var sh = ss.getSheetByName(ad);
    if (sh) return sh;
    sh = ss.insertSheet(ad);
    sh.getRange(1, 1, 1, basliklar.length).setValues([basliklar]).setFontWeight('bold').setBackground('#e8eef7');
    sh.setFrozenRows(1);
    if (ornek && ornek.length) sh.getRange(2, 1, ornek.length, ornek[0].length).setValues(ornek);
    return sh;
  };

  var ayar = olustur(SAYFA.AYAR, ['Ayar', 'Değer', 'Açıklama'], [
    ['UygulamaBasligi', 'İŞKUR Puantaj Sistemi', 'Web sayfasının başlığı'],
    ['HaftalikMaxGun', 3, 'Bir haftada (Pazartesi–Pazar) en fazla işaretlenebilecek gün'],
    ['GunlukSaat', 7.5, 'Bir çalışma gününün saati'],
    ['HaftaSonuIzinli', 'EVET', 'Cumartesi/Pazar işaretlenebilir mi? (EVET / HAYIR)'],
    ['KalanGunBaslangic', '', 'Ogrenciler G sütunundaki gün hakkı bu tarihten itibaren işaretlenen günlerden düşülür (gg.aa.yyyy). Boşsa sistemdeki tüm günler sayılır.']
  ]);
  ayar.setColumnWidth(1, 160); ayar.setColumnWidth(2, 180); ayar.setColumnWidth(3, 420);

  var birim = olustur(SAYFA.BIRIM, ['Birim Kodu', 'Birim Adı', 'Yetkili Adı', 'Yetkili E-posta', 'Şifre', 'Aktif'], [
    ['MUH', 'Mühendislik Fakültesi', 'Örnek Yetkili', 'yetkili@example.edu.tr', '', 'EVET']
  ]);
  birim.getRange('A:A').setNumberFormat('@');
  birim.getRange('E:E').setNumberFormat('@');
  birim.getRange('F2:F').setDataValidation(SpreadsheetApp.newDataValidation().requireValueInList(['EVET', 'HAYIR']).build());
  birim.setColumnWidth(2, 260);

  var ogr = olustur(SAYFA.OGR, ['Öğrenci No', 'Ad Soyad', 'Birim Kodu', 'Başlangıç Tarihi', 'Bitiş Tarihi', 'Aktif', 'Gün Hakkı (Kalan Gün)'], [
    ['0000000001', 'Örnek Öğrenci', 'MUH', '', '', 'EVET', 140]
  ]);
  ogr.getRange('A:A').setNumberFormat('@');
  ogr.getRange('C:C').setNumberFormat('@');
  ogr.getRange('D:E').setNumberFormat('dd.mm.yyyy');
  ogr.getRange('F2:F').setDataValidation(SpreadsheetApp.newDataValidation().requireValueInList(['EVET', 'HAYIR']).build());
  ogr.setColumnWidth(2, 220);

  var aylar = olustur(SAYFA.AYLAR, ['Ay (YYYY-AA)', 'Durum']);
  aylar.getRange('A:A').setNumberFormat('@');
  aylar.getRange('B2:B').setDataValidation(SpreadsheetApp.newDataValidation().requireValueInList(['AÇIK', 'KİLİTLİ']).build());

  var tatil = olustur(SAYFA.TATIL, ['Tarih', 'Açıklama']);
  tatil.getRange('A:A').setNumberFormat('dd.mm.yyyy');

  olustur(SAYFA.LOG, ['Zaman', 'Kaynak', 'Birim Kodu', 'Öğrenci No', 'Ad Soyad', 'Ay', 'Eski Günler', 'Yeni Günler']);

  var ilk = ss.getSheets()[0];
  if (ilk.getName() !== SAYFA.AYAR && ilk.getLastRow() === 0 && ss.getSheets().length > 6) ss.deleteSheet(ilk);

  SpreadsheetApp.getUi().alert('Kurulum tamam.\n\n1) "Birimler" ve "Ogrenciler" sayfalarını doldurun (örnek satırları silin).\n2) Puantaj > Boş birim şifrelerini üret.\n3) Puantaj > Yeni ay sayfası oluştur.');
}

function sifreUret() {
  var sh = sayfa_(SAYFA.BIRIM);
  var son = sh.getLastRow();
  if (son < 2) return;
  var rng = sh.getRange(2, 1, son - 1, 6);
  var vals = rng.getValues();
  var harfler = 'ABCDEFGHJKLMNPRSTUVYZabcdefghjkmnprstuvyz23456789';
  var sayac = 0;
  var sifreler = vals.map(function (r) {
    if (!str_(r[0]) || str_(r[4])) return [r[4]];
    var s = '';
    for (var i = 0; i < 8; i++) s += harfler.charAt(Math.floor(Math.random() * harfler.length));
    sayac++;
    return [s];
  });
  sh.getRange(2, 5, sifreler.length, 1).setValues(sifreler);
  SpreadsheetApp.getUi().alert(sayac + ' birime şifre üretildi. Şifreler "Birimler" sayfasının E sütununda.');
}

/** Birimler sayfasındaki düz şifreleri (ör. TC) geri döndürülemez özete çevirir. */
function sifreleriGizle() {
  var ui = SpreadsheetApp.getUi();
  var cvp = ui.alert('Şifreleri gizle',
    'Birimler sayfasındaki tüm düz şifreler (TC numaraları) özete çevrilecek ve tabloda bir daha okunamayacak. ' +
    'Birimler aynı TC ile girmeye devam eder. Devam edilsin mi?', ui.ButtonSet.YES_NO);
  if (cvp !== ui.Button.YES) return;
  var sh = sayfa_(SAYFA.BIRIM);
  var son = sh.getLastRow();
  if (son < 2) return;
  var vals = sh.getRange(2, 5, son - 1, 1).getValues();
  var sayac = 0;
  var yeni = vals.map(function (r) {
    var parcalar = parcala_(r[0], true);
    if (!parcalar.length) return [r[0]];
    var degisti = false;
    var gizli = parcalar.map(function (p) {
      if (p.indexOf('sha256:') === 0) return p;
      degisti = true;
      sayac++;
      return sifreOzeti_(p);
    });
    return [degisti ? gizli.join('; ') : r[0]];
  });
  sh.getRange(2, 5, yeni.length, 1).setValues(yeni);
  ui.alert(sayac + ' şifre gizlendi.\nBir birimin şifresini değiştirmek için E sütununa yeni TC\'yi yazıp bu komutu tekrar çalıştırın.');
}

/** Ogrenciler sayfasına kullanılan ve kalan gün sütunlarını yazar. */
function kalanGunleriHesapla() {
  var sh = sayfa_(SAYFA.OGR);
  var son = sh.getLastRow();
  if (son < 2) return;
  var bas = ayarlar_().kalanBaslangic;
  var kullanim = kullanimHaritasi_(null, bas);
  var ogr = sh.getRange(2, 1, son - 1, 7).getValues();
  var cikti = ogr.map(function (r) {
    var no = str_(r[0]);
    if (!no) return ['', ''];
    var k = kullanim[no] || 0;
    var hak = hakDegeri_(r[6]);
    return [k, hak === null ? '' : hak - k];
  });
  sh.getRange(1, 8, 1, 2).setValues([['Kullanılan Gün (sistem)', 'Kalan Gün (sistem)']])
    .setFontWeight('bold').setBackground('#e8eef7');
  sh.getRange(2, 8, cikti.length, 2).setValues(cikti);
  sh.getRange('G1').setValue('Gün Hakkı (Kalan Gün)');
  SpreadsheetApp.getUi().alert('Kalan günler hesaplandı (H ve I sütunları).' +
    (bas ? '\nSayım başlangıcı: ' + kisaTarih_(bas) + '.' + bas.slice(0, 4) : '\nSistemdeki tüm aylar sayıldı.'));
}

function yeniAy() {
  var ui = SpreadsheetApp.getUi();
  var simdi = new Date();
  var oneri = Utilities.formatDate(new Date(simdi.getFullYear(), simdi.getMonth() + 1, 1), tz_(), 'yyyy-MM');
  var cvp = ui.prompt('Yeni ay sayfası', 'Ay (YYYY-AA biçiminde, ör. ' + oneri + '):', ui.ButtonSet.OK_CANCEL);
  if (cvp.getSelectedButton() !== ui.Button.OK) return;
  var ay = ayMetni_(cvp.getResponseText());
  if (!ay) { ui.alert('Geçersiz ay. Örnek: ' + oneri); return; }
  if (ss_().getSheetByName(ay)) { ui.alert('"' + ay + '" sayfası zaten var.'); return; }

  var p = ayParcala_(ay), n = gunSayisi_(p.y, p.m);
  var ayBas = tarih_(p.y, p.m, 1), aySon = tarih_(p.y, p.m, n);
  var birimAd = {};
  birimler_().forEach(function (b) { birimAd[b.kod] = b.ad; });

  var liste = ogrenciler_().filter(function (o) {
    return o.aktif && birimAd[o.birim] !== undefined &&
      (!o.bas || o.bas <= aySon) && (!o.bit || o.bit >= ayBas);
  });
  liste.sort(function (a, b) {
    return (birimAd[a.birim] || '').localeCompare(birimAd[b.birim] || '', 'tr') || a.ad.localeCompare(b.ad, 'tr');
  });

  var sh = ss_().insertSheet(ay, ss_().getSheets().length);
  var baslik = ['Öğrenci No', 'Ad Soyad', 'Birim Kodu', 'Birim'];
  for (var d = 1; d <= n; d++) baslik.push(d + '\n' + GUN_ADLARI[haftaGunu_(tarih_(p.y, p.m, d))]);
  baslik = baslik.concat(['Toplam Gün', 'Toplam Saat', 'Uyarı', 'Son Güncelleme', 'Güncelleyen']);
  sh.getRange(1, 1, 1, baslik.length).setValues([baslik]);
  sh.getRange('A:A').setNumberFormat('@');

  if (liste.length) {
    var satirlar = liste.map(function (o) {
      var r = [o.no, o.ad, o.birim, birimAd[o.birim]];
      for (var i = 0; i < n + 5; i++) r.push('');
      return r;
    });
    sh.getRange(2, 1, satirlar.length, satirlar[0].length).setValues(satirlar);
  }
  ayBicimlendir_(sh, p, n);

  var aylarSh = sayfa_(SAYFA.AYLAR);
  aylarSh.getRange(aylarSh.getLastRow() + 1, 1, 1, 2).setValues([[ay, 'AÇIK']]);
  ui.alert('"' + ay + '" sayfası ' + liste.length + ' öğrenciyle oluşturuldu ve birimlere AÇIK.\nKilitlemek için "Aylar" sayfasında durumu KİLİTLİ yapın.');
}

function ayEsitle() {
  var ui = SpreadsheetApp.getUi();
  var sh = ss_().getActiveSheet();
  var ay = sh.getName();
  if (!/^\d{4}-\d{2}$/.test(ay)) { ui.alert('Önce bir ay sayfasını (ör. 2026-11) açın.'); return; }
  var p = ayParcala_(ay), n = gunSayisi_(p.y, p.m);
  var ayBas = tarih_(p.y, p.m, 1), aySon = tarih_(p.y, p.m, n);
  var veri = ayOku_(ay);
  var birimAd = {};
  birimler_().forEach(function (b) { birimAd[b.kod] = b.ad; });
  var eksik = ogrenciler_().filter(function (o) {
    return o.aktif && birimAd[o.birim] !== undefined && !veri.satirMap[o.no] &&
      (!o.bas || o.bas <= aySon) && (!o.bit || o.bit >= ayBas);
  });
  if (!eksik.length) { ui.alert('Eksik öğrenci yok.'); return; }
  var satirlar = eksik.map(function (o) {
    var r = [o.no, o.ad, o.birim, birimAd[o.birim]];
    for (var i = 0; i < n + 5; i++) r.push('');
    return r;
  });
  sh.getRange(sh.getLastRow() + 1, 1, satirlar.length, satirlar[0].length).setValues(satirlar);
  ayBicimlendir_(sh, p, n);
  ui.alert(eksik.length + ' öğrenci eklendi (sayfanın en altına).');
}

function kuralKontrolu() {
  var ui = SpreadsheetApp.getUi();
  var ay = ss_().getActiveSheet().getName();
  if (!/^\d{4}-\d{2}$/.test(ay)) { ui.alert('Önce bir ay sayfasını (ör. 2026-11) açın.'); return; }
  var c = baglam_(ay);
  var son = c.veri.sh.getLastRow();
  if (son < 2) return;
  var uyarilar = [];
  var sayac = 0;
  for (var r = 2; r <= son; r++) uyarilar.push(['']);
  c.veri.satirlar.forEach(function (s) {
    var u = uyariMetni_(s, c);
    if (u) sayac++;
    uyarilar[s.satir - 2] = [u];
  });
  c.veri.sh.getRange(2, BILGI_SUTUN + c.n + 3, uyarilar.length, 1).setValues(uyarilar);
  ui.alert(sayac ? sayac + ' öğrencide kural sorunu var. "Uyarı" sütununa bakın.' : 'Sorun bulunamadı.');
}

/** Ofis ay sayfasında elle değişiklik yaptığında uyarıyı günceller. */
function onEdit(e) {
  try {
    var sh = e.range.getSheet();
    var ay = sh.getName();
    if (!/^\d{4}-\d{2}$/.test(ay)) return;
    var p = ayParcala_(ay), n = gunSayisi_(p.y, p.m);
    var c1 = e.range.getColumn(), c2 = e.range.getLastColumn();
    var r1 = Math.max(2, e.range.getRow()), r2 = e.range.getLastRow();
    if (r2 < 2 || c2 < BILGI_SUTUN + 1 || c1 > BILGI_SUTUN + n) return;
    var c = baglam_(ay);
    var zaman = new Date();
    var satirlar = {};
    c.veri.satirlar.forEach(function (s) { satirlar[s.satir] = s; });
    for (var r = r1; r <= r2; r++) {
      var s = satirlar[r];
      if (!s) continue;
      sh.getRange(r, BILGI_SUTUN + n + 3, 1, 3).setValues([[uyariMetni_(s, c), zaman, 'Ofis']]);
    }
  } catch (err) {
    // Basit tetikleyicide hata kullanıcıyı rahatsız etmesin.
  }
}

function ayBicimlendir_(sh, p, n) {
  var son = Math.max(sh.getLastRow(), 2);
  var ilkGun = BILGI_SUTUN + 1, sonGun = BILGI_SUTUN + n;
  var toplamSut = sonGun + 1, saatSut = sonGun + 2, uyariSut = sonGun + 3, zamanSut = sonGun + 4;
  var ayr = ayarlar_();

  sh.setFrozenRows(1);
  sh.setFrozenColumns(2);
  var baslik = sh.getRange(1, 1, 1, zamanSut + 1);
  baslik.setFontWeight('bold').setBackground('#1f3a5f').setFontColor('#ffffff')
    .setVerticalAlignment('middle').setHorizontalAlignment('center').setWrap(true);
  sh.setRowHeight(1, 40);
  sh.setColumnWidth(1, 105); sh.setColumnWidth(2, 190); sh.setColumnWidth(3, 70); sh.setColumnWidth(4, 170);
  sh.setColumnWidths(ilkGun, n, 30);
  sh.setColumnWidth(toplamSut, 60); sh.setColumnWidth(saatSut, 60); sh.setColumnWidth(uyariSut, 280);
  sh.setColumnWidth(zamanSut, 130); sh.setColumnWidth(zamanSut + 1, 200);

  for (var d = 1; d <= n; d++) {
    if (haftaGunu_(tarih_(p.y, p.m, d)) >= 5) sh.getRange(1, BILGI_SUTUN + d).setBackground('#4a6688');
  }

  var satirSay = son - 1;
  var gunAlan = sh.getRange(2, ilkGun, satirSay, n);
  gunAlan.setHorizontalAlignment('center').setFontWeight('bold');
  sh.getRange(2, zamanSut, satirSay, 1).setNumberFormat('dd.mm.yyyy hh:mm');

  var a = sutunHarf_(ilkGun), b = sutunHarf_(sonGun), t = sutunHarf_(toplamSut);
  var formuller = [];
  for (var r = 2; r <= son; r++) {
    formuller.push(['=COUNTA(' + a + r + ':' + b + r + ')', '=' + t + r + '*' + ayr.saat]);
  }
  sh.getRange(2, toplamSut, satirSay, 2).setFormulas(formuller).setHorizontalAlignment('center');

  // İŞKUR görünümü: gelmediği gün siyah, geldiği gün beyaz kutu.
  var kurallar = [
    SpreadsheetApp.newConditionalFormatRule().whenCellEmpty().setBackground('#000000').setRanges([gunAlan]).build(),
    SpreadsheetApp.newConditionalFormatRule().whenCellNotEmpty().setBackground('#ffffff').setFontColor('#1a7f37').setRanges([gunAlan]).build(),
    SpreadsheetApp.newConditionalFormatRule().whenCellNotEmpty().setBackground('#fde2e1').setFontColor('#a40e26')
      .setRanges([sh.getRange(2, uyariSut, satirSay, 1)]).build()
  ];
  sh.setConditionalFormatRules(kurallar);
  sh.getRange(2, uyariSut, satirSay, 1).setWrap(true);
}

/* =========================================================
 * VERİ OKUMA
 * ========================================================= */

function baglam_(ay) {
  var p = ayParcala_(ay);
  if (!p) throw new Error('Geçersiz ay: ' + ay);
  var n = gunSayisi_(p.y, p.m);
  var veri = ayOku_(ay);
  if (!veri) throw new Error('"' + ay + '" sayfası bulunamadı.');
  var on = komsuAy_(p, -1), ar = komsuAy_(p, 1);
  var tatiller = tatiller_();
  var tatilGunleri = [];
  for (var d = 1; d <= n; d++) if (tatiller[tarih_(p.y, p.m, d)]) tatilGunleri.push(d);
  var ogrMap = {};
  ogrenciler_().forEach(function (o) { ogrMap[o.no] = o; });
  var ayr = ayarlar_();
  return {
    ay: ay, y: p.y, m: p.m, n: n, ayr: ayr, veri: veri,
    digerKullanim: kullanimHaritasi_(ay, ayr.kalanBaslangic),
    onceki: ayOku_(on), sonraki: ayOku_(ar),
    ogr: ogrMap, tatiller: tatiller, tatilGunleri: tatilGunleri
  };
}

function ayOku_(ay) {
  var sh = ss_().getSheetByName(ay);
  if (!sh) return null;
  var p = ayParcala_(ay), n = gunSayisi_(p.y, p.m);
  var son = sh.getLastRow();
  var satirlar = [], map = {};
  if (son >= 2) {
    var vals = sh.getRange(2, 1, son - 1, BILGI_SUTUN + n).getValues();
    vals.forEach(function (r, i) {
      var no = str_(r[0]);
      if (!no) return;
      var g = [];
      for (var d = 1; d <= n; d++) if (str_(r[BILGI_SUTUN + d - 1]) !== '') g.push(d);
      var s = { satir: i + 2, no: no, ad: str_(r[1]), birim: str_(r[2]), gunler: g };
      satirlar.push(s);
      map[no] = s;
    });
  }
  return { sh: sh, y: p.y, m: p.m, n: n, satirlar: satirlar, satirMap: map };
}

function ayarlar_() {
  var m = {};
  veri_(SAYFA.AYAR).forEach(function (r) { if (str_(r[0])) m[str_(r[0])] = r[1]; });
  var saat = Number(String(m.GunlukSaat === undefined ? '' : m.GunlukSaat).replace(',', '.'));
  return {
    baslik: str_(m.UygulamaBasligi) || 'İŞKUR Puantaj Sistemi',
    maxGun: Number(m.HaftalikMaxGun) || 3,
    saat: saat > 0 ? saat : 7.5,
    haftaSonu: m.HaftaSonuIzinli === undefined || str_(m.HaftaSonuIzinli) === '' ? true : evet_(m.HaftaSonuIzinli),
    kalanBaslangic: tarihMetni_(m.KalanGunBaslangic)
  };
}

function birimler_() {
  return veri_(SAYFA.BIRIM).map(function (r) {
    return { kod: str_(r[0]), ad: str_(r[1]), yetkili: str_(r[2]), sifre: str_(r[4]), aktif: str_(r[5]) === '' || evet_(r[5]) };
  }).filter(function (b) { return b.kod; });
}

function ogrenciler_() {
  return veri_(SAYFA.OGR).map(function (r) {
    return { no: str_(r[0]), ad: str_(r[1]), birim: str_(r[2]), bas: tarihMetni_(r[3]), bit: tarihMetni_(r[4]),
      aktif: str_(r[5]) === '' || evet_(r[5]), hak: hakDegeri_(r[6]) };
  }).filter(function (o) { return o.no; });
}

function aylar_() {
  var ss = ss_();
  return veri_(SAYFA.AYLAR).map(function (r) {
    var ay = ayMetni_(r[0]);
    if (!ay) return null;
    var d = String(r[1]).toUpperCase();
    return { ay: ay, kilitli: d.indexOf('KILIT') >= 0 || d.indexOf('KİLİT') >= 0 || d.indexOf('KAPAL') >= 0 };
  }).filter(function (a) { return a && ss.getSheetByName(a.ay); })
    .sort(function (a, b) { return a.ay < b.ay ? 1 : -1; });
}

function ayBul_(ay) {
  var a = aylar_().filter(function (x) { return x.ay === ay; })[0];
  if (!a) throw new Error('Bu ay sistemde açılmamış.');
  return a;
}

function tatiller_() {
  var t = {};
  veri_(SAYFA.TATIL).forEach(function (r) { var d = tarihMetni_(r[0]); if (d) t[d] = str_(r[1]) || 'Tatil'; });
  return t;
}

function oturum_(token) {
  var cache = CacheService.getScriptCache();
  var deger = token ? cache.get('oturum_' + token) : null;
  if (!deger) throw new Error('OTURUM_BITTI');
  var ayrac = deger.indexOf('|');
  var kod = ayrac >= 0 ? deger.slice(0, ayrac) : deger;
  var b = birimler_().filter(function (x) { return x.kod === kod && x.aktif; })[0];
  if (!b) throw new Error('OTURUM_BITTI');
  b.kisi = ayrac >= 0 ? deger.slice(ayrac + 1) : '';
  cache.put('oturum_' + token, deger, OTURUM_SURESI);
  return b;
}

function ss_() { return SpreadsheetApp.getActiveSpreadsheet(); }
function tz_() { return ss_().getSpreadsheetTimeZone() || 'Europe/Istanbul'; }
function sayfa_(ad) {
  var sh = ss_().getSheetByName(ad);
  if (!sh) throw new Error('"' + ad + '" sayfası yok. Önce Puantaj > İlk kurulum çalıştırın.');
  return sh;
}
function veri_(ad) {
  var sh = ss_().getSheetByName(ad);
  if (!sh || sh.getLastRow() < 2) return [];
  return sh.getRange(2, 1, sh.getLastRow() - 1, sh.getLastColumn()).getValues();
}

/* =========================================================
 * KURAL MANTIĞI (saf fonksiyonlar — servis kullanmaz)
 * ========================================================= */

/** Komşu aylarda, bu ayla ortak haftalara düşen işaretli tarihler. */
function komsuTarihler_(no, c) {
  var bas = haftaBasi_(tarih_(c.y, c.m, 1));
  var son = gunEkle_(haftaBasi_(tarih_(c.y, c.m, c.n)), 6);
  var sonuc = [];
  [c.onceki, c.sonraki].forEach(function (k) {
    if (!k || !k.satirMap[no]) return;
    k.satirMap[no].gunler.forEach(function (d) {
      var t = tarih_(k.y, k.m, d);
      if (t >= bas && t <= son) sonuc.push(t);
    });
  });
  return sonuc.sort();
}

/**
 * Bu ayla kesişen haftalardan (Pzt–Paz) sınırı aşanlar.
 * tarihler: 'yyyy-MM-dd' listesi (bu ay + komşu aylar).
 */
function haftaIhlalleri_(tarihler, y, m, maxGun) {
  var n = gunSayisi_(y, m);
  var ilk = haftaBasi_(tarih_(y, m, 1)), sonHafta = haftaBasi_(tarih_(y, m, n));
  var say = {};
  var gorulen = {};
  tarihler.forEach(function (t) {
    if (gorulen[t]) return;
    gorulen[t] = true;
    var h = haftaBasi_(t);
    say[h] = (say[h] || 0) + 1;
  });
  return Object.keys(say).filter(function (h) { return h >= ilk && h <= sonHafta && say[h] > maxGun; })
    .sort().map(function (h) { return { hafta: h, sayi: say[h] }; });
}

function haftaMetni_(h, maxGun) {
  var bitis = gunEkle_(h.hafta, 6);
  return kisaTarih_(h.hafta) + '–' + kisaTarih_(bitis) + ' haftasında ' + h.sayi + ' gün işaretli (en fazla ' + maxGun + ').';
}

/** Bir günün işaretlenmesine engel varsa nedenini döndürür. */
function gunEngeli_(d, c, ogr) {
  var t = tarih_(c.y, c.m, d);
  if (c.tatiller[t]) return kisaTarih_(t) + ' tatil (' + c.tatiller[t] + ').';
  if (!c.ayr.haftaSonu && haftaGunu_(t) >= 5) return kisaTarih_(t) + ' hafta sonu.';
  if (sozlesmeDisi_(ogr, t)) return kisaTarih_(t) + ' öğrencinin çalışma tarihleri dışında.';
  return '';
}

function sozlesmeDisi_(ogr, t) {
  if (!ogr) return false;
  return (ogr.bas && t < ogr.bas) || (ogr.bit && t > ogr.bit) ? true : false;
}

function uyariMetni_(s, c) {
  var u = [];
  var disarida = s.gunler.filter(function (d) { return sozlesmeDisi_(c.ogr[s.no], tarih_(c.y, c.m, d)); });
  if (disarida.length) u.push('Çalışma tarihleri dışında işaretli gün: ' + disarida.join(', ') + '.');
  var tarihler = s.gunler.map(function (d) { return tarih_(c.y, c.m, d); }).concat(komsuTarihler_(s.no, c));
  haftaIhlalleri_(tarihler, c.y, c.m, c.ayr.maxGun).forEach(function (h) { u.push(haftaMetni_(h, c.ayr.maxGun)); });
  var hak = c.ogr[s.no] ? c.ogr[s.no].hak : null;
  if (hak !== null) {
    var top = toplamKullanim_(s.no, s.gunler, c);
    if (top > hak) u.push('Gün hakkı aşıldı: hakkı ' + hak + ' gün, işaretli ' + top + ' gün.');
  }
  return u.join(' ');
}

/** Bu ay (verilen günler) + diğer aylarda, sayım başlangıcından itibaren işaretli gün sayısı. */
function toplamKullanim_(no, gunler, c) {
  var bas = c.ayr.kalanBaslangic;
  var buAy = gunler.filter(function (d) { return !bas || tarih_(c.y, c.m, d) >= bas; }).length;
  return buAy + (c.digerKullanim[no] || 0);
}

/** Tüm ay sayfalarında (haric tutulan ay dışında) öğrenci başına işaretli gün sayısı. */
function kullanimHaritasi_(haricAy, bas) {
  var sonuc = {};
  ss_().getSheets().forEach(function (sh) {
    var ad = sh.getName();
    if (!/^\d{4}-\d{2}$/.test(ad) || ad === haricAy) return;
    var v = ayOku_(ad);
    if (!v) return;
    if (bas && tarih_(v.y, v.m, v.n) < bas) return;
    v.satirlar.forEach(function (s) {
      var k = s.gunler.filter(function (d) { return !bas || tarih_(v.y, v.m, d) >= bas; }).length;
      if (k) sonuc[s.no] = (sonuc[s.no] || 0) + k;
    });
  });
  return sonuc;
}

function hakDegeri_(v) {
  var s = str_(v);
  if (s === '') return null;
  var n = Number(s.replace(',', '.'));
  return isNaN(n) ? null : Math.floor(n);
}

function gunNormalize_(liste, n) {
  var g = {};
  (liste || []).forEach(function (d) { d = Number(d); if (d >= 1 && d <= n && Math.floor(d) === d) g[d] = true; });
  return Object.keys(g).map(Number).sort(function (a, b) { return a - b; });
}

function pad_(x) { return (x < 10 ? '0' : '') + x; }
function tarih_(y, m, d) { return y + '-' + pad_(m) + '-' + pad_(d); }
function gunSayisi_(y, m) { return new Date(Date.UTC(y, m, 0)).getUTCDate(); }
function utc_(t) { var p = t.split('-'); return Date.UTC(+p[0], +p[1] - 1, +p[2]); }
function haftaGunu_(t) { return (new Date(utc_(t)).getUTCDay() + 6) % 7; } // 0 = Pazartesi
function gunEkle_(t, k) { return new Date(utc_(t) + k * GUN_MS).toISOString().slice(0, 10); }
function haftaBasi_(t) { return gunEkle_(t, -haftaGunu_(t)); }
function kisaTarih_(t) { var p = t.split('-'); return p[2] + '.' + p[1]; }
function ayParcala_(ay) {
  var m = /^(\d{4})-(\d{2})$/.exec(String(ay));
  return m ? { y: +m[1], m: +m[2] } : null;
}
function komsuAy_(p, k) {
  var y = p.y, m = p.m + k;
  if (m < 1) { m = 12; y--; }
  if (m > 12) { m = 1; y++; }
  return y + '-' + pad_(m);
}
function str_(v) { return v === null || v === undefined ? '' : String(v).trim(); }
function evet_(v) {
  if (v === true) return true;
  var s = String(v).trim().toUpperCase();
  return ['EVET', 'E', 'TRUE', 'DOĞRU', 'DOGRU', '1', 'YES', 'X'].indexOf(s) >= 0;
}
function sutunHarf_(n) {
  var s = '';
  while (n > 0) { var r = (n - 1) % 26; s = String.fromCharCode(65 + r) + s; n = Math.floor((n - 1) / 26); }
  return s;
}

/** Hücredeki tarihi 'yyyy-MM-dd' metnine çevirir (Date, 'gg.aa.yyyy' veya 'yyyy-aa-gg'). */
function tarihMetni_(v) {
  if (v === null || v === undefined || v === '') return '';
  if (Object.prototype.toString.call(v) === '[object Date]') {
    if (isNaN(v.getTime())) return '';
    return Utilities.formatDate(v, tz_(), 'yyyy-MM-dd');
  }
  var s = String(v).trim(), m;
  if ((m = /^(\d{1,2})[.\/](\d{1,2})[.\/](\d{4})$/.exec(s))) return tarih_(+m[3], +m[2], +m[1]);
  if ((m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s))) return tarih_(+m[1], +m[2], +m[3]);
  return '';
}

/** Ay hücresini 'yyyy-MM' metnine çevirir (Sheets bazen tarihe çevirir). */
function ayMetni_(v) {
  if (v === null || v === undefined || v === '') return '';
  if (Object.prototype.toString.call(v) === '[object Date]') {
    if (isNaN(v.getTime())) return '';
    return Utilities.formatDate(v, tz_(), 'yyyy-MM');
  }
  var s = String(v).trim(), m;
  if ((m = /^(\d{4})[-.\/](\d{1,2})$/.exec(s)) && +m[2] >= 1 && +m[2] <= 12) return m[1] + '-' + pad_(+m[2]);
  if ((m = /^(\d{1,2})[-.\/](\d{4})$/.exec(s)) && +m[1] >= 1 && +m[1] <= 12) return m[2] + '-' + pad_(+m[1]);
  return '';
}
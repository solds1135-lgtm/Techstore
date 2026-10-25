# TechStore — Telegram Mini App

## Ishga tushirish

```bash
npm install
npm start
```

## Muhit o'zgaruvchilari

| O'zgaruvchi | Tavsif |
|---|---|
| `BOT_TOKEN` | Telegram bot tokeni (admin panelda ham kiritish mumkin) |
| `ADMIN_IDS` | Admin Telegram ID'lari, vergul bilan |
| `APP_URL` | Mini App manzili |
| `SESSION_SECRET` | Ixtiyoriy. Yordamchi sessiyasi va AI kalitini shifrlash uchun maxfiy satr. Railway'da shart emas — berilmasa, Railway'ning o'zgarmas loyiha ID'laridan foydalaniladi va ma'lumotlar baribir shifrlanib bazada saqlanadi (redeploy'da o'chmaydi). |
| `GEMINI_API_KEY` | Ixtiyoriy. Bepul Google Gemini kaliti (admin panelda ham kiritish mumkin). |
| `ANTHROPIC_API_KEY` | Ixtiyoriy. Anthropic Claude kaliti (pullik). |

| `FIREBASE_SERVICE_ACCOUNT` | Tavsiya etiladi. Firebase Console → Project settings → Service accounts → "Generate new private key" faylining matni. Shundan keyin bazaning qoidalarini yopish mumkin. |
| `PAYMENT_SMS_SENDERS` | Ixtiyoriy. To'lov SMS'i qabul qilinadigan yuboruvchilar (vergul bilan). |
| `TELEGRAM_API_ID`, `TELEGRAM_API_HASH` | Tavsiya etiladi. my.telegram.org → API development tools. Berilsa, admin panelda karta akkauntini ulashda faqat telefon raqami so'raladi (barcha do'konlar uchun). |
| `PAYMENT_BOT_USERNAMES` | Ixtiyoriy. Yordamchi akkauntga to'lov xabari yuboradigan bank botlari. |
| `PLATFORM_MAX_SHOPS` | Ixtiyoriy. Platformada ochish mumkin bo'lgan do'konlar soni (standart 50). |
| `PLATFORM_SECRET` | Ixtiyoriy. Do'kon bot tokenlarini shifrlash kaliti (berilmasa `SESSION_SECRET` yoki Railway ID'lari). |
| `PLATFORM_SHARE_AI_KEY` | Ixtiyoriy. `1` bo'lsa, `GEMINI_API_KEY` platformadagi do'konlarga ham beriladi (xarajat sizga tushadi). |
| `PLATFORM_SCOPED_DB`, `FIREBASE_WEB_API_KEY` | Ixtiyoriy, tavsiya etiladi. `PLATFORM_SCOPED_DB=1` va Firebase Web API key berilsa, do'kon jarayonlariga to'liq xizmat kaliti berilmaydi — har biri faqat o'z `shops/<id>` bo'limiga kira oladi (pastdagi "Cheklangan baza kaliti"). |

### Cheklangan baza kaliti (har do'konga alohida)

1. Firebase Console → **Authentication** → "Get started" (hech qanday kirish usulini yoqish shart emas — faqat xizmat yoqilsin).
2. Project settings → General → **Web API Key** ni `FIREBASE_WEB_API_KEY` ga yozing, `PLATFORM_SCOPED_DB=1` qo'shing.
3. Realtime Database → Rules:

```json
{
  "rules": {
    ".read": false,
    ".write": false,
    "shops": {
      "$shop": {
        ".read": "auth != null && auth.token.shop === $shop",
        ".write": "auth != null && auth.token.shop === $shop"
      }
    }
  }
}
```

Asosiy server xizmat kaliti bilan ishlaydi (qoidalar unga ta'sir qilmaydi). Do'kon jarayoni har soatda asosiy serverdan faqat o'z
`shop` belgisi yozilgan token oladi — u buzilgan taqdirda ham boshqa do'konlar va asosiy do'kon ma'lumotiga kira olmaydi.

## Platforma: bitta serverda ko'p do'kon

Istalgan foydalanuvchi TechStore Mini App → Profil → **Do'kon ochish** orqali o'z do'konini ochadi: nom, @BotFather'dan olingan bot tokeni, karta va tarif.
**3 kun bepul**, keyin oylik obuna (Start 250 000, Ideal 350 000, Professional 500 000 so'm); narxlarni admin panel → Do'konlar bo'limida o'zgartirish mumkin.

- Har bir do'kon — `server.js`ning alohida jarayoni (`SHOP_ID` bilan): o'z boti, admin paneli, ma'lumotlari bazaning `shops/<id>` bo'limida.
  Mini App manzili: `APP_URL/s/<id>/`. Bitta deploy, alohida server shart emas. Har bir do'kon ~100 MB xotira oladi.
- Tarif imkoniyatlari — `plans.js`. Cheklovlar serverda tekshiriladi, ilovada esa yopiq imkoniyatlar ko'rinmaydi.
- Obuna to'lovi: egasi "Mening do'konim" → "Obunani to'lash" → unikal summa sizning kartangizga. To'lov sizning to'lov kuzatuvingizdan
  (kanal / SMS) avtomatik aniqlanadi yoki admin panel → Do'konlar → "To'landi" bilan tasdiqlanadi.
- Tugash kuni do'kon egasiga do'kon botidan 3 ta eslatma (24, 8 va 1 soat qolganda) "Tarifni to'lash" tugmasi bilan; egasi do'kon Mini App'ini
  ochganda yopib bo'lmaydigan to'lov oynasi chiqadi (`sub-pay.js`, mijozlarga ko'rinmaydi). To'xtagan do'kon havolasida ham egasiga to'lov oynasi.
- Muddat tugashidan oldin eslatma; tugagach do'kon to'xtaydi. To'lanmasa butunlay o'chiriladi: faqat bepul sinovdan o'tgan do'kon — 2 kundan keyin,
  avval to'lagan do'kon — 7 kundan keyin (`PLATFORM_DELETE_TRIAL_DAYS`, `PLATFORM_DELETE_PAID_DAYS`). O'chirishdan bir kun oldin ogohlantiriladi.
- Hozircha: bitta foydalanuvchiga bitta do'kon; yetkazib berish — BTS (mijozga bepul ko'rinadi); kategoriyalarni har do'kon admin panel →
  Sozlamalar → Kategoriyalar'da o'zi yozadi (bo'sh bo'lsa — elektronika ro'yxati);
  BTS kuzatuvi: har do'kon admin panel → Sozlamalar → BTS pochta'da o'z login/parolini kiritadi (Ideal+), aks holda
  jo'natma holatini buyurtma oynasida qo'lda yangilaydi (barcha tariflar).

## Do'kon dizaynlari

Admin panel → Sozlamalar → 🎨 Dizayn: 4 ta tayyor dizayn — **Neon tun** (standart), **Oq minimal**, **Iliq tabiiy**, **Yorqin bozor**.
Ranglar, ikonkalar, shriftlar va ba'zi matnlar o'zgaradi; "Ko'rib chiqish" saqlamasdan sinab ko'rish imkonini beradi, ixtiyoriy brend rangi ham bor.
Admin panel har doim neon ko'rinishda qoladi. Fayllar: `themes.css` (ranglar va uslublar), `themes.js` (qo'llash, ikonkalar, matnlar),
`icons/t/<uslub>/` (ikonkalar — `node tools/theme-icons.js` bilan qayta yaratiladi). Dizayn bazada `settings/shop/theme`.

## Ma'lumotlarni saqlash (muhim)

Railway har deploy'da server diskini tozalaydi. Ma'lumotlar (mahsulotlar, buyurtmalar, yordamchi akkaunti, API kalitlar) o'chmasligi uchun:

- **Tavsiya:** Railway'da servisga **Volume** ulang (mount path: `/data`). Server `RAILWAY_VOLUME_MOUNT_PATH` ni avtomatik aniqlaydi va hamma narsani o'sha yerda saqlaydi.
- Volume bo'lmasa, Firebase ishlatiladi. Firebase'ga yozib bo'lmasa, admin panel → Yordamchi bo'limida qizil ogohlantirish chiqadi.

## Yordamchi admin

Admin panel → **Yordamchi** bo'limi:

1. [my.telegram.org/apps](https://my.telegram.org/apps) dan yordamchi akkaunt uchun `api_id` va `api_hash` oling.
2. API ID, API Hash va telefon raqamini kiritib **Kod yuborish** ni bosing, Telegramga kelgan kodni (va 2FA parolni, bo'lsa) kiriting.
3. **AI sozlamalari**da provayderni tanlang (standart — bepul **Google Gemini**; kalitni [aistudio.google.com/apikey](https://aistudio.google.com/apikey) dan oling, karta kerak emas) va kalitni kiriting. Shu yerda buyruq bera oladigan admin Telegram ID'larini tekshiring (panelga kirgan admin avtomatik qo'shiladi).

Shundan so'ng:

- **Admin** yordamchi akkauntga rasm yuborib "shu mahsulotni qo'sh, narxi 12 mln" deb yozsa — yordamchi mahsulotni aniqlaydi, tavsif va xususiyatlarini yozib katalogga qo'shadi. Mahsulotni tahrirlash/o'chirish, buyurtmalarni ko'rish/tasdiqlash, statistika va xaridorlarga xabar yuborish ham mumkin.
- **Xaridorlar** yozsa — yordamchi katalog asosida maslahat beradi, rasmlarini ko'rsatadi va xaridga undaydi. Xaridorlarda mahsulot yoki buyurtmalarni o'zgartiruvchi hech qanday imkoniyat yo'q (ruxsatlar server tomonida Telegram ID bo'yicha ajratiladi).
- **Ovozli xabarlar** — xaridor ovozli xabar yuborsa, yordamchi uni tushunadi va (sozlamada yoqilgan bo'lsa) Microsoft neural ovozida (Madina yoki Sardor) ovozli xabar bilan javob qaytaradi. Ovoz yaratib bo'lmasa, javob matn sifatida yuboriladi.

## Buyurtmani yetkazish jarayoni

1. To'lov tasdiqlansa (panelda, yordamchi orqali yoki avtomatik), bot asosiy admin(lar)ga to'liq ma'lumot va **📦 Buyurtma yuborildi** tugmasini yuboradi; xaridorga (yordamchi akkaunt, bo'lmasa bot orqali) "ma'lumot adminga jo'natildi, BTS orqali yetib boradi" xabari boradi.
2. Admin tugmani bosib BTS chekini (rasm) botga yuboradi → xaridorga chek bilan "buyurtma jo'natildi" xabari boradi va yetib borgach rasm/fikr yuborish so'raladi. Buyurtma holati "Yuborildi" bo'ladi.
3. Server har daqiqada tasdiqlangan, lekin hali adminga yuborilmagan buyurtmalarni tekshiradi.

## Bot imkoniyatlari

- **/start** — rasmli kutib olish: do'kon, "Buyurtmalarim", yordamchi bilan suhbat va (sozlansa) kanal tugmalari.
- **/buyurtmalarim** — xaridor buyurtmalari va holati; yo'ldagi buyurtma uchun **"Yetib keldi"** tugmasi → 1–5 ⭐ baho → rasm va fikr. Fikrlar mahsulot sahifasida "Mijozlar fikri" bo'limida chiqadi, reyting yangilanadi.
- **Savat eslatmasi** — savatda 24 soatdan beri qolgan mahsulotlar haqida bitta eslatma (buyurtma bermagan bo'lsa).
- **Narx tushdi** — sevimlilarga qo'shilgan mahsulot arzonlashsa xabar.
- **Admin:** har kuni 21:00 da kunlik hisobot (`/hisobot` — istalgan payt), `/reklama` — hammaga xabar (oldindan ko'rish va tasdiqlash bilan), to'lovdan 24 soat o'tib ham jo'natilmagan buyurtma eslatmasi.
- Admin panel → Sozlamalar → **Telegram kanal** — /start dagi obuna tugmasi uchun.

## Mini App imkoniyatlari

- **Buyurtmalarim** — serverdan: holat bosqichlari (berildi → tasdiqlandi → yo'lda → yetib keldi), BTS cheki, "Yetib keldi" va baho/fikr (rasm bilan).
- **Filtr va saralash** — narx oralig'i, brend, chegirmadagilar, mavjudlari; arzon/qimmat/reyting/yangi/chegirma bo'yicha.
- **Ombor** — mahsulotda "Omborda (dona)": "N ta qoldi", 0 bo'lsa "Tugagan" (sotib bo'lmaydi); to'lov tasdiqlanganda avtomatik kamayadi.
- **Bosh sahifa** — "Chegirma tugayapti" (tugash vaqti bilan ortga sanoq), "Ko'p sotilganlar", "Yaqinda ko'rganlaringiz".
- **Solishtirish** — 3 tagacha mahsulot yonma-yon; **do'stlarni taklif qilish** havolasi (bonussiz); bosh ekranga qo'shish va to'liq ekran.
- **Tezlik** — yuklangan rasmlar avtomatik kichraytiriladi (WebP), katalog keshlanadi, skelet yuklanish.
- **Admin** — buyurtma oynasidan chek bilan jo'natish, 14 kunlik daromad grafigi, eng ko'p sotilganlar, fikrlarni o'chirish.

# قلم‌نگار — Tiny Persian Handwriting Diffusion Studio

یک استودیوی کامل برای جمع‌آوری دیتاست مسیر قلم فارسی (روش ۱) و ساخت نسخه فارسیِ [`tiny-handwriting-diffusion`](https://github.com/shaunikm/tiny-handwriting-diffusion) با تجزیه خط فارسی به **۷۰ کلاس پایه** (۶۰ رسم بدون نقطه + ۱۰ رقم فارسی).

## ساختار پروژه

- `spec_fa.py` — تعریف رسمی ۷۰ کلاس پایه فارسی (تنها، اول، وسط، آخر، اتصال `لا` و ارقام `۰-۹`)
- `shaper_fa.py` — فارسی‌ساز (Shaper) خالص پایتون بدون وابستگی برای تبدیل متن یونیکد به توالی `(رسم، علامت/نقطه، اتصال راست/چپ)`
- `collector_server.py` — سرور سبک پایتون (صفر وابستگی خارجی) برای ثبت مسیر قلم روی دسکتاپ و گوشی در شبکه محلی
- `web/` — رابط کاربری استودیو (طراحی‌شده با سیستم طراحی Apple + Apple HIG Web Tokens، پشتیبانی کامل از Mouse/Touch/Stylus، فیت لحظه‌ای B-spline با `K=8` نقطه کنترل، فهرست ۷۰ رسم و آزمایش زنده اتصال کلمات)
- `prep_fa.py` — تبدیل `data/raw_samples.jsonl` به `data/pen_paths_fa.npz` (بردار وضعیت ۲۱ بعدی + Augmentation برداری)

## اجرا

```bash
python3 collector_server.py --port 8765
```

سپس در مرورگر کامپیوتر (`http://127.0.0.1:8765`) یا روی گوشی در همان وای‌فای (آدرس شبکه در کنسول و سایدبار نمایش داده می‌شود) باز کنید.

## تبدیل به دیتاست آموزش (فاز ۲)

```bash
uv run --with numpy python3 prep_fa.py --augment 8
```

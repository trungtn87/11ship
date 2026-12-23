# 11Food Zalo Mini App (báº£n cháº¡y thá»­)

ThÆ° má»¥c `apps/zalo-food`. Pháº¡m vi PR Ä‘áº§u: chá»n khu vá»±c, danh sÃ¡ch quÃ¡n vÃ  mÃ³n, thá»±c Ä‘Æ¡n, giá» hÃ ng lÆ°u trÃªn mÃ¡y, mÃ n Ä‘áº·t Ä‘Æ¡n chá»‰ lÃ  giao diá»‡n. ChÆ°a Ä‘Äƒng nháº­p, chÆ°a gá»­i Ä‘Æ¡n, chÆ°a ghi dá»¯ liá»‡u lÃªn API.

## Cháº¡y trÃªn mÃ¡y tÃ­nh

```
cd apps/zalo-food
npm ci
$env:ZALO_API_TARGET = "https://<API>"
npm run dev
```

Má»Ÿ `http://127.0.0.1:5174/`. `ZALO_API_TARGET` máº·c Ä‘á»‹nh `http://127.0.0.1:3000` (backend cháº¡y local). Proxy `/v1` chá»‰ cho phÆ°Æ¡ng thá»©c GET, má»i phÆ°Æ¡ng thá»©c khÃ¡c bá»‹ cháº·n á»Ÿ dev server.

`npm run start` cháº¡y `zmp start -nF` (khung Zalo táº¯t) vá»›i cÃ¹ng cáº¥u hÃ¬nh Vite, khÃ´ng cáº§n Ä‘Äƒng nháº­p hay Mini App ID.

## ÄÃ³ng gÃ³i

`npm run build:web` táº¡o `dist/` báº±ng Vite. `zmp build` vÃ  `zmp deploy` cáº§n `zmp login` vÃ  Mini App ID nÃªn chÆ°a cháº¡y; Ä‘áº·t `ZALO_API_BASE` lÃ  Ä‘á»‹a chá»‰ API tuyá»‡t Ä‘á»‘i khi build báº£n tháº­t (máº·c Ä‘á»‹nh rá»—ng, Ä‘Æ°á»ng dáº«n tÆ°Æ¡ng Ä‘á»‘i qua proxy).

## DÃ¹ng láº¡i tá»« `apps/client-shared`

DÃ¹ng Ä‘Æ°á»£c: `tokens.css`, `design.css`, `components.css`, font, `dom.ts` (`h`), `components.ts` (button, banner, chip, appBar, list, dialog, toast, skeleton, emptyState), `auth/transport.ts` (fetch cÃ³ timeout, khÃ´ng gá»­i cookie).

ChÆ°a dÃ¹ng: toÃ n bá»™ luá»“ng Ä‘Äƒng nháº­p vÃ  `screens/*` (gáº¯n vá»›i web 11Food, CSP vÃ  cá»•ng native riÃªng).

## ChÆ°a kiá»ƒm Ä‘Æ°á»£c

Cháº¡y trong á»©ng dá»¥ng Zalo tháº­t, `zmp build`/`deploy`, `zmp-sdk` (Checkout SDK, sá»‘ Ä‘iá»‡n thoáº¡i), duyá»‡t Mini App cá»§a Zalo, CORS cá»§a mÃ¡y chá»§ vá»›i origin Zalo.


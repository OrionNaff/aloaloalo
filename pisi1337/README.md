# HOS ETA

ETA для диспетчера с учётом HOS (Pacific time). Monorepo:

- `packages/engine` — чистый TS-движок (без DOM), тесты `npm test`
- `apps/web` — React PWA (Vite), `npm run dev`

## Запуск
```
npm install
npm test
npm run dev           # сайт на :5173 (и в локальной сети)
vercel --prod         # опубликовать в интернет
```
Опционально: `VITE_TOMTOM_KEY` — ключ TomTom для слоя пробок на карте.

## Часовые пояса
Las Vegas (Pacific), +1 (Mountain), +2 (Central), +3 (Eastern). Выбор запоминается.

## Сохранённые ETA
Хранятся в localStorage устройства (`apps/web/src/saved.ts`). Для Capacitor замените на Preferences.

## Что НЕ моделируется (по решению)
30-минутный брейк, split sleeper, adverse +2h, short-haul, выпадение дней из 70/8.

## Capacitor
`VITE_API_BASE=https://<your>.vercel.app npm run build`, затем `npx cap init && npx cap add ios android`. Движок импортируется как есть (в React Native тоже).

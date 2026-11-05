# Performance Optimisation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Reduce initial page load time by converting images to WebP, lazy-loading below-fold assets, deferring the Square SDK, and splitting the JS bundle by route.

**Architecture:** Four independent improvements applied in order of impact: (1) image format conversion, (2) lazy asset loading, (3) Square SDK deferral, (4) JS code splitting. No new abstractions introduced — changes are surgical edits to existing files.

**Tech Stack:** React 19, Vite 6, Tailwind CSS v4, `sharp-cli` (via npx), TypeScript

---

## File Map

| File | Change |
|---|---|
| `public/images/*.png` | Converted to `.webp` in-place (originals kept) |
| `src/constants.ts` | Update ASSETS paths from `.png` → `.webp` |
| `src/components/Hero.tsx` | Add `preload="none"` to `<video>`, `loading="lazy"` to YOTEI img |
| `src/components/HistorySection.tsx` | Add `loading="lazy"` to quotes_bg and atmosphere carousel images |
| `src/components/Menu.tsx` | Add `loading="lazy"` to food images |
| `src/components/booking/SquarePaymentForm.tsx` | Dynamically inject Square `<script>` instead of relying on index.html |
| `index.html` | Remove blocking Square `<script>` tag |
| `src/App.tsx` | Wrap route imports in `React.lazy()` + add `<Suspense>` |
| `package.json` | Remove unused `swiper` dependency |

---

## Task 1: Convert PNG images to WebP

**Files:**
- Modify: `public/images/` (run conversion, keep originals)

- [ ] **Step 1: Convert all PNGs in `/public/images/` to WebP at quality 85**

Run each of these (sharp-cli processes one file at a time):

```bash
npx sharp-cli -i public/images/YOTEI.png          -o public/images/ -f webp --webp.quality 85
npx sharp-cli -i public/images/atmosphere1.png    -o public/images/ -f webp --webp.quality 85
npx sharp-cli -i public/images/atmosphere2.png    -o public/images/ -f webp --webp.quality 85
npx sharp-cli -i public/images/atmosphere3.png    -o public/images/ -f webp --webp.quality 85
npx sharp-cli -i public/images/atmosphere4.png    -o public/images/ -f webp --webp.quality 85
npx sharp-cli -i public/images/kara_house.png     -o public/images/ -f webp --webp.quality 85
npx sharp-cli -i public/images/karabina_mobile.png -o public/images/ -f webp --webp.quality 85
npx sharp-cli -i public/images/quotes_bg.png      -o public/images/ -f webp --webp.quality 85
npx sharp-cli -i public/images/page_break.png     -o public/images/ -f webp --webp.quality 85
npx sharp-cli -i public/images/zangi.png          -o public/images/ -f webp --webp.quality 85
npx sharp-cli -i public/images/beef_stew.png      -o public/images/ -f webp --webp.quality 85
npx sharp-cli -i public/images/saba.png           -o public/images/ -f webp --webp.quality 85
npx sharp-cli -i public/images/poteto.png         -o public/images/ -f webp --webp.quality 85
npx sharp-cli -i public/images/eel.png            -o public/images/ -f webp --webp.quality 85
npx sharp-cli -i public/images/kakuni.png         -o public/images/ -f webp --webp.quality 85
npx sharp-cli -i public/images/cheesecake.png     -o public/images/ -f webp --webp.quality 85
npx sharp-cli -i public/images/karabina-logo.png  -o public/images/ -f webp --webp.quality 85
npx sharp-cli -i public/images/just_logo.png      -o public/images/ -f webp --webp.quality 85
npx sharp-cli -i public/images/karabina_name.png  -o public/images/ -f webp --webp.quality 85
```

Expected: A `.webp` file appears next to each `.png` in `public/images/`.

- [ ] **Step 2: Verify file sizes dropped significantly**

```bash
du -sh public/images/*.webp | sort -h
```

Expected: atmosphere files drop from ~6 MB each to ~300–800 KB each.

- [ ] **Step 3: Update `src/constants.ts` to use `.webp` paths**

Replace the entire file content:

```ts
export const ASSETS = {
  LOGO: '/images/just_logo.webp',
  NAME: '/images/karabina_name.webp',
  LOGO_CARABINER: '/CARABINER.svg',
  LOGO_FIRE: '/FIRE.svg',
  LOGO_SMOKE: '/SMOKE.svg',
  LOGO_NAME: '/images/NAME.svg',
  LOGO_NAME_JP: '/NAME_JP.svg',
  LOGO_NAME_EN: '/NAME_EN.svg',
  LOGO_CREAM_JP: '/CREAM_JP.svg',
  LOGO_CREAM_EN: '/CREAM_EN.svg',
  YOTEI: '/images/YOTEI.webp',
  HERO_VIDEO: '/hero-video.mp4',
  KARA_HOUSE: '/images/kara_house.webp',
  ATMOSPHERE: [
    '/images/atmosphere1.webp',
    '/images/atmosphere2.webp',
    '/images/atmosphere3.webp',
    '/images/atmosphere4.webp',
  ],
};
```

- [ ] **Step 4: Update hardcoded PNG paths in `src/components/HistorySection.tsx`**

In `HistorySection.tsx` line 16, the background image is hardcoded (not via ASSETS):

Change:
```tsx
src="/images/quotes_bg.png"
```
To:
```tsx
src="/images/quotes_bg.webp"
```

- [ ] **Step 5: Update hardcoded PNG paths in `src/components/Menu.tsx`**

In `Menu.tsx` lines 14–21, the `signatureImages` array is hardcoded:

Change:
```ts
const signatureImages = [
  "/images/zangi.png",
  "/images/beef_stew.png",
  "/images/saba.png",
  "/images/poteto.png",
  "/images/eel.png",
  "/images/kakuni.png",
  "/images/cheesecake.png",
];
```
To:
```ts
const signatureImages = [
  "/images/zangi.webp",
  "/images/beef_stew.webp",
  "/images/saba.webp",
  "/images/poteto.webp",
  "/images/eel.webp",
  "/images/kakuni.webp",
  "/images/cheesecake.webp",
];
```

- [ ] **Step 6: Type-check**

```bash
npm run lint
```

Expected: no errors.

- [ ] **Step 7: Commit**

```bash
git add public/images/*.webp src/constants.ts src/components/HistorySection.tsx src/components/Menu.tsx
git commit -m "perf: convert images to WebP (quality 85)"
```

---

## Task 2: Lazy-load below-fold images and defer hero video buffering

**Files:**
- Modify: `src/components/Hero.tsx`
- Modify: `src/components/HistorySection.tsx`
- Modify: `src/components/Menu.tsx`

- [ ] **Step 1: Add `preload="none"` to the hero video in `src/components/Hero.tsx`**

Find the `<video>` tag (~line 54) and add `preload="none"`:

```tsx
<video
  autoPlay
  muted
  loop
  playsInline
  preload="none"
  onError={() => setVideoError(true)}
  className="w-full h-full object-cover hidden lg:block"
>
```

The YOTEI fallback image shows above the fold on mobile, so keep it without `loading="lazy"`. It should load eagerly.

- [ ] **Step 2: Add `loading="lazy"` to below-fold images in `src/components/HistorySection.tsx`**

The `quotes_bg` background image and atmosphere carousel images are all in the second snap section (below the fold). Add `loading="lazy"` to both.

For `quotes_bg` (~line 16):
```tsx
<img
  src="/images/quotes_bg.webp"
  className="w-full h-full object-cover"
  alt=""
  loading="lazy"
/>
```

For the carousel images (~line 81):
```tsx
<img
  src={img}
  className="w-full h-full object-cover rounded-xl opacity-100 transition-all duration-1000 group-hover:scale-105"
  alt={`Atmosphere ${i + 1}`}
  loading="lazy"
/>
```

- [ ] **Step 3: Add `loading="lazy"` to food images in `src/components/Menu.tsx`**

There are three image locations in Menu.tsx. Find all `<img` tags inside the carousel and add `loading="lazy"` to each.

Around line 140 (page_break image):
```tsx
<img
  src={ASSETS.KARA_HOUSE}
  alt="Karabina restaurant"
  className="w-full h-full object-cover"
  loading="lazy"
/>
```

Around line 163 (food carousel images):
```tsx
<img
  src={tripledImages[index]}
  className={cn('w-full h-full object-cover', signatureImagePositions[index % signatureImages.length] || 'object-center')}
  alt={item[lang].name}
  loading="lazy"
/>
```

> Note: The exact line numbers may vary slightly — search for the `<img` inside `.embla` and inside the slide divs.

- [ ] **Step 4: Type-check**

```bash
npm run lint
```

Expected: no errors.

- [ ] **Step 5: Commit**

```bash
git add src/components/Hero.tsx src/components/HistorySection.tsx src/components/Menu.tsx
git commit -m "perf: lazy-load below-fold images, add preload=none to hero video"
```

---

## Task 3: Dynamically load Square SDK only on the booking page

The Square `<script>` in `index.html` is render-blocking and loads on every page visit. Instead, inject it dynamically in `SquarePaymentForm` so it only loads when the user visits `/booking`.

**Files:**
- Modify: `index.html`
- Modify: `src/components/booking/SquarePaymentForm.tsx`

- [ ] **Step 1: Remove the blocking script from `index.html`**

Remove line 9 entirely:
```html
<script src="https://sandbox.web.squarecdn.com/v1/square.js"></script>
```

`index.html` `<head>` should now have no external scripts — just the favicon links.

- [ ] **Step 2: Inject the Square script dynamically in `SquarePaymentForm.tsx`**

The component already has a `useEffect` that runs on mount (around line 44). Add script injection before the existing `window.Square` check. Replace the `useEffect` body:

```tsx
useEffect(() => {
  let cancelled = false;

  const loadSquareAndInit = async () => {
    // Inject script if not already loaded
    if (!window.Square) {
      await new Promise<void>((resolve, reject) => {
        const existing = document.querySelector('script[src*="squarecdn.com"]');
        if (existing) { resolve(); return; }
        const script = document.createElement('script');
        script.src = 'https://sandbox.web.squarecdn.com/v1/square.js';
        script.onload = () => resolve();
        script.onerror = () => reject(new Error('Square SDK failed to load'));
        document.head.appendChild(script);
      });
    }

    if (!window.Square) {
      setError('Square SDK not loaded');
      return;
    }
    if (cancelled) return;

    try {
      const payments = window.Square.payments(applicationId, locationId);
      const card = await payments.card();
      if (cancelled) { card.destroy(); return; }
      await card.attach('#card-container');
      cardRef.current = card;
      card.addEventListener('inputEvent', (event: any) => {
        const { field, currentState } = event.detail;
        fieldValidity.current[field] = currentState.isCompletelyValid;
        const allValid = ['cardNumber', 'cvv', 'expirationDate', 'postalCode']
          .every(f => fieldValidity.current[f]);
        onCardReady?.(allValid);
      });
    } catch (e) {
      if (!cancelled) {
        console.error('Failed to initialize Square payments', e);
        setError('Payment form failed to load. Please refresh the page.');
      }
    }
  };

  loadSquareAndInit();
  return () => { cancelled = true; };
}, [applicationId, locationId, onCardReady]);
```

> Note: Replace the **entire existing `useEffect`** body (lines ~44–75 in the original file). The cleanup, the `initializePayments` call, and the error handling are all incorporated above.

- [ ] **Step 3: Type-check**

```bash
npm run lint
```

Expected: no errors.

- [ ] **Step 4: Smoke-test the booking page**

Run `npm run dev`, navigate to `http://localhost:3000/booking`. The card input should still appear and function. Open DevTools Network tab — the Square script should load only after the booking page mounts, not on the landing page.

- [ ] **Step 5: Commit**

```bash
git add index.html src/components/booking/SquarePaymentForm.tsx
git commit -m "perf: defer Square SDK — load only when booking page mounts"
```

---

## Task 4: Route-based code splitting

All pages are currently bundled into one JS chunk. Using `React.lazy()` splits each page into its own chunk that only downloads when the user navigates to that route.

**Files:**
- Modify: `src/App.tsx`

- [ ] **Step 1: Replace static imports with `React.lazy` in `src/App.tsx`**

Replace the entire file:

```tsx
import { lazy, Suspense } from 'react';
import { Routes, Route, useLocation } from 'react-router-dom';
import { motion, AnimatePresence } from 'motion/react';
import { LanguageProvider } from './context/LanguageContext';

const LandingPage    = lazy(() => import('./pages/LandingPage'));
const StaffDashboard = lazy(() => import('./pages/StaffDashboard'));
const StaffLoginPage = lazy(() => import('./pages/StaffLoginPage'));
const FullMenuPage   = lazy(() => import('./pages/FullMenuPage'));
const BookingPage    = lazy(() => import('./pages/BookingPage'));
const CancelPage     = lazy(() => import('./pages/CancelPage'));
const StoryPage      = lazy(() => import('./pages/StoryPage'));
const ProtectedRoute = lazy(() => import('./components/ProtectedRoute'));

export default function App() {
  const location = useLocation();

  return (
    <LanguageProvider>
      <Suspense fallback={null}>
        <AnimatePresence mode="wait">
          <motion.div key={location.pathname} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.3 }}>
            <Routes location={location}>
              <Route path="/" element={<LandingPage />} />
              <Route path="/menu" element={<FullMenuPage />} />
              <Route path="/booking" element={<BookingPage />} />
              <Route path="/staff/login" element={<StaffLoginPage />} />
              <Route path="/staff" element={<ProtectedRoute><StaffDashboard /></ProtectedRoute>} />
              <Route path="/cancel/:token" element={<CancelPage />} />
              <Route path="/story" element={<StoryPage />} />
            </Routes>
          </motion.div>
        </AnimatePresence>
      </Suspense>
    </LanguageProvider>
  );
}
```

- [ ] **Step 2: Type-check**

```bash
npm run lint
```

Expected: no errors.

- [ ] **Step 3: Build and verify chunk splitting**

```bash
npm run build 2>&1 | grep -E "\.js|kB|MB"
```

Expected: multiple JS chunks appear (one per page) instead of one large bundle. The landing page chunk should be significantly smaller than the combined original.

- [ ] **Step 4: Commit**

```bash
git add src/App.tsx
git commit -m "perf: route-based code splitting with React.lazy"
```

---

## Task 5: Remove unused `swiper` dependency

`swiper` is listed in `package.json` but is not imported anywhere in the codebase. Removing it reduces install size and eliminates a dead dependency.

**Files:**
- Modify: `package.json`

- [ ] **Step 1: Confirm swiper is unused**

```bash
grep -r "swiper\|Swiper" src/
```

Expected: no output.

- [ ] **Step 2: Remove swiper from package.json and reinstall**

```bash
npm uninstall swiper
```

Expected: `package.json` and `package-lock.json` no longer reference swiper.

- [ ] **Step 3: Type-check**

```bash
npm run lint
```

Expected: no errors.

- [ ] **Step 4: Commit**

```bash
git add package.json package-lock.json
git commit -m "chore: remove unused swiper dependency"
```

---

## Self-Review

**Spec coverage:**
- ✅ Image conversion to WebP — Task 1
- ✅ Lazy loading below-fold images — Task 2
- ✅ Hero video `preload="none"` — Task 2
- ✅ Square SDK defer — Task 3
- ✅ Route-based code splitting — Task 4
- ✅ Remove unused swiper — Task 5

**Placeholder scan:** No TBDs or TODOs. All steps include actual code or commands.

**Type consistency:** `ASSETS.KARA_HOUSE` is referenced in Menu.tsx Task 2 Step 3 — it is defined in `constants.ts` and updated to `.webp` in Task 1 Step 3. Consistent throughout.

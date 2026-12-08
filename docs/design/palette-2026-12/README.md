# BrotherPay palette (Dec 2026)

| Token | Hex | Use |
|---|---|---|
| ink | `#1A0B2E` | page background |
| surface / surface-2 | `#22123A` / `#2B1848` | cards, panels |
| peach | `#FAAE7B` | primary actions, active nav, highlights |
| clay | `#CC8B79` | end of the primary gradient |
| rose | `#9F6976` | secondary accent |
| plum | `#714674` | pending states, chips |
| violet | `#432371` | deep accents, glows |

Gradients: **dusk** peach→violet (logo, card borders), **night** violet→plum (pending avatars),
**ember** rose→peach (glows, "now" roadmap stage), **glow** peach→clay (primary buttons).

The app uses the Tailwind Play CDN. `client1/public/tailwind-theme.js` remaps the existing
utility colors (orange/cyan/sky → peach, gray → dusk neutrals, purple/blue/indigo → plum,
emerald → soft mint for success) and adds `bg-g-dusk`, `bg-g-night`, `bg-g-ember`, `bg-g-glow`,
`bg-surface`, `text-ink`. Amber and red are left as-is for warnings and errors.
The landing page (`site/index.html`) uses the same values as CSS variables.

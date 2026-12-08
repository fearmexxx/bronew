// BrotherPay palette, applied to the Tailwind Play CDN build.
// Loaded right after cdn.tailwindcss.com. Existing utility names are remapped,
// so orange/cyan/blue read as the peach brand and gray/purple as dusk tones.
//   peach  #FAAE7B   clay #CC8B79   rose #9F6976   plum #714674   violet #432371
//   ink    #1A0B2E (page background)
(function () {
  var peach = {
    50: '#FFF6EF', 100: '#FEEADB', 200: '#FDD6BA', 300: '#FCC59D', 400: '#FBB98B',
    500: '#FAAE7B', 600: '#E8996C', 700: '#CC8B79', 800: '#9F6976', 900: '#714674', 950: '#432371',
  };
  var dusk = { // purple-tinted neutrals for text, borders and surfaces
    50: '#F8F4FA', 100: '#EFE8F3', 200: '#DDD1E6', 300: '#C6B7D2', 400: '#A897B8',
    500: '#86749A', 600: '#65537A', 700: '#4A3A61', 800: '#33244A', 900: '#24143A', 950: '#1A0B2E',
  };
  var plum = {
    50: '#F7EFF6', 100: '#EEDDEC', 200: '#DDBBD9', 300: '#C796C0', 400: '#B07AA8',
    500: '#93608E', 600: '#714674', 700: '#5E3770', 800: '#4C2B71', 900: '#432371', 950: '#2A1449',
  };
  var rose = {
    50: '#FBF2F2', 100: '#F5E1E2', 200: '#EBC4C6', 300: '#DCA2A4', 400: '#C98486',
    500: '#B47479', 600: '#9F6976', 700: '#845463', 800: '#6A4352', 900: '#553645', 950: '#33202A',
  };
  var mint = { // success stays green, softened to sit on purple
    50: '#EEFBF5', 100: '#D6F5E6', 200: '#AEEACF', 300: '#86DDB8', 400: '#6BD3A6',
    500: '#4EC08F', 600: '#3A9E74', 700: '#2F7E5E', 800: '#27644C', 900: '#1F4F3D', 950: '#0F2A20',
  };
  window.tailwind = window.tailwind || {};
  window.tailwind.config = {
    theme: {
      extend: {
        colors: {
          ink: '#1A0B2E',
          black: '#12061F',
          surface: { DEFAULT: '#22123A', 2: '#2B1848', 3: '#352056' },
          brand: { peach: '#FAAE7B', clay: '#CC8B79', rose: '#9F6976', plum: '#714674', violet: '#432371' },
          orange: peach, cyan: peach, sky: peach,
          gray: dusk, neutral: dusk, slate: dusk, zinc: dusk,
          purple: plum, indigo: plum, violet: plum, blue: plum,
          rose: rose, pink: rose,
          emerald: mint, green: mint, teal: mint,
        },
        fontFamily: {
          sans: ['Inter', 'system-ui', 'sans-serif'],
          display: ['"Space Grotesk"', 'Inter', 'sans-serif'],
        },
        backgroundImage: {
          'g-dusk': 'linear-gradient(160deg, #FAAE7B 0%, #432371 100%)',
          'g-night': 'linear-gradient(160deg, #432371 0%, #714674 100%)',
          'g-ember': 'linear-gradient(160deg, #9F6976 0%, #FAAE7B 100%)',
          'g-glow': 'linear-gradient(135deg, #FAAE7B 0%, #CC8B79 100%)',
        },
      },
    },
  };
})();

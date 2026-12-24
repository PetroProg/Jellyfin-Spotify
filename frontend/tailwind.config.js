/** @type {import('tailwindcss').Config} */
export default {
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  theme: {
    extend: {
      colors: {
        cat: {
          base: 'rgb(var(--cat-base) / <alpha-value>)',
          mantle: 'rgb(var(--cat-mantle) / <alpha-value>)',
          crust: 'rgb(var(--cat-crust) / <alpha-value>)',
          surface0: 'rgb(var(--cat-surface0) / <alpha-value>)',
          surface1: 'rgb(var(--cat-surface1) / <alpha-value>)',
          surface2: 'rgb(var(--cat-surface2) / <alpha-value>)',
          overlay0: 'rgb(var(--cat-overlay0) / <alpha-value>)',
          subtext0: 'rgb(var(--cat-subtext0) / <alpha-value>)',
          subtext1: 'rgb(var(--cat-subtext1) / <alpha-value>)',
          text: 'rgb(var(--cat-text) / <alpha-value>)',
          lavender: 'rgb(var(--cat-lavender) / <alpha-value>)',
          mauve: 'rgb(var(--cat-mauve) / <alpha-value>)',
          pink: 'rgb(var(--cat-pink) / <alpha-value>)',
          peach: 'rgb(var(--cat-peach) / <alpha-value>)',
          yellow: 'rgb(var(--cat-yellow) / <alpha-value>)',
          green: 'rgb(var(--cat-green) / <alpha-value>)',
          teal: 'rgb(var(--cat-teal) / <alpha-value>)',
          sapphire: 'rgb(var(--cat-sapphire) / <alpha-value>)',
          blue: 'rgb(var(--cat-blue) / <alpha-value>)',
          red: 'rgb(var(--cat-red) / <alpha-value>)',
        }
      }
    },
  },
  plugins: [],
}

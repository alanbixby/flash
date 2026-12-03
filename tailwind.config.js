/** @type {import('tailwindcss').Config} */
export default {
  content: [
    './index.html',
    './src/**/*.{js,jsx}',
  ],
  theme: {
    extend: {
      // Gray and white come from CSS variables (src/index.css) so the whole palette flips in dark mode;
      // black stays black (text on the green buttons)
      colors: {
        white: 'rgb(var(--white) / <alpha-value>)',
        gray: Object.fromEntries([50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950]
          .map((shade) => [shade, `rgb(var(--gray-${shade}) / <alpha-value>)`])),
      },
      backgroundImage: {
        'gradient-radial': 'radial-gradient(var(--tw-gradient-stops))',
        'gradient-conic':
          'conic-gradient(from 180deg at 50% 50%, var(--tw-gradient-stops))',
      },
      fontFamily: {
        sans: ['Inter Variable', 'sans-serif'],
        monospace: ['JetBrains Mono Variable', 'monospace'],
      },
    },
  },
  plugins: [
    require('@tailwindcss/typography'),
  ],
}
